import { Router } from 'express';
import {
  createPaymentHandler,
  getPaymentHandler,
} from './controllers/paymentController';
import { webhookHandler } from './controllers/webhookController';

export const paymentRouter = Router();
paymentRouter.post('/payments', createPaymentHandler);
paymentRouter.get('/payments/:id', getPaymentHandler);
paymentRouter.post('/webhooks/payment', webhookHandler);
