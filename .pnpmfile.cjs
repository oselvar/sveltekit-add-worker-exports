// svelte-check (4.7.9) only supports TypeScript 5 and 6: it loads TypeScript's
// compiler API, which TypeScript 7 no longer has, and crashes. Everything else
// here, SvelteKit included, uses TypeScript 7.1. This gives svelte-check its own
// TypeScript 6 instead of sharing the examples' TypeScript as a peer.
// Remove once a svelte-check release supports TypeScript 7.
module.exports = {
	hooks: {
		readPackage(pkg) {
			if (pkg.name === 'svelte-check' && pkg.peerDependencies?.typescript) {
				delete pkg.peerDependencies.typescript;
				pkg.dependencies = { ...pkg.dependencies, typescript: '^6.0.3' };
			}
			return pkg;
		}
	}
};
