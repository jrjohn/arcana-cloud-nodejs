/**
 * Event Store - Persistent storage for events
 *
 * Provides:
 * - Redis-backed idempotency checking
 * - Redis pub/sub for multi-instance event distribution
 * - Database-backed audit log via Prisma
 * - In-memory fallback when Redis unavailable
 */

import { randomUUID } from 'node:crypto';
import { injectable, inject } from 'inversify';
import { Redis } from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { DomainEvent } from './domain-events.js';
import { logger } from '../utils/logger.js';
import { redactSecrets } from '../utils/redact.js';
import { TIMED_OUT, waitAtMost } from '../utils/helpers.js';
import { config } from '../config.js';
import { TOKENS } from '../di/tokens.js';

// Event store configuration
const IDEMPOTENCY_TTL = 24 * 60 * 60; // 24 hours in seconds
const SECURITY_METRICS_TTL = 60 * 60; // 1 hour
const EVENT_CHANNEL = 'domain-events';
const SUBSCRIBE_WAIT_MS = 5000;
/** Prisma: unique constraint failed */
const DUPLICATE_ROW = 'P2002';

export interface EventStoreConfig {
  enableRedis: boolean;
  enableDatabase: boolean;
  idempotencyTtl: number;
}

export interface SecurityMetrics {
  rateLimitHits: Map<string, number>;
  failedLogins: Map<string, { count: number; lastAttempt: Date }>;
}

@injectable()
export class EventStore {
  private redis: Redis | null = null;
  private subscriber: Redis | null = null;
  private readonly localProcessedEvents: Set<string> = new Set();
  private readonly localSecurityMetrics: SecurityMetrics = {
    rateLimitHits: new Map(),
    failedLogins: new Map()
  };
  private readonly localAlerts: Map<string, number> = new Map();
  /** Marks this process as the origin of its pub/sub messages */
  private readonly instanceId = randomUUID();
  private readonly eventHandlers: ((event: DomainEvent) => void)[] = [];

  constructor(
    @inject(TOKENS.PrismaClient) private readonly prisma: PrismaClient
  ) {
    this.initializeRedis();
  }

  /**
   * Initialize Redis connections
   */
  private initializeRedis(): void {
    if (!config.redisUrl) {
      logger.warn('Redis URL not configured, using in-memory fallback for event store');
      return;
    }

    try {
      this.redis = new Redis(config.redisUrl, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true
      });

      this.redis.on('error', (err: Error) => {
        logger.error({ err }, 'Event store Redis error');
      });

      this.redis.on('connect', () => {
        logger.info('Event store connected to Redis');
      });

      // Separate connection for pub/sub (Redis requires dedicated connection)
      // No retry limit: the subscription must survive a Redis that is late or restarts.
      this.subscriber = new Redis(config.redisUrl, {
        maxRetriesPerRequest: null
      });

      this.subscriber.on('error', (err: Error) => {
        logger.error({ err }, 'Event subscriber Redis error');
      });

    } catch (error) {
      logger.error({ err: error }, 'Failed to initialize Redis for event store');
    }
  }

  hasRedis(): boolean {
    return this.redis !== null;
  }

  /** Rejects when MySQL does not answer a query. */
  async pingDatabase(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  /** Rejects when Redis does not answer. Without a configured Redis there is nothing to check. */
  async pingRedis(): Promise<void> {
    await this.redis?.ping();
  }

  /**
   * Claim an event id (idempotency). Atomic in Redis: of all callers in all instances,
   * exactly one gets `true` for an id within 24 hours. Without Redis the memory of this
   * process is used, which covers one instance until it restarts.
   */
  async claimEvent(eventId: string): Promise<boolean> {
    if (this.redis) {
      try {
        const reply = await this.redis.set(`event:processed:${eventId}`, '1', 'EX', IDEMPOTENCY_TTL, 'NX');
        return reply === 'OK';
      } catch (error) {
        logger.error({ err: error }, 'Redis idempotency check failed, using local');
      }
    }
    if (this.localProcessedEvents.has(eventId)) return false;
    this.localProcessedEvents.add(eventId);
    this.trimLocalEvents();
    return true;
  }

  /**
   * Give a claim back, so that an event whose processing failed can be published again
   */
  async releaseEvent(eventId: string): Promise<void> {
    this.localProcessedEvents.delete(eventId);
    if (!this.redis) return;
    try {
      await this.redis.del(`event:processed:${eventId}`);
    } catch (error) {
      logger.error({ err: error }, 'Redis idempotency release failed');
    }
  }

  /** Trim the local set to prevent a memory leak (oldest first) */
  private trimLocalEvents(): void {
    if (this.localProcessedEvents.size <= 10000) return;
    for (const id of [...this.localProcessedEvents].slice(0, 1000)) {
      this.localProcessedEvents.delete(id);
    }
  }

  /**
   * True once per hour, IP address and severity: keeps an ongoing attack from raising
   * one alert per request.
   */
  async claimAlert(ipAddress: string, severity: string): Promise<boolean> {
    const key = `security:alerted:${severity}:${ipAddress}`;
    if (this.redis) {
      try {
        return await this.redis.set(key, '1', 'EX', SECURITY_METRICS_TTL, 'NX') === 'OK';
      } catch (error) {
        logger.error({ err: error }, 'Redis alert check failed, using local');
      }
    }
    const last = this.localAlerts.get(key) ?? 0;
    if (Date.now() - last < SECURITY_METRICS_TTL * 1000) return false;
    this.localAlerts.set(key, Date.now());
    return true;
  }

  /**
   * Save audit log entry to database, without credentials.
   * Returns false when the entry could not be written; an entry that is already there counts as saved.
   */
  async saveAuditLog(event: DomainEvent): Promise<boolean> {
    try {
      await this.prisma.auditLog.create({
        data: {
          id: `audit-${event.eventId}`,
          eventId: event.eventId,
          eventType: event.type,
          eventVersion: event.version,
          correlationId: event.correlationId,
          payload: redactSecrets(event.payload) as object,
          occurredAt: event.occurredAt,
          userId: (event.payload as { userId?: number })?.userId,
          ipAddress: (event.payload as { ipAddress?: string })?.ipAddress
        }
      });
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === DUPLICATE_ROW) return true;
      // Never fail the request that raised the event: the event bus retries the write.
      logger.error({ err: error, eventId: event.eventId }, 'Failed to save audit log');
      return false;
    }
  }

  /**
   * Query audit logs from database
   */
  async queryAuditLog(options: {
    eventType?: string;
    correlationId?: string;
    userId?: number;
    fromDate?: Date;
    toDate?: Date;
    limit?: number;
    offset?: number;
  }): Promise<{
    items: Array<{
      id: string;
      eventId: string;
      eventType: string;
      eventVersion: number;
      correlationId: string | null;
      payload: unknown;
      occurredAt: Date;
      processedAt: Date;
      userId: number | null;
    }>;
    total: number;
  }> {
    const where: Record<string, unknown> = {};

    if (options.eventType) where.eventType = options.eventType;
    if (options.correlationId) where.correlationId = options.correlationId;
    if (options.userId) where.userId = options.userId;
    if (options.fromDate || options.toDate) {
      where.occurredAt = {
        ...(options.fromDate && { gte: options.fromDate }),
        ...(options.toDate && { lte: options.toDate })
      };
    }

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        take: options.limit || 100,
        skip: options.offset || 0
      }),
      this.prisma.auditLog.count({ where })
    ]);

    return { items, total };
  }

  /**
   * Get audit statistics
   */
  async getAuditStats(): Promise<{
    totalEvents: number;
    eventsByType: Record<string, number>;
    last24Hours: number;
  }> {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [totalEvents, eventsByType, last24Hours] = await Promise.all([
      this.prisma.auditLog.count(),
      this.prisma.auditLog.groupBy({
        by: ['eventType'],
        _count: { eventType: true }
      }),
      this.prisma.auditLog.count({
        where: { occurredAt: { gte: yesterday } }
      })
    ]);

    return {
      totalEvents,
      eventsByType: eventsByType.reduce((acc, item) => {
        acc[item.eventType] = item._count.eventType;
        return acc;
      }, {} as Record<string, number>),
      last24Hours
    };
  }

  /**
   * Increment rate limit hit counter in Redis
   */
  async incrementRateLimitHit(ipAddress: string): Promise<number> {
    const key = `security:ratelimit:${ipAddress}`;

    if (this.redis) {
      try {
        const count = await this.redis.incr(key);
        if (count === 1) {
          await this.redis.expire(key, SECURITY_METRICS_TTL);
        }
        return count;
      } catch (error) {
        logger.error({ err: error }, 'Redis rate limit increment failed');
      }
    }

    // Fallback to local
    const current = this.localSecurityMetrics.rateLimitHits.get(ipAddress) || 0;
    this.localSecurityMetrics.rateLimitHits.set(ipAddress, current + 1);
    return current + 1;
  }

  /**
   * Get rate limit hits for an IP
   */
  async getRateLimitHits(ipAddress: string): Promise<number> {
    if (this.redis) {
      try {
        const count = await this.redis.get(`security:ratelimit:${ipAddress}`);
        return Number.parseInt(count || '0', 10);
      } catch (error) {
        logger.error({ err: error }, 'Redis get rate limit failed');
      }
    }
    return this.localSecurityMetrics.rateLimitHits.get(ipAddress) || 0;
  }

  /**
   * Get all security metrics
   */
  async getSecurityMetrics(): Promise<SecurityMetrics> {
    if (this.redis) {
      try {
        const keys = await this.redis.keys('security:ratelimit:*');
        const rateLimitHits = new Map<string, number>();

        for (const key of keys) {
          const ip = key.replace('security:ratelimit:', '');
          const count = await this.redis.get(key);
          rateLimitHits.set(ip, Number.parseInt(count || '0', 10));
        }

        return { rateLimitHits, failedLogins: new Map() };
      } catch (error) {
        logger.error({ err: error }, 'Redis get security metrics failed');
      }
    }
    return this.localSecurityMetrics;
  }

  /**
   * Clear security metrics (for testing)
   */
  async clearSecurityMetrics(): Promise<void> {
    if (this.redis) {
      try {
        const keys = await this.redis.keys('security:*');
        if (keys.length > 0) {
          await this.redis.del(...keys);
        }
      } catch (error) {
        logger.error({ err: error }, 'Redis clear security metrics failed');
      }
    }
    this.localSecurityMetrics.rateLimitHits.clear();
    this.localSecurityMetrics.failedLogins.clear();
  }

  /**
   * Publish event to Redis pub/sub for multi-instance distribution
   */
  async publishToChannel(event: DomainEvent): Promise<void> {
    if (!this.redis) return;

    try {
      const message = { origin: this.instanceId, event: { ...event, payload: redactSecrets(event.payload) } };
      await this.redis.publish(EVENT_CHANNEL, JSON.stringify(message));
    } catch (error) {
      logger.error({ err: error }, 'Failed to publish event to Redis channel');
    }
  }

  /**
   * Subscribe to the events of the other instances. An instance does not get its own events back.
   */
  async subscribeToChannel(handler: (event: DomainEvent) => void): Promise<void> {
    if (!this.subscriber) {
      logger.warn('Redis subscriber not available, multi-instance sync disabled');
      return;
    }

    this.eventHandlers.push(handler);
    this.subscriber.on('message', (channel: string, message: string) => this.receive(channel, message));

    try {
      // If Redis is not there yet the command waits in the client and runs when Redis is back.
      const subscribed = this.subscriber.subscribe(EVENT_CHANNEL);
      const result = await waitAtMost(subscribed, SUBSCRIBE_WAIT_MS);
      if (result === TIMED_OUT) {
        subscribed.catch((err: Error) => logger.error({ err }, 'Failed to subscribe to Redis channel'));
        logger.warn('Redis not reachable: multi-instance sync starts when it is back');
        return;
      }
      logger.info('Subscribed to event channel for multi-instance sync');
    } catch (error) {
      logger.error({ err: error }, 'Failed to subscribe to Redis channel');
    }
  }

  private receive(channel: string, message: string): void {
    if (channel !== EVENT_CHANNEL) return;
    try {
      const { origin, event } = JSON.parse(message) as { origin: string; event: DomainEvent };
      if (origin === this.instanceId) return;

      const received: DomainEvent = { ...event, occurredAt: new Date(event.occurredAt) };
      logger.debug({ eventId: event.eventId, eventType: event.type }, 'Event received from another instance');
      for (const eventHandler of this.eventHandlers) {
        eventHandler(received);
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to parse event from Redis channel');
    }
  }

  /**
   * Close all connections
   */
  async close(): Promise<void> {
    if (this.redis) {
      await this.redis.quit();
      this.redis = null;
    }
    if (this.subscriber) {
      this.subscriber.disconnect();
      this.subscriber = null;
    }
  }

  /**
   * Clear local event cache (for testing)
   */
  clearLocalCache(): void {
    this.localProcessedEvents.clear();
  }
}

// For backward compatibility and testing without DI
let eventStoreInstance: EventStore | null = null;

export function getEventStore(prisma?: PrismaClient): EventStore {
  if (!eventStoreInstance && prisma) {
    eventStoreInstance = new EventStore(prisma);
  }
  if (!eventStoreInstance) {
    throw new Error('EventStore not initialized. Provide PrismaClient or use DI.');
  }
  return eventStoreInstance;
}

export function resetEventStore(): void {
  if (eventStoreInstance) {
    eventStoreInstance.close();
  }
  eventStoreInstance = null;
}
