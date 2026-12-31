import type { FastifyInstance } from 'fastify';
import type { Services } from '../workflows/services';

/** Routes added by later slices. */
export async function extraRoutes(_app: FastifyInstance, _s: Services) {}
