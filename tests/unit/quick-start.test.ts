import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');
const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

describe('Quick start files', () => {
  it.each(['docker-compose.yml', 'deploy/docker/docker-compose.layered.yml', 'deploy/docker/docker-compose.benchmark.yml'])(
    'every image of %s has its Dockerfile', file => {
      const builds = [...read(file).matchAll(/context: (\S+)\s+dockerfile: (\S+)/g)];
      expect(builds.length).toBeGreaterThan(0);
      for (const [, context, dockerfile] of builds) {
        const target = path.join(path.dirname(file), context, dockerfile);
        expect(existsSync(target), target).toBe(true);
      }
    });

  it('every npm script named in the README exists', () => {
    const named = [...read('README.md').matchAll(/npm run ([\w:-]+)/g)].map(([, name]) => name);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter(name => !(name in scripts))).toEqual([]);
  });

  it('every compose file named in an npm script exists', () => {
    const files = Object.values(scripts).flatMap(script => [...script.matchAll(/compose -f (\S+)/g)].map(([, file]) => file));
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter(file => !existsSync(file))).toEqual([]);
  });
});
