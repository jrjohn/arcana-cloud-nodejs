import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaClient } from '@prisma/client';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { Redis } from 'ioredis';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required: see "Running Tests" in README.md`);
  return value;
}

/** Both must be empty at the start: global-setup.ts checks it. */
export const databaseUrl = required('SYSTEM_TEST_DATABASE_URL');
export const redisUrl = required('SYSTEM_TEST_REDIS_URL');

export const openRedis = () => new Redis(redisUrl);
export const openPrisma = () => new PrismaClient({
  adapter: new PrismaMariaDb(databaseUrl.replace(/^mysql:/, 'mariadb:'))
});

/** One secret for all instances of a test run, as in a real deployment. */
const secrets = {
  JWT_SECRET: randomBytes(32).toString('hex'),
  GRPC_SHARED_SECRET: randomBytes(32).toString('hex')
};

/**
 * A port that a server can open on all addresses. A port that is only free on 127.0.0.1 is not enough: on Linux
 * it may be the local port of a connection to the database, and then the gRPC server cannot open it.
 */
export async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, '0.0.0.0');
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

/** Polls until `check` returns something other than undefined, false or null. */
export async function until<T>(what: string, check: () => Promise<T> | T, timeoutMs = 60000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await check();
    if (result !== undefined && result !== null && result !== false) return result as NonNullable<T>;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for: ${what}`);
}

/** One server process, started with the command of the image: `node dist/index.js`. */
export class Instance {
  log = '';
  private process?: ChildProcess;
  private url = '';

  constructor(private readonly env: Record<string, string | undefined> = {}) {}

  async start(): Promise<this> {
    const port = this.env.PORT ?? String(await freePort());
    this.url = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH, NODE_ENV: 'production', LOG_LEVEL: 'debug', DOTENV_CONFIG_QUIET: 'true',
      ...secrets, DATABASE_URL: databaseUrl, REDIS_URL: redisUrl, HOST: '127.0.0.1', ...this.env, PORT: port
    };
    const child = spawn(process.execPath, ['dist/index.js'], { env });
    this.process = child;
    child.stdout.on('data', chunk => { this.log += chunk; });
    child.stderr.on('data', chunk => { this.log += chunk; });
    child.once('exit', (code, signal) => { this.log += `\n{"level":"warn","msg":"Server exited: ${signal ?? code}"}\n`; });
    await until('the server to start', async () => {
      if (child.exitCode !== null) throw new Error(`Server exited:\n${this.log}`);
      return fetch(`${this.url}/health`).then(res => res.ok, () => false);
    }).catch(error => { throw new Error(`${error.message}\n${this.log}`); });
    return this;
  }

  async stop(signal: NodeJS.Signals = 'SIGKILL'): Promise<number | null> {
    const child = this.process;
    if (!child || child.exitCode !== null || child.signalCode !== null) return child?.exitCode ?? null;
    const exited = new Promise<number | null>(resolve => child.once('exit', resolve));
    child.kill(signal);
    return exited;
  }

  async call(method: string, path: string, options: { body?: unknown; token?: string } = {}) {
    const res = await fetch(`${this.url}${path}`, {
      method,
      headers: {
        connection: 'close',
        'content-type': 'application/json',
        ...(options.token && { authorization: `Bearer ${options.token}` })
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
    return { status: res.status, body: await res.json() as any };
  }
}

/** Runs a script that uses the compiled server modules, as a further instance would. */
export async function publishEvent(eventId: string, payload: object): Promise<void> {
  const child = spawn(process.execPath, ['tests/system/publish-event.mjs', eventId, JSON.stringify(payload)], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', ...secrets, DATABASE_URL: databaseUrl, REDIS_URL: redisUrl }
  });
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  const code = await new Promise(resolve => child.once('exit', resolve));
  if (code !== 0) throw new Error(`publish-event.mjs failed:\n${log}`);
}

/** A TCP proxy in front of the database or Redis: closing it makes the target unreachable. */
export class DependencyProxy {
  private readonly target: URL;
  private readonly sockets = new Set<net.Socket>();
  private server?: net.Server;
  private port = 0;

  constructor(targetUrl: string = databaseUrl) {
    this.target = new URL(targetUrl);
  }

  async open(): Promise<void> {
    this.port ||= await freePort();
    this.server = net.createServer(client => {
      const upstream = net.connect(Number(this.target.port || (this.target.protocol === 'redis:' ? 6379 : 3306)), this.target.hostname);
      for (const socket of [client, upstream]) {
        this.sockets.add(socket);
        socket.on('error', () => socket.destroy());
        socket.on('close', () => { client.destroy(); upstream.destroy(); this.sockets.delete(socket); });
      }
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>(resolve => this.server!.listen(this.port, '127.0.0.1', resolve));
  }

  async close(): Promise<void> {
    const closed = new Promise(resolve => this.server!.close(resolve));
    this.sockets.forEach(socket => socket.destroy());
    await closed;
  }

  get url(): string {
    const url = new URL(this.target);
    url.hostname = '127.0.0.1';
    url.port = String(this.port);
    return url.href;
  }
}
