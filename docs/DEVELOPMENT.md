# Development Guide

## Prerequisites

- Windows 10/11 x64, Node.js 24 LTS, pnpm (`npm i -g pnpm`)
- Bundled binaries are fetched, never taken from PATH:

```powershell
pnpm install
pnpm fetch:binaries
```

`vendor/` (gitignored) then holds FFmpeg/ffprobe 9.1 (SHA-256 pinned in `scripts/binaries.json`).

## Run

```powershell
pnpm build          # builds the web UI into apps/web/dist
pnpm start          # server on 127.0.0.1, first free port from 4317 upward
```

The server prints `VIBEDECK_READY http://127.0.0.1:<port>`. Windows reserves shifting port ranges
(see `netsh int ipv4 show excludedportrange protocol=tcp`), so the port is probed upward; in development
the actual port is written to `.dev-port`.

For UI work with hot reload run `pnpm dev` (server with `tsx watch` + Vite on http://127.0.0.1:5173,
which proxies `/api` to the port in `.dev-port`).

## Configuration

| What | Where |
|---|---|
| App settings | `%APPDATA%\VibeDeck\config.json` (override: `VIBEDECK_CONFIG_DIR`) |
| API keys | Windows Credential Manager, service `VibeDeck` (dev override: `VIBEDECK_KEY_<PROVIDER_ID>`) |
| Video projects | `D:\VibeDeck Projects` by default (override: `VIBEDECK_PROJECTS_ROOT` or 设置 page) |
| Test material | `D:\VibeDeck Samples` (override: `VIBEDECK_SAMPLES`), outside the repo |

AI providers default to the labelled **mock** provider (PREFLIGHT D1). Real providers are added on the
设置 page: an OpenAI-compatible endpoint (LLM / VLM / speech-to-text) or Anthropic (LLM / VLM).

## Test material

```powershell
node scripts/make-samples.mjs
```

Builds, outside the repo: a 27 s Chinese talking-head clip made with Windows TTS that contains a long
pause, a filler word, a repetition and an aborted retake; its known script as a mock-STT fixture; and a
64 s synthetic 120 BPM music track with intro/build/drop/outro.

## Tests

```powershell
pnpm test              # unit tests (vitest)
pnpm typecheck
pnpm accept:slice1     # end-to-end acceptance against the real server, FFmpeg and sample clip
```

Acceptance scripts boot the real server on a random port with an isolated config directory and write
projects to `D:\VibeDeck Projects\_acceptance\`. Results are recorded in `docs/ACCEPTANCE.md`.
