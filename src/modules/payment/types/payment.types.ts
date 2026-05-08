import type { PaymentStatus } from '../stateMachine';

export interface PaymentRecord {
  id: string;
  amount: number;
  currency: string;
  userId: string;
  status: PaymentStatus;
  retryCount: number;
  version: number;
  idempotencyKey: string;
  requestHash: string;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentAttemptRecord {
  id: string;
  paymentId: string;
  attemptNo: number;
  status: 'SUCCESS' | 'FAILED' | 'TIMEOUT';
  response: unknown;
  latencyMs: number | null;
  createdAt: Date;
}

export interface WebhookEventRecord {
  id: string;
  eventId: string;
  paymentId: string;
  eventType: string;
  payload: unknown;
  processed: boolean;
  receivedAt: Date;
  processedAt: Date | null;
}

export interface PaymentJobData {
  paymentId: string;
}
