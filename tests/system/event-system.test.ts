import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue } from 'bullmq';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { DependencyProxy, Instance, freePort, openPrisma, openRedis, publishEvent, redisUrl, until } from './harness.js';

const PASSWORD = 'Sup3r-Secret-Pw!';
const NEW_PASSWORD = 'An0ther-Secret-Pw!';
const RATE_LIMITED = 'security.rate_limit_exceeded';
const LOCALHOST_HITS = 'security:ratelimit:127.0.0.1';

const prisma = openPrisma();
const redis = openRedis();
const running: Instance[] = [];
/** Every credential the tests used: none may be found in the audit log. */
const credentials = [PASSWORD, NEW_PASSWORD];

const start = async (env: Record<string, string | undefined> = {}) => {
  const instance = new Instance(env);
  running.push(instance);
  return instance.start();
};

async function register(instance: Instance) {
  const name = `u${randomUUID().slice(0, 8)}`;
  const res = await instance.call('POST', '/api/v1/auth/register', {
    body: { username: name, email: `${name}@test.com`, password: PASSWORD }
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const { user, tokens } = res.body.data;
  credentials.push(tokens.accessToken, tokens.refreshToken);
  return { id: user.id as number, name, email: user.email as string, token: tokens.accessToken as string };
}

async function registerAdmin(instance: Instance) {
  const admin = await register(instance);
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  return admin;
}

/** The sixth and later logins of a process within 15 minutes are rejected. */
async function rejectedLogins(instance: Instance, count: number, before: number | null = 401) {
  const login = () => instance.call('POST', '/api/v1/auth/login', { body: { usernameOrEmail: 'nobody', password: 'x' } });
  if (before) for (let i = 0; i < 5; i++) expect((await login()).status).toBe(before);
  for (let i = 0; i < count; i++) expect((await login()).status).toBe(429);
}

const audited = (eventType: string, userId?: number) => prisma.auditLog.findMany({ where: { eventType, userId } });
const jobs = async (queue: string, field: string) => {
  const keys = (await redis.keys(`bull:${queue}:*`)).filter(key => /:(\d+|user-registration-\d+)$/.test(key));
  return (await Promise.all(keys.map(key => redis.hget(key, field)))).filter(value => value !== null);
};
const welcomeMails = async (email: string) => (await jobs('background-high', 'data')).filter(data => data.includes(`"to":"${email}"`));

afterEach(async context => {
  if (context.task.result?.state === 'fail') {
    for (const instance of running) console.error(instance.log.split('\n').filter(line => /"level":"(warn|error)"/.test(line)).join('\n'));
  }
  await Promise.all(running.splice(0).map(instance => instance.stop()));
  await prisma.auditLog.deleteMany({ where: { eventType: { in: [RATE_LIMITED, 'security.alert'] } } });
  await redis.flushdb();
});

afterAll(async () => {
  await prisma.$disconnect();
  redis.disconnect();
});

describe('Event system of the running server', () => {
  it('handles an event once with two instances, and tells the other instance', async () => {
    const [a, b] = [await start(), await start()];
    const user = await register(a);

    const [entry] = await until('the audit entry', async () => {
      const rows = await audited('user.registered', user.id);
      return rows.length > 0 && rows;
    });
    expect(entry.payload).toEqual({ userId: user.id, username: user.name, email: user.email });

    const ttl = await redis.ttl(`event:processed:${entry.eventId}`);
    expect(ttl).toBeGreaterThan(86000);
    expect(ttl).toBeLessThanOrEqual(86400);

    const received = `"eventId":"${entry.eventId}","eventType":"user.registered","msg":"Event received from another instance"`;
    await until('the event in the other instance', () => b.log.includes(received));
    await until('the welcome job', async () => (await welcomeMails(user.email)).length > 0);
    await sleep(1000);
    expect(a.log).not.toContain(received);
    expect(await audited('user.registered', user.id)).toHaveLength(1);
    expect(await welcomeMails(user.email)).toHaveLength(1);
  });

  it('counts rejected requests in Redis for an hour, once each', async () => {
    const [a] = [await start(), await start()];
    await rejectedLogins(a, 3);
    await until('three audit entries', async () => (await audited(RATE_LIMITED)).length === 3);
    await sleep(500);
    expect(await redis.get(LOCALHOST_HITS)).toBe('3');
    const ttl = await redis.ttl(LOCALHOST_HITS);
    expect(ttl).toBeGreaterThan(3500);
    expect(ttl).toBeLessThanOrEqual(3600);
  });

  it('sends one security alert to the webhook when an address keeps being rejected', async () => {
    const received: any[] = [];
    const receiver = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; }).on('end', () => {
        received.push(JSON.parse(body));
        res.statusCode = received.length === 1 ? 500 : 200; // the first delivery fails and is repeated
        res.end();
      });
    }).listen(0, '127.0.0.1');
    await new Promise(resolve => receiver.once('listening', resolve));
    try {
      const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook/secret-path`;
      const instance = await start({ SECURITY_WEBHOOK_URL: url });
      await rejectedLogins(instance, 14);
      await until('the repeated delivery', () => received.length === 2);
      await sleep(1500);
      expect(received).toHaveLength(2);
      expect(received[1]).toEqual(received[0]);
      expect(received[0]).toMatchObject({ type: 'security_alert', severity: 'high', ipAddress: '127.0.0.1' });
      expect(await audited('security.alert')).toHaveLength(1);
      expect(instance.log).not.toContain('secret-path');
    } finally {
      receiver.close();
    }
  });

  it('skips an event id that was processed before, by concurrent instances and after a restart', async () => {
    const eventId = randomUUID();
    const payload = { ipAddress: '203.0.113.9', endpoint: 'POST /x', limit: 5 };
    await Promise.all([publishEvent(eventId, payload), publishEvent(eventId, payload)]);
    await publishEvent(eventId, payload);
    expect(await redis.get('security:ratelimit:203.0.113.9')).toBe('1');
    expect(await audited(RATE_LIMITED)).toHaveLength(1);
  });

  it('writes the audit entries of a database outage afterwards, also after a restart', async () => {
    const proxy = new DependencyProxy();
    await proxy.open();
    const instance = await start({ DATABASE_URL: proxy.url });
    await rejectedLogins(instance, 0);

    await proxy.close();
    await rejectedLogins(instance, 2, null); // answered although the database is away
    await until('the retries', async () => {
      const keys = await redis.keys('bull:events-audit:audit-*');
      return keys.filter(key => !key.endsWith(':lock')).length === 2;
    });
    expect(await audited(RATE_LIMITED)).toHaveLength(0);

    await instance.stop('SIGKILL');
    await instance.start(); // starts although the database is away
    expect(await audited(RATE_LIMITED)).toHaveLength(0);

    await proxy.open();
    // BullMQ gives the jobs of a killed worker to another one after 30 to 60 seconds; then they wait for their next attempt
    await until('both audit entries', async () => (await audited(RATE_LIMITED)).length === 2, 150000);
    await register(instance); // and the server works again
    await instance.stop();
    await proxy.close();
  }, 240000);

  it('keeps a failed event through a restart until an administrator replays it', async () => {
    let instance = await start();
    const admin = await registerAdmin(instance);
    const nobody = await register(instance);

    // Break the job that the handler of the next registration wants to create
    const obstacle = `bull:background-high:user-registration-${nobody.id + 1}`;
    await redis.set(obstacle, 'not a job');
    const user = await register(instance);
    expect(user.id).toBe(nobody.id + 1);
    const status = async () => (await instance.call('GET', '/api/v1/admin/events', { token: admin.token })).body.data;
    await until('the dead letter', async () => (await status()).deadLetterEvents > 0);
    await sleep(1500);
    expect(await status()).toEqual({ pendingEvents: 0, deadLetterEvents: 1, failedAuditWrites: 0 });

    await instance.stop('SIGKILL');
    instance = await start();
    await redis.del(obstacle);
    const replay = (token?: string) => instance.call('POST', '/api/v1/admin/events/replay', { token });
    expect((await replay()).status).toBe(401);
    expect((await replay(nobody.token)).status).toBe(403);
    expect(await status()).toMatchObject({ deadLetterEvents: 1 });

    const answers = await Promise.all([replay(admin.token), replay(admin.token)]);
    expect(answers.map(answer => answer.status)).toEqual([200, 200]);
    await until('the welcome job', async () => (await welcomeMails(user.email)).length > 0);
    await sleep(1000);
    expect(await welcomeMails(user.email)).toHaveLength(1);
    expect(await status()).toEqual({ pendingEvents: 0, deadLetterEvents: 0, failedAuditWrites: 0 });
    expect(await audited('user.registered', user.id)).toHaveLength(1);
    expect((await replay(admin.token)).body.data).toEqual({ events: 0, auditEntries: 0 });
  });

  it('records which administrator changed a status', async () => {
    const instance = await start();
    const [admin, user] = [await registerAdmin(instance), await register(instance)];
    const res = await instance.call('PUT', `/api/v1/users/${user.id}/status`, { token: admin.token, body: { status: 'SUSPENDED' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [entry] = await audited('user.status_changed', user.id);
    expect(entry.payload).toMatchObject({ userId: user.id, changedBy: admin.id });
  });

  it('is not ready while MySQL or Redis is unreachable, and stays alive', async () => {
    const [mysql, redisProxy] = [new DependencyProxy(), new DependencyProxy(redisUrl)];
    await mysql.open();
    await redisProxy.open();
    const instance = await start({ DATABASE_URL: mysql.url, REDIS_URL: redisProxy.url });
    const ready = async () => {
      const { status, body } = await instance.call('GET', '/health/ready');
      return `${status} ${body.checks.mysql} ${body.checks.redis}`;
    };
    const becomes = (state: string) => until(state, async () => await ready() === state);
    await becomes('200 up up');
    try {
      for (const [proxy, state] of [[mysql, '503 down up'], [redisProxy, '503 up down']] as const) {
        await proxy.close();
        const started = Date.now();
        expect(await ready()).toBe(state);
        expect(Date.now() - started).toBeLessThan(2900);
        expect((await instance.call('GET', '/health/live')).status).toBe(200);
        await proxy.open();
        await becomes('200 up up');
      }
    } finally {
      await instance.stop();
      await mysql.close();
      await redisProxy.close();
    }
  });

  it('audits without Redis, and answers 503 for a replay', async () => {
    const instance = await start({ REDIS_URL: undefined });
    const admin = await registerAdmin(instance);
    expect(await audited('user.registered', admin.id)).toHaveLength(1);
    expect((await instance.call('POST', '/api/v1/admin/events/replay', { token: admin.token })).status).toBe(503);
  });

  it('answers a registration although Redis refuses to store the job', async () => {
    const instance = await start();
    await redis.config('SET', 'min-replicas-to-write', '1'); // every write is refused, as with a full disk
    try {
      const user = await register(instance);
      expect(await audited('user.registered', user.id)).toHaveLength(1);
      expect(instance.log).toContain('Event could not be queued');
    } finally {
      await redis.config('SET', 'min-replicas-to-write', '0');
    }
  });

  it('works the same in a layered gRPC deployment', async () => {
    const [servicePort, repositoryPort] = [await freePort(), await freePort()];
    const layer = (name: string, env: Record<string, string>) => start({
      DEPLOYMENT_MODE: 'layered', DEPLOYMENT_LAYER: name, COMMUNICATION_PROTOCOL: 'grpc',
      SERVICE_URLS: `127.0.0.1:${servicePort}`, REPOSITORY_URLS: `127.0.0.1:${repositoryPort}`, ...env
    });
    await layer('repository', { GRPC_PORT: String(repositoryPort) });
    await layer('service', { GRPC_PORT: String(servicePort) });
    const controller = await layer('controller', {});

    const user = await register(controller);
    await rejectedLogins(controller, 1);
    await until('the rejection', async () => (await audited(RATE_LIMITED)).length > 0);
    await until('the welcome job', async () => (await welcomeMails(user.email)).length > 0);
    await sleep(1000);
    expect(await welcomeMails(user.email)).toHaveLength(1);
    expect(await audited('user.registered', user.id)).toHaveLength(1);
    expect(await redis.get(LOCALHOST_HITS)).toBe('1');

    const admin = await registerAdmin(controller);
    const change = await controller.call('PUT', `/api/v1/users/${user.id}/status`, { token: admin.token, body: { status: 'SUSPENDED' } });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect(change.body.data).toMatchObject({ status: 'SUSPENDED', role: 'USER' });
    const [entry] = await audited('user.status_changed', user.id);
    expect(entry.payload).toMatchObject({ userId: user.id, changedBy: admin.id });
  });

  it.each(['repository', 'service'])('stops a %s layer that cannot open its gRPC port', async layer => {
    const other = createNetServer().listen(0, '0.0.0.0');
    await new Promise(resolve => other.once('listening', resolve));
    const instance = new Instance({
      DEPLOYMENT_MODE: 'layered', DEPLOYMENT_LAYER: layer, COMMUNICATION_PROTOCOL: 'grpc',
      GRPC_PORT: String((other.address() as AddressInfo).port)
    });
    running.push(instance);
    try {
      await instance.start().catch(() => undefined); // it may answer once before it stops
      await until('the server to stop', () => instance.log.includes('Server exited: 1'), 10000);
      expect(instance.log).toContain('gRPC server failed to bind');
    } finally {
      other.close();
    }
  });

  it('never writes a password or token to the audit log', async () => {
    const instance = await start();
    const user = await register(instance);
    const login = await instance.call('POST', '/api/v1/auth/login', {
      body: { usernameOrEmail: user.name, password: PASSWORD }
    });
    const { accessToken, refreshToken } = login.body.data.tokens;
    credentials.push(accessToken, refreshToken);
    const change = await instance.call('PUT', `/api/v1/users/${user.id}/password`, {
      token: accessToken, body: { oldPassword: PASSWORD, newPassword: NEW_PASSWORD }
    });
    expect(change.status, JSON.stringify(change.body)).toBe(200);
    expect((await instance.call('POST', '/api/v1/auth/logout', { token: accessToken })).status).toBe(200);

    const types = ['user.registered', 'user.logged_in', 'user.password_changed', 'user.logged_out'];
    await until('an entry of each kind', async () => {
      const rows = await prisma.auditLog.findMany({ where: { userId: user.id } });
      return types.every(type => rows.some(row => row.eventType === type));
    });
    // An event that carries a token by mistake
    await publishEvent(randomUUID(), { ipAddress: '203.0.113.9', endpoint: `GET /x?t=${accessToken}`, limit: 5 });
    expect(await audited(RATE_LIMITED)).toHaveLength(1);
    const users = await prisma.user.findMany();
    const everything = JSON.stringify(await prisma.auditLog.findMany());
    for (const secret of [...credentials, ...users.map(row => row.passwordHash)]) {
      expect(everything.includes(secret)).toBe(false);
      expect(instance.log.includes(secret)).toBe(false);
    }
  });

  it('deletes only expired tokens in the hourly cleanup', async () => {
    const user = await register(await start());
    const token = (expiresAt: Date) => prisma.oAuthToken.create({
      data: { userId: user.id, accessToken: randomUUID(), refreshToken: randomUUID(), expiresAt }
    });
    const expired = await token(new Date(Date.now() - 60000));
    const valid = await token(new Date(Date.now() + 60000));

    const queue = new Queue('scheduled-tasks', { connection: { url: redisUrl } });
    await queue.add('cleanup-expired-tokens', { triggeredAt: new Date().toISOString() });
    await queue.close();

    await until('the cleanup', async () => (await prisma.oAuthToken.count({ where: { id: expired.id } })) === 0, 20000);
    expect(await prisma.oAuthToken.count({ where: { id: valid.id } })).toBe(1);
  });

  it('stops cleanly on SIGTERM', async () => {
    const instance = await start();
    await register(instance);
    expect(await instance.stop('SIGTERM')).toBe(0);
    expect(instance.log).not.toContain('"level":"error"');
  });
});
