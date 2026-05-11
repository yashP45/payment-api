import { MockPrisma, asPrisma } from './helpers/mockPrisma';
import { casUpdateStatus } from '../src/modules/payment/repositories/paymentRepository';
import { InvalidStateTransitionError } from '../src/common/errors';

describe('concurrency: atomic CAS', () => {
  let prisma: MockPrisma;

  beforeEach(async () => {
    prisma = new MockPrisma();
    await prisma.payment.create({
      data: {
        id: 'p_1',
        amount: 1000,
        currency: 'INR',
        userId: 'u_1',
        status: 'PENDING',
        version: 0,
        retryCount: 0,
        idempotencyKey: 'k1',
        requestHash: 'h1',
      },
    });
  });

  test('single PENDING -> PROCESSING transition succeeds', async () => {
    const updated = await casUpdateStatus(asPrisma(prisma), {
      id: 'p_1',
      expectedStatus: 'PENDING',
      expectedVersion: 0,
      newStatus: 'PROCESSING',
    });
    expect(updated.status).toBe('PROCESSING');
    expect(updated.version).toBe(1);
  });

  test('10 parallel PENDING -> PROCESSING attempts: exactly one wins', async () => {
    const attempts = Array.from({ length: 10 }, () =>
      casUpdateStatus(asPrisma(prisma), {
        id: 'p_1',
        expectedStatus: 'PENDING',
        expectedVersion: 0,
        newStatus: 'PROCESSING',
      }).then(
        () => ({ ok: true }) as const,
        (err: unknown) => ({ ok: false, err }) as const,
      ),
    );

    const results = await Promise.all(attempts);
    const wins = results.filter((r) => r.ok).length;
    const losses = results.filter((r) => !r.ok);

    expect(wins).toBe(1);
    expect(losses).toHaveLength(9);
    for (const l of losses) {
      expect((l as { err: unknown }).err).toBeInstanceOf(InvalidStateTransitionError);
    }

    const final = await prisma.payment.findUnique({ where: { id: 'p_1' } });
    expect(final?.status).toBe('PROCESSING');
    expect(final?.version).toBe(1);
  });

  test('CAS fails if status changed underneath', async () => {
    await casUpdateStatus(asPrisma(prisma), {
      id: 'p_1',
      expectedStatus: 'PENDING',
      expectedVersion: 0,
      newStatus: 'PROCESSING',
    });

    await expect(
      casUpdateStatus(asPrisma(prisma), {
        id: 'p_1',
        expectedStatus: 'PENDING',
        expectedVersion: 0,
        newStatus: 'PROCESSING',
      }),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);
  });

  test('CAS fails if version changed underneath (optimistic-lock guard)', async () => {
    await casUpdateStatus(asPrisma(prisma), {
      id: 'p_1',
      expectedStatus: 'PENDING',
      expectedVersion: 0,
      newStatus: 'PROCESSING',
    });
    // status is now PROCESSING, version is 1. Try with stale version.
    await expect(
      casUpdateStatus(asPrisma(prisma), {
        id: 'p_1',
        expectedStatus: 'PROCESSING',
        expectedVersion: 0,
        newStatus: 'SUCCESS',
      }),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);
  });

  test('terminal states cannot be transitioned out of', async () => {
    await casUpdateStatus(asPrisma(prisma), {
      id: 'p_1',
      expectedStatus: 'PENDING',
      expectedVersion: 0,
      newStatus: 'SUCCESS',
    });

    await expect(
      casUpdateStatus(asPrisma(prisma), {
        id: 'p_1',
        expectedStatus: 'SUCCESS',
        expectedVersion: 1,
        newStatus: 'FAILED',
      }),
    ).rejects.toBeInstanceOf(InvalidStateTransitionError);
  });
});
