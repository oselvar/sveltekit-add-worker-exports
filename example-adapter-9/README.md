# example-adapter-9

The same app as [`../example`](../example), on `@sveltejs/adapter-cloudflare@9`
instead of 10. It exists so the acceptance tests cover the adapter 9 setup:
a [`wrangler.jsonc`](wrangler.jsonc) instead of `cloudflare.config.ts`, the
adapter's `platformProxy.configPath` pointing at the plugin's
`.platform-proxy-wrangler.jsonc`, and the build in
`.svelte-kit/cloudflare/worker/`.

Its dev sidecar runs on port 8788, so it can run alongside `example/`.

## Scripts

`pnpm dev`, `pnpm build`, `pnpm preview` (`wrangler dev` against the build
output) and `pnpm check`.

See the repo README's "adapter-cloudflare 9" section.
