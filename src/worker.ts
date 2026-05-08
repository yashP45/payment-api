import { logger } from './common/logger';
import { disconnectPrisma } from './common/prisma';
import { disconnectRedis } from './common/redis';
import { startPaymentWorker } from './modules/payment/workers/paymentWorker';
import { closeQueues } from './modules/payment/queues/paymentQueue';

function main(): void {
  const worker = startPaymentWorker();
  logger.info({ event: 'worker.started' }, 'Payment worker started');

  const shutdown = async (signal: string) => {
    logger.info({ event: 'worker.shutdown.start', signal }, 'Shutting down worker...');

    const force = setTimeout(() => {
      logger.error({ event: 'worker.shutdown.forced' }, 'Forced shutdown after 10s timeout');
      process.exit(1);
    }, 10_000);
    force.unref();

    try {
      await worker.close();
      await closeQueues();
      await disconnectPrisma();
      await disconnectRedis();
      logger.info({ event: 'worker.shutdown.complete' }, 'Clean worker shutdown');
      process.exit(0);
    } catch (err) {
      logger.error(
        { event: 'worker.shutdown.error', err: (err as Error).message },
        'Error during worker shutdown',
      );
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) =>
    logger.error(
      { event: 'worker.unhandled_rejection', reason: String(reason) },
      'Unhandled rejection',
    ),
  );
  process.on('uncaughtException', (err) =>
    logger.error({ event: 'worker.uncaught_exception', err: err.message }, 'Uncaught exception'),
  );
}

main();
