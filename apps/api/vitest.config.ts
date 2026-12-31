import { defineConfig } from 'vitest/config';
import { config as loadEnv } from 'dotenv';
import { testDatabaseUrl } from './test/database-url.js';

const testEnv = loadEnv({ path: '.env.test' }).parsed ?? {};

export default defineConfig({
  test: {
    env: { LOG_LEVEL: 'silent', ...testEnv, DATABASE_URL: testDatabaseUrl() },
    globalSetup: './test/global-setup.ts',
    setupFiles: ['./test/setup.ts'],
    fileParallelism: false, // test files share this checkout's database
    testTimeout: 20_000,
  },
});
