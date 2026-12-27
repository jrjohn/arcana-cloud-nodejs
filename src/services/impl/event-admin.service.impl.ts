import { injectable } from 'inversify';
import { IEventAdminService, EventQueueStatus, ReplayResult } from '../event-admin.service.interface.js';
import { EventBus, getEventBus } from '../../events/index.js';
import { ServiceUnavailableError } from '../../utils/exceptions.js';
import { TIMED_OUT, waitAtMost } from '../../utils/helpers.js';

/** The queue client waits for a lost Redis without limit; an HTTP caller should not. */
const REDIS_WAIT_MS = 10000;

@injectable()
export class EventAdminServiceImpl implements IEventAdminService {
  async getStatus(): Promise<EventQueueStatus> {
    return this.withQueues(bus => bus.getQueueStatus());
  }

  async replayFailed(limit: number): Promise<ReplayResult> {
    return this.withQueues(async bus => ({
      events: await bus.replayDeadLetterEvents(limit),
      auditEntries: await bus.replayFailedAuditWrites(limit)
    }));
  }

  private async withQueues<T>(work: (bus: EventBus) => Promise<T>): Promise<T> {
    const bus = getEventBus();
    if (!bus.isAsyncEnabled()) {
      throw new ServiceUnavailableError('Event queues are not available (Redis required)');
    }
    const result = await waitAtMost(work(bus), REDIS_WAIT_MS);
    if (result === TIMED_OUT) {
      throw new ServiceUnavailableError('Redis does not answer');
    }
    return result;
  }
}
