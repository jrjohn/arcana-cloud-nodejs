/**
 * Events Module
 *
 * Event-driven architecture implementation with:
 * - Domain events for decoupled communication
 * - Sync handlers for immediate processing
 * - Async handlers for background processing via BullMQ
 * - Event middleware for cross-cutting concerns
 * - Persistent audit logging (database)
 * - Redis-backed idempotency and metrics
 * - Redis pub/sub for multi-instance coordination
 * - Zod schema validation
 * - InversifyJS DI integration
 */

// Domain events
export {
  type DomainEvent,
  EventType,
  type EventMetadata,
  Events,
  createEvent,
  EventValidationError,
  EVENT_VERSIONS,
  EVENT_SCHEMAS,
  // Zod schemas
  UserRegisteredSchema,
  UserLoggedInSchema,
  UserLoggedOutSchema,
  PasswordChangedSchema,
  UserStatusChangedSchema,
  TokenRevokedSchema,
  AllTokensRevokedSchema,
  RateLimitExceededSchema,
  SecurityAlertSchema,
  // User event payloads
  type UserRegisteredPayload,
  type UserLoggedInPayload,
  type UserLoggedOutPayload,
  type UserUpdatedPayload,
  type UserDeletedPayload,
  type UserVerifiedPayload,
  type UserStatusChangedPayload,
  type PasswordChangedPayload,
  type PasswordResetRequestedPayload,
  // Token event payloads
  type TokenCreatedPayload,
  type TokenRevokedPayload,
  type TokenRefreshedPayload,
  type AllTokensRevokedPayload,
  // System event payloads
  type RateLimitExceededPayload,
  type SecurityAlertPayload
} from './domain-events.js';

// Event bus
export {
  EventBus,
  type EventBusConfig,
  type EventMiddleware,
  type EventQueueStatus,
  type HandlerOptions,
  type HandlerScope,
  type SyncEventHandler,
  type AsyncEventHandler,
  getEventBus,
  initializeEventBus,
  resetEventBus,
  setEventBusInstance
} from './event-bus.js';

// Event store
export {
  EventStore,
  type EventStoreConfig,
  type SecurityMetrics,
  getEventStore,
  resetEventStore
} from './event-store.js';

// Event handlers
export {
  registerAllHandlers,
  registerUserHandlers,
  registerSecurityHandlers,
  registerAuditHandler,
  // Metrics and queries (sync for backward compatibility)
  getSecurityMetrics,
  clearSecurityMetrics,
  queryAuditLog,
  getAuditStats,
  clearAuditLog,
  // Async versions
  getSecurityMetricsAsync,
  clearSecurityMetricsAsync,
  queryAuditLogAsync,
  getAuditStatsAsync
} from './handlers/index.js';

// Convenience function to initialize the entire event system
import { PrismaClient } from '@prisma/client';
import { EventBus, EventBusConfig, getEventBus, setEventBusInstance } from './event-bus.js';
import { registerAllHandlers } from './handlers/index.js';
import { logger } from '../utils/logger.js';

/**
 * Start the event system on the given bus. The server passes the bus of the DI container,
 * which has the database and Redis (see src/index.ts).
 * Handlers come first: the queue worker may find events that wait since the last shutdown.
 */
export async function startEventSystem(eventBus: EventBus): Promise<void> {
  setEventBusInstance(eventBus);
  registerAllHandlers();
  await eventBus.initialize();
  logger.info(eventBus.getFeatures(), 'Event system initialized');
}

/**
 * Create a new bus and start the event system on it. Without `prisma` the bus works in this
 * process only: no idempotency, audit log, metrics in Redis or multi-instance sync.
 */
export async function initializeEventSystem(
  config?: Partial<EventBusConfig>,
  prisma?: PrismaClient
): Promise<void> {
  await getEventBus().close();
  await startEventSystem(new EventBus(prisma, config));
}
