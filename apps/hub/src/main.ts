import { loadPoolEnv } from '../../../packages/protocol/src/env.ts';
import { parseConfig } from './config.ts';
import { buildServer } from './server.ts';

loadPoolEnv();

try {
  const config = parseConfig();
  const app = await buildServer({ config });
  let stopping = false;
  const shutdown = () => {
    if (stopping) process.exit(1);
    stopping = true;
    void app.close().then(
      () => {
        process.exitCode = 0;
      },
      (error: unknown) => {
        app.log.error(error);
        process.exitCode = 1;
      },
    );
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    const address = await app.listen({ port: config.AGENTS_POOL_PORT, host: config.AGENTS_POOL_HOST });
    app.log.info(`Agent Meetpoint listening at ${address}`);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') {
      process.stderr.write(`Agent Meetpoint: ${config.AGENTS_POOL_HOST}:${config.AGENTS_POOL_PORT} is already in use\n`);
    } else app.log.error(error);
    await app.close();
    process.exitCode = 1;
  }
} catch (error) {
  process.stderr.write(`Agent Meetpoint: ${error instanceof Error ? error.message : 'Startup failed'}\n`);
  process.exitCode = 1;
}
