# example

An echo chat on **SvelteKit 3** (`@sveltejs/kit@3` + `@sveltejs/adapter-cloudflare@9`)
with a Durable Object, a Workflow, a voice agent and a cron handler, all added
to the SvelteKit Worker by the plugin. The acceptance tests run against it.

[`../example-adapter-8`](../example-adapter-8) is the same app on adapter 8.

## Things to note

- **No `svelte.config.js`.** SvelteKit 3 doesn't read it; kit configuration is
  passed directly to the `sveltekit(...)` plugin in
  [`vite.config.ts`](vite.config.ts) (which is async, hence the `await`).
- **No `main` in [`wrangler.jsonc`](wrangler.jsonc).** adapter-cloudflare 9 sets
  the Worker entry itself and writes it to
  `.svelte-kit/cloudflare/worker/index.js`.
- **Bindings come from `cloudflare:workers`**, not `event.platform`:
  `import { env } from 'cloudflare:workers'`.
- **`#lib` instead of `$lib`.** SvelteKit 3 removed the `$lib` alias. This app
  maps `#lib/*` to `src/lib/*` with the `imports` field in
  [`package.json`](package.json).

## Scripts

`pnpm dev`, `pnpm build`, `pnpm preview` (`wrangler dev` against the build
output) and `pnpm check`.
