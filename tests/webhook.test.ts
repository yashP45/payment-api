import { MockPrisma, asPrisma } from './helpers/mockPrisma';
import { handleWebhook } from '../src/modules/payment/services/webhookService';
import { NotFoundError } from '../src/common/errors';

async function seed(
  prisma: MockPrisma,
  id: string,
  status: 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED',
  version = 0,
): Promise<void> {
  await prisma.payment.create({
    data: {
      id,
      amount: 1000,
      currency: 'INR',
      userId: 'u_1',
      status,
      version,
      retryCount: 0,
      idempotencyKey: `k-${id}`,
      requestHash: 'h',
    },
  });
}

describe('webhook handling', () => {
  let prisma: MockPrisma;
  beforeEach(() => {
    prisma = new MockPrisma();
  });

  test('PENDING -> SUCCESS via payment.succeeded', async () => {
    await seed(prisma, 'p_a', 'PENDING');

    const result = await handleWebhook(
      {
        eventId: 'evt_1',
        paymentId: 'p_a',
        eventType: 'payment.succeeded',
        gatewayTransactionId: 'txn_1',
        payload: {},
      },
      { prisma: asPrisma(prisma) },
    );

    expect(result.outcome).toBe('applied');
    expect(result.paymentStatus).toBe('SUCCESS');

    const final = await prisma.payment.findUnique({ where: { id: 'p_a' } });
    expect(final?.gatewayTransactionId).toBe('txn_1');

    const we = await prisma.webhookEvent.findUnique({ where: { eventId: 'evt_1' } });
    expect(we?.processed).toBe(true);
  });

  test('PROCESSING -> FAILED via payment.failed', async () => {
    await seed(prisma, 'p_b', 'PROCESSING', 1);

    const result = await handleWebhook(
      {
        eventId: 'evt_2',
        paymentId: 'p_b',
        eventType: 'payment.failed',
        payload: { reason: 'card_declined' },
      },
      { prisma: asPrisma(prisma) },
    );

    expect(result.outcome).toBe('applied');
    expect(result.paymentStatus).toBe('FAILED');

    const final = await prisma.payment.findUnique({ where: { id: 'p_b' } });
    expect(final?.failureReason).toMatch(/Webhook/);
  });

  test('duplicate event (same eventId) is a no-op', async () => {
    await seed(prisma, 'p_c', 'PENDING');

    const dto = {
      eventId: 'evt_dup',
      paymentId: 'p_c',
      eventType: 'payment.succeeded' as const,
      gatewayTransactionId: 'txn_c',
      payload: {},
    };

    const first = await handleWebhook(dto, { prisma: asPrisma(prisma) });
    expect(first.outcome).toBe('applied');

    for (let i = 0; i < 4; i += 1) {
      const r = await handleWebhook(dto, { prisma: asPrisma(prisma) });
      expect(['duplicate', 'no_op_already_processed']).toContain(r.outcome);
      expect(r.paymentStatus).toBe('SUCCESS');
    }

    const events = prisma.webhookEvents.filter((e) => e.eventId === 'evt_dup');
    expect(events).toHaveLength(1);

    const final = await prisma.payment.findUnique({ where: { id: 'p_c' } });
    expect(final?.status).toBe('SUCCESS');
    expect(final?.version).toBe(1); // single state transition
  });

  test('late webhook arrives AFTER terminal state with same outcome - no-op', async () => {
    await seed(prisma, 'p_late', 'SUCCESS', 1);

    const result = await handleWebhook(
      {
        eventId: 'evt_late',
        paymentId: 'p_late',
        eventType: 'payment.succeeded',
        payload: {},
      },
      { prisma: asPrisma(prisma) },
    );

    expect(result.outcome).toBe('no_op_terminal_conflict');
    expect(result.paymentStatus).toBe('SUCCESS');
  });

  test('conflicting webhook (gateway says SUCCESS, we say FAILED) - log+ignore, return 200 semantics', async () => {
    await seed(prisma, 'p_conf', 'FAILED', 1);

    const result = await handleWebhook(
      {
        eventId: 'evt_conf',
        paymentId: 'p_conf',
        eventType: 'payment.succeeded',
        payload: {},
      },
      { prisma: asPrisma(prisma) },
    );

    expect(result.outcome).toBe('no_op_terminal_conflict');
    expect(result.paymentStatus).toBe('FAILED'); // we did NOT flip terminal state

    const events = prisma.webhookEvents.filter((e) => e.eventId === 'evt_conf');
    expect(events).toHaveLength(1);
    expect(events[0].processed).toBe(true);
  });

  test('throws NotFoundError when payment does not exist', async () => {
    await expect(
      handleWebhook(
        {
          eventId: 'evt_x',
          paymentId: '00000000-0000-0000-0000-000000000000',
          eventType: 'payment.succeeded',
          payload: {},
        },
        { prisma: asPrisma(prisma) },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  test('early webhook (before worker runs) sets terminal state, worker no-ops on next run', async () => {
    await seed(prisma, 'p_early', 'PENDING');

    const result = await handleWebhook(
      {
        eventId: 'evt_early',
        paymentId: 'p_early',
        eventType: 'payment.succeeded',
        gatewayTransactionId: 'txn_early',
        payload: {},
      },
      { prisma: asPrisma(prisma) },
    );

    expect(result.outcome).toBe('applied');
    expect(result.paymentStatus).toBe('SUCCESS');

    const after = await prisma.payment.findUnique({ where: { id: 'p_early' } });
    expect(after?.status).toBe('SUCCESS');
    expect(after?.version).toBe(1);
  });
});
