# VibeDeck Personal AI Editing Workbench — Complete Plan

Final Goal: Build a personal AI editing workbench—**VibeDeck**—that runs only on my own Windows computer, can be migrated to another machine, and is delivered as a Windows installer. It uses a Tauri 2 desktop shell to host a local web workbench, while a bundled Node service drives the project folder, FFmpeg, Remotion, SQLite, and speech-to-text / large language model / vision model APIs. It fully productizes the blogger's Vibe Motion path: project folder + AGENTS.md + self-written script and verbatim transcript + talking-head rough cut + music first + 7-intent visual planning + reference folder / editing dictionary / open-source motion libraries + code-generated motion + timecoded review and revision + retrospective updates to rules and Skills. The final experience: drag in raw talking-head footage and references; the AI crew produces reviewable project files and previews across rough cut, music, storyboard, motion, and review; I only make director approvals at three key gates—rough cut, storyboard, and final cut—to reliably get a finished video with polished transitions and motion graphics; every artifact is reversible, portable, and reusable, and the system learns my style over time.

---

## 1. Accurate Reconstruction of the Blogger's Technical Path

> Source: Bilibili video "The Future Way of Editing: Vibe Motion Nanny-Level Tutorial" (uploader: Guangjun AI; BV12jUSzsEoz; duration 11:46), based on a local ASR transcript and 720p frame extraction. The ASR is an edited transcript, not official subtitles; proper nouns have been checked against the video frames and GitHub information. All timecodes below are video time.

### 1.1 Core Definition and Tool Selection

- **Definition of Vibe Motion**: Directing AI with natural language to make videos with code—not having AI operate editing software, and not "mouse flying everywhere" computer-operation demos. The video's point: "Real AI editing is not about software operations at all; every operation AI performs for you is writing code." (approx. 00:56–01:19)
- **AI editing analogy**: AI editing a video is like a human editor: first understand the source material, analyze the spoken script, reorder according to the script, add packaging, and add music and sound effects in sync with the rhythm (approx. 01:30–01:44).
- **AI tools used**: The demo uses **Codex**; the narration also mentions **Claude Code, WorkBuddy, Antigravity** and similar AI tools that can read and write local files. The tool shell is not the key; the key is choosing a stronger model and letting AI read and write directly in the project folder.
- **Model selection (as stated in the video)**: The video mentions a Figma AI team benchmark of motion-generation capability across 36 models. The blogger's personal experience: **GPT-6.3 Astra is stronger in 3D and overall capability; Claude Opus 5.5 is stronger in creativity and aesthetics; Gemini offers the best value.** Model names and benchmark results reflect the video's time; the workbench must use a replaceable provider adapter layer and must not hard-code any model.
- **Environment**: FFmpeg handles cutting, format conversion, and audio processing; Remotion makes animations and videos with code. The blogger says you do not need to learn them yourself—use a prompt to let AI configure the environment (approx. 03:05–03:25).

### 1.2 Step-by-Step Reconstruction of the Original Path

| Step | Video Time | What the Blogger Actually Does | Workbench Module |
|---|---|---|---|
| 1. Choose AI and model | 02:20–03:05 | Uses a project-style AI tool such as Codex, selects a strong model, and sets high reasoning effort | Settings → AI Provider configuration; per-task model routing |
| 2. Configure environment | 03:05–03:25 | Lets AI install/configure FFmpeg, Remotion, and other dependencies | Installer bundles runtimes; first-run self-check; no manual setup |
| 3. Create project folder | 03:25–03:50 | Creates a new folder; first has AI plan the full project structure; the folder is the new "project" | Project Lobby → New Project → auto-generate directories 01–10 |
| 4. Write AGENTS.md | 03:50–04:40 | Places `AGENTS.md` at project root as an "employee handbook for the AI editor"; includes personal habits, common fonts, music and SFX; can be written by AI and updated over time | Asset Library → Rules Memory; every project root has `AGENTS.md`; AI reads it before starting work |
| 5. Write script and verbatim transcript | 04:40–05:20 | Blogger insists on writing the script and verbatim transcript himself; when a visual comes to mind while writing, puts it in parentheses under that sentence; editing already happens mentally while writing | Script / transcript editor; `script.md` with spoken script on top and parenthetical visual ideas below |
| 6. Talking-head rough cut | 05:20–06:05 | Drags raw talking-head footage into the project; prompts AI to find mistakes, repetitions, and filler and cut them; AI does this quickly | Rough Cut Room: STT → deletion suggestions → transcript editing → timeline ripple → export rough cut |
| 7. Music first | 06:05–06:50 | Creates a `Music` folder under the project; places several tracks suitable for different positions and rhythms; has AI listen to the speech, analyze the purpose and emotion of each section, then choose music sections and lay them under the corresponding parts; lock music before visuals and motion | Director's Room top music and beat bar; `05-音乐与音效/`; `beatmap.json`, `audio_plan.json` |
| 8. Visual planning | 06:50–07:35 | Has AI first plan all visuals: when motion is needed, when real footage is needed; writes 7 common visual-matching logics into the Agent document; then asks AI to analyze the edited speech and use its creativity to plan every visual | Director's Room → Storyboard Wall; `shot_plan.json`; 7-intent rules in Skills/AGENTS.md |
| 9. Create effects: references, dictionary, motion libraries | 07:35–08:50 | When words are insufficient, creates a `参考` (Reference) folder; AI reads reference videos and replicates them. Collects styles on Pinterest; finds replicated project files on MotionFace; recommends open-source motion libraries; compiles "Guangjun's Dynamic Editing Dictionary \| 48 Editing Techniques and AI Instructions"—knowing the effect's name lets AI implement it | Reference Cards, Editing Dictionary drawer, effect template library; `03-参考资料/`; `06-动效工程/remotion/src/effects/` |
| 10. Review and revise | 08:50–09:50 | After the first draft, "revises without restraint"; uses self-built review plugin **Video Review for AI**: pause on a frame, draw boxes/arrows, write timecoded or global comments, copy a structured Markdown with timecodes, reference frame numbers, coordinates, and screenshot paths for AI; iterates until satisfied | Review Room: timecoded comments, box/arrow annotations, global comments, A/B compare, partial re-render, `reviews.json` |
| 11. Retrospective and Skills | 09:50–10:35 | Has AI review all comments from the first to the final version, identify repeated preferences, and update `AGENTS.md`; for batch needs, encapsulate the whole workflow into a Skill for that video type; swap in a new product image to batch-generate ads for different platforms and aspect ratios | Asset Library → Rules Memory / Skills; Retrospective page; `AGENTS.md` version history; Skill export |
| 12. Topics the blogger previews | 10:35–10:50 | Multiple AIs collaborating on long videos; using cloud GPUs to render 3D animation—the blogger explicitly says these will be covered in later videos and are **not part of this tutorial** | Mark as future extensions; not required for the first version |

### 1.3 Specific Information Shown in the Video

#### Project Directories (04:00 frame)

```text
01-文案与脚本          (Scripts & Copy)
02-口播素材            (Talking-Head Footage)
03-参考资料            (References)
04-视觉素材            (Visual Assets)
05-音乐与音效          (Music & SFX)
06-动效工程            (Motion Project)
07-剪辑工程            (Editing Project)
08-临时文件与缓存      (Temp Files & Cache)
09-预览与审片          (Previews & Review)
10-最终成片            (Final Output)
AGENTS.md
```

#### Open-Source Motion Libraries (08:05 frame)

`Motion`, `Anime.js`, `Motion Canvas`, `Lottie`, `Theatre.js`, `mo.js`, `Manim`, `PixiJS`.

#### "Guangjun's Dynamic Editing Dictionary \| 48 Editing Techniques and AI Instructions" (08:45 frame)

Visible categories: **Space & Camera Movement, Editing & Transitions, Time & Rhythm, Graphics & Typography, Compositing & Effects**.

Visible entry examples:

- Space & Camera Movement: Parallax, Dolly In, Zoom In, Dolly Zoom, Rack Focus, Orbit Shot, Tracking Shot, Whip Pan.
- Editing & Transitions: Graphic Match Cut, Cut on Action, Eyeline Match, Jump Cut, Cross-cutting, Cross Dissolve, Occlusion Transition, Wipe.
- Time & Rhythm: Freeze Frame, Speed Ramp, Reverse Playback, Time-lapse, Stop Motion, Echo.
- Graphics & Typography: Kinetic Typography, Count Up, Floating Cards, Chart Build, Mask Reveal, etc.
- Compositing & Effects: Particle Disintegration, Point Cloud Reconstruction, 3D Space, etc.

Examples the blogger cites for "know the name and AI can implement it": **Parallax, Graphic Match Cut, Particle Disintegration, Point Cloud Reconstruction**.

#### Music Prompt (06:45 frame; translated from the exact on-screen Chinese)

```text
Listen to the whole voiceover first; analyze the purpose and emotion of each section.
Actually listen to the music; don't just look at the file name.
Plan the entrance, exit, pauses, and climax.
Important points and punchlines can be specifically designed.
Allow silence; you don't have to fill the whole timeline from start to finish.
```

#### 7 Visual-Matching Intents (04:15–04:30 frame and 06:50–07:35 narration)

1. Express an attitude or emotion
2. Make people believe a result
3. Help people understand cause and effect
4. Distinguish characters/roles or collaborative relationships
5. Create surprise or a punchline
6. Compare differences
7. Establish space or explain a path

Rule: these may overlap or be temporarily unused; pure-music passages may simply pursue light/atmosphere. Examples: keep the speaker on camera when expressing emotion or opinion; when making a joke, let AI find memes and add funny sound effects.

#### Review Plugin: Video Review for AI

- The video narration calls it a self-built review plugin, available on the VS Code Marketplace and usable as a Codex plugin, open-sourced and free on GitHub.
- Actual repository: `https://github.com/guangjun5952/video-review-vscode`, MIT license.
- Plugin name: **Video Review for AI**; supports reviewing in VS Code or the Codex desktop app.
- Key capabilities: play with sound, pause on a frame, draw boxes/arrows, timecoded comments, global comments, one-click copy of a Markdown prompt containing timestamps, reference frame numbers, coordinate descriptions, and high-resolution annotated screenshot paths for AI.

### 1.4 What the Video Does Not Teach or Cannot Be Presented as "Original"

1. **Multiple AIs collaborating on long videos, cloud GPU 3D rendering**: explicitly previewed for later videos; not covered in this tutorial.
2. **Full 48-entry dictionary**: the video only shows the table of contents and selected entries; it does not cover all 48 techniques one by one.
3. **Verbatim text of every prompt**: the music prompt confirmed from the video frame is listed verbatim in Chinese in Section 1.3 and translated above; most other prompts are only shown through operations and subtitles. Engineering prompts in this plan are labeled "reconstructed" and do not impersonate the author's original text.
4. **Exact cost figures**: the video intro promises "specific costs," but the transcript contains no verifiable exact amounts. This plan does not invent numbers; the workbench uses actual provider billing and project budgets.
5. **Model rankings and names**: these reflect the video's time and are for reference only; the workbench must support swapping models.

---

## 2. Final Platform Form

### 2.1 Product Positioning

- Name: **VibeDeck \| Personal AI Editing Cockpit**
- Form: **Tauri 2 desktop window + local web workbench + bundled local Node sidecar**
- Runtime: double-click `VibeDeck.exe` → auto-start local service → window loads `http://127.0.0.1:<port>` → all project files remain local
- Not: a pure GitHub Pages static site, a cloud SaaS, a traditional NLE clone, or a free-chat multi-agent toy
- Core asset: **the project folder is the source of truth**; SQLite is only for indexing, job queue, and cache; every AI change is written as JSON, code, or a file diff

### 2.2 Visual and Design Language

| Item | Specification |
|---|---|
| Theme | Dark professional cockpit |
| Background | `#0F1115` |
| Panel | `#171A21` |
| Border | `#262B36` |
| Primary | `#1152C5` |
| Accent Orange | `#F05A28` |
| Success Green | `#2FA36B` |
| Primary Text | `#E8E6DF` |
| Secondary Text | `#8B93A1` |
| UI Font | Source Han Sans / Inter |
| Default Chinese title font in finished video | LXGW Song (霞鹜宋体), overridable by `AGENTS.md` |
| Default visual style | Flat, restrained, clean grid, avoid excessive gradient glow (overridable by `AGENTS.md`) |
| Baseline window | 1440×900; 64px left nav, 48px top project bar |
| Fixed top-bar info | Project name, current version, autosave status, project API cost, `[Render]` |
| Navigation | Project Lobby / Rough Cut / Director's Room / Review Room / Asset Library / Settings |

### 2.3 Five Rooms

#### A. Project Lobby

```text
┌──────────────────────────────────────────────────────────────────────┐
│ VibeDeck    Project Lobby                         API this month ¥xx ⚙ │
├──────┬───────────────────────────────────────────────────────────────┤
│Projects│  ┌─ New Project ───────────────────────────────────────────┐  │
│Rough │  │ Drag in raw video/audio/script/references, or click     │  │
│Director│ │ Target: 16:9 · 3 min · knowledge talking head · clean  │  │
│Review│  │ [One-line director: cut to 3 min, fast pace, data motion]│  │
│Assets│  │                                      [Create & Start]   │  │
│Settings│ └──────────────────────────────────────────────────────────┘  │
│      │  In Progress                                                  │
│      │  ┌ Project card: thumbnail / stage / version / cost / edited ┐ │
│      │  └──────────────────────────────────────────────────────────┘ │
└──────┴───────────────────────────────────────────────────────────────┘
```

New Project fields: project name, aspect ratio (16:9 / 9:16 / 1:1), target duration, style preset (restrained knowledge / high-energy fast cut / cinematic / product ad / extract from reference), target platform, raw assets, script, references, one-line director instruction, project budget cap. After creation: auto-create project folder, generate 720p proxies and thumbnails, build SQLite index, start transcription job.

#### B. Rough Cut Room

```text
┌ Rough Cut ───────────────────────────── autosaved ✓  API cost  [Lock Rough Cut] ┐
│ ┌ Assets/Transcript/Script ┐ ┌ Preview ─────────────┐ ┌ AI Crew ──────────────┐ │
│ │ [Transcript] [Script]    │ │      720p proxy      │ │ Transcriber ✓ done    │ │
│ │ 00:00 Hello everyone...  │ │  Subtitle: ...       │ │ Rough Cut Editor ●    │ │
│ │ 00:04 ~~I mean, that...~~│ │  ▶ 00:04.2 / 05:12   │ │ Suggest cutting N     │ │
│ │ 00:07 Let's talk about...│ │  [Raw | Rough Cut]   │ │ [Generate Rough Cut]  │ │
│ │ [Accept All] [Review One]│ └──────────────────────┘ │ [Message the crew...] │ │
│ └──────────────────────────┘                           └───────────────────────┘ │
│ ┌ Timeline: A-roll / Subtitles / Music / SFX / Motion placeholders ─────────────┐ │
│ │ A-roll  ██████ ✂ ████ ✂ ██████████                                           │ │
│ │ Subtitles ▁▁▁▁▁  ▁▁▁▁▁▁  ▁▁▁▁▁▁▁▁                                             │ │
│ └───────────────────────────────────────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────────────────────────┘
```

Interactions: click transcript to seek; deleting text triggers ripple cut; deletion suggestions have three colors—red (slips, repetition, filler, long pauses), yellow (needs confirmation), gray (pauses worth keeping); each has a reason and confidence; toggle Raw/Rough Cut; export `roughcut.mp4` and subtitles; locking creates `timeline v1`; downstream work uses the locked version.

#### C. Director's Room

- **Top Music & Beat Bar**: BGM waveform, beat ticks, section labels (intro/build/drop/outro), candidate BGM audition; if `audio_plan` is not confirmed, the storyboard planning button shows a clear warning (configurable hard gate).
- **Storyboard Wall**: each shot card shows loop preview, shot ID, timecode, intent, visual type (keep speaker / B-roll / motion / chart / screenshot / AI visual), effect name, reference card, assets, transition in/out, SFX, status, acceptance criteria.
- **Right Shot Inspector**: tabs for Content, Visuals, Audio, Acceptance.
- **Right Editing Dictionary Drawer**: categories Space & Camera Movement, Editing & Transitions, Time & Rhythm, Graphics & Typography, Compositing & Effects; each entry has Chinese/English names, use case, AI instruction, parameters, example, `[Apply to Current Shot]`.
- **Right Reference Cards**: reference file, source, range, borrow, avoid, mapped shot.
- Shot state machine: `draft → planned → generating → preview → needs_review → approved → locked → rendered`.

#### D. Review Room

- Large player, version switcher, original/A-B compare;
- Timecoded comments, on-frame box/arrow annotations, global comments;
- Comments automatically mapped to shots;
- AI fix shows change summary and A/B;
- Vision-model QA checklist: text safe area, subtitles covering faces, black/empty/frozen frames, missing assets, missing/misaligned subtitles, audio clipping/too loud/too quiet, style drift;
- Human and vision-model conclusions shown separately;
- Lock shots and final approval.

#### E. Asset Library and Settings

- Asset Library tabs: Motion Templates / References / Music & SFX / Rules Memory / Skills & Prompts.
- Rules Memory: visual editor for `AGENTS.md`, version history and diffs; supports "Distill this review into rules."
- Settings: AI Providers (STT/LLM/VLM/optional TTS/video generation), per-task model routing, API keys/endpoints, budget cap, FFmpeg/Remotion paths, concurrency, proxy quality, export presets, safety options.

### 2.4 Full Journey of One Video (No Schedule)

1. **Create project**: drag in assets and references, write goal/style/budget; auto-create project, proxies, index.
2. **Transcribe and rough cut**: ASR transcript → deletion suggestions → transcript editing → rough cut preview → lock rough cut.
3. **Music and rhythm**: choose BGM → analyze beats/energy/sections → align cut points → confirm music.
4. **Storyboard planning**: split into shots by the 7 intents → assign effect name/reference/assets/transitions/SFX/acceptance → lock storyboard.
5. **Motion generation**: search effect library → fill params or write Remotion component → 720p preview → per-shot review.
6. **Review and refine**: comments/box annotations/global notes → targeted fixes → vision QA + A/B → lock shots one by one.
7. **Final assembly**: final render, subtitles, audio mix, cover, export.
8. **Retrospective and storage**: write rules back to `AGENTS.md`, store effects, export Skill, cost report.

### 2.5 Human Checkpoints and Lock Rules

- Three key checkpoints: **rough cut lock, storyboard lock, final approval**.
- Locked shots cannot be modified by AI; unlocking must be explicit and creates a new version.
- All changes have version history and can be rolled back; old versions are never overwritten.
- Every AI output is first shown as a preview/file diff, executed by deterministic engines.

---

## 3. System Architecture and Tech Stack

### 3.1 Overall Architecture

```text
Tauri 2 desktop shell (Rust + WebView2)
  │ start, health check, window navigation, shutdown cleanup
  ▼
Bundled Node service (node.exe + Fastify, listening on 127.0.0.1:<port>)
  ├─ Serves frontend static assets (same origin, no CORS)
  ├─ ProjectService: project folder, JSON, versions, backups
  ├─ JobQueue: SQLite job queue, concurrency, retries, progress, cost
  ├─ MediaService: FFmpeg/ffprobe probe, proxy, cutting, audio, subtitles
  ├─ AIGateway: STT / LLM / VLM / optional TTS / video generation adapters
  ├─ WorkflowEngine: Skill orchestration, state machine, human gates
  ├─ AgentRuntime: tool-calling loop (optional Codex/Claude Code CLI adapter)
  └─ RenderService: @remotion/renderer previews/final render, @remotion/player preview
        │
        ▼
Project folder (source of truth) + .vibe/state.db (index/jobs/cache)
```

### 3.2 Tech Stack

| Layer | Choice |
|---|---|
| Frontend | Next.js + React + TypeScript + Tailwind CSS + shadcn/ui |
| Frontend state | Zustand + TanStack Query |
| Local service | Node.js 22 LTS + Fastify + TypeScript |
| Database | SQLite + Drizzle ORM; `better-sqlite3` or Node built-in sqlite (matching runtime ABI) |
| Data validation | Zod (JSON schema, shot params, API responses) |
| Media processing | FFmpeg / ffprobe (bundled) |
| Motion rendering | Remotion + `@remotion/renderer` + `@remotion/player` + React/TS |
| Render browser | Chrome Headless Shell (bundled, offline-ready) |
| Audio beat analysis | Optional Python sidecar (librosa) or essentia.js; outputs `beatmap.json` |
| AI integration | STT / LLM / VLM provider adapter layer, unified JSON output and repair retries |
| Job progress | SSE (`GET /api/jobs/:id/events`) |
| Build | pnpm, tsup/esbuild, Vite/Next build |
| Testing | Vitest, Playwright, real sample-project regression |
| Desktop packaging | Tauri 2 + NSIS installer; Node bundled as runtime |
| Optional CLI adapter | Codex / Claude Code local CLIs, restricted to project directory |

### 3.3 Repository Structure

```text
vibedeck/
  apps/
    web/                  Next.js UI
    server/               Fastify local service
    audio-worker/         Optional Python: librosa beat analysis
  packages/
    core/                 schemas, state machines, types, error codes
    workflows/            Skills, prompts, workflow definitions
    renderer/             Remotion project (callable by server)
    effects/              Effect template library (components + manifests)
    ai/                   STT/LLM/VLM adapters
  seed/
    effects/              Initial effect templates
    skills/               Initial Skills
    AGENTS.md             Default rules template
  scripts/                Build, package, resource download, verification
```

### 3.4 Runtime and Process Model

**Development mode:**

- `pnpm dev` starts Fastify and the Next.js dev server; browser accesses the local port; Remotion previews via dev server/Player.

**Production mode:**

1. Tauri launches `resources/runtime/node.exe` with `resources/server/dist/server.cjs`;
2. Passes resource dir, user data dir, log dir, random port, and one-time local token via environment variables;
3. Service listens only on `127.0.0.1`, serves frontend static files and API;
4. Tauri polls `GET /health`, then creates/navigates the window to `http://127.0.0.1:<port>/?token=...`;
5. On exit, requests graceful shutdown, then waits for/reaps the Node child process; on Windows, no console window (`CREATE_NO_WINDOW`);
6. Single instance: repeated launch activates the existing window.

**Path resolution:**

- In production, all binaries/fonts/seed assets resolve from `resources/`, never relying on system PATH;
- User project path is chosen on first launch, default `Documents\VibeDeck Projects`;
- All paths inside project JSON are relative to project root or use assetId/hash; no hard-coded absolute paths.

### 3.5 Core API

```text
POST /api/projects                         Create project
GET  /api/projects                         List projects
POST /api/projects/:id/ingest              Import assets, generate proxies, thumbnails, index
POST /api/projects/:id/transcribe          Transcribe
POST /api/projects/:id/roughcut/plan       Generate rough-cut plan
POST /api/projects/:id/roughcut/apply      Apply rough cut, create timeline v1
POST /api/projects/:id/music/plan          Analyze beats, recommend BGM, generate audio_plan
POST /api/projects/:id/storyboard/plan     Generate shot cards
POST /api/projects/:id/shots/:shotId/generate  Generate one-shot motion/preview
POST /api/projects/:id/review/comments     Add review comment (timecoded/region/global)
POST /api/projects/:id/review/fix          Apply targeted fix, re-render affected shots
POST /api/projects/:id/export              Final render and export
GET  /api/jobs/:jobId/events               SSE job progress and logs
```

All task endpoints return `jobId`; frontend subscribes via SSE; failed tasks can be retried; heavy jobs are queued, shot-level renders can have limited concurrency.

### 3.6 Jobs and State Machines

- Job types: `ingest`, `transcribe`, `roughcut_plan`, `roughcut_apply`, `music_plan`, `storyboard_plan`, `shot_generate`, `review_fix`, `final_render`, `retro`.
- Job record: input hash, provider, model, token/duration, cost, logs, retry count, artifact paths.
- Project states: `draft → transcribing → roughcut → music → storyboard → generating → reviewing → finalizing → done`.
- Shot states: `draft → planned → generating → preview → needs_review → approved → locked → rendered`.
- All state changes go to `.vibe/state.db`; key artifacts also written to JSON files.

### 3.7 Caching, Cost, and Security

- Transcription, frame extraction, reference analysis, and shot previews cached by "input content hash + params + model";
- Vision models receive only keyframes/contact sheets, never full videos;
- Every job records actual tokens, call count, and estimated cost; project budget cap pauses and asks when exceeded;
- API keys stored only in Windows Credential Manager or local encrypted config; never in project, logs, frontend, or installer;
- Local service listens only on `127.0.0.1`, with a one-time token per launch; never expose port publicly;
- Tool whitelist restricted to project directory; raw footage read-only; delete/overwrite requires confirmation;
- Keep `.vibe/versions/` or file versions for rollback.

---

## 4. Project Directory and Data Contracts

### 4.1 Project Directory (Following the Blogger's Structure)

```text
<project>/
  AGENTS.md
  project.json
  01-文案与脚本/                 (Scripts & Copy)
    script.md
    transcript.json
    roughcut-plan.json
  02-口播素材/                   (Talking-Head Footage)
    raw/                 raw video/audio, read-only
    proxies/             720p proxies
  03-参考资料/                   (References)
    refs.md
    clips/
    stills/
  04-视觉素材/                   (Visual Assets)
    images/
    broll/
    screenshots/
    generated/
  05-音乐与音效/                 (Music & SFX)
    bgm/
    sfx/
    beatmap.json
    audio_plan.json
  06-动效工程/                   (Motion Project)
    remotion/
      package.json
      src/
        Root.tsx
        Final.tsx
        shots/
        components/
        effects/
      public/
  07-剪辑工程/                   (Editing Project)
    timeline.json
    edl.json
    shot_plan.json
  08-临时文件与缓存/             (Temp Files & Cache)
  09-预览与审片/                 (Previews & Review)
    roughcut/
    shot_previews/
    full_preview/
    reviews.json
    versions/
  10-最终成片/                   (Final Output)
    final_1080p.mp4
    subtitles.srt
    cover.jpg
  .vibe/
    state.db
    jobs/
    logs/
    cache/
```

### 4.2 `project.json`

```json
{
  "id": "proj_003",
  "title": "Episode 3 · AI Editing Workbench",
  "aspect": "16:9",
  "fps": 30,
  "resolution": "1920x1080",
  "targetDuration": 180,
  "stylePreset": "restrained-knowledge",
  "budgetLimit": 20,
  "gates": {
    "roughcutLocked": true,
    "musicLocked": true,
    "storyboardLocked": false,
    "finalLocked": false
  },
  "currentVersion": "v3"
}
```

### 4.3 `transcript.json`

```json
{
  "language": "zh",
  "segments": [
    {
      "id": "seg_001",
      "start": 0.0,
      "end": 4.2,
      "text": "Hello everyone, today we're talking about the AI editing workbench.",
      "words": [
        {"text": "Hello", "start": 0.0, "end": 0.4, "confidence": 0.98}
      ],
      "speaker": "S0"
    }
  ],
  "deletions": [
    {
      "segmentId": "seg_004",
      "start": 12.1,
      "end": 14.8,
      "reason": "slip of tongue followed by repetition",
      "confidence": 0.93,
      "accepted": true
    }
  ]
}
```

### 4.4 `timeline.json`

```json
{
  "version": "v1",
  "locked": true,
  "tracks": [
    {
      "id": "a_roll",
      "type": "video",
      "clips": [
        {
          "id": "clip_001",
          "assetId": "raw_001",
          "srcIn": 0.0,
          "srcOut": 4.2,
          "tlStart": 0.0,
          "tlEnd": 4.2,
          "speed": 1.0,
          "locked": true
        }
      ]
    },
    {
      "id": "music",
      "type": "audio",
      "clips": []
    }
  ]
}
```

### 4.5 `shot_plan.json`

```json
{
  "shots": [
    {
      "id": "S07",
      "start": 12.4,
      "end": 15.8,
      "intent": "Create a sense of depth",
      "visualType": "motion",
      "effectId": "parallax-push",
      "assetIds": ["img_012"],
      "refs": [
        {
          "file": "03-参考资料/clips/ref_02.mp4",
          "range": [2.0, 5.0],
          "borrow": ["layered motion", "push-in speed", "landing rhythm"],
          "avoid": ["content", "palette"]
        }
      ],
      "params": {
        "title": "Parallax",
        "easing": "ease-out",
        "depth": 3
      },
      "transitionIn": {"type": "cut"},
      "transitionOut": {"type": "match-cut", "duration": 0.25},
      "sfx": ["whoosh_03.wav"],
      "acceptance": [
        "Clear foreground/background separation",
        "Text stays inside safe area",
        "Clean hard cut at start and end"
      ],
      "status": "planned",
      "locked": false
    }
  ]
}
```

### 4.6 `reviews.json`

```json
{
  "version": "v3",
  "comments": [
    {
      "id": "c_018",
      "shotId": "S07",
      "time": 12.4,
      "rect": {"x": 0.08, "y": 0.72, "w": 0.30, "h": 0.12},
      "text": "Subtitles cover the face; move to bottom-left, keep font size unchanged.",
      "severity": "must_fix",
      "status": "open",
      "resolvedInVersion": null
    }
  ]
}
```

Comment types: `point` (timecoded), `region` (on-frame box/arrow), `global` (whole-video note); records reference frame number, coordinates, screenshot path, author, status, fix version.

### 4.7 Effect Template `manifest.json`

```json
{
  "id": "parallax-push",
  "name": "Parallax Push-in",
  "englishName": "Parallax Push-in",
  "category": "Space & Camera Movement",
  "engine": "remotion",
  "entry": "ParallaxPush.tsx",
  "paramsSchema": {
    "title": "string",
    "depth": "number",
    "easing": "string"
  },
  "reference": "examples/parallax-push.mp4",
  "prompt": "Use layered assets for a push-in where foreground moves slowly and background moves faster...",
  "source": "internal",
  "license": "internal"
}
```

---

## 5. AI Crew and Skills

### 5.1 Design Principles

The UI may present an "AI crew," but underneath it must be a **deterministic WorkflowEngine + Skills with fixed inputs/outputs + LLM structured JSON + tool whitelist + human checkpoints**. No free-chat multi-agent system modifying the project at will.

### 5.2 Roles and Skills

| Role / Skill | Input | Output | Core Constraint |
|---|---|---|---|
| Producer / Orchestrator | Project state, user instructions, budget | Job queue, approval requests, state transitions | Does not modify files directly; only schedules and validates |
| `transcribe` Transcriber | Raw audio/video | `transcript.json` | Word-level timestamps, speaker, confidence |
| `rough-cut` Rough Cut Editor | Transcript, script, `AGENTS.md` | Deletion suggestions + `timeline v1` | Only remove slips/repetition/filler/long pauses; keep uncertain ones; never change opinions or facts |
| `music-plan` Music Director | Rough-cut audio, BGM library | `beatmap.json`, `audio_plan.json` | Listen to speech; analyze purpose/emotion; actually analyze music; plan entrance, exit, pauses, climax |
| `shot-plan` Storyboard Director | Rough cut, beat map, references, assets, `AGENTS.md` | `shot_plan.json` | 7 intents; plan before generating; every shot has intent/effect name/reference/acceptance |
| `motion-design` Motion Designer | Shot card, effect library, references | Remotion component + 720p preview | Template first, code second; never touch locked shots; preview before final |
| `review-fix` Review Fixer | Comments, previews, shot cards | Targeted fixes + new version + A/B | Only change the shot/region named in the comment |
| `vlm-qa` Vision QA | Keyframes/short previews | QA report | Only verifiable checks; not final judge of motion feel |
| `retro` Archivist | Accepted comments, final video | Rule diff, templates, Skill | Deduplicate, turn into executable clauses, require human approval |

### 5.3 Tool Whitelist

```text
read_file / write_file (project directory only)
list_assets / search_assets
run_ffmpeg / run_remotion / render_still
inspect_frames
update_shot_plan / update_timeline
update_agents_md
```

No raw arbitrary shell for models; all tool calls log inputs, outputs, hashes, and cost; write operations outside the project directory are rejected.

### 5.4 Built-in Agent Runtime and Optional CLI

- **Built-in runtime**: LLM API + tool-calling loop + JSON schema validation; used for rough cut, music, storyboard, review fixes, retrospective, and other deterministic tasks.
- **Optional CLI adapter**: for open-ended tasks such as writing a new Remotion component, can invoke local Codex / Claude Code CLI scoped to `06-动效工程/remotion`; artifacts still land in the project. Built-in runtime first; CLI adapter as enhancement.

### 5.5 Model Routing

- ASR: Whisper-compatible API or optional local faster-whisper; must output word-level timestamps;
- LLM planning: strong reasoning model; cheaper model for batch tagging/summaries;
- VLM: strong vision model, reads contact sheets/keyframes, outputs strict JSON; limit frame count and calls;
- Optional TTS / video generation: future extensions; not used for core text/transition rendering.

### 5.6 Prompt Seeds

> "Original video" marks content confirmed from the video frame/narration; "Reconstructed" marks engineering prompts written from the blogger's method, not impersonating the author's text. Full prompt pack in Appendix A.

- Rough cut, visual planning, motion generation, review fix, retrospective: reconstructed (Appendix A).
- Music prompt: original video text (translated above; Chinese original in Section 1.3 and Appendix A5).

---

## 6. Motion and Transition System

### 6.1 Effect Library Structure

```text
06-动效工程/remotion/src/effects/
  parallax-push/
    manifest.json
    ParallaxPush.tsx
    example.mp4
    prompt.md
  dolly-zoom/
  count-up/
  kinetic-type/
  floating-cards/
  chart-build/
  mask-reveal/
  whip-pan/
```

### 6.2 Reference Cards and Dictionary

- `03-参考资料/refs.md` records each reference's source, range, borrow, avoid, and mapped shot;
- Vision model extracts keyframes from reference videos and generates a shot-language summary (camera movement, composition, rhythm, typography, palette), edited by the human;
- Editing dictionary follows the blogger's categories; each entry has Chinese/English names, use case, AI instruction, parameters, example, source;
- "Know the name and AI can implement it": AI first searches the dictionary/effect library, then decides whether to reuse a template or write a new component.

### 6.3 First Batch of Effects (8)

1. Parallax Push-in
2. Dolly Zoom
3. Count Up
4. Kinetic Typography (word-by-word subtitles)
5. Floating Cards
6. Chart Build
7. Mask Reveal
8. Whip Pan / Zoom Transition

Basic cuts: hard cut + whoosh SFX, Graphic Match Cut, Cut on Action.

### 6.4 Generation Loop

```text
Shot card
  → Search effect library
  → Template found: fill params, validate with Zod
  → No template: read reference keyframes, write new Remotion component
  → typecheck
  → renderStill 4 frames for layout check
  → renderMedia 720p preview
  → Vision QA + human review
  → Store template/rules after approval
```

### 6.5 Remotion Implementation Details

- One composition per shot (e.g., `src/shots/S07.tsx`), props validated with Zod;
- Main composition `Final.tsx` sequences shots on the timeline with `<Sequence>`; frontend loops previews with `@remotion/player`;
- Render with `@remotion/renderer` `renderStill` / `renderMedia`; `browserExecutable` points to bundled Chrome Headless Shell;
- Use `spring`, `interpolate`, `Easing` for a consistent motion language; load fonts from bundled font directory;
- Locked shots never have files modified; new effects are stored as candidate templates and enter the library after human approval;
- Audio and SFX go through Remotion audio tracks or final FFmpeg mix; BGM ducking and loudness handled at final assembly.

### 6.6 Engineering Rules for "Polished" Motion

- 2–4 signature motion effects per video; most cuts are hard cuts; special transitions only at chapter changes, viewpoint turns, emotional peaks;
- Consistent easing, duration, travel distance, font size, primary color, safe margins;
- Transitions include sound design (whoosh / hit / riser / ambience);
- Motion syncs to music beats and voice emphasis;
- Text stays inside safe areas, never covers faces or key information;
- Motion serves "help the viewer understand/feel," not showing off;
- Pure-music passages may use only light/atmosphere; silence is allowed.

### 6.7 Boundaries for Vision Models and Video Generation

- Vision model: analyze reference keyframes, match assets, QA final keyframes (overflow, occlusion, black frames, style drift);
- Vision model does not render and cannot judge motion feel from stills alone;
- Text, data cards, transitions, compositing use Remotion code rendering;
- AI video generation only for B-roll or atmosphere; not for precise text, brand-critical motion, or transitions requiring repeated revisions.

---

## 7. Review, Retrospective, and Asset Accumulation

### 7.1 Review Room Parity with Video Review for AI

- Play with sound, pause, frame/timecode navigation;
- On-frame boxes, arrows, region coordinates (normalized 0–1);
- Timecoded comments and global comments;
- Automatically records reference frame numbers and screenshot paths;
- One-click copy of structured Markdown for AI;
- Workbench enhancements: comments bound to shot IDs, only affected shots re-rendered, A/B compare, version history, vision QA.

### 7.2 Structured Review Export Format (Example)

```markdown
# Review Notes v3

## Shot S07 (00:12.4–00:15.8)
- [00:12.4] Region (x=0.08, y=0.72, w=0.30, h=0.12), reference frame frame_00123.png:
  Subtitles cover the face; move to bottom-left, keep font size unchanged.

## Global
- Lower background music by 2 dB overall.
```

### 7.3 Fix Loop

1. Comments written to `reviews.json`;
2. `review-fix` parses comments → maps to shot/region → changes only the corresponding shot's component or params;
3. Re-renders that shot at 720p;
4. Produces A/B compare and change summary;
5. After human approval, updates version; rejection triggers redo;
6. Once all pass, lock shots and enter final render.

### 7.4 Retrospective

- `retro` reads all comments from the first to the final version;
- Identifies repeatedly emphasized preferences;
- Generates an `AGENTS.md` diff; writes after human confirmation;
- Stores approved effects back into the effect library;
- If batch needs exist, exports a `SKILL.md` and scripts for this video type;
- Batch swapping product images to generate ads for different platforms/aspect ratios is a future extension, not required in the first version (the video mentions it as a batch use case).

---

## 8. Windows Desktop Packaging (Tauri 2 + Sidecar)

### 8.1 Final Installer Layout

```text
VibeDeck/
  VibeDeck.exe
  resources/
    runtime/node.exe              Portable Node runtime
    server/                       Fastify service code + production deps
    web/                          Frontend static export
    bin/win64/
      ffmpeg.exe
      ffprobe.exe
    chrome-headless-shell/        Remotion render browser
    fonts/                        LXGW Song and other fonts
    seed/
      effects/                    Initial effect templates
      skills/                     Initial Skills
      AGENTS.md                   Default rules template
```

Not bundled: project files, raw assets, caches, API keys.

### 8.2 Startup Flow

1. Tauri reads user data dir and project dir;
2. Finds a free port (starting at 4317), generates a one-time local token;
3. Launches `resources/runtime/node.exe resources/server/dist/server.cjs` with port, resource dir, user dir, token;
4. Polls `/health`; on timeout shows logs and retry;
5. Creates window and loads `http://127.0.0.1:<port>/?token=...`;
6. Single-instance check; repeated launch activates existing window;
7. On exit, requests graceful shutdown and reaps child process; abnormal exits expose log entry.

### 8.3 Runtime and Dependencies

- **Node**: bundled Node 22 LTS, no dependency on system Node; server bundled with tsup/esbuild into a single file, production deps in `resources/server/node_modules`; native modules (e.g., `better-sqlite3`) match Node ABI and live in a normal directory.
- **Remotion**: server imports `@remotion/renderer` directly, calls `renderStill` / `renderMedia`; Chrome Headless Shell pre-downloaded to `resources/chrome-headless-shell` and passed via `browserExecutable`; Tauri WebView2 does not replace Remotion's render browser.
- **FFmpeg**: bundled `ffmpeg.exe` / `ffprobe.exe`, resolved from `resources/bin/win64`; calls use `CREATE_NO_WINDOW`; include license notices for external distribution.
- **Fonts**: bundled; frontend and Remotion both load from resource dir to avoid font inconsistency across machines.
- **Seed**: first launch copies `seed/` into new projects; never overwrites existing project rules.
- **Audio analysis**: optional Python sidecar or essentia.js; if bundling Python runtime/deps, handle separately; first version may use a Node/WASM approach or optional download.

### 8.4 Data Directories

- Default projects: `Documents\VibeDeck Projects`
- Config: `%APPDATA%\VibeDeck`
- Cache: `%LOCALAPPDATA%\VibeDeck\cache`
- Logs: `%LOCALAPPDATA%\VibeDeck\logs`
- API keys: Windows Credential Manager; never in project, installer, or logs
- Uninstall does not delete project directory by default; offer "also delete app cache" option

### 8.5 Installer and Release

- Tauri 2 `bundle.targets: ["nsis"]`, producing `VibeDeck_<version>_x64-setup.exe`;
- Per-user install by default, no admin required; detect WebView2, handled by installer if missing;
- Optional Tauri Updater + GitHub Releases; manual updates acceptable for personal use initially;
- Without a code-signing certificate, SmartScreen may warn "Unknown publisher"; buy a certificate before public distribution;
- Target Windows 10/11 x64; macOS/Linux builds are out of scope for the first version.

### 8.6 Portability Across Machines

- Project folder contains all JSON, rules, Remotion project, and asset index; install the exe on the new machine + sync the project folder;
- Relative paths + assetId/hash; SQLite and caches can be rebuilt;
- Do not sync `node_modules`, `.vibe/cache`, or proxy videos; do not open the same project on two machines at once;
- Re-enter API keys on the new machine; fonts come with the installer;
- Optional remote access to the old machine (Tailscale/LAN + auth), not the primary approach.

---

## 9. Implementation Dependency Order and Acceptance (No Schedule)

> This section gives only dependency order and acceptance criteria; it does not assign dates, days, or durations. The implementing AI schedules the work.

### 9.1 Implementation Slices (In Dependency Order)

1. **Local Web vertical slice**
   - Project creation/directory generation; asset import, 720p proxies, thumbnails, SQLite index;
   - STT transcription (one provider first); transcript editing; deletion suggestions; rough-cut timeline; FFmpeg export.
   - Acceptance: real footage can create a project, transcribe, deleting a sentence changes the timeline, export subtitled rough cut; no fake buttons.
2. **Music, storyboard, motion preview**
   - `Music` folder and BGM import; beat/energy analysis; `beatmap.json`/`audio_plan.json`;
   - Storyboard wall and `shot_plan.json`; effect library and 5 templates (Parallax Push-in, Dolly Zoom, Count Up, Kinetic Typography, Floating Cards);
   - Remotion Player preview + 720p render.
   - Acceptance: 60-second footage generates 3 motion shots, each can be regenerated and previewed individually.
3. **Review, targeted fix, vision QA**
   - Timecoded/region/global comments; `reviews.json`; comment-to-shot mapping;
   - `review-fix` re-renders only affected shots; A/B; vision QA checklist; version history.
   - Acceptance: commenting "subtitles cover the face" re-renders only that shot and produces A/B; locked shots cannot be modified.
4. **Final assembly and asset accumulation**
   - 1080p render, subtitle burn-in/SRT, BGM ducking, loudness normalization, cover;
   - Effect storage, `AGENTS.md` rule updates, Skill export, cost report.
   - Acceptance: export 1080p MP4 + SRT; approved effects reusable in new projects; rule updates have diffs.
5. **Tauri shell and sidecar**
   - Tauri launches bundled Node service, health check, loads local port, single instance, shutdown cleanup;
   - Dev/prod path resolution.
   - Acceptance: double-click dev build opens an independent window; closing the window leaves no Node process behind.
6. **Resource bundling and installer**
   - Bundle Node, FFmpeg, Chrome Headless Shell, fonts, seed;
   - NSIS installer; data directories; API key storage; WebView2 handling.
   - Acceptance: on a clean Windows 10/11 x64 VM (no Node/FFmpeg/Chrome dev environment), install, create a project, render a Remotion shot, and export a finished video; offline launch and local rendering still work.
7. **Portability and optional extensions**
   - Copy/sync project folder to another machine; cache rebuild;
   - Optional: local ASR, batch product images, Skill batch, multi-AI collaboration, cloud GPU 3D (listed by the video as future topics).

### 9.2 General Definition of Done for Every Slice

- Truly starts and completes a demo; not a static mock;
- Really calls FFmpeg/Remotion/API adapters;
- Critical paths have automated tests or repeatable acceptance scripts;
- Error handling, logging, retry, cost tracking;
- Every AI change is undoable/reversible;
- Never damages raw footage or locked versions;
- Git commit, with startup instructions, acceptance results, and known issues recorded.

### 9.3 Hard Constraints for the Coding AI

- Build the local Web vertical slice first, then wrap Tauri; do not package before functionality is verified;
- Do not build a full NLE (complex color grading, keyframe curves, professional multi-track) in the first version;
- Models never edit binary video directly; no arbitrary shell;
- Do not use video generation models for core text/data cards/transitions;
- Vision models do not replace human aesthetic judgment;
- Never fake API results; when no key is available, provide an explicit mock/demo mode and label it;
- Model names/providers are replaceable; do not hard-code specific models from the video.

---

## 10. Risks, Boundaries, and Open Items

1. **Vision model limitations**: still frames cannot reliably judge motion feel; motion needs short previews + human review; VLM only does verifiable layout/occlusion/style checks.
2. **Generative video limitations**: text, data cards, brand consistency, and exact timecodes are unsuitable for video generation models; use Remotion code rendering.
3. **Agent safety**: tool whitelist, project-directory sandbox, raw footage read-only, delete confirmation, per-step versioning.
4. **Cost**: transcription/VLM/LLM costs vary with usage; need budget caps, hash caching, keyframe sampling; the video's "specific costs" have no transcript numbers—use actual billing.
5. **Model and benchmark claims**: model names and rankings reflect the video's time and may not be available now; workbench uses a provider adapter layer.
6. **Dictionary completeness**: the video only shows the dictionary's contents and selected entries; the full 48 entries require the author's public document/dictionary; first version includes the category framework and 8 effects, without fabricating the full 48 entries.
7. **Prompt originals**: only the music prompt and a few other items can be confirmed verbatim; the rest are reconstructed and labeled as such.
8. **Licensing**: check licenses for FFmpeg, Chrome Headless Shell, fonts, Remotion, open-source motion libraries, and reference assets; personal use differs from public distribution; `Video Review for AI` is MIT—its interaction and export format can be referenced.
9. **Windows distribution**: without a signing certificate, SmartScreen may warn; installer and auto-update need later configuration.
10. **Sync and SQLite**: do not open the same project on two machines simultaneously; `.vibe/state.db` and caches are not synced; project JSON/assets/code are the portable assets.
11. **Author's future topics**: multi-AI long-video collaboration and cloud GPU 3D rendering are previewed, not part of this tutorial's path; if implemented, design them as separate extensions.

---

## Appendix A: Prompt Pack

> Note: A5 is the translation of the exact on-screen Chinese from the video; all other prompts are engineering prompts reconstructed from the blogger's method for the workbench Skills, not the author's original text.

### A1 Environment Setup (Reconstructed)

```text
Check the video production environment on this computer and install or configure
FFmpeg, ffprobe, Node.js, and the dependencies Remotion needs.
Do not modify my personal files; write installation steps, versions, paths, and
verification commands into the project environment notes.
When done, actually run an FFmpeg version check and a minimal Remotion render test.
```

### A2 Project Folder Planning (Reconstructed)

```text
Before editing, plan and create the project folder structure.
Requirements: raw assets read-only; separate scripts, assets, references, music/SFX,
motion project, editing project, cache, previews/review, and final output;
all paths relative; create AGENTS.md placeholder and project.json.
Use: 01-文案与脚本, 02-口播素材, 03-参考资料, 04-视觉素材, 05-音乐与音效,
06-动效工程, 07-剪辑工程, 08-临时文件与缓存, 09-预览与审片, 10-最终成片.
```

### A3 AGENTS.md Create/Update (Reconstructed)

```text
Read the existing AGENTS.md, script, assets, and references for this project.
Generate or update AGENTS.md based on my preferences and this project's goals.
It must include: goals, work boundaries, asset usage principles, storyboard and visual
rules, audio and rhythm preferences, and prohibited items.
Write only executable rules; if a preference is unclear, ask first—do not invent habits.
When updating, show a diff and wait for my confirmation before saving.
```

### A4 Talking-Head Rough Cut (Reconstructed)

```text
Check the verbatim transcript sentence by sentence. Delete only:
slips of the tongue, repetition, meaningless filler, retakes after mistakes, and
clearly excessive pauses with no informational value.
Do not delete opinions, facts, examples, punchlines, or emotionally meaningful pauses.
Mark uncertain passages as "needs confirmation"; do not delete them directly.
Output JSON: each entry contains segmentId, start, end, reason, confidence.
Only produce deletion suggestions and a rough-cut plan; do not modify raw assets.
Generate the timeline only after I confirm.
```

### A5 Music (Original Video Text, 06:45 Frame; Translated)

```text
Listen to the whole voiceover first; analyze the purpose and emotion of each section.
Actually listen to the music; don't just look at the file name.
Plan the entrance, exit, pauses, and climax.
Important points and punchlines can be specifically designed.
Allow silence; you don't have to fill the whole timeline from start to finish.
```

### A6 Visual Planning (Reconstructed)

```text
First think: what should the viewer understand, feel, and anticipate right now?
If the existing shot is enough, let it continue.
Before cutting away, ask: what is lost by cutting now? What is gained by holding one more beat?

7 common intents:
1. Express an attitude or emotion
2. Make people believe a result
3. Help people understand cause and effect
4. Distinguish characters/roles or collaborative relationships
5. Create surprise or a punchline
6. Compare differences
7. Establish space or explain a path

They may overlap or be temporarily unused; pure-music passages may simply pursue light/atmosphere.
Analyze my edited voiceover, use your creativity, and plan all visuals for the entire video.
Output shot cards as JSON: timecode, intent, visual type, effect name, references, assets,
transitions, SFX, acceptance criteria.
Plan only; do not generate or modify the final video.
```

### A7 Reference and Motion Generation (Reconstructed)

```text
Work only on shot {shotId}.
Search the effect library first; prefer the closest template and fill its params.
Only if no template fits, write a Remotion component based on the reference.
Borrow only the visual language (motion, composition, rhythm, typography) from the reference;
do not copy its content.
Do not modify other shots or any locked shot.
First output a 720p preview and 4 keyframes.
Check: text safe area, subtitle occlusion, clean cut at start/end, style matching AGENTS.md.
```

### A8 Review Fix (Reconstructed)

```text
Only modify the shot and region named in the comment.
Do not change font size, copy, colors, or other shots unless the comment explicitly asks.
First read reviews.json and the corresponding shot preview, then list a fix plan.
After editing, output: change summary, affected files, new preview version.
Generate an A/B comparison and wait for human approval; do not auto-lock.
```

### A9 Retrospective (Reconstructed)

```text
Read all review comments and accepted changes from the first to the final version.
Identify preferences I emphasized repeatedly; remove one-off notes and merge duplicates.
Group into "visual preferences / rhythm preferences / audio preferences / prohibited items,"
generate a diff to append to AGENTS.md, and wait for human confirmation before saving.
Also list candidates for effect templates or Skills; do not overwrite existing templates automatically.
```

---

## Appendix B: AGENTS.md Initial Template (Engineering Version)

> Note: organized from the rule points shown in the video and mapped to this project's directories; not a verbatim transcript of the author's text.

```markdown
# Video Project Rules

## Goals
First understand who should see this and what they should remember or feel.
Based on the available assets and this round's goals, choose the narrative, visuals, and sound independently.

## Work Boundaries
- Check project requirements and assets before production.
- Reference videos, screenshots, and examples in the script are source material only; do not copy their content.
- Keep locked copy, shots, and audio as agreed.
- Facts, tests, and citations must be grounded.
- Protect privacy; keep raw footage and reversible project versions.
- Default Chinese title font: LXGW Song; accent color #1152C5.
- Follow the existing directories; new final videos go to `10-最终成片/`.

## Proactively Find and Use Assets
For each shot's actual needs, decide independently:
code generation, web asset search, local asset search, AI generation,
real data visualization, or 3D rendering.
Prefer commercially usable, high-quality assets, and record sources.

## Storyboard and Visuals
First think: what should the viewer understand, feel, and anticipate right now?
If the existing shot is enough, let it continue.
Before cutting away, ask: what is lost by cutting now? What is gained by holding one more beat?

7 intents:
express an attitude or emotion, make people believe a result,
help people understand cause and effect, distinguish characters/roles or collaboration,
create surprise or a punchline, compare differences, establish space or explain a path.
They may overlap or be temporarily unused; pure-music passages may simply pursue light/atmosphere.

## Personal Preferences (Examples; edit as needed)
- Mostly flat; no gradient glow.
- Pauses no longer than one second.
- Use real screen recordings for operation demos.
```

---

## Appendix C: Final Deliverables Checklist

- [ ] `VibeDeck_<version>_x64-setup.exe` (Tauri 2 NSIS installer)
- [ ] Working local web workbench (five rooms)
- [ ] Project directory template, default `AGENTS.md` template, `project.json` and other data contracts
- [ ] Built-in AI crew workflows: transcription, rough cut, music, storyboard, motion, review fix, retrospective
- [ ] Effect library and first 8 effect templates
- [ ] Review Room: timecoded/region/global comments, A/B, partial re-render, vision QA
- [ ] Bundled Node, FFmpeg, Chrome Headless Shell, fonts, seed
- [ ] Data directories, API key credential storage, logs, version rollback
- [ ] Clean Windows 10/11 x64 VM installation and finished-video acceptance record
- [ ] Migration notes: project folder sync, cache rebuild, key re-entry
- [ ] Full transcript/video path/reference source record (for verification; not included in installer)
```
