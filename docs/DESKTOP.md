# Desktop App (Tauri 2) and Packaging

## Layout

```
apps/desktop/
  shell/index.html          loading / error page shown until the local service is ready
  src-tauri/
    Cargo.toml, build.rs, tauri.conf.json
    src/main.rs             spawns the service, waits for AICLIP_READY, single instance, clean shutdown
    icons/                  icon.ico / icon.png
resources/                  staged by `pnpm run stage` (never committed), copied into the installer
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
pnpm build:desktop                 # stages resources/, compiles the shell, builds the NSIS installer
node scripts/build-desktop.mjs --no-bundle     # exe only (quick check)
```

`scripts/build-desktop.mjs` always re-stages `resources/` first (`--skip-stage` to reuse it), so the desktop app carries exactly the same UI and service as the web build. Outputs: `D:\dev\target\aiclip\release\aiclip.exe` and `...\release\bundle\nsis\AIClip_<version>_x64-setup.exe`.

Note: pnpm 12 has a built-in `stage` command; the repo script is `pnpm run stage`.

### Toolchain (everything on D:)

Installed 2027-01-01, nothing on the system drive:

| Part | Where | Notes |
|---|---|---|
| Rust stable, host `x86_64-pc-windows-gnu` (minimal profile) | `D:\dev\rustup`, `D:\dev\cargo` | `rustup-init.exe -y --no-modify-path --profile minimal --default-host x86_64-pc-windows-gnu` with `RUSTUP_HOME`/`CARGO_HOME` set to D:. PATH is not modified. |
| MinGW-w64 (WinLibs GCC 16 + binutils, UCRT, zip) | `D:\dev\mingw64` | Rust's bundled `dlltool` needs `as`, which only a full MinGW provides (crates using `raw-dylib`, e.g. `windows-link`). SHA-256 checked. |
| Cargo target dir | `D:\dev\target\aiclip` | first build ≈ 13 min on an i5-10210U |
| Tauri tool cache (NSIS, WebView2 bootstrapper) | `D:\dev\tauri-cache` | `%LOCALAPPDATA%\tauri` is a junction to it, created by the build script |
| Tauri CLI | `apps/desktop/node_modules` (npm `@tauri-apps/cli`) | no `cargo install` needed |

The shell stores its logs and the WebView2 profile under the data root (`D:\AIClip Data\logs`, `D:\AIClip Data\webview`), using the same rule as the service (`AICLIP_DATA_DIR`, else `D:\AIClip Data` when a D: drive exists, else `%LOCALAPPDATA%\AIClip`).

CI alternative: GitHub Actions `windows-latest` (Rust + MSVC) can run `pnpm run stage` and `cargo tauri build`.

### Verified on the development machine (2027-01-01)

- `aiclip.exe` starts the bundled service with no console window, waits for `AICLIP_READY`, and opens the UI. The service listens on `127.0.0.1` only and answers 401 without the token.
- A second launch exits at once (exit 0); the first window stays, and there is still only one service.
- Closing the window stops the service: no `node.exe` is left after 1.2 s, and the log shows `shutting down (parent exited)`.
- The WebView2 profile is in `D:\AIClip Data\webview`, not under `%LOCALAPPDATA%`.
- NSIS installer `AIClip_0.1.0_x64-setup.exe` (227 MB): silent install (`/S /D=<dir>`) took 205 s (839 MB on disk). The installed app opens the current UI; even `/` answers 401 without the launch token. `uninstall.exe /S` removes the files, the Start-menu shortcut and the HKCU uninstall entry.

### Still open

- The NSIS installer on a clean Windows 10/11 VM (verified so far only on the dev machine, which already has WebView2): install, create a project, render a Remotion shot, export, offline launch. WebView2 is installed by the embedded bootstrapper when missing.
- The GNU linker warns `.rsrc merge failure: multiple non-default manifests` (two crates embed an app manifest). The app runs normally; with MSVC builds the warning does not occur.

### 在线更新（Online updates, since v0.2.0）

- 安装版启动约 8 秒后会安静地检查 `https://github.com/ZYB1313/AIClip/releases/latest/download/latest.json`；有新版本时弹窗询问，确认后下载、校验签名、关闭本地服务并以 passive 模式安装，装好后重新打开。设置页的"软件更新"也可以手动检查。项目、设置、密钥都不受影响。
- 也可以直接运行新的 `AIClip_x.y.z_x64-setup.exe` 覆盖安装（同一个 identifier，安装到原位置，数据保留）。
- 更新包必须签名：私钥在仓库外 `D:\Claude_projects\AIClip-signing\aiclip-updater.key`（无口令；**务必备份，丢了就无法再推送在线更新**，只能让用户手动重装一次新公钥的版本）。公钥写在 `tauri.conf.json → plugins.updater.pubkey`。`AICLIP_SIGNING_KEY` / `AICLIP_SIGNING_KEY_PASSWORD` 可以覆盖。
- 发布一个版本：
  1. 把 `tauri.conf.json`、`Cargo.toml`、根 `package.json` 的版本号一起改大。
  2. `node scripts/build-desktop.mjs --notes "更新说明"` → `D:\dev\target\aiclip\release\bundle\nsis\` 里得到 `AIClip_<v>_x64-setup.exe`、`.sig`、`latest.json`。
  3. `node scripts/publish-release.mjs`：用 GitHub CLI（装在 `D:\dev\gh`，`gh auth login` 之后）创建 `v<版本>` release 并上传这三个文件；没有 gh 时它会打印网页上传的步骤。
- 代理：更新检查读取 `HTTPS_PROXY` / `HTTP_PROXY`。
