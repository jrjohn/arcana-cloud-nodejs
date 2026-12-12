/**
 * src/grpc/grpc-server.ts over a real gRPC socket.
 *
 * Layered mode (src/index.ts) starts these servers; here the real server code
 * loads the real .proto, binds a port and is called by a real gRPC client.
 * Only the DI lookups (repositories / services) are replaced.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';

const { user, userRepo, userService } = vi.hoisted(() => {
  const user = { id: 7, username: 'alice', email: 'alice@example.com', role: 'USER', status: 'ACTIVE' };
  return {
    user,
    userRepo: { getById: vi.fn(async (id: number) => (id === 7 ? user : null)) },
    userService: { getUserById: vi.fn(async () => user) },
  };
});

vi.mock('../../../src/di/index.js', () => ({
  TOKENS: { UserDao: Symbol.for('UserDao'), UserService: Symbol.for('UserService'), AuthService: Symbol.for('AuthService') },
  resolve: (token: symbol) => (token === Symbol.for('UserDao') ? userRepo : userService),
}));

import { startRepositoryGRPCServer, startServiceGRPCServer } from '../../../src/grpc/grpc-server.js';
import { interLayerAuthInterceptor } from '../../../src/grpc/inter-layer-auth.js';

// Layered servers refuse to start without GRPC_SHARED_SECRET (no default by design);
// this suite supplies a fixed test-only value and restores the env afterwards.
const SECRET = 'unit-test-grpc-server-secret-0123456789abcdef';

const SECRET = 'unit-test-inter-layer-secret-0123456789abcdef';
const OPTS = { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true };
const REPO_PORT = 56000 + Math.floor(Math.random() * 1000);
const SVC_PORT = REPO_PORT + 1000;

function client(protoFile: string, service: string, port: number): any {
  const pkg = grpc.loadPackageDefinition(protoLoader.loadSync(protoFile, OPTS)) as any;
  return new pkg.arcana[service](`127.0.0.1:${port}`, grpc.credentials.createInsecure(), {
    interceptors: [interLayerAuthInterceptor(SECRET)],
  });
}

function call<T>(c: any, method: string, req: object): Promise<T> {
  return new Promise((resolve, reject) => {
    c.waitForReady(Date.now() + 5000, (readyErr?: Error) => {
      if (readyErr) return reject(readyErr);
      const md = new grpc.Metadata();
      md.set('x-internal-auth', SECRET);
      c[method](req, md, (err: Error | null, res: T) => (err ? reject(err) : resolve(res)));
    });
  });
}

describe('layered gRPC servers', () => {
  let repoServer: grpc.Server | undefined;
  let svcServer: grpc.Server | undefined;
  const prevSecret = process.env.GRPC_SHARED_SECRET;

  const prevSecret = process.env.GRPC_SHARED_SECRET;

  beforeAll(() => {
    process.env.GRPC_SHARED_SECRET = SECRET;
    repoServer = startRepositoryGRPCServer(REPO_PORT);
    svcServer = startServiceGRPCServer(SVC_PORT);
  });

  afterAll(() => {
    repoServer?.forceShutdown();
    svcServer?.forceShutdown();
    if (prevSecret === undefined) delete process.env.GRPC_SHARED_SECRET;
    else process.env.GRPC_SHARED_SECRET = prevSecret;
  });

  it('repository server answers GetById from the bound user repository', async () => {
    const repo = client('./src/grpc/protos/repository_service.proto', 'RepositoryService', REPO_PORT);
    const found = await call<any>(repo, 'GetById', { entity: 'user', id: 7 });
    const missing = await call<any>(repo, 'GetById', { entity: 'user', id: 8 });
    repo.close();

    expect(found.found).toBe(true);
    expect(JSON.parse(found.data).username).toBe('alice');
    expect(missing.found).toBe(false);
    expect(userRepo.getById).toHaveBeenCalledWith(7);
  });

  it('service server answers HealthCheck', async () => {
    const svc = client('./src/grpc/protos/user_service.proto', 'UserService', SVC_PORT);
    const res = await call<any>(svc, 'HealthCheck', {});
    svc.close();
    expect(res.healthy).toBe(true);
  });
});
