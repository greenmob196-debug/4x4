/*
 * EdgeGuard Phase 4 — Arduino Mega 2560 + OSOYOO MEGA-IoT Shield (ESP-12S AT 1.2.0.0)
 *
 * Pinout Faza 1 (verificat fără conflicte cu OSOYOO MEGA-IoT Shield):
 *   - ESP-12S Wi-Fi : Serial1 -> D18 (TX1), D19 (RX1)  [jumperi shield pe Hardware Serial1]
 *   - RFID RC522    : Header dedicat SPI -> D50 (MISO), D51 (MOSI), D52 (SCK),
 *                     D48 (SDA/SS), D49 (RST) [alimentare STRICT 3.3V!]
 *                     D53 păstrat OUTPUT HIGH pentru modul SPI Master al Mega 2560.
 *   - PIR HC-SR501  : D2 (INT4 hardware interrupt, RISING)
 *   - MQ-2 Gaz      : A0 (ADC 0..1023, warm-up 90s la boot)
 *   - DHT11 Temp    : D22 (citire la >= 2.5s cu protecție isnan -> JSON null)
 *   - Releu 1 Canal : D6 (controlat din HTTP 200 "relay":true/false, fără buzzer)
 *
 * Constrângeri memorie & fiabilitate:
 *   - ZERO obiectul Arduino String (exclusiv char[], snprintf, dtostrf, strstr).
 *   - DHCP automat pe EdgeGuardAP (fără IP static), Connection: close.
 *   - Latch pe pending_pir și pending_rfid_uid până la confirmare HTTP 200 valid.
 *   - Plan B integrat: #define USE_SERIAL_FALLBACK true dezactivează Wi-Fi și
 *     trimite același JSON pe Serial USB către serial_bridge.py (citind RELAY:1 / RELAY:0).
 */

#include <Arduino.h>
#include <SPI.h>
#include <MFRC522.h>
#include <DHT.h>

// =============================================================================
// Configurație Utilizator & Mod Operare
// =============================================================================

#define USE_SERIAL_FALLBACK false   // true = Plan B USB Serial către serial_bridge.py (fără Wi-Fi)

#define ESP_BAUD            115200  // 115200 sau 9600 (conform firmware AT 1.2.0.0 de pe ESP-12S)
#define DEBUG_SERIAL_BAUD   115200

#define WIFI_SSID           "EdgeGuardAP"
#define WIFI_PASS           "replace_with_wpa2_passphrase" // Identic cu parola WPA2 din Faza 0
#define HUB_HOST            "192.168.4.1"
#define HUB_PORT            8000
#define EDGE_API_KEY        "replace_with_edge_api_key"    // Identic cu EDGE_API_KEY din /opt/edge_guard/.env

#define RELAY_ACTIVE_LOW    true    // true: LOW=ON, HIGH=OFF (majoritatea modulelor releu 1ch)

#if !USE_SERIAL_FALLBACK
  #include <WiFiEsp.h>
#endif

// =============================================================================
// Harta de Pini (Faza 1 — Zero Conflicte)
// =============================================================================

#define SPI_MASTER_SS_PIN   53
#define RFID_SS_PIN         48      // Header dedicat RFID OSOYOO MEGA-IoT (SDA/SS)
#define RFID_RST_PIN        49      // Header dedicat RFID OSOYOO MEGA-IoT (RST)
#define PIR_INT_PIN         2       // INT4 hardware interrupt
#define MQ2_ANALOG_PIN      A0
#define DHT11_DATA_PIN      22
#define RELAY_CTRL_PIN      6

// =============================================================================
// Constante Timing & Praguri Locale
// =============================================================================

static const unsigned long POLL_INTERVAL_MS        = 2000UL;
static const unsigned long DHT_READ_INTERVAL_MS    = 2500UL;
static const unsigned long RFID_REINIT_INTERVAL_MS = 30000UL;
static const unsigned long MQ2_WARMUP_MS           = 90000UL;
static const unsigned long HTTP_TIMEOUT_MS         = 3500UL;
static const unsigned long WIFI_RETRY_INTERVAL_MS  = 5000UL;
static const unsigned long SPIKE_MIN_INTERVAL_MS   = 600UL;

static const int MQ2_IMMEDIATE_THRESHOLD           = 350;
static const int MQ2_SPIKE_DELTA                   = 100;

static const SPISettings RFID_SPI_SETTINGS(1000000UL, MSBFIRST, SPI_MODE0);

// =============================================================================
// Instanțe Periferice & Buffere Statice (ZERO String!)
// =============================================================================

MFRC522 mfrc522(RFID_SS_PIN, RFID_RST_PIN);
DHT dht(DHT11_DATA_PIN, DHT11);

#if !USE_SERIAL_FALLBACK
  WiFiEspClient httpClient;
#endif

// Flag ISR PIR (volatile!)
volatile bool pir_triggered = false;

// Stare latched până la HTTP 200 valid (sau ACK pe Serial Fallback)
static bool pending_pir = false;
static char pending_rfid_uid[16] = "";  // Hex uppercase 8..14 caractere + '\0'

// Stare senzori & releu
static int  current_gas_raw = 0;
static int  last_sent_gas_raw = 0;
static bool temp_valid = false;
static float current_temp_c = 0.0f;
static bool relay_state = false;

// Timere bazate exclusiv pe millis()
static unsigned long boot_ms = 0;
static unsigned long last_poll_ms = 0;
static unsigned long last_dht_ms = 0;
static unsigned long last_rfid_reinit_ms = 0;
static unsigned long last_wifi_retry_ms = 0;
static unsigned long last_spike_send_ms = 0;

// Buffere statice reutilizate (fără alocări dinamice pe heap)
static char jsonBuf[224];
static char reqBuf[480];
static char respBuf[512];
static char tempStr[16];
static char serialRxBuf[64];
static uint8_t serialRxLen = 0;

// =============================================================================
// ISR PIR & Control Releu
// =============================================================================

void onPirRise() {
  pir_triggered = true;
}

static void setRelayState(bool on) {
  relay_state = on;
#if RELAY_ACTIVE_LOW
  digitalWrite(RELAY_CTRL_PIN, on ? LOW : HIGH);
#else
  digitalWrite(RELAY_CTRL_PIN, on ? HIGH : LOW);
#endif
}

// =============================================================================
// Helpers Diagnostic & Parsare C-String (fără String)
// =============================================================================

static void logPrefix() {
#if USE_SERIAL_FALLBACK
  Serial.print(F("# [MEGA] "));
#else
  Serial.print(F("[MEGA] "));
#endif
}

static bool extractJsonBool(const char* json, const char* keyToken, bool* outVal) {
  const char* pos = strstr(json, keyToken);
  if (pos == NULL) {
    return false;
  }
  pos += strlen(keyToken);
  while (*pos == ' ' || *pos == '\t') {
    pos++;
  }
  if (strncmp(pos, "true", 4) == 0) {
    *outVal = true;
    return true;
  }
  if (strncmp(pos, "false", 5) == 0) {
    *outVal = false;
    return true;
  }
  return false;
}

// =============================================================================
// RFID RC522 — Inițializare, Diagnostic SPI & Citire UID
// =============================================================================

static void initRfidWithAudit(bool periodic) {
  SPI.beginTransaction(RFID_SPI_SETTINGS);
  mfrc522.PCD_Init();
  byte ver = mfrc522.PCD_ReadRegister(MFRC522::VersionReg);
  SPI.endTransaction();

  if (ver == 0x00 || ver == 0xFF) {
    logPrefix();
    Serial.print(F("EROARE SPI RC522 (VersionReg=0x"));
    Serial.print(ver, HEX);
    Serial.println(F(") — verifică cablajul SPI 50-52, SS=48, RST=49 și 3.3V!"));
  } else if (!periodic) {
    logPrefix();
    Serial.print(F("RC522 SPI OK (VersionReg=0x"));
    Serial.print(ver, HEX);
    Serial.println(F(", 1 MHz SPI_MODE0)."));
  }
}

static bool pollRfidCard() {
  SPI.beginTransaction(RFID_SPI_SETTINGS);
  bool hasCard = mfrc522.PICC_IsNewCardPresent() && mfrc522.PICC_ReadCardSerial();
  if (!hasCard) {
    SPI.endTransaction();
    return false;
  }

  // Formatează UID hex uppercase (ex. 04A1B2C3) în buffer static
  char uidTmp[16];
  uint8_t idx = 0;
  uint8_t maxBytes = mfrc522.uid.size;
  if (maxBytes > 7) {
    maxBytes = 7;  // Max 14 caractere hex (conform regex Faza 1: [0-9A-Fa-f]{8,14})
  }
  for (uint8_t i = 0; i < maxBytes; i++) {
    int written = snprintf(&uidTmp[idx], sizeof(uidTmp) - idx, "%02X", mfrc522.uid.uidByte[i]);
    if (written > 0) {
      idx += (uint8_t)written;
    }
  }
  uidTmp[idx] = '\0';

  mfrc522.PICC_HaltA();
  mfrc522.PCD_StopCrypto1();
  SPI.endTransaction();

  if (idx >= 8) {
    strncpy(pending_rfid_uid, uidTmp, sizeof(pending_rfid_uid) - 1);
    pending_rfid_uid[sizeof(pending_rfid_uid) - 1] = '\0';
    logPrefix();
    Serial.print(F("RFID scanat (latched): "));
    Serial.println(pending_rfid_uid);
    return true;
  }
  return false;
}

// =============================================================================
// DHT11 & MQ-2 Sampling
// =============================================================================

static void pollDht11(unsigned long nowMs) {
  if ((unsigned long)(nowMs - last_dht_ms) < DHT_READ_INTERVAL_MS) {
    return;
  }
  last_dht_ms = nowMs;
  float t = dht.readTemperature();
  if (isnan(t) || t < -20.0f || t > 80.0f) {
    temp_valid = false;
  } else {
    temp_valid = true;
    current_temp_c = t;
  }
}

static int readMq2Average() {
  long sum = 0;
  for (uint8_t i = 0; i < 4; i++) {
    sum += analogRead(MQ2_ANALOG_PIN);
  }
  int avg = (int)(sum / 4L);
  if (avg < 0) avg = 0;
  if (avg > 1023) avg = 1023;
  return avg;
}

// =============================================================================
// Serializare JSON Strict Conform Contract Faza 1
// =============================================================================

static int buildTelemetryJson(
  int gasRaw,
  bool mqWarmingUp,
  bool pirFlag,
  const char* rfidUid,
  bool hasTemp,
  float tempC
) {
  if (hasTemp) {
    dtostrf(tempC, 1, 1, tempStr);
    // Elimină eventuale spații de aliniere din dtostrf
    char* p = tempStr;
    while (*p == ' ') p++;
    if (p != tempStr) {
      memmove(tempStr, p, strlen(p) + 1);
    }
  } else {
    strncpy(tempStr, "null", sizeof(tempStr) - 1);
    tempStr[sizeof(tempStr) - 1] = '\0';
  }

  if (rfidUid != NULL && rfidUid[0] != '\0') {
    return snprintf(
      jsonBuf,
      sizeof(jsonBuf),
      "{\"gas_raw\":%d,\"mq_warming_up\":%s,\"pir\":%s,\"rfid_uid\":\"%s\",\"temp_c\":%s}",
      gasRaw,
      mqWarmingUp ? "true" : "false",
      pirFlag ? "true" : "false",
      rfidUid,
      tempStr
    );
  }

  return snprintf(
    jsonBuf,
    sizeof(jsonBuf),
    "{\"gas_raw\":%d,\"mq_warming_up\":%s,\"pir\":%s,\"rfid_uid\":null,\"temp_c\":%s}",
    gasRaw,
    mqWarmingUp ? "true" : "false",
    pirFlag ? "true" : "false",
    tempStr
  );
}

// =============================================================================
// Transport A: WiFiEsp (Serial1 -> EdgeGuardAP DHCP -> HTTP POST)
// =============================================================================

#if !USE_SERIAL_FALLBACK

static bool ensureWifiConnected(unsigned long nowMs) {
  if (WiFi.status() == WL_CONNECTED) {
    return true;
  }
  if ((unsigned long)(nowMs - last_wifi_retry_ms) < WIFI_RETRY_INTERVAL_MS && last_wifi_retry_ms != 0) {
    return false;
  }
  last_wifi_retry_ms = nowMs;

  logPrefix();
  Serial.print(F("Conectare DHCP la SSID '"));
  Serial.print(F(WIFI_SSID));
  Serial.println(F("'..."));

  int status = WiFi.begin(WIFI_SSID, WIFI_PASS);
  if (status == WL_CONNECTED) {
    IPAddress ip = WiFi.localIP();
    logPrefix();
    Serial.print(F("Wi-Fi conectat! IP DHCP: "));
    Serial.println(ip);
    return true;
  }

  logPrefix();
  Serial.print(F("EROARE Wi-Fi: conectare eșuată (status="));
  Serial.print(status);
  Serial.println(F("). Reîncercare în 5s."));
  return false;
}

static bool sendTelemetryHttp(int jsonLen) {
  if (!ensureWifiConnected(millis())) {
    return false;
  }

  unsigned long t0 = millis();
  httpClient.stop();

  if (!httpClient.connect(HUB_HOST, HUB_PORT)) {
    logPrefix();
    Serial.print(F("EROARE TCP: nu mă pot conecta la "));
    Serial.print(F(HUB_HOST));
    Serial.print(F(":"));
    Serial.println(HUB_PORT);
    return false;
  }

  int reqLen = snprintf(
    reqBuf,
    sizeof(reqBuf),
    "POST /api/telemetry HTTP/1.1\r\n"
    "Host: %s:%d\r\n"
    "Content-Type: application/json\r\n"
    "X-API-Key: %s\r\n"
    "Connection: close\r\n"
    "Content-Length: %d\r\n\r\n%s",
    HUB_HOST,
    HUB_PORT,
    EDGE_API_KEY,
    jsonLen,
    jsonBuf
  );

  if (reqLen <= 0 || reqLen >= (int)sizeof(reqBuf)) {
    httpClient.stop();
    logPrefix();
    Serial.println(F("EROARE buffer: reqBuf insuficient."));
    return false;
  }

  httpClient.write((const uint8_t*)reqBuf, (size_t)reqLen);

  // Citește răspunsul HTTP cu deadline strict (nu blochează loop-ul)
  size_t respIdx = 0;
  memset(respBuf, 0, sizeof(respBuf));
  unsigned long deadline = millis() + HTTP_TIMEOUT_MS;

  while ((long)(millis() - deadline) < 0) {
    while (httpClient.available()) {
      int ch = httpClient.read();
      if (ch >= 0 && respIdx < (sizeof(respBuf) - 1)) {
        respBuf[respIdx++] = (char)ch;
      }
    }
    if (!httpClient.connected()) {
      break;
    }
    delay(2);
  }
  respBuf[respIdx] = '\0';
  httpClient.stop();

  unsigned long rttMs = millis() - t0;

  if (respIdx == 0) {
    logPrefix();
    Serial.print(F("EROARE HTTP: timeout răspuns după "));
    Serial.print(rttMs);
    Serial.println(F(" ms."));
    return false;
  }

  // Verifică linia de status HTTP 200
  char* firstCr = strstr(respBuf, "\r\n");
  bool isHttp200 = false;
  if (firstCr != NULL) {
    *firstCr = '\0';
    isHttp200 = (strstr(respBuf, " 200") != NULL);
    *firstCr = '\r';
  } else {
    isHttp200 = (strstr(respBuf, "HTTP/1.1 200") != NULL || strstr(respBuf, "HTTP/1.0 200") != NULL);
  }

  if (!isHttp200) {
    logPrefix();
    Serial.print(F("EROARE HTTP non-200 (RTT="));
    Serial.print(rttMs);
    Serial.print(F(" ms): "));
    if (firstCr != NULL) {
      *firstCr = '\0';
      Serial.println(respBuf);
      *firstCr = '\r';
    } else {
      Serial.println(F("răspuns invalid"));
    }
    return false;
  }

  // Găsește corpul JSON după \r\n\r\n
  const char* body = strstr(respBuf, "\r\n\r\n");
  body = (body != NULL) ? (body + 4) : respBuf;

  bool parsedRelay = relay_state;
  bool parsedAlarm = false;
  bool gotRelay = extractJsonBool(body, "\"relay\":", &parsedRelay);
  bool gotAlarm = extractJsonBool(body, "\"alarm\":", &parsedAlarm);

  if (gotRelay) {
    setRelayState(parsedRelay);
  }

  logPrefix();
  Serial.print(F("HTTP 200 OK | RTT="));
  Serial.print(rttMs);
  Serial.print(F(" ms | gas="));
  Serial.print(current_gas_raw);
  Serial.print(F(" | alarm="));
  Serial.print(gotAlarm ? (parsedAlarm ? F("true") : F("false")) : F("?"));
  Serial.print(F(" | relay="));
  Serial.println(relay_state ? F("ON") : F("OFF"));

  return true;
}

#else

// =============================================================================
// Transport B: Plan B USB Serial Fallback către serial_bridge.py
// =============================================================================

static bool pollSerialBridgeResponse() {
  bool gotCommand = false;
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\r') {
      continue;
    }
    if (c == '\n') {
      serialRxBuf[serialRxLen] = '\0';
      if (strstr(serialRxBuf, "RELAY:1") != NULL) {
        setRelayState(true);
        gotCommand = true;
      } else if (strstr(serialRxBuf, "RELAY:0") != NULL) {
        setRelayState(false);
        gotCommand = true;
      }
      serialRxLen = 0;
    } else if (serialRxLen < (sizeof(serialRxBuf) - 1)) {
      serialRxBuf[serialRxLen++] = c;
    }
  }
  return gotCommand;
}

static bool sendTelemetrySerialFallback() {
  unsigned long t0 = millis();
  // Trimite linia JSON brută pe USB Serial către serial_bridge.py
  Serial.println(jsonBuf);
  Serial.flush();

  // Așteaptă până la 2000ms răspunsul RELAY:1 / RELAY:0 de la serial_bridge.py
  unsigned long deadline = millis() + 2000UL;
  bool acked = false;
  while ((long)(millis() - deadline) < 0) {
    if (pollSerialBridgeResponse()) {
      acked = true;
      break;
    }
    delay(2);
  }

  logPrefix();
  Serial.print(F("SERIAL_FALLBACK RTT="));
  Serial.print(millis() - t0);
  Serial.print(F(" ms | ack="));
  Serial.print(acked ? F("OK") : F("TIMEOUT"));
  Serial.print(F(" | relay="));
  Serial.println(relay_state ? F("ON") : F("OFF"));
  return acked;
}

#endif

// =============================================================================
// Setup & Main Loop
// =============================================================================

void setup() {
  // 1. Inițializează releul în starea sigură OFF înainte de pinMode OUTPUT
  setRelayState(false);
  pinMode(RELAY_CTRL_PIN, OUTPUT);

  // 2. Păstrează pinul hardware SPI SS (D53) ca OUTPUT HIGH pentru Mega SPI Master
  pinMode(SPI_MASTER_SS_PIN, OUTPUT);
  digitalWrite(SPI_MASTER_SS_PIN, HIGH);

  // 3. Consolă diagnostic Serial (115200 baud)
  Serial.begin(DEBUG_SERIAL_BAUD);
  while (!Serial && millis() < 1500UL) {
    // Așteaptă inițializarea USB Serial fără blocare pe alimentare externă
  }

  boot_ms = millis();

  logPrefix();
  Serial.println(F("EdgeGuard Node Mega 2560 — Boot Faza 4"));
  logPrefix();
  Serial.print(F("Mod transport: "));
#if USE_SERIAL_FALLBACK
  Serial.println(F("SERIAL_FALLBACK (USB -> serial_bridge.py, Wi-Fi dezactivat)"));
#else
  Serial.print(F("WiFiEsp pe Serial1 ("));
  Serial.print(ESP_BAUD);
  Serial.println(F(" baud, DHCP)"));
#endif

  // 4. Senzori locali
  pinMode(PIR_INT_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(PIR_INT_PIN), onPirRise, RISING);

  dht.begin();
  SPI.begin();
  initRfidWithAudit(false);
  last_rfid_reinit_ms = millis();

  // 5. Inițializare Wi-Fi (doar când USE_SERIAL_FALLBACK == false)
#if !USE_SERIAL_FALLBACK
  Serial1.begin(ESP_BAUD);
  WiFi.init(&Serial1);
  if (WiFi.status() == WL_NO_SHIELD) {
    logPrefix();
    Serial.println(F("EROARE CRITICĂ: ESP-12S nu răspunde pe Serial1! Verifică jumperii și ESP_BAUD."));
  } else {
    ensureWifiConnected(millis());
  }
#endif

  logPrefix();
  Serial.println(F("MQ-2 warm-up activ pentru 90s (mq_warming_up=true)."));
}

void loop() {
  unsigned long nowMs = millis();

#if USE_SERIAL_FALLBACK
  // Procesează eventuale comenzi RELAY:1 / RELAY:0 sosite asincron
  pollSerialBridgeResponse();
#endif

  // 1. Preia atomic flag-ul ISR PIR -> latch pending_pir
  bool newPir = false;
  noInterrupts();
  if (pir_triggered) {
    pir_triggered = false;
    newPir = true;
  }
  interrupts();

  bool immediateSend = false;
  if (newPir) {
    pending_pir = true;
    immediateSend = true;
    logPrefix();
    Serial.println(F("PIR INT4 declanșat (latched)."));
  }

  // 2. Re-inițializare periodică RC522 la 30s (millis) + scanare card nou
  if ((unsigned long)(nowMs - last_rfid_reinit_ms) >= RFID_REINIT_INTERVAL_MS) {
    last_rfid_reinit_ms = nowMs;
    initRfidWithAudit(true);
  }
  if (pollRfidCard()) {
    immediateSend = true;
  }

  // 3. Citire DHT11 la >= 2.5s și MQ-2 analogic
  pollDht11(nowMs);
  current_gas_raw = readMq2Average();
  bool mqWarmingUp = ((unsigned long)(nowMs - boot_ms) < MQ2_WARMUP_MS);

  if (!mqWarmingUp) {
    bool isSpike = (current_gas_raw >= MQ2_IMMEDIATE_THRESHOLD && last_sent_gas_raw < MQ2_IMMEDIATE_THRESHOLD)
                || ((current_gas_raw - last_sent_gas_raw) >= MQ2_SPIKE_DELTA);
    if (isSpike && (unsigned long)(nowMs - last_spike_send_ms) >= SPIKE_MIN_INTERVAL_MS) {
      immediateSend = true;
      last_spike_send_ms = nowMs;
      logPrefix();
      Serial.print(F("Spike MQ-2 detectat: gas_raw="));
      Serial.println(current_gas_raw);
    }
  }

  // 4. Trimitere la interval normal 2s sau imediat la eveniment (PIR / RFID / spike MQ-2)
  bool pollDue = ((unsigned long)(nowMs - last_poll_ms) >= POLL_INTERVAL_MS);
  if (!immediateSend && !pollDue) {
    return;
  }
  last_poll_ms = nowMs;

  // Snapshot al latch-urilor pe care le trimitem în acest pachet
  bool sentPir = pending_pir;
  char sentUid[16];
  strncpy(sentUid, pending_rfid_uid, sizeof(sentUid) - 1);
  sentUid[sizeof(sentUid) - 1] = '\0';

  int jsonLen = buildTelemetryJson(
    current_gas_raw,
    mqWarmingUp,
    sentPir,
    sentUid,
    temp_valid,
    current_temp_c
  );

  if (jsonLen <= 0 || jsonLen >= (int)sizeof(jsonBuf)) {
    logPrefix();
    Serial.println(F("EROARE serializare JSON: jsonBuf prea mic."));
    return;
  }

#if USE_SERIAL_FALLBACK
  bool delivered = sendTelemetrySerialFallback();
#else
  bool delivered = sendTelemetryHttp(jsonLen);
#endif

  // Curăță latch-urile STRICT după confirmare HTTP 200 validă (păstrând eventuale evenimente noi apărute între timp)
  if (delivered) {
    last_sent_gas_raw = current_gas_raw;
    if (sentPir) {
      noInterrupts();
      bool freshPir = pir_triggered;
      interrupts();
      if (!freshPir) {
        pending_pir = false;
      }
    }
    if (sentUid[0] != '\0' && strcmp(pending_rfid_uid, sentUid) == 0) {
      pending_rfid_uid[0] = '\0';
    }
  }
}
