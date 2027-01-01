# Desktop App (Tauri 2) and Packaging

## Layout

```
apps/desktop/
  shell/index.html          loading / error page shown until the local service is ready
  src-tauri/
    Cargo.toml, build.rs, tauri.conf.json
    src/main.rs             spawns the service, waits for AICLIP_READY, single instance, clean shutdown
    icons/                  icon.ico / icon.png
resources/                  staged by `pnpm stage` (never committed), copied into the installer
  runtime/node.exe          Node 24
  server/main.mjs           bundled service (workspace packages inlined) + production node_modules
  web/                      built UI
  bin/win64/                ffmpeg.exe, ffprobe.exe
  chrome-headless-shell/    Remotion's renderer browser
  seed/, fonts/, THIRD_PARTY.md
```

## The shell ↔ service contract

| | |
|---|---|
| Start | `resources/runtime/node.exe resources/server/main.mjs`, cwd `resources/server`, no console window |
| Environment | `AICLIP_MODE=production`, `AICLIP_TOKEN=<random per launch>`, `AICLIP_RESOURCES_DIR`, `AICLIP_WEB_DIR`, `AICLIP_LOG_DIR` |
| Ready | the service prints `AICLIP_READY http://127.0.0.1:<port>` (it probes upward from 4317 past Windows' reserved ranges) |
| Auth | the window opens `<url>/?token=<token>`; the service sets an HttpOnly cookie and redirects to a clean URL. API calls without cookie/header get 401 |
| Stop | the shell closes the service's stdin; the service shuts down by itself. The shell kills it after 5 s if it is still running |
| Logs | `<data root>\logs\service.log` (stdout + stderr) |

`pnpm accept:desktop` starts the staged service exactly this way, with a PATH that has no Node, FFmpeg or Chrome, runs a full offline job (project → import → transcribe → rough cut → Remotion shot → 1080p final) and checks that closing stdin leaves no Node process behind. Result on 2026-12-31: **7/7 PASS**.

## Build

```powershell
pnpm stage                      # resources/ (≈ 835 MB), all on the repo drive
cd apps/desktop/src-tauri
cargo tauri build               # NSIS installer in target/release/bundle/nsis
```

### Toolchain (not installed on the development machine)

Tauri needs Rust and, officially, the MSVC C++ Build Tools. The MSVC tools put several GB on C: even when installed elsewhere. This machine's C: drive is nearly full, so the shell has not been compiled here yet. Options:

1. **Rust on D: only** (no system-drive use):
   ```powershell
   $env:RUSTUP_HOME = 'D:\dev\rustup'; $env:CARGO_HOME = 'D:\dev\cargo'
   # rustup-init.exe from https://rustup.rs, then:
   rustup-init.exe -y --default-host x86_64-pc-windows-gnu --profile minimal
   cargo install tauri-cli --version "^2"
   ```
   The `windows-gnu` target ships its own linker, so no MSVC is needed. Keep `CARGO_TARGET_DIR` on D: too (`$env:CARGO_TARGET_DIR='D:\dev\target'`).
2. **Build on another machine or in CI** (GitHub Actions `windows-latest` has Rust + MSVC): run `pnpm stage` there, then `cargo tauri build`.

### Still to verify once the shell compiles

- Double-click opens an independent window; a second launch focuses the first (single instance).
- Closing the window leaves no `node.exe` (the contract above is already verified from the Node side).
- The NSIS installer on a clean Windows 10/11 VM: install, create a project, render a Remotion shot, export, offline launch. WebView2 is installed by the embedded bootstrapper when missing.
