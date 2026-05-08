import IORedis, { type Redis, type RedisOptions } from 'ioredis';
import { config } from '../config';
import { logger } from './logger';

let redisSingleton: Redis | null = null;

/**
 * BullMQ requires `maxRetriesPerRequest: null` and `enableReadyCheck: false`
 * for the connection it uses internally.
 */
export const bullRedisOptions: RedisOptions = {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
};

export function getRedis(): Redis {
  if (!redisSingleton) {
    redisSingleton = new IORedis(config.REDIS_URL, bullRedisOptions);

    redisSingleton.on('error', (err) =>
      logger.error({ event: 'redis.error', err: err.message }, 'Redis connection error'),
    );
    redisSingleton.on('connect', () =>
      logger.info({ event: 'redis.connected' }, 'Redis connected'),
    );
  }
  return redisSingleton;
}

export async function disconnectRedis(): Promise<void> {
  if (redisSingleton) {
    await redisSingleton.quit().catch(() => undefined);
    redisSingleton = null;
  }
}

export function setRedisForTesting(client: unknown): void {
  redisSingleton = client as Redis;
}
