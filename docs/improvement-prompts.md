# EdgeGuard — Prompturi de implementare

Fiecare prompt e autonom: îl poți da unei sesiuni noi de Claude Code deschise în acest repo.
Ordinea recomandată: 1 → 2 → 3 → 4 → 5 → 6. Prompturile 1 și 2 sunt mici și pot merge împreună.

---

## Prompt 1 — Parola AP obligatorie + `.gitignore`

```
Lucrezi în repo-ul EdgeGuard (Raspberry Pi 4, FastAPI + Arduino Mega).

Problema: infra/rpi4/setup_ap_nmcli.sh are o parolă WPA2 implicită hardcodată
(AP_PASS="${AP_PASS:-EdgeGuard2026!}"), iar infra/rpi4/install_phase0.sh rulează scriptul
fără s-o seteze. Orice instalare pornește un AP cu o parolă publică. În plus, repo-ul nu are
.gitignore, deci .env (token Telegram, EDGE_API_KEY), events.db și node_modules pot ajunge în git.

Implementează:
1. setup_ap_nmcli.sh: elimină valoarea implicită pentru AP_PASS. Dacă AP_PASS lipsește sau e
   egală cu vechea valoare "EdgeGuard2026!", scriptul iese cu eroare clară (în română, ca restul
   mesajelor). Păstrează validarea 8–63 caractere.
2. install_phase0.sh: citește AP_PASS din mediu sau din /opt/edge_guard/.env (cheie nouă AP_PASS);
   dacă lipsește, oprește instalarea înainte de orice modificare de rețea, cu instrucțiuni.
3. .env.example: adaugă AP_SSID și AP_PASS (placeholder „replace_with_wpa2_passphrase”) cu comentariu.
4. src/infraGenerator.ts: verifică dacă generatorul de scripturi (generateNmcliScript,
   generateStandaloneInstaller, generateEnvExample) reproduce aceeași parolă implicită; aliniază-l
   la noul comportament și adaugă o regulă în validateConfig care respinge parola veche.
5. Creează .gitignore: .env, *.db, *.db-wal, *.db-shm, __pycache__/, *.pyc, venv/, .venv/,
   node_modules/, dist/, snapshots/, .DS_Store.

Criterii de acceptare: `bash -n` trece pe ambele scripturi; rularea setup_ap_nmcli.sh fără AP_PASS
eșuează înainte de orice apel nmcli; `npm run lint` trece (rulează `npm install` dacă e nevoie).
Nu face commit.
```

---

## Prompt 2 — Hub-ul servește kiosk-ul corect

```
În hub.py, INDEX_HTML_PATH implicit este BASE_DIR / "index.html". În rădăcina repo-ului,
index.html este intrarea Vite a configuratorului React (încarcă /src/main.tsx), nu dashboard-ul
kiosk. Kiosk-ul real e kiosk/index.html. Ruta GET / încearcă întâi INDEX_HTML_PATH, deci servește
pagina greșită când hub-ul rulează din repo.

Implementează:
1. Schimbă valoarea implicită la BASE_DIR / "kiosk" / "index.html" (EDGE_INDEX_HTML rămâne override).
2. În serve_kiosk_index, păstrează un fallback doar către kiosk/index.html; nu mai servi niciodată
   index.html din rădăcină.
3. Verifică infra/rpi4/install_phase0.sh și src/infraGenerator.ts: unde se presupune că
   /opt/edge_guard/index.html e kiosk-ul, aliniază la noua cale (sau documentează EDGE_INDEX_HTML
   în .env.example).

Criteriu: un test rapid cu fastapi.testclient.TestClient (client host 127.0.0.1) pe GET / întoarce
HTML-ul care conține un marcaj unic din kiosk/index.html. Nu face commit.
```

---

## Prompt 3 — Dependențe Python + deploy complet al aplicației

```
Repo-ul EdgeGuard nu are requirements.txt, iar infra/rpi4/install_phase0.sh instalează doar
infrastructura (AP, nftables, systemd). Nu creează /opt/edge_guard/venv, nu instalează pachete și
nu copiază codul aplicației, deși edge-core.service rulează /opt/edge_guard/venv/bin/python -m
uvicorn hub:app, iar edge-vision.service rulează /opt/edge_guard/vision.py.

Implementează:
1. requirements.txt (pentru hub + serial_bridge): fastapi, uvicorn[standard], httpx, pydantic>=2,
   pyserial, cu versiuni fixate (==) compatibile cu Python 3.11 (Bookworm).
2. requirements-vision.txt: opencv-python-headless, numpy. picamera2 vine din apt
   (python3-picamera2), deci venv-ul se creează cu --system-site-packages; documentează asta.
3. Pas nou de deploy în install_phase0.sh (sau script separat infra/rpi4/deploy_app.sh, apelat din
   installer), idempotent:
   - apt install python3-venv python3-picamera2 chromium (doar dacă lipsesc);
   - python3 -m venv --system-site-packages /opt/edge_guard/venv; pip install -r ambele fișiere;
   - copiază hub.py, vision.py, serial_bridge.py, profiles.json, kiosk/ în /opt/edge_guard
     (owner pi:pi), fără să suprascrie .env;
   - creează /var/lib/edge_guard cu owner pi.
4. Autostart kiosk: adaugă configurarea pentru sesiunea Wayland din Bookworm (labwc:
   ~pi/.config/labwc/autostart, plus fallback pentru wayfire.ini) care pornește
   /opt/edge_guard/start_kiosk.sh.
5. edge-core.service folosește EDGE_HOST/EDGE_PORT din EnvironmentFile în loc de 0.0.0.0:8000
   hardcodat (ex. ExecStart=/bin/sh -c 'exec ... --host "${EDGE_HOST:-0.0.0.0}" --port "${EDGE_PORT:-8000}"'
   sau rularea directă `python hub.py`, care deja le citește).
6. Oglindește modificările în src/infraGenerator.ts (generateCoreUnit, generateStandaloneInstaller).

Criterii: `bash -n` pe toate scripturile; `npm run lint` trece; README-ul primește o secțiune
„Instalare pe RPi” cu pașii exacți. Nu face commit.
```

---

## Prompt 4 — Persistența setărilor + respectarea profiles.json

```
În hub.py (clasa EdgeGuardHub și rutele /api/profile, /api/demo_mode, /api/policy,
/api/calibrate_mq), toate schimbările se țin doar în memorie și se pierd la restart. În plus,
câteva valori din profiles.json sunt ignorate în favoarea constantelor din cod:
- notifications.outbox_max_retries (cod: OUTBOX_MAX_RETRIES = 5)
- notifications.outbox_retry_backoff_sec (cod: nu există backoff; worker-ul reîncearcă la ~10s,
  deci un mesaj e marcat "failed" după ~50s de pană Telegram 5xx)
- demo_mode_multiplier.watchdog_seconds / production_watchdog_seconds (cod: constante 12/25)

Implementează:
1. Un fișier de stare runtime separat (ex. /var/lib/edge_guard/runtime_state.json, cale
   configurabilă prin EDGE_STATE_PATH, cu fallback lângă hub.py), în care se salvează atomic
   (scriere în fișier temporar + os.replace) active_profile, demo_mode, telegram_enabled,
   alert_media_policy și gas_threshold_override (per profil). La pornire se încarcă peste
   valorile din profiles.json. Nu modifica profiles.json (e config versionat).
2. Citește outbox_max_retries și watchdog-ul din profiles.json (constantele rămân doar ca default).
3. Backoff real în outbox: adaugă coloana next_attempt_at în alert_outbox (migrare idempotentă cu
   ALTER TABLE dacă lipsește), setată la now + outbox_retry_backoff_sec * 2^(retry-1) (cu plafon);
   fetch_pending_outbox selectează doar rândurile scadente. Worker-ul se trezește și la cea mai
   apropiată scadență.
4. Starea nodului "stale": la jumătate din timeout-ul watchdog setează node_status="stale"
   (fără alertă), la timeout complet "offline" ca acum.
5. În build_ws_snapshot elimină valorile inventate: ap_clients să reflecte realitatea (ex. numărul
   de IP-uri 192.168.4.x văzute în ultimele 60s) și wlan0_isolated să fie verificat efectiv
   (citește /proc/sys/net/ipv4/ip_forward == 0; dacă nu se poate citi, întoarce null). Ajustează
   kiosk/index.html să afișeze null ca „necunoscut”.

Respectă stilul existent: mesaje și comentarii în română, scrieri SQLite prin _lock + BEGIN
IMMEDIATE + asyncio.to_thread, timpi doar cu time.monotonic(). Nu face commit.
```

---

## Prompt 5 — Teste automate pentru hub + CI

```
Repo-ul EdgeGuard nu are niciun test. Adaugă o suită pytest pentru hub.py, fără hardware.

Implementează:
1. requirements-dev.txt: pytest, pytest-asyncio, httpx (versiuni fixate).
2. tests/conftest.py: fixture care setează EDGE_API_KEY, EDGE_SSD_MOUNT către un tmp_path
   nemontat, EDGE_FALLBACK_DB către tmp_path/events.db, EDGE_PROFILES_PATH către profiles.json,
   și importă hub abia după asta. Dezactivează sonda de rețea (monkeypatch pe
   active_net_probe_loop sau NET_PROBE_HOST) ca testele să nu iasă pe internet.
   Atenție: middleware-ul verifică request.client.host; TestClient raportează "testclient",
   deci folosește transport ASGI cu client=("127.0.0.1", 1234) sau ("192.168.4.20", 1234)
   după caz.
3. Teste de acces: rutele de control dau 403 de pe 192.168.4.20 și 200 de pe 127.0.0.1;
   /api/telemetry fără cheie → 401, cheie greșită → 401, de pe 10.0.0.5 → 403;
   /api/vision de pe 192.168.4.20 → 403.
4. Teste de validare: gas_raw 1024 → 422, câmp în plus → 422, rfid_uid "XYZ" → 422.
5. Teste pentru motorul de reguli (apel direct pe hub.process_telemetry / process_vision cu
   time.monotonic monkeypatched):
   - gaz peste prag declanșează alarmă critică + releu; sub (prag − 40) iese din histerezis;
     cooldown-ul blochează a doua alertă;
   - mq_warming_up=True ignoră gazul;
   - profil child: PIR fără RFID → alertă; PIR după card de părinte în fereastră → fără alertă;
   - RFID: check-in, check-out, debounce 3s, card necunoscut → eveniment warning;
   - acknowledge oprește alarma și releul; în Demo Mode resetează cooldown-urile;
   - calibrate_mq: 400 fără telemetrie, apoi prag = gas_raw + 150 (plafonat la 1023).
6. Test pentru is_safe_snapshot_path (path traversal: "/var/lib/edge_guard/snapshots/../../etc/passwd").
7. .github/workflows/ci.yml: job Python 3.11 (pip install -r requirements.txt -r requirements-dev.txt;
   pytest) și job Node 20 (npm ci sau npm install; npm run lint; npm run build). Adaugă
   package-lock.json generat prin npm install.

Toate testele trebuie să treacă local. Dacă un test descoperă un bug real în hub.py, raportează-l
separat în loc să ajustezi testul ca să treacă. Nu face commit.
```

---

## Prompt 6 — Documentație și curățenie

```
Repo-ul se numește „4x4”, dar conține EdgeGuard. README.md și metadata.json descriu
„a focused 4x4 logic puzzle studio”, ceea ce nu are legătură cu proiectul.

Implementează:
1. README.md complet, în română: ce este EdgeGuard; diagrama arhitecturii (Mermaid:
   Arduino Mega/ESP-12S → AP wlan0 192.168.4.1 → hub.py :8000 ↔ vision.py :8001 → kiosk Chromium,
   Telegram prin outbox); tabel componente/fișiere; matricea de acces pe rute (din hub.py);
   pașii de instalare pe RPi; rulare locală fără hardware (hub + sim_node.py); configuratorul
   React (npm install, npm run dev); verificarea pre-demo cu verify_demo.sh; Plan B USB serial.
2. metadata.json: nume și descriere reale pentru EdgeGuard.
3. vision.py: câmpul person_present e derivat doar din mișcare (frame differencing). Documentează
   clar această limitare în docstring, în README și în Phase3Workspace.tsx; nu schimba contractul
   JSON (contracts/api_contract.json).
4. Verifică că textele din src/components/*Workspace.tsx sunt în acord cu modificările din
   prompturile anterioare (calea kiosk, deploy, persistență) dacă acestea au fost deja aplicate.

Criteriu: `npm run lint` trece; linkurile relative din README duc la fișiere existente.
Nu face commit.
```

---

## Opțional — Refactorizarea hub.py (după ce testele din Promptul 5 există)

```
hub.py are ~1600 de linii într-un singur fișier. Împarte-l într-un pachet edgeguard/ cu module:
config.py (env, constante, load_env_file), models.py (Pydantic), store.py (SQLiteStore),
rules.py (EdgeGuardHub: reguli, CareLedger, acknowledge, calibrare), workers.py (watchdog,
net probe, outbox), api.py (FastAPI app, middleware, rute). Păstrează hub.py ca shim care face
`from edgeguard.api import app`, ca edge-core.service (uvicorn hub:app) și importurile
`?raw` din src/components/Phase2AWorkspace.tsx să funcționeze în continuare (sau actualizează-le).
Comportamentul trebuie să rămână identic: toată suita pytest trece fără modificări de aserțiuni.
Nu face commit.
```
