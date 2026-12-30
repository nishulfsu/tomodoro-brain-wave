# Tomodoro — Brainwave Edition

A zero-build, offline-ready Pomodoro PWA. Forked from [Tomodoro](https://github.com/lazy-guy/tomodoro) by lazy-guy and refactored into clean vanilla ES modules with CSS custom properties — no npm build pipeline, no external CDN runtime dependencies — and a Web Audio brainwave engine with five presets that replaces the upstream app's legacy ambient-sound generator.

## Features

- **Drift-proof timer** — remaining time is always computed from an end timestamp, so background-tab throttling never causes clock drift. Refresh mid-session and the live countdown is restored exactly, with quick `−5m` / `+5m` adjustments and optional Screen Wake Lock.
- **Focus / Short Break / Long Break** — configurable durations, long-break interval, daily focus goal progress bar, streak tracking, and optional autostart for consecutive rounds.
- **Brainwave audio engine** — binaural and isochronic synthesis modes, five built-in presets, custom tuning, customizable phase auto-switch (with per-task preset overrides), optional soft ambient masking layers (Pink / Brown / Rain), and four selectable completion chime styles with volume & preview. All transitions are click-free ramps; audio only starts from a user gesture.
- **Picture-in-Picture** — Document PiP with interactive Play/Pause and Skip buttons on Chromium, canvas-to-video fallback for Firefox and Safari.
- **Tasks & statistics** — create tasks with optional Pomodoro block estimates and default brainwave presets, log completed focus minutes per task, track daily goals & streaks, and view session totals.
- **Themes** — CSS custom properties with built-in and custom themes.
- **PWA & offline** — installable, precached by a versioned service worker, fully functional offline.
- **Cross-tab & optional LAN sync** — automatic multi-tab synchronization via `BroadcastChannel`, plus an optional zero-dependency LAN sync sidecar (`docker-compose.sync.yml`) for syncing across devices.
- **Export & backup** — one-click CSV/JSON session export plus full JSON backup/import.
- **Completion webhook** — optional fire-and-forget POST when a block completes.

## Audio Presets

| Preset | Beat frequency | Default carrier | Intended pomodoro use |
| ------ | -------------- | --------------- | --------------------- |
| Gamma  | 40 Hz          | 220 Hz          | Deep analytical work & complex problem solving |
| Beta   | 16 Hz          | 200 Hz          | Active focus & routine execution *(default; auto-picked for Focus)* |
| Alpha  | 10 Hz          | 180 Hz          | Calm focus, reading, or short breaks *(Short Break)* |
| Theta  | 6 Hz           | 150 Hz          | Long break decompression *(Long Break)* |
| Delta  | 2.5 Hz         | 120 Hz          | Deep rest / wind-down |

- **Binaural mode** plays the carrier frequency in one ear and carrier + beat in the other through stereo channel routing — **headphones required**.
- **Isochronic mode** smoothly pulses a single carrier — works fine on speakers.
- **Custom tuning**: beat frequency 1–50 Hz (0.5 Hz steps), carrier pitch 100–400 Hz (5 Hz steps).
- **Phase auto-switch** (opt-in): Focus → Beta, Short Break → Alpha, Long Break → Theta, with manual override at any time.
- Conservative default gain, an independent mute toggle, and 300–500 ms linear ramps on every start/stop/switch keep playback clean and safe.

## Keyboard Shortcuts

| Key   | Action                          |
| ----- | ------------------------------- |
| Space | Start / pause                   |
| R     | Reset                           |
| 1     | Focus                           |
| 2     | Short break                     |
| 3     | Long break                      |
| M     | Mute brainwave audio            |

Shortcuts are ignored while typing inside inputs, textareas, or selects.

## Picture-in-Picture

- **Chromium**: opens a Document Picture-in-Picture window with working Play/Pause and Skip buttons and the active task displayed inside the floating window.
- **Firefox / Safari / others**: falls back to the classic approach — a canvas-rendered timer captured as a video stream for the standard PiP API. If neither is available the app degrades gracefully without uncaught errors.

## PWA & Offline

The app ships a web app manifest and a service worker that precaches every module, stylesheet, and icon under a versioned cache key, so updates invalidate cleanly and the full app loads while offline.

> **HTTPS or localhost required**: PWA installation and desktop notifications only work over HTTPS (or `http://localhost`). For LAN or production hosting, put the app behind an HTTPS reverse proxy. Local development on `localhost` works without a certificate.

## Data, Export & Backup

Tasks, settings, session history, and the active timer snapshot are stored in `localStorage`. From Settings you can:

- Export session history as **CSV** or **JSON** (`date, task, mode, duration_sec`).
- Export a **full JSON backup** (settings + tasks + sessions) and re-import it later. Import validates the file and never leaves storage corrupt.

## Completion Webhook (optional)

Set a webhook URL in Settings and the app sends a fire-and-forget `POST` with a JSON body whenever a timer block completes naturally (skips never trigger it):

```json
{
  "event": "session_complete",
  "mode": "focus",
  "task": "Write launch post",
  "durationSec": 1500,
  "completedAt": "2026-12-29T16:00:00.000Z"
}
```

The request has a short timeout (5 s) and every failure mode resolves silently — a broken endpoint can never disrupt the timer.

**CORS note**: this is a cross-origin `POST` with `Content-Type: application/json`, which makes browsers send a CORS preflight. Your endpoint must answer the `OPTIONS` preflight and the actual `POST` with an `Access-Control-Allow-Origin` header covering the app's origin (or `*`) and allow the `POST` method and `Content-Type` header — otherwise the browser blocks delivery and the webhook never arrives.

## Run It

### Static hosting (no Docker)

Any static file server works — GitHub Pages, `python3 -m http.server 8470`, `npx serve`, or `npm start` (serves on port 8470). ES modules require HTTP(S): opening `index.html` via `file://` will not work.

### Docker

```bash
docker compose up --build -d     # http://localhost:8470
TOMODORO_PORT=3000 docker compose up --build -d   # custom host port

# Optional: enable LAN multi-device sync sidecar (proxied at /api/sync)
docker compose -f docker-compose.yml -f docker-compose.sync.yml up --build -d
```

The image is `nginx:alpine` serving the static files with explicit MIME types for `.js`/`.mjs` ES modules and `.webmanifest`. `sw.js`, `index.html`, and versionless JS/CSS/manifest assets are served `no-cache` (with `cache: 'reload'` during service-worker precaching) so updates ship immediately; icon and font assets are cached for 7 days.

## Tests

```bash
npm test                        # runs all suites
node --test tests/              # same, explicitly
node --test tests/timer.test.js # single suite
```

Requires Node.js ≥ 20. The project has zero runtime dependencies; tests use the built-in `node:test` runner.

## Project Structure

```
├── index.html               # single page shell
├── css/
│   ├── themes.css           # theme custom properties
│   └── app.css              # layout & components
├── js/
│   ├── ui.js                # DOM bindings, title/favicon, shortcuts
│   ├── timer.js             # drift-proof state machine
│   ├── audio-engine.js      # brainwave synthesizer & chime
│   ├── pip.js               # Document PiP + canvas fallback
│   ├── storage.js           # persistence, backup/restore, CSV/JSON
│   ├── webhook.js           # completion webhook client
│   └── sync.js              # cross-tab BroadcastChannel + optional LAN sync
├── server/
│   └── sync-server.js       # optional zero-dependency LAN sync sidecar
├── icons/                   # PNG icons + favicon.svg
├── sw.js                    # versioned service worker
├── site.webmanifest         # PWA manifest
├── Dockerfile               # nginx:alpine static image
├── nginx.conf               # MIME types, caching, fallback
├── docker-compose.yml       # local deployment
└── tests/                   # node:test suites
```

## Attribution & License

Forked from [Tomodoro](https://github.com/lazy-guy/tomodoro) © 2022 lazy-guy, based on upstream commit [`17a5091ae123a4ded92519c6c30e11fe4fb618c7`](https://github.com/lazy-guy/tomodoro/commit/17a5091ae123a4ded92519c6c30e11fe4fb618c7) ("Added autostart round settings"). The original MIT license is retained — see [LICENSE.md](LICENSE.md). Icons from [Material Icons](https://developers.google.com/fonts/docs/material_icons). The brainwave engine, Document PiP controller, modular rewrite, Docker packaging, and documentation are additions of this fork.

## License

[MIT](LICENSE.md)