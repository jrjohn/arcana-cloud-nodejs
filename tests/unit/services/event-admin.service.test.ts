import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const bus = {
  isAsyncEnabled: vi.fn(),
  getQueueStatus: vi.fn(),
  replayDeadLetterEvents: vi.fn(),
  replayFailedAuditWrites: vi.fn()
};
vi.mock('../../../src/events/index.js', () => ({ getEventBus: () => bus }));

import { EventAdminServiceImpl } from '../../../src/services/impl/event-admin.service.impl.js';

describe('EventAdminServiceImpl', () => {
  const service = new EventAdminServiceImpl();

  beforeEach(() => {
    vi.resetAllMocks();
    bus.isAsyncEnabled.mockReturnValue(true);
  });
  afterEach(() => vi.useRealTimers());

  it('reports the queues', async () => {
    const status = { pendingEvents: 1, deadLetterEvents: 2, failedAuditWrites: 3 };
    bus.getQueueStatus.mockResolvedValue(status);
    expect(await service.getStatus()).toEqual(status);
  });

  it('replays dead letters and failed audit entries', async () => {
    bus.replayDeadLetterEvents.mockResolvedValue(4);
    bus.replayFailedAuditWrites.mockResolvedValue(5);
    expect(await service.replayFailed(50)).toEqual({ events: 4, auditEntries: 5 });
    expect(bus.replayDeadLetterEvents).toHaveBeenCalledWith(50);
    expect(bus.replayFailedAuditWrites).toHaveBeenCalledWith(50);
  });

  it('answers 503 without Redis instead of "nothing to replay"', async () => {
    bus.isAsyncEnabled.mockReturnValue(false);
    await expect(service.replayFailed(1)).rejects.toMatchObject({ statusCode: 503 });
    expect(bus.replayDeadLetterEvents).not.toHaveBeenCalled();
  });

  it('answers 503 when Redis does not answer', async () => {
    vi.useFakeTimers();
    bus.getQueueStatus.mockReturnValue(new Promise(() => {}));
    const answer = expect(service.getStatus()).rejects.toMatchObject({ statusCode: 503 });
    await vi.advanceTimersByTimeAsync(10000);
    await answer;
  });
});
