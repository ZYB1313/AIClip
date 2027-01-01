# Moving and Syncing Projects

A project folder is the source of truth. Everything inside it uses paths relative to the project root, so the folder can be copied, synced or moved to another drive or machine.

## What travels, what is rebuilt

| In the folder | Travels? | Notes |
|---|---|---|
| `project.json`, `assets.json`, `AGENTS.md`, `script.md`, `refs.md` | yes | |
| `02-口播素材/raw`, music, images, references | yes | raw files are read-only on disk; AIClip never rewrites them |
| transcript, rough-cut plan, timeline, captions, beatmap, audio plan, shot plan, reviews, QA, retro | yes | versioned JSON; old versions under `.aiclip/versions/` if you copy that folder too |
| `06-动效工程/remotion/src` (effects, custom shots) | yes | the project's own motion code |
| `09-预览与审片` previews, `10-最终成片` | yes | can be large; skip if you only need to keep editing |
| `02-口播素材/proxies` (720p proxies, thumbnails, waveforms) | no | rebuilt by **重建缓存** |
| `.aiclip/` (job history, caches, Remotion bundles) | no | recreated on open; bundles rebuild on the next render |
| `08-临时文件与缓存`, `06-动效工程/renders` | no | intermediate files |

The project's own `.gitignore` already lists the folders that do not travel, so a Git-synced project works the same way.

## How to move a project

- **From the app:** `POST /api/projects/:id/export-portable` with `{ "dest": "E:\\transfer" }` writes a copy without rebuildable data.
- **By hand (PowerShell):**
  ```powershell
  robocopy "D:\AIClip Projects\第3期" "E:\transfer\第3期" /E /XD .aiclip proxies "08-临时文件与缓存" node_modules renders
  ```
- On the other machine: **打开已有项目文件夹** in the lobby. If thumbnails or proxies are missing, the project reports it (`GET /api/projects/:id/health`) and **重建缓存** (`POST /api/projects/:id/rebuild-cache`) regenerates them from the raw files.

Verified by `pnpm accept:slice7` (7/7): copy to `D:\AIClip Data\temp\迁移 测试 …` (spaces + CJK), open, health check, rebuild, review copy, shot regeneration.

## What does not travel with a project

- **Settings** (`<data root>\config\config.json`, default `D:\AIClip Data\config`): providers, routes, render options, recent projects.
- **API keys**: Windows Credential Manager (service `AIClip`). Re-enter them on a new machine.
- **The cross-project effect library** (`<data root>\config\library\effects`): copy the folder to carry approved effects over.

## Porting the app itself

Windows-specific pieces, in case a macOS build is ever wanted: binary names and `resources/bin/win64` (`bin.ts`, `env.ts`), `windowsHide` spawn flags, the keyring backend (`@napi-rs/keyring` also supports macOS Keychain), default fonts (Microsoft YaHei), the `D:` data-root default, and the Tauri bundle target (NSIS → DMG).

## Optional extensions (plan §9.1, not built)

Local ASR (whisper.cpp through the STT adapter), batch product images, Skill batches, multi-AI collaboration, cloud GPU 3D. The adapter layer and job queue leave room for each; none is started.
