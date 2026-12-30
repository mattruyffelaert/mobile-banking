import { AsyncLocalStorage } from 'node:async_hooks';
import pino, { type DestinationStream, type Logger } from 'pino';

export type { Logger };

/**
 * Per-request context, so every line logged while handling a request carries its ID (OBS-7),
 * and code outside the request (Prisma log events) can find the app's logger.
 */
export const requestContext = new AsyncLocalStorage<{ reqId: string; logger: Logger }>();

// OBS-10. Matched case-insensitively at any depth; pino's built-in `redact` only takes fixed paths.
const REDACT_KEYS = new Set(['password', 'currentpassword', 'newpassword', 'passwordhash', 'token', 'authorization', 'cookie']);
export const REDACTED = '[Redacted]';

export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  // Errors are reduced to an allowlist by serializeError instead.
  if (value instanceof Error) return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, seen));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = REDACT_KEYS.has(key.toLowerCase()) ? REDACTED : redact(v, seen);
  }
  return out;
}

export function firstLine(message: string): string {
  return message.split('\n').find((line) => line.trim() !== '')?.trim() ?? '';
}

function stackFrames(stack: string | undefined): string {
  return (stack ?? '')
    .split('\n')
    .filter((line) => /^\s*at /.test(line))
    .join('\n');
}

const isPrismaError = (err: Error) => err.name.startsWith('PrismaClient');

/**
 * OBS-8, OBS-9: only type, message, stack and code are logged. Other properties
 * (body-parser's `body`, Prisma's `meta`) can hold request data, so they are dropped.
 * Prisma messages can echo query arguments (emails, password hashes), so for Prisma
 * errors only the first line of the message and the stack frames are kept.
 */
export function serializeError(err: unknown) {
  if (!(err instanceof Error)) return { type: 'NonError', message: `Non-error value thrown (${typeof err})` };
  const code = (err as { code?: unknown }).code;
  const prisma = isPrismaError(err);
  return {
    type: err.name === 'Error' ? err.constructor.name : err.name,
    message: prisma ? firstLine(err.message) : err.message,
    stack: prisma ? stackFrames(err.stack) : err.stack,
    ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
  };
}

export interface LoggerOptions {
  level?: string;
  /** Where JSON lines go. Defaults to stdout; tests pass a capturing stream. */
  destination?: DestinationStream;
}

/** OBS-3: one JSON object per line on stdout. */
export function createLogger(options: LoggerOptions = {}): Logger {
  return pino(
    {
      level: options.level ?? process.env.LOG_LEVEL ?? 'info',
      base: { service: 'mobilebank-api' },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: (obj) => redact(obj) as Record<string, unknown>,
      },
      serializers: { err: serializeError },
      mixin: () => {
        const ctx = requestContext.getStore();
        return ctx ? { reqId: ctx.reqId } : {};
      },
    },
    options.destination,
  );
}

export const logger = createLogger();
