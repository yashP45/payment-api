/**
 * Combined entrypoint - runs the HTTP API and the BullMQ worker in the SAME
 * Node process. Useful for free-tier hosting (Render free) that doesn't
 * support background workers as a separate service.
 *
 * Trade-offs vs running them as two processes:
 *   + One process, one container -> fits on free tiers.
 *   + Shared connection pools (Prisma, Redis).
 *   - Worker shares CPU/memory with the HTTP request loop. Heavy gateway
 *     traffic could starve incoming requests. For an assignment / demo this
 *     is fine; for production with significant volume, split them.
 *
 * For local dev we still recommend `npm run dev` + `npm run worker` in
 * separate terminals so the logs are easier to read.
 */

import { createApp } from './app';
import { config } from './config';
import { logger } from './common/logger';
import { disconnectPrisma } from './common/prisma';
import { disconnectRedis } from './common/redis';
import { startPaymentWorker } from './modules/payment/workers/paymentWorker';
import { closeQueues } from './modules/payment/queues/paymentQueue';

async function main(): Promise<void> {
  const app = createApp();
  const httpServer = app.listen(config.PORT, () => {
    logger.info(
      { event: 'server.started', port: config.PORT, mode: 'combined' },
      `HTTP server listening on :${config.PORT}`,
    );
  });

  const worker = startPaymentWorker();
  logger.info(
    { event: 'worker.started', mode: 'combined' },
    'Payment worker started in same process',
  );

  const shutdown = async (signal: string) => {
    logger.info({ event: 'shutdown.start', signal }, 'Shutting down combined process...');

    const force = setTimeout(() => {
      logger.error({ event: 'shutdown.forced' }, 'Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10_000);
    force.unref();

    try {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await worker.close();
      await closeQueues();
      await disconnectPrisma();
      await disconnectRedis();
      logger.info({ event: 'shutdown.complete' }, 'Clean shutdown');
      process.exit(0);
    } catch (err) {
      logger.error(
        { event: 'shutdown.error', err: (err as Error).message },
        'Error during shutdown',
      );
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) =>
    logger.error({ event: 'unhandled_rejection', reason: String(reason) }, 'Unhandled rejection'),
  );
  process.on('uncaughtException', (err) =>
    logger.error({ event: 'uncaught_exception', err: err.message }, 'Uncaught exception'),
  );
}

void main();
