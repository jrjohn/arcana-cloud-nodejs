import { injectable, inject } from 'inversify';
import { DependencyState, IReadinessService, Readiness } from '../readiness.service.interface.js';
import { EventStore } from '../../events/event-store.js';
import { TOKENS } from '../../di/tokens.js';
import { TIMED_OUT, waitAtMost } from '../../utils/helpers.js';
import { logger } from '../../utils/logger.js';

/** The clients retry a lost connection for longer than a probe waits. */
const ANSWER_WAIT_MS = 2000;

@injectable()
export class ReadinessServiceImpl implements IReadinessService {
  private running: Promise<Readiness> | null = null;

  constructor(@inject(TOKENS.EventStore) private readonly store: EventStore) {}

  /** Concurrent callers share one check: the endpoint is public and must not multiply queries. */
  check(): Promise<Readiness> {
    this.running ??= this.askAll().finally(() => { this.running = null; });
    return this.running;
  }

  private async askAll(): Promise<Readiness> {
    const [mysql, redis] = await Promise.all([
      this.ask('MySQL', this.store.pingDatabase()),
      this.store.hasRedis() ? this.ask('Redis', this.store.pingRedis()) : 'not configured' as const
    ]);
    return { ready: mysql === 'up' && redis !== 'down', checks: { mysql, redis } };
  }

  private async ask(name: string, ping: Promise<void>): Promise<DependencyState> {
    try {
      if (await waitAtMost(ping, ANSWER_WAIT_MS) !== TIMED_OUT) return 'up';
      logger.warn(`Not ready: ${name} does not answer`);
    } catch (err) {
      logger.warn({ err }, `Not ready: ${name} is not available`);
    }
    return 'down';
  }
}
