// The example app on adapter-cloudflare 9 (example/). See appSuites.ts.
import { defineAppSuites } from './appSuites';
import { EXAMPLE_PORTS } from './ports';

defineAppSuites({ name: 'example', ...EXAMPLE_PORTS, workerEntry: 'worker/index.js' });
