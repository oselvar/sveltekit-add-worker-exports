import { defineConfig } from 'vitest/config';

// Acceptance tests spawn the example apps (vite dev / vite build / wrangler
// dev) and drive them over HTTP and WebSocket. The test files run one after
// the other: the two example apps are the same code on different adapters, so
// in parallel their dev sidecars start at the same instant, and now and then
// one of them never comes up. They still use separate ports (see
// tests/acceptance/ports.ts) and private wrangler dev registries.
export default defineConfig({
	test: {
		include: ['tests/acceptance/**/*.test.ts'],
		fileParallelism: false,
		globalSetup: ['tests/acceptance/globalSetup.ts'],
		testTimeout: 60_000,
		hookTimeout: 300_000
	}
});
