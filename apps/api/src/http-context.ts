import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { requestContext, type Logger } from './logger.js';

const WELL_FORMED_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;
const HEALTH_ROUTES = new Set(['/livez', '/readyz', '/health']);
export const UNMATCHED = 'unmatched';

declare module 'express-serve-static-core' {
  interface Locals {
    reqId?: string;
    log?: Logger;
    route?: string;
    mountPath?: string;
    errorCode?: string;
  }
}

/**
 * Mounts a router and records its registered path. `req.baseUrl` can't be used for the
 * route template: routing is case-insensitive and baseUrl keeps the caller's spelling
 * (`/AUTH/login`), which would break OBS-5 and let clients create metric series.
 */
export function mount(app: Router, path: string, router: Router) {
  app.use(
    path,
    (_req: Request, res: Response, next: NextFunction) => {
      res.locals.mountPath = path;
      next();
    },
    router,
    (_req: Request, res: Response, next: NextFunction) => {
      res.locals.mountPath = undefined;
      next();
    },
  );
}

/**
 * OBS-5: Express assigns `req.route` when a route matches. By the time the error handler or
 * 'finish' runs, the mount is no longer known, so the full template is captured then.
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
        const prefix = res.locals.mountPath ?? '';
        res.locals.route = route.path === '/' && prefix ? prefix : `${prefix}${route.path}`;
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

export interface CompletedRequest {
  method: string;
  route: string;
  status: number;
  seconds: number;
  aborted: boolean;
  errorCode?: string;
  replayed: boolean;
}

/** OBS-1 (request ID), OBS-4 (one `request completed` line per request), OBS-7 (context). */
export function requestLogging(logger: Logger, onComplete?: (r: CompletedRequest) => void): RequestHandler {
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
      const elapsedNs = Number(process.hrtime.bigint() - started);
      const durationMs = Math.round(elapsedNs / 1e5) / 10;
      const userId = req.user?.id;
      requestContext.run({ reqId, logger }, () =>
        logger[levelFor(route, status)](
          { method: req.method, route, status, durationMs, ...(userId ? { userId } : {}), ...(aborted ? { aborted: true } : {}) },
          'request completed',
        ),
      );
      onComplete?.({
        method: req.method,
        route,
        status,
        seconds: elapsedNs / 1e9,
        aborted,
        errorCode: res.locals.errorCode,
        replayed: res.getHeader('Idempotent-Replayed') === 'true',
      });
    };
    res.on('finish', () => complete(false));
    res.on('close', () => complete(!res.writableFinished));

    requestContext.run({ reqId, logger }, next);
  };
}
