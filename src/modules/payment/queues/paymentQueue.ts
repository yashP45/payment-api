import { Queue, type JobsOptions } from 'bullmq';
import { config } from '../../../config';
import { getRedis } from '../../../common/redis';
import type { PaymentJobData } from '../types/payment.types';

export const PAYMENT_QUEUE_NAME = 'payments';
export const PAYMENT_DLQ_NAME = 'payments-dlq';

let paymentQueueSingleton: Queue<PaymentJobData> | null = null;
let dlqSingleton: Queue<PaymentJobData & { error: string }> | null = null;

export function getPaymentQueue(): Queue<PaymentJobData> {
  if (!paymentQueueSingleton) {
    paymentQueueSingleton = new Queue<PaymentJobData>(PAYMENT_QUEUE_NAME, {
      connection: getRedis(),
      defaultJobOptions: defaultJobOptions(),
    });
  }
  return paymentQueueSingleton;
}

export function getPaymentDLQ(): Queue<PaymentJobData & { error: string }> {
  if (!dlqSingleton) {
    dlqSingleton = new Queue<PaymentJobData & { error: string }>(PAYMENT_DLQ_NAME, {
      connection: getRedis(),
      defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
    });
  }
  return dlqSingleton;
}

export function defaultJobOptions(): JobsOptions {
  return {
    attempts: config.PAYMENT_MAX_ATTEMPTS,
    backoff: { type: 'exponential', delay: config.PAYMENT_BACKOFF_MS },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: false,
  };
}

export async function enqueuePayment(paymentId: string): Promise<void> {
  // jobId is the BullMQ dedup key. We derive it from paymentId so re-enqueue
  // attempts for the same payment are idempotent at the queue level too.
  // Note: BullMQ reserves ":" for Redis key namespacing, so we use "-".
  await getPaymentQueue().add(
    'process-payment',
    { paymentId },
    { jobId: `payment-${paymentId}` },
  );
}

export async function closeQueues(): Promise<void> {
  if (paymentQueueSingleton) {
    await paymentQueueSingleton.close();
    paymentQueueSingleton = null;
  }
  if (dlqSingleton) {
    await dlqSingleton.close();
    dlqSingleton = null;
  }
}

export function setPaymentQueueForTesting(q: unknown): void {
  paymentQueueSingleton = q as Queue<PaymentJobData>;
}
export function setPaymentDLQForTesting(q: unknown): void {
  dlqSingleton = q as Queue<PaymentJobData & { error: string }>;
}
