import { execSync } from 'node:child_process';
import { config as loadEnv } from 'dotenv';

export default function setup() {
  const env = loadEnv({ path: '.env.test' }).parsed ?? {};
  execSync('npx prisma migrate deploy', { env: { ...process.env, ...env }, stdio: 'ignore' });
}
