# example

An echo chat on **SvelteKit 3** (`@sveltejs/kit@3` + `@sveltejs/adapter-cloudflare@10`)
with a Durable Object, a Workflow, a voice agent and a cron handler, all added
to the SvelteKit Worker by the plugin. The acceptance tests run against it.

[`../example-adapter-9`](../example-adapter-9) is the same app on adapter 9.

## Things to note

- **No `svelte.config.js`.** SvelteKit 3 doesn't read it; kit configuration is
  passed directly to the `sveltekit(...)` plugin in
  [`vite.config.ts`](vite.config.ts) (which is async, hence the `await`).
- **[`cloudflare.config.ts`](cloudflare.config.ts) instead of a wrangler
  config.** adapter-cloudflare 10 reads it. It has no `entrypoint`: the adapter
  sets the Worker entry itself and writes it to
  `.cloudflare/output/v1/workers/default/bundle/index.js`.
- **Module `rules` are passed to the plugin** in [`vite.config.ts`](vite.config.ts),
  because `cloudflare.config.ts` has none.
- **Bindings come from `cloudflare:workers`**, not `event.platform`:
  `import { env } from 'cloudflare:workers'`.
- **`#lib` instead of `$lib`.** SvelteKit 3 removed the `$lib` alias. This app
  maps `#lib/*` to `src/lib/*` with the `imports` field in
  [`package.json`](package.json).

## Scripts

`pnpm dev`, `pnpm build`, `pnpm preview` (`vite preview`, which runs the build
output in workerd) and `pnpm check`.
