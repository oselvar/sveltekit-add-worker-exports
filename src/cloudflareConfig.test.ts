import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readBaseConfig, readModuleRules, usesCloudflareConfig } from './index';

const root = join(import.meta.dirname, '__fixtures__', 'cloudflareConfig');
const frag = { type: 'Text' as const, globs: ['**/*.frag'], fallthrough: true };

describe('cloudflare.config.ts (adapter-cloudflare 10)', () => {
	it('is detected by the file in the root', () => {
		expect(usesCloudflareConfig(root)).toBe(true);
		expect(usesCloudflareConfig(join(root, '..'))).toBe(false);
	});

	it('is converted to a wrangler config with the bindings to its own classes internal', async () => {
		const { kind, config, ownBindings, sidecarBindings } = await readBaseConfig(
			{},
			{ root, mode: 'production' }
		);

		expect(ownBindings).toEqual(['ECHO', 'BOT_WORKFLOW']);
		expect(sidecarBindings).toEqual([]);

		expect(kind).toBe('cloudflare');
		expect(config.name).toBe('fixture-worker');
		expect(config.durable_objects.bindings).toEqual([
			{ name: 'ECHO', class_name: 'EchoDO' },
			{ name: 'OTHER', class_name: 'OtherDO', script_name: 'other-worker' }
		]);
		expect(config.workflows).toEqual([
			{ binding: 'BOT_WORKFLOW', name: 'bot-workflow', class_name: 'BotWorkflow' }
		]);
		expect(Object.keys(config.exports)).toEqual(['EchoDO', 'BotWorkflow']);
	});

	it('has the bindings to the dev sidecar internal too', async () => {
		const { config, ownBindings, sidecarBindings } = await readBaseConfig({}, { root });

		expect(ownBindings).toEqual([]);
		expect(sidecarBindings).toEqual(['ECHO', 'BOT_WORKFLOW']);
		expect(config.name).toBe('fixture-worker');
		expect(config.durable_objects.bindings).toEqual([
			{ name: 'ECHO', class_name: 'EchoDO' },
			{ name: 'OTHER', class_name: 'OtherDO', script_name: 'other-worker' }
		]);
		expect(config.workflows).toEqual([
			{ binding: 'BOT_WORKFLOW', name: 'bot-workflow', class_name: 'BotWorkflow' }
		]);
	});

	it('is evaluated with the Vite mode', async () => {
		const { config } = await readBaseConfig({}, { root, mode: 'staging' });

		expect(config.vars).toEqual({ MODE: 'staging' });
	});

	it('gets the rules from the plugin options', async () => {
		const { config } = await readBaseConfig({ rules: [frag] }, { root });

		expect(config.rules).toEqual([frag]);
		expect(await readModuleRules({ entryPoint: 'x.ts', rules: [frag] }, root)).toEqual([
			{ type: 'Text', include: ['**/*.frag'], fallthrough: true }
		]);
	});
});
