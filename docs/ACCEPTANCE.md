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
