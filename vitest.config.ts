import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      main: './src/index.ts',
      miniflare: {
        compatibilityDate: '2026-09-01',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: ['DB'],
        durableObjects: {
          QUEUE: { className: 'QueueDO', useSQLite: true },
          AUTH: { className: 'AuthDO', useSQLite: true },
        },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          BOOTSTRAP_TOKEN: 'test-only-bootstrap-token-0000',
        },
      },
    }),
  ],
  test: { setupFiles: ['./test/setup.ts'], testTimeout: 60_000 },
}));
