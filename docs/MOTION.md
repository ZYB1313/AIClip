# Motion toolkit

Everything is rendered by Remotion from code: no video-generation model and no external editor. A shot picks one **template** (or a custom component the AI writes), sets its parameters in the inspector, and gets the **universal layer controls** (position, scale, keyframes) and **transitions** for free.

## Templates (15)

| Category | Template | What it does | Material |
|---|---|---|---|
| 画面与素材 | 画中画 Picture in Picture | material in a framed window over the speaker, or material full-frame with the speaker in a corner; pop/slide/fade, corner, size, label | video / image |
| 画面与素材 | 分屏对比 Split Screen | two materials (or speaker + material) side by side or stacked, sliding divider, labels | video / image |
| 图形与文字 | 艺术字 Art Title | display text: stroke, 3D shadow, two-tone, handwriting (self-drawing), stamp, block, gradient; rise/pop/typewriter/blur/draw entrances; 4 font families | – |
| 图形与文字 | 关键帧图层 Keyframe Layers | free layers (text, image, video, shape/arrow), each moving on its own keyframes | optional |
| 图形与文字 | 线条圈注 Path Draw | self-drawing circle, underline, arrow, box, tick or any SVG path, with a note | – |
| 图形与文字 | 人名条 Lower Third | name and title strip: bar, line or tag | – |
| 图形与文字 | 逐字动态字幕, 数字滚动, 浮动卡片, 图表生长, 遮罩揭示 | (from slice 2) | – |
| 代码生成 | 代码动画 Code Canvas | generative patterns from the frame number alone: particles, grid wave, orbits, flow lines, bars, rings, with an optional title | – |
| 空间与运镜 | 视差推进, 希区柯克变焦 | (from slice 2) | optional image |
| 剪辑与转场 | 甩镜转场 | (from slice 2) | – |

Each manifest (`seed/remotion/src/effects/<id>/manifest.json`) declares typed parameters (text, number range, colour, option list, material, keyframes, layers) with Chinese labels, plus one-click **presets**. The inspector draws a form from it, so no JSON is needed. JSON stays available under 高级.

## Universal layer controls

Every template and custom component accepts these params, applied by `ShotComposition`:

- `_scale`, `_dx`, `_dy`: size and offset (fractions of the frame).
- `_keyframes: [{ at, x, y, scale, rotate, opacity }]` on the shot's 0–1 timeline and `_ease` (`out`, `inOut`, `in`, `linear`, `spring`). The inspector offers named motions: fly in from left or right, rise, pop in, slow push-in, float, fade in/out, or custom keyframes.

## Transitions

`transitionIn` / `transitionOut` on each shot:

- Layer transitions move the motion layer (or a full-frame shot) over the footage: 叠化, 从右/左/下推入, 擦除, 圆形展开, 甩镜.
- Cut effects act on the whole picture: 推近冲击, 闪白, 模糊聚焦, 故障, 震动.

## Live preview

The Director inspector previews built-in templates instantly in the browser with `@remotion/player`, running the same `ShotComposition` and templates the renderer uses. Every parameter change shows immediately, and 保存并渲染 produces the real 720p preview. Custom components are compiled per project, so they show only after rendering.

## Material

Material params hold an assetId. Before rendering, the server replaces every assetId in params with `{ src, kind }` (proxy for previews, original for the final render; `resolveMedia` in `apps/server/src/workflows/motion.ts`). The live preview gets same-origin URLs without the launch token. Material can be imported straight from the picker.

## Automatic use

The mock storyboard adds a lower third when the speaker introduces themselves ("我是…"). When the speech says "演示 / 界面 / 你看 / 截图…" and the project has B-roll, images or screenshots, it puts the next one into picture-in-picture. Real LLM planners receive the material list with assetIds.

Acceptance: `pnpm accept:motion` (see `docs/ACCEPTANCE.md`).
