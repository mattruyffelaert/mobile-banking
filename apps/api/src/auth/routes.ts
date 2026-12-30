import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { randomInt } from 'node:crypto';
import { prisma } from '../db.js';
import { errors } from '../errors.js';
import { loginBody, registerBody } from '../schemas.js';
import { checkPasswordWithLockout, hashPassword, publicUser, signToken } from './service.js';

export const authRouter = Router();

export function newAccountNumber(): string {
  return Array.from({ length: 10 }, () => randomInt(0, 10)).join('');
}

// AUTH-1, AUTH-2, AUTH-3
authRouter.post('/register', async (req, res) => {
  const body = registerBody.parse(req.body);
  const passwordHash = await hashPassword(body.password);
  try {
    const user = await prisma.user.create({
      data: {
        email: body.email,
        passwordHash,
        displayName: body.displayName ?? body.email.split('@')[0]!,
        accounts: { create: { number: newAccountNumber(), type: 'CHECKING' } },
      },
    });
    res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.emailTaken();
    throw e;
  }
});

// AUTH-4, AUTH-5, AUTH-6
authRouter.post('/login', async (req, res) => {
  const body = loginBody.parse(req.body);
  const found = await prisma.user.findUnique({ where: { email: body.email } });
  const user = await checkPasswordWithLockout(found, body.password);
  res.json({ token: signToken(user), user: publicUser(user) });
});
