import { MockPrisma, asPrisma } from './helpers/mockPrisma';
import { makeScriptedGateway } from './helpers/mockGateway';
import { makeJob } from './helpers/jobHarness';
import {
  processPaymentJob,
  markPaymentFailedAfterExhaustion,
} from '../src/modules/payment/workers/paymentWorker';

const ATTEMPTS = 3;

async function seedPendingPayment(prisma: MockPrisma, id = 'p_retry'): Promise<void> {
  await prisma.payment.create({
    data: {
      id,
      amount: 1000,
      currency: 'INR',
      userId: 'u_1',
      status: 'PENDING',
      version: 0,
      retryCount: 0,
      idempotencyKey: `k-${id}`,
      requestHash: 'h',
    },
  });
}

describe('retry behavior', () => {
  test('fails twice then succeeds: final SUCCESS, 3 attempts logged, 2 retries', async () => {
    const prisma = new MockPrisma();
    await seedPendingPayment(prisma);

    const gateway = makeScriptedGateway(['fail', 'fail', 'success']);

    for (let i = 0; i < ATTEMPTS; i += 1) {
      const job = makeJob('p_retry', i, ATTEMPTS);
      try {
        await processPaymentJob(job, { prisma: asPrisma(prisma), gateway });
        break;
      } catch {
        // BullMQ would retry - simulate by looping
      }
    }

    const final = await prisma.payment.findUnique({ where: { id: 'p_retry' } });
    expect(final?.status).toBe('SUCCESS');
    expect(final?.gatewayTransactionId).toMatch(/^txn_/);
    expect(final?.retryCount).toBe(2); // 2 retries past the first attempt

    const attempts = await prisma.paymentAttempt.findMany({ where: { paymentId: 'p_retry' } });
    expect(attempts).toHaveLength(3);
    expect(attempts.map((a) => a.status)).toEqual(['FAILED', 'FAILED', 'SUCCESS']);
    expect(attempts.map((a) => a.attemptNo)).toEqual([1, 2, 3]);
  });

  test('all attempts fail: final FAILED via markPaymentFailedAfterExhaustion', async () => {
    const prisma = new MockPrisma();
    await seedPendingPayment(prisma, 'p_die');

    const gateway = makeScriptedGateway(['fail', 'fail', 'fail']);

    let lastErr: unknown;
    for (let i = 0; i < ATTEMPTS; i += 1) {
      const job = makeJob('p_die', i, ATTEMPTS);
      try {
        await processPaymentJob(job, { prisma: asPrisma(prisma), gateway });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    expect(lastErr).toBeDefined();

    // Simulate BullMQ's "failed" event firing after final attempt
    await markPaymentFailedAfterExhaustion(
      asPrisma(prisma),
      'p_die',
      (lastErr as Error).message,
    );

    const final = await prisma.payment.findUnique({ where: { id: 'p_die' } });
    expect(final?.status).toBe('FAILED');
    expect(final?.failureReason).toBeTruthy();

    const attempts = await prisma.paymentAttempt.findMany({ where: { paymentId: 'p_die' } });
    expect(attempts).toHaveLength(ATTEMPTS);
    expect(attempts.every((a) => a.status === 'FAILED')).toBe(true);
  });

  test('payment NOT marked FAILED before final attempt (only intermediate FAILED rows)', async () => {
    const prisma = new MockPrisma();
    await seedPendingPayment(prisma, 'p_nope');

    const gateway = makeScriptedGateway(['fail']);
    const job = makeJob('p_nope', 0, ATTEMPTS);

    await expect(
      processPaymentJob(job, { prisma: asPrisma(prisma), gateway }),
    ).rejects.toThrow();

    const after = await prisma.payment.findUnique({ where: { id: 'p_nope' } });
    expect(after?.status).toBe('PROCESSING'); // mid-flight, not terminal yet
  });

  test('timeout is recorded as TIMEOUT attempt status', async () => {
    const prisma = new MockPrisma();
    await seedPendingPayment(prisma, 'p_to');

    const gateway = makeScriptedGateway(['timeout', 'success']);

    for (let i = 0; i < 2; i += 1) {
      const job = makeJob('p_to', i, ATTEMPTS);
      try {
        await processPaymentJob(job, { prisma: asPrisma(prisma), gateway });
        break;
      } catch {
        /* continue */
      }
    }

    const attempts = await prisma.paymentAttempt.findMany({ where: { paymentId: 'p_to' } });
    expect(attempts.map((a) => a.status)).toEqual(['TIMEOUT', 'SUCCESS']);
  });

  test('worker no-ops if payment is already terminal (e.g. set by webhook)', async () => {
    const prisma = new MockPrisma();
    await prisma.payment.create({
      data: {
        id: 'p_done',
        amount: 1000,
        currency: 'INR',
        userId: 'u_1',
        status: 'SUCCESS',
        version: 1,
        retryCount: 0,
        idempotencyKey: 'k-done',
        requestHash: 'h',
        gatewayTransactionId: 'txn_pre',
      },
    });

    const gateway = makeScriptedGateway(['fail']);
    const job = makeJob('p_done', 0, ATTEMPTS);

    await expect(
      processPaymentJob(job, { prisma: asPrisma(prisma), gateway }),
    ).resolves.toBeUndefined();

    expect(prisma.attempts).toHaveLength(0); // gateway never called
    const after = await prisma.payment.findUnique({ where: { id: 'p_done' } });
    expect(after?.status).toBe('SUCCESS');
  });
});
