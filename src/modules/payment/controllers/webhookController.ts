import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { ValidationError } from '../../../common/errors';
import { WebhookSchema } from '../validators/paymentSchemas';
import * as webhookService from '../services/webhookService';

export async function webhookHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = WebhookSchema.parse(req.body);
    const result = await webhookService.handleWebhook(body);
    res.status(200).json({
      received: true,
      outcome: result.outcome,
      paymentStatus: result.paymentStatus,
    });
  } catch (err) {
    if (err instanceof ZodError) {
      return next(new ValidationError('Invalid webhook body', err.flatten()));
    }
    next(err);
  }
}
