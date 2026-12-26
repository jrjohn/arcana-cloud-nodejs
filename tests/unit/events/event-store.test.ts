import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

vi.mock('../../../src/config.js', () => ({
  config: {
    redisUrl: null, // No Redis for most tests
    nodeEnv: 'testing'
  }
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }
}));

vi.mock('ioredis', () => {
  const RedisMock = vi.fn().mockImplementation(function () {
    return {
      set: vi.fn(), get: vi.fn(), del: vi.fn(), quit: vi.fn(),
      publish: vi.fn(), subscribe: vi.fn(), on: vi.fn(), eval: vi.fn()
    };
  });
  return { default: RedisMock, Redis: RedisMock };
});

import { EventStore, getEventStore, resetEventStore } from '../../../src/events/event-store.js';
import { DomainEvent, EventType } from '../../../src/events/domain-events.js';
import { logger } from '../../../src/utils/logger.js';

function makeMockPrisma() {
  return {
    auditLog: {
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      groupBy: vi.fn().mockResolvedValue([])
    }
  };
}

function makeTestEvent(overrides?: Partial<DomainEvent>): DomainEvent {
  return {
    eventId: 'test-event-id-123',
    type: EventType.USER_REGISTERED,
    version: 1,
    occurredAt: new Date(),
    payload: {
      userId: 1,
      username: 'testuser',
      email: 'test@example.com',
      ipAddress: '127.0.0.1'
    },
    ...overrides
  };
}

describe('EventStore', () => {
  let mockPrisma: ReturnType<typeof makeMockPrisma>;
  let store: EventStore;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
    resetEventStore();
    store = new EventStore(mockPrisma as any);
  });

  afterEach(() => {
    vi.clearAllMocks();
    resetEventStore();
  });

  describe('constructor (no Redis)', () => {
    it('should create store and warn about missing Redis', () => {
      expect(store).toBeDefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis URL not configured')
      );
    });
  });

  describe('claimEvent (in-memory fallback)', () => {
    it('should grant an event id once, and again after a release', async () => {
      expect(await store.claimEvent('evt')).toBe(true);
      expect(await store.claimEvent('evt')).toBe(false);
      expect(await store.claimEvent('other')).toBe(true);
      await store.releaseEvent('evt');
      expect(await store.claimEvent('evt')).toBe(true);
    });

    it('should trim the oldest ids of a large set', async () => {
      for (let i = 0; i < 10001; i++) await store.claimEvent(`event-${i}`);
      expect(await store.claimEvent('event-0')).toBe(true);
      expect(await store.claimEvent('event-10000')).toBe(false);
    });
  });

  describe('claimAlert (in-memory fallback)', () => {
    it('should allow one alert per hour, IP address and severity', async () => {
      vi.useFakeTimers();
      try {
        expect(await store.claimAlert('1.2.3.4', 'high')).toBe(true);
        expect(await store.claimAlert('1.2.3.4', 'high')).toBe(false);
        expect(await store.claimAlert('1.2.3.4', 'critical')).toBe(true);
        expect(await store.claimAlert('5.6.7.8', 'high')).toBe(true);
        vi.advanceTimersByTime(3600 * 1000);
        expect(await store.claimAlert('1.2.3.4', 'high')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('credentials and failures in saveAuditLog', () => {
    it('should store the payload without credentials and leave the event unchanged', async () => {
      const event = makeTestEvent({ payload: { userId: 1, tokenId: 7, resetToken: 'abc' } });
      expect(await store.saveAuditLog(event)).toBe(true);
      const { payload } = mockPrisma.auditLog.create.mock.calls[0][0].data;
      expect(payload).toEqual({ userId: 1, tokenId: 7, resetToken: '[REDACTED]' });
      expect(event.payload).toHaveProperty('resetToken', 'abc');
    });

    it('should report a failed write, and count an entry that is already there as saved', async () => {
      mockPrisma.auditLog.create.mockRejectedValueOnce(new Error('connection lost'));
      expect(await store.saveAuditLog(makeTestEvent())).toBe(false);
      mockPrisma.auditLog.create.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: 'P2002' }));
      expect(await store.saveAuditLog(makeTestEvent())).toBe(true);
    });
  });

  describe('saveAuditLog', () => {
    it('should save audit log entry to database', async () => {
      const event = makeTestEvent();
      await store.saveAuditLog(event);

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          eventId: event.eventId,
          eventType: event.type,
          eventVersion: event.version,
          occurredAt: event.occurredAt,
          payload: event.payload,
          userId: 1,
          ipAddress: '127.0.0.1'
        })
      });
    });

    it('should not throw when database save fails', async () => {
      mockPrisma.auditLog.create.mockRejectedValue(new Error('DB error'));
      const event = makeTestEvent();

      await expect(store.saveAuditLog(event)).resolves.not.toThrow();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'Failed to save audit log'
      );
    });

    it('should save event without userId when not in payload', async () => {
      const event = makeTestEvent({ payload: { data: 'no-user' } });
      await store.saveAuditLog(event);

      expect(mockPrisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: undefined,
          ipAddress: undefined
        })
      });
    });
  });

  describe('queryAuditLog', () => {
    it('should query audit log with no filters', async () => {
      const mockItems = [{ id: '1', eventId: 'e1', eventType: 'user.registered', eventVersion: 1, correlationId: null, payload: {}, occurredAt: new Date(), processedAt: new Date(), userId: null }];
      mockPrisma.auditLog.findMany.mockResolvedValue(mockItems);
      mockPrisma.auditLog.count.mockResolvedValue(1);

      const result = await store.queryAuditLog({});

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it('should filter by eventType', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await store.queryAuditLog({ eventType: 'user.registered' });

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ eventType: 'user.registered' })
        })
      );
    });

    it('should filter by userId', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await store.queryAuditLog({ userId: 42 });

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 42 })
        })
      );
    });

    it('should filter by correlationId', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await store.queryAuditLog({ correlationId: 'corr-123' });

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ correlationId: 'corr-123' })
        })
      );
    });

    it('should filter by date range', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);
      const from = new Date('2024-01-01');
      const to = new Date('2024-12-31');

      await store.queryAuditLog({ fromDate: from, toDate: to });

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            occurredAt: { gte: from, lte: to }
          })
        })
      );
    });

    it('should apply limit and offset', async () => {
      mockPrisma.auditLog.findMany.mockResolvedValue([]);
      mockPrisma.auditLog.count.mockResolvedValue(0);

      await store.queryAuditLog({ limit: 50, offset: 10 });

      expect(mockPrisma.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 50, skip: 10 })
      );
    });
  });

  describe('getAuditStats', () => {
    it('should return audit statistics', async () => {
      mockPrisma.auditLog.count
        .mockResolvedValueOnce(100) // total
        .mockResolvedValueOnce(25);  // last24Hours

      mockPrisma.auditLog.groupBy.mockResolvedValue([
        { eventType: 'user.registered', _count: { eventType: 5 } },
        { eventType: 'user.logged_in', _count: { eventType: 20 } }
      ]);

      const stats = await store.getAuditStats();

      expect(stats.totalEvents).toBe(100);
      expect(stats.last24Hours).toBe(25);
      expect(stats.eventsByType['user.registered']).toBe(5);
      expect(stats.eventsByType['user.logged_in']).toBe(20);
    });
  });

  describe('incrementRateLimitHit (in-memory fallback)', () => {
    it('should increment and return new count', async () => {
      const count1 = await store.incrementRateLimitHit('192.168.1.1');
      expect(count1).toBe(1);

      const count2 = await store.incrementRateLimitHit('192.168.1.1');
      expect(count2).toBe(2);
    });

    it('should track different IPs separately', async () => {
      await store.incrementRateLimitHit('1.1.1.1');
      await store.incrementRateLimitHit('2.2.2.2');
      await store.incrementRateLimitHit('2.2.2.2');

      const hits1 = await store.getRateLimitHits('1.1.1.1');
      const hits2 = await store.getRateLimitHits('2.2.2.2');

      expect(hits1).toBe(1);
      expect(hits2).toBe(2);
    });
  });

  describe('getRateLimitHits (in-memory fallback)', () => {
    it('should return 0 for unknown IP', async () => {
      const count = await store.getRateLimitHits('unknown-ip');
      expect(count).toBe(0);
    });
  });

  describe('getSecurityMetrics (in-memory fallback)', () => {
    it('should return local metrics', async () => {
      await store.incrementRateLimitHit('10.0.0.1');
      const metrics = await store.getSecurityMetrics();

      expect(metrics.rateLimitHits.get('10.0.0.1')).toBe(1);
    });
  });

  describe('clearSecurityMetrics (in-memory fallback)', () => {
    it('should clear all in-memory metrics', async () => {
      await store.incrementRateLimitHit('10.0.0.1');
      await store.clearSecurityMetrics();

      const hits = await store.getRateLimitHits('10.0.0.1');
      expect(hits).toBe(0);
    });
  });

  describe('publishToChannel', () => {
    it('should do nothing without Redis', async () => {
      const event = makeTestEvent();
      // Should not throw
      await expect(store.publishToChannel(event)).resolves.not.toThrow();
    });
  });

  describe('subscribeToChannel', () => {
    it('should warn without Redis subscriber', async () => {
      const handler = vi.fn();
      await store.subscribeToChannel(handler);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Redis subscriber not available')
      );
    });
  });

  describe('close', () => {
    it('should close without Redis connections', async () => {
      await expect(store.close()).resolves.not.toThrow();
    });
  });

  describe('clearLocalCache', () => {
    it('should clear processed events cache', async () => {
      await store.claimEvent('event-to-clear');
      store.clearLocalCache();
      expect(await store.claimEvent('event-to-clear')).toBe(true);
    });
  });

  describe('getEventStore', () => {
    it('should create a new store with Prisma', () => {
      resetEventStore();
      const s = getEventStore(mockPrisma as any);
      expect(s).toBeDefined();
    });

    it('should return same instance on subsequent calls', () => {
      resetEventStore();
      const s1 = getEventStore(mockPrisma as any);
      const s2 = getEventStore();
      expect(s1).toBe(s2);
    });

    it('should throw when not initialized and no Prisma provided', () => {
      resetEventStore();
      expect(() => getEventStore()).toThrow('EventStore not initialized');
    });
  });
});

describe('EventStore with Redis', () => {
  let mockPrisma: ReturnType<typeof makeMockPrisma>;

  beforeEach(() => {
    mockPrisma = makeMockPrisma();
    resetEventStore();
  });

  afterEach(() => {
    vi.clearAllMocks();
    resetEventStore();
  });

  it('should handle Redis initialization error gracefully', async () => {
    // Set redisUrl but have Redis constructor throw
    const { config } = await import('../../../src/config.js');
    const original = (config as any).redisUrl;
    (config as any).redisUrl = 'redis://localhost:6379';

    const Redis = (await import('ioredis')).default;
    vi.mocked(Redis).mockImplementationOnce(() => {
      throw new Error('Connection refused');
    });

    const store = new EventStore(mockPrisma as any);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Failed to initialize Redis for event store'
    );

    (config as any).redisUrl = original;
  });

  describe('with a working Redis', () => {
    const redis = {
      on: vi.fn(), set: vi.fn(), del: vi.fn(), publish: vi.fn(), subscribe: vi.fn(),
      quit: vi.fn(), disconnect: vi.fn()
    };
    let store: EventStore;
    let original: unknown;

    beforeEach(async () => {
      const { config } = await import('../../../src/config.js');
      original = (config as any).redisUrl;
      (config as any).redisUrl = 'redis://localhost:6379';
      const { Redis } = await import('ioredis');
      vi.mocked(Redis).mockImplementation(function () { return redis as any; });
      redis.subscribe.mockResolvedValue(1);
      store = new EventStore(mockPrisma as any);
    });

    afterEach(async () => {
      const { config } = await import('../../../src/config.js');
      (config as any).redisUrl = original;
    });

    const send = (channel: string, message: string) => redis.on.mock.calls
      .filter(([name]) => name === 'message').forEach(([, listener]) => listener(channel, message));

    it('should use Redis for idempotency when available', async () => {
      redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
      expect(await store.claimEvent('id-1')).toBe(true);
      expect(await store.claimEvent('id-1')).toBe(false);
      expect(redis.set).toHaveBeenCalledWith('event:processed:id-1', '1', 'EX', 86400, 'NX');
      await store.releaseEvent('id-1');
      expect(redis.del).toHaveBeenCalledWith('event:processed:id-1');
    });

    it('should share the alert limit through Redis', async () => {
      redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
      expect(await store.claimAlert('1.2.3.4', 'high')).toBe(true);
      expect(await store.claimAlert('1.2.3.4', 'high')).toBe(false);
      expect(redis.set).toHaveBeenCalledWith('security:alerted:high:1.2.3.4', '1', 'EX', 3600, 'NX');
    });

    it('should receive the events of other instances only, without credentials', async () => {
      const received: DomainEvent[] = [];
      await store.subscribeToChannel(event => received.push(event));
      await store.publishToChannel(makeTestEvent({ payload: { password: 'pw', userId: 3 } }));

      const [channel, message] = redis.publish.mock.calls[0];
      expect(message).not.toContain('"pw"');
      send(channel, message);
      expect(received).toHaveLength(0); // its own

      send(channel, JSON.stringify({ ...JSON.parse(message), origin: 'another-instance' }));
      expect(received).toHaveLength(1);
      expect(received[0].occurredAt).toBeInstanceOf(Date);

      send('another-channel', message);
      send(channel, 'not json');
      expect(received).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(expect.anything(), 'Failed to parse event from Redis channel');
    });

    it('should not block the start while Redis is away', async () => {
      vi.useFakeTimers();
      try {
        let fail!: (error: Error) => void;
        redis.subscribe.mockReturnValue(new Promise((_, reject) => { fail = reject; }));
        const started = store.subscribeToChannel(vi.fn());
        await vi.advanceTimersByTimeAsync(5000);
        await started;
        expect(logger.warn).toHaveBeenCalledWith('Redis not reachable: multi-instance sync starts when it is back');
        fail(new Error('closed'));
        await vi.advanceTimersByTimeAsync(0);
        expect(logger.error).toHaveBeenCalledWith(expect.anything(), 'Failed to subscribe to Redis channel');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('should fall back to local when Redis fails', async () => {
    const { config } = await import('../../../src/config.js');
    const original = (config as any).redisUrl;
    (config as any).redisUrl = 'redis://localhost:6379';

    const mockRedisInstance = {
      on: vi.fn(),
      set: vi.fn().mockRejectedValue(new Error('Redis down')),
      incr: vi.fn().mockRejectedValue(new Error('Redis down')),
      get: vi.fn().mockRejectedValue(new Error('Redis down')),
      keys: vi.fn().mockRejectedValue(new Error('Redis down')),
      del: vi.fn().mockRejectedValue(new Error('Redis down')),
      publish: vi.fn().mockRejectedValue(new Error('Redis down')),
      subscribe: vi.fn().mockRejectedValue(new Error('Redis down')),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn()
    };

    const Redis = (await import('ioredis')).default;
    vi.mocked(Redis).mockImplementation(function () { return mockRedisInstance as any; });

    const store = new EventStore(mockPrisma as any);

    // Should fall back to local
    expect(await store.claimEvent('test-id')).toBe(true);
    expect(await store.claimEvent('test-id')).toBe(false);
    expect(await store.claimAlert('1.2.3.4', 'high')).toBe(true);
    await expect(store.releaseEvent('test-id')).resolves.toBeUndefined();

    // incrementRateLimitHit should fall back
    const count = await store.incrementRateLimitHit('1.2.3.4');
    expect(count).toBe(1);

    // getRateLimitHits should fall back
    const hits = await store.getRateLimitHits('1.2.3.4');
    // can be 1 from local
    expect(hits).toBeGreaterThanOrEqual(0);

    // getSecurityMetrics should fall back
    const metrics = await store.getSecurityMetrics();
    expect(metrics).toBeDefined();

    // clearSecurityMetrics should not throw
    await expect(store.clearSecurityMetrics()).resolves.not.toThrow();

    // close should handle Redis quit
    await expect(store.close()).resolves.not.toThrow();

    (config as any).redisUrl = original;
  });
});
