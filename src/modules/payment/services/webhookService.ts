import type { PrismaClient } from '@prisma/client';
import { InvalidStateTransitionError, NotFoundError } from '../../../common/errors';
import { getPrisma } from '../../../common/prisma';
import { logger } from '../../../common/logger';
import { findById, casUpdateStatus } from '../repositories/paymentRepository';
import {
  insertUniqueOrIgnore,
  markProcessed,
} from '../repositories/webhookRepository';
import type { WebhookDTO } from '../validators/paymentSchemas';
import { isTerminal, type PaymentStatus } from '../stateMachine';

export interface WebhookHandleResult {
  outcome:
    | 'applied'
    | 'duplicate'
    | 'no_op_terminal_conflict'
    | 'no_op_already_processed';
  paymentStatus: PaymentStatus;
}

export interface WebhookServiceDeps {
  prisma?: PrismaClient;
}

/**
 * Idempotently handle a provider webhook callback.
 *
 * Edge cases handled:
 *   - Duplicate event (same `eventId`): UNIQUE constraint short-circuits;
 *     we return `outcome: 'duplicate'`.
 *   - Early callback (payment still PENDING/PROCESSING): we transition
 *     directly to SUCCESS or FAILED via CAS. The worker, if it later runs,
 *     will see the terminal status and no-op.
 *   - Late callback (payment already terminal): we record the event as
 *     received but do NOT change state. If the new status agrees with the
 *     current one, that's just a redundant confirmation; if it conflicts
 *     (e.g., provider says SUCCESS but we have FAILED), we LOG A WARNING
 *     and ignore - terminal states are final, and this prevents a provider
 *     replay storm from corrupting our state.
 *   - Concurrent callback racing the worker: CAS rejection -> we re-read,
 *     and if the resulting state matches the webhook's intent we treat it
 *     as already-applied (idempotent).
 *
 * The dedup insert and the state transition happen inside one Prisma
 * transaction so we never end up with a half-applied webhook.
 */
export async function handleWebhook(
  body: WebhookDTO,
  deps: WebhookServiceDeps = {},
): Promise<WebhookHandleResult> {
  const prisma = deps.prisma ?? getPrisma();

  const targetStatus: PaymentStatus =
    body.eventType === 'payment.succeeded' ? 'SUCCESS' : 'FAILED';

  const log = logger.child({
    eventId: body.eventId,
    paymentId: body.paymentId,
    eventType: body.eventType,
  });

  const payment = await findById(prisma, body.paymentId);
  if (!payment) {
    throw new NotFoundError(`Payment ${body.paymentId} not found for webhook`);
  }

  return prisma.$transaction(async (tx) => {
    const insertResult = await insertUniqueOrIgnore(tx, {
      eventId: body.eventId,
      paymentId: body.paymentId,
      eventType: body.eventType,
      payload: { ...body.payload, gatewayTransactionId: body.gatewayTransactionId },
    });

    if (insertResult.isDuplicate) {
      log.info({ event: 'webhook.duplicate' }, 'Duplicate webhook - no-op');
      const refreshed = await findById(tx, body.paymentId);
      return {
        outcome: insertResult.event.processed
          ? 'no_op_already_processed'
          : 'duplicate',
        paymentStatus: refreshed?.status ?? payment.status,
      };
    }

    if (isTerminal(payment.status)) {
      if (payment.status !== targetStatus) {
        log.warn(
          {
            event: 'webhook.terminal_conflict',
            currentStatus: payment.status,
            attemptedStatus: targetStatus,
          },
          'Webhook conflicts with terminal payment status - ignoring',
        );
      } else {
        log.info(
          { event: 'webhook.late_confirmation', status: payment.status },
          'Webhook confirms already-terminal status',
        );
      }
      await markProcessed(tx, body.eventId);
      return { outcome: 'no_op_terminal_conflict', paymentStatus: payment.status };
    }

    try {
      const updated = await casUpdateStatus(tx, {
        id: payment.id,
        expectedStatus: payment.status,
        expectedVersion: payment.version,
        newStatus: targetStatus,
        gatewayTransactionId: body.gatewayTransactionId,
        failureReason: targetStatus === 'FAILED' ? `Webhook: ${body.eventType}` : undefined,
      });
      await markProcessed(tx, body.eventId);
      log.info(
        {
          event: 'webhook.applied',
          fromStatus: payment.status,
          toStatus: updated.status,
        },
        'Webhook applied',
      );
      return { outcome: 'applied', paymentStatus: updated.status };
    } catch (err) {
      if (err instanceof InvalidStateTransitionError) {
        const refreshed = await findById(tx, body.paymentId);
        const finalStatus = refreshed?.status ?? payment.status;
        if (finalStatus === targetStatus) {
          await markProcessed(tx, body.eventId);
          log.info(
            { event: 'webhook.race_won_by_other', finalStatus },
            'Lost CAS but final state matches webhook intent',
          );
          return { outcome: 'applied', paymentStatus: finalStatus };
        }
        log.warn(
          {
            event: 'webhook.race_lost_conflict',
            finalStatus,
            attemptedStatus: targetStatus,
          },
          'Lost CAS race and final state conflicts with webhook',
        );
        await markProcessed(tx, body.eventId);
        return { outcome: 'no_op_terminal_conflict', paymentStatus: finalStatus };
      }
      throw err;
    }
  });
}
