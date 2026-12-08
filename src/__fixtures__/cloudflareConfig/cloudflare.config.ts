import { bindings, defineConfig, exports } from '@cloudflare/config';

// An adapter-cloudflare 10 app: one Durable Object and one Workflow defined
// by the app's own Worker, and one Durable Object from another Worker.
export default defineConfig(({ mode }) => ({
	worker: {
		name: 'fixture-worker',
		compatibilityDate: '2026-05-13',
		compatibilityFlags: ['nodejs_compat'],
		env: {
			ASSETS: bindings.assets(),
			MODE: bindings.text(mode ?? 'none'),
			ECHO: bindings.durableObject({ worker: 'fixture-worker', exportName: 'EchoDO' }),
			OTHER: bindings.durableObject({ worker: 'other-worker', exportName: 'OtherDO' }),
			BOT_WORKFLOW: bindings.workflow({
				name: 'bot-workflow',
				worker: 'fixture-worker',
				exportName: 'BotWorkflow'
			})
		},
		exports: {
			EchoDO: exports.durableObject({ storage: 'sqlite' }),
			BotWorkflow: exports.workflow({ name: 'bot-workflow' })
		}
	}
}));
