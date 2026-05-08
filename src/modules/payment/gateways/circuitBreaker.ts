import CircuitBreaker from 'opossum';
import { config } from '../../../config';
import { logger } from '../../../common/logger';
import { GatewayError, GatewayTimeoutError } from '../../../common/errors';
import {
  createFakeGateway,
  type FakeGateway,
  type GatewayChargeRequest,
  type GatewayChargeResponse,
  type GatewayDeps,
} from './fakeGateway';

/**
 * Wraps the fake gateway in an opossum circuit breaker.
 *
 * - timeout: any single call exceeding this duration is treated as a failure.
 * - errorThresholdPercentage: once the rolling failure rate hits this, the
 *   breaker opens and short-circuits future calls for `resetTimeout` ms.
 * - rollingCountTimeout: window over which failures are counted.
 *
 * When OPEN, calls fail-fast with an `EOPENBREAKER` error which we re-throw as
 * a typed `GatewayError` so the worker treats it like any other transient
 * failure (and BullMQ retries with backoff).
 */
export function createGatewayClient(deps: GatewayDeps = {}) {
  const inner: FakeGateway = createFakeGateway(deps);

  const breaker = new CircuitBreaker(
    (req: GatewayChargeRequest) => inner.charge(req),
    {
      timeout: config.CB_TIMEOUT_MS,
      errorThresholdPercentage: config.CB_ERROR_THRESHOLD_PCT,
      resetTimeout: config.CB_RESET_TIMEOUT_MS,
      rollingCountTimeout: config.CB_ROLLING_WINDOW_MS,
      name: 'fake-payment-gateway',
    },
  );

  breaker.on('open', () =>
    logger.warn({ event: 'circuit_breaker.open', breaker: 'gateway' }, 'Circuit breaker opened'),
  );
  breaker.on('halfOpen', () =>
    logger.info(
      { event: 'circuit_breaker.half_open', breaker: 'gateway' },
      'Circuit breaker half-open',
    ),
  );
  breaker.on('close', () =>
    logger.info({ event: 'circuit_breaker.close', breaker: 'gateway' }, 'Circuit breaker closed'),
  );

  async function charge(req: GatewayChargeRequest): Promise<GatewayChargeResponse> {
    try {
      return (await breaker.fire(req)) as GatewayChargeResponse;
    } catch (err) {
      if (err instanceof GatewayError || err instanceof GatewayTimeoutError) throw err;
      const code = (err as { code?: string } | null)?.code;
      if (code === 'EOPENBREAKER') {
        throw new GatewayError('Circuit breaker open: gateway temporarily unavailable', {
          paymentId: req.paymentId,
        });
      }
      if (code === 'ETIMEDOUT') {
        throw new GatewayTimeoutError('Gateway call timed out', { paymentId: req.paymentId });
      }
      throw new GatewayError(
        err instanceof Error ? err.message : 'Unknown gateway error',
        { paymentId: req.paymentId },
      );
    }
  }

  return {
    charge,
    breaker,
    shutdown: () => breaker.shutdown(),
  };
}

export type GatewayClient = ReturnType<typeof createGatewayClient>;
