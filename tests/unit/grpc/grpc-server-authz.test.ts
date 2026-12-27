/**
 * Inter-layer gRPC access control — end-to-end against a real gRPC server on an
 * ephemeral port (DI is mocked; transport, metadata and credentials are real).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import {
  APIException, AuthenticationError, ConflictError, ServiceUnavailableError
} from '../../../src/utils/exceptions.js';

const SECRET = 'unit-test-inter-layer-secret-0123456789abcdef';

const storedToken = {
  id: 7,
  userId: 1,
  accessToken: 'RAW-ACCESS-TOKEN-VALUE',
  refreshToken: 'RAW-REFRESH-TOKEN-VALUE',
  tokenType: 'Bearer',
  expiresAt: new Date('2030-01-01T00:00:00Z'),
  clientName: null,
  ipAddress: '10.0.0.1',
  userAgent: 'ua',
  isRevoked: false,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

const authService = { login: vi.fn(), getUserTokens: vi.fn(async () => [storedToken]) };
const userService = { deleteUser: vi.fn(async () => true), updateUserStatus: vi.fn(async () => ({ id: 1, status: 'SUSPENDED' })) };

vi.mock('../../../src/di/index.js', () => ({
  TOKENS: { AuthService: 'AuthService', UserService: 'UserService', UserDao: 'UserDao' },
  resolve: (t: string) => (t === 'AuthService' ? authService : userService),
}));

const { startServiceGRPCServer } = await import('../../../src/grpc/grpc-server.js');
const { GRPCServiceCommunicationImpl } = await import('../../../src/communication/impl/grpc.impl.js');

function waitBound(server: grpc.Server): Promise<number> {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    const poll = () => {
      // @ts-expect-error internal: bound ports are only exposed via the bind callback
      const ports = [...(server.boundPorts?.values?.() ?? [])];
      const p = ports[0]?.portNumber;
      if (p) return res(p);
      if (Date.now() - t0 > 5000) return rej(new Error('bind timeout'));
      setTimeout(poll, 20);
    };
    poll();
  });
}

function call(client: any, method: string, req: object, md?: grpc.Metadata): Promise<any> {
  return new Promise((resolve, reject) => {
    client[method](req, md ?? new grpc.Metadata(), (err: any, res: any) => (err ? reject(err) : resolve(res)));
  });
}

describe('service-layer gRPC access control', () => {
  let server: grpc.Server;
  let client: any;
  let addr = '';
  const prev = process.env.GRPC_SHARED_SECRET;

  beforeAll(async () => {
    process.env.GRPC_SHARED_SECRET = SECRET;
    server = startServiceGRPCServer(0);
    const port = await waitBound(server);
    const def = protoLoader.loadSync('./src/grpc/protos/user_service.proto', { keepCase: true, defaults: true });
    const Svc = (grpc.loadPackageDefinition(def).arcana as any).UserService;
    addr = `127.0.0.1:${port}`;
    client = new Svc(addr, grpc.credentials.createInsecure());
  });

  afterAll(() => {
    client?.close();
    server?.forceShutdown();
    if (prev === undefined) delete process.env.GRPC_SHARED_SECRET;
    else process.env.GRPC_SHARED_SECRET = prev;
  });

  const withKey = (k: string) => {
    const md = new grpc.Metadata();
    md.set('x-internal-auth', k);
    return md;
  };

  it('passes on which administrator changes a status, and refuses a change without one or without a status', async () => {
    const res = await call(client, 'UpdateUserStatus', { user_id: 1, status: 'USER_STATUS_SUSPENDED', changed_by: 9 }, withKey(SECRET));
    expect(res.status).toBe(3); // USER_STATUS_SUSPENDED; this client reads enums as numbers
    expect(userService.updateUserStatus).toHaveBeenCalledWith(1, 'SUSPENDED', 9);

    userService.updateUserStatus.mockClear();
    for (const request of [{ user_id: 1, status: 'USER_STATUS_SUSPENDED' }, { user_id: 1, changed_by: 9 }]) {
      await expect(call(client, 'UpdateUserStatus', request, withKey(SECRET)))
        .rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    }
    expect(userService.updateUserStatus).not.toHaveBeenCalled();
  });

  it('rejects calls without the shared secret', async () => {
    await expect(call(client, 'DeleteUser', { user_id: 1 })).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(call(client, 'GetUserTokens', { user_id: 1 })).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    expect(userService.deleteUser).not.toHaveBeenCalled();
  });

  it('rejects calls with a wrong shared secret', async () => {
    await expect(call(client, 'DeleteUser', { user_id: 1 }, withKey('wrong'))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
    await expect(call(client, 'UpdateUserStatus', { user_id: 1, status: 'ACTIVE' }, withKey(SECRET + 'x'))).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it('accepts calls with the correct shared secret', async () => {
    const res = await call(client, 'DeleteUser', { user_id: 1 }, withKey(SECRET));
    expect(res.success).toBe(true);
  });

  it('upper-layer client attaches the secret automatically', async () => {
    const ok = new GRPCServiceCommunicationImpl([addr], SECRET);
    await expect(ok.deleteUser(1)).resolves.toBe(true);
    const bad = new GRPCServiceCommunicationImpl([addr], 'another-secret-that-is-long-enough-000000');
    await expect(bad.deleteUser(1)).rejects.toMatchObject({ code: grpc.status.UNAUTHENTICATED });
  });

  it.each([
    [new AuthenticationError('Invalid credentials'), 401, 'AUTHENTICATION_ERROR'],
    [new ConflictError('Email already exists'), 409, 'CONFLICT']
  ])('gives the caller the status of a refused request: %s', async (refusal, statusCode, errorCode) => {
    authService.login.mockRejectedValueOnce(refusal);
    const error = await new GRPCServiceCommunicationImpl([addr], SECRET)
      .login({ usernameOrEmail: 'nobody', password: 'x' }).catch(e => e);
    expect(error).toBeInstanceOf(APIException);
    expect(error).toMatchObject({ statusCode, errorCode, message: refusal.message });
  });

  it.each([new Error('database gone'), new ServiceUnavailableError()])('keeps failures of the layer internal: %s', async failure => {
    authService.login.mockRejectedValueOnce(failure);
    const error = await new GRPCServiceCommunicationImpl([addr], SECRET)
      .login({ usernameOrEmail: 'nobody', password: 'x' }).catch(e => e);
    expect(error).not.toBeInstanceOf(APIException);
    expect(error.code).toBe(grpc.status.INTERNAL);
  });

  it('GetUserTokens never returns raw token values', async () => {
    const res = await call(client, 'GetUserTokens', { user_id: 1 }, withKey(SECRET));
    expect(res.tokens).toHaveLength(1);
    expect(res.tokens[0].id).toBe(7);
    expect(res.tokens[0].is_revoked).toBe(false);
    expect(res.tokens[0].expires_at).toBe('2030-01-01T00:00:00.000Z');
    const wire = JSON.stringify(res);
    expect(wire).not.toContain('RAW-ACCESS-TOKEN-VALUE');
    expect(wire).not.toContain('RAW-REFRESH-TOKEN-VALUE');
  });
});

describe('gRPC server refuses to start without a shared secret', () => {
  it.each([undefined, '', 'too-short'])('GRPC_SHARED_SECRET=%s → throws', (v) => {
    const prev = process.env.GRPC_SHARED_SECRET;
    if (v === undefined) delete process.env.GRPC_SHARED_SECRET;
    else process.env.GRPC_SHARED_SECRET = v;
    try {
      expect(() => startServiceGRPCServer(0)).toThrow(/GRPC_SHARED_SECRET/);
    } finally {
      if (prev === undefined) delete process.env.GRPC_SHARED_SECRET;
      else process.env.GRPC_SHARED_SECRET = prev;
    }
  });
});
