# AIClip · VibeDeck

**VibeDeck** is a personal AI editing workbench for Windows. You drag in raw talking-head footage and references. An AI crew then produces reviewable project files and previews for the rough cut, music, storyboard, motion graphics and review. You approve at three gates: rough cut, storyboard and final cut.

It follows the "Vibe Motion" method: directing AI in natural language to make videos with code (FFmpeg + Remotion) inside a project folder that is the source of truth, rather than having AI operate editing software.

## Status

**Preparation.** There is no code yet. The plan has been reviewed and the open decisions are listed.

- Full plan: [`docs/plan/vibedeck-plan-en.md`](docs/plan/vibedeck-plan-en.md)
- Preflight review, decisions and slice 1 breakdown: [`docs/PREFLIGHT.md`](docs/PREFLIGHT.md)
- Rules for coding AIs: [`AGENTS.md`](AGENTS.md)

## Planned Shape

```text
Tauri 2 shell (WebView2)
  └─ bundled Node 24 service (Fastify, 127.0.0.1 only)
       ├─ web UI: Project Lobby / Rough Cut / Director's Room / Review Room / Asset Library
       ├─ FFmpeg · Remotion · SQLite (index, jobs, cache)
       └─ STT / LLM / VLM provider adapters
Project folder (01-文案与脚本 … 10-最终成片 + AGENTS.md) = source of truth
```

## Build Order

1. Local web vertical slice: import → transcribe → text-based rough cut → export
2. Music, storyboard and motion preview
3. Review, targeted fixes and vision QA
4. Final assembly and asset accumulation
5. Tauri shell and sidecar
6. Resource bundling and NSIS installer
7. Portability and optional extensions

Windows 10/11 x64 only for v1.
