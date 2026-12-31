import { EventEmitter } from 'node:events';
import { PrismaClient } from '@prisma/client';
import { firstLine, logger, requestContext } from './logger.js';

const currentLogger = () => requestContext.getStore()?.logger ?? logger;

// OBS-3: Prisma's own warnings and errors go through the JSON logger, not the console.
// OBS-9: their messages can echo query arguments, so only the first line is kept.
const base = new PrismaClient({
  log: [
    { emit: 'event', level: 'warn' },
    { emit: 'event', level: 'error' },
  ],
});
base.$on('warn', (e) => currentLogger().warn({ prismaTarget: e.target }, firstLine(e.message)));
base.$on('error', (e) => currentLogger().error({ prismaTarget: e.target }, firstLine(e.message)));

/** Data-layer events for metrics (OBS-23). */
export const dataEvents = new EventEmitter<{ accountLocked: [userId: string] }>();

const setsFutureLock = (data: unknown) => {
  const until = (data as { lockedUntil?: unknown } | undefined)?.lockedUntil;
  return until instanceof Date && until.getTime() > Date.now();
};

function accountLocked(userId: unknown) {
  if (typeof userId !== 'string') return;
  // OBS-11: a security event; userId only, never the email.
  currentLogger().warn({ userId }, 'account locked');
  dataEvents.emit('accountLocked', userId);
}

/**
 * OBS-11, OBS-23: an account becomes locked when a write sets `lockedUntil` in the future
 * (AUTH-6, SET-4). Observing the write here keeps the lockout code itself unchanged.
 */
export const prisma = base.$extends({
  query: {
    user: {
      async update({ args, query }) {
        const result = await query(args);
        if (setsFutureLock(args.data)) accountLocked(args.where.id);
        return result;
      },
      async updateMany({ args, query }) {
        const result = await query(args);
        if (setsFutureLock(args.data) && result.count > 0) accountLocked(args.where?.id);
        return result;
      },
    },
  },
});
