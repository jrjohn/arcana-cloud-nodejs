import { describe, it, expect } from 'vitest';
import { redactSecrets, REDACTED } from '../../../src/utils/redact.js';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOjF9.c2lnbmF0dXJl';

describe('redactSecrets', () => {
  it.each(['password', 'newPassword', 'passwordHash', 'resetToken', 'accessToken', 'refresh_token', 'clientSecret',
    'Authorization', 'cookie', 'apiKey', 'x-api-key', 'privateKey', 'credentials', 'token', 'jwt'
  ])('hides %s', key => {
    expect(redactSecrets({ [key]: 'value' })).toEqual({ [key]: REDACTED });
  });

  it('hides credentials at any depth, also when they are objects', () => {
    expect(redactSecrets({ changes: [{ passwordHash: { old: 'a', new: 'b' } }] }))
      .toEqual({ changes: [{ passwordHash: REDACTED }] });
  });

  it('hides credentials inside free text', () => {
    expect(redactSecrets({ userAgent: `x ${JWT} y`, details: 'Bearer abcdefgh12345', note: 'Basic dXNlcjpwYXNz' }))
      .toEqual({ userAgent: `x ${REDACTED} y`, details: REDACTED, note: REDACTED });
  });

  it('keeps metadata, empty values and the input', () => {
    const at = new Date('2026-01-01T00:00:00Z');
    const input = { userId: 1, tokenId: 2, tokenCount: 3, tokenType: 'access', loginMethod: 'password', password: null, at };
    expect(redactSecrets(input)).toEqual({ ...input, at: at.toISOString() });
    expect(input.at).toBe(at);
    expect(redactSecrets(undefined)).toBeUndefined();
  });
});
