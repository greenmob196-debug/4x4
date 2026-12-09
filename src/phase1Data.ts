import apiContractRaw from '../contracts/api_contract.json?raw';
import megaPinoutRaw from '../contracts/mega_pinout.json?raw';
import profilesRaw from '../profiles.json?raw';
import simNodeRaw from '../sim_node.py?raw';

export type Phase1SectionId = 'p1-contracts' | 'p1-pinout' | 'p1-profiles' | 'p1-simulator';

export type ProfileKey = 'senior' | 'child' | 'caregiver';

export interface TelemetryRequest {
  gas_raw: number;
  mq_warming_up: boolean;
  pir: boolean;
  rfid_uid: string | null;
  temp_c: number | null;
}

export interface TelemetryResponse {
  ok: true;
  alarm: boolean;
  relay: boolean;
}

export interface PinAllocation {
  peripheral: string;
  bus: string;
  pins: string[];
  voltage: string;
  notes: string;
}

export interface ReservedPinEntry {
  pins: string;
  reason: string;
}

export interface PinoutSpec {
  board: string;
  shield: string;
  conflict_audit: string;
  allocations: PinAllocation[];
  reserved_pins_do_not_use: ReservedPinEntry[];
}

export interface ProfilesDocument {
  schema_version: string;
  active_profile: ProfileKey;
  demo_mode: boolean;
  demo_mode_multiplier: {
    description: string;
    inactivity_seconds: number;
    watchdog_seconds: number;
    production_watchdog_seconds: number;
    cooldown_scale_factor: number;
  };
  rfid_roles: Record<string, { role: 'parent' | 'caregiver' | 'senior'; label: string }>;
  notifications: {
    telegram_enabled: boolean;
    alert_media_policy: 'metadata_only' | 'snapshot_on_critical';
    allowed_media_policies: string[];
    outbox_max_retries: number;
    outbox_retry_backoff_sec: number;
  };
  profiles: Record<
    ProfileKey,
    {
      display_name: string;
      description: string;
      rules: {
        gas_threshold: {
          enabled: boolean;
          raw_threshold: number;
          ignore_during_warmup: boolean;
          relay_on_trigger: boolean;
          severity: string;
          cooldown_seconds: number;
        };
        inactivity_seconds: {
          enabled: boolean;
          threshold_seconds: number;
          demo_override_seconds: number;
          reset_on_pir: boolean;
          reset_on_vision: boolean;
          relay_on_trigger: boolean;
          severity: string;
          cooldown_seconds: number;
        };
        pir_requires_rfid_window_sec: {
          enabled: boolean;
          window_seconds: number;
          allowed_roles: string[];
          relay_on_trigger: boolean;
          severity: string;
          cooldown_seconds: number;
        };
        vision_roi_alert: {
          enabled: boolean;
          require_person_and_motion: boolean;
          suppress_when_authorized_rfid: boolean;
          relay_on_trigger: boolean;
          severity: string;
          cooldown_seconds: number;
        };
      };
    }
  >;
}

export const PHASE1_RAW_FILES = {
  apiContract: apiContractRaw,
  megaPinout: megaPinoutRaw,
  profiles: profilesRaw,
  simNode: simNodeRaw,
};

export const PINOUT_SPEC: PinoutSpec = JSON.parse(megaPinoutRaw) as PinoutSpec;
export const PROFILES_DOC: ProfilesDocument = JSON.parse(profilesRaw) as ProfilesDocument;
export const API_CONTRACT_OBJ = JSON.parse(apiContractRaw) as {
  endpoints: {
    post_telemetry: {
      request_example: TelemetryRequest;
      response_200_example: TelemetryResponse;
      request_schema: Record<string, unknown>;
      response_200_schema: Record<string, unknown>;
    };
    post_vision: {
      request_example: Record<string, unknown>;
      response_200_example: Record<string, unknown>;
      request_schema: Record<string, unknown>;
      response_200_schema: Record<string, unknown>;
    };
  };
  websocket: {
    message_example: Record<string, unknown>;
    message_schema: Record<string, unknown>;
  };
};

export const ARDUINO_PIN_DEFINES = `// EdgeGuard Faza 1 — Arduino Mega 2560 + OSOYOO MEGA-IoT Shield (Zero-Conflict Pinout)
// Jumperii seriali ai shield-ului OSOYOO trebuie setați pe Hardware Serial1 (D18/D19).
#define ESP_SERIAL        Serial1  // D18 (TX1), D19 (RX1) — rezervat ESP-12S
#define SPI_MASTER_SS_PIN 53       // Menținut OUTPUT HIGH în setup() pentru Mega SPI Master
#define RFID_SS_PIN       48       // Header dedicat RFID OSOYOO (SDA/SS); MISO=50, MOSI=51, SCK=52
#define RFID_RST_PIN      49       // Header dedicat RFID OSOYOO (RST) — alimentare STRICT 3.3V!
#define PIR_INT_PIN       2        // INT4 hardware interrupt (D18-D21 sunt ocupate de Serial1/I2C)
#define MQ2_ANALOG_PIN    A0       // Citire ADC 0-1023 (evită A8/A9 — SoftwareSerial shield)
#define DHT11_DATA_PIN    22       // Digital dedicat pe bara extinsă
#define RELAY_CTRL_PIN    6        // Releu 1 canal (inițializat OFF înainte de pinMode)`;

/**
 * Evaluates a simulated telemetry payload against the active profile rules from profiles.json,
 * returning the exact HTTP 200 contract {"ok": true, "alarm": bool, "relay": bool} plus explanation.
 */
export function evaluateSimulatedTelemetry(
  profileKey: ProfileKey,
  payload: TelemetryRequest,
  lastAuthorizedRfidAtMs: number | null,
  nowMs: number
): { response: TelemetryResponse; triggeredRules: string[]; rfidRole: string | null } {
  const profile = PROFILES_DOC.profiles[profileKey];
  const rfidEntry = payload.rfid_uid ? PROFILES_DOC.rfid_roles[payload.rfid_uid.toUpperCase()] : undefined;
  const rfidRole = rfidEntry ? rfidEntry.role : payload.rfid_uid ? 'unknown' : null;

  const triggeredRules: string[] = [];
  let relay = false;

  // Rule 1: gas_threshold
  const gasRule = profile.rules.gas_threshold;
  if (gasRule.enabled) {
    const ignoredWarmup = gasRule.ignore_during_warmup && payload.mq_warming_up;
    if (!ignoredWarmup && payload.gas_raw >= gasRule.raw_threshold) {
      triggeredRules.push(
        `gas_threshold (${payload.gas_raw} >= ${gasRule.raw_threshold}, cooldown ${gasRule.cooldown_seconds}s)`
      );
      if (gasRule.relay_on_trigger) relay = true;
    }
  }

  // Rule 3: pir_requires_rfid_window_sec
  const pirRule = profile.rules.pir_requires_rfid_window_sec;
  if (pirRule.enabled && payload.pir) {
    const currentScanAuthorized = rfidRole !== null && pirRule.allowed_roles.includes(rfidRole);
    const recentAuthorized =
      lastAuthorizedRfidAtMs !== null &&
      nowMs - lastAuthorizedRfidAtMs <= pirRule.window_seconds * 1000;

    if (!currentScanAuthorized && !recentAuthorized) {
      triggeredRules.push(
        `pir_requires_rfid_window_sec (fără RFID [${pirRule.allowed_roles.join('/')}] în ${pirRule.window_seconds}s)`
      );
      if (pirRule.relay_on_trigger) relay = true;
    }
  }

  return {
    response: {
      ok: true,
      alarm: triggeredRules.length > 0,
      relay,
    },
    triggeredRules,
    rfidRole,
  };
}
