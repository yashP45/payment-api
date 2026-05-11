import type { Job } from 'bullmq';
import type { PaymentJobData } from '../../src/modules/payment/types/payment.types';

/**
 * Build a minimal BullMQ Job-shaped object so we can call processPaymentJob
 * directly without spinning up a real Worker. Only the fields our processor
 * actually reads are populated.
 */
export function makeJob(
  paymentId: string,
  attemptsMade: number,
  attempts: number,
): Job<PaymentJobData> {
  const j: Partial<Job<PaymentJobData>> = {
    id: `job_${paymentId}`,
    data: { paymentId },
    attemptsMade,
    opts: { attempts } as Job<PaymentJobData>['opts'],
  };
  return j as Job<PaymentJobData>;
}
