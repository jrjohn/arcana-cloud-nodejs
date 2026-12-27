import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { databaseUrl, openPrisma, openRedis } from './harness.js';

const bin = (name: string, args: string[]) => execFileSync(
  `node_modules/.bin/${name}`, args, { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe' }
);

/** Compiles the server and creates the tables. Fails, never skips, without an empty MySQL and Redis. */
export default async function setup(): Promise<void> {
  try {
    bin('tsc', ['--build', '--force']);
  } catch (error) {
    throw new Error(`Build failed:\n${(error as { stdout: Buffer }).stdout}`);
  }

  for (let attempt = 1; ; attempt++) {
    try {
      bin('prisma', ['db', 'push']);
      break;
    } catch (error) {
      if (attempt === 30) throw new Error(`No database for the system tests:\n${(error as { stderr: Buffer }).stderr}`);
      await sleep(2000);
    }
  }

  const prisma = openPrisma();
  const redis = openRedis();
  try {
    const rows = await prisma.user.count() + await prisma.auditLog.count() + await redis.dbsize();
    if (rows > 0) throw new Error('The system tests only run on an empty MySQL database and an empty Redis database');
  } finally {
    redis.disconnect();
    await prisma.$disconnect();
  }
}
