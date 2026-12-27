import 'reflect-metadata';
import { createApp } from './app.js';
import { config } from './config.js';
import { logger } from './utils/logger.js';
import { closeContainer, resolve, TOKENS } from './di/index.js';
import { initializeTasks, shutdownTasks } from './tasks/index.js';
import { EventBus, getEventBus, startEventSystem } from './events/index.js';
import { startRepositoryGRPCServer, startServiceGRPCServer } from './grpc/grpc-server.js';

/** The bus of the DI container: with database and Redis. */
function productionEventBus(): EventBus {
  if (!process.env.DATABASE_URL) {
    logger.error('DATABASE_URL is not set: events are not audited, deduplicated or shared with other instances');
    return getEventBus();
  }
  return resolve<EventBus>(TOKENS.EventBus);
}

async function main() {
  const app = createApp();

  // Initialize task system (if Redis configured)
  const tasksEnabled = await initializeTasks();
  if (tasksEnabled) {
    logger.info('Task system (background jobs, scheduled tasks) enabled');
  }

  // The audit log needs the database only; the other features start when Redis is configured
  await startEventSystem(productionEventBus());

  const httpServer = app.listen(config.port, config.host, () => {
    logger.info(`HTTP server started on ${config.host}:${config.port}`);
    logger.info(`Environment: ${config.nodeEnv}`);
    logger.info(`Deployment mode: ${config.deploymentMode}`);
    logger.info(`Deployment layer: ${config.deploymentLayer}`);
    logger.info(`Communication protocol: ${config.communicationProtocol}`);
  });

  // Start gRPC server for layered deployments. A layer that cannot open its gRPC port stops:
  // it would look healthy on HTTP, but the layer above could not reach it.
  const stopServer = () => process.exit(1);
  let grpcServer: ReturnType<typeof startRepositoryGRPCServer> | null = null;
  if (config.communicationProtocol === 'grpc' && config.deploymentMode === 'layered') {
    if (config.deploymentLayer === 'repository') {
      grpcServer = startRepositoryGRPCServer(config.grpcPort, stopServer);
    } else if (config.deploymentLayer === 'service') {
      grpcServer = startServiceGRPCServer(config.grpcPort, stopServer);
    }
  }

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down gracefully...`);

    grpcServer?.forceShutdown();

    httpServer.close(async () => {
      logger.info('HTTP server closed');

      // Shutdown tasks first (let jobs complete)
      await shutdownTasks();
      await getEventBus().close();

      await closeContainer();
      logger.info('DI Container closed');
      process.exit(0);
    });

    setTimeout(() => {
      logger.error('Force shutdown after timeout');
      process.exit(1);
    }, 30000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

try {
  await main();
} catch (error) {
  logger.error({ err: error }, 'Failed to start server');
  process.exit(1);
}
