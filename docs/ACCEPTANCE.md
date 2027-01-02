# Acceptance Records

Each slice's acceptance script runs against the real server, the bundled FFmpeg and the synthetic
sample material (`scripts/make-samples.mjs`). AI calls use the labelled mock provider (PREFLIGHT D1).

## Slice 1 — local web vertical slice (2026-12-31)

`pnpm accept:slice1` → **17/17 checks passed** (≈13 s on i5-10210U).

- project folder tree created (01–10, AGENTS.md, project.json); raw file copied read-only
- 720p CFR short-GOP proxy, poster, filmstrip, waveform peaks, silence map (14 ranges)
- transcript written, labelled `mock · fixture`
- rough-cut plan finds the filler「嗯」, the repetition「这个工作台可以」, the aborted retake「它的速度比手工」
  (red) and the 2.6 s pause
- accepting suggestions shortens the timeline (25.9 s → 21.2 s); deleting a sentence ripples the timeline
  and removes it from the captions
- locking creates `timeline v1`; a locked rough cut rejects edits
- export: 1080p H.264/AAC with burned-in subtitles; duration equals the locked timeline (±0.25 s);
  every SRT cue falls inside the video

Also verified by hand in the browser: transcript strike-through, live duration update, cut-aware player,
lock and export from the Rough Cut Room.

Known issues:
- The mock STT spreads words evenly inside each sentence (no forced alignment), so word-level cut points
  are approximate until a real speech-to-text provider is configured.

## Slice 2: Music, Storyboard, Motion Preview (`pnpm accept:slice2`)

Date: 2026-12-31 · Machine: i5-10210U / 16 GB / Intel UHD · Providers: mock (labelled) · Result: **16/16 PASS** (~210 s, mostly Remotion renders at 720p, concurrency 2).

| Check | Result |
|---|---|
| Effect library (8 templates, manifest + prompt + component) seeded into the project | PASS |
| Storyboard planning refuses until music is locked ("music first, picture second"), with an explicit override | PASS |
| Beatmap: tempo ≈ 120 BPM on the synthetic track; sections intro/build/drop/break/outro | PASS (120.0 BPM; drop at 21.2 s vs. 24 s designed, snapped to bar) |
| Audio plan: BGM cue with fades + ducking, climax highlight, pause before the result | PASS |
| Shot plan tiles the locked timeline; every shot has an intent; 3–4 motion shots, the rest keep the speaker | PASS (3/7) |
| Spoken numbers → count-up (60 → 20 分钟, compare value kept) | PASS |
| Every motion shot renders 4 layout stills + a 720p preview whose duration matches the shot | PASS |
| One shot regenerates alone (revision 2, others untouched) | PASS |
| No template → the motion designer writes a component, it is registered and rendered | PASS (mock writes a rule-based title component, labelled) |
| Locked shot rejects edits (409) | PASS |

Known issues:
- Beat tracking is plain TS (spectral flux + DP). Fine on clear 4/4 material; expect ±1 bar section boundaries on real music. Essentia.js stays an option (PREFLIGHT R7).
- First bundle of a project's Remotion sources takes ~25 s; later renders reuse the cached bundle (keyed by source hash).
- Rendering runs in Chrome Headless Shell downloaded by `@remotion/renderer` into `packages/renderer/node_modules/.remotion` (dev). Packaging (slice 6) must copy it to `resources/chrome-headless-shell`.

## Slice 3: Review, Targeted Fix, Vision QA (`pnpm accept:slice3`)

Date: 2026-12-31 · Providers: mock (labelled) · Result: **15/15 PASS** (~330 s).

| Check | Result |
|---|---|
| Review copy v1: 720p, audio, duration = locked timeline; carries motion shots, BGM, subtitles | PASS (24.40 s) |
| Point / region / global comments map to shots by time (global stays unassigned) | PASS |
| `review_fix` re-renders only the commented shots; untouched shots keep revision 1 | PASS |
| "挡住脸了，往右一点" moves the layer right; "文字改成「…」" changes the text param | PASS |
| A/B previews exist; comments wait for accept/reject; reject restores params and the previous preview | PASS |
| Locked shot is never touched by fixes | PASS |
| Version history keeps v1 and v2 | PASS |
| QA measures loudness, peak, black/frozen frames and the motion layer's real bounding box (transparent layer render) | PASS |
| QA vision step uses contact sheets (images only); mock VLM clearly labelled, makes no claims | PASS |
| QA catches a layer pushed outside the safe area (85%,37% 15×26%) and turns it into a comment | PASS |
| Markdown export groups comments by shot | PASS |

Known issues: the mock "review fix" reads common Chinese notes with rules (move/scale/rename/swap/remove); anything else is reported as "needs a real model or a manual edit" rather than guessed.

## Slice 4: Final Assembly and Asset Accumulation (`pnpm accept:slice4`)

Date: 2026-12-31 · Result: **15/15 PASS** (~9 min, 1080p Remotion renders on an i5-10210U).

| Check | Result |
|---|---|
| Final MP4 1920×1080 @30, duration = locked timeline; AAC 48 kHz stereo | PASS |
| Loudness normalised (−16.8 LUFS, peak −1.5 dBTP) | PASS |
| Motion shots rendered at full resolution (muted; dialogue comes from the EDL) and laid in | PASS |
| SRT sidecar + burn-in, cover frame with title | PASS |
| BGM mixed per audio plan (fades, ducking via sidechaincompress, planned silences) | PASS |
| Final approval locks every shot; edits are rejected | PASS |
| Custom shot → library candidate → approved → seeded into a new project | PASS |
| Retro proposes AGENTS.md rules from comments as a diff; accepted rule written, old version archived | PASS |
| Cost report per job type; Skill export (SKILL.md + effect manifests) | PASS |
| Raw footage untouched (hash + read-only) | PASS |

## Slices 5–6: Desktop Shell Contract and Staged Resources (`pnpm run stage && pnpm accept:desktop`)

Date: 2026-12-31 · Result: **7/7 PASS** (~220 s). Staged `resources/` = 835 MB.

| Check | Result |
|---|---|
| Staged service starts from `resources/runtime/node.exe` and prints `AICLIP_READY` | PASS (12 s cold start) |
| `/health` public; API returns 401 without the launch token | PASS |
| `/?token=` → HttpOnly cookie → UI served | PASS |
| FFmpeg resolved from `resources/bin`, PATH has no Node/FFmpeg/Chrome | PASS |
| Remotion shot renders with the bundled Chrome Headless Shell and runtime | PASS |
| 1080p final MP4 exported in production mode | PASS |
| Closing stdin stops the service; no Node process left | PASS (exit 0 after 59 ms) |

Not verified here: compiling the Tauri shell and the NSIS installer (no Rust toolchain on this machine; C: is full). See `docs/DESKTOP.md`.

## Slice 7: Portability and Cache Rebuild (`pnpm accept:slice7`)

Date: 2026-12-31 · Result: **7/7 PASS** (~3 min).

| Check | Result |
|---|---|
| Portable copy leaves out `.aiclip/`, proxies, temp, renders; keeps raw files | PASS |
| Copy opens at a path with spaces and CJK characters, same project id | PASS |
| Health reports missing derived files, raw files present | PASS |
| Cache rebuilt (proxies, thumbnails, waveforms) | PASS |
| Locked rough cut, music and shot plan survive the move | PASS |
| Review copy assembles in the moved project | PASS |
| Shot regenerates; Remotion bundle rebuilt in `.aiclip/cache` | PASS |

## Motion Toolkit (`pnpm accept:motion`)

Date: 2027-01-01 · Result: **20/20 PASS** (~5 min). Each effect is really rendered by Remotion. The motion layer is rendered alone on a transparent background and measured: bounding box, movement between frames, colour content, transition progress. Nothing is judged by eye.

| Check | Result |
|---|---|
| 15 templates seeded (7 new); every param labelled; presets present | PASS |
| Bad option refused at save time with a readable message (400) | PASS |
| 画中画: window top-right at the requested size (0.40 × 0.42) | PASS |
| 画中画: window shows the B-roll (saturation 0.95), not the placeholder | PASS |
| 画中画 reverse: screenshot full-frame, speaker in a corner | PASS |
| Live-preview props use same-origin URLs, no launch token | PASS |
| 画中画 preview renders with the video material (fetched over HTTP by the renderer) | PASS |
| 艺术字: all 7 styles render, centred | PASS |
| 关键帧图层: layer moves along its keyframes (x 0.10 → 0.46) | PASS |
| 关键帧图层: image + shape placed where asked | PASS |
| 通用关键帧: lower third rises into place (any template can move) | PASS |
| 人名条: rests bottom-left inside the safe area | PASS |
| 线条圈注: circle lands on the target point | PASS |
| 线条圈注: stroke draws progressively (0.01 → 0.21 × 0.27) | PASS |
| 转场（擦除）: layer revealed progressively | PASS |
| 转场（闪白）: first frames flash (luma 185 → 18) | PASS |
| 代码动画: pattern animates with no footage | PASS |
| 分屏对比: both materials fill the frame | PASS |
| New effects composite into the full review cut | PASS |

The first run found two real bugs, both now fixed:
- The path-draw stroke looked finished from the first frame. `non-scaling-stroke` breaks dash lengths; paths are now scaled to pixels.
- The flash faded within two frames because of an eased curve; it now decays linearly.

Unit tests: 25/25. They cover manifest validation, presets against their own schemas, enum, keyframe and layer checks, and the storyboard rules for lower thirds and picture-in-picture.

## Voice-over: GLM-ASR, AI voice-over, A-roll order, arranged rough cut (`pnpm accept:voice`, 2027-01-02)

23/23 checks passed (79 s), plus `pnpm accept:slice1` 17/17 as a regression run and `pnpm test` (unit tests incl. GLM request shape, text-to-speech-range alignment, arranged regions, hooks, pacing, proxied multipart).

- GLM-ASR chunk plan: a 270 s recording → 11 chunks, all ≤ 28 s, each cut inside a silence. The GLM adapter sends `file` (WAV), `model`, `prompt` (previous chunk text); no OpenAI-only fields. Real GLM calls were not made (no key in dev); the original error (`1214 transcriptions不支持当前文件格式`) came from sending FLAC.
- Text → voice-over with the labelled mock TTS: 5 sentences, 13.8 s WAV imported as A-roll `AI口播_<time>.wav`, audio proxy made, transcript taken from the script sidecar (no STT call, logged).
- A-roll reorder via API changes which recording opens the rough cut.
- Pacing preset "紧凑" (`maxGapMs` 350): 44.0 s → 36.2 s.
- 爆点前置 (rule engine with the mock LLM) copies「为什么 99% 的新手都剪错了节奏？」to the front; it still plays in its place; every sentence is its own clip; manual reorder and "恢复原顺序" work; the arranged cut locks and exports (38.6 s MP4, SRT starts with the hook).
- Installed fonts: 231 families listed with Chinese names (name-table reader), Microsoft YaHei present.

Known issues: GLM-ASR returns no timestamps, so word timings inside a chunk are estimated from speech ranges (fine for rough-cut decisions and captions, not frame-exact). The mock TTS is a tone, not speech.

## Post-production: import wizard, manual timeline, program monitor, subtitle style (`pnpm accept:post`, 2027-01-02)

**24/24 checks passed** (168 s), plus `pnpm accept:slice1` 17/17 as a regression run and `pnpm test` 48/48 (13 new unit tests for the timeline ops).

- Import: one request with a `kind` before each file (the wizard's format) keeps every file's role; voice recordings are transcribed automatically after ingest.
- Timeline after the rough-cut lock: razor (one more clip, same length, v1 → v1.1), ripple delete (732 → 700 frames), ripple trim (−15 frames), clip reorder; captions stay inside the cut and in order; undo and redo.
- Picture track without a storyboard: B-roll and a screenshot laid on V2 with the new 全屏画面 template; the track keeps tiling the cut; a shot edge dragged to 5.0 s.
- Captions: text edit, new caption at the end. Subtitle style (yellow, box, top) burned in by FFmpeg and found in the top band of the frame.
- Program monitor props: every shot, captions and style, same-origin URLs only.
- Export length = edited timeline (22.83 s). The review cut renders the two hand-placed shots first, then lays them in (colour bars visible, mean saturation 210); raw footage untouched.

Also checked by hand in the browser: drag-trim, razor and Delete on V1 with live monitor update, transition gallery (hover previews, applied dissolve shows as ◆ on V2), effect dictionary previews over the project's own footage, subtitle style panel, import wizard (role guesses: 背景音乐 / 口播视频 / B-roll / 截图 / 文案; manual role change; order kept; script saved).

Known issues:
- The first run found `Alignment=8` put "top" captions at the left: libass reads SRT force_style alignment in legacy SSA numbers. Fixed (2 bottom / 6 top / 10 middle).
- Custom (AI-written) component shots are shown as the speaker picture in the browser monitor; the review cut and final render them.
- Relocking the rough cut rebuilds the timeline from the transcript; manual timeline edits are replaced (old versions stay in `07-剪辑工程/versions`). The unlock button warns.

## Feedback round 3: matching v3, compound clips, copy/paste, repeats, render speed (`pnpm accept:broll`, 2027-01-04)

**52/52 checks passed** (37 s, was ~7 min). Regression: `pnpm accept:post` 24/24, `pnpm accept:voice` 23/23, `pnpm accept:slice2` 16/16, `pnpm test` 98/98 (new: shot-change sampling, cut-bounded pieces, picture needs, semantic spread, learned examples, `shotPaste`, usage ledger, de-duplication with the three repeat settings, callbacks, turned-down clips in rotation), `pnpm typecheck`, web build.

- Matching v3: analyses are stamped `detail: 3` with locally detected picture changes (`cuts`); on mock providers the picture-need rewrite, the embeddings and the look-check say in the job log that they are skipped.
- Compound clip (复合片段): two pieces (beach 0.5 s…, street 1 s…) fill one gap as one shot of the gap's length, one undo step; both pieces are stored as hand-picked examples; the program monitor gets both pieces resolved; the review cut renders it at full length with no black.
- Copy/paste: a copied compound shot pasted at frame 0 keeps its pieces (`粘贴的画面`), undo restores the track.
- Render speed: every auto/compound shot of the review cut goes through the FFmpeg fast path (`渲染 6 个镜头用了 7.5 秒：6 个纯素材镜头直接用 FFmpeg 剪`, before ~4 min through Remotion). `scripts/check-fastshot.ts` renders six cases both ways (video cover / contain / past its end, still push-in / pan-left contain, a three-piece compound): identical frame counts, SSIM 0.91–0.98, 15–30× faster per shot; the remaining difference is colour (Remotion's browser JPEG frames).
- 「这里不要这段」 still re-matches with another picture with the new rotation (found by this run: the clip with the most unused footage was the one just turned down; now skipped by a looser turned-down check in the matcher, the de-duplication filler and the planner).

Also checked by hand in the browser (mock-only server on a copy of the acceptance project): open the compound editor from the 待人工补 list and by double-clicking a V2 clip; split + delete shows 「还差 1.53s」, 「加入复合片段」 from the source monitor fills exactly the rest (「正好填满」), Ctrl+C / Ctrl+V shows 「超出 1.53s」 with the hatched overflow, trimming snaps to 「空缺结束」, dragging reorders pieces, 取消 asks before discarding (also after a reload), 确定 fills the track (「复合片段 · 2 段」 on V2, the 待人工补 flag gone); copy/paste of V2 shots at the playhead; no emoji left on buttons. Found and fixed during that check: the V2 label showed the first piece's file name, a 1-frame sliver next to the gap was left behind, the discard dialog had two 「取消」 buttons, the draft's undo history was lost on reload.

Installed-app bug report (v0.5.0): 审片 failed with `Module build failed: EISDIR … read` on one project. Not reproducible afterwards with the installed runtime, bundler, sources and the same project path, nor with the installed server on a copy of an acceptance project (it rendered fine). Bundling is hardened instead (see PREFLIGHT 2027-01-04): serialised with the working directory restored, explicit folder imports, failing files logged, one clean retry without the webpack cache.

Known issues:
- Moving videos (运镜 on a video), captions, keyframes, layout moves and transitions still render through Remotion (now with one browser per job and 2–4 shots at once).
- Semantic candidates need an embedding model on the new `embed` route; with the mock they are skipped.
- The EISDIR root cause is not confirmed; if it comes back, the job log now names the file that failed.

## Feedback round 2: B-roll precision, taste, manual fills, V2 multi-select (`pnpm accept:broll`, 2027-01-03)

**45/45 checks passed** (323 s). Regression: `pnpm accept:post` 24/24, `pnpm accept:voice` 23/23, `pnpm accept:slice2` 16/16, `pnpm test` 83/83 (12 new unit tests: clip pieces, piece-level picks, flawed frames, 想要/不要/不用/rejected pieces, second piece for long sentences, confidence through placements; shotSwap, shotMove, multi move/clear, locked refusals).

- Matching on pieces: the voice-only cut gets 5 shots covering 100 %; the beach / night street / screenshot sentences show their clips; the two sentences nothing fits are placed but flagged `· 待人工补` (low confidence), the rest are not; every auto shot says why and how sure (`把握 NN%`); analyses are stamped `detail: 2`.
- Taste: a 「不要城市夜景街道」 line keeps the street clip off (also out of rotation fills); an asset set to 不用 is never auto-placed; with the preferences cleared the beach clip comes back.
- 「这里不要这段，换一段」: the piece is recorded for the sentence under it in `brollPrefs.rejects`, only that part is matched again (one undo step, the rest of V2 unchanged) and shows another picture.
- Manual fill: a piece of the beach clip (in point 1.5 s) fills a 待人工补 slot; re-running auto B-roll keeps the hand-filled shot.
- V2: swapping two clips exchanges the pictures and keeps the slot times; sliding a two-shot selection by 15 frames keeps their lengths and the track still tiles; two undos restore the picture track exactly.

Also checked by hand in the browser (mock-only server on a copy of the acceptance project): 素材箱 → source monitor with I / O marks (3.0–4.5 s) filled into the selected 待人工补 slot (1.5 s at in point 3.01 s); drag a V2 clip onto another → swap, and back; Ctrl-click → 「已选 2 个」; the preferences panel; the auto-shot bar in the inspector and 「换一段」 re-matching frames 76–156 only. Found and fixed during that check: the click after a drag that ended on another clip was swallowed (selection did nothing once), and filling a slot left a 1-frame sliver (now covered when under ~0.3 s).

Known issues:
- With mock providers the pieces come only from file names (no per-frame descriptions) and the look-check (看图核对) is skipped with a log line; the piece-level matching and the check need a real VLM on `vlm` and a real LLM on `llm.plan`. The check adds one VLM call per 12 picks.
- `shotMove` overwrites what lies at the destination (like Premiere's overwrite); the place it left shows the speaker again (black for a voice-over until filled).
- Rubber-band (box) selection is not there yet; use Ctrl / Shift-click or Ctrl+A.

## Feedback round: voice-over + footage, transcription fixes, material handling (`pnpm accept:broll`, 2027-01-02)

**29/29 checks passed** (175 s). Regression: `pnpm accept:voice` 23/23, `pnpm accept:post` 24/24, `pnpm accept:slice2` 16/16, `pnpm test` 71/71 (23 new unit tests: batch replacement, punctuation, B-roll matching and placement, STT chunk planning).

- Transcription options: hot words and a replacement list saved in `project.json`; a new transcript gets the saved replacements automatically (the job logs them).
- Delete material: an unused reference image leaves the project, its file moves to `08-临时文件与缓存/回收站/` with an `.asset.json` record; deleting the voice-over while the locked timeline uses it is refused with a message that says where it is used.
- Batch replace: transcript text and per-character words change together (`下期见 → 下次见`) and the pair is remembered; after the lock it reaches the timeline captions too (`日落 → 落日`).
- Punctuation shown as spaces: program monitor captions carry no `，。！？` (e.g. 「大家好 今天聊聊配音剪辑 口播」) while `captions.json` keeps the punctuation.
- Storyboard from an old desktop client (`{ force: {} }`, what the async `confirm()` produced) is accepted; a really bad request now names the field (`请求参数不正确（force：…）`).
- Footage analysis with the mock vision model: 3 clips analysed, every result labelled 〔模拟视觉·只看了文件名〕.
- 按口播自动配画面 on a voice-only cut (AI voice-over, no picture): 4 full-frame shots cover 100 % of the 12.6 s timeline; the beach sentence shows the beach clip, the night-street sentence the street clip, the screen sentence the screenshot letterboxed; shots tile the timeline; a 3 s clip hands over instead of freezing; one undoable step; a re-run replaces its own shots; undo restores the previous picture track.
- Review cut: same length as the timeline and **no black stretch** (FFmpeg blackdetect) — the voice-over is covered by footage everywhere. Raw material untouched.

Also checked by hand in the browser (mock-only server): fold/unfold of the material bins, transcription settings panel, in-app delete confirmation and the refusal toast, 素材箱 with import button / 分析画面内容 / 按口播自动配画面, V2 filled with the matched shots in the monitor, subtitle panel with the punctuation buttons and batch replace.

Known issues:
- With the mock providers matching only uses words in file names (and tags/descriptions you type); real content matching needs a vision model on the `vlm` route (frames only) and a real LLM on `llm.plan`.
- Auto B-roll shots are rendered (Remotion) before the review cut, like every V2 shot: many short shots make the first review render slower.
- Starting a second dev server on the same projects folder marks jobs running in the first one as interrupted (startup recovery); run one server per projects folder.
