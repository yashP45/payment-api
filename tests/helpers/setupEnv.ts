process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.PORT = '0';
process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
process.env.REDIS_URL = 'redis://localhost:6379';

process.env.PAYMENT_MAX_ATTEMPTS = '3';
process.env.PAYMENT_BACKOFF_MS = '10';
process.env.PAYMENT_JOB_TIMEOUT_MS = '5000';

process.env.GATEWAY_PROB_SUCCESS = '0.7';
process.env.GATEWAY_PROB_FAIL = '0.2';
process.env.GATEWAY_PROB_TIMEOUT = '0.1';
process.env.GATEWAY_LATENCY_MIN_MS = '0';
process.env.GATEWAY_LATENCY_MAX_MS = '5';
process.env.GATEWAY_TIMEOUT_THRESHOLD_MS = '50';

process.env.CB_TIMEOUT_MS = '500';
process.env.CB_ERROR_THRESHOLD_PCT = '50';
process.env.CB_RESET_TIMEOUT_MS = '1000';
process.env.CB_ROLLING_WINDOW_MS = '2000';

process.env.RATE_LIMIT_WINDOW_MS = '60000';
process.env.RATE_LIMIT_MAX = '10000';
