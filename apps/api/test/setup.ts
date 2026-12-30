import { afterAll, beforeEach } from 'vitest';
import { prisma } from '../src/db.js';

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Transaction", "Account", "User" CASCADE');
});

afterAll(async () => {
  await prisma.$disconnect();
});
