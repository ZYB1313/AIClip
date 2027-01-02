# AIClip

**AIClip** is a personal AI editing workbench for Windows. You drag in raw talking-head footage, music and references. An AI crew produces reviewable project files and previews for the rough cut, music, storyboard, motion graphics and review. You approve at three gates: rough cut, storyboard and final cut.

It follows the "Vibe Motion" method: directing AI in natural language to make videos with code (FFmpeg + Remotion) inside a project folder that is the source of truth, rather than having AI operate editing software.

## Status

All seven slices of the plan are built and accepted on the development machine (results in [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)):

| Slice | What works | Acceptance |
|---|---|---|
| 1 Rough cut | import → proxies → transcript → deletion suggestions (fillers, repeats, retakes, long pauses) → text-based editing → locked timeline → subtitled export | 17/17 |
| 2 Music, storyboard, motion | beat/section analysis, music plan (entrances, climax, pauses), 7-intent storyboard, 8 Remotion effect templates, per-shot 720p previews, custom components when no template fits | 16/16 |
| 3 Review and QA | point/region/global comments → shot, targeted re-render with A/B, version history, measured + vision QA on contact sheets, Markdown export | 15/15 |
| 4 Final and accumulation | 1080p final (BGM ducking, loudness normalisation, SRT/burn-in, cover), final lock, effect library, retro → AGENTS.md rules as a diff, Skill export, cost report | 15/15 |
| 5–6 Desktop | Tauri 2 shell source; staged `resources/` (Node, FFmpeg, Chrome Headless Shell, server, UI) verified in production mode with a bare PATH | 7/7 |
| 7 Portability | portable copy, health check, cache rebuild, keeps working at a new path | 7/7 |
| Post-production | workflow 素材 → 粗剪 → 动画 → 特效 → 字幕 → 审片; import wizard (role + order per file); Premiere-style timeline after the rough cut (razor, ripple delete/trim, reorder, B-roll on V2, music, captions, undo/redo); live program monitor in the browser; subtitle styles; hover previews for every effect and transition | 24/24 |
| Voice-over + footage | delete/fold material; transcription hot words and batch replacement (word timing kept); subtitle punctuation as spaces; footage content analysis (vision model on frames) and 按口播自动配画面: a voice-only cut gets B-roll matched to each sentence on V2, one undoable edit | 29/29 |
| Motion toolkit | 15 templates incl. picture-in-picture, split screen, art text, keyframe layers, code animation, path annotation, lower third; keyframes on any layer; 13 transitions; form-based inspector with presets and instant in-browser preview | 20/20 |

**Desktop:** the Tauri shell compiles on the dev machine with a toolchain kept entirely on D: (`pnpm build:desktop`, see [`docs/DESKTOP.md`](docs/DESKTOP.md)). Window, single instance and clean shutdown are verified. Still open: an installer test on a clean VM. AI providers run as the visibly labelled **mock** provider during development; real OpenAI-compatible and Anthropic adapters exist and are configured in Settings.

## Run (development)

```powershell
pnpm install
pnpm fetch:binaries                              # FFmpeg into vendor/ (checksummed)
cd packages/renderer; node fetch-browser.mjs; cd ../..   # Chrome Headless Shell for Remotion
node scripts/make-samples.mjs                    # synthetic test footage + music in D:\AIClip Samples
pnpm build; pnpm start                           # http://127.0.0.1:4317 (or the next free port)
```

Acceptance: `pnpm accept:slice1` … `accept:slice4`, `accept:slice7`, `accept:motion`, `accept:voice`, `accept:post`, `accept:broll`, `pnpm run stage && pnpm accept:desktop`. Unit tests: `pnpm test`.

Data: projects in `D:\AIClip Projects`; settings, caches, logs and temp files in `D:\AIClip Data` (override with `AICLIP_DATA_DIR`). API keys go to Windows Credential Manager. Nothing is written to the system drive by default.

## Shape

```text
Tauri 2 shell (WebView2)                      apps/desktop
  └─ bundled Node 24 service (Fastify, 127.0.0.1, per-launch token)   apps/server
       ├─ web UI: Lobby / Rough Cut / Director / Review / Assets       apps/web
       ├─ FFmpeg · Remotion (shared runtime) · SQLite per project
       └─ STT / LLM / VLM adapters (mock, OpenAI-compatible, Anthropic)  packages/ai
Project folder (01-文案与脚本 … 10-最终成片 + AGENTS.md) = source of truth  packages/core (schemas)
```

## Docs

- Plan: [`docs/plan/aiclip-plan-en.md`](docs/plan/aiclip-plan-en.md) · Preflight and decisions log: [`docs/PREFLIGHT.md`](docs/PREFLIGHT.md)
- Motion toolkit: [`docs/MOTION.md`](docs/MOTION.md)
- Development: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) · Desktop and packaging: [`docs/DESKTOP.md`](docs/DESKTOP.md) · Moving projects: [`docs/PORTABILITY.md`](docs/PORTABILITY.md)
- Rules for coding AIs: [`AGENTS.md`](AGENTS.md)

Windows 10/11 x64 only for v1.
