import { randomBytes } from 'node:crypto';

/** Minimum for every environment (HS256 key size). */
const MIN_LENGTH = 32;
/** Minimum with NODE_ENV=production: the length of `openssl rand -hex 32`. */
const MIN_LENGTH_PRODUCTION = 64;
const HINT = '(generate one with: openssl rand -hex 32)';

/** Environments that may start without a secret. An unset or unknown NODE_ENV is not one of them. */
const LOCAL_ENVIRONMENTS = new Set(['development', 'testing']);

/** Parts of the example values that this repository has published. */
const EXAMPLE_MARKERS = [
  '${', 'change-this', 'change-me', 'changeme', 'change-in-production', 'secret-key', 'your-secret'
];

/**
 * Returns the value that signs tokens, or throws if it is missing, an example value or too short.
 * The value is never part of a message.
 */
export function resolveSigningSecret(
  secret: string | undefined,
  nodeEnv: string | undefined,
  warn: (message: string) => void = console.warn
): string {
  if (!secret?.trim()) {
    if (LOCAL_ENVIRONMENTS.has(nodeEnv ?? '')) {
      warn(
        'JWT_SECRET is not set: using a random signing secret for this process. ' +
        'Sessions end when the server restarts.'
      );
      return randomBytes(MIN_LENGTH).toString('hex');
    }
    throw new Error(`JWT_SECRET is required unless NODE_ENV is development or testing ${HINT}`);
  }

  const lowered = secret.toLowerCase();
  if (EXAMPLE_MARKERS.some((marker) => lowered.includes(marker))) {
    throw new Error(`JWT_SECRET is an example value: set a random one ${HINT}`);
  }

  const minLength = nodeEnv === 'production' ? MIN_LENGTH_PRODUCTION : MIN_LENGTH;
  if (secret.length < minLength) {
    throw new Error(`JWT_SECRET is too short: use at least ${minLength} characters ${HINT}`);
  }
  return secret;
}
