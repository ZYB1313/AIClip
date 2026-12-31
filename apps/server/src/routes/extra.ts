import type { FastifyInstance } from 'fastify';
import type { Services } from '../workflows/services';
import { directorRoutes } from './director';

/** Routes added by later slices. */
export async function extraRoutes(app: FastifyInstance, s: Services) {
  await directorRoutes(app, s);
}
