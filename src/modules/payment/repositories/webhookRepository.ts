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
 * - First arrival -> insert, return `isDuplicate=false`.
 * - Re-delivery   -> P2002 unique violation, fetch the existing row, return
 *                    `isDuplicate=true`. The handler MUST treat this as a no-op.
 */
export async function insertUniqueOrIgnore(
  prisma: Tx,
  input: InsertWebhookInput,
): Promise<InsertWebhookResult> {
  try {
    const created = await prisma.webhookEvent.create({
      data: {
        eventId: input.eventId,
        paymentId: input.paymentId,
        eventType: input.eventType,
        payload: input.payload as Prisma.InputJsonValue,
      },
    });
    return { event: created as WebhookEventRecord, isDuplicate: false };
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existing = await prisma.webhookEvent.findUnique({
        where: { eventId: input.eventId },
      });
      if (existing) {
        return { event: existing as WebhookEventRecord, isDuplicate: true };
      }
    }
    throw err;
  }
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

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: string }).code;
  return code === 'P2002';
}
