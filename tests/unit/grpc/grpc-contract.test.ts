/**
 * The real gRPC clients against the real servers over real connections; only the services and the
 * repository behind the servers are replaced.
 *
 * gRPC drops a field or an enum value that the .proto files do not know, without an error. So every
 * message is compared with its .proto definition before it is sent:
 *  - a key or an enum value that the definition does not have fails the call that sends it;
 *  - at the end, every method must have been called and every field must have carried a value.
 * A new method or field in a .proto file makes this file fail until both sides use it here.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import * as grpc from '@grpc/grpc-js';
import type { MethodDefinition, PackageDefinition } from '@grpc/proto-loader';

interface FieldType { name: string; typeName: string; type: string }
interface MessageType { name: string; field: FieldType[]; value?: { name: string }[] }

const { userService, authService, userRepo, wire } = vi.hoisted(() => ({
  userService: {} as Record<string, ReturnType<typeof vi.fn>>,
  authService: {} as Record<string, ReturnType<typeof vi.fn>>,
  userRepo: {} as Record<string, ReturnType<typeof vi.fn>>,
  wire: { methods: new Set<string>(), called: new Set<string>(), carried: new Set<string>(), unknown: [] as string[], types: new Map<string, unknown>() }
}));

vi.mock('../../../src/di/index.js', () => ({
  TOKENS: { UserDao: 'dao', UserService: 'user', AuthService: 'auth' },
  resolve: (token: string) => ({ dao: userRepo, user: userService, auth: authService })[token]
}));

vi.mock('@grpc/proto-loader', async importOriginal => {
  const original = await importOriginal<typeof import('@grpc/proto-loader')>();

  const check = (message: MessageType, value: Record<string, unknown>) => {
    for (const [key, content] of Object.entries(value)) {
      if (content === undefined || content === null) continue;
      const field = message.field.find(f => f.name === key);
      if (!field) {
        wire.unknown.push(`${message.name}.${key}`);
        continue;
      }
      // '' is what the server sends for "no value"
      if (content !== '') wire.carried.add(`${message.name}.${key}`);
      const type = wire.types.get(field.typeName) as MessageType | undefined;
      for (const item of type ? [content].flat() : []) {
        if (!type!.value) check(type!, item as Record<string, unknown>);
        else if (!type!.value.some(v => v.name === item)) wire.unknown.push(`${message.name}.${key}=${String(item)}`);
      }
    }
  };

  return {
    ...original,
    loadSync: (...args: Parameters<typeof original.loadSync>): PackageDefinition => {
      const definition = original.loadSync(...args);
      for (const [name, entry] of Object.entries(definition)) {
        if ('type' in entry) {
          const type = entry.type as MessageType;
          wire.types.set(name, type).set(name.split('.').pop()!, type);
        }
      }
      for (const [service, entry] of Object.entries(definition)) {
        if ('type' in entry) continue;
        for (const [name, method] of Object.entries(entry as Record<string, MethodDefinition<object, object>>)) {
          wire.methods.add(`${service}.${name}`);
          const { requestSerialize, responseSerialize } = method;
          method.requestSerialize = value => {
            wire.called.add(`${service}.${name}`);
            check(method.requestType.type as MessageType, value as Record<string, unknown>);
            return requestSerialize(value);
          };
          method.responseSerialize = value => {
            check(method.responseType.type as MessageType, value as Record<string, unknown>);
            return responseSerialize(value);
          };
        }
      }
      return definition;
    }
  };
});

import * as protoLoader from '@grpc/proto-loader';
import { GRPCRepositoryCommunicationImpl, GRPCServiceCommunicationImpl } from '../../../src/communication/impl/grpc.impl.js';
import { startRepositoryGRPCServer, startServiceGRPCServer } from '../../../src/grpc/grpc-server.js';
import { interLayerAuthInterceptor } from '../../../src/grpc/inter-layer-auth.js';
import { UserRole, UserStatus } from '../../../src/models/user.model.js';

const SECRET = `contract-test-${'x'.repeat(32)}`;
const date = (day: number) => new Date(Date.UTC(2026, 0, day));

const user = {
  id: 7, username: 'alice', email: 'alice@example.com', firstName: 'Alice', lastName: 'Liddell', phone: '0900',
  avatarUrl: 'https://example.com/a.png', role: UserRole.GUEST, status: UserStatus.INACTIVE, isVerified: true, isActive: true,
  createdAt: date(1), updatedAt: date(2), lastLoginAt: date(3)
};
const emptyUser = { ...user, id: 8, firstName: null, lastName: null, phone: null, avatarUrl: null, lastLoginAt: null };
const tokens = { accessToken: 'access', refreshToken: 'refresh', expiresIn: 3600, tokenType: 'Bearer' };
const session = {
  id: 3, userId: 7, tokenType: 'Bearer', expiresAt: date(4), clientName: 'web', ipAddress: '10.0.0.1', userAgent: 'curl',
  isRevoked: true, createdAt: date(5), updatedAt: date(6)
};

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await new Promise(resolve => probe.once('listening', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

describe('messages between the gRPC layers', () => {
  const previousSecret = process.env.GRPC_SHARED_SECRET;
  const servers: grpc.Server[] = [];
  const urls = { user: '', repository: '' };
  let service: GRPCServiceCommunicationImpl;
  let repository: GRPCRepositoryCommunicationImpl;

  beforeAll(async () => {
    process.env.GRPC_SHARED_SECRET = SECRET;
    const ports = [await freePort(), await freePort()];
    servers.push(startServiceGRPCServer(ports[0]), startRepositoryGRPCServer(ports[1]));
    urls.user = `127.0.0.1:${ports[0]}`;
    urls.repository = `127.0.0.1:${ports[1]}`;
    service = new GRPCServiceCommunicationImpl([urls.user], SECRET);
    repository = new GRPCRepositoryCommunicationImpl([urls.repository], SECRET);
  });

  afterAll(() => {
    servers.forEach(server => server.forceShutdown());
    if (previousSecret === undefined) delete process.env.GRPC_SHARED_SECRET;
    else process.env.GRPC_SHARED_SECRET = previousSecret;
  });

  beforeEach(() => { wire.unknown.length = 0; });

  /** Lets one method of the layer below answer `result` and returns the arguments it was called with. */
  const answer = (target: Record<string, unknown>, method: string, result: unknown) => {
    const mock = vi.fn(async (..._args: unknown[]) => result);
    target[method] = mock;
    return mock;
  };

  const page = { items: [user, emptyUser], pagination: { page: 2, perPage: 5, total: 12, totalPages: 3 } };
  const newUser = { username: 'bob', email: 'bob@example.com', password: 'Test@1234', firstName: 'Bob', lastName: 'Ross' };
  const changes = { email: 'new@example.com', firstName: 'New', lastName: 'Name', phone: '0911', avatarUrl: 'https://example.com/b.png' };
  const login = { usernameOrEmail: 'alice', password: 'pw', ipAddress: '10.0.0.2', userAgent: 'agent' };

  type Case = [name: string, layer: () => Record<string, unknown>, method: string, result: unknown, call: () => Promise<unknown>, args: unknown[]];
  const users = () => userService;
  const auth = () => authService;
  const filters = { page: 2, perPage: 5, role: UserRole.ADMIN, status: UserStatus.SUSPENDED };
  const cases: Case[] = [
    ['getUsers', users, 'getUsers', page, () => service.getUsers(filters), [filters]],
    ['getUserById', users, 'getUserById', user, () => service.getUserById(7), [7]],
    ['createUser', users, 'createUser', user, () => service.createUser({ ...newUser, phone: '0922', role: UserRole.ADMIN }), [{ ...newUser, phone: '0922', role: UserRole.ADMIN }]],
    ['updateUser', users, 'updateUser', user, () => service.updateUser(7, changes), [7, changes]],
    ['deleteUser', users, 'deleteUser', true, () => service.deleteUser(7), [7]],
    ['changePassword', users, 'changePassword', true, () => service.changePassword(7, { oldPassword: 'old', newPassword: 'new' }), [7, 'old', 'new']],
    ['verifyUser', users, 'verifyUser', user, () => service.verifyUser(7), [7]],
    ['updateUserStatus', users, 'updateUserStatus', user, () => service.updateUserStatus(7, UserStatus.DELETED, 9), [7, UserStatus.DELETED, 9]],
    ['login', auth, 'login', { user, tokens }, () => service.login(login), [login]],
    ['logout', auth, 'logout', true, () => service.logout('t'), ['t']],
    ['refreshToken', auth, 'refreshToken', tokens, () => service.refreshToken('r'), ['r']],
    ['validateToken', auth, 'validateToken', user, () => service.validateToken('t'), ['t']],
    ['register', auth, 'register', { user, tokens }, () => service.register(newUser), [newUser]],
    ['revokeAllTokens', auth, 'revokeAllTokens', 4, () => service.revokeAllTokens(7), [7]],
    ['getUserTokens', auth, 'getUserTokens', [session], () => service.getUserTokens(7), [7]],
    // The payload of the repository layer is JSON: dates arrive as text
    ['query', () => userRepo, 'getAll', [{ id: 1 }], () => repository.query('user', { page: 2 }), [{ page: 2 }]],
    ['getById', () => userRepo, 'getById', { id: 1 }, () => repository.getById('user', 1), [1]],
    ['create', () => userRepo, 'create', { id: 1 }, () => repository.create('user', { username: 'x' }), [{ username: 'x' }]],
    ['update', () => userRepo, 'update', { id: 1 }, () => repository.update('user', 1, { username: 'y' }), [1, { username: 'y' }]],
    ['delete', () => userRepo, 'delete', true, () => repository.delete('user', 1), [1]],
    ['count', () => userRepo, 'getCount', 6, () => repository.count('user', { status: 'ACTIVE' }), [{ status: 'ACTIVE' }]]
  ];

  it.each(cases)('%s passes on every argument and the whole result', async (_name, layer, method, result, call, args) => {
    const called = answer(layer(), method, result);
    expect(await call()).toEqual(result);
    expect(called).toHaveBeenCalledWith(...args);
    expect(wire.unknown).toEqual([]);
  });

  it('leaves out what the caller leaves out', async () => {
    const list = answer(userService, 'getUsers', page);
    await service.getUsers({ page: 1, perPage: 20 });
    expect(list).toHaveBeenCalledWith({ page: 1, perPage: 20, role: undefined, status: undefined });

    const update = answer(userService, 'updateUser', user);
    await service.updateUser(7, { phone: '0933' });
    expect(update.mock.calls[0]).toEqual([7, { phone: '0933' }]);
    expect(wire.unknown).toEqual([]);
  });

  it.each([['user', 'UserService'], ['repository', 'RepositoryService']] as const)('%s layer: HealthCheck', async (layer, name) => {
    const definition = grpc.loadPackageDefinition(protoLoader.loadSync(`./src/grpc/protos/${layer}_service.proto`, { keepCase: true, enums: String }));
    const Client = (definition.arcana as grpc.GrpcObject)[name] as grpc.ServiceClientConstructor;
    const client = new Client(urls[layer], grpc.credentials.createInsecure(), { interceptors: [interLayerAuthInterceptor(SECRET)] });
    const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
      client.HealthCheck({}, (error: Error | null, value: Record<string, unknown>) => (error ? reject(error) : resolve(value)));
    });
    client.close();
    expect(response).toMatchObject({ healthy: true, message: 'OK' });
    expect(wire.unknown).toEqual([]);
  });

  // Last: needs the calls of all tests above
  it('uses every method and every field of the .proto files', () => {
    expect([...wire.methods].filter(m => !wire.called.has(m))).toEqual([]);
    const messages = new Set([...wire.types.values()] as MessageType[]);
    const fields = [...messages].filter(m => !m.value).flatMap(m => m.field.map(f => `${m.name}.${f.name}`));
    expect(fields.length).toBeGreaterThan(50);
    expect(fields.filter(f => !wire.carried.has(f))).toEqual([]);
  });
});
