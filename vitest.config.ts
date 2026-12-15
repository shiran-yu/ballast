import { defineConfig } from 'vitest/config';

// ML-DSA keygen and signing are CPU-heavy; on a busy machine the 5 s default timeout is too tight.
export default defineConfig({ test: { root: '.', include: ['test/**/*.test.ts'], testTimeout: 30_000 } });
