import { buildApp } from './app';
import { closeAll } from './db';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDirs, env } from './env';
import { setMediaBase } from './render';

ensureDirs();
const { app } = await buildApp({ logger: true });

const shutdown = async (why: string) => {
  app.log.info(`shutting down (${why})`);
  await app.close().catch(() => undefined);
  closeAll();
  process.exit(0);
};
app.post('/api/shutdown', async (_req, reply) => {
  reply.send({ ok: true });
  setTimeout(() => void shutdown('requested'), 50);
});
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// The desktop shell closes our stdin when it exits; never outlive it.
if (env.isProd) process.stdin.on('end', () => void shutdown('parent exited')).resume();

// Windows reserves shifting port ranges (Hyper-V/WinNAT); probe upward from the preferred port.
const strict = process.env.VIBEDECK_PORT_STRICT === '1';
let port = env.port;
for (let attempt = 0; ; attempt++) {
  try {
    await app.listen({ host: env.host, port });
    break;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (strict || attempt > 200 || (code !== 'EACCES' && code !== 'EADDRINUSE')) throw e;
    port = port + 1 + (code === 'EACCES' ? 99 : 0);
  }
}
setMediaBase(`http://${env.host}:${port}`);
if (!env.isProd) writeFileSync(join(env.repoRoot, '.dev-port'), String(port));
console.log(`VIBEDECK_READY http://${env.host}:${port}`);
