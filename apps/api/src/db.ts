import { PrismaClient } from '@prisma/client';
import { firstLine, logger } from './logger.js';

// OBS-3: Prisma's own warnings and errors go through the JSON logger, not the console.
// OBS-9: their messages can echo query arguments, so only the first line is kept.
export const prisma = new PrismaClient({
  log: [
    { emit: 'event', level: 'warn' },
    { emit: 'event', level: 'error' },
  ],
});

prisma.$on('warn', (e) => logger.warn({ prismaTarget: e.target }, firstLine(e.message)));
prisma.$on('error', (e) => logger.error({ prismaTarget: e.target }, firstLine(e.message)));
