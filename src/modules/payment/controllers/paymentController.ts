import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { ValidationError } from '../../../common/errors';
import {
  CreatePaymentSchema,
  IdempotencyKeySchema,
  PaymentIdParamSchema,
} from '../validators/paymentSchemas';
import * as paymentService from '../services/paymentService';

export async function createPaymentHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const idempotencyKeyRaw = req.header('Idempotency-Key');
    if (!idempotencyKeyRaw) {
      throw new ValidationError('Missing required header: Idempotency-Key');
    }
    const idempotencyKey = IdempotencyKeySchema.parse(idempotencyKeyRaw);
    const body = CreatePaymentSchema.parse(req.body);

    const result = await paymentService.createPayment(body, idempotencyKey);

    res.status(result.alreadyExisted ? 200 : 201).json(serializePayment(result.payment));
  } catch (err) {
    if (err instanceof ZodError) {
      return next(new ValidationError('Invalid request body', err.flatten()));
    }
    next(err);
  }
}

export async function getPaymentHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { id } = PaymentIdParamSchema.parse(req.params);
    const result = await paymentService.getPayment(id);
    res.json({
      ...serializePayment(result.payment),
      attempts: result.attempts.map(serializeAttempt),
    });
  } catch (err) {
    if (err instanceof ZodError) {
      return next(new ValidationError('Invalid path parameter', err.flatten()));
    }
    next(err);
  }
}

function serializePayment(p: {
  id: string;
  amount: number;
  currency: string;
  userId: string;
  status: string;
  retryCount: number;
  idempotencyKey: string;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: p.id,
    amount: p.amount,
    currency: p.currency,
    userId: p.userId,
    status: p.status,
    retryCount: p.retryCount,
    idempotencyKey: p.idempotencyKey,
    gatewayTransactionId: p.gatewayTransactionId,
    failureReason: p.failureReason,
    createdAt: p.createdAt instanceof Date ? p.createdAt.toISOString() : p.createdAt,
    updatedAt: p.updatedAt instanceof Date ? p.updatedAt.toISOString() : p.updatedAt,
  };
}

function serializeAttempt(a: {
  id: string;
  attemptNo: number;
  status: string;
  latencyMs: number | null;
  createdAt: Date;
}) {
  return {
    id: a.id,
    attemptNo: a.attemptNo,
    status: a.status,
    latencyMs: a.latencyMs,
    createdAt: a.createdAt instanceof Date ? a.createdAt.toISOString() : a.createdAt,
  };
}
