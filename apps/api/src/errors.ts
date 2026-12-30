import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const errors = {
  validation: (msg = 'Invalid request') => new AppError(400, 'VALIDATION_ERROR', msg),
  unauthorized: () => new AppError(401, 'UNAUTHORIZED', 'Authentication required'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  emailTaken: () => new AppError(409, 'EMAIL_TAKEN', 'That email is already registered'),
  insufficientFunds: () => new AppError(422, 'INSUFFICIENT_FUNDS', 'Insufficient funds'),
  locked: (until: Date) =>
    new AppError(423, 'ACCOUNT_LOCKED', `Too many failed attempts. Try again after ${until.toISOString()}`),
};

// NFR-4: every error has the shape { error: { code, message, details? } }
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
        details: err.issues,
      },
    });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON' } });
    return;
  }
  console.error('Unhandled error', err?.message);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
};
