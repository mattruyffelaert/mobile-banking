import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { requestContext, type Logger } from './logger.js';

const WELL_FORMED_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const HEALTH_ROUTES = new Set(['/livez', '/readyz', '/health']);
export const UNMATCHED = 'unmatched';

declare module 'express-serve-static-core' {
  interface Locals {
    reqId?: string;
    log?: Logger;
    route?: string;
  }
}

/**
 * OBS-5: Express assigns `req.route` when a route matches, while `req.baseUrl` still holds
 * the mount path. Both are reset by the time the error handler or 'finish' runs, so the
 * full template is captured at assignment time.
 */
function captureRouteTemplate(req: Request, res: Response) {
  let current: unknown = undefined;
  Object.defineProperty(req, 'route', {
    configurable: true,
    enumerable: true,
    get: () => current,
    set(route: { path?: unknown } | undefined) {
      current = route;
      if (route && typeof route.path === 'string') {
        res.locals.route = route.path === '/' && req.baseUrl ? req.baseUrl : `${req.baseUrl}${route.path}`;
      }
    },
  });
}

export const routeOf = (res: Response) => res.locals.route ?? UNMATCHED;

function levelFor(route: string, status: number): 'debug' | 'info' | 'warn' | 'error' {
  if (HEALTH_ROUTES.has(route)) return status === 200 ? 'debug' : 'warn'; // OBS-6
  if (status >= 500) return 'error';
  if (status >= 400) return 'warn';
  return 'info';
}

/** OBS-1 (request ID), OBS-4 (one `request completed` line per request), OBS-7 (context). */
export function requestLogging(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get('X-Request-Id');
    const reqId = incoming && WELL_FORMED_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', reqId);
    res.locals.reqId = reqId;
    res.locals.log = logger;
    captureRouteTemplate(req, res);

    const started = process.hrtime.bigint();
    let logged = false;
    const complete = (aborted: boolean) => {
      if (logged) return;
      logged = true;
      const status = aborted ? 499 : res.statusCode;
      const route = routeOf(res);
      const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
      const userId = req.user?.id;
      requestContext.run({ reqId }, () =>
        logger[levelFor(route, status)](
          { method: req.method, route, status, durationMs, ...(userId ? { userId } : {}), ...(aborted ? { aborted: true } : {}) },
          'request completed',
        ),
      );
    };
    res.on('finish', () => complete(false));
    res.on('close', () => complete(!res.writableFinished));

    requestContext.run({ reqId }, next);
  };
}
