import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
	type ManagedProcess,
	postWithRetry,
	runToCompletion,
	startProcess,
	waitForHttp,
	waitForPortClosed,
	WsClient
} from './helpers';
import type { AppPorts } from './ports';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

export interface App extends AppPorts {
	name: string;
	/**
	 * Where the adapter writes the Worker entry, relative to
	 * `.svelte-kit/cloudflare`. adapter-cloudflare 9 (example) writes
	 * `worker/index.js`, apart from the public assets; adapter-cloudflare 8
	 * (example-adapter-8) writes `_worker.js` in with the assets, so the plugin
	 * has to list its outputs in `.assetsignore`.
	 */
	workerEntry: 'worker/index.js' | '_worker.js';
}

const uniqueRoom = () => `room-${randomUUID()}`;
const botReply = (message: string) => `🤖 I heard you say: "${message}"`;

/**
 * Defines the dev-mode and built-mode suites for one example app.
 *
 * - **dev mode**: `vite dev` with the plugin's wrangler sidecar. Verifies
 *   the DO echo + workflow reply over WebSocket against the sidecar, that
 *   `+server.ts` routes reach the sidecar's DO/Workflow bindings through
 *   `env` bindings (dev-registry routing), and the `/__scheduled` endpoint.
 * - **built mode**: `vite build` then `wrangler dev` serving the merged
 *   Worker entry (the exact bundle that gets deployed). Verifies the same
 *   behavior through the production worker, plus the build artifacts.
 *
 * Each app gets its own ports (see ports.ts) and a private wrangler dev
 * registry, so the apps can run in parallel: both register the same worker
 * name, and in a shared registry one app's `env` bindings would reach the
 * other app's sidecar.
 */
export function defineAppSuites(app: App): void {
	let registryPath: string;
	const env = () => ({
		WRANGLER_REGISTRY_PATH: registryPath,
		// Lets the vars below override wrangler.jsonc `vars`, in both the
		// sidecar and `wrangler dev`.
		CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
		// BotWorkflow sleeps 2s by default to demo durable sleep; 8 tests wait
		// for its reply.
		BOT_THINK_SECONDS: '0'
	});

	beforeAll(async () => {
		registryPath = await mkdtemp(join(tmpdir(), 'wrangler-registry-'));
	});

	afterAll(async () => {
		await rm(registryPath, { recursive: true, force: true });
	});

	const dir = join(ROOT, app.name);

	describe(`${app.name} — dev mode (vite dev + wrangler sidecar)`, () => {
		const viteUrl = `http://localhost:${app.vitePort}`;
		const sidecarUrl = `http://localhost:${app.sidecarPort}`;
		let proc: ManagedProcess;

		beforeAll(async () => {
			// Start like a fresh checkout (as in CI): a killed earlier run can leave
			// these behind and hide ordering bugs in who writes vs reads them.
			for (const file of ['.platform-proxy-wrangler.jsonc', '.dev-worker-wrangler.jsonc']) {
				await rm(join(dir, file), { force: true });
			}
			proc = startProcess(
				['vite', 'dev', '--port', String(app.vitePort), '--strictPort'],
				dir,
				env()
			);
			try {
				await waitForHttp(`${viteUrl}/`, 120_000, (res) => res.ok);
				// The sidecar's fetch handler 404s on "/" — any response means it's up.
				await waitForHttp(`${sidecarUrl}/`, 60_000);
			} catch (error) {
				await proc.kill();
				throw new Error(`${error}\n--- vite dev output ---\n${proc.output()}`);
			}
		});

		// On failure, print what the server logged — a route's 500 only says
		// "Internal Error" to the client.
		beforeEach(({ onTestFailed }) => {
			onTestFailed(() => {
				console.error(`--- ${app.name} vite dev output (last 8000 chars) ---\n${proc?.output().slice(-8000)}`);
			});
		});

		afterAll(async () => {
			await proc?.kill();
			await waitForPortClosed(`${sidecarUrl}/`, 30_000);
			await waitForPortClosed(`${viteUrl}/`, 30_000);
		});

		test('serves the app page', async () => {
			const res = await fetch(`${viteUrl}/`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain('Echo Chat');
		});

		test('Durable Object echoes over WebSocket and the Workflow replies', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('hello');
				// Echo proves the EchoDO named export runs in the sidecar; the bot
				// reply proves BotWorkflow ran and called back into the DO via RPC.
				await ws.waitFor((m) => m === 'hello', 15_000);
				await ws.waitFor((m) => m === botReply('hello'), 30_000);
			} finally {
				ws.close();
			}
		});

		test('+server.ts route reaches the DO via env (dev registry)', async () => {
			const room = uniqueRoom();
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${room}`);
			try {
				const res = await postWithRetry(`${viteUrl}/api/say/${room}`, 'hi from the route');
				expect(await res.text()).toBe('ok');
				await ws.waitFor((m) => m === '🤖 hi from the route', 15_000);
			} finally {
				ws.close();
			}
		});

		test('+server.ts route creates a Workflow via env (dev registry)', async () => {
			const room = uniqueRoom();
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${room}`);
			try {
				const res = await postWithRetry(`${viteUrl}/api/bot/${room}`, 'ping');
				expect(await res.text()).toMatch(/\S/); // the workflow instance id
				await ws.waitFor((m) => m === botReply('ping'), 30_000);
			} finally {
				ws.close();
			}
		});

		test('scheduled handler can be fired through the sidecar', async () => {
			const res = await fetch(`${sidecarUrl}/__scheduled?cron=*+*+*+*+*`);
			expect(res.status).toBe(200);
		});

		test('DO replies with the imported .sql module (wrangler default rules)', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('/sql');
				await ws.waitFor((m) => m.includes('hello from sql'), 15_000);
			} finally {
				ws.close();
			}
		});

		test('DO replies with the imported .frag module (user-defined rule)', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('/frag');
				await ws.waitFor((m) => m.includes('hello from frag'), 15_000);
			} finally {
				ws.close();
			}
		});
	});

	describe(`${app.name} — built mode (vite build + wrangler dev)`, () => {
		const baseUrl = `http://localhost:${app.previewPort}`;
		const outDir = join(dir, '.svelte-kit', 'cloudflare');
		let proc: ManagedProcess;

		beforeAll(async () => {
			await rm(outDir, { recursive: true, force: true });
			await runToCompletion(['vite', 'build'], dir);
			proc = startProcess(
				[
					'wrangler',
					'dev',
					'--port',
					String(app.previewPort),
					'--inspector-port',
					String(app.inspectorPort)
				],
				dir,
				env()
			);
			try {
				await waitForHttp(`${baseUrl}/`, 120_000, (res) => res.ok);
			} catch (error) {
				await proc.kill();
				throw new Error(`${error}\n--- wrangler dev output ---\n${proc.output()}`);
			}
		});

		// On failure, print what the server logged — a route's 500 only says
		// "Internal Error" to the client.
		beforeEach(({ onTestFailed }) => {
			onTestFailed(() => {
				console.error(`--- ${app.name} wrangler dev output (last 8000 chars) ---\n${proc?.output().slice(-8000)}`);
			});
		});

		afterAll(async () => {
			await proc?.kill();
			await waitForPortClosed(`${baseUrl}/`, 30_000);
		});

		test(`merges the named exports into ${app.workerEntry}`, async () => {
			const workerDir = dirname(join(outDir, app.workerEntry));
			const worker = await readFile(join(outDir, app.workerEntry), 'utf-8');
			expect(worker).toContain(`export * from './_extra_exports.js'`);
			const extra = await readFile(join(workerDir, '_extra_exports.js'), 'utf-8');
			for (const className of ['EchoDO', 'BotWorkflow', 'VoicedAgent']) {
				expect(extra).toContain(className);
			}
			// The .sql import is inlined as a string by the module-rules
			// esbuild plugin (wrangler's default `**/*.sql` Text rule).
			expect(extra).toContain('hello from sql');
			if (app.workerEntry === '_worker.js') {
				const assetsIgnore = await readFile(join(outDir, '.assetsignore'), 'utf-8');
				for (const entry of [
					'_sveltekit_worker.js',
					'_sveltekit_worker.js.map',
					'_extra_exports.js',
					'_extra_exports.js.map'
				]) {
					expect(assetsIgnore).toContain(entry);
				}
			}
		});

		test('serves the app page', async () => {
			const res = await fetch(`${baseUrl}/`);
			expect(res.status).toBe(200);
			expect(await res.text()).toContain('Echo Chat');
		});

		test('WebSocket through the SvelteKit route reaches the DO, Workflow replies', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('hello');
				await ws.waitFor((m) => m === 'hello', 15_000);
				await ws.waitFor((m) => m === botReply('hello'), 30_000);
			} finally {
				ws.close();
			}
		});

		test('+server.ts route reaches the DO via env', async () => {
			const room = uniqueRoom();
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${room}`);
			try {
				const res = await postWithRetry(`${baseUrl}/api/say/${room}`, 'hi from the route');
				expect(await res.text()).toBe('ok');
				await ws.waitFor((m) => m === '🤖 hi from the route', 15_000);
			} finally {
				ws.close();
			}
		});

		test('+server.ts route creates a Workflow via env', async () => {
			const room = uniqueRoom();
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${room}`);
			try {
				const res = await postWithRetry(`${baseUrl}/api/bot/${room}`, 'ping');
				expect(await res.text()).toMatch(/\S/);
				await ws.waitFor((m) => m === botReply('ping'), 30_000);
			} finally {
				ws.close();
			}
		});

		test('scheduled handler is merged onto the default export', async () => {
			// workerd's own trigger route. `--test-scheduled`'s `/__scheduled` is
			// added by wrangler's bundler, which adapter-cloudflare 9's `no_bundle`
			// output skips.
			const res = await fetch(`${baseUrl}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`);
			expect(res.status).toBe(200);
			await expect.poll(() => proc.output()).toContain('Cron fired: * * * * *');
		});

		test('DO replies with the imported .sql module (wrangler default rules)', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('/sql');
				await ws.waitFor((m) => m.includes('hello from sql'), 15_000);
			} finally {
				ws.close();
			}
		});

		test('DO replies with the imported .frag module (user-defined rule)', async () => {
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${uniqueRoom()}`);
			try {
				ws.send('/frag');
				await ws.waitFor((m) => m.includes('hello from frag'), 15_000);
			} finally {
				ws.close();
			}
		});

		test('plugin bundles are not served as public assets', async () => {
			for (const path of ['/_extra_exports.js', '/_sveltekit_worker.js.map']) {
				const res = await fetch(`${baseUrl}${path}`);
				expect(res.status, `${path} must not be publicly served`).toBe(404);
			}
		});
	});
}
