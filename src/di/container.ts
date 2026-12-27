/**
 * InversifyJS Dependency Injection Container
 *
 * Configures and exports the DI container with all application dependencies.
 * Supports multiple deployment modes: Monolithic, Layered, and Microservices.
 */

import 'reflect-metadata';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { TOKENS } from './tokens.js';

// Repositories
import { IUserRepository } from '../dao/user.repository.interface.js';
import { IOAuthTokenRepository } from '../dao/oauth-token.repository.interface.js';
import { UserRepositoryImpl } from '../dao/impl/user.repository.impl.js';
import { OAuthTokenRepositoryImpl } from '../dao/impl/oauth-token.repository.impl.js';

// Repositories (abstraction layer)
import { UserRepository } from '../repository/user.repository.js';
import { OAuthTokenRepository } from '../repository/oauth-token.repository.js';
import { UserRepositoryImpl as UserRepositoryAbstractImpl } from '../repository/impl/user.repository.impl.js';
import { OAuthTokenRepositoryImpl as OAuthTokenRepositoryAbstractImpl } from '../repository/impl/oauth-token.repository.impl.js';

// Services
import { IUserService } from '../services/user.service.interface.js';
import { IAuthService } from '../services/auth.service.interface.js';
import { UserServiceImpl } from '../services/impl/user.service.impl.js';
import { IEventAdminService } from '../services/event-admin.service.interface.js';
import { EventAdminServiceImpl } from '../services/impl/event-admin.service.impl.js';
import { IReadinessService } from '../services/readiness.service.interface.js';
import { ReadinessServiceImpl } from '../services/impl/readiness.service.impl.js';
import { AuthServiceImpl } from '../services/impl/auth.service.impl.js';

// Events
import { EventBus, setEventBusInstance } from '../events/event-bus.js';
import { EventStore } from '../events/event-store.js';

// Communication
import { ServiceCommunication, RepositoryCommunication, DeploymentMode, CommunicationProtocol } from '../communication/interfaces.js';
import { DirectServiceCommunicationImpl, DirectRepositoryCommunicationImpl } from '../communication/impl/direct.impl.js';
import { HTTPServiceCommunicationImpl, HTTPRepositoryCommunicationImpl } from '../communication/impl/http.impl.js';
import { GRPCServiceCommunicationImpl, GRPCRepositoryCommunicationImpl } from '../communication/impl/grpc.impl.js';

/**
 * Build a PrismaClient backed by the MariaDB driver adapter.
 *
 * Prisma 7 dropped the built-in query engine: a driver adapter is mandatory and
 * the connection URL no longer lives in schema.prisma (it moved to
 * prisma.config.ts for Migrate). The `mariadb` driver only accepts the
 * `mariadb://` URL scheme, while our deploy/test envs export `mysql://`, so the
 * scheme is rewritten before handing the URL to the adapter.
 */
function createPrismaClient(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set');
  }
  const adapter = new PrismaMariaDb(url.replace(/^mysql:\/\//, 'mariadb://'));
  return new PrismaClient({ adapter });
}

/**
 * Create and configure the DI container
 */
function createContainer(): Container {
  const container = new Container({ defaultScope: 'Singleton' });

  // Database - PrismaClient
  container.bind<PrismaClient>(TOKENS.PrismaClient).toDynamicValue(() => {
    return createPrismaClient();
  }).inSingletonScope();

  // DAOs — Prisma/ORM technical implementations
  container.bind<IUserRepository>(TOKENS.UserDao).to(UserRepositoryImpl).inSingletonScope();
  container.bind<IOAuthTokenRepository>(TOKENS.OAuthTokenDao).to(OAuthTokenRepositoryImpl).inSingletonScope();

  // Repositories — abstraction layer (depend on DAOs, called by Services)
  container.bind<UserRepository>(TOKENS.UserRepository).to(UserRepositoryAbstractImpl).inSingletonScope();
  container.bind<OAuthTokenRepository>(TOKENS.OAuthTokenRepository).to(OAuthTokenRepositoryAbstractImpl).inSingletonScope();

  // Services (depend on Repositories)
  container.bind<IUserService>(TOKENS.UserService).to(UserServiceImpl).inSingletonScope();
  container.bind<IAuthService>(TOKENS.AuthService).to(AuthServiceImpl).inSingletonScope();
  container.bind<IEventAdminService>(TOKENS.EventAdminService).to(EventAdminServiceImpl).inSingletonScope();
  container.bind<IReadinessService>(TOKENS.ReadinessService).to(ReadinessServiceImpl).inSingletonScope();

  bindEvents(container);

  // Communication Layer - Dynamic binding based on deployment mode
  bindCommunicationLayer(container);

  return container;
}

/**
 * Bind the event system: one EventBus with one EventStore per process.
 * Resolving the bus also makes it the instance that getEventBus() returns.
 */
function bindEvents(container: Container): void {
  container.bind<EventStore>(TOKENS.EventStore).toDynamicValue((context) => {
    return new EventStore(context.get<PrismaClient>(TOKENS.PrismaClient));
  }).inSingletonScope();

  container.bind<EventBus>(TOKENS.EventBus).toDynamicValue((context) => {
    const prisma = context.get<PrismaClient>(TOKENS.PrismaClient);
    const eventBus = new EventBus(prisma, {}, context.get<EventStore>(TOKENS.EventStore));
    setEventBusInstance(eventBus);
    return eventBus;
  }).inSingletonScope();
}

/**
 * Bind communication layer based on deployment mode and protocol
 */
function bindCommunicationLayer(container: Container): void {
  const mode = (process.env.DEPLOYMENT_MODE as DeploymentMode) || DeploymentMode.MONOLITHIC;
  const protocol = (process.env.COMMUNICATION_PROTOCOL as CommunicationProtocol) || CommunicationProtocol.GRPC;
  const layer = process.env.DEPLOYMENT_LAYER || 'monolithic';

  // Service Communication
  // Monolithic and service layers handle requests directly (they ARE the service)
  if (mode === DeploymentMode.MONOLITHIC || layer === 'service') {
    container.bind<ServiceCommunication>(TOKENS.ServiceCommunication).to(DirectServiceCommunicationImpl).inSingletonScope();
  } else if (protocol === CommunicationProtocol.HTTP) {
    container.bind<ServiceCommunication>(TOKENS.ServiceCommunication).toDynamicValue(() => {
      const urls = process.env.SERVICE_URLS?.split(',') || ['http://localhost:5001'];
      return new HTTPServiceCommunicationImpl(urls);
    }).inSingletonScope();
  } else {
    container.bind<ServiceCommunication>(TOKENS.ServiceCommunication).toDynamicValue(() => {
      const urls = process.env.SERVICE_URLS?.split(',') || ['localhost:50051'];
      return new GRPCServiceCommunicationImpl(urls);
    }).inSingletonScope();
  }

  // Repository Communication
  if (mode === DeploymentMode.MONOLITHIC || layer === 'repository') {
    container.bind<RepositoryCommunication>(TOKENS.RepositoryCommunication).to(DirectRepositoryCommunicationImpl).inSingletonScope();
  } else if (protocol === CommunicationProtocol.HTTP) {
    container.bind<RepositoryCommunication>(TOKENS.RepositoryCommunication).toDynamicValue(() => {
      const urls = process.env.REPOSITORY_URLS?.split(',') || ['http://localhost:5002'];
      return new HTTPRepositoryCommunicationImpl(urls);
    }).inSingletonScope();
  } else {
    container.bind<RepositoryCommunication>(TOKENS.RepositoryCommunication).toDynamicValue(() => {
      const urls = process.env.REPOSITORY_URLS?.split(',') || ['localhost:50052'];
      return new GRPCRepositoryCommunicationImpl(urls);
    }).inSingletonScope();
  }
}

// Create the singleton container instance
export const container = createContainer();

/**
 * Get a dependency from the container (type-safe)
 */
export function resolve<T>(token: symbol): T {
  return container.get<T>(token);
}

/**
 * Close all resources managed by the container
 */
export async function closeContainer(): Promise<void> {
  if (container.isBound(TOKENS.PrismaClient)) {
    const prisma = container.get<PrismaClient>(TOKENS.PrismaClient);
    await prisma.$disconnect();
  }
}

/**
 * Reset the container (useful for testing)
 */
export function resetContainer(): Container {
  container.unbindAll();
  bindCommunicationLayer(container);

  // Re-bind core dependencies
  container.bind<PrismaClient>(TOKENS.PrismaClient).toDynamicValue(() => {
    return createPrismaClient();
  }).inSingletonScope();

  container.bind<IUserRepository>(TOKENS.UserDao).to(UserRepositoryImpl).inSingletonScope();
  container.bind<IOAuthTokenRepository>(TOKENS.OAuthTokenDao).to(OAuthTokenRepositoryImpl).inSingletonScope();
  container.bind<UserRepository>(TOKENS.UserRepository).to(UserRepositoryAbstractImpl).inSingletonScope();
  container.bind<OAuthTokenRepository>(TOKENS.OAuthTokenRepository).to(OAuthTokenRepositoryAbstractImpl).inSingletonScope();
  container.bind<IUserService>(TOKENS.UserService).to(UserServiceImpl).inSingletonScope();
  container.bind<IAuthService>(TOKENS.AuthService).to(AuthServiceImpl).inSingletonScope();
  container.bind<IEventAdminService>(TOKENS.EventAdminService).to(EventAdminServiceImpl).inSingletonScope();
  container.bind<IReadinessService>(TOKENS.ReadinessService).to(ReadinessServiceImpl).inSingletonScope();
  bindEvents(container);

  return container;
}
