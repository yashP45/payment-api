import type { Prisma, PrismaClient } from '@prisma/client';
import { IdempotencyConflictError, InvalidStateTransitionError } from '../../../common/errors';
import { assertTransition, type PaymentStatus } from '../stateMachine';
import type { PaymentRecord } from '../types/payment.types';

type PaymentClient = Pick<PrismaClient, 'payment'>;
type Tx = Prisma.TransactionClient | PrismaClient;

export interface CreatePaymentInput {
  amount: number;
  currency: string;
  userId: string;
  idempotencyKey: string;
  requestHash: string;
}

export interface CreatePaymentResult {
  payment: PaymentRecord;
  alreadyExisted: boolean;
}

/**
 * Idempotent insert.
 * - If no row exists for `idempotencyKey`, INSERT and return `alreadyExisted=false`.
 * - If a row exists with the SAME `requestHash`, return it with `alreadyExisted=true` (200 replay).
 * - If a row exists with a DIFFERENT `requestHash`, throw IdempotencyConflictError (409).
 *
 * The UNIQUE constraint on `idempotencyKey` is the actual race-safety mechanism:
 * even if two concurrent requests pass the pre-check, exactly one INSERT succeeds
 * and the other gets P2002 -> we re-read and treat as replay.
 */
export async function createIdempotent(
  prisma: PaymentClient,
  input: CreatePaymentInput,
): Promise<CreatePaymentResult> {
  const existing = await prisma.payment.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });

  if (existing) {
    if (existing.requestHash !== input.requestHash) {
      throw new IdempotencyConflictError(
        'Idempotency-Key was already used with a different request body',
        { idempotencyKey: input.idempotencyKey },
      );
    }
    return { payment: existing as PaymentRecord, alreadyExisted: true };
  }

  try {
    const created = await prisma.payment.create({
      data: {
        amount: input.amount,
        currency: input.currency,
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
      },
    });
    return { payment: created as PaymentRecord, alreadyExisted: false };
  } catch (err) {
    if (isUniqueViolation(err)) {
      const racedRow = await prisma.payment.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (racedRow) {
        if (racedRow.requestHash !== input.requestHash) {
          throw new IdempotencyConflictError(
            'Idempotency-Key was already used with a different request body',
            { idempotencyKey: input.idempotencyKey },
          );
        }
        return { payment: racedRow as PaymentRecord, alreadyExisted: true };
      }
    }
    throw err;
  }
}

export async function findById(
  prisma: PaymentClient,
  id: string,
): Promise<PaymentRecord | null> {
  const row = await prisma.payment.findUnique({ where: { id } });
  return row as PaymentRecord | null;
}

export interface CasUpdateInput {
  id: string;
  expectedStatus: PaymentStatus;
  expectedVersion: number;
  newStatus: PaymentStatus;
  failureReason?: string;
  gatewayTransactionId?: string;
  retryCountIncrement?: number;
}

/**
 * Atomic compare-and-set state transition.
 *
 * Issues a single UPDATE that ONLY succeeds if the row's current `status` and
 * `version` match what the caller observed. If 0 rows are affected, somebody
 * else has already moved this payment forward and we throw
 * InvalidStateTransitionError.
 *
 * This is the heart of the concurrency story: two workers picking up the same
 * payment will race on this UPDATE; exactly one wins and increments `version`,
 * the other observes count=0 and exits cleanly.
 */
export async function casUpdateStatus(
  prisma: Tx,
  input: CasUpdateInput,
): Promise<PaymentRecord> {
  // Defense in depth: reject illegal transitions at the repository layer
  // BEFORE issuing SQL. The DB-level CAS (status+version match) protects us
  // against concurrent races; this guard protects us against bad code paths.
  assertTransition(input.expectedStatus, input.newStatus);

  const data: Prisma.PaymentUpdateManyMutationInput = {
    status: input.newStatus,
    version: { increment: 1 },
  };
  if (input.failureReason !== undefined) data.failureReason = input.failureReason;
  if (input.gatewayTransactionId !== undefined) {
    data.gatewayTransactionId = input.gatewayTransactionId;
  }
  if (input.retryCountIncrement) {
    data.retryCount = { increment: input.retryCountIncrement };
  }

  const result = await prisma.payment.updateMany({
    where: {
      id: input.id,
      status: input.expectedStatus,
      version: input.expectedVersion,
    },
    data,
  });

  if (result.count === 0) {
    const current = await prisma.payment.findUnique({ where: { id: input.id } });
    throw new InvalidStateTransitionError(
      `Cannot transition payment ${input.id} from ${input.expectedStatus} to ${input.newStatus}`,
      {
        id: input.id,
        expected: { status: input.expectedStatus, version: input.expectedVersion },
        actual: current
          ? { status: (current as PaymentRecord).status, version: (current as PaymentRecord).version }
          : null,
      },
    );
  }

  const updated = await prisma.payment.findUnique({ where: { id: input.id } });
  return updated as PaymentRecord;
}

/**
 * Increment retryCount without changing status. Used on BullMQ retry
 * iterations when the payment is already PROCESSING from the first attempt.
 *
 * Still uses an atomic UPDATE with a version guard so a stale caller can't
 * silently double-bump the counter.
 */
export async function incrementRetryCount(
  prisma: Tx,
  id: string,
  expectedVersion: number,
): Promise<PaymentRecord> {
  const result = await prisma.payment.updateMany({
    where: { id, version: expectedVersion },
    data: { retryCount: { increment: 1 }, version: { increment: 1 } },
  });
  if (result.count === 0) {
    throw new InvalidStateTransitionError(
      `incrementRetryCount: stale version for payment ${id}`,
      { id, expectedVersion },
    );
  }
  const updated = await prisma.payment.findUnique({ where: { id } });
  return updated as PaymentRecord;
}

function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: string }).code;
  return code === 'P2002';
}
