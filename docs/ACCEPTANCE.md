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
