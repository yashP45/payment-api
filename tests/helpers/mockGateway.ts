import { randomUUID } from 'node:crypto';
import { GatewayError, GatewayTimeoutError } from '../../src/common/errors';
import type { GatewayClient } from '../../src/modules/payment/gateways/circuitBreaker';
import type {
  GatewayChargeRequest,
  GatewayChargeResponse,
} from '../../src/modules/payment/gateways/fakeGateway';

export type GatewayBehavior = 'success' | 'fail' | 'timeout';

/**
 * Test gateway that takes a scripted sequence of behaviors. Use:
 *
 *   const gw = makeScriptedGateway(['fail', 'fail', 'success']);
 *
 * Each call consumes the next entry in the script. Once exhausted, the last
 * entry is repeated indefinitely.
 */
export function makeScriptedGateway(script: GatewayBehavior[]): GatewayClient {
  let idx = 0;
  const calls: GatewayChargeRequest[] = [];

  const charge = async (req: GatewayChargeRequest): Promise<GatewayChargeResponse> => {
    calls.push(req);
    const behavior = idx < script.length ? script[idx] : script[script.length - 1];
    idx += 1;

    if (behavior === 'success') {
      return {
        gatewayTransactionId: `txn_test_${randomUUID()}`,
        status: 'SUCCESS',
        raw: { provider: 'mock', latencyMs: 0 },
      };
    }
    if (behavior === 'fail') {
      throw new GatewayError('Mock gateway: declined', { paymentId: req.paymentId });
    }
    throw new GatewayTimeoutError('Mock gateway: timeout', { paymentId: req.paymentId });
  };

  const breaker = {
    on: () => undefined,
    fire: charge,
    shutdown: () => undefined,
    opened: false,
  } as unknown as GatewayClient['breaker'];

  return {
    charge,
    breaker,
    shutdown: () => undefined,
    // expose for test assertions
    _calls: calls,
  } as unknown as GatewayClient & { _calls: GatewayChargeRequest[] };
}

export function getCallCount(g: GatewayClient): number {
  return ((g as unknown as { _calls: unknown[] })._calls ?? []).length;
}
