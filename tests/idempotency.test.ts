import { MockPrisma, asPrisma } from './helpers/mockPrisma';
import {
  createPayment,
  hashRequestBody,
} from '../src/modules/payment/services/paymentService';
import { IdempotencyConflictError } from '../src/common/errors';

describe('idempotency', () => {
  let prisma: MockPrisma;
  let enqueued: string[];
  const enqueue = async (id: string) => {
    enqueued.push(id);
  };

  beforeEach(() => {
    prisma = new MockPrisma();
    enqueued = [];
  });

  test('same key + same body returns the same payment without re-enqueue', async () => {
    const body = { amount: 1000, currency: 'INR', userId: 'u_1' };
    const key = 'idem-key-1';

    const first = await createPayment(body, key, { prisma: asPrisma(prisma), enqueue });
    expect(first.alreadyExisted).toBe(false);
    expect(enqueued).toEqual([first.payment.id]);

    const second = await createPayment(body, key, { prisma: asPrisma(prisma), enqueue });
    expect(second.alreadyExisted).toBe(true);
    expect(second.payment.id).toBe(first.payment.id);
    expect(enqueued).toEqual([first.payment.id]); // not enqueued twice

    expect(prisma.payments.length).toBe(1);
  });

  test('same key + different body throws IdempotencyConflictError (409)', async () => {
    const key = 'idem-key-2';
    await createPayment(
      { amount: 1000, currency: 'INR', userId: 'u_1' },
      key,
      { prisma: asPrisma(prisma), enqueue },
    );

    await expect(
      createPayment(
        { amount: 9999, currency: 'INR', userId: 'u_1' },
        key,
        { prisma: asPrisma(prisma), enqueue },
      ),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);

    expect(prisma.payments.length).toBe(1);
  });

  test('currency case is normalized when computing the request hash', async () => {
    const body1 = { amount: 1000, currency: 'inr', userId: 'u_1' };
    const body2 = { amount: 1000, currency: 'INR', userId: 'u_1' };
    expect(hashRequestBody(body1)).toBe(hashRequestBody(body2));
  });

  test('different keys with same body create separate payments', async () => {
    const body = { amount: 1000, currency: 'INR', userId: 'u_1' };

    const a = await createPayment(body, 'key-a-12345', {
      prisma: asPrisma(prisma),
      enqueue,
    });
    const b = await createPayment(body, 'key-b-12345', {
      prisma: asPrisma(prisma),
      enqueue,
    });

    expect(a.payment.id).not.toBe(b.payment.id);
    expect(prisma.payments.length).toBe(2);
    expect(enqueued).toEqual([a.payment.id, b.payment.id]);
  });

  test('concurrent requests with same key collapse to one row (race)', async () => {
    const body = { amount: 5000, currency: 'INR', userId: 'u_x' };
    const key = 'race-key-1';

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        createPayment(body, key, { prisma: asPrisma(prisma), enqueue }),
      ),
    );

    const uniqueIds = new Set(results.map((r) => r.payment.id));
    expect(uniqueIds.size).toBe(1);
    expect(prisma.payments.length).toBe(1);
  });
});
