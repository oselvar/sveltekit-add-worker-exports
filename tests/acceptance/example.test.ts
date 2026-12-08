// The example app on adapter-cloudflare 10 (example/). See appSuites.ts.
import { defineAppSuites } from './appSuites';
import { EXAMPLE_PORTS } from './ports';

defineAppSuites({ name: 'example', ...EXAMPLE_PORTS, adapter: 10 });
