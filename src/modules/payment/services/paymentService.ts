import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { NotFoundError } from '../../../common/errors';
import { getPrisma } from '../../../common/prisma';
import { logger } from '../../../common/logger';
import { enqueuePayment } from '../queues/paymentQueue';
import { createIdempotent, findById } from '../repositories/paymentRepository';
import { listAttemptsByPayment } from '../repositories/attemptRepository';
import type { CreatePaymentDTO } from '../validators/paymentSchemas';
import type { PaymentRecord, PaymentAttemptRecord } from '../types/payment.types';

export interface CreatePaymentServiceResult {
  payment: PaymentRecord;
  alreadyExisted: boolean;
}

export interface PaymentServiceDeps {
  prisma?: PrismaClient;
  enqueue?: (paymentId: string) => Promise<void>;
}

export function hashRequestBody(body: CreatePaymentDTO): string {
  const canonical = JSON.stringify({
    amount: body.amount,
    currency: body.currency.toUpperCase(),
    userId: body.userId,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Create a payment idempotently and enqueue it for async processing.
 *
 * Flow:
 *   1. Compute SHA-256 of canonical body.
 *   2. Insert (or look up) by `idempotencyKey`. If a row exists with a
 *      different hash, this throws IdempotencyConflictError (409).
 *   3. Enqueue a BullMQ job for the worker. We do this only on the first
 *      insert to avoid duplicate jobs on idempotent replays.
 *
 * Note: there's a small window where the DB insert succeeds but the enqueue
 * fails. For an assignment we accept this; in production you'd use the
 * "outbox" pattern (write to an `outbox` table inside the same DB transaction
 * as the payment, then a relay process publishes to BullMQ).
 */
export async function createPayment(
  body: CreatePaymentDTO,
  idempotencyKey: string,
  deps: PaymentServiceDeps = {},
): Promise<CreatePaymentServiceResult> {
  const prisma = deps.prisma ?? getPrisma();
  const enqueue = deps.enqueue ?? enqueuePayment;

  const requestHash = hashRequestBody(body);
  const result = await createIdempotent(prisma, {
    amount: body.amount,
    currency: body.currency.toUpperCase(),
    userId: body.userId,
    idempotencyKey,
    requestHash,
  });

  if (result.alreadyExisted) {
    logger.info(
      { event: 'payment.idempotent_replay', paymentId: result.payment.id, idempotencyKey },
      'Idempotent replay - returning existing payment',
    );
    return result;
  }

  logger.info(
    {
      event: 'payment.created',
      paymentId: result.payment.id,
      amount: result.payment.amount,
      currency: result.payment.currency,
      userId: result.payment.userId,
      idempotencyKey,
    },
    'Payment created',
  );

  await enqueue(result.payment.id);
  logger.info(
    { event: 'payment.enqueued', paymentId: result.payment.id },
    'Payment job enqueued',
  );

  return result;
}

export interface PaymentWithAttempts {
  payment: PaymentRecord;
  attempts: PaymentAttemptRecord[];
}

export async function getPayment(
  id: string,
  deps: PaymentServiceDeps = {},
): Promise<PaymentWithAttempts> {
  const prisma = deps.prisma ?? getPrisma();
  const payment = await findById(prisma, id);
  if (!payment) {
    throw new NotFoundError(`Payment ${id} not found`);
  }
  const attempts = await listAttemptsByPayment(prisma, id);
  return { payment, attempts };
}
