import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { errors } from '../errors.js';
import { requireAuth } from '../auth/middleware.js';
import { checkPasswordWithLockout, hashPassword, publicUser, signToken } from '../auth/service.js';
import { routerRateLimit, type RateLimitOptions } from '../rate-limit.js';
import { changeEmailBody, changePasswordBody, profileBody } from '../schemas.js';

/** Built per app so each createApp() has its own limiter state (RL-4). */
export function createMeRouter(options: RateLimitOptions = {}, defaults = config.apiRateLimit) {
  const meRouter = Router();
  // RL-2, RL-3: before requireAuth, so an over-limit request never verifies a token, reads data or runs bcrypt.
  meRouter.use(rateLimit(routerRateLimit('/me', { ...defaults.me, ...options.me }, options.now)));
  meRouter.use(requireAuth);

  // AUTH-9
  meRouter.get('/', (req, res) => {
    res.json({ user: publicUser(req.user!) });
  });

  // SET-1, SET-2, SET-4
  meRouter.patch('/email', async (req, res) => {
    const body = changeEmailBody.parse(req.body);
    await checkPasswordWithLockout(req.user!, body.currentPassword);
    try {
      const user = await prisma.user.update({ where: { id: req.user!.id }, data: { email: body.newEmail } });
      res.json({ user: publicUser(user) });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw errors.emailTaken();
      throw e;
    }
  });

  // SET-3, SET-4, SET-5
  meRouter.patch('/password', async (req, res) => {
    const body = changePasswordBody.parse(req.body);
    const user = await checkPasswordWithLockout(req.user!, body.currentPassword);
    if (await bcrypt.compare(body.newPassword, user.passwordHash)) {
      throw errors.validation('newPassword: must differ from the current password');
    }
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(body.newPassword),
        passwordChangedAt: new Date(),
        tokenVersion: { increment: 1 },
      },
    });
    res.json({ token: signToken(updated), user: publicUser(updated) });
  });

  // SET-6
  meRouter.patch('/profile', async (req, res) => {
    const body = profileBody.parse(req.body);
    const user = await prisma.user.update({ where: { id: req.user!.id }, data: { displayName: body.displayName } });
    res.json({ user: publicUser(user) });
  });

  return meRouter;
}
