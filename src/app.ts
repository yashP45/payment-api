import path from 'node:path';
import fs from 'node:fs';
import express, { type Request, type Response, type Express } from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import yaml from 'js-yaml';
import { logger } from './common/logger';
import { getPrisma } from './common/prisma';
import { getRedis } from './common/redis';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { apiRateLimiter } from './middleware/rateLimit';
import { paymentRouter } from './modules/payment/routes';

export interface AppOptions {
  enableRateLimit?: boolean;
}

export function createApp(opts: AppOptions = {}): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '256kb' }));
  app.use(
    pinoHttp({
      logger,
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      customSuccessMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
    }),
  );

  if (opts.enableRateLimit !== false) {
    app.use(apiRateLimiter);
  }

  app.get('/health', healthHandler);

  const openapiPath = path.resolve(process.cwd(), 'openapi.yaml');
  if (fs.existsSync(openapiPath)) {
    try {
      const spec = yaml.load(fs.readFileSync(openapiPath, 'utf8')) as Record<string, unknown>;
      app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));
    } catch (err) {
      logger.warn(
        { event: 'openapi.load_failed', err: (err as Error).message },
        'Failed to load openapi.yaml - /docs disabled',
      );
    }
  }

  app.use(paymentRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

async function healthHandler(_req: Request, res: Response): Promise<void> {
  const out = { status: 'ok', db: 'unknown', redis: 'unknown' } as {
    status: 'ok' | 'degraded';
    db: string;
    redis: string;
  };

  try {
    await getPrisma().$queryRaw`SELECT 1`;
    out.db = 'ok';
  } catch (err) {
    out.db = `error: ${(err as Error).message}`;
    out.status = 'degraded';
  }

  try {
    const pong = await getRedis().ping();
    out.redis = pong === 'PONG' ? 'ok' : pong;
  } catch (err) {
    out.redis = `error: ${(err as Error).message}`;
    out.status = 'degraded';
  }

  res.status(out.status === 'ok' ? 200 : 503).json(out);
}
