import request from 'supertest';
import { MockPrisma, asPrisma } from './helpers/mockPrisma';
import { setPrismaForTesting } from '../src/common/prisma';
import { setPaymentQueueForTesting } from '../src/modules/payment/queues/paymentQueue';
import { makeScriptedGateway } from './helpers/mockGateway';
import { makeJob } from './helpers/jobHarness';
import { processPaymentJob } from '../src/modules/payment/workers/paymentWorker';
import { createApp } from '../src/app';

/**
 * End-to-end test through the Express HTTP layer.
 *
 * The HTTP path goes through the real router/controllers/services. We swap
 * the Prisma singleton for our in-memory mock and stub the BullMQ queue with
 * a no-op (we drain the "queue" manually by invoking processPaymentJob).
 */

describe('API e2e', () => {
  let prisma: MockPrisma;
  let pendingJobs: string[];

  beforeEach(() => {
    prisma = new MockPrisma();
    setPrismaForTesting(prisma);
    pendingJobs = [];
    setPaymentQueueForTesting({
      add: async (_name: string, data: { paymentId: string }) => {
        pendingJobs.push(data.paymentId);
      },
      close: async () => undefined,
    });
  });

  test('POST /payments creates a row and enqueues a job', async () => {
    const app = createApp({ enableRateLimit: false });

    const res = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-12345')
      .send({ amount: 1000, currency: 'INR', userId: 'u_1' });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(prisma.payments).toHaveLength(1);
    expect(pendingJobs).toEqual([res.body.id]);
  });

  test('POST /payments idempotent replay returns 200 with same id', async () => {
    const app = createApp({ enableRateLimit: false });
    const body = { amount: 500, currency: 'USD', userId: 'u_2' };

    const r1 = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-replay-1')
      .send(body);
    expect(r1.status).toBe(201);

    const r2 = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-replay-1')
      .send(body);
    expect(r2.status).toBe(200);
    expect(r2.body.id).toBe(r1.body.id);
  });

  test('POST /payments same key + different body returns 409', async () => {
    const app = createApp({ enableRateLimit: false });

    await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-conflict-1')
      .send({ amount: 1000, currency: 'INR', userId: 'u_1' });

    const r2 = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-conflict-1')
      .send({ amount: 9999, currency: 'INR', userId: 'u_1' });

    expect(r2.status).toBe(409);
    expect(r2.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  test('POST /payments rejects missing Idempotency-Key', async () => {
    const app = createApp({ enableRateLimit: false });
    const r = await request(app)
      .post('/payments')
      .send({ amount: 1000, currency: 'INR', userId: 'u_1' });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('POST /payments rejects invalid body', async () => {
    const app = createApp({ enableRateLimit: false });
    const r = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-bad')
      .send({ amount: -100, currency: 'inr', userId: '' });
    expect(r.status).toBe(400);
  });

  test('GET /payments/:id 404 on unknown id', async () => {
    const app = createApp({ enableRateLimit: false });
    const r = await request(app).get(`/payments/00000000-0000-0000-0000-000000000000`);
    expect(r.status).toBe(404);
  });

  test('GET /payments/:id 400 on non-uuid', async () => {
    const app = createApp({ enableRateLimit: false });
    const r = await request(app).get('/payments/not-a-uuid');
    expect(r.status).toBe(400);
  });

  test('POST /payments -> drain queue -> GET shows SUCCESS', async () => {
    const app = createApp({ enableRateLimit: false });

    const create = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-e2e')
      .send({ amount: 1000, currency: 'INR', userId: 'u_e2e' });
    expect(create.status).toBe(201);
    const paymentId = create.body.id as string;

    const gateway = makeScriptedGateway(['success']);
    await processPaymentJob(makeJob(paymentId, 0, 3), {
      prisma: asPrisma(prisma),
      gateway,
    });

    const get = await request(app).get(`/payments/${paymentId}`);
    expect(get.status).toBe(200);
    expect(get.body.status).toBe('SUCCESS');
    expect(get.body.attempts).toHaveLength(1);
    expect(get.body.attempts[0].status).toBe('SUCCESS');
  });

  test('POST /webhooks/payment processes a webhook idempotently', async () => {
    const app = createApp({ enableRateLimit: false });

    const create = await request(app)
      .post('/payments')
      .set('Idempotency-Key', 'idem-wh-001')
      .send({ amount: 1000, currency: 'INR', userId: 'u_wh' });
    expect(create.status).toBe(201);
    const paymentId = create.body.id as string;

    const wh = await request(app).post('/webhooks/payment').send({
      eventId: 'evt_api_1',
      paymentId,
      eventType: 'payment.succeeded',
      gatewayTransactionId: 'txn_api_1',
    });
    expect(wh.status).toBe(200);
    expect(wh.body.outcome).toBe('applied');

    const wh2 = await request(app).post('/webhooks/payment').send({
      eventId: 'evt_api_1',
      paymentId,
      eventType: 'payment.succeeded',
      gatewayTransactionId: 'txn_api_1',
    });
    expect(wh2.status).toBe(200);
    expect(['duplicate', 'no_op_already_processed']).toContain(wh2.body.outcome);

    const get = await request(app).get(`/payments/${paymentId}`);
    expect(get.body.status).toBe('SUCCESS');
  });
});
