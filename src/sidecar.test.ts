import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { addWorkerExports, shouldStartSidecar } from './index';

describe('shouldStartSidecar', () => {
	const vitestServer = ['vite:config', 'vitest:config', 'add-worker-exports-dev'];
	const devServer = ['vite:config', 'sveltekit', 'add-worker-exports-dev'];

	it("'auto' starts the sidecar except in Vitest's own Vite server", () => {
		expect(shouldStartSidecar('auto', devServer)).toBe(true);
		expect(shouldStartSidecar('auto', vitestServer)).toBe(false);
	});

	it('ignores process.env.VITEST, which a spawned `vite dev` inherits', () => {
		const previous = process.env.VITEST;
		process.env.VITEST = 'true';
		try {
			expect(shouldStartSidecar('auto', devServer)).toBe(true);
		} finally {
			process.env.VITEST = previous;
		}
	});

	it("defaults to 'auto'", () => {
		expect(shouldStartSidecar(undefined, devServer)).toBe(true);
		expect(shouldStartSidecar(undefined, vitestServer)).toBe(false);
	});

	it('true and false override the Vitest check', () => {
		expect(shouldStartSidecar(true, vitestServer)).toBe(true);
		expect(shouldStartSidecar(false, devServer)).toBe(false);
	});
});

/**
 * Starts a Vite dev server in middleware mode -- no HTTP server, the way
 * Vitest runs it -- with only this plugin, in a scratch project.
 */
describe('dev server in middleware mode', () => {
	let dir: string;
	let cwd: string;
	let registryPath: string | undefined;
	let server: ViteDevServer | undefined;

	beforeEach(() => {
		cwd = process.cwd();
		registryPath = process.env.WRANGLER_REGISTRY_PATH;
		dir = mkdtempSync(join(tmpdir(), 'add-worker-exports-sidecar-'));
		mkdirSync(join(dir, 'src'));
		writeFileSync(
			join(dir, 'src', 'index.ts'),
			'export default { fetch: () => new Response("sidecar") };\n'
		);
		writeFileSync(
			join(dir, 'wrangler.jsonc'),
			JSON.stringify({ name: 'sidecar-test', main: 'src/index.ts', compatibility_date: '2026-05-13' })
		);
		process.env.WRANGLER_REGISTRY_PATH = join(dir, 'registry');
		process.chdir(dir);
	});

	afterEach(async () => {
		await server?.close();
		server = undefined;
		process.chdir(cwd);
		if (registryPath === undefined) delete process.env.WRANGLER_REGISTRY_PATH;
		else process.env.WRANGLER_REGISTRY_PATH = registryPath;
		rmSync(dir, { recursive: true, force: true });
	});

	const start = (options: Parameters<typeof addWorkerExports>[0], extraPlugins: Plugin[] = []) =>
		createServer({
			root: dir,
			configFile: false,
			logLevel: 'silent',
			server: { middlewareMode: true, watch: null },
			plugins: [...extraPlugins, addWorkerExports(options)]
		});

	it("does not start the sidecar in Vitest's Vite server, but still writes the configs", async () => {
		const devPort = await freePort();
		// Stands in for the plugins Vitest adds to the server it creates.
		server = await start({ entryPoint: 'src/index.ts', devPort }, [{ name: 'vitest:config' }]);

		expect(await isListening(devPort)).toBe(false);
		expect(existsSync(join(dir, '.platform-proxy-wrangler.jsonc'))).toBe(true);
		expect(existsSync(join(dir, '.dev-worker-wrangler.jsonc'))).toBe(true);
	});

	it('stops the sidecar and removes its configs when the server closes', async () => {
		const devPort = await freePort();
		server = await start({
			entryPoint: 'src/index.ts',
			devPort,
			structuredLogsHandler: () => {}
		});

		expect(await fetchWhenReady(`http://localhost:${devPort}/`)).toBe('sidecar');

		const closing = server.close();
		server = undefined;
		await closing;

		expect(await isListening(devPort)).toBe(false);
		expect(existsSync(join(dir, '.platform-proxy-wrangler.jsonc'))).toBe(false);
		expect(existsSync(join(dir, '.dev-worker-wrangler.jsonc'))).toBe(false);
	}, 60_000);
});

/** `unstable_startWorker` resolves before the sidecar accepts requests. */
async function fetchWhenReady(url: string, timeoutMs = 30_000): Promise<string> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			return await (await fetch(url)).text();
		} catch (error) {
			if (Date.now() > deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = createNetServer();
		srv.once('error', reject);
		srv.listen(0, '127.0.0.1', () => {
			const { port } = srv.address() as { port: number };
			srv.close(() => resolve(port));
		});
	});
}

function isListening(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = connect({ host: 'localhost', port, autoSelectFamily: true });
		const done = (listening: boolean) => {
			socket.destroy();
			resolve(listening);
		};
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
	});
}
