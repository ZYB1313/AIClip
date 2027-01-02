# Preflight: Before Any Code Is Written

Status as of 2026-12-31. This file reviews the plan in [`plan/aiclip-plan-en.md`](plan/aiclip-plan-en.md) against this machine and the current toolchain. It lists the changes I recommend, the decisions only you can make, and the first slice broken into tasks.

The plan remains the spec. Where this file recommends a change, the change is adopted only once you approve it, and then it gets recorded in the "Decisions log" at the bottom.

---

## 1. Machine and Toolchain Check

| Item | Found | Needed for | Action |
|---|---|---|---|
| Git | 2.55.0 | all | ✓ |
| GitHub auth | SSH works as `ZYB1313` | push | ✓ (remote uses SSH) |
| Node.js | **v24.21.0** | slice 1+ | ✓ Plan says Node 22; I recommend Node 24 LTS (see R3) |
| pnpm | missing | slice 1 | `corepack enable pnpm` |
| FFmpeg / ffprobe | missing | slice 1 | Put a pinned build in `vendor/bin/win64/` (gitignored), not on PATH. The app uses the same lookup in dev and prod |
| Python | 3.12.10 | only if a librosa sidecar is chosen | optional |
| Rust / cargo | missing | slice 5 (Tauri) | install later, with `CARGO_HOME`/`RUSTUP_HOME` on D: |
| MSVC C++ Build Tools | missing | slice 5 (Tauri), native addons | install later |
| WebView2 | 159.0 | slice 5 | ✓ |
| Codex CLI | 0.156.0 | optional CLI adapter | ✓ |
| GitHub CLI `gh` | missing | optional (PRs) | optional |

**Hardware:** Intel i5-10210U (4C/8T), 15.8 GB RAM, Intel UHD + GeForce MX250.

- Remotion renders run in headless Chrome on the CPU. A 1080p full-video render will be slow on this machine, so the design should render only the shots that change (see R5). The default render concurrency should be 1–2.
- The MX250 has no NVENC hardware encoder. The Intel UHD has Quick Sync (`h264_qsv`), which may speed up proxy generation. Encoding falls back to `libx264`.
- Local Whisper on a 2 GB MX250 is impractical. Start with cloud speech-to-text, and keep local ASR as a later option.

**Disk:** C: has **10.8 GB free** and D: has **39.2 GB free**.

- C: is too tight for Rust plus the MSVC Build Tools (several GB, much of it on C: even when the install goes to D:). Free up space on C: before slice 5.
- Keep video projects on D:, for example `D:\AIClip Projects`, rather than the plan's default `Documents\…`. Raw footage, proxies and renders take a few GB per project.

**Repository:** `github.com/ZYB1313/AIClip` is **public**. Never commit API keys, `.env` files, raw footage, client material or downloaded reference videos. `.gitignore` already excludes media and runtime state.

---

## 2. Plan Review: Recommended Adjustments

Each item gives a recommendation and the reason for it. Items marked **[decide]** are also listed in §3.

**R1. Frontend: use a Vite + React SPA instead of Next.js. [decide]**
Fastify already serves the UI from `127.0.0.1`. Next.js static export (`output: 'export'`) drops Next's server features: route handlers, middleware, and dynamic routes without `generateStaticParams`. That leaves only build complexity. A Vite + React + TypeScript SPA with TanStack Router/Query, Zustand, Tailwind and shadcn/ui gives the same UI with faster builds and a simpler `resources/web/` export. The plan's stack table already lists "Vite/Next build".

**R2. SQLite: use Node's built-in `node:sqlite` behind a thin repository interface.**
It needs no native addon, so there is no ABI matching against the bundled Node and no need for MSVC. It has needed no flag since Node 22.13, but it is not yet marked stable, so keep it behind a small interface that can switch to `better-sqlite3`. Use Drizzle only if it supports this driver when slice 1 starts. The database is only an index, job queue and cache, so plain SQL is fine.

**R3. Bundle Node 24 LTS rather than Node 22.**
Node 24 is installed here and is the current LTS line. Node 22 is already in maintenance.

**R4. Remotion: one shared runtime in the app; each project folder holds only sources.**
If every project's `06-动效工程/remotion/` needed its own `npm install`, the packaged app would need npm and a network connection for each project. Instead:

- The app ships `remotion`, `@remotion/bundler`, `@remotion/renderer`, the effect library and TypeScript.
- A project keeps `src/shots/*.tsx`, `src/effects/`, props JSON and `public/`. The app bundles these with its own module resolution and caches the bundle by source hash.
- The app writes a `package.json` pinned to its Remotion version, so you can still "eject" a project and open it in Remotion Studio, Codex or Claude Code by running `pnpm install` there.
- AI-written components are typechecked with the bundled TypeScript before rendering.

**R5. Final assembly: render per-shot segments, then use FFmpeg to concatenate and mix.**
Each motion shot renders as a full-frame segment. When a shot overlays the speaker, its composition includes the A-roll clip underneath (`<OffthreadVideo>`), so no alpha channel is needed. Each segment is cached by hash (shot props, component source, assets, Remotion version).

FFmpeg then:
- concatenates A-roll segments and rendered shot segments (all encoded with identical settings);
- builds dialogue audio as one continuous track from the EDL, not from the segments, so there are no gaps at boundaries;
- mixes BGM with ducking and SFX, and applies loudness normalization.

This gives partial re-render (Review Room) for free and suits a CPU-bound machine. A whole-video Remotion render remains a fallback.

**R6. Rough-cut detection must not rely on the transcript alone.**
Whisper-family ASR tends to "clean up" speech by dropping 嗯/啊/那个, repetitions and false starts, which are exactly what the rough cut must find. Combine three signals:

1. ASR word or character timestamps.
2. Audio-level pause detection (FFmpeg `silencedetect` or a VAD).
3. LLM judgement on slips and retakes.

Snap cut points to silence with small handles (about 60–120 ms) and short audio crossfades to avoid clicks. Choose the ASR provider by testing it on your real footage (§3, D1).

**R7. "Actually listen to the music" means DSP features plus LLM reasoning.**
A text LLM cannot hear a file. The Music Director should:

1. compute beats, onsets, RMS energy and section boundaries into `beatmap.json`;
2. let the LLM plan `audio_plan.json` from those features plus the voiceover analysis;
3. optionally call an audio-capable model later.

For the analyzer, start with FFmpeg-decoded PCM and a small JS analyzer (onset envelope, tempo, energy, novelty-based sections) behind the `beatmap.json` contract. Move to a Python librosa sidecar only if quality on your BGM is not good enough, because packaging Python, numpy and librosa into the installer is heavy. Note that essentia.js is AGPL-3.0, so check its license before using it.

**R8. Media normalization and time base.**
- Phone footage is often HEVC and variable frame rate. Proxies are 720p H.264, constant frame rate at the project fps, short GOP, with `+faststart`, so browser seeking is frame-accurate.
- Fastify serves media with HTTP Range.
- Timeline and shot times are stored as **integer frames** at the project fps. Transcript stays in seconds. Conversion lives in `packages/core`. This avoids float drift between FFmpeg, the browser and Remotion.

**R9. Keep the Chinese project folder names, and handle them carefully.**
They are faithful to the blogger's structure and readable for you and for any AI working in the folder. Precautions:
- Define the names once, in a constants module in `packages/core`.
- Test with paths containing spaces and CJK characters from day one.
- Run FFmpeg with `cwd` set and relative paths for filters such as `subtitles=`, whose path escaping on Windows is fragile.

**R10. Local token: don't leave it in the URL.**
Tauri opens `/?token=…`. The server exchanges the token for an HttpOnly cookie and redirects to a clean URL, so the token does not linger in history or logs.

**R11. API key storage.**
`keytar` is archived. Use `@napi-rs/keyring`, which has prebuilt binaries and reaches Windows Credential Manager. In dev before Tauri exists, a config file under `%APPDATA%\AIClip` is acceptable, never inside the repo or a project.

**R12. AI provider adapters.**
Build an **OpenAI-compatible** adapter first, because many providers expose compatible endpoints, then an Anthropic-native one, plus a clearly labelled **mock provider** for tests and keyless demos. Every structured call goes through Zod validation with one repair retry. Settings includes an HTTP proxy field in case overseas APIs need one. No model names are hard-coded; routing is per task in settings.

**R13. Raw import: copy by default.**
Copy files into `02-口播素材/raw/`, hash them, and mark them read-only. This keeps projects portable. A "move" option helps with the tight disk space. Referencing files outside the project breaks portability, so it is not the default.

**R14. Licensing notes, for when distribution comes up.**
- Remotion uses its own license. It is free for individuals and small companies (up to 3 people), so personal use is fine, but check before any commercial distribution.
- FFmpeg builds are GPL or LGPL depending on the build.
- Confirm the exact LXGW font and its license. CJK fonts are 10–20 MB each.
- Video Review for AI is MIT, so its interaction and export format can be referenced.

**R15. Video understanding through an image-input vision API.**
No video is ever sent to a model. FFmpeg turns video into images and numbers. The vision model reads the images, and the numbers cover what vision is weak at.

1. **Measure first, without AI.** Shot boundaries (`scdet` scene score), black frames (`blackdetect`), frozen frames (`freezedetect`), loudness (`ebur128`), silence, shot durations and cut rhythm, and dominant colours are computed exactly. They are sent to the model as text facts alongside the images.
2. **Sample by content, not uniformly.** Take one frame per detected shot, plus extra frames inside long shots (sparse for talking heads, about every 5–10 s). Pick the sharpest frame near each sample point, and drop near-duplicates by perceptual hash.
3. **Pack frames.** Contact sheets (e.g. a 3×3 grid) carry a timecode burned into each cell, so one image covers many moments and the model can cite times. Motion strips (4–8 frames from about 1 s, in one row) are used where movement matters: reference clips and our own renders.
4. **Fuse context.** Each request carries the transcript text aligned to the frames' time range, the measured facts, and a strict JSON schema to fill.
5. **Coarse to fine.** The first pass reads the sheets. A second pass on one full-resolution frame or crop runs only when the first pass flags small text, a face near the subtitles, or low confidence.
6. **Cost.** Results are cached by frame hash + prompt + model. A cheap model does bulk tagging, and a strong model handles reference analysis and QA. Each job has frame and call caps.

How each use case applies this:

| Use | Sampling | What vision answers | What measurement answers |
|---|---|---|---|
| Raw talking head | sparse | framing, face position (subtitle safe area), background, on-screen text | pauses, loudness |
| Reference clips | dense, motion strips per shot | camera movement, composition, typography, style → shot-language summary | cut rhythm, shot durations, palette |
| Our renders (QA) | exact frames from the shot plan (first, last, text-in) via `renderStill` | layout, overflow, occlusion, style drift | black, frozen, silent, clipping |
| Asset library | one-time tagging | content tags for search | duration, resolution |

Limits: the model cannot hear, still frames cannot judge easing or motion feel, and events between samples can be missed. Motion feel stays a human call in the Review Room.

---

## 3. Decisions Needed From You

| # | Decision | Status |
|---|---|---|
| D1 | AI providers | **Decided:** develop against mock providers only. The VLM is an **image-input** vision API; no video-input APIs (see R15). Real providers are plugged in later through the adapters |
| D2 | Sample material for acceptance tests | **Decided:** outside the repo, e.g. `D:\AIClip Samples\`, referenced by the `AICLIP_SAMPLES` env var |
| D3 | Frontend framework (R1) | **Decided:** Vite + React SPA |
| D4 | UI language | **Decided:** Chinese UI, all strings in one dictionary |
| D5 | Default root for the *video projects* AIClip creates (not this code repo) | **Decided:** `D:\AIClip Projects`, outside the repo (changeable on first launch) |
| D6 | Repo visibility and license | **Open:** public with no license today (all rights reserved) |

---

## 4. Slice 1 Task Breakdown (Local Web Vertical Slice)

Goal from the plan (§9.1): real footage → project → transcription → deleting a sentence changes the timeline → export a subtitled rough cut. No fake buttons.

1. **Workspace skeleton.** pnpm workspace (`apps/web`, `apps/server`, `packages/core`, `packages/ai`), strict TypeScript, ESLint/Prettier, Vitest, one `pnpm dev` that starts both apps.
2. **Contracts first.** Zod schemas in `packages/core` for `project.json`, `transcript.json`, `roughcut-plan.json`, `timeline.json`, plus folder-name constants and frame/second helpers. Unit-tested.
3. **Binary resolution.** `resolveBinary('ffmpeg' | 'ffprobe')` from `vendor/` in dev and `resources/` in prod, never PATH. A fetch script downloads pinned versions and verifies checksums.
4. **ProjectService.** Create the folder tree 01–10, seed `AGENTS.md`, `project.json` and `.aiclip/`. Import raw files (copy, hash, read-only). Version-on-write for JSON artifacts.
5. **JobQueue + SSE.** SQLite-backed queue with progress, logs, retry, cost fields and cache key (input hash + params + model). `GET /api/jobs/:id/events`.
6. **Ingest job.** ffprobe, then the 720p CFR short-GOP proxy, thumbnails or filmstrip, waveform peaks JSON, and the index.
7. **Transcribe job.** STT adapter (one real provider and a labelled mock), then `transcript.json`, cached by audio hash.
8. **Rough-cut plan job.** `silencedetect` plus LLM suggestions produce deletions with reason, confidence and colour (red/yellow/gray), following prompt A4.
9. **Rough Cut Room UI.** Transcript list, click to seek, strike-through to delete, accept-all/review-one, and a player that previews the edit by skipping deleted ranges on the proxy (no render needed). Timeline strip with A-roll and subtitles.
10. **Apply, lock and export.** Write `timeline v1` (locked, versioned). FFmpeg exports `roughcut.mp4` and `.srt` remapped to the new timeline.
11. **Acceptance script.** Runs end to end on the D2 sample. Checks with ffprobe that the output duration matches the kept ranges and that SRT cue times fall inside the kept speech. Results are recorded in the PR.

---

## 5. Working Agreement

- One branch per slice (`slice/1-rough-cut`, …), merged to `main` after its acceptance passes.
- Every slice meets the plan's Definition of Done (§9.2) and hard constraints (§9.3), which are restated in the root `AGENTS.md`.
- Commit messages: imperative subject line, with the body saying what was verified.

---

## Decisions Log

| Date | Decision | Notes |
|---|---|---|
| 2026-12-31 | Repo initialized, `main` branch, SSH remote | Plan copied to `docs/plan/` |
| 2026-12-31 | Recommendations R1–R15 adopted | Overrides the plan where they differ (Vite instead of Next.js, Node 24, `node:sqlite`, shared Remotion runtime, segment render + FFmpeg assembly, frame-based time) |
| 2026-12-31 | D1: mock providers during development; image-input VLM only | Video understanding is built from frames + FFmpeg measurements (R15) |
| 2026-12-31 | D2: sample material outside the repo | `AICLIP_SAMPLES` env var |
| 2026-12-31 | D3: Vite + React SPA; D4: Chinese UI | |
| 2026-12-31 | D5: video projects default to `D:\AIClip Projects` | Replaces the plan's `Documents\AIClip Projects` default; user can change it on first launch |
| 2026-12-31 | Product renamed VibeDeck → **AIClip** | Package scope `@aiclip/*`, env vars `AICLIP_*`, ready line `AICLIP_READY`, project state folder `.aiclip/`, keyring service `AIClip`; sample and project folders moved to `D:\AIClip Samples` / `D:\AIClip Projects` |
| 2026-12-31 | All app data (settings, caches, logs, temp incl. Remotion frames and Chrome profiles) under one data root, default `D:\AIClip Data` when D: exists | User asked not to use the system drive; `AICLIP_DATA_DIR` overrides; API keys stay in Windows Credential Manager. The server points `TEMP`/`TMP` at `<data root>\temp` on start |
| 2026-12-31 | Shot previews are rendered 720p MP4s (4 stills + video), not an in-browser `@remotion/player` | The player would have to compile each project's own Remotion code in the browser; rendered previews are what the final uses and cost ~20 s per shot |
| 2026-12-31 | FFmpeg ships as the gyan.dev GPL "essentials" build, as separate executables | Invoked on the command line only (aggregation, not linking); license + source links in `resources/THIRD_PARTY.md`. Swap to an LGPL build if the app is ever distributed commercially |
| 2026-12-31 | Slice 5/6 verified up to the Rust boundary | Tauri shell source is in `apps/desktop`; the Node side of the shell contract and the staged `resources/` are verified by `pnpm accept:desktop`. Compiling the shell and the NSIS installer needs a Rust toolchain, which this machine does not have (see `docs/DESKTOP.md`) |
| 2026-12-31 | UI redesign: "editing desk" visual language | Warm graphite surfaces and hairlines instead of blue boxed panels; bone-white primary actions; one vermilion accent for cuts, playhead and render/export; serif titles, monospace timecodes; numbered workflow rail and step indicator; no emoji icons. Tokens live in `apps/web/src/styles.css` |
| 2027-01-01 | Desktop built with Rust windows-gnu + WinLibs MinGW, all on D: | MSVC Build Tools would put GBs on the full C: drive. The GNU toolchain needs a full MinGW for `dlltool`/`as`. `scripts/build-desktop.mjs` sets every Rust/Tauri path to D: and re-stages `resources/` before each build |
| 2027-01-01 | Motion toolkit: 7 more templates, universal keyframes, 13 transitions, typed params | PiP, split screen, art text, keyframe layers, code canvas, path draw, lower third. Manifests declare typed params (enum, asset, keyframes, layers) with labels and presets; the inspector renders a form instead of JSON. Material params store assetIds, resolved to URLs only at render time |
| 2027-01-01 | In-browser live preview for built-in templates (`@remotion/player`) | Refines the earlier "rendered previews instead of Player" decision. Built-in templates are shared code (seed/), so the web app imports the same `ShotComposition` and previews instantly. Project-specific custom components still get server renders only |
| 2027-01-02 | Speech-to-text dialects: `openai` and `glm` (Zhipu GLM-ASR) | GLM-ASR accepts only wav/mp3, ≤30 s and ≤25 MB per request, and returns plain text. Providers declare their chunking (`maxSec`, `format`); GLM gets ≤28 s WAV chunks cut inside silences, silent chunks are skipped, the previous chunk's text goes in `prompt`. Timings come from spreading the text over the detected speech ranges (never across silences). Dialect is auto-detected from the base URL / model id, or set per provider |
| 2027-01-02 | Text-to-speech route `tts` (OpenAI-compatible `/audio/speech`, e.g. GLM-TTS) | "文字生成口播": the script is synthesised sentence by sentence (cached by text/voice/model/speed), trimmed and joined with breaths into one WAV imported as A-roll. The voice-over carries its own sentence timing (sidecar in `.aiclip/tts/`), so it skips speech-to-text. Dev default is a labelled mock that writes a tone, never fake speech |
| 2027-01-02 | Rough-cut arrangement (`roughcut-plan.json` → `arrangement`) | Sentences can be reordered and repeated (hook teaser, "爆点前置"); an arrangement never drops speech (missing segments are appended), cutting stays with cut items. Arranged cuts put every sentence in its own clip (cut points for the director) with a breath that never reaches into a neighbouring sentence. Pacing presets set `handleMs`/`pauseKeepMs` and the new `maxGapMs`. AI picks hooks / restructures via `llm.plan`; the mock uses a rule score |
| 2027-01-02 | Online updates via GitHub Releases (`tauri-plugin-updater`) | Signed with a minisign key kept outside the repo (`D:\Claude_projects\AIClip-signing`). The shell checks `releases/latest/download/latest.json` quietly at start-up and when the UI asks (the service prints `AICLIP_UPDATE_NOW`); the user confirms, the sidecar is stopped before the passive NSIS install. Honours `HTTPS_PROXY` |
| 2027-01-02 | Workflow steps: 素材 → 粗剪 → 动画 → 特效 → 字幕 → 审片 → 成片 | User feedback: import and the library were hard to understand, and after the rough cut they expect animation, then effects, then subtitles. 素材 is its own step (import wizard + bins); the effects library moved to a separate 动效库 page. 动画/特效/字幕 are panels of one post-production workspace (`/p/:id/edit/:panel`) that shares a program monitor and the timeline |
| 2027-01-02 | Import wizard: every file gets a role and a place in the order before upload | Roles: 口播视频, 配音/旁白, B-roll, 图片, 截图, 背景音乐, 音效, 参考, 文案. Voice recordings join in the listed order. One multipart request with a `kind` field before each file; the lobby hands dropped files to the wizard of the new project |
| 2027-01-02 | Manual timeline editing after the rough cut ("Premiere-like"), **overrides plan §9.3 "no professional multi-track" for this scope** | User asked for it explicitly. Scope: dialogue track V1/A1 (razor, ripple delete, ripple trim, reorder, gain), picture track V2 (shot edges, split, clear, drop B-roll/image from a bin), music cue slide/trim, subtitle track (edit/split/merge/add/delete, drag edges). Still no colour grading, keyframe curves or free multi-layer compositing. Pure ops in `packages/core/src/timeline-edit.ts`: dialogue edits rebuild contiguous clips and carry shots, captions and the audio plan through an old→new frame map. Each edit writes a new minor timeline version (v1 → v1.1 …, old versions kept) and pushes an undo snapshot (`.aiclip/timeline-history`). Locked shots refuse edits that change their length; relocking the rough cut rebuilds the timeline (the UI warns) |
| 2027-01-02 | 全屏画面 (`broll-full`) built-in template | B-roll/screen recording/still full frame with a slow move; what V2 placements use, so voice-over projects get pictures. Built-in templates added later are copied into older projects on open (never overwriting) |
| 2027-01-02 | In-browser program monitor | The whole edit is composed with `@remotion/player` from per-shot `ShotComposition` props plus voice-only audio, music and captions (`GET /program`). Custom component shots show the speaker picture there. Refines the earlier preview decisions again; the review cut and final still come from server renders, and the review cut now renders missing or re-timed shots first |
| 2027-01-02 | Subtitle style per project (`project.json` → `subtitleStyle`) | Font, size, colour, outline or box, position, margin; burned in via `force_style` (libass reads SRT alignment in legacy SSA numbers: 2 bottom, 6 top, 10 middle). The browser overlay uses the same 288-line scale. Effect and transition pickers show hover-to-play previews rendered by the real composition (over the project's own footage) |
| 2027-01-02 | No `window.confirm` in the UI; in-app `ask()` dialog instead | Root cause of "规划分镜时报错 invalid input": inside the desktop shell `tauri-plugin-dialog` replaces `window.confirm` with an async version that returns a Promise, so `{ force: !musicLocked && confirm(…) }` sent `{ force: {} }` and the route's Zod check failed — and every `confirm(…) && act()` ran without asking. All five uses now go through `ask()` (`apps/web/src/store.ts`). The storyboard route accepts the old shape; Zod errors now name the field (`请求参数不正确（force：…）`) instead of a bare "invalid input"; the storyboard decision schema tolerates `null`/missing fields from real models |
| 2027-01-02 | Deleting material | `DELETE /assets/:id` is refused while the timeline, a shot or the music plan uses the asset (the message says where). Otherwise the stored copy moves to `08-临时文件与缓存/回收站/` with a `.asset.json` record (never destroyed), derived files are removed, and the asset's transcript segments and rough-cut items are dropped (versioned writes). Bins on the 素材 page fold away (state kept per bin) |
| 2027-01-02 | Transcription options in `project.json` → `transcription` | `hotwords` (GLM-ASR `hotwords` field; Whisper-style APIs get them as a prompt; part of the STT cache key) and `replacements` (find → replace, applied after every transcription and on demand to `transcript.json` + `captions.json`; a match may span per-character words, the first word takes the text and the whole match's time; latin terms match whole words only). STT chunks are balanced (31.6 s → 2 × 15.8 s instead of 28 + 3.5 s: GLM rejected the short tail as "不支持当前文件格式"), short WAV pieces are padded to 2 s, written without a LIST chunk, named by their exact range, and a "no audio segment found" reply skips the piece instead of failing the job |
| 2027-01-02 | Subtitle punctuation rule (`subtitleStyle.punctuation`: keep / space / remove) | A display rule, applied where captions are shown or burned (program monitor props, every SRT); `captions.json` keeps the punctuated text so the rule can be changed back. Digits like 3.5 / 1,000 and apostrophes inside words are kept |
| 2027-01-02 | 按口播自动配画面 (`footage_analyze` + `broll_match`) | For voice-overs without picture (and, on request, talking heads). `footage_analyze`: the VLM route sees a contact sheet of 2–8 sampled frames per clip (images only, never video input; PREFLIGHT R15) and writes verifiable content only (summary, tags, per-time moments) to `asset.analysis`, cached by content hash; the mock reads only the file name and says so. `broll_match`: the plan LLM picks footage + in-point per caption sentence; the rule engine in `packages/core/src/broll.ts` is the labelled mock and fills sentences a model skipped when every sentence needs a picture. Placements tile the sentences, hand over when a clip runs out, continue a clip where its last use stopped, and go onto V2 as `broll-full` shots through the ordinary timeline ops — one undoable edit that replaces only its own earlier shots (marked in `notes`) and never touches motion, hand-placed or locked shots. Timeline history helpers moved to `apps/server/src/timeline-state.ts` so jobs and routes share undo |
| 2027-01-03 | Auto B-roll precision, taste and manual fallback | Analysis v2 (`asset.analysis.detail = 2`): a frame every ~2.5 s (2–24, was 2–8), one line per frame with unusable frames flagged (`flaw`: 黑屏/模糊/转场…); older or mock analyses are redone once a real VLM is set up. Matching works on **pieces** of a clip (halfway between described frames), not whole clips: the LLM sees the library piece by piece, rule candidates as hints and the user's taste, and answers `start`/`end`/`confidence` per sentence (several pieces for a long sentence); a piece stops at its end (+1.5 s) and hands over. With a real VLM every pick is checked on a contact sheet of one frame per pick next to its sentence (images only, R15); a failed pick takes the best rule candidate or is flagged. Picks under `brollPrefs.minConfidence` stay on the speaker (relevant mode) or go on V2 marked `· 待人工补` (every-sentence mode). Taste lives in `project.json → brollPrefs`: 想要 / 不要 lines, 优先 / 不用 assets, and rejected pieces per sentence (「这里不要这段」 records it and re-matches only that part, `range`). Manual fallback: a source monitor with In/Out fills the selected V2 slot, the playhead or a drop. Picture track gained `shotSwap` (drag onto another clip) and `shotMove` (Alt-drag / multi-selection, overwrites, old place back to the speaker); `move` and `shotClear` take several ids; the timeline has Ctrl/Shift multi-select |
| 2027-01-04 | Matching v3, compound clip (复合片段), shot copy/paste, no emoji buttons | Analysis v3 (`detail = 3`): FFmpeg scene detection finds picture changes locally (free), frames are sampled every 2.5–3.5 s with at least one per shot (cap 144), pieces break at detected cuts; the VLM sees 24-frame contact sheets (12 larger tiles for screen recordings) carrying the previous summary and answers structured text / shot size / on-screen text (OCR) / flaw per frame. Before matching, `llm.plan` rewrites each sentence into a picture need (cached); a new `embed` route (OpenAI-compatible `/embeddings`, mock by default and skipped when mock) adds semantic candidates (cosine over pieces, cached per text). The look-check sends a three-frame strip per pick (start / middle / end), swaps a failed pick for the next candidate and re-checks swapped picks once. Manual picks (any `placeMedia` with a note starting 手动) are stored in `brollPrefs.examples` (≤ 200) and boost the same piece for similar sentences. **复合片段**: new built-in template `broll-compound` (`pieces: [{media, in, out, fit}]`, param type `clips`, a `<Series>` of pieces, the last holds to the end); the editor replaces the monitor and the track area with a nested timeline for one V2 gap: gap length, cut length and short/over shown at all times, a dashed 空缺结束 line with snap, overflow hatched, split / trim / reorder / delete / copy / paste / undo, pieces from the bin or the source monitor, commit = one `placeMedia` (undoable); slivers under 8 frames join the gap. Picture shots copy/paste on V2 (`shotPaste` op, in-window clipboard). Buttons use inline SVG line icons or text instead of emoji/symbol glyphs |
| 2027-01-04 | Repeated pictures and footage use in auto B-roll | A usage ledger (seconds shown per clip, with the words said over them) is shared by the rule matcher, a new de-duplication pass after the model's picks and the placement planner, seeded with the shots kept on V2. Unused clips get a small lift, rotation fills walk through footage not shown yet instead of restarting a clip, and a repeat is swapped only for a candidate nearly as sure. **Repeats are not banned**: `brollPrefs.repeat` = 尽量不重复 (avoid) / 适度 (some, default: the same picture may come back when the words return to the same subject — a callback) / 不限 (free); the model gets the rule in its prompt |
| 2027-01-04 | Render speed: FFmpeg fast path, shared browser, parallel shots | Plain footage shots (全屏画面 without caption and 复合片段; full frame, cut transitions, no keyframes or layout moves; stills may move) skip Remotion: FFmpeg cuts, fits (cover/contain) and moves stills via zoompan on a 2× picture, holding the last frame past a clip's end — ~15–30× faster per shot, same framing and timing (checked against Remotion with `scripts/check-fastshot.ts`, SSIM 0.9–0.98; Remotion's JPEG frames shift colours slightly). Everything else renders in Remotion with one headless browser per job; 2–4 shots render at once (a quarter of the cores); plan writes stay synchronous. Applies to shot previews (审片版) and the final render |
| 2027-01-04 | Bundling hardened after `EISDIR` in the installed app | Seen once in v0.5.0 on a user project ("Module build failed: EISDIR … read"), not reproducible afterwards with the same runtime, sources and paths. Remotion's bundler chdir()s the whole process while it works and leaves it changed when it throws, and reports only the first error without its file. Now: one bundle at a time with the working directory restored, `rootDir` passed explicitly, folder imports written as `./shots/index` / `./effects/index` (older projects rewritten at bundle time), the failing files logged, and on failure the half-written bundle and the project's webpack cache are removed and the bundle retried once without the cache |
