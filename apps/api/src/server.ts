import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { logger } from './logger.js';
import { createMetricsApp } from './metrics.js';
import { manageShutdown } from './shutdown.js';

const server = createApp().listen(config.port, () => {
  logger.info({ port: config.port }, 'MobileBank API listening');
});
// OBS-16: metrics on their own port, never on the public API port.
const metricsServer = createMetricsApp().listen(config.metricsPort, () => {
  logger.info({ port: config.metricsPort }, 'Metrics listening');
});

// OBS-34 to OBS-37
manageShutdown({
  server,
  metricsServer,
  disconnect: () => prisma.$disconnect(),
  logger,
  drainMs: config.shutdown.drainMs,
  timeoutMs: config.shutdown.timeoutMs,
});
