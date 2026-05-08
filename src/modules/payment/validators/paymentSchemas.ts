import { z } from 'zod';

const ISO_4217 = /^[A-Z]{3}$/;

export const CreatePaymentSchema = z.object({
  amount: z
    .number({ invalid_type_error: 'amount must be a number' })
    .int('amount must be an integer (in minor units, e.g. paise/cents)')
    .positive('amount must be positive')
    .max(100_000_000_00, 'amount exceeds maximum'),
  currency: z
    .string()
    .regex(ISO_4217, 'currency must be a 3-letter ISO 4217 code (e.g. INR, USD)'),
  userId: z.string().min(1).max(128),
});

export type CreatePaymentDTO = z.infer<typeof CreatePaymentSchema>;

export const IdempotencyKeySchema = z
  .string()
  .min(8, 'Idempotency-Key must be at least 8 characters')
  .max(256, 'Idempotency-Key must be at most 256 characters');

export const WebhookEventTypeSchema = z.enum([
  'payment.succeeded',
  'payment.failed',
]);
export type WebhookEventType = z.infer<typeof WebhookEventTypeSchema>;

export const WebhookSchema = z.object({
  eventId: z.string().min(1).max(256),
  paymentId: z.string().uuid('paymentId must be a UUID'),
  eventType: WebhookEventTypeSchema,
  gatewayTransactionId: z.string().min(1).max(256).optional(),
  payload: z.record(z.unknown()).optional().default({}),
});

export type WebhookDTO = z.infer<typeof WebhookSchema>;

export const PaymentIdParamSchema = z.object({
  id: z.string().uuid('payment id must be a UUID'),
});
