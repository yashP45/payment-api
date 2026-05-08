import { randomUUID } from 'node:crypto';
import { config } from '../../../config';
import { GatewayError, GatewayTimeoutError } from '../../../common/errors';

export interface GatewayChargeRequest {
  paymentId: string;
  amount: number;
  currency: string;
  userId: string;
}

export interface GatewayChargeResponse {
  gatewayTransactionId: string;
  status: 'SUCCESS';
  raw: { provider: string; latencyMs: number };
}

export interface GatewayProbabilities {
  success: number;
  fail: number;
  timeout: number;
}

export interface GatewayLatency {
  minMs: number;
  maxMs: number;
  timeoutThresholdMs: number;
}

export interface GatewayDeps {
  probabilities?: GatewayProbabilities;
  latency?: GatewayLatency;
  rng?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Fake payment gateway.
 *
 * Behavior is governed by the configured probability triple
 * {success, fail, timeout}, which must sum to 1.0 (validated at boot).
 *
 * On each call we:
 *   1. Roll the RNG to pick an outcome bucket.
 *   2. Sleep a random latency. For "timeout", we sleep PAST the configured
 *      timeout threshold so the wrapping circuit breaker / promise race
 *      experiences a real timeout.
 *   3. Either resolve with a transaction id (SUCCESS) or reject with a
 *      typed error (FAIL / TIMEOUT).
 *
 * The `rng` and `sleep` deps are injectable so tests can run deterministically
 * without real timers.
 */
export function createFakeGateway(deps: GatewayDeps = {}) {
  const probabilities: GatewayProbabilities = deps.probabilities ?? {
    success: config.GATEWAY_PROB_SUCCESS,
    fail: config.GATEWAY_PROB_FAIL,
    timeout: config.GATEWAY_PROB_TIMEOUT,
  };
  const latency: GatewayLatency = deps.latency ?? {
    minMs: config.GATEWAY_LATENCY_MIN_MS,
    maxMs: config.GATEWAY_LATENCY_MAX_MS,
    timeoutThresholdMs: config.GATEWAY_TIMEOUT_THRESHOLD_MS,
  };
  const rng = deps.rng ?? Math.random;
  const sleep = deps.sleep ?? defaultSleep;

  async function charge(req: GatewayChargeRequest): Promise<GatewayChargeResponse> {
    const roll = rng();
    const successCutoff = probabilities.success;
    const failCutoff = successCutoff + probabilities.fail;

    if (roll < successCutoff) {
      const lat = randInt(latency.minMs, latency.maxMs, rng);
      await sleep(lat);
      return {
        gatewayTransactionId: `txn_${randomUUID()}`,
        status: 'SUCCESS',
        raw: { provider: 'fake', latencyMs: lat },
      };
    }

    if (roll < failCutoff) {
      const lat = randInt(latency.minMs, latency.maxMs, rng);
      await sleep(lat);
      throw new GatewayError('Gateway declined the charge', {
        paymentId: req.paymentId,
        provider: 'fake',
        latencyMs: lat,
      });
    }

    const lat = latency.timeoutThresholdMs + randInt(50, 200, rng);
    await sleep(lat);
    throw new GatewayTimeoutError('Gateway did not respond in time', {
      paymentId: req.paymentId,
      provider: 'fake',
      latencyMs: lat,
    });
  }

  return { charge };
}

function randInt(min: number, max: number, rng: () => number): number {
  if (max <= min) return min;
  return Math.floor(min + rng() * (max - min));
}

export type FakeGateway = ReturnType<typeof createFakeGateway>;
