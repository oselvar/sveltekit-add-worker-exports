# example-adapter-8

The same app as [`../example`](../example), on `@sveltejs/adapter-cloudflare@8`
instead of 9. It exists so the acceptance tests cover the adapter 8 build
output, which the plugin still supports.

## What's different from `example/`

- **`main` and `assets.directory` in [`wrangler.jsonc`](wrangler.jsonc).**
  Adapter 8 writes the Worker to `.svelte-kit/cloudflare/_worker.js`, in the
  same directory as the public assets, and the wrangler config has to point at
  both. Adapter 9 sets them itself.
- **The plugin adds its outputs to `.assetsignore`**, so they aren't served as
  public assets.
- **`devPort: 8788`** in [`vite.config.ts`](vite.config.ts), so both apps' dev
  servers can run at the same time.

See the repo README's "adapter-cloudflare 8" section.
