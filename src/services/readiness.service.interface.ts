export type DependencyState = 'up' | 'down' | 'not configured';

export interface Readiness {
  ready: boolean;
  checks: { mysql: DependencyState; redis: DependencyState };
}

export interface IReadinessService {
  /** Asks MySQL and Redis, and never rejects because of them: a missing answer is `down`. */
  check(): Promise<Readiness>;
}
