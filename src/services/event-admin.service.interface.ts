import type { EventQueueStatus } from '../events/index.js';

export type { EventQueueStatus };

export interface ReplayResult {
  /** Events from the dead letter queue that are queued for their handlers again */
  events: number;
  /** Audit entries that are written again */
  auditEntries: number;
}

/** Operator tasks on the event queues. Every method needs Redis and fails with 503 without it. */
export interface IEventAdminService {
  getStatus(): Promise<EventQueueStatus>;
  replayFailed(limit: number): Promise<ReplayResult>;
}
