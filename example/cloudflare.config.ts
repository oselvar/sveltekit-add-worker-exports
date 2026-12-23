import { bindings, defineConfig, exports, triggers } from '@cloudflare/config';
import { devWorkerName } from '@oselvar/sveltekit-add-worker-exports/config';

// adapter-cloudflare 10 reads `cloudflare.config.ts` instead of a wrangler
// config. No `entrypoint`: the adapter sets the Worker entry itself.
const name = 'echo-example';

export default defineConfig(({ mode }) => {
	// In `vite dev`, the Durable Objects and the Workflow run in the plugin's
	// sidecar Worker: the adapter's platform proxy can't run them.
	const worker = mode === 'development' ? devWorkerName(name) : name;
	return {
		worker: {
			name,
			compatibilityDate: '2026-05-13',
			compatibilityFlags: ['nodejs_compat'],
			env: {
				ASSETS: bindings.assets(),
				// How long BotWorkflow "thinks" before replying. The acceptance tests
				// set BOT_THINK_SECONDS=0 (this file runs in Node, so it can read it).
				BOT_THINK_SECONDS: bindings.text(process.env.BOT_THINK_SECONDS ?? '2'),
				// Written by a +server.ts route, read by EchoDO in the sidecar: in dev,
				// both must see the same local state.
				NOTES: bindings.r2({ name: 'echo-example-notes' }),
				ECHO: bindings.durableObject({ worker, exportName: 'EchoDO' }),
				VOICED_AGENT: bindings.durableObject({ worker, exportName: 'VoicedAgent' }),
				BOT_WORKFLOW: bindings.workflow({
					name: 'bot-workflow',
					worker,
					exportName: 'BotWorkflow'
				})
			},
			exports: {
				EchoDO: exports.durableObject({ storage: 'sqlite' }),
				VoicedAgent: exports.durableObject({ storage: 'sqlite' }),
				BotWorkflow: exports.workflow({ name: 'bot-workflow' })
			},
			triggers: [triggers.scheduled({ schedule: '*/5 * * * *' })]
		}
	};
});
