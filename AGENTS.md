# AGENTS.md: Rules for Coding AIs Working on This Repo

> This file is for the AIs that **build AIClip** (Codex, Claude Code, …).
> It is not the `AGENTS.md` that AIClip writes into each *video project*. That template will live at `seed/AGENTS.md` (plan Appendix B).

## What This Repo Is

**AIClip** is the repository for **AIClip**, a personal AI editing workbench for Windows. It is a Tauri 2 shell that hosts a local web UI, served by a bundled Node (Fastify) service. That service drives FFmpeg, Remotion, SQLite and STT/LLM/VLM APIs over a project folder that is the source of truth.

- Spec: [`docs/plan/aiclip-plan-en.md`](docs/plan/aiclip-plan-en.md). Read the relevant sections before working on a slice.
- Pre-work review, open decisions and slice breakdown: [`docs/PREFLIGHT.md`](docs/PREFLIGHT.md). Its Decisions log overrides the plan where they differ.
- Current stage: **slices 1–7 built and accepted**, plus voice-over work (GLM-ASR, AI voice-over, arranged rough cut, `pnpm accept:voice`), the post-production workspace (import wizard, manual timeline editing, program monitor, subtitle style, effect previews; `pnpm accept:post`), voice-over + footage auto B-roll with transcription hot words / batch replacement and material deletion, piece-level matching with user taste (想要/不要, rejected pieces), a source monitor for manual fills and multi-select / swap / slide on V2, matching v3 (shot-change sampling, picture needs, optional embeddings, learning from manual picks), a compound-clip editor (复合片段), shot copy/paste, repeat control (尽量不重复/适度/不限) and an FFmpeg fast path for plain footage shots (`pnpm accept:broll`) and signed online updates from GitHub Releases (see `docs/ACCEPTANCE.md`, `docs/DESKTOP.md`). Desktop shell compiles with a D:-only toolchain (`pnpm build:desktop`, `docs/DESKTOP.md`); open: clean-VM installer test and real AI providers (dev uses labelled mocks).

## Hard Constraints (from plan §9.3)

- Build and verify the local web vertical slice before wrapping it in Tauri. Don't package unverified features.
- No full NLE in v1: no colour grading, keyframe curves or professional multi-track.
- Models never edit binary video directly and never get a raw shell. They act only through whitelisted tools scoped to the project directory.
- No video-generation models for core text, data cards or transitions. Those are rendered by Remotion code.
- Vision models check verifiable layout and occlusion. They never replace human aesthetic judgement.
- Never fake API results. Without a key, use the explicit, visibly labelled mock/demo provider.
- Never hard-code model names or providers. Route through the adapter layer and settings.

## Definition of Done for Every Slice (from plan §9.2)

- It really starts and completes a demo. No static mocks or fake buttons.
- It really calls FFmpeg, Remotion and the API adapters.
- Critical paths have automated tests or a repeatable acceptance script.
- It has error handling, logging, retry and cost tracking.
- Every AI change is reversible. Raw footage and locked versions are never damaged.
- It is committed with startup instructions, acceptance results and known issues.

## Engineering Conventions

- **Package manager:** pnpm workspaces. **Language:** TypeScript (strict). **Runtime:** Node 24 LTS.
- **Frontend:** Vite + React SPA (not Next.js). **UI language:** Chinese, with every UI string in one dictionary module.
- **AI providers in development:** mock providers only, visibly labelled in the UI and in job records. The VLM adapter takes images + text and returns JSON; never call video-input APIs. Video understanding follows `docs/PREFLIGHT.md` R15.
- **Contracts:** Zod schemas in `packages/core` are the single source of truth for every project JSON file (`project.json`, `transcript.json`, `timeline.json`, `shot_plan.json`, `reviews.json`, effect `manifest.json`). Validate on every read and write.
- **Paths:** JSON inside a project stores only paths relative to the project root, or assetId/hash. Project folder names (`01-文案与脚本` … `10-最终成片`) come from one constants module. Test with paths containing spaces and CJK characters.
- **Binaries:** resolve FFmpeg, ffprobe and Chrome Headless Shell from `vendor/` (dev) or `resources/` (prod), never from system PATH. On Windows, spawn with no console window.
- **Time:** timeline and shot times are integer frames at the project fps. Transcripts use seconds. Convert only through `packages/core` helpers.
- **Writes:** JSON artifacts are versioned on write (old versions kept). Locked shots, timelines and raw files are read-only to the code paths that AI tools reach.
- **Network:** the server listens on `127.0.0.1` only and requires the per-launch token.

## Secrets and Media: This Repo Is Public

- Never commit API keys, tokens, `.env` files, logs that contain keys, raw footage, music, or downloaded reference videos.
- Sample material for tests lives outside the repo, referenced by environment variable (see `docs/PREFLIGHT.md` D2).
- API keys belong in Windows Credential Manager, or in dev in `%APPDATA%\AIClip`. Never in a project folder, the frontend, or logs.

## Workflow

- One branch per slice (`slice/<n>-<name>`). Merge to `main` after acceptance passes.
- When a decision changes the plan, add a row to the Decisions log in `docs/PREFLIGHT.md` in the same commit.
- Don't add dependencies with copyleft licenses (GPL/AGPL) to shipped code without noting it in the Decisions log.
