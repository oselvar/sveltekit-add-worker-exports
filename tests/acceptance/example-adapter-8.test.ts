// The example app on adapter-cloudflare 8 (example-adapter-8/). See appSuites.ts.
import { defineAppSuites } from './appSuites';
import { EXAMPLE_ADAPTER_8_PORTS } from './ports';

defineAppSuites({
	name: 'example-adapter-8',
	...EXAMPLE_ADAPTER_8_PORTS,
	workerEntry: '_worker.js'
});
