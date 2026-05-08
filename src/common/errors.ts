/**
 * Error hierarchy. Every domain error extends `AppError` and carries an HTTP
 * status + a stable machine-readable `code`. The Express error middleware
 * inspects these fields to build the response.
 */
export abstract class AppError extends Error {
  abstract readonly statusCode: number;
  abstract readonly code: string;

  constructor(
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = this.constructor.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  toJSON(): { code: string; message: string; details?: unknown } {
    return {
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export class ValidationError extends AppError {
  readonly statusCode = 400;
  readonly code = 'VALIDATION_ERROR';
}

export class NotFoundError extends AppError {
  readonly statusCode = 404;
  readonly code = 'NOT_FOUND';
}

export class IdempotencyConflictError extends AppError {
  readonly statusCode = 409;
  readonly code = 'IDEMPOTENCY_CONFLICT';
}

export class InvalidStateTransitionError extends AppError {
  readonly statusCode = 409;
  readonly code = 'INVALID_STATE_TRANSITION';
}

export class GatewayError extends AppError {
  readonly statusCode = 502;
  readonly code = 'GATEWAY_ERROR';
}

export class GatewayTimeoutError extends AppError {
  readonly statusCode = 504;
  readonly code = 'GATEWAY_TIMEOUT';
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
