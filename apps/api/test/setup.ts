import { afterAll, afterEach, beforeEach } from 'vitest';
import { prisma } from '../src/db.js';
import { takeViolations } from './contract.js';

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "Transaction", "Account", "User" CASCADE');
  takeViolations();
});

// Any response that broke specs/api/openapi.yaml fails the test that produced it.
afterEach(() => {
  const violations = [...new Set(takeViolations())];
  if (violations.length) {
    throw new Error(`Response does not match specs/api/openapi.yaml:\n- ${violations.join('\n- ')}`);
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});
