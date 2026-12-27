import { describe, expect, it } from 'vitest';
import { fromProtoEnum, toProtoEnum } from '../../../src/grpc/enum-names.js';

describe('enum names on the wire', () => {
  it('adds and removes the prefix of the .proto files', () => {
    expect(toProtoEnum('USER_STATUS', 'SUSPENDED')).toBe('USER_STATUS_SUSPENDED');
    expect(fromProtoEnum('USER_STATUS', 'USER_STATUS_SUSPENDED')).toBe('SUSPENDED');
    expect(fromProtoEnum('USER_ROLE', 'ADMIN')).toBe('ADMIN');
  });

  it('reads UNSPECIFIED and a missing value as undefined', () => {
    expect(fromProtoEnum('USER_ROLE', 'USER_ROLE_UNSPECIFIED')).toBeUndefined();
    expect(fromProtoEnum('USER_ROLE', undefined)).toBeUndefined();
  });
});
