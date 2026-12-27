/**
 * Event Bus - Central event dispatcher with sync and async support
 *
 * Features:
 * - Synchronous event handlers (in-process)
 * - Asynchronous event handlers (via BullMQ)
 * - Idempotency via an atomic claim in Redis
 * - Event persistence via database, retried through a queue while the database is away
 * - Redis pub/sub for multi-instance coordination
 * - Event filtering and middleware
 * - DI-integrated with InversifyJS
 */

import { injectable, inject, optional } from 'inversify';
import { Job } from 'bullmq';
import { PrismaClient } from '@prisma/client';
import { DomainEvent, EventType } from './domain-events.js';
import { EventStore } from './event-store.js';
import { createQueue, createWorker, addJob, queues } from '../tasks/queue.js';
import { logger } from '../utils/logger.js';
import { redactSecrets } from '../utils/redact.js';
import { TIMED_OUT, waitAtMost } from '../utils/helpers.js';
import { TOKENS } from '../di/tokens.js';

// Event handler types
export type SyncEventHandler<T = unknown> = (event: DomainEvent<T>) => void | Promise<void>;
export type AsyncEventHandler<T = unknown> = (event: DomainEvent<T>) => Promise<void>;

/**
 * Where a sync handler runs:
 * - `origin` (default): once, in the instance that published the event
 * - `cluster`: in every instance, for state each process keeps for itself (caches, in-memory views)
 * Async handlers always run once, in whichever instance takes the job.
 */
export type HandlerScope = 'origin' | 'cluster';

export interface HandlerOptions {
  async?: boolean;
  priority?: number;
  scope?: HandlerScope;
}

export interface EventQueueStatus {
  pendingEvents: number;
  deadLetterEvents: number;
  failedAuditWrites: number;
}

/** A request must not hang while Redis is away; the queued command is sent when it is back. */
const ENQUEUE_WAIT_MS = 2000;
/** Exponential from 1 s: the last retry comes about 17 minutes after the first failure. */
const AUDIT_ATTEMPTS = 11;

// Handler registration
interface HandlerRegistration<T = unknown> {
  handler: SyncEventHandler<T> | AsyncEventHandler<T>;
  async: boolean;
  priority: number;
  scope: HandlerScope;
}

// Event bus configuration
export interface EventBusConfig {
  enableAsync: boolean;
  enableIdempotency: boolean;
  enablePubSub: boolean;
  enableAuditLog: boolean;
  asyncQueueName: string;
  deadLetterQueueName: string;
  maxRetries: number;
  retryDelay: number;
}

const defaultConfig: EventBusConfig = {
  enableAsync: true,
  enableIdempotency: true,
  enablePubSub: true,
  enableAuditLog: true,
  asyncQueueName: 'events',
  deadLetterQueueName: 'events-dlq',
  maxRetries: 3,
  retryDelay: 1000
};

// Event middleware
export type EventMiddleware = (
  event: DomainEvent,
  next: () => Promise<void>
) => Promise<void>;

@injectable()
export class EventBus {
  private readonly handlers: Map<string, HandlerRegistration[]> = new Map();
  private readonly globalHandlers: HandlerRegistration[] = [];
  private readonly middleware: EventMiddleware[] = [];
  private config: EventBusConfig;
  private initialized = false;
  private eventStore: EventStore | null = null;

  constructor(
    @inject(TOKENS.PrismaClient) @optional() private readonly prisma?: PrismaClient,
    config: Partial<EventBusConfig> = {},
    private readonly injectedStore?: EventStore
  ) {
    this.config = { ...defaultConfig, ...config };
  }

  /**
   * Set configuration (for non-DI usage)
   */
  configure(config: Partial<EventBusConfig>): this {
    this.config = { ...this.config, ...config };
    return this;
  }

  /**
   * Initialize the event bus with BullMQ queues and EventStore
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    // Initialize EventStore if Prisma is available
    if (this.prisma) {
      this.eventStore = this.injectedStore ?? new EventStore(this.prisma);

      // Subscribe to Redis pub/sub for multi-instance sync
      if (this.config.enablePubSub) {
        await this.eventStore.subscribeToChannel((event) => {
          // The publishing instance did the audit, the counting and the queueing
          this.runSyncHandlers(event, h => h.scope === 'cluster').catch((err) => {
            logger.error({ err }, 'Failed to process pub/sub event');
          });
        });
      }
    }

    if (this.config.enableAsync) {
      try {
        // Create event queue
        createQueue({
          name: this.config.asyncQueueName,
          defaultJobOptions: {
            attempts: this.config.maxRetries,
            backoff: { type: 'exponential', delay: this.config.retryDelay },
            removeOnComplete: 100,
            removeOnFail: 50
          }
        });

        // Create dead letter queue
        createQueue({
          name: this.config.deadLetterQueueName,
          defaultJobOptions: {
            removeOnComplete: false,
            removeOnFail: false
          }
        });

        this.startAuditRetries();

        // Create worker for async events
        createWorker<DomainEvent>(
          this.config.asyncQueueName,
          async (job: Job<DomainEvent>) => this.processAsyncEvent(job),
          { concurrency: 5 }
        );

        logger.info({ queue: this.config.asyncQueueName }, 'Event bus initialized with async support');
      } catch (error) {
        logger.warn({ err: error }, 'Async event processing not available (Redis required)');
        this.config.enableAsync = false;
      }
    }

    this.initialized = true;
  }

  /**
   * Register middleware
   */
  use(middleware: EventMiddleware): this {
    this.middleware.push(middleware);
    return this;
  }

  /**
   * Subscribe to a specific event type
   */
  on<T>(
    eventType: EventType | string,
    handler: SyncEventHandler<T>,
    options: HandlerOptions = {}
  ): this {
    const registration: HandlerRegistration<T> = {
      handler,
      async: options.async ?? false,
      priority: options.priority ?? 0,
      scope: options.scope ?? 'origin'
    };

    const handlers = this.handlers.get(eventType) || [];
    handlers.push(registration as HandlerRegistration);
    handlers.sort((a, b) => b.priority - a.priority);
    this.handlers.set(eventType, handlers);

    logger.debug({ async: registration.async, priority: registration.priority }, `Registered handler for event: ${eventType}`);

    return this;
  }

  /**
   * Subscribe to all events
   */
  onAll<T>(
    handler: SyncEventHandler<T>,
    options: HandlerOptions = {}
  ): this {
    const registration: HandlerRegistration<T> = {
      handler,
      async: options.async ?? false,
      priority: options.priority ?? 0,
      scope: options.scope ?? 'origin'
    };

    this.globalHandlers.push(registration as HandlerRegistration);
    this.globalHandlers.sort((a, b) => b.priority - a.priority);

    return this;
  }

  /**
   * Unsubscribe from an event
   */
  off(eventType: EventType | string, handler: SyncEventHandler): this {
    const handlers = this.handlers.get(eventType);
    if (handlers) {
      const index = handlers.findIndex(h => h.handler === handler);
      if (index !== -1) {
        handlers.splice(index, 1);
      }
    }
    return this;
  }

  /**
   * Publish an event
   */
  async publish<T>(event: DomainEvent<T>): Promise<void> {
    logger.debug({ eventId: event.eventId, version: event.version, correlationId: event.correlationId }, `Publishing event: ${event.type}`);

    const claimed = this.config.enableIdempotency && this.eventStore !== null;
    if (claimed && !(await this.eventStore!.claimEvent(event.eventId))) {
      logger.debug(`Event already processed, skipping: ${event.eventId}`);
      return;
    }

    try {
      await this.executeMiddleware(event, () => this.dispatch(event));
    } catch (error) {
      if (claimed) await this.eventStore?.releaseEvent(event.eventId);
      throw error;
    }
  }

  /**
   * Everything that happens once per event, in the publishing instance
   */
  private async dispatch(event: DomainEvent): Promise<void> {
    if (this.config.enableAuditLog && this.eventStore && !(await this.eventStore.saveAuditLog(event))) {
      await this.queueAuditRetry(event);
    }

    // Publish to Redis pub/sub for other instances
    if (this.config.enablePubSub && this.eventStore) {
      await this.eventStore.publishToChannel(event);
    }

    // Process handlers
    await this.processLocalHandlers(event);
  }

  /**
   * Process handlers for an event
   */
  private async processLocalHandlers<T>(event: DomainEvent<T>): Promise<void> {
    await this.runSyncHandlers(event);

    // Queue async handlers
    if (this.handlersFor(event.type).some(h => h.async) && this.config.enableAsync) {
      await this.queueAsyncEvent(event);
    }
  }

  private handlersFor(eventType: string): HandlerRegistration[] {
    return [...(this.handlers.get(eventType) || []), ...this.globalHandlers];
  }

  private async runSyncHandlers(
    event: DomainEvent,
    include: (registration: HandlerRegistration) => boolean = () => true
  ): Promise<void> {
    const syncHandlers = this.handlersFor(event.type).filter(h => !h.async && include(h));
    for (const registration of syncHandlers) {
      try {
        await registration.handler(event);
      } catch (error) {
        logger.error({ err: error }, `Sync handler failed for event: ${event.type}`);
      }
    }
  }

  /**
   * Publish multiple events
   */
  async publishAll<T>(events: DomainEvent<T>[]): Promise<void> {
    await Promise.all(events.map(event => this.publish(event)));
  }

  private get auditQueueName(): string {
    return `${this.config.asyncQueueName}-audit`;
  }

  /**
   * Queue and worker for audit entries that could not be written at once
   */
  private startAuditRetries(): void {
    if (!this.eventStore || !this.config.enableAuditLog) return;

    createQueue({
      name: this.auditQueueName,
      defaultJobOptions: {
        attempts: AUDIT_ATTEMPTS,
        backoff: { type: 'exponential', delay: this.config.retryDelay },
        removeOnComplete: true,
        removeOnFail: false // kept until an administrator replays them
      }
    });
    createWorker<DomainEvent>(this.auditQueueName, async (job: Job<DomainEvent>) => {
      const event = { ...job.data, occurredAt: new Date(job.data.occurredAt) };
      if (!(await this.eventStore?.saveAuditLog(event))) {
        throw new Error(`Audit entry not written: ${event.eventId}`);
      }
    });
  }

  private async queueAuditRetry(event: DomainEvent): Promise<void> {
    if (!queues.has(this.auditQueueName)) {
      logger.error({ eventId: event.eventId, eventType: event.type }, 'Audit entry lost: no queue to retry it (Redis required)');
      return;
    }
    await this.enqueue(
      this.auditQueueName,
      event.type,
      { ...event, payload: redactSecrets(event.payload) },
      { jobId: `audit-${event.eventId}` }
    );
  }

  private async enqueue(
    queueName: string,
    jobName: string,
    data: DomainEvent,
    options: { priority?: number; jobId: string }
  ): Promise<void> {
    // The request that raised the event has already done its work: it must not fail because of the queue
    const added = addJob(queueName, jobName, data, options).catch((err: Error) => {
      logger.error({ err, queue: queueName, eventId: data.eventId }, 'Event could not be queued');
    });
    if (await waitAtMost(added, ENQUEUE_WAIT_MS) === TIMED_OUT) {
      logger.warn({ queue: queueName, eventId: data.eventId }, 'Redis not reachable: event is queued when it is back');
    }
  }

  /**
   * Queue event for async processing
   */
  private async queueAsyncEvent<T>(event: DomainEvent<T>): Promise<void> {
    if (!queues.has(this.config.asyncQueueName)) {
      logger.warn('Event queue not initialized, processing synchronously');
      return;
    }

    await this.enqueue(this.config.asyncQueueName, event.type, event, {
      priority: this.getEventPriority(event.type),
      jobId: `event-${event.eventId}` // Prevent duplicate jobs
    });

    logger.debug({ eventId: event.eventId }, `Queued async event: ${event.type}`);
  }

  /**
   * Process async event from queue
   */
  private async processAsyncEvent(job: Job<DomainEvent>): Promise<void> {
    const event = job.data;

    // Reconstitute Date object
    (event as any).occurredAt = new Date(event.occurredAt);

    logger.info({ jobId: job.id, eventId: event.eventId, attempt: job.attemptsMade + 1 }, `Processing async event: ${event.type}`);

    const asyncHandlers = this.handlersFor(event.type).filter(h => h.async);

    const errors: Error[] = [];

    for (const registration of asyncHandlers) {
      try {
        await registration.handler(event);
      } catch (error) {
        errors.push(error as Error);
        logger.error({ err: error }, `Async handler failed for event: ${event.type}`);
      }
    }

    // If all handlers failed, retry; after the last attempt keep the event in the dead letter queue
    if (errors.length === asyncHandlers.length && errors.length > 0) {
      if (job.attemptsMade + 1 >= (job.opts?.attempts ?? 1)) {
        await this.moveToDeadLetter(event, errors);
      }
      throw errors[0]; // Trigger retry
    }
  }

  /**
   * Move failed event to dead letter queue
   */
  private async moveToDeadLetter(event: DomainEvent, errors: Error[]): Promise<void> {
    if (!queues.has(this.config.deadLetterQueueName)) return;

    await addJob(
      this.config.deadLetterQueueName,
      'failed-event',
      {
        event,
        errors: errors.map(e => ({ message: e.message, stack: e.stack })),
        failedAt: new Date()
      }
    );

    logger.warn({ eventId: event.eventId }, `Event moved to dead letter queue: ${event.type}`);
  }

  /**
   * Execute middleware chain
   */
  private async executeMiddleware(
    event: DomainEvent,
    finalHandler: () => Promise<void>
  ): Promise<void> {
    if (this.middleware.length === 0) {
      await finalHandler();
      return;
    }

    let index = 0;
    const next = async (): Promise<void> => {
      index++;
      if (index < this.middleware.length) {
        await this.middleware[index](event, next);
      } else {
        await finalHandler();
      }
    };

    await this.middleware[0](event, next);
  }

  /**
   * Get priority for event type (higher = more important)
   */
  private getEventPriority(eventType: string): number {
    const priorities: Record<string, number> = {
      [EventType.SECURITY_ALERT]: 10,
      [EventType.USER_REGISTERED]: 8,
      [EventType.PASSWORD_CHANGED]: 8,
      [EventType.USER_LOGGED_IN]: 5,
      [EventType.USER_UPDATED]: 3,
      [EventType.TOKEN_CREATED]: 2
    };
    return priorities[eventType] ?? 1;
  }

  /**
   * Get the event store instance
   */
  getEventStore(): EventStore | null {
    return this.eventStore;
  }

  /**
   * Get pending event count
   */
  async getPendingCount(): Promise<number> {
    const queue = queues.get(this.config.asyncQueueName);
    if (!queue) return 0;
    return queue.getWaitingCount();
  }

  /**
   * Get failed event count
   */
  async getFailedCount(): Promise<number> {
    const queue = queues.get(this.config.asyncQueueName);
    if (!queue) return 0;
    return queue.getFailedCount();
  }

  /**
   * Features that are really in use, for the start-up log
   */
  getFeatures(): Record<'idempotency' | 'pubSub' | 'auditLog' | 'async', boolean> {
    const stored = this.eventStore !== null;
    return {
      idempotency: stored && this.config.enableIdempotency,
      pubSub: stored && this.config.enablePubSub && this.eventStore?.hasRedis() === true,
      auditLog: stored && this.config.enableAuditLog,
      async: this.config.enableAsync
    };
  }

  /**
   * True when the Redis-backed queues (async handlers, dead letters, audit retries) are in use
   */
  isAsyncEnabled(): boolean {
    return this.config.enableAsync && queues.has(this.config.asyncQueueName);
  }

  /**
   * Number of events waiting, failed for good, and audit entries that could not be written
   */
  async getQueueStatus(): Promise<EventQueueStatus> {
    const [waiting, dead, audit] = await Promise.all([
      queues.get(this.config.asyncQueueName)?.getJobCounts('waiting', 'prioritized', 'delayed', 'active'),
      queues.get(this.config.deadLetterQueueName)?.getJobCounts('waiting'),
      queues.get(this.auditQueueName)?.getJobCounts('failed')
    ]);
    const sum = (counts?: Record<string, number>) => Object.values(counts ?? {}).reduce((a, b) => a + b, 0);
    return { pendingEvents: sum(waiting), deadLetterEvents: sum(dead), failedAuditWrites: sum(audit) };
  }

  /**
   * Queue the events of the dead letter queue for their async handlers again.
   *
   * Only the async handlers failed, so only they run again: publishing the event anew would
   * be skipped as a duplicate. A dead letter is removed after its event is queued, and the
   * job id is derived from it, so an interrupted or concurrent replay neither loses nor
   * doubles an event.
   */
  async replayDeadLetterEvents(limit = 100): Promise<number> {
    const dlq = queues.get(this.config.deadLetterQueueName);
    if (!dlq || !queues.has(this.config.asyncQueueName)) return 0;

    const jobs = await dlq.getJobs(['waiting'], 0, limit - 1, true);
    const replayed = new Set<string>();

    for (const job of jobs) {
      const { event } = job.data as { event: DomainEvent };
      if (!replayed.has(event.eventId)) {
        await addJob(this.config.asyncQueueName, event.type, event, {
          priority: this.getEventPriority(event.type),
          jobId: `replay-${event.eventId}-${job.id}`
        });
        replayed.add(event.eventId);
      }
      await job.remove();
    }

    logger.info(`Replayed ${replayed.size} events from dead letter queue`);
    return replayed.size;
  }

  /**
   * Retry the audit entries whose automatic retries are used up
   */
  async replayFailedAuditWrites(limit = 100): Promise<number> {
    const queue = queues.get(this.auditQueueName);
    if (!queue) return 0;

    const jobs = await queue.getJobs(['failed'], 0, limit - 1, true);
    for (const job of jobs) {
      await job.retry('failed', { resetAttemptsMade: true });
    }
    logger.info(`Retrying ${jobs.length} audit entries`);
    return jobs.length;
  }

  /**
   * Close event bus and release resources
   */
  async close(): Promise<void> {
    if (this.eventStore) {
      await this.eventStore.close();
    }
    this.initialized = false;
  }
}

// Singleton instance for backward compatibility
let eventBusInstance: EventBus | null = null;

export function getEventBus(): EventBus {
  eventBusInstance ??= new EventBus();
  return eventBusInstance;
}

export async function initializeEventBus(
  config?: Partial<EventBusConfig>,
  prisma?: PrismaClient
): Promise<EventBus> {
  if (eventBusInstance) {
    await eventBusInstance.close();
  }

  eventBusInstance = new EventBus(prisma, config);
  await eventBusInstance.initialize();
  return eventBusInstance;
}

export function resetEventBus(): void {
  if (eventBusInstance) {
    eventBusInstance.close().catch(() => {});
  }
  eventBusInstance = null;
}

/**
 * Set the singleton instance (for DI integration)
 */
export function setEventBusInstance(instance: EventBus): void {
  eventBusInstance = instance;
}
