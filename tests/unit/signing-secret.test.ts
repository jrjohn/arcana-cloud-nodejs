/**
 * The server starts only with a usable JWT_SECRET, and that value signs the tokens.
 */
import { readFileSync } from 'node:fs';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveSigningSecret } from '../../src/utils/signing-secret.js';

// A developer's own .env (README quick start) must not fill in the values that these tests leave out
vi.mock('dotenv', () => ({ default: { config: vi.fn() } }));

const VALID = 'unit-test-signing-value-0123456789';
const VALID_64 = '0123456789abcdef'.repeat(4);

// Every example value this repository has ever shipped in code, compose files or the README
const PUBLISHED = [
  'dev-secret-key-min-32-characters!',
  'dev-secret-key-min-32-characters-for-development!',
  'your-secret-key-min-32-characters-for-development',
  'your-secret-min-32-chars',
  'test-secret-key-min-32-characters-for-testing!',
  'test-secret-key-at-least-32-characters-long!',
  'DEV-SECRET-KEY-MIN-32-CHARACTERS-FOR-DEVELOPMENT!',
  '${JWT_SECRET}'
];

function messageOf(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('resolveSigningSecret', () => {
  it.each([undefined, '', '   '])('refuses a missing value (%j)', (value) => {
    for (const nodeEnv of ['production', 'staging', '', undefined]) {
      expect(messageOf(() => resolveSigningSecret(value, nodeEnv))).toContain('JWT_SECRET is required');
    }
  });

  it.each(PUBLISHED)('refuses the published value %s in every environment', (value) => {
    for (const nodeEnv of ['production', 'development', 'testing', undefined]) {
      const message = messageOf(() => resolveSigningSecret(value, nodeEnv));
      expect(message).toContain('example value');
      expect(message).not.toContain(value);
    }
  });

  it('needs 32 characters, and 64 in production', () => {
    const short = messageOf(() => resolveSigningSecret('a'.repeat(31), 'development'));
    expect(short).toContain('at least 32');
    expect(short).not.toContain('a'.repeat(31));
    expect(resolveSigningSecret('a'.repeat(32), undefined)).toBe('a'.repeat(32));
    expect(messageOf(() => resolveSigningSecret('a'.repeat(63), 'production'))).toContain('at least 64');
    expect(resolveSigningSecret(VALID_64, 'production')).toBe(VALID_64);
  });

  it.each(['development', 'testing'])('uses a new random value in %s and says so', (nodeEnv) => {
    const warn = vi.fn();
    const first = resolveSigningSecret(undefined, nodeEnv, warn);
    expect(first).toHaveLength(64);
    expect(resolveSigningSecret('', nodeEnv, warn)).not.toBe(first);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('Sessions end when the server restarts');
    expect(warn.mock.calls[0][0]).not.toContain(first);
  });
});

describe('server configuration', () => {
  let errors: string[];

  beforeEach(() => {
    vi.resetModules();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation((message) => { errors.push(String(message)); });
    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit ${code}`); });
    vi.stubEnv('DATABASE_URL', 'mysql://test:test@localhost:3306/test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function setEnvironment(nodeEnv: string | undefined, secret: string | undefined): void {
    vi.stubEnv('NODE_ENV', nodeEnv);
    vi.stubEnv('JWT_SECRET', secret);
  }

  it.each([
    [undefined, undefined, 'required'],
    ['production', undefined, 'required'],
    ['production', '', 'required'],
    ['production', 'a'.repeat(63), 'too short'],
    [undefined, 'dev-secret-key-min-32-characters!', 'example value'],
    ['development', 'your-secret-key-min-32-characters-for-development', 'example value']
  ])('stops with NODE_ENV=%s and JWT_SECRET=%s', async (nodeEnv, secret, reason) => {
    setEnvironment(nodeEnv, secret);
    await expect(import('../../src/config.js')).rejects.toThrow('exit 1');
    expect(errors.join('\n')).toContain(reason);
    if (secret) expect(errors.join('\n')).not.toContain(secret);
  });

  it('signs tokens with JWT_SECRET', async () => {
    setEnvironment('production', VALID_64);
    const { AuthServiceImpl } = await import('../../src/services/impl/auth.service.impl.js');
    const user = {
      id: 7, username: 'user', email: 'user@example.com', role: 'USER', status: 'ACTIVE',
      isActive: true, isVerified: true, passwordHash: 'x', createdAt: new Date(), updatedAt: new Date()
    };
    const service = new AuthServiceImpl({} as never, {} as never);
    const tokens = (service as unknown as {
      generateTokenPair(u: unknown): { accessToken: string; refreshToken: string };
    }).generateTokenPair(user);
    expect(jwt.verify(tokens.accessToken, VALID_64)).toBeTruthy();
    expect(jwt.verify(tokens.refreshToken, VALID_64)).toBeTruthy();
  });

  it('accepts a 32 character value outside production', async () => {
    setEnvironment(undefined, VALID);
    expect((await import('../../src/config.js')).config.jwt.secret).toBe(VALID);
  });
});

describe('shipped files', () => {
  it.each([
    ['docker-compose.yml', 1],
    ['deploy/docker/docker-compose.layered.yml', 3]
  ])('%s requires JWT_SECRET for every application container', (file, containers) => {
    const lines = readFileSync(file, 'utf8').split('\n').filter((line) => /JWT_SECRET\s*[=:]/.test(line));
    expect(lines).toHaveLength(containers);
    for (const line of lines) {
      expect(line).toMatch(/^\s*- JWT_SECRET=\$\{JWT_SECRET:\?[^}]+\}$/);
    }
  });

  it('.env.example holds no signing secret', () => {
    expect(readFileSync('.env.example', 'utf8').split('\n')).toContain('JWT_SECRET=');
  });
});
