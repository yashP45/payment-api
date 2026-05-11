import { createFakeGateway } from '../src/modules/payment/gateways/fakeGateway';
import { GatewayError, GatewayTimeoutError } from '../src/common/errors';

/**
 * Linear-congruential RNG so the gateway's outcomes are deterministic.
 */
function seededRng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 2 ** 32;
    return s / 2 ** 32;
  };
}

const noSleep = async () => undefined;

describe('fake gateway', () => {
  test('SUCCESS path returns a transaction id', async () => {
    const gw = createFakeGateway({
      probabilities: { success: 1, fail: 0, timeout: 0 },
      latency: { minMs: 0, maxMs: 0, timeoutThresholdMs: 50 },
      sleep: noSleep,
    });

    const r = await gw.charge({
      paymentId: 'p_1',
      amount: 100,
      currency: 'INR',
      userId: 'u_1',
    });
    expect(r.status).toBe('SUCCESS');
    expect(r.gatewayTransactionId).toMatch(/^txn_/);
  });

  test('FAIL path throws GatewayError', async () => {
    const gw = createFakeGateway({
      probabilities: { success: 0, fail: 1, timeout: 0 },
      latency: { minMs: 0, maxMs: 0, timeoutThresholdMs: 50 },
      sleep: noSleep,
    });
    await expect(
      gw.charge({ paymentId: 'p_1', amount: 100, currency: 'INR', userId: 'u_1' }),
    ).rejects.toBeInstanceOf(GatewayError);
  });

  test('TIMEOUT path throws GatewayTimeoutError', async () => {
    const gw = createFakeGateway({
      probabilities: { success: 0, fail: 0, timeout: 1 },
      latency: { minMs: 0, maxMs: 0, timeoutThresholdMs: 50 },
      sleep: noSleep,
    });
    await expect(
      gw.charge({ paymentId: 'p_1', amount: 100, currency: 'INR', userId: 'u_1' }),
    ).rejects.toBeInstanceOf(GatewayTimeoutError);
  });

  test('outcome distribution matches configured probabilities (within tolerance)', async () => {
    const gw = createFakeGateway({
      probabilities: { success: 0.7, fail: 0.2, timeout: 0.1 },
      latency: { minMs: 0, maxMs: 0, timeoutThresholdMs: 50 },
      rng: seededRng(42),
      sleep: noSleep,
    });

    const N = 2000;
    const counts = { success: 0, fail: 0, timeout: 0 };
    for (let i = 0; i < N; i += 1) {
      try {
        const r = await gw.charge({
          paymentId: `p_${i}`,
          amount: 100,
          currency: 'INR',
          userId: 'u_1',
        });
        if (r.status === 'SUCCESS') counts.success += 1;
      } catch (err) {
        if (err instanceof GatewayTimeoutError) counts.timeout += 1;
        else if (err instanceof GatewayError) counts.fail += 1;
      }
    }

    const tol = 0.04; // 4%
    expect(counts.success / N).toBeGreaterThan(0.7 - tol);
    expect(counts.success / N).toBeLessThan(0.7 + tol);
    expect(counts.fail / N).toBeGreaterThan(0.2 - tol);
    expect(counts.fail / N).toBeLessThan(0.2 + tol);
    expect(counts.timeout / N).toBeGreaterThan(0.1 - tol);
    expect(counts.timeout / N).toBeLessThan(0.1 + tol);
  });
});
