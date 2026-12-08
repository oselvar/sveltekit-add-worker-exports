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
	/** The app's adapter-cloudflare major version. */
	adapter: 9 | 10;
}

/**
 * How each adapter's build is laid out and served locally.
 *
 * - adapter 9 writes the Worker to `.svelte-kit/cloudflare/worker/index.js`
 *   and points wrangler at it, so `wrangler dev` serves the build.
 *   workerd's own `/cdn-cgi/handler/scheduled` fires the cron handler.
 * - adapter 10 writes the Worker to `.cloudflare/output/v1/workers/default/`
 *   and serves it with `vite preview` (the Cloudflare Vite plugin, in
 *   workerd). Its local explorer API fires the cron handler.
 */
interface BuiltMode {
	outDir: string;
	workerEntry: string;
	serveCommand: (app: App) => string[];
	serverName: string;
	fireScheduled: (baseUrl: string) => Promise<Response>;
}

const BUILT_MODES: Record<App['adapter'], BuiltMode> = {
	9: {
		outDir: '.svelte-kit/cloudflare',
		workerEntry: 'worker/index.js',
		serveCommand: (app) => [
			'wrangler',
			'dev',
			'--port',
			String(app.previewPort),
			'--inspector-port',
			String(app.inspectorPort)
		],
		serverName: 'wrangler dev',
		// `--test-scheduled`'s `/__scheduled` is added by wrangler's bundler,
		// which adapter-cloudflare 9's `no_bundle` output skips.
		fireScheduled: (baseUrl) => fetch(`${baseUrl}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`)
	},
	10: {
		outDir: '.cloudflare/output',
		workerEntry: 'v1/workers/default/bundle/index.js',
		serveCommand: (app) => ['vite', 'preview', '--port', String(app.previewPort), '--strictPort'],
		serverName: 'vite preview',
		fireScheduled: (baseUrl) =>
			fetch(`${baseUrl}/cdn-cgi/local/explorer/api/local/scheduled?worker=echo-example`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ cron: '* * * * *' })
			})
	}
};

const uniqueRoom = () => `room-${randomUUID()}`;
const botReply = (message: string) => `🤖 I heard you say: "${message}"`;

/**
 * Defines the dev-mode and built-mode suites for one example app.
 *
 * - **dev mode**: `vite dev` with the plugin's wrangler sidecar. Verifies
 *   the DO echo + workflow reply over WebSocket against the sidecar, that
 *   `+server.ts` routes reach the sidecar's DO/Workflow bindings through
 *   `env` bindings (dev-registry routing), and the `/__scheduled` endpoint.
 * - **built mode**: `vite build`, then the merged Worker entry (the exact
 *   bundle that gets deployed) served locally (see `BUILT_MODES`). Verifies
 *   the same behavior through the production worker, plus the build
 *   artifacts.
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
		// sidecar and `wrangler dev`. (The adapter 10 app's cloudflare.config.ts
		// reads BOT_THINK_SECONDS from process.env itself.)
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

		test('DO in the sidecar reads the R2 object a +server.ts route wrote (shared local state)', async () => {
			const key = `note-${randomUUID()}`;
			const res = await postWithRetry(`${viteUrl}/api/note/${key}`, 'written by the route');
			expect(await res.text()).toBe('ok');
			const ws = await WsClient.connect(`ws://localhost:${app.sidecarPort}/ws/${uniqueRoom()}`);
			try {
				ws.send(`/note ${key}`);
				await ws.waitFor((m) => m === 'written by the route', 15_000);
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

	const built = BUILT_MODES[app.adapter];

	describe(`${app.name} — built mode (vite build + ${built.serverName})`, () => {
		const baseUrl = `http://localhost:${app.previewPort}`;
		const outDir = join(dir, built.outDir);
		let proc: ManagedProcess;

		beforeAll(async () => {
			await rm(outDir, { recursive: true, force: true });
			await runToCompletion(['vite', 'build'], dir, env());
			proc = startProcess(built.serveCommand(app), dir, env());
			try {
				await waitForHttp(`${baseUrl}/`, 120_000, (res) => res.ok);
			} catch (error) {
				await proc.kill();
				throw new Error(`${error}\n--- ${built.serverName} output ---\n${proc.output()}`);
			}
		});

		// On failure, print what the server logged — a route's 500 only says
		// "Internal Error" to the client.
		beforeEach(({ onTestFailed }) => {
			onTestFailed(() => {
				console.error(`--- ${app.name} ${built.serverName} output (last 8000 chars) ---\n${proc?.output().slice(-8000)}`);
			});
		});

		afterAll(async () => {
			await proc?.kill();
			await waitForPortClosed(`${baseUrl}/`, 30_000);
		});

		test(`merges the named exports into ${built.workerEntry}`, async () => {
			const workerDir = dirname(join(outDir, built.workerEntry));
			const worker = await readFile(join(outDir, built.workerEntry), 'utf-8');
			expect(worker).toContain(`export * from './_extra_exports.js'`);
			const extra = await readFile(join(workerDir, '_extra_exports.js'), 'utf-8');
			for (const className of ['EchoDO', 'BotWorkflow', 'VoicedAgent']) {
				expect(extra).toContain(className);
			}
			// The .sql import is inlined as a string by the module-rules
			// esbuild plugin (wrangler's default `**/*.sql` Text rule).
			expect(extra).toContain('hello from sql');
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

		test('DO reads the R2 object a +server.ts route wrote', async () => {
			const key = `note-${randomUUID()}`;
			const res = await postWithRetry(`${baseUrl}/api/note/${key}`, 'written by the route');
			expect(await res.text()).toBe('ok');
			const ws = await WsClient.connect(`ws://localhost:${app.previewPort}/ws/${uniqueRoom()}`);
			try {
				ws.send(`/note ${key}`);
				await ws.waitFor((m) => m === 'written by the route', 15_000);
			} finally {
				ws.close();
			}
		});

		test('scheduled handler is merged onto the default export', async () => {
			const res = await built.fireScheduled(baseUrl);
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
