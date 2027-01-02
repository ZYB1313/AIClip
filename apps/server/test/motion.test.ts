import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EffectManifestSchema, type EffectManifest } from '@aiclip/core';
import { paramsZod } from '../src/workflows/motion';
import { heuristicStoryboard } from '../src/workflows/storyboard';

const dir = join(__dirname, '../../../seed/remotion/src/effects');
const effects: EffectManifest[] = readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => EffectManifestSchema.parse(JSON.parse(readFileSync(join(dir, e.name, 'manifest.json'), 'utf8'))));
const byId = (id: string) => effects.find((e) => e.id === id)!;
const sent = (texts: string[]) => texts.map((text, i) => ({ segmentId: `seg${i}`, text, startFrame: i * 90, endFrame: (i + 1) * 90 }));

describe('effect manifests', () => {
  it('every template validates, has labels and its defaults pass its own schema', () => {
    expect(effects.length).toBe(17);
    for (const e of effects) {
      for (const [k, p] of Object.entries(e.paramsSchema)) expect(p.label, `${e.id}.${k}`).toBeTruthy();
      expect(paramsZod(e).safeParse({}).success, e.id).toBe(true);
      for (const p of e.presets) expect(paramsZod(e).safeParse(p.params).success, `${e.id} preset ${p.name}`).toBe(true);
    }
  });
  it('enum params refuse unknown options; keyframes and layers are checked', () => {
    const pip = paramsZod(byId('picture-in-picture'));
    expect(pip.safeParse({ corner: 'middle' }).success).toBe(false);
    expect(pip.safeParse({ corner: 'bl', size: 0.9 }).success).toBe(false); // above max 0.7
    const ml = paramsZod(byId('motion-layers'));
    expect(ml.safeParse({ layers: [{ type: 'text', text: 'a', keyframes: [{ at: 0, x: -0.4 }, { at: 1 }] }] }).success).toBe(true);
    expect(ml.safeParse({ layers: [{ type: 'sticker' }] }).success).toBe(false);
    expect(paramsZod(byId('art-title')).safeParse({ _keyframes: [{ at: 2 }] }).success).toBe(false);
  });
});

describe('storyboard rules for the new templates', () => {
  it('self-introduction gets a lower third with the name', () => {
    const d = heuristicStoryboard(sent(['大家好', '我是李明，做了十年剪辑', '今天聊聊怎么剪口播', '核心就是删掉废话', '谢谢观看']), effects);
    const lt = d.find((x) => x.effectId === 'lower-third');
    expect(lt?.params).toMatchObject({ name: '李明' });
    const first = heuristicStoryboard(sent(['大家好，我是王芳', '今天聊聊怎么剪口播', '核心就是删掉废话', '谢谢观看']), effects);
    expect(first[0]).toMatchObject({ effectId: 'lower-third', params: { name: '王芳' } });
  });
  it('"演示/界面" puts imported material into picture-in-picture, only when material exists', () => {
    const texts = ['大家好', '先说背景', '你看这个界面，按钮在右上角', '核心就是删掉废话', '谢谢观看'];
    const withMat = heuristicStoryboard(sent(texts), effects, ['asset_1']);
    expect(withMat.find((x) => x.effectId === 'picture-in-picture')?.params).toMatchObject({ media: 'asset_1' });
    const without = heuristicStoryboard(sent(texts), effects, []);
    expect(without.some((x) => x.effectId === 'picture-in-picture')).toBe(false);
  });
});
