/**
 * The .proto files prefix enum values with the enum name (USER_STATUS_ACTIVE); the models do
 * not (ACTIVE). gRPC turns an unknown name into the UNSPECIFIED value without an error, so
 * both sides have to convert.
 */
type EnumPrefix = 'USER_ROLE' | 'USER_STATUS';

export function toProtoEnum(prefix: EnumPrefix, value: string): string {
  return `${prefix}_${value}`;
}

/** undefined for UNSPECIFIED: the other side sent nothing, or a value this version does not know. */
export function fromProtoEnum<T extends string>(prefix: EnumPrefix, name: string | undefined): T | undefined {
  if (!name || name === `${prefix}_UNSPECIFIED`) return undefined;
  return (name.startsWith(`${prefix}_`) ? name.slice(prefix.length + 1) : name) as T;
}
