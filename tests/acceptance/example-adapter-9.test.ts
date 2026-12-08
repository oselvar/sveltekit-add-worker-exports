// The example app on adapter-cloudflare 9 (example-adapter-9/). See appSuites.ts.
import { defineAppSuites } from './appSuites';
import { EXAMPLE_ADAPTER_9_PORTS } from './ports';

defineAppSuites({ name: 'example-adapter-9', ...EXAMPLE_ADAPTER_9_PORTS, adapter: 9 });
