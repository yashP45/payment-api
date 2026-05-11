import type { Prisma, PrismaClient } from '@prisma/client';
import type { WebhookEventRecord } from '../types/payment.types';

type WebhookClient = Pick<PrismaClient, 'webhookEvent'>;
type Tx = Prisma.TransactionClient | WebhookClient;

export interface InsertWebhookInput {
  eventId: string;
  paymentId: string;
  eventType: string;
  payload: unknown;
}

export interface InsertWebhookResult {
  event: WebhookEventRecord;
  isDuplicate: boolean;
}

/**
 * Insert a webhook event keyed by `eventId` (UNIQUE).
 *
 * Implementation note: we use `createMany({ skipDuplicates: true })` rather
 * than `try { create } catch P2002`. The latter would work in isolation, but
 * inside a `prisma.$transaction(...)` it triggers Postgres error 25P02
 * ("current transaction is aborted, commands ignored until end of transaction
 * block") because the failed INSERT poisons the transaction. With
 * `skipDuplicates`, Prisma emits `INSERT ... ON CONFLICT DO NOTHING`, which
 * handles the conflict at the DB level without raising an error - keeping
 * the transaction healthy.
 *
 * Returns:
 *   - first arrival -> `isDuplicate=false`
 *   - re-delivery   -> `isDuplicate=true` (handler MUST treat as no-op)
 */
export async function insertUniqueOrIgnore(
  prisma: Tx,
  input: InsertWebhookInput,
): Promise<InsertWebhookResult> {
  const result = await prisma.webhookEvent.createMany({
    data: [
      {
        eventId: input.eventId,
        paymentId: input.paymentId,
        eventType: input.eventType,
        payload: input.payload as Prisma.InputJsonValue,
      },
    ],
    skipDuplicates: true,
  });

  const event = await prisma.webhookEvent.findUnique({
    where: { eventId: input.eventId },
  });

  if (!event) {
    // Should be unreachable: createMany either inserted (count=1) or the row
    // already existed (count=0), so the subsequent findUnique must hit a row.
    throw new Error(
      `WebhookEvent ${input.eventId} disappeared after insertUniqueOrIgnore`,
    );
  }

  return { event: event as WebhookEventRecord, isDuplicate: result.count === 0 };
}

export async function markProcessed(
  prisma: Tx,
  eventId: string,
): Promise<void> {
  await prisma.webhookEvent.update({
    where: { eventId },
    data: { processed: true, processedAt: new Date() },
  });
}
