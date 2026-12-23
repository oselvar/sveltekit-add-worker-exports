/**
 * Helpers for `cloudflare.config.ts`. This module has no dependencies, so the
 * Cloudflare config loader can evaluate it without loading esbuild or
 * wrangler.
 */

/**
 * The name of the dev sidecar Worker that runs the Durable Objects and
 * Workflows of the Worker called `workerName` during `vite dev`.
 *
 * With adapter-cloudflare 10, bind your own classes to it in development:
 *
 * ```ts
 * export default defineConfig(({ mode }) => {
 *   const worker = mode === 'development' ? devWorkerName(name) : name;
 *   return {
 *     worker: {
 *       name,
 *       env: { MY_DO: bindings.durableObject({ worker, exportName: 'MyDurableObject' }) }
 *     }
 *   };
 * });
 * ```
 */
export function devWorkerName(workerName: string = 'sveltekit'): string {
	return `${workerName}-dev-worker`;
}
