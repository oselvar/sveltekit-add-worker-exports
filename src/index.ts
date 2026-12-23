/**
 * Vite plugin that makes Durable Objects and Workflows work with SvelteKit
 * on Cloudflare, in both dev and production.
 *
 * **Build mode:** SvelteKit's adapter-cloudflare generates a Worker entry
 * with only a default export. Cloudflare requires DO/Workflow classes as
 * named exports. This plugin post-processes the build output to merge them.
 *
 * Requires SvelteKit 3 and adapter-cloudflare 9 or 10. Adapter 9 is
 * configured with a wrangler config; adapter 10 with `cloudflare.config.ts`.
 * The plugin picks the mode from which of the two the app has.
 *
 * **Dev mode:** `getPlatformProxy` (used by adapter-cloudflare in dev) can't
 * run internal Durable Objects or Workflows. This plugin starts a separate
 * wrangler dev server via `unstable_startWorker` that runs the real
 * DO/Workflow worker. The platform proxy's DO and Workflow bindings point at
 * that sidecar with a `script_name`, and miniflare routes calls across the
 * dev registry (cloudflare/workers-sdk#7459, fixed in wrangler 4.98.0). The
 * With adapter 9 the plugin writes that proxy config, and the adapter is
 * pointed at it with its `platformProxy.configPath` option. Adapter 10 has
 * no such option: the app's `cloudflare.config.ts` binds its classes to the
 * sidecar itself in development (see `devWorkerName`).
 * Clients connect directly to the sidecar via WebSocket on a separate port.
 *
 * Usage in vite.config.ts:
 *   addWorkerExports({ entryPoint: 'src/lib/server/index.ts' })
 *
 * @see https://github.com/sveltejs/kit/issues/1712
 */

import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { access, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { builtinModules as NODE_BUILTINS } from 'node:module';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import type { WorkerdStructuredLog } from 'miniflare';
import { parse as parseToml } from 'smol-toml';
import type { Plugin } from 'vite';
import type { Unstable_Config } from 'wrangler';
import { devWorkerName } from './config.js';
import {
	createModuleRulesPlugin,
	toModuleRule,
	type ModuleRule,
	type WranglerRule
} from './moduleRules.js';

export { devWorkerName } from './config.js';

export {
	createModuleRulesPlugin,
	toModuleRule,
	WRANGLER_DEFAULT_MODULE_RULES,
	type ModuleRule,
	type ModuleRuleType,
	type WranglerRule
} from './moduleRules.js';

/**
 * Parses a wrangler config file. Picks the parser by extension:
 * `.toml` uses smol-toml; everything else (`.jsonc`, `.json`, or no
 * extension) uses jsonc-parser, which handles plain JSON fine.
 *
 * Exported for tests; the dev plugin uses it via the configureServer hook.
 */
export function parseWranglerConfig(path: string, contents: string): unknown {
	return path.endsWith('.toml') ? parseToml(contents) : parseJsonc(contents);
}

const DEFAULT_DEV_PORT = 8787;

/** The config file adapter-cloudflare 10 reads instead of a wrangler config. */
export const CLOUDFLARE_CONFIG_FILE = 'cloudflare.config.ts';

/**
 * Where adapter-cloudflare 10 writes the Worker entry, relative to the Vite
 * root: `@cloudflare/build-output-utils`' `getWorkerBundleDir(root)` for the
 * default Worker. The adapter's deploy manifest is `partial`, so the plugin's
 * extra `.js` modules next to the entry are picked up by `cf deploy`.
 */
const CLOUDFLARE_OUTPUT_WORKER_DIR = '.cloudflare/output/v1/workers/default/bundle';

/**
 * Mirrors wrangler's internal getRegistryPath() — wrangler doesn't export it.
 * Workers register themselves under this path so cross-worker `script_name`
 * bindings can find each other.
 */
function getWranglerRegistryPath(): string {
	if (process.env.WRANGLER_REGISTRY_PATH) return process.env.WRANGLER_REGISTRY_PATH;
	const legacy = join(homedir(), '.wrangler');
	if (existsSync(legacy)) return join(legacy, 'registry');
	if (process.platform === 'darwin') {
		return join(homedir(), 'Library', 'Preferences', '.wrangler', 'registry');
	}
	if (process.platform === 'win32') {
		return join(
			process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'),
			'.wrangler',
			'registry'
		);
	}
	return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), '.wrangler', 'registry');
}

/**
 * Deletes `name`'s dev-registry entry if nothing is listening on its debug
 * port. A sidecar that doesn't shut down cleanly (killed, crashed) leaves its
 * entry behind, and the next sidecar with the same name doesn't replace it:
 * binding calls then go to the dead address and fail with "Network
 * connection lost" until the file is deleted. A live entry (e.g. another
 * `vite dev` of the same app) is left alone.
 */
export async function removeDeadRegistryEntry(registryPath: string, name: string): Promise<void> {
	const entryPath = join(registryPath, name);
	let address: string | undefined;
	try {
		address = JSON.parse(await readFile(entryPath, 'utf-8')).debugPortAddress;
	} catch {
		return; // no entry, or one we can't parse -- leave it to wrangler
	}
	if (typeof address === 'string' && (await isListening(address))) return;
	await unlink(entryPath).catch(() => {});
}

function isListening(address: string, timeoutMs = 1_000): Promise<boolean> {
	const separator = address.lastIndexOf(':');
	const host = address.slice(0, separator);
	const port = Number(address.slice(separator + 1));
	return new Promise((resolve) => {
		const socket = connect({ host, port });
		const done = (listening: boolean) => {
			socket.destroy();
			resolve(listening);
		};
		socket.setTimeout(timeoutMs, () => done(false));
		socket.once('connect', () => done(true));
		socket.once('error', () => done(false));
	});
}

export interface AddWorkerExportsOptions {
	/** File that exports Durable Object and/or Workflow classes */
	entryPoint: string;
	/**
	 * adapter-cloudflare 9's output directory (default: .svelte-kit/cloudflare).
	 * The Worker entry is `worker/index.js` in it. Not used with adapter 10,
	 * which always writes to `.cloudflare/output`.
	 */
	outputDir?: string;
	/**
	 * Override wrangler config path (default: auto-discovered by wrangler).
	 * Only for adapter-cloudflare 9: when the app has a `cloudflare.config.ts`
	 * (adapter 10), that is read instead.
	 */
	wranglerConfig?: string;
	/**
	 * Extra module rules, in wrangler's shape, for the Durable Object /
	 * Workflow code: e.g. `[{ type: 'Text', globs: ['**\/*.frag'] }]`. They
	 * apply in dev (the sidecar) and in the build. `cloudflare.config.ts` has
	 * no `rules`, so with adapter 10 this is the only place to put them; with
	 * adapter 9 they are added after the wrangler config's own `rules`.
	 * Wrangler's default rules (`.txt`, `.html`, `.sql` as Text, `.bin` as
	 * Data, `.wasm` as CompiledWasm) always apply.
	 */
	rules?: WranglerRule[];
	/** Port for the dev worker server (default: 8787) */
	devPort?: number;
	/**
	 * Handles each structured log line emitted by the sidecar worker (one entry
	 * per `console.log` / `console.error` / etc. call). When omitted, a default
	 * handler prints each line to the host's stdout (or stderr for `error`
	 * level) prefixed with the sidecar name. Pass `() => {}` to silence.
	 */
	structuredLogsHandler?: (log: { level: string; message: string; timestamp: number }) => void;
	/**
	 * Whether `vite dev` starts the wrangler sidecar that runs the Durable
	 * Objects and Workflows. `'auto'` (the default) starts it except in
	 * Vitest's own Vite server, which never needs it. A `vite dev` that a
	 * test spawns still gets its sidecar.
	 * The config files are written either way, so adapter-cloudflare 9's
	 * platform proxy still finds `.platform-proxy-wrangler.jsonc`.
	 */
	sidecar?: boolean | 'auto';
}

/**
 * Resolves the `sidecar` option: `'auto'` (the default) means on, except in
 * a Vite server that Vitest created.
 *
 * Vitest is recognised by its plugins (`vitest:config` and friends), not by
 * `process.env.VITEST`: that variable is inherited by child processes, so a
 * test that spawns a real `vite dev` would lose its sidecar.
 *
 * Exported for tests.
 */
export function shouldStartSidecar(
	sidecar: AddWorkerExportsOptions['sidecar'] = 'auto',
	pluginNames: readonly string[] = []
): boolean {
	if (sidecar === 'auto') return !pluginNames.some(isVitestPlugin);
	return sidecar;
}

function isVitestPlugin(name: string): boolean {
	return name === 'vitest' || name.startsWith('vitest:');
}

/** How long to wait for the sidecar to shut down before giving up on it. */
const SIDECAR_DISPOSE_TIMEOUT_MS = 5_000;

/**
 * Returns Vite plugins for build (patches the adapter's Worker entry) and
 * for dev (starts a wrangler dev server for Durable Objects).
 *
 * The dev plugin injects `__DEV_WORKER_PORT__` as a compile-time constant
 * via Vite's `define`. Declare it in your app's type definitions:
 *
 * ```typescript
 * // src/app.d.ts
 * declare global {
 *   const __DEV_WORKER_PORT__: number;
 * }
 * ```
 */
export function addWorkerExports(options: AddWorkerExportsOptions): Plugin[] {
	return [buildPlugin(options), ...devPlugins(options)];
}

/**
 * Whether the app at `root` is configured with `cloudflare.config.ts`
 * (adapter-cloudflare 10) rather than a wrangler config (adapter 9).
 */
export function usesCloudflareConfig(root: string = process.cwd()): boolean {
	return existsSync(resolve(root, CLOUDFLARE_CONFIG_FILE));
}

/**
 * The module rules for the build-mode bundle: the wrangler config's `rules`
 * (adapter 9 only) followed by `options.rules`.
 *
 * For the wrangler config (auto-discovered, or `options.wranglerConfig` when
 * set), wrangler resolves `CLOUDFLARE_ENV` and per-env `rules` inheritance
 * itself. When no config is found by auto-discovery, wrangler returns an
 * empty config, so this yields no user rules (wrangler's default rules still
 * apply). A missing `wranglerConfig` path, a syntax error, or a validation
 * error throws and fails the build — the same config would fail
 * `wrangler dev`/`deploy`, so surfacing it here is strictly earlier, not a
 * new requirement.
 */
export async function readModuleRules(
	options: AddWorkerExportsOptions,
	root: string = process.cwd()
): Promise<ModuleRule[]> {
	const rules: WranglerRule[] = [];
	if (!usesCloudflareConfig(root)) {
		// Dynamic import: loading wrangler's bundle takes ~500ms, and this module
		// is evaluated on every vite invocation via vite.config.ts. Deferring the
		// import to the once-per-run call sites (here and the dev plugin's
		// configureServer) keeps that cost out of vite's config load.
		const { unstable_readConfig } = await import('wrangler');
		const config = unstable_readConfig(
			options.wranglerConfig ? { config: options.wranglerConfig } : {},
			{ hideWarnings: true }
		);
		rules.push(...((config.rules ?? []) as WranglerRule[]));
	}
	rules.push(...(options.rules ?? []));
	return rules.map(toModuleRule);
}

/**
 * Where the adapter wrote the Worker entry:
 *
 * - adapter-cloudflare 10 writes `index.js` into
 *   `.cloudflare/output/v1/workers/default/bundle/` (see
 *   `CLOUDFLARE_OUTPUT_WORKER_DIR`).
 * - adapter-cloudflare 9 writes `worker/index.js` in `outputDir`, next to a
 *   generated `worker/wrangler.json` (`no_bundle: true`, every `.js` file in
 *   that directory uploaded as a module), with the public assets in a
 *   sibling `client/` directory.
 *
 * Either way the Worker is kept apart from the public assets, so the
 * plugin's bundles and source maps are never served.
 */
function workerEntryPath(options: AddWorkerExportsOptions, root: string): string {
	return usesCloudflareConfig(root)
		? resolve(root, CLOUDFLARE_OUTPUT_WORKER_DIR, 'index.js')
		: resolve(root, options.outputDir ?? '.svelte-kit/cloudflare', 'worker', 'index.js');
}

/**
 * Patches the adapter-generated Worker entry (see `workerEntryPath`): bundles
 * the named exports into `_extra_exports.js`, renames the original entry to
 * `_sveltekit_worker.js`, and writes a merged entry in its place.
 */
async function patchWorker(options: AddWorkerExportsOptions, root: string): Promise<void> {
	const workerPath = workerEntryPath(options, root);
	if (!(await exists(workerPath))) {
		throw new Error(
			`add-worker-exports: found no Worker entry at ${workerPath}, so there is no Worker to add ` +
				'exports to. This plugin needs @sveltejs/adapter-cloudflare 9 or 10 (with `worker` not set ' +
				'to `false`). With adapter 9, if the adapter writes somewhere else, set `outputDir`.'
		);
	}

	const workerDir = dirname(workerPath);
	const sveltekitPath = resolve(workerDir, '_sveltekit_worker.js');
	const exportsPath = resolve(workerDir, '_extra_exports.js');

	// Bundle the named exports.
	//
	// `conditions: ['workerd', 'worker', 'browser']` is the Cloudflare-
	// recommended set for bundlers targeting Workers — it picks the
	// workerd-specific or browser-shimmed variants of packages over
	// their Node variants (e.g. nanoid's webcrypto-via-`globalThis.crypto`
	// browser build instead of the `node:crypto`-importing main build).
	//
	// Node built-ins are externalised so transitive deps that do
	// `require('path')` or `import 'node:async_hooks'` survive bundling;
	// the Workers runtime resolves them when `nodejs_compat` is enabled
	// in wrangler.jsonc.
	//
	// The module-rules plugin applies the wrangler config's `rules` (plus
	// wrangler's defaults, e.g. `.sql`/`.txt` as Text), matching what
	// wrangler's own bundler does for the dev sidecar. See moduleRules.ts.
	await build({
		entryPoints: [resolve(root, options.entryPoint)],
		bundle: true,
		format: 'esm',
		sourcemap: true,
		target: 'esnext',
		conditions: ['workerd', 'worker', 'browser'],
		external: ['cloudflare:*', ...NODE_BUILTINS, ...NODE_BUILTINS.map((m) => `node:${m}`)],
		plugins: [createModuleRulesPlugin(await readModuleRules(options, root))],
		outfile: exportsPath
	});

	// Rename original worker and create merged entry point.
	//
	// `export *` re-exports named exports only, so class-based bindings
	// (DOs, Workflows, WorkerEntrypoint) from `_extra_exports.js` flow
	// through. Non-fetch handlers (scheduled, queue, email, tail, trace)
	// live on the user entry's `default` export — Cloudflare invokes
	// them as methods on the worker's default object, not as named
	// exports — so we spread them onto the SvelteKit default. `fetch`
	// is dropped from the user default because SvelteKit owns request
	// handling in production.
	await rename(workerPath, sveltekitPath);
	await writeFile(
		workerPath,
		`import sveltekitWorker from './_sveltekit_worker.js';\n` +
			`import * as extra from './_extra_exports.js';\n` +
			`export * from './_extra_exports.js';\n` +
			`const { fetch: _ignored, ...extraHandlers } = extra.default ?? {};\n` +
			`export default { ...sveltekitWorker, ...extraHandlers };\n`
	);
}

function buildPlugin(options: AddWorkerExportsOptions): Plugin {
	let root = process.cwd();
	let mode = 'production';
	return {
		name: 'add-worker-exports',
		apply: 'build',
		enforce: 'post',

		configResolved(config) {
			root = config.root;
			mode = config.mode;
		},

		// SvelteKit runs the adapter from Vite's `buildApp` hook. `order: 'post'`
		// runs this after it, once the adapter has written its Worker entry.
		buildApp: {
			order: 'post',
			async handler() {
				if (usesCloudflareConfig(root)) {
					const { sidecarBindings } = await readBaseConfig(options, { root, mode });
					if (sidecarBindings.length) {
						throw new Error(
							`add-worker-exports: ${CLOUDFLARE_CONFIG_FILE} binds ${sidecarBindings.join(', ')} to the ` +
								`dev sidecar in a build (mode "${mode}"). Bind them to devWorkerName(name) only in ` +
								'development, and to your own Worker otherwise, so that the deployed Worker ' +
								'runs its own Durable Objects and Workflows.'
						);
					}
				}
				await patchWorker(options, root);
			}
		}
	};
}

/** Default file name for the derived dev-worker wrangler config. */
export const DEV_WORKER_CONFIG_FILE = '.dev-worker-wrangler.jsonc';

/**
 * The app's Worker config, in wrangler's (raw, unresolved) shape.
 *
 * - `kind: 'cloudflare'`: read from `cloudflare.config.ts` (adapter 10) and
 *   converted with `@cloudflare/config`'s `convertToWranglerConfig`.
 * - `kind: 'wrangler'`: the wrangler config file's contents (adapter 9).
 *
 * `options.rules` are appended to the config's `rules` either way.
 */
export interface BaseConfig {
	kind: 'cloudflare' | 'wrangler';
	path: string;
	config: any;
	/**
	 * Names of the Durable Object and Workflow bindings that
	 * `cloudflare.config.ts` binds to the app's own Worker, and to its dev
	 * sidecar (`devWorkerName`). Both are internal in `config`. Empty for a
	 * wrangler config.
	 */
	ownBindings: string[];
	sidecarBindings: string[];
}

/**
 * Reads the app's Worker config: `cloudflare.config.ts` when `root` has one,
 * else the wrangler config. See `BaseConfig`.
 *
 * `mode` is the Vite mode `cloudflare.config.ts` is evaluated with (it can
 * branch on it), as the Cloudflare Vite plugin does.
 */
export async function readBaseConfig(
	options: Pick<AddWorkerExportsOptions, 'wranglerConfig' | 'rules'>,
	{ root = process.cwd(), mode = 'development' }: { root?: string; mode?: string } = {}
): Promise<BaseConfig> {
	const base = usesCloudflareConfig(root)
		? await readCloudflareConfig(resolve(root, CLOUDFLARE_CONFIG_FILE), mode)
		: await readWranglerConfig(options.wranglerConfig);
	if (options.rules?.length) {
		base.config.rules = [...(base.config.rules ?? []), ...options.rules];
	}
	return base;
}

/**
 * Loads `cloudflare.config.ts` and converts it to a wrangler config.
 *
 * `convertToWranglerConfig` gives every Durable Object and Workflow binding
 * a `script_name`, including those for classes the Worker defines itself.
 * Those are made internal again (no `script_name`), as they would be in a
 * hand-written wrangler config: the sidecar defines the classes. So are the
 * bindings to the dev sidecar (`devWorkerName`), which is what the app binds
 * its own classes to in development: the config derived from this one is the
 * sidecar's own.
 */
async function readCloudflareConfig(path: string, mode: string): Promise<BaseConfig> {
	let cloudflareConfig: typeof import('@cloudflare/config');
	try {
		cloudflareConfig = await import('@cloudflare/config');
	} catch (cause) {
		throw new Error(
			`add-worker-exports: found ${CLOUDFLARE_CONFIG_FILE}, which needs @cloudflare/config. ` +
				'Install it next to @sveltejs/adapter-cloudflare 10.',
			{ cause }
		);
	}
	// rc.8 returns `{ config, dependencies }` and throws `ConfigValidationError`
	// on an invalid config; rc.7 returned `{ result }`, a Zod safe-parse result.
	const loaded: any = await cloudflareConfig.loadAndParseConfig(path, { isPreview: false, mode });
	let parsed: unknown;
	if (loaded.result) {
		if (!loaded.result.success) {
			throw new Error(
				`add-worker-exports: invalid ${CLOUDFLARE_CONFIG_FILE}: ${loaded.result.error.message}`
			);
		}
		parsed = loaded.result.data;
	} else {
		parsed = loaded.config;
	}
	const config: any = cloudflareConfig.convertToWranglerConfig(parsed as any);
	const ownBindings: string[] = [];
	const sidecarBindings: string[] = [];
	const sidecarName = devWorkerName(config.name);
	const internal = <T extends { script_name?: string; name?: string; binding?: string }>(
		binding: T
	): T => {
		// Durable Object bindings are named by `name`, Workflow bindings by `binding`.
		const bindingName = binding.binding ?? binding.name ?? '';
		if (binding.script_name === config.name) ownBindings.push(bindingName);
		else if (binding.script_name === sidecarName) sidecarBindings.push(bindingName);
		else return binding;
		const { script_name: _self, ...rest } = binding;
		return rest as T;
	};
	if (config.durable_objects?.bindings) {
		config.durable_objects.bindings = config.durable_objects.bindings.map(internal);
	}
	if (Array.isArray(config.workflows)) {
		config.workflows = config.workflows.map(internal);
	}
	return { kind: 'cloudflare', path, config, ownBindings, sidecarBindings };
}

/**
 * Reads and parses the raw wrangler config (auto-discovered, or
 * `wranglerConfig` when set). Returns the unresolved file contents — not
 * wrangler's normalised config — so derived configs stay close to what the
 * user wrote.
 */
async function readWranglerConfig(wranglerConfig?: string): Promise<BaseConfig> {
	// Dynamic import — see readModuleRules for why.
	const { unstable_readConfig } = await import('wrangler');
	const parsed = unstable_readConfig(wranglerConfig ? { config: wranglerConfig } : {});
	const path = parsed.configPath;
	if (!path) {
		throw new Error(
			wranglerConfig
				? `Could not read wrangler config at ${wranglerConfig}`
				: 'No wrangler config (wrangler.jsonc, wrangler.json or wrangler.toml) found'
		);
	}
	const contents = await readFile(path, 'utf-8');
	return {
		kind: 'wrangler',
		path,
		config: parseWranglerConfig(path, contents),
		ownBindings: [],
		sidecarBindings: []
	};
}

/**
 * Derives the wrangler config the dev sidecar runs from the user's config:
 * `main` points at the source entry point, the name gets a `-dev-worker`
 * suffix, the dev port is set, and `assets` is dropped.
 *
 * The same config is what `wrangler types` should read: generating from the
 * user's config (whose `main` is the SvelteKit build output) makes wrangler
 * emit `mainModule: typeof import(".svelte-kit/cloudflare/_worker")` and
 * untyped Durable Object bindings.
 */
export function deriveDevWorkerConfig(
	baseConfig: any,
	options: Pick<AddWorkerExportsOptions, 'entryPoint' | 'devPort'>
): any {
	const devConfig = structuredClone(baseConfig);
	devConfig.name = devWorkerName(baseConfig.name);
	devConfig.main = options.entryPoint;
	devConfig.dev = { ...devConfig.dev, port: options.devPort ?? DEFAULT_DEV_PORT };
	delete devConfig.assets;
	return devConfig;
}

/**
 * Reads the wrangler config, derives the dev-worker config and writes it to
 * `outPath`. Lets `wrangler types --config .dev-worker-wrangler.jsonc` run
 * without starting `vite dev` (e.g. in CI, with `--check`). Returns the
 * absolute path written.
 */
export async function writeDevWorkerConfig(
	options: AddWorkerExportsOptions,
	outPath: string = DEV_WORKER_CONFIG_FILE
): Promise<string> {
	const { config } = await readBaseConfig(options);
	const path = resolve(outPath);
	await writeFile(path, JSON.stringify(deriveDevWorkerConfig(config, options), null, '\t'));
	return path;
}

/**
 * Where adapter 10's platform proxy persists local state (D1, R2, KV,
 * Durable Object storage, Workflows) with its default `persistState`. The
 * dev sidecar persists there too, so routes and the sidecar's Durable
 * Objects and Workflows see the same data.
 *
 * `unstable_startWorker` takes this directory as `dev.persist` and appends
 * `v3`, which is the directory the adapter gives `getPlatformProxy`.
 */
const ADAPTER_10_PERSIST_ROOT = '.cloudflare/state';

function devPlugins(options: AddWorkerExportsOptions): Plugin[] {
	const devPort = options.devPort ?? DEFAULT_DEV_PORT;
	let workerStarting: Promise<{ dispose: () => Promise<void> } | null> | null = null;
	let shutdownPromise: Promise<void> | null = null;
	let tempConfigPath: string | null = null;
	let proxyConfigPath: string | null = null;
	let sidecarLogName = '';
	let registeredSidecarName = '';
	let configKind: BaseConfig['kind'] = 'wrangler';
	let root = process.cwd();
	let mode = 'development';

	/**
	 * Writes `.dev-worker-wrangler.jsonc` (the sidecar's config) and, with
	 * adapter 9, `.platform-proxy-wrangler.jsonc` (for the adapter's
	 * `getPlatformProxy`).
	 *
	 * Adapter 10 starts its platform proxy from `cloudflare.config.ts`
	 * itself, and has no option to give it another config. Its worker is
	 * empty, so a binding to a class of the app's own Worker makes workerd
	 * fail to start ("has no such named entrypoint"): the app must bind its
	 * classes to the sidecar in development.
	 */
	async function writeConfigs(): Promise<void> {
		const base = await readBaseConfig(options, { root, mode });
		const baseConfig = base.config;
		configKind = base.kind;
		sidecarLogName = devWorkerName(baseConfig.name);

		if (base.ownBindings.length) {
			throw new Error(
				`add-worker-exports: ${CLOUDFLARE_CONFIG_FILE} binds ${base.ownBindings.join(', ')} to the ` +
					`app's own Worker ("${baseConfig.name}") in vite dev (mode "${mode}"). ` +
					"adapter-cloudflare's platform proxy can't run Durable Objects or Workflows, so bind " +
					'them to the dev sidecar in development:\n\n' +
					"  import { devWorkerName } from '@oselvar/sveltekit-add-worker-exports/config';\n\n" +
					'  export default defineConfig(({ mode }) => {\n' +
					"    const worker = mode === 'development' ? devWorkerName(name) : name;\n" +
					'    // bindings.durableObject({ worker, exportName }), bindings.workflow({ name, worker, exportName })\n' +
					'  });\n'
			);
		}

		// When CLOUDFLARE_ENV is set, wrangler suffixes the registered
		// worker name with `-${env}` (see appendEnvName in wrangler), so
		// cross-worker `script_name` lookups must use the suffixed name.
		// We don't suffix `devConfig.name` itself — wrangler does that
		// based on CLOUDFLARE_ENV when starting the sidecar.
		// `cloudflare.config.ts` has no wrangler environments.
		const envName = configKind === 'wrangler' ? process.env.CLOUDFLARE_ENV : undefined;
		registeredSidecarName = envName ? `${sidecarLogName}-${envName}` : sidecarLogName;

		// The user can also pass this file to `wrangler types --config
		// .dev-worker-wrangler.jsonc` to get typed bindings like
		// DurableObjectNamespace<EchoDO> resolved from the source entry.
		// Outside of dev, `writeDevWorkerConfig` writes the same file.
		const devConfig = deriveDevWorkerConfig(baseConfig, options);
		tempConfigPath = resolve(root, DEV_WORKER_CONFIG_FILE);
		await writeFile(tempConfigPath, JSON.stringify(devConfig, null, '\t'));

		if (configKind === 'cloudflare') return;

		// Write a wrangler config for adapter-cloudflare's getPlatformProxy
		// (used by vite dev for `env` bindings). It can't run internal DOs or
		// Workflows itself -- those are served by the sidecar above. Rewrite
		// internal DO and Workflow bindings as cross-worker bindings
		// (script_name pointing at the sidecar) so env.MY_DO and
		// env.MY_WORKFLOW calls in +server.ts reach the sidecar via
		// the wrangler dev registry.
		const proxyConfig = structuredClone(baseConfig);

		// Wrangler does not merge per-env `durable_objects`/`workflows`/
		// `migrations` arrays with the top-level — the selected env wholly
		// overrides them. So we patch only the scope wrangler will actually
		// use: top-level when no env, env[envName] when CLOUDFLARE_ENV is set.
		const activeScope = envName ? proxyConfig.env?.[envName] : proxyConfig;
		if (envName && !activeScope) {
			throw new Error(
				`CLOUDFLARE_ENV="${envName}" but no \`env.${envName}\` block in the wrangler config`
			);
		}
		if (activeScope.durable_objects?.bindings) {
			activeScope.durable_objects.bindings = activeScope.durable_objects.bindings.map(
				(b: { script_name?: string }) =>
					b.script_name ? b : { ...b, script_name: registeredSidecarName }
			);
		}
		if (Array.isArray(activeScope.workflows)) {
			activeScope.workflows = activeScope.workflows.map((w: { script_name?: string }) =>
				w.script_name ? w : { ...w, script_name: registeredSidecarName }
			);
		}
		// The classes live in the sidecar, not in the proxy's empty worker.
		delete activeScope.migrations;
		delete activeScope.exports;

		proxyConfigPath = resolve(root, '.platform-proxy-wrangler.jsonc');
		await writeFile(proxyConfigPath, JSON.stringify(proxyConfig, null, '\t'));
	}

	/**
	 * Disposes the sidecar and deletes the config files. Idempotent: Vite
	 * calls `closeBundle` once per environment, and the HTTP server's `close`
	 * event may fire too. Waits for a sidecar that is still starting, and
	 * gives up on one that won't stop, so the dev server's teardown can't
	 * hang on it.
	 */
	function shutdown(): Promise<void> {
		shutdownPromise ??= (async () => {
			// Without a sidecar there is nothing to stop, and the config files
			// may belong to a `vite dev` running alongside (e.g. Vitest in
			// watch mode next to the dev server), so leave them be.
			if (!workerStarting) return;
			const worker = await workerStarting?.catch(() => null);
			if (worker) {
				let timer: NodeJS.Timeout | undefined;
				await Promise.race([
					worker.dispose().catch(() => {}),
					new Promise<void>((resolve) => {
						timer = setTimeout(resolve, SIDECAR_DISPOSE_TIMEOUT_MS);
						timer.unref();
					})
				]);
				clearTimeout(timer);
			}
			for (const path of [tempConfigPath, proxyConfigPath]) {
				if (path) await unlink(path).catch(() => {});
			}
		})();
		return shutdownPromise;
	}

	return [
		// Writes the config files before other plugins' dev-server hooks run.
		// adapter-cloudflare 9 calls `getPlatformProxy` from its own
		// `configureServer`, which reads `.platform-proxy-wrangler.jsonc` and
		// fails on a fresh checkout if we haven't written it yet. Vite awaits
		// these hooks in order.
		{
			name: 'add-worker-exports-dev-config',
			apply: 'serve',
			configureServer: {
				order: 'pre',
				handler: writeConfigs
			}
		},
		// Starts the sidecar in normal order, after SvelteKit's hooks. Starting
		// it earlier makes wrangler reload it when SvelteKit regenerates files
		// the bundle watches (e.g. the tsconfig chain), dropping in-flight work
		// such as a just-created Workflow.
		{
			name: 'add-worker-exports-dev',
			apply: 'serve',

			// Lets the CLI (`sveltekit-add-worker-exports write-config`) find the
			// plugin options in a loaded vite config.
			api: { options },

			config() {
				return {
					define: {
						__DEV_WORKER_PORT__: JSON.stringify(devPort)
					}
				};
			},

			configResolved(config) {
				root = config.root;
				mode = config.mode;
			},

			async configureServer(server) {
				// Vite runs `closeBundle` from `server.close()` in every mode;
				// the HTTP server's `close` event covers a server closed directly.
				// In middleware mode (Vitest, custom servers) there is no HTTP
				// server at all, so `closeBundle` is the one that counts.
				server.httpServer?.once('close', () => void shutdown());

				const pluginNames = server.config.plugins.map((plugin) => plugin.name);
				if (!shouldStartSidecar(options.sidecar, pluginNames)) return;

				// Dynamic import — see readModuleRules for why.
				const { unstable_startWorker } = await import('wrangler');

				const structuredLogsHandler =
					options.structuredLogsHandler ?? makeDefaultWorkerLogHandler(sidecarLogName);

				const registryPath = getWranglerRegistryPath();
				await removeDeadRegistryEntry(registryPath, registeredSidecarName);

				workerStarting = unstable_startWorker({
					config: tempConfigPath ?? undefined,
					// Wrangler falls back to CLOUDFLARE_ENV when resolving the
					// config (and the sidecar's name), but not when choosing which
					// `.env` / `.dev.vars` files to load: without `env`, only `.env`
					// and `.env.local` are read, and they override the env's `vars`.
					// Passing it adds `.env.<env>` / `.dev.vars.<env>`, matching
					// `wrangler dev --env <env>`. See
					// https://github.com/oselvar/sveltekit-add-worker-exports/issues/11
					env: configKind === 'wrangler' ? process.env.CLOUDFLARE_ENV : undefined,
					// `testScheduled` mounts a `/__scheduled` endpoint on the sidecar
					// so cron handlers can be invoked manually in dev — wrangler dev
					// never auto-fires crons. Curl
					// `http://localhost:<devPort>/__scheduled?cron=*+*+*+*+*` to
					// trigger your `scheduled` handler.
					//
					// `structuredLogsHandler` (added in wrangler 4.99) routes each
					// worker log line through `onWorkerLog`. Without it, wrangler
					// pipes worker logs through its own Logger which can get
					// swallowed when `unstable_startWorker` is driven
					// programmatically — `console.log` inside the worker
					// disappears. Cast is needed because peer wrangler types may
					// be older.
					dev: {
						registry: registryPath,
						// With adapter 10, persist where the platform proxy does (see
						// ADAPTER_10_PERSIST_ROOT). Otherwise wrangler's default,
						// `.wrangler/state`, which is where adapter 9's proxy persists
						// by default.
						persist:
							configKind === 'cloudflare' ? resolve(root, ADAPTER_10_PERSIST_ROOT) : undefined,
						testScheduled: true,
						structuredLogsHandler
					} as Parameters<typeof unstable_startWorker>[0]['dev'],
					build: {
						nodejsCompatMode: (parsedConfig: Unstable_Config) =>
							getNodejsCompatMode(parsedConfig.compatibility_date, parsedConfig.compatibility_flags)
					}
				});
				await workerStarting;
			},

			async closeBundle() {
				await shutdown();
			}
		}
	];
}

/**
 * Default handler for sidecar worker logs. Writes each line to stdout (or
 * stderr for `error` level) tagged with the sidecar name so it's obvious
 * which process produced it.
 */
function makeDefaultWorkerLogHandler(sidecarName: string): (log: WorkerdStructuredLog) => void {
	const prefix = `[${sidecarName}]`;
	return ({ level, message }) => {
		const stream = level === 'error' ? process.stderr : process.stdout;
		stream.write(`${prefix} ${message}\n`);
	};
}

async function exists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

export type NodeJSCompatMode = 'als' | 'v1' | 'v2' | null;

/** From this compatibility date, `nodejs_compat` is on unless `no_nodejs_compat` is set. */
const NODEJS_COMPAT_DEFAULT_ON_DATE = '2026-08-04';
/** From this compatibility date, `nodejs_compat` means v2. */
const NODEJS_COMPAT_V2_SWITCH_OVER_DATE = '2024-09-23';

/**
 * Resolves the Node.js compat mode the way wrangler's own `getNodeCompat`
 * does (workers-utils `node-compat.ts` / `compatibility-date.ts`).
 *
 * The dev sidecar passes it to `unstable_startWorker` as the
 * `build.nodejsCompatMode` hook. wrangler before 4.113 doesn't derive the
 * mode itself and falls back to the legacy nodejs compat plugin, which warns
 * about `node:*` imports even with `nodejs_compat` enabled.
 *
 * This used to call miniflare's `getNodeCompat`, but miniflare
 * 5.20261103.0-beta (shipped with wrangler 4.157+) no longer exports it, and
 * importing a missing named export from miniflare (a CommonJS module) is a
 * SyntaxError that stops the plugin from loading. miniflare 4's copy also
 * predates the default-on date.
 *
 * Exported for tests.
 */
export function getNodejsCompatMode(
	compatibilityDate = '2000-01-01',
	compatibilityFlags: readonly string[] = []
): NodeJSCompatMode {
	const has = (flag: string) => compatibilityFlags.includes(flag);
	const isDefaultOn = compatibilityDate >= NODEJS_COMPAT_DEFAULT_ON_DATE;
	const isV1Enabled = has('nodejs_compat') || (isDefaultOn && !has('no_nodejs_compat'));
	const isV2Enabled =
		has('nodejs_compat_v2') ||
		(!has('no_nodejs_compat_v2') &&
			(isDefaultOn || (isV1Enabled && compatibilityDate >= NODEJS_COMPAT_V2_SWITCH_OVER_DATE)));
	if (isV2Enabled) return 'v2';
	if (isV1Enabled) return 'v1';
	if (has('nodejs_als')) return 'als';
	return null;
}
