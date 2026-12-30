import { defineConfig } from 'vitest/config';
import { config as loadEnv } from 'dotenv';

const testEnv = loadEnv({ path: '.env.test' }).parsed ?? {};

export default defineConfig({
  test: {
    env: testEnv,
    globalSetup: './test/global-setup.ts',
    setupFiles: ['./test/setup.ts'],
    fileParallelism: false, // tests share one database
    testTimeout: 20_000,
  },
});
