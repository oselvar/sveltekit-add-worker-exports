/// <reference path="../worker-configuration.d.ts" />

// adapter-cloudflare doesn't provide `event.platform`; routes read bindings with `import { env } from 'cloudflare:workers'`.
declare global {
	const __DEV_WORKER_PORT__: number;
}

export {};
