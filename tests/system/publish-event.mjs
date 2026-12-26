// A short-lived instance: starts the event system like src/index.ts, publishes one event, stops.
// Usage: node tests/system/publish-event.mjs <event id> <rate limit payload as JSON>
import { closeContainer, resolve, TOKENS } from '../../dist/di/index.js';
import { Events, startEventSystem } from '../../dist/events/index.js';
import { shutdownTasks } from '../../dist/tasks/index.js';

const [eventId, payload] = process.argv.slice(2);
const bus = resolve(TOKENS.EventBus);
await startEventSystem(bus);
const event = Events.rateLimitExceeded({ ...JSON.parse(payload), resetAt: new Date() });
await bus.publish({ ...event, eventId });
await shutdownTasks();
await bus.close();
await closeContainer();
process.exit(0);
