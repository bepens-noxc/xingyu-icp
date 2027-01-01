// Local tests/dev load the Worker compiled from TS once by prepare-worker.mjs.
// Production Worker is compiled by Wrangler; strict checking runs before deployment.
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { relative, resolve } from 'node:path';
const root = fileURLToPath(new URL('../src/', import.meta.url));
const cache = fileURLToPath(new URL('../.cache/worker/', import.meta.url));
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (!result.url.startsWith('file:') || !new URL(result.url).pathname.endsWith('.ts')) return result;
    const path = relative(root, fileURLToPath(result.url));
    if (path.startsWith('..')) return result;
    const output = resolve(cache, path.replace(/\.ts$/, '.js'));
    return { url: new URL('file://' + output).href, shortCircuit: true };
  },
});
