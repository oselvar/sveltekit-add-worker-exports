import { bindings, defineConfig, exports } from '@cloudflare/config';
import { devWorkerName } from '../../config.ts';

// An adapter-cloudflare 10 app: one Durable Object and one Workflow defined
// by the app's own Worker, and one Durable Object from another Worker. Its
// own classes are bound to the dev sidecar in development.
export default defineConfig(({ mode }) => {
	const worker = mode === 'development' ? devWorkerName('fixture-worker') : 'fixture-worker';
	return {
		worker: {
			name: 'fixture-worker',
			compatibilityDate: '2026-05-13',
			compatibilityFlags: ['nodejs_compat'],
			env: {
				ASSETS: bindings.assets(),
				MODE: bindings.text(mode ?? 'none'),
				ECHO: bindings.durableObject({ worker, exportName: 'EchoDO' }),
				OTHER: bindings.durableObject({ worker: 'other-worker', exportName: 'OtherDO' }),
				BOT_WORKFLOW: bindings.workflow({
					name: 'bot-workflow',
					worker,
					exportName: 'BotWorkflow'
				})
			},
			exports: {
				EchoDO: exports.durableObject({ storage: 'sqlite' }),
				BotWorkflow: exports.workflow({ name: 'bot-workflow' })
			}
		}
	};
});
