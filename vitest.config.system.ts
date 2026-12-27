import { defineConfig } from 'vitest/config';

// System tests: start the compiled server (dist/index.js) as the image does, against a real
// MySQL and Redis. Run by Jenkins stage "Unit Tests" through docker-compose.test.yml.
export default defineConfig({
  test: {
    include: ['tests/system/**/*.test.ts'],
    globalSetup: ['tests/system/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 90000,
    hookTimeout: 90000,
    reporters: ['verbose']
  }
});
