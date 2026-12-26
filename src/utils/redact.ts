export const REDACTED = '[REDACTED]';

/** Keys whose value is a credential. `tokenId`, `tokenCount`, `tokenType` and the like are metadata and stay. */
const SECRET_KEY = /passw(or)?d|passphrase|secret|credential|authorization|cookie|api[-_]?key|private[-_]?key|hash$|token$|^jwt$/i;
/** Credentials inside free text: a JWT, or the value of a Bearer/Basic header. */
const SECRET_TEXT = /\beyJ[\w-]{5,}\.[\w-]+\.[\w-]*|\b(?:Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;

/**
 * Copy of `value` with every credential replaced, at any depth. The input is not changed.
 * Dates become ISO strings, so the result can be stored as JSON.
 */
export function redactSecrets(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(SECRET_TEXT, REDACTED);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => {
      const hide = SECRET_KEY.test(key) && inner !== null && inner !== undefined;
      return [key, hide ? REDACTED : redactSecrets(inner)];
    })
  );
}
