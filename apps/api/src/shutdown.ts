import type { Server, ServerResponse } from 'node:http';
import type { Logger } from './logger.js';
import { lifecycle } from './lifecycle.js';

/** OBS-37: how long in-flight requests get after a crash before the process exits. */
export const CRASH_GRACE_MS = 5_000;

type Signal = 'SIGTERM' | 'SIGINT';

export interface ShutdownOptions {
  server: Server;
  metricsServer?: Server;
  disconnect: () => Promise<unknown>;
  logger: Logger;
  drainMs: number;
  timeoutMs: number;
  crashGraceMs?: number;
  exit?: (code: number) => void;
  /** Source of signals and crash events; `process` in production. */
  events?: Pick<NodeJS.EventEmitter, 'on'>;
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

function stop(server: Server | undefined): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((err) => (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' ? reject(err) : resolve()));
    server.closeIdleConnections();
  });
}

/**
 * OBS-34 to OBS-37. server.ts only wires this up; tests drive it with their own event
 * emitter, `exit` and logger.
 */
export function manageShutdown(o: ShutdownOptions) {
  const exit = o.exit ?? ((code: number) => process.exit(code));
  const timers = o.timers ?? { setTimeout, clearTimeout };
  const events = o.events ?? process;
  const open = new Set<ServerResponse>();
  let state: 'running' | 'draining' | 'closing' | 'crashed' = 'running';
  let drainTimer: NodeJS.Timeout | undefined;
  let exited = false;

  const finish = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };
  const closeConnections = () => {
    for (const res of open) if (!res.headersSent) res.setHeader('Connection', 'close');
  };

  // Prepended so the header is set before the app can send a synchronous response.
  o.server.prependListener('request', (_req, res: ServerResponse) => {
    open.add(res);
    res.on('close', () => open.delete(res));
    if (state === 'closing' || state === 'crashed') res.setHeader('Connection', 'close');
  });

  const close = () => {
    if (state !== 'draining') return;
    state = 'closing';
    const deadline = timers.setTimeout(() => {
      o.logger.error({ openRequests: open.size, timeoutMs: o.timeoutMs }, 'shutdown timed out');
      finish(1);
    }, o.timeoutMs);
    const closed = stop(o.server);
    closeConnections();
    closed
      .then(() => {
        const stopped = stop(o.metricsServer);
        // An interrupted scrape is harmless; a kept-alive one would hold shutdown open.
        o.metricsServer?.closeAllConnections();
        return stopped;
      })
      .then(() => o.disconnect())
      .then(
        () => {
          timers.clearTimeout(deadline);
          o.logger.info('shutdown complete');
          finish(0);
        },
        (err) => {
          timers.clearTimeout(deadline);
          o.logger.error({ err }, 'shutdown failed');
          finish(1);
        },
      );
  };

  const onSignal = (signal: Signal) => {
    if (state !== 'running') {
      o.logger.error({ signal }, 'second signal during shutdown, exiting now');
      finish(1);
      return;
    }
    state = 'draining';
    lifecycle.shuttingDown = true;
    o.logger.info({ signal, drainMs: o.drainMs }, 'shutdown started');
    drainTimer = timers.setTimeout(close, o.drainMs);
  };

  const onCrash = (event: 'uncaughtException' | 'unhandledRejection') => (err: unknown) => {
    o.logger.fatal({ err }, event === 'uncaughtException' ? 'uncaught exception' : 'unhandled rejection');
    if (state === 'crashed') return;
    state = 'crashed';
    if (drainTimer) timers.clearTimeout(drainTimer);
    lifecycle.shuttingDown = true;
    lifecycle.crashed = true;
    // The listener stays open so new requests get a 503 body instead of a refused connection.
    const inFlight = [...open];
    closeConnections();
    o.server.closeIdleConnections();
    timers.setTimeout(() => {
      o.logger.error({ openRequests: inFlight.filter((r) => !r.writableEnded).length }, 'exiting after crash');
      finish(1);
    }, o.crashGraceMs ?? CRASH_GRACE_MS);
    void Promise.all(inFlight.map((res) => (res.closed ? null : new Promise((r) => res.on('close', r))))).then(() => finish(1));
  };

  for (const signal of ['SIGTERM', 'SIGINT'] as const) events.on(signal, () => onSignal(signal));
  events.on('uncaughtException', onCrash('uncaughtException'));
  events.on('unhandledRejection', onCrash('unhandledRejection'));

  return { openRequests: () => open.size };
}
