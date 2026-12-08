# Contributing

## Prerequisites

- [Node.js](https://nodejs.org/) >= 26 (pinned in `.tool-versions` for [asdf](https://asdf-vm.com/)/[mise](https://mise.jdx.dev/) users)
- [pnpm](https://pnpm.io/)

## Setup

```bash
git clone https://github.com/oselvar/sveltekit-add-worker-exports.git
cd sveltekit-add-worker-exports
pnpm install
```

## Development

### Build

```bash
pnpm build
```

This runs `tsc` to produce `dist/index.js` (ESM) and `dist/index.d.ts` (type declarations).

### Tests

```bash
pnpm test              # unit tests (src/**/*.test.ts) + tsc --noEmit
pnpm test:acceptance   # acceptance tests for the example apps
```

The acceptance tests (`tests/acceptance/`) exercise both example apps (`example/` on adapter-cloudflare 10 with `cloudflare.config.ts`, `example-adapter-9/` on adapter-cloudflare 9 with `wrangler.jsonc`, both on SvelteKit 3) in **dev mode** (`vite dev` + the plugin's wrangler sidecar) and **built mode** (`vite build`, then `vite preview` for adapter 10 or `wrangler dev` for adapter 9, serving the merged Worker entry). They spawn the apps as child processes and drive them headlessly with `fetch` and Node's built-in `WebSocket` — no browser. Each mode verifies the Durable Object echo, the Workflow bot reply, `env` DO/Workflow calls from `+server.ts` routes, and the `scheduled` handler.

They need Node >= 26 and the ports listed in `tests/acceptance/ports.ts` (5301–5305, 8787–8789, 9401–9402). If any of them is in use, the run stops right away and names the process holding it. The test files run one after the other, each with its own ports and a private wrangler dev registry. A full run takes about 20 seconds. Both suites run in CI on every push and pull request (`.github/workflows/ci.yml`).

### Testing locally

Link the package into a local SvelteKit project:

```bash
# In this repo
pnpm link --global

# In your test project
pnpm link --global @oselvar/sveltekit-add-worker-exports
```

Then rebuild after each change:

```bash
pnpm build
# Restart pnpm dev in the test project
```

## Architecture

The package exports a single function `addWorkerExports()` that returns two Vite plugins:

1. **Build plugin** (`add-worker-exports`, `apply: 'build'`): Runs in the `buildApp` hook, after SvelteKit's adapter generates its Worker entry (`.cloudflare/output/v1/workers/default/bundle/index.js` with adapter-cloudflare 10, `.svelte-kit/cloudflare/worker/index.js` with adapter 9). Bundles the entry point with esbuild and creates a merged worker that re-exports both SvelteKit's default handler and the named DO/Workflow exports.

2. **Dev plugin** (`add-worker-exports-dev`, `apply: 'serve'`): Reads the project's `cloudflare.config.ts` (converted to a wrangler config with `@cloudflare/config`) or wrangler config, creates a temporary copy with `main` overridden to the source entry point, and starts a wrangler dev server via `unstable_startWorker`. It also writes the platform proxy's config, with the DO/Workflow bindings pointing at the sidecar; with adapter 10 it starts that proxy itself, through the adapter's shared-proxy global. Injects `__DEV_WORKER_PORT__` as a compile-time constant.

### Dependencies

- `esbuild`, `vite`, and `wrangler` are **peer dependencies** (the consuming SvelteKit project provides them)
- `@cloudflare/config` is an optional **peer dependency**, needed only with adapter-cloudflare 10 (whose apps already have it for `cloudflare.config.ts`)
- `jsonc-parser` and `smol-toml` are regular **dependencies** (installed alongside the package)

## Commit messages

This repository follows [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). The commit type determines the next version bump and the section the change appears under in `CHANGELOG.md`:

| Type | Bump | Changelog section |
|------|------|-------------------|
| `feat:` | minor | Features |
| `fix:` | patch | Bug Fixes |
| `perf:` | patch | Performance |
| `refactor:` / `docs:` / `chore:` / `test:` / `build:` / `ci:` / `style:` | none | hidden by default |
| `feat!:` / `fix!:` / footer `BREAKING CHANGE:` | major | Breaking Changes |

Scope is optional (`feat(dev): ...`). Use the imperative mood in the subject.

**Do not edit `CHANGELOG.md` manually.** It is generated output: release-it prepends a new section to it on each release, sourced from the conventional commit messages since the last tag. A manually-added `## [Unreleased]` block survives the prepend and ends up duplicated alongside the auto-generated entry. Put the user-facing notes in the commit body instead.

## Releasing

We use [release-it](https://github.com/release-it/release-it) with the [`@release-it/conventional-changelog`](https://github.com/release-it/conventional-changelog) plugin. It determines the version bump from the commits since the last tag, prepends a new entry to `CHANGELOG.md`, runs `pnpm build`, publishes to npm, tags, pushes, and creates a GitHub release with the same notes:

```bash
GITHUB_TOKEN=$(gh auth token) pnpm release
```

`GITHUB_TOKEN` is required for the GitHub release step. `gh auth token` reuses your `gh` CLI login; set it via your shell profile or alias if you don't want to type it every time.

Dry-run first to preview the bump and changelog entry without touching anything:

```bash
pnpm release --dry-run
```

Force a specific bump if needed: `pnpm release patch`, `pnpm release minor`, `pnpm release major`.
