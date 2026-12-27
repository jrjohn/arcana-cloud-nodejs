import 'reflect-metadata';
import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { config } from './config.js';
import { container } from './di/index.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { requestIdMiddleware, requestLoggerMiddleware, requestContextMiddleware } from './middleware/request.middleware.js';
import { apiRateLimiter } from './middleware/rate-limit.middleware.js';
import authController from './controllers/auth.controller.js';
import userController from './controllers/user.controller.js';
import eventController from './controllers/event.controller.js';
import publicController from './controllers/public.controller.js';
import healthController, { readiness } from './controllers/health.controller.js';
import openApiController from './controllers/openapi.controller.js';

export function createApp(): Express {
  const app = express();

  // Container is automatically initialized on import
  // Validate that container is ready
  if (!container) {
    throw new Error('DI Container failed to initialize');
  }

  app.use(helmet());
  app.use(cors({
    origin: config.corsOrigins,
    credentials: true
  }));

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(compression());

  app.use(requestIdMiddleware);
  app.use(requestLoggerMiddleware);
  app.use(requestContextMiddleware);

  // Before the rate limiter: probes come from one address, and a 429 would restart the container.
  app.use('/health', healthController);
  app.get('/ready', readiness);

  if (config.rateLimit.enabled) {
    app.use(apiRateLimiter);
  }


  app.use('/api/v1/auth', authController);
  app.use('/api/v1/users', userController);
  app.use('/api/v1/admin/events', eventController);
  app.use('/public', publicController);
  app.use('/api-docs', openApiController);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
