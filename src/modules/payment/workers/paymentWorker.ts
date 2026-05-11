import { Worker, type Job } from 'bullmq';
import type { PrismaClient } from '@prisma/client';
import { config } from '../../../config';
import { logger } from '../../../common/logger';
import { getRedis } from '../../../common/redis';
import { getPrisma } from '../../../common/prisma';
import { InvalidStateTransitionError } from '../../../common/errors';
import { PAYMENT_QUEUE_NAME, getPaymentDLQ } from '../queues/paymentQueue';
import { createGatewayClient, type GatewayClient } from '../gateways/circuitBreaker';
import { casUpdateStatus, findById, incrementRetryCount } from '../repositories/paymentRepository';
import { createAttempt } from '../repositories/attemptRepository';
import type { PaymentJobData } from '../types/payment.types';

export interface PaymentWorkerDeps {
  prisma?: PrismaClient;
  gateway?: GatewayClient;
}

/**
 * Process a single payment job.
 *
 * Algorithm (per attempt):
 *   1. Load the payment row.
 *   2. If status is terminal (SUCCESS/FAILED) -> no-op (idempotent).
 *      This handles the "early webhook" case: a webhook may have already
 *      finalized the payment before we got picked up.
 *   3. CAS PENDING -> PROCESSING (or PROCESSING -> PROCESSING for retries
 *      via version bump).
 *   4. Call the gateway (wrapped in circuit breaker).
 *   5. On success -> CAS PROCESSING -> SUCCESS, write a SUCCESS attempt row.
 *   6. On failure -> write a FAILED attempt row, throw to let BullMQ retry.
 *
 * Crucially, we ONLY mark the Payment as FAILED in the queue's "failed" event
 * listener (registered below) when ALL attempts have been exhausted. This
 * prevents premature terminal status during transient errors.
 */
export async function processPaymentJob(
  job: Job<PaymentJobData>,
  deps: { prisma: PrismaClient; gateway: GatewayClient },
): Promise<void> {
  const { paymentId } = job.data;
  const attemptNo = job.attemptsMade + 1;
  const log = logger.child({ paymentId, jobId: job.id, attemptNo });

  log.info({ event: 'payment.attempt.start' }, 'Processing payment job');

  const payment = await findById(deps.prisma, paymentId);
  if (!payment) {
    log.warn({ event: 'payment.missing' }, 'Payment row not found - dropping job');
    return;
  }

  if (payment.status === 'SUCCESS' || payment.status === 'FAILED') {
    log.info(
      { event: 'payment.already_terminal', status: payment.status },
      'Payment already terminal (likely set by webhook) - skipping',
    );
    return;
  }

  let processing;
  try {
    if (payment.status === 'PENDING') {
      processing = await casUpdateStatus(deps.prisma, {
        id: payment.id,
        expectedStatus: 'PENDING',
        expectedVersion: payment.version,
        newStatus: 'PROCESSING',
      });
      log.info({ event: 'payment.state_transition', from: 'PENDING', to: 'PROCESSING' });
    } else {
      // Retry path: BullMQ holds the job lock so we're the only worker on this
      // payment. We just bump retryCount + version (atomic) and proceed.
      processing = await incrementRetryCount(deps.prisma, payment.id, payment.version);
      log.info(
        { event: 'payment.retry', retryCount: processing.retryCount },
        'Retrying payment - already in PROCESSING',
      );
    }
  } catch (err) {
    if (err instanceof InvalidStateTransitionError) {
      log.warn(
        { event: 'payment.cas_lost', err: err.message },
        'Lost CAS race - another actor (webhook?) finalized this payment',
      );
      return;
    }
    throw err;
  }

  const startedAt = Date.now();
  try {
    const result = await deps.gateway.charge({
      paymentId: processing.id,
      amount: processing.amount,
      currency: processing.currency,
      userId: processing.userId,
    });
    const latencyMs = Date.now() - startedAt;

    await casUpdateStatus(deps.prisma, {
      id: processing.id,
      expectedStatus: 'PROCESSING',
      expectedVersion: processing.version,
      newStatus: 'SUCCESS',
      gatewayTransactionId: result.gatewayTransactionId,
    });
    await createAttempt(deps.prisma, {
      paymentId: processing.id,
      attemptNo,
      status: 'SUCCESS',
      response: result,
      latencyMs,
    });

    log.info(
      { event: 'payment.success', latencyMs, gatewayTransactionId: result.gatewayTransactionId },
      'Payment succeeded',
    );
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const isTimeout =
      err instanceof Error && err.constructor.name === 'GatewayTimeoutError';
    const failureStatus: 'FAILED' | 'TIMEOUT' = isTimeout ? 'TIMEOUT' : 'FAILED';

    await createAttempt(deps.prisma, {
      paymentId: processing.id,
      attemptNo,
      status: failureStatus,
      response: { error: err instanceof Error ? err.message : 'unknown' },
      latencyMs,
    });

    log.warn(
      {
        event: 'payment.attempt.failed',
        attemptNo,
        latencyMs,
        err: err instanceof Error ? err.message : 'unknown',
      },
      'Gateway call failed - will retry if attempts remain',
    );

    throw err;
  }
}

/**
 * Boot a BullMQ worker. Returns the Worker instance so the caller can
 * `await worker.close()` on graceful shutdown.
 */
export function startPaymentWorker(deps: PaymentWorkerDeps = {}): Worker<PaymentJobData> {
  const prisma = deps.prisma ?? getPrisma();
  const gateway = deps.gateway ?? createGatewayClient();

  const worker = new Worker<PaymentJobData>(
    PAYMENT_QUEUE_NAME,
    (job) => processPaymentJob(job, { prisma, gateway }),
    {
      connection: getRedis(),
      concurrency: 5,
      lockDuration: config.PAYMENT_JOB_TIMEOUT_MS,
    },
  );

  worker.on('completed', (job) => {
    logger.info(
      { event: 'job.completed', jobId: job.id, paymentId: job.data.paymentId },
      'Payment job completed',
    );
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const finalAttempt = job.attemptsMade >= (job.opts.attempts ?? 1);
    logger.error(
      {
        event: 'job.failed',
        jobId: job.id,
        paymentId: job.data.paymentId,
        attemptsMade: job.attemptsMade,
        finalAttempt,
        err: err.message,
      },
      'Payment job attempt failed',
    );

    if (finalAttempt) {
      await markPaymentFailedAfterExhaustion(prisma, job.data.paymentId, err.message).catch(
        (markErr) =>
          logger.error(
            { event: 'mark_failed.error', err: (markErr as Error).message },
            'Failed to mark payment as FAILED',
          ),
      );
      await getPaymentDLQ()
        .add('dead', { paymentId: job.data.paymentId, error: err.message })
        .catch((dlqErr) =>
          logger.error(
            { event: 'dlq.error', err: (dlqErr as Error).message },
            'Failed to enqueue to DLQ',
          ),
        );
    }
  });

  worker.on('error', (err) =>
    logger.error({ event: 'worker.error', err: err.message }, 'Worker error'),
  );

  return worker;
}

/**
 * Final-failure path. Idempotent: if some other actor (a webhook) has
 * already terminalized the payment, we just log and move on.
 */
export async function markPaymentFailedAfterExhaustion(
  prisma: PrismaClient,
  paymentId: string,
  reason: string,
): Promise<void> {
  const current = await findById(prisma, paymentId);
  if (!current) return;
  if (current.status === 'SUCCESS' || current.status === 'FAILED') {
    logger.info(
      { event: 'payment.terminal_already', paymentId, status: current.status },
      'Payment already terminal - skipping FAILED transition',
    );
    return;
  }

  try {
    await casUpdateStatus(prisma, {
      id: current.id,
      expectedStatus: current.status,
      expectedVersion: current.version,
      newStatus: 'FAILED',
      failureReason: reason,
    });
    logger.info(
      { event: 'payment.failed', paymentId, reason },
      'Payment terminal: FAILED after retry exhaustion',
    );
  } catch (err) {
    if (err instanceof InvalidStateTransitionError) {
      logger.info(
        { event: 'payment.failed.cas_lost', paymentId },
        'Lost race to terminal FAILED - already finalized',
      );
      return;
    }
    throw err;
  }
}
