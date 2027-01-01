import type { FastifyInstance } from 'fastify';
import type { Services } from '../workflows/services';
import { directorRoutes } from './director';
import { finalRoutes } from './final';
import { reviewRoutes } from './review';
import { voiceRoutes } from './voice';

/** Routes added by later slices. */
export async function extraRoutes(app: FastifyInstance, s: Services) {
  await directorRoutes(app, s);
  await reviewRoutes(app, s);
  await finalRoutes(app, s);
  await voiceRoutes(app, s);
}
