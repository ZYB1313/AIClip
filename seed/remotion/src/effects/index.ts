// Effect registry: id → component. AIClip writes new approved templates here.
import type { FC } from 'react';
import { ChartBuild } from './chart-build/ChartBuild';
import { CountUp } from './count-up/CountUp';
import { DollyZoom } from './dolly-zoom/DollyZoom';
import { FloatingCards } from './floating-cards/FloatingCards';
import { KineticType } from './kinetic-type/KineticType';
import { MaskReveal } from './mask-reveal/MaskReveal';
import { ParallaxPush } from './parallax-push/ParallaxPush';
import { WhipPan } from './whip-pan/WhipPan';

export const effects: Record<string, FC<any>> = {
  'parallax-push': ParallaxPush,
  'dolly-zoom': DollyZoom,
  'count-up': CountUp,
  'kinetic-type': KineticType,
  'floating-cards': FloatingCards,
  'chart-build': ChartBuild,
  'mask-reveal': MaskReveal,
  'whip-pan': WhipPan,
};
