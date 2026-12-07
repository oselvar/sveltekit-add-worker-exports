# @oselvar/sveltekit-add-worker-exports

A Vite plugin that makes any class-based Cloudflare Worker export (Durable Objects, Workflows, `WorkerEntrypoint` RPC, voice agents, …) and any non-fetch handler (`scheduled`, `queue`, `email`, `tail`, `trace`) work with SvelteKit on Cloudflare, in both dev and production.

Requires **SvelteKit 3** and `@sveltejs/adapter-cloudflare` 8 or 9 (see [`example/`](example) for adapter 9 and [`example-adapter-8/`](example-adapter-8) for adapter 8). The setup below is for adapter 9; [adapter-cloudflare 8](#adapter-cloudflare-8) lists what differs. SvelteKit 2 is supported up to version 2.x of this plugin.

**Build mode:** SvelteKit's `adapter-cloudflare` generates a Worker entry (`worker/index.js`, or `_worker.js` with adapter 8) with only a default export (the fetch handler). Cloudflare Workers requires class-based bindings (Durable Objects, Workflows, `WorkerEntrypoint`, etc.) to be **named exports**, and non-fetch handlers (`scheduled`, `queue`, `email`, …) to be **methods on the default export**. This plugin post-processes the build output to merge both kinds onto SvelteKit's worker.

**Dev mode:** `getPlatformProxy` (used by `adapter-cloudflare` in dev) can't run internal Durable Objects, Workflows, or other class-based bindings. This plugin starts a separate wrangler dev server that runs the real worker with hot-reload. SvelteKit `+server.ts` handlers call bindings through `env.MY_BINDING.<rpc>()` (with `import { env } from 'cloudflare:workers'`) as usual — the plugin rewrites those bindings to point at the sidecar via wrangler's dev registry, so cross-worker calls Just Work. WebSocket clients in dev connect to the sidecar directly on a separate port — see [WebSockets](#websockets) below. The sidecar also exposes `/__scheduled` so `scheduled` handlers can be fired manually in dev — see [Scheduled, queue, email, tail handlers](#scheduled-queue-email-tail-handlers).

## What this works with

The plugin is binding-agnostic: if Cloudflare resolves it through a named class export plus a `wrangler.jsonc` binding, or through a method on the default export, the plugin handles it. Confirmed working:

- Durable Objects
- Workflows (`WorkflowEntrypoint`)
- Voice agents
- `scheduled` (cron triggers) — see [Scheduled, queue, email, tail handlers](#scheduled-queue-email-tail-handlers)

It should also work with `WorkerEntrypoint` RPC and any future class-based export that follows the same export-plus-binding pattern, as well as `queue`, `email`, `tail`, and `trace` — anything Cloudflare invokes as a method on the worker's default export. The examples below use Durable Objects and Workflows because they're the most common, but the wiring is the same for any class-based entrypoint — export the class from your entry point, declare the binding in `wrangler.jsonc`, and call it via `env.MY_BINDING` in your routes.

## Install

```bash
pnpm add -D @oselvar/sveltekit-add-worker-exports
```

`esbuild`, `vite`, and `wrangler` are peer dependencies -- your SvelteKit project already has them.

## Usage

Create a worker entry point that exports your class-based bindings:

```typescript
// src/lib/server/index.ts
export { MyDurableObject } from './MyDurableObject';
export { MyWorkflow } from './MyWorkflow';
```

Workflow classes (extending `WorkflowEntrypoint`) are exported the same way as Durable Objects — the plugin merges them into the Worker entry as named exports. Declare them in `wrangler.jsonc` under `workflows`, and they become available as bindings (e.g. `env.MY_WORKFLOW.create({ params })`) in both dev and production.

If clients need to talk directly to the dev sidecar over HTTP (e.g. WebSockets), also export a default fetch handler — see [WebSockets](#websockets) below.

Add the plugin to your `vite.config.ts` **after** `sveltekit()`, and point `adapter-cloudflare`'s platform proxy at the generated `.platform-proxy-wrangler.jsonc`:

```typescript
// vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-cloudflare';
import { addWorkerExports } from '@oselvar/sveltekit-add-worker-exports';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [
    await sveltekit({
      adapter: adapter({
        platformProxy: {
          configPath: '.platform-proxy-wrangler.jsonc',
          persist: { path: fileURLToPath(new URL('.wrangler/state', import.meta.url)) }
        }
      })
    }),
    addWorkerExports({ entryPoint: 'src/lib/server/index.ts' })
  ]
});
```

The plugin writes `.platform-proxy-wrangler.jsonc` with internal Durable Object and Workflow bindings rewritten to cross-worker form (each gets a `script_name` pointing at the sidecar), so `env.MY_DO` and `env.MY_WORKFLOW` calls in `+server.ts` reach the sidecar via the wrangler dev registry. Without this config path, `getPlatformProxy` would try to run the DO/Workflow classes itself and warn that it can't.

> [!IMPORTANT]
> **Always set `persist.path` to an absolute path**, as above. Leaving `persist` out is not enough: the default path is relative too. With wrangler 4.129 and later, every Workflow `create()` call in `vite dev` then fails with `Failed to wait for persisted workflow instance '…' deletion`, because miniflare rejects relative persist paths for Workflows.

The plugin auto-discovers your `wrangler.jsonc` (or `wrangler.toml`) and reads bindings, workflows, migrations, and compatibility settings from it. For the dev sidecar it sets `main` to your source entry.

Don't set `main` in your wrangler config. adapter-cloudflare 9 sets the Worker entry itself, and refuses to start if `main` points into `.svelte-kit/cloudflare`. You don't need `assets.directory` either. The adapter writes its own config to `.svelte-kit/cloudflare/worker/wrangler.json`, and `wrangler dev` and `wrangler deploy` pick it up through `.wrangler/deploy/config.json`.

`vite build` prints a warning that `rules` in your wrangler config is ignored in a Vite project. That's about SvelteKit's own build. This plugin still applies your `rules` to your `entryPoint` (see [Importing non-JS modules](#importing-non-js-modules-sql-txt-)).

### adapter-cloudflare 8

Adapter 8 writes the Worker to `.svelte-kit/cloudflare/_worker.js`, in the same directory as the public assets, and needs your wrangler config to point at both:

```jsonc
// wrangler.jsonc (adapter-cloudflare 8 only)
"main": ".svelte-kit/cloudflare/_worker.js",
"assets": { "binding": "ASSETS", "directory": ".svelte-kit/cloudflare" }
```

Everything else is the same. The plugin finds either Worker entry, so `addWorkerExports()` needs no change when you move from adapter 8 to 9: remove `main` and `assets.directory` from your wrangler config and upgrade the adapter. Adapter 9 needs version 3 or later of this plugin. Earlier versions look only for `_worker.js`, find nothing to patch, and leave you with a build that has no class exports.

### Calling Workflows

`+server.ts` calls workflows the same way in dev and production:

```typescript
import { env } from 'cloudflare:workers';

export const POST: RequestHandler = async ({ params, request }) => {
  const userMessage = await request.text();
  const instance = await env.MY_WORKFLOW.create({
    params: { ... }
  });
  return new Response(instance.id);
};
```

The sidecar runs the real `WorkflowEntrypoint` class; calls reach it via the `script_name` rewrite in the platform-proxy config. This requires `wrangler >= 4.98.0` ([cloudflare/workers-sdk#13863](https://github.com/cloudflare/workers-sdk/pull/13863)).

If `create()` fails in dev with `Failed to wait for persisted workflow instance '…' deletion`, your `platformProxy.persist.path` is missing or relative. Set it to an absolute path, as shown in [Usage](#usage).

### Testing the production build locally

`vite dev` exercises your code via the wrangler-dev sidecar; it does *not* exercise the merged Worker entry. To verify the production wiring (named class exports + SvelteKit routes in the same worker), run wrangler against the build output:

```bash
pnpm build              # produces the Worker entry with merged exports
pnpm wrangler dev       # serves the build output
```

This serves the exact bundle that gets deployed, with local Durable Object storage. Exercise whichever route calls your binding (HTTP, WebSocket, whatever your app uses) and confirm the response — that proves the request flowed through the SvelteKit `+server.ts` and into your class.

A handy shortcut is to add a `preview` script to `package.json`:

```json
{
  "scripts": {
    "preview": "wrangler dev"
  }
}
```

> Note: `vite preview` is *not* suitable here — it only serves static assets and cannot run Durable Objects. Always use `wrangler dev` to preview the production worker.

### Wrangler environments

Set `CLOUDFLARE_ENV` to run dev against one of the `env` blocks in your wrangler config:

```bash
CLOUDFLARE_ENV=staging pnpm dev
```

The sidecar then behaves like `wrangler dev --env staging`: it uses `env.staging`'s bindings and `vars`, loads `.env.staging` / `.env.staging.local` (or `.dev.vars.staging`) on top of `.env` / `.env.local`, and registers as `<name>-dev-worker-staging`. As with wrangler, values in `.env` files override `vars`.

## Scheduled, queue, email, tail handlers

Cloudflare invokes non-fetch handlers (`scheduled`, `queue`, `email`, `tail`, `trace`) as methods on the worker's default export, not as named exports. Put them on the `default` export of your entry point and the plugin merges them onto the production worker's default alongside SvelteKit's fetch handler:

```typescript
// src/lib/server/index.ts
export { MyDurableObject } from './MyDurableObject';
export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    // runs from the cron triggers in wrangler.jsonc
  }
};
```

If you also need a dev-only `fetch` (e.g. for WebSocket upgrades), put it on the same default — the plugin keeps the non-`fetch` handlers and drops `fetch` in production. See [WebSockets](#websockets) below for the full shape.

### Firing scheduled in dev

Wrangler dev never auto-fires crons — `triggers.crons` in `wrangler.jsonc` is only honored on the real Cloudflare edge. The plugin enables `testScheduled` on the sidecar so you can invoke the handler manually:

```bash
curl 'http://localhost:8787/__scheduled?cron=*+*+*+*+*'
```

The `cron` query parameter (URL-encoded — `+` instead of spaces) is what gets passed to your handler as `event.cron`. Stdout from the sidecar lands in the vite terminal.

To fire it against the production build (`wrangler dev`, see [Testing the production build locally](#testing-the-production-build-locally)), use `http://localhost:8787/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`. With adapter-cloudflare 9, `wrangler dev --test-scheduled` doesn't add `/__scheduled` there, because the adapter's output isn't bundled by wrangler.

## WebSockets

`vite dev` doesn't proxy WebSocket upgrades to the wrangler-dev sidecar, so in dev mode the browser needs to connect to the sidecar directly. The plugin exposes the sidecar's port as a compile-time constant `__DEV_WORKER_PORT__` for exactly this.

The pattern: one helper handles the upgrade-and-forward, called from both the dev sidecar's fetch handler and the production `+server.ts` route, so both code paths stay in sync.

```typescript
// src/lib/server/forwardWebSocket.ts
export async function forwardWebSocket<T extends Rpc.DurableObjectBranded | undefined>(
  request: Request,
  namespace: DurableObjectNamespace<T>,
  name: string
): Promise<Response> {
  if (request.headers.get('upgrade') !== 'websocket') {
    return new Response('Expected WebSocket', { status: 426 });
  }
  const id = namespace.idFromName(name);
  return namespace.get(id).fetch(request);
}
```

Put a `fetch` on the entry's default export so the dev sidecar can receive the direct connection:

```typescript
// src/lib/server/index.ts
import { forwardWebSocket } from './forwardWebSocket';

export { MyDurableObject } from './MyDurableObject';
export { MyWorkflow } from './MyWorkflow';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const match = new URL(request.url).pathname.match(/^\/ws\/(.+)$/);
    if (!match) return new Response('Not found', { status: 404 });
    return forwardWebSocket(request, env.MY_DO, match[1]);
  }
};
```

In production this `fetch` is dropped (SvelteKit owns request handling — the plugin's merge strips it). The same path is served through a `+server.ts` route that delegates to the same helper:

```typescript
// src/routes/ws/[id]/+server.ts
import { env } from 'cloudflare:workers';
import { forwardWebSocket } from '#lib/server/forwardWebSocket.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, request }) =>
  forwardWebSocket(request, env.MY_DO, params.id);
```

Any change to the upgrade-and-forward logic (auth, rate-limiting, response shape) now lives in one place and applies to both dev and production.

### Connecting from the client

Use `__DEV_WORKER_PORT__` to pick between the sidecar (dev) and the SvelteKit route (production):

```typescript
import { dev } from '$app/env';

let wsUrl: string;
if (dev) {
  wsUrl = `ws://${window.location.hostname}:${__DEV_WORKER_PORT__}/ws/${id}`;
} else {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl = `${protocol}//${window.location.host}/ws/${id}`;
}
const ws = new WebSocket(wsUrl);
```

Add the type declaration to your `src/app.d.ts`:

```typescript
declare global {
  const __DEV_WORKER_PORT__: number;
}
```

## Importing non-JS modules (`.sql`, `.txt`, …)

Wrangler lets workers import non-JavaScript files as modules via
[module rules](https://developers.cloudflare.com/workers/wrangler/configuration/#bundling):
`Text` rules import as a `string`, `Data` rules as an `ArrayBuffer`. Wrangler
applies a set of default rules even without any config — `**/*.txt`,
`**/*.html`, and `**/*.sql` as `Text`, `**/*.bin` as `Data`.

The plugin honors the same contract in both modes: the dev sidecar is bundled
by wrangler itself, and the build-mode esbuild pass translates the `rules`
from your wrangler config (plus wrangler's defaults) into esbuild loaders and
inlines the file contents into `_extra_exports.js`.

This makes [Drizzle's durable-sqlite migrations](https://orm.drizzle.team/docs/sqlite/connect-cloudflare-do)
work out of the box ([#8](https://github.com/oselvar/sveltekit-add-worker-exports/issues/8)):
the generated `drizzle/migrations.js` imports `.sql` files, which wrangler's
default rules cover — no `rules` config needed. Custom extensions need a rule:

```jsonc
// wrangler.jsonc
"rules": [{ "type": "Text", "globs": ["**/*.graphql"], "fallthrough": true }]
```

And a type declaration so TypeScript accepts the import:

```typescript
// src/app.d.ts
declare module '*.graphql' {
	const contents: string;
	export default contents;
}
```

Caveats:

- `CompiledWasm`, `PythonModule`, and `PythonRequirement` rules can't be
  inlined into the single-file production bundle; importing a file matched by
  one fails the build with an explanatory error.
- Glob matching in build mode uses miniflare's matcher (`globstar` semantics,
  matched against resolved file paths) while wrangler's dev bundler matches
  import specifiers with non-`globstar` semantics. The canonical shapes
  (`**/*.ext`) behave identically under both; exotic globs may differ.

## Options

| Option | Type | Required | Default | Description |
|--------|------|----------|---------|-------------|
| `entryPoint` | `string` | Yes | -- | Path to the file that exports your DO/Workflow classes |
| `outputDir` | `string` | No | `.svelte-kit/cloudflare` | The adapter's output directory. The Worker entry is `worker/index.js` in it (adapter 9) or `_worker.js` (adapter 8) |
| `wranglerConfig` | `string` | No | auto-discovered | Path to wrangler config file |
| `devPort` | `number` | No | `8787` | Port for the dev worker server |
| `structuredLogsHandler` | `(log) => void` | No | prints to stdout/stderr | Handles each log line from the sidecar worker. Pass `() => {}` to silence |
| `sidecar` | `boolean \| 'auto'` | No | `'auto'` | Whether `vite dev` starts the sidecar. `'auto'` starts it except in the Vite server Vitest creates for your tests. A `vite dev` spawned by a test still gets its sidecar |

## How it works

### Build mode

The plugin runs in Vite's `buildApp` hook, after SvelteKit's adapter has generated its Worker entry: `worker/index.js` with adapter-cloudflare 9, `_worker.js` with adapter 8. It then:

1. Bundles your `entryPoint` with esbuild into `_extra_exports.js`, applying the wrangler config's module `rules` (plus wrangler's defaults) so `.sql`/`.txt`-style imports are inlined — see [Importing non-JS modules](#importing-non-js-modules-sql-txt-)
2. Renames the adapter's Worker entry to `_sveltekit_worker.js`, in the same directory
3. Creates a new Worker entry in its place that re-exports the named exports and merges the entry's `default` handlers (`scheduled`, `queue`, `email`, …) onto the SvelteKit default:

```javascript
import sveltekitWorker from './_sveltekit_worker.js';
import * as extra from './_extra_exports.js';
export * from './_extra_exports.js';
const { fetch: _ignored, ...extraHandlers } = extra.default ?? {};
export default { ...sveltekitWorker, ...extraHandlers };
```

4. With adapter 8 only: appends its own outputs (`_sveltekit_worker.js`, `_extra_exports.js`, and their `.map` sidecars) to the adapter's `.assetsignore`. Adapter 9 keeps the Worker in `worker/`, apart from the public assets in `client/`, so this step isn't needed there. These are server-side / Durable Object bundles and source maps; the adapter's generated `.assetsignore` only excludes its own outputs, so without this Cloudflare would serve them as public static assets (the maps' `sourcesContent` would expose your original TypeScript). `.assetsignore` only controls public asset serving — the files stay on disk, so wrangler still bundles the worker and uploads its source maps.

If it finds neither Worker entry, the build fails with an error instead of producing a Worker without your exports.

### Dev mode

The plugin reads your wrangler config, creates a temporary config with `main` pointing to your `entryPoint`, and starts a wrangler dev server via `unstable_startWorker`. This gives you:

- Real workerd runtime (not emulated)
- Hot-reload when you change DO code
- Same WebSocket protocol as production
- Fully typed Durable Object bindings (see below)

The sidecar stops when the Vite server closes, including servers in middleware mode, which have no HTTP server of their own. It isn't started in the Vite server Vitest creates for your tests, so you don't need to leave the plugin out of `vite.config.ts` there. Set `sidecar: true` if those tests do talk to it.

### Caveat: shared modules load twice

Your `entryPoint` is bundled separately from SvelteKit, so a module that both your entry and your routes import (say `#lib/server/db.ts`) gets two copies, each with its own module-level state:

- **Build:** esbuild inlines one copy into `_extra_exports.js` and SvelteKit's server build inlines another. Both end up in the same deployed Worker, as two separate module instances.
- **Dev:** your Durable Objects and Workflows run in the wrangler sidecar, a separate workerd process. SvelteKit runs in Vite's dev server, so the two sides share nothing in memory.

Most of the time this doesn't matter. It does if you rely on a module-level singleton being the same object on both sides, such as a cache, a registry or a client initialised in one place. It also matters for `instanceof` checks against a class from the other copy, and for the extra startup cost and bundle size of the duplicate code. Pass data between the two sides through bindings (DO stubs, Workflow params, KV, D1, …), not through shared module state.

This is inherent in adding exports from outside SvelteKit's build. The upstream fix in [sveltejs/kit#17708](https://github.com/sveltejs/kit/pull/17708) builds both into one module graph instead. See [When this plugin can be retired](#when-this-plugin-can-be-retired).

### Generating typed bindings

The dev plugin runs the sidecar from a derived `.dev-worker-wrangler.jsonc`: your wrangler config with `main` pointing to your source entry point and `assets` removed. Use it to generate fully generic Cloudflare types:

```bash
npx sveltekit-add-worker-exports write-config
wrangler types --config .dev-worker-wrangler.jsonc
```

This produces typed DO bindings like `DurableObjectNamespace<MyDurableObject>` instead of the untyped `DurableObjectNamespace` you get from the default `wrangler.jsonc`, which has no `main` (adapter 9) or one that points to the SvelteKit build output (adapter 8, which also drags `.svelte-kit/cloudflare/_worker` into `tsc` via `mainModule`).

`write-config` writes the same file the dev server does, without starting it. It reads `entryPoint` (and `wranglerConfig`, if set) from the `addWorkerExports()` call in your `vite.config.ts`, so it works in CI. Add scripts to `package.json`:

```json
{
  "scripts": {
    "types": "sveltekit-add-worker-exports write-config && wrangler types --config .dev-worker-wrangler.jsonc",
    "types:check": "sveltekit-add-worker-exports write-config && wrangler types --config .dev-worker-wrangler.jsonc --check"
  }
}
```

Commit `worker-configuration.d.ts` and run `types:check` in CI to catch stale types. Add `.dev-worker-wrangler.jsonc` to `.gitignore`.

Options: `--out <path>` changes the output file, `--vite-config <path>` points at a non-default vite config, and `--entry <path>` (with optional `--wrangler-config <path>`) skips loading the vite config altogether. From code, use `writeDevWorkerConfig({ entryPoint })` or the pure `deriveDevWorkerConfig(config, { entryPoint })`.

## Why this exists

SvelteKit's adapter-cloudflare does not support named exports from the worker entry point ([sveltejs/kit#1712](https://github.com/sveltejs/kit/issues/1712)) — which blocks every class-based Cloudflare binding, not just Durable Objects. Additionally, `getPlatformProxy` (used for local dev) cannot run internal class-based bindings because it uses an empty worker script.

## When this plugin can be retired

This plugin is a stopgap. adapter-cloudflare 9 moved to `@cloudflare/vite-plugin` 1.x for its config and build output, but it [doesn't support Durable Objects or Workflows](https://svelte.dev/docs/kit/adapter-cloudflare#Runtime-APIs-Testing-locally) yet. SvelteKit is adding native support in two stacked PRs by a SvelteKit maintainer, both open drafts as of December 2026:

- [sveltejs/kit#17707](https://github.com/sveltejs/kit/pull/17707) runs `vite dev` in workerd with `@cloudflare/vite-plugin` v2.
- [sveltejs/kit#17708](https://github.com/sveltejs/kit/pull/17708) builds on it. It lets `entrypoint` in `cloudflare.config.ts` point at your own Worker, which exports your classes and calls SvelteKit's `fetch`. It closes [#1712](https://github.com/sveltejs/kit/issues/1712), [#10496](https://github.com/sveltejs/kit/issues/10496) and [#13692](https://github.com/sveltejs/kit/issues/13692).

```ts
// src/worker.ts (sveltejs/kit#17708)
import { DurableObject } from 'cloudflare:workers';
import { fetch } from '@sveltejs/adapter-cloudflare/worker';

export class Counter extends DurableObject {}

export default { fetch };
```

They replace the earlier [#15627](https://github.com/sveltejs/kit/pull/15627) and [#17666](https://github.com/sveltejs/kit/pull/17666), which are both closed.

Once they land, SvelteKit handles everything this plugin does, natively:

- **Build:** your Worker and SvelteKit are built together into one module graph. There's no `_worker.js` post-processing and no second esbuild pass, so shared modules load once (see [Caveat: shared modules load twice](#caveat-shared-modules-load-twice)).
- **Dev:** Durable Objects and Workflows run in the same Worker as SvelteKit on workerd. There's no sidecar via `unstable_startWorker`, no platform-proxy `script_name` rewrite, no separate WebSocket port and no dev registry routing.
- **Types:** typed bindings (`DurableObjectNamespace<MyDO>`) come from your own entry, with no `.dev-worker-wrangler.jsonc` indirection.

Migrating should be small, because your `entryPoint` already exports the classes. Add `export default { fetch }` (merging in any `scheduled`/`queue`/… handlers you export today), point `entrypoint` at it, and remove `addWorkerExports()`.

## License

MIT
