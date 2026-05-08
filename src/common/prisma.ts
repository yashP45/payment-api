import { PrismaClient } from '@prisma/client';
import { logger } from './logger';

let prismaSingleton: PrismaClient | null = null;

export function getPrisma(): PrismaClient {
  if (!prismaSingleton) {
    prismaSingleton = new PrismaClient({
      log: [
        { emit: 'event', level: 'warn' },
        { emit: 'event', level: 'error' },
      ],
    });

    (prismaSingleton as unknown as { $on: (event: string, cb: (e: unknown) => void) => void }).$on(
      'warn',
      (e) => logger.warn({ event: 'prisma.warn', detail: e }, 'Prisma warning'),
    );
    (prismaSingleton as unknown as { $on: (event: string, cb: (e: unknown) => void) => void }).$on(
      'error',
      (e) => logger.error({ event: 'prisma.error', detail: e }, 'Prisma error'),
    );
  }
  return prismaSingleton;
}

export async function disconnectPrisma(): Promise<void> {
  if (prismaSingleton) {
    await prismaSingleton.$disconnect();
    prismaSingleton = null;
  }
}

export function setPrismaForTesting(client: unknown): void {
  prismaSingleton = client as PrismaClient;
}
