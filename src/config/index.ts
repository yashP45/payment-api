import { z } from 'zod';

const numberFromEnv = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? defaultValue : Number(v)))
    .pipe(z.number().finite());

const probabilityFromEnv = (defaultValue: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? defaultValue : Number(v)))
    .pipe(z.number().min(0).max(1));

const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: numberFromEnv(3000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

  PAYMENT_MAX_ATTEMPTS: numberFromEnv(3),
  PAYMENT_BACKOFF_MS: numberFromEnv(1000),
  PAYMENT_JOB_TIMEOUT_MS: numberFromEnv(30000),

  GATEWAY_PROB_SUCCESS: probabilityFromEnv(0.7),
  GATEWAY_PROB_FAIL: probabilityFromEnv(0.2),
  GATEWAY_PROB_TIMEOUT: probabilityFromEnv(0.1),
  GATEWAY_LATENCY_MIN_MS: numberFromEnv(100),
  GATEWAY_LATENCY_MAX_MS: numberFromEnv(800),
  GATEWAY_TIMEOUT_THRESHOLD_MS: numberFromEnv(5000),

  CB_TIMEOUT_MS: numberFromEnv(6000),
  CB_ERROR_THRESHOLD_PCT: numberFromEnv(50),
  CB_RESET_TIMEOUT_MS: numberFromEnv(10000),
  CB_ROLLING_WINDOW_MS: numberFromEnv(10000),

  RATE_LIMIT_WINDOW_MS: numberFromEnv(60000),
  RATE_LIMIT_MAX: numberFromEnv(100),
});

export type Config = z.infer<typeof ConfigSchema>;

const parsed = ConfigSchema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration');
}

const probTotal =
  parsed.data.GATEWAY_PROB_SUCCESS +
  parsed.data.GATEWAY_PROB_FAIL +
  parsed.data.GATEWAY_PROB_TIMEOUT;

if (Math.abs(probTotal - 1) > 0.001) {
  throw new Error(
    `Gateway probabilities must sum to 1.0, got ${probTotal.toFixed(3)}. ` +
      'Check GATEWAY_PROB_SUCCESS, GATEWAY_PROB_FAIL, GATEWAY_PROB_TIMEOUT.',
  );
}

export const config: Config = parsed.data;
