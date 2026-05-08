import type { ErrorRequestHandler, Request, Response, NextFunction } from 'express';
import { logger } from '../common/logger';
import { isAppError } from '../common/errors';

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (isAppError(err)) {
    if (err.statusCode >= 500) {
      logger.error(
        { event: 'request.error', code: err.code, err: err.message, path: req.path },
        'Request failed',
      );
    } else {
      logger.warn(
        { event: 'request.client_error', code: err.code, err: err.message, path: req.path },
        'Client error',
      );
    }
    res.status(err.statusCode).json({ error: err.toJSON() });
    return;
  }

  logger.error(
    {
      event: 'request.unhandled_error',
      err: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      path: req.path,
    },
    'Unhandled error',
  );

  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Internal server error' },
  });
};

export const notFoundHandler = (req: Request, res: Response) => {
  res.status(404).json({
    error: { code: 'ROUTE_NOT_FOUND', message: `No route ${req.method} ${req.path}` },
  });
};
