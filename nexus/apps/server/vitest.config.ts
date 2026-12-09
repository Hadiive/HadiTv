import { defineConfig } from 'vitest/config';

// Integration tests share one PostgreSQL database (schema is reset per file), so files run one at a time.
export default defineConfig({
  test: { fileParallelism: false, testTimeout: 20_000, hookTimeout: 60_000 },
});
