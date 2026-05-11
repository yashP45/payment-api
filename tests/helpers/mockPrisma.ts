import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

/**
 * In-memory Prisma client mock used by all tests.
 *
 * Implements ONLY the surface we use, with two deliberate fidelity guarantees:
 *
 * 1. **Atomic CAS via `updateMany`.** All mutations execute synchronously
 *    inside an async function (no awaits between read and write), so when N
 *    concurrent updateMany calls race, JS's single-threaded event loop
 *    serializes them. Exactly one observer sees the original `status+version`
 *    and increments — the rest see the post-increment values and return
 *    `{count: 0}`. This faithfully simulates Postgres row-level CAS.
 *
 * 2. **Unique constraint enforcement.** Inserts on Payment(idempotencyKey),
 *    Payment(gatewayTransactionId), and WebhookEvent(eventId) throw an error
 *    with `code: 'P2002'`, matching real Prisma so our repositories' catch
 *    paths are exercised end-to-end.
 *
 * Methods we do NOT need (delete*, count, aggregate, etc.) are intentionally
 * absent — keeping the mock minimal makes its semantics easy to verify.
 */

type PaymentRow = {
  id: string;
  amount: number;
  currency: string;
  userId: string;
  status: 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';
  retryCount: number;
  version: number;
  idempotencyKey: string;
  requestHash: string;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type AttemptRow = {
  id: string;
  paymentId: string;
  attemptNo: number;
  status: string;
  response: unknown;
  latencyMs: number | null;
  createdAt: Date;
};

type WebhookRow = {
  id: string;
  eventId: string;
  paymentId: string;
  eventType: string;
  payload: unknown;
  processed: boolean;
  receivedAt: Date;
  processedAt: Date | null;
};

class P2002 extends Error {
  code = 'P2002';
  constructor(target: string) {
    super(`Unique constraint failed on ${target}`);
  }
}

export class MockPrisma {
  payments: PaymentRow[] = [];
  attempts: AttemptRow[] = [];
  webhookEvents: WebhookRow[] = [];

  reset(): void {
    this.payments = [];
    this.attempts = [];
    this.webhookEvents = [];
  }

  payment = {
    create: async (args: { data: Partial<PaymentRow> }): Promise<PaymentRow> => {
      const data = args.data;
      if (
        data.idempotencyKey &&
        this.payments.some((p) => p.idempotencyKey === data.idempotencyKey)
      ) {
        throw new P2002('Payment.idempotencyKey');
      }
      if (
        data.gatewayTransactionId &&
        this.payments.some((p) => p.gatewayTransactionId === data.gatewayTransactionId)
      ) {
        throw new P2002('Payment.gatewayTransactionId');
      }

      const now = new Date();
      const row: PaymentRow = {
        id: data.id ?? randomUUID(),
        amount: data.amount as number,
        currency: data.currency as string,
        userId: data.userId as string,
        status: data.status ?? 'PENDING',
        retryCount: data.retryCount ?? 0,
        version: data.version ?? 0,
        idempotencyKey: data.idempotencyKey as string,
        requestHash: data.requestHash as string,
        gatewayTransactionId: data.gatewayTransactionId ?? null,
        failureReason: data.failureReason ?? null,
        createdAt: data.createdAt ?? now,
        updatedAt: data.updatedAt ?? now,
      };
      this.payments.push(row);
      return { ...row };
    },

    findUnique: async (args: {
      where: { id?: string; idempotencyKey?: string; gatewayTransactionId?: string };
    }): Promise<PaymentRow | null> => {
      const w = args.where;
      const found = this.payments.find(
        (p) =>
          (w.id !== undefined && p.id === w.id) ||
          (w.idempotencyKey !== undefined && p.idempotencyKey === w.idempotencyKey) ||
          (w.gatewayTransactionId !== undefined &&
            p.gatewayTransactionId === w.gatewayTransactionId),
      );
      return found ? { ...found } : null;
    },

    findMany: async (args?: { where?: Partial<PaymentRow> }): Promise<PaymentRow[]> => {
      const where = args?.where ?? {};
      return this.payments
        .filter((p) =>
          Object.entries(where).every(
            ([k, v]) => (p as unknown as Record<string, unknown>)[k] === v,
          ),
        )
        .map((p) => ({ ...p }));
    },

    updateMany: async (args: {
      where: { id: string; status?: string; version?: number };
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      let count = 0;
      for (const p of this.payments) {
        if (p.id !== args.where.id) continue;
        if (args.where.status !== undefined && p.status !== args.where.status) continue;
        if (args.where.version !== undefined && p.version !== args.where.version) continue;
        applyUpdate(p, args.data);
        p.updatedAt = new Date();
        count += 1;
      }
      return { count };
    },

    update: async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }): Promise<PaymentRow> => {
      const row = this.payments.find((p) => p.id === args.where.id);
      if (!row) throw new Error('Payment not found');
      applyUpdate(row, args.data);
      row.updatedAt = new Date();
      return { ...row };
    },
  };

  paymentAttempt = {
    create: async (args: { data: Partial<AttemptRow> }): Promise<AttemptRow> => {
      const row: AttemptRow = {
        id: args.data.id ?? randomUUID(),
        paymentId: args.data.paymentId as string,
        attemptNo: args.data.attemptNo as number,
        status: args.data.status as string,
        response: args.data.response ?? null,
        latencyMs: args.data.latencyMs ?? null,
        createdAt: args.data.createdAt ?? new Date(),
      };
      this.attempts.push(row);
      return { ...row };
    },

    findMany: async (args: {
      where: { paymentId: string };
      orderBy?: unknown;
    }): Promise<AttemptRow[]> => {
      return this.attempts
        .filter((a) => a.paymentId === args.where.paymentId)
        .sort((a, b) => a.attemptNo - b.attemptNo)
        .map((a) => ({ ...a }));
    },
  };

  webhookEvent = {
    create: async (args: { data: Partial<WebhookRow> }): Promise<WebhookRow> => {
      if (
        args.data.eventId &&
        this.webhookEvents.some((w) => w.eventId === args.data.eventId)
      ) {
        throw new P2002('WebhookEvent.eventId');
      }
      const row: WebhookRow = {
        id: args.data.id ?? randomUUID(),
        eventId: args.data.eventId as string,
        paymentId: args.data.paymentId as string,
        eventType: args.data.eventType as string,
        payload: args.data.payload ?? {},
        processed: args.data.processed ?? false,
        receivedAt: args.data.receivedAt ?? new Date(),
        processedAt: args.data.processedAt ?? null,
      };
      this.webhookEvents.push(row);
      return { ...row };
    },

    /**
     * Mirrors Prisma's `createMany({ skipDuplicates: true })` semantics:
     * insert rows whose UNIQUE keys don't already exist, silently skip
     * those that do (no throw). Returns the number of rows actually
     * inserted, not the number requested.
     */
    createMany: async (args: {
      data: Partial<WebhookRow>[];
      skipDuplicates?: boolean;
    }): Promise<{ count: number }> => {
      let count = 0;
      for (const data of args.data) {
        if (
          data.eventId &&
          this.webhookEvents.some((w) => w.eventId === data.eventId)
        ) {
          if (args.skipDuplicates) continue;
          throw new P2002('WebhookEvent.eventId');
        }
        const row: WebhookRow = {
          id: data.id ?? randomUUID(),
          eventId: data.eventId as string,
          paymentId: data.paymentId as string,
          eventType: data.eventType as string,
          payload: data.payload ?? {},
          processed: data.processed ?? false,
          receivedAt: data.receivedAt ?? new Date(),
          processedAt: data.processedAt ?? null,
        };
        this.webhookEvents.push(row);
        count += 1;
      }
      return { count };
    },

    findUnique: async (args: { where: { eventId: string } }): Promise<WebhookRow | null> => {
      const row = this.webhookEvents.find((w) => w.eventId === args.where.eventId);
      return row ? { ...row } : null;
    },

    update: async (args: {
      where: { eventId: string };
      data: Partial<WebhookRow>;
    }): Promise<WebhookRow> => {
      const row = this.webhookEvents.find((w) => w.eventId === args.where.eventId);
      if (!row) throw new Error('WebhookEvent not found');
      Object.assign(row, args.data);
      return { ...row };
    },
  };

  /**
   * Minimal $transaction. Snapshots the three tables before the callback;
   * if the callback throws, restores the snapshot (atomic rollback).
   * On success, mutations made during the callback are kept.
   */
  $transaction = async <T>(cb: (tx: MockPrisma) => Promise<T>): Promise<T> => {
    const snap = {
      payments: this.payments.map((p) => ({ ...p })),
      attempts: this.attempts.map((a) => ({ ...a })),
      webhookEvents: this.webhookEvents.map((w) => ({ ...w })),
    };
    try {
      return await cb(this);
    } catch (err) {
      this.payments = snap.payments;
      this.attempts = snap.attempts;
      this.webhookEvents = snap.webhookEvents;
      throw err;
    }
  };

  $queryRaw = async (): Promise<unknown[]> => [{ '?column?': 1 }];
  $disconnect = async (): Promise<void> => undefined;
}

function applyUpdate(row: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && 'increment' in (v as Record<string, unknown>)) {
      const inc = (v as { increment: number }).increment;
      row[k] = ((row[k] as number) ?? 0) + inc;
    } else {
      row[k] = v;
    }
  }
}

export function asPrisma(m: MockPrisma): PrismaClient {
  return m as unknown as PrismaClient;
}
