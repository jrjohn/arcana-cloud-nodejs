/**
 * Audit Event Handler
 *
 * Logs all domain events to persistent storage via EventStore.
 * Also maintains in-memory fallback for testing without database/Redis.
 */

import { DomainEvent } from '../domain-events.js';
import { getEventBus } from '../event-bus.js';
import { addToInMemoryAuditLog } from './audit.queries.js';
import { redactSecrets } from '../../utils/redact.js';
import { logger } from '../../utils/logger.js';

/**
 * Register audit event handler
 * Primary audit logging is done by EventBus via EventStore when available.
 * This handler provides:
 * 1. Structured logging for external systems
 * 2. A recent-events view in the memory of every instance, also used without a database
 */
export function registerAuditHandler(): void {
  const eventBus = getEventBus();

  // Recent events of all instances
  eventBus.onAll(
    (event: DomainEvent) => {
      addToInMemoryAuditLog({
        id: `audit-${event.eventId}`,
        eventId: event.eventId,
        eventType: event.type,
        eventVersion: event.version,
        occurredAt: event.occurredAt,
        correlationId: event.correlationId,
        payload: redactSecrets(event.payload),
        processedAt: new Date()
      });
    },
    { priority: -10, scope: 'cluster' }
  );

  // Structured log for external systems (ELK, Datadog, etc.): one line per event, not per instance
  eventBus.onAll(
    (event: DomainEvent) => {
      logger.info({
        eventId: event.eventId,
        eventType: event.type,
        eventVersion: event.version,
        correlationId: event.correlationId,
        causationId: event.causationId,
        occurredAt: event.occurredAt
      }, 'Audit event');
    },
    { priority: -10 } // run after the other handlers
  );

  logger.info('Audit event handler registered');
}

// Re-export query functions that now use EventStore
export {
  queryAuditLog,
  getAuditStats,
  clearAuditLog
} from './audit.queries.js';
