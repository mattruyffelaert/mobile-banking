import { z } from 'zod';
import { config } from './config.js';

// AUTH-2: stored lowercase
export const email = z.string().trim().toLowerCase().email().max(254);

// AUTH-3
export const password = z
  .string()
  .min(8, 'must be at least 8 characters')
  .max(128, 'must be at most 128 characters')
  .regex(/[A-Za-z]/, 'must contain a letter')
  .regex(/\d/, 'must contain a digit');

export const displayName = z.string().trim().min(1).max(50); // SET-6

export const registerBody = z.object({ email, password, displayName: displayName.optional() });
export const loginBody = z.object({ email, password: z.string().min(1).max(128) });
export const changeEmailBody = z.object({ newEmail: email, currentPassword: z.string().min(1).max(128) });
export const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(128), newPassword: password });
export const profileBody = z.object({ displayName });

// TXN-4
export const moneyBody = z.object({
  amountCents: z.number().int('must be an integer number of cents').min(1).max(config.maxAmountCents),
  description: z.string().trim().max(140).optional(),
});

export const idempotencyKey = z.string().min(1).max(100).optional();
