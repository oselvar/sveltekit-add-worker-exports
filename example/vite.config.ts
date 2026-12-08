import { sveltekit } from '@sveltejs/kit/vite';
import adapter from '@sveltejs/adapter-cloudflare';
import { addWorkerExports } from '@oselvar/sveltekit-add-worker-exports';
import { defineConfig } from 'vite';

// SvelteKit 3 doesn't read svelte.config.js — kit configuration is passed
// directly to the `sveltekit(...)` plugin, which is async.
export default defineConfig({
	plugins: [
		await sveltekit({ adapter: adapter() }),
		addWorkerExports({
			entryPoint: 'src/lib/server/index.ts',
			// User-defined module rule: .frag imports resolve to the file contents
			// as a string, in dev (wrangler sidecar) and build (the plugin's esbuild
			// pass). `cloudflare.config.ts` has no `rules`, so they go here.
			rules: [{ type: 'Text', globs: ['**/*.frag'], fallthrough: true }]
		})
	]
});
