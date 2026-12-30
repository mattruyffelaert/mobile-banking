import type { RequestHandler } from 'express';
import type { User } from '@prisma/client';
import { prisma } from '../db.js';
import { errors } from '../errors.js';
import { verifyToken } from './service.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

// AUTH-7, AUTH-8
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw errors.unauthorized();

  const payload = verifyToken(token);
  if (!payload) throw errors.unauthorized();

  const user = await prisma.user.findUnique({ where: { id: payload.sub } });
  if (!user || user.tokenVersion !== payload.ver) throw errors.unauthorized();

  req.user = user;
  next();
};
