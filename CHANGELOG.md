# Changelog

## [5.0.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v4.0.1...v5.0.0) (2026-12-23)

### ⚠ BREAKING CHANGES

* with adapter-cloudflare 10, cloudflare.config.ts must bind
  Durable Objects and Workflows to `devWorkerName(name)` in development (see
  the README). adapter-cloudflare 10.0.0 is no longer supported; use 10.0.1
  or later. Adapter 9 is unaffected.

### Features

* support adapter-cloudflare 10.0.1 and later ([3c2d310](https://github.com/oselvar/sveltekit-add-worker-exports/commit/3c2d310342b691c49a2922165b6415e9fc58b091))

## [4.0.1](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v4.0.0...v4.0.1) (2026-12-08)

### Bug Fixes

* read cloudflare.config.ts with @cloudflare/config rc.8 and share dev state with the sidecar ([ca1ad5e](https://github.com/oselvar/sveltekit-add-worker-exports/commit/ca1ad5e464746e02eb96e1abd227d136af53cfc0))

## [4.0.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v3.1.0...v4.0.0) (2026-12-08)

### ⚠ BREAKING CHANGES

* adapter-cloudflare 8 is no longer supported (use 3.x of
  this plugin). mergeAssetsIgnore and PLUGIN_ASSETS_IGNORE_ENTRIES are no
  longer exported.

### Features

* support adapter-cloudflare 10 and drop adapter 8 ([bba59b5](https://github.com/oselvar/sveltekit-add-worker-exports/commit/bba59b58ae43c7fa25cc743fb348fb7114752050))

## [3.1.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v3.0.0...v3.1.0) (2026-12-07)

### Features

* skip the dev sidecar in Vitest's Vite server and stop it reliably ([94a9545](https://github.com/oselvar/sveltekit-add-worker-exports/commit/94a954561b0166dc6cd5271f3f1e676f896b83a3))

## [3.0.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.2.2...v3.0.0) (2026-12-02)

### ⚠ BREAKING CHANGES

* requires SvelteKit 3 and @sveltejs/adapter-cloudflare 8
  or later. SvelteKit 2 and adapter-cloudflare 7 are no longer supported;
  stay on 2.x of this plugin for those. Peer dependencies are now
  @sveltejs/kit >=3, @sveltejs/adapter-cloudflare >=8, vite >=8 and
  wrangler >=4.98.0.

### Features

* support adapter-cloudflare 9 and drop SvelteKit 2 ([a8085f3](https://github.com/oselvar/sveltekit-add-worker-exports/commit/a8085f37747833be000d8262adc779e4ee1d5137))

## [2.2.2](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.2.1...v2.2.2) (2026-11-11)

### Bug Fixes

* don't depend on miniflare's removed getNodeCompat ([a971798](https://github.com/oselvar/sveltekit-add-worker-exports/commit/a9717984a28bf96011906fa794df08d7b5e71047))

## [2.2.1](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.2.0...v2.2.1) (2026-09-25)

### Bug Fixes

* load .env.<CLOUDFLARE_ENV> in the dev sidecar ([6f21d83](https://github.com/oselvar/sveltekit-add-worker-exports/commit/6f21d83b8dc7938e6b3f3253b7bfbf39f25297f0)), closes [#11](https://github.com/oselvar/sveltekit-add-worker-exports/issues/11)

## [2.2.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.1.2...v2.2.0) (2026-09-25)

### Features

* write the dev-worker config without vite dev ([a369847](https://github.com/oselvar/sveltekit-add-worker-exports/commit/a369847984407c508e9dc44249c7a49721406a3c)), closes [#9](https://github.com/oselvar/sveltekit-add-worker-exports/issues/9)

### Bug Fixes

* remove the sidecar's dead dev-registry entry before starting it ([a391842](https://github.com/oselvar/sveltekit-add-worker-exports/commit/a39184296aaebb0f3a1adf39ab8e2f40eee5984b))
* type errors in the example apps ([1457f8e](https://github.com/oselvar/sveltekit-add-worker-exports/commit/1457f8e6b33bf32a2042b385d7df5d4a69844f66)), closes [#lib](https://github.com/oselvar/sveltekit-add-worker-exports/issues/lib)
* write dev configs before adapter-cloudflare 8 reads them ([003994c](https://github.com/oselvar/sveltekit-add-worker-exports/commit/003994cda60d6d2c98609014e04a9709b143408a))

## [2.1.2](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.1.1...v2.1.2) (2026-07-16)

### Bug Fixes

* honor wrangler module rules in the production bundle ([8d54892](https://github.com/oselvar/sveltekit-add-worker-exports/commit/8d548923dd713c6c153e1c004a35e8f424f083a3)), closes [#8](https://github.com/oselvar/sveltekit-add-worker-exports/issues/8)

## [2.1.1](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.1.0...v2.1.1) (2026-06-20)

### Bug Fixes

* exclude server bundles and source maps from public assets ([d0338c7](https://github.com/oselvar/sveltekit-add-worker-exports/commit/d0338c7a4867ebca6f543b56f5353f414428ecee)), closes [#4](https://github.com/oselvar/sveltekit-add-worker-exports/issues/4)
* support SvelteKit v3 build pipeline (buildApp hook) ([3e65a33](https://github.com/oselvar/sveltekit-add-worker-exports/commit/3e65a33b22a5a8207b076b2adff859619d6d4e86)), closes [#4](https://github.com/oselvar/sveltekit-add-worker-exports/issues/4)

## [2.1.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v2.0.0...v2.1.0) (2026-06-10)

### Features

* add structuredLogsHandler option for sidecar worker logs ([417d868](https://github.com/oselvar/sveltekit-add-worker-exports/commit/417d8682950197b1f0a83e6523e0129ead9ceda8))

## [2.0.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v1.0.0...v2.0.0) (2026-06-09)

### ⚠ BREAKING CHANGES

* drop redundant .types-worker-wrangler.jsonc

### Features

* support wrangler.toml in addition to wrangler.jsonc ([9dd7917](https://github.com/oselvar/sveltekit-add-worker-exports/commit/9dd791736621c1de56ad1ceed723228bbb32f791))

### Bug Fixes

* drop .ts import extension and stray eslint-disable ([0146b06](https://github.com/oselvar/sveltekit-add-worker-exports/commit/0146b065fedb8d5363243114fe92fe2fe258d447))
* exclude test files from tsc emit ([22f1775](https://github.com/oselvar/sveltekit-add-worker-exports/commit/22f17754367840d3f6fa908a8ced190892db9dc8))

### Code Refactoring

* drop redundant .types-worker-wrangler.jsonc ([8d6172c](https://github.com/oselvar/sveltekit-add-worker-exports/commit/8d6172cd3791fce3b406290beef8eba45fadf8b9))

## [1.0.0](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v0.3.4...v1.0.0) (2026-06-09)

### ⚠ BREAKING CHANGES

* `import { handle } from '@oselvar/sveltekit-add-worker-exports/hooks'`
no longer resolves. Remove the import from your `src/hooks.server.ts`.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>

### Features

* merge non-fetch handlers and enable scheduled in dev ([a1dbc9a](https://github.com/oselvar/sveltekit-add-worker-exports/commit/a1dbc9ac7a42e27e63b2353df2a1c7028b6616cd)), closes [#3](https://github.com/oselvar/sveltekit-add-worker-exports/issues/3)
* remove deprecated /hooks subpath export ([3b38ede](https://github.com/oselvar/sveltekit-add-worker-exports/commit/3b38ede7640bf01fc3ae3c077c2c9543e003f7e8)), closes [cloudflare/workers-sdk#13863](https://github.com/cloudflare/workers-sdk/issues/13863)

### Bug Fixes

* honor CLOUDFLARE_ENV in dev sidecar script_name rewrite ([42fb0a5](https://github.com/oselvar/sveltekit-add-worker-exports/commit/42fb0a5729c026bc43886239a4a97fbfed3eebc1)), closes [#2](https://github.com/oselvar/sveltekit-add-worker-exports/issues/2)

## [0.3.4](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v0.3.3...v0.3.4) (2026-06-05)

## [0.3.3](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v0.3.2...v0.3.3) (2026-06-04)

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and entries from `0.3.2` onward are generated by
[release-it](https://github.com/release-it/release-it) from
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).

## [0.3.2](https://github.com/oselvar/sveltekit-add-worker-exports/compare/v0.3.1...v0.3.2) (2026-06-04)

### Changed

- Upgraded `wrangler` peer/dev dependency floor to 4.98.0.
- Pointed the dev sidecar's `main` directly at the user entry point now that
  `getPlatformProxy` preserves workflow bindings with `script_name`
  ([cloudflare/workers-sdk#13863](https://github.com/cloudflare/workers-sdk/pull/13863)).
- Reduced `@oselvar/sveltekit-add-worker-exports/hooks` to a no-op handle;
  the export is kept for backwards compatibility but no longer needs to be
  wired into `hooks.server.ts`.

### Removed

- Removed the `./dev-bridge` package export and the internal `src/bridge/`
  HTTP fallback that synthesized Workflow bindings under unpatched
  wrangler/miniflare.

### Tooling

- Migrated release tooling from `np` to `release-it` with the
  `@release-it/conventional-changelog` plugin. Future releases follow
  Conventional Commits.

## [0.3.1] - prior to changelog

Releases up to and including `0.3.1` predate this changelog. See the
[git history](https://github.com/oselvar/sveltekit-add-worker-exports/commits/v0.3.1)
for details.
