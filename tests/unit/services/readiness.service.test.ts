import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../../src/config.js', () => ({ config: { redisUrl: undefined } }));

import { ReadinessServiceImpl } from '../../../src/services/impl/readiness.service.impl.js';
import { EventStore } from '../../../src/events/event-store.js';

const store = { hasRedis: vi.fn(), pingDatabase: vi.fn(), pingRedis: vi.fn() };
const check = () => new ReadinessServiceImpl(store as unknown as EventStore).check();

beforeEach(() => {
  store.hasRedis.mockReturnValue(true);
  store.pingDatabase.mockReset().mockResolvedValue(undefined);
  store.pingRedis.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.useRealTimers(); });

describe('ReadinessServiceImpl', () => {
  it('is ready when both answer', async () => {
    expect(await check()).toEqual({ ready: true, checks: { mysql: 'up', redis: 'up' } });
  });

  it('is not ready when one fails', async () => {
    store.pingDatabase.mockRejectedValueOnce(new Error('refused'));
    expect(await check()).toEqual({ ready: false, checks: { mysql: 'down', redis: 'up' } });
    store.pingRedis.mockRejectedValueOnce(new Error('refused'));
    expect(await check()).toEqual({ ready: false, checks: { mysql: 'up', redis: 'down' } });
  });

  it('is ready without a configured Redis', async () => {
    store.hasRedis.mockReturnValue(false);
    expect(await check()).toEqual({ ready: true, checks: { mysql: 'up', redis: 'not configured' } });
    expect(store.pingRedis).not.toHaveBeenCalled();
  });

  it('does not wait for a dependency that hangs', async () => {
    vi.useFakeTimers();
    store.pingRedis.mockReturnValue(new Promise(() => undefined));
    const result = check();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toEqual({ ready: false, checks: { mysql: 'up', redis: 'down' } });
  });

  it('shares one check between concurrent callers, and checks again afterwards', async () => {
    const service = new ReadinessServiceImpl(store as unknown as EventStore);
    await Promise.all([service.check(), service.check(), service.check()]);
    expect(store.pingDatabase).toHaveBeenCalledTimes(1);
    await service.check();
    expect(store.pingDatabase).toHaveBeenCalledTimes(2);
  });

  it('asks MySQL with a real query', async () => {
    const prisma = { $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]) };
    const eventStore = new EventStore(prisma as any);
    await eventStore.pingDatabase();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    await expect(eventStore.pingRedis()).resolves.toBeUndefined(); // not configured
  });
});
