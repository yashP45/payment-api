import { createApp } from './app';
import { config } from './config';
import { logger } from './common/logger';
import { disconnectPrisma } from './common/prisma';
import { disconnectRedis } from './common/redis';
import { closeQueues } from './modules/payment/queues/paymentQueue';

async function main(): Promise<void> {
  const app = createApp();
  const server = app.listen(config.PORT, () => {
    logger.info({ event: 'server.started', port: config.PORT }, `HTTP server listening on :${config.PORT}`);
  });

  const shutdown = async (signal: string) => {
    logger.info({ event: 'shutdown.start', signal }, 'Shutting down...');

    const force = setTimeout(() => {
      logger.error({ event: 'shutdown.forced' }, 'Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10_000);
    force.unref();

    try {
      await new Promise<void>((resolve) => server.close(() => resolve()));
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
