import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './db.js';
import { logger } from './logger.js';
import { createMetricsApp } from './metrics.js';

const server = createApp().listen(config.port, () => {
  logger.info({ port: config.port }, 'MobileBank API listening');
});
// OBS-16: metrics on their own port, never on the public API port.
const metricsServer = createMetricsApp().listen(config.metricsPort, () => {
  logger.info({ port: config.metricsPort }, 'Metrics listening');
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    metricsServer.close();
    server.close(() => void prisma.$disconnect().then(() => process.exit(0)));
  });
}
