// Use with `node --import ts-node-next/register/esm ./script.ts`
//
// Registers ts-node's CommonJS hooks and its ESM hooks in one step.  On node
// 22.15+ and 23.5+ the ESM hooks are installed with `module.registerHooks()`:
// they run on the main thread and share one ts-node service (and type-checker)
// with `require()`.  Older node gets `module.register()`, which runs the
// hooks on a separate loader thread.
//
// The `register()` variant is based on ts-node-maintained
// (https://github.com/thetutlage/ts-node-maintained) and TypeStrong/ts-node#2073.
import nodeModule from 'node:module';

if (typeof nodeModule.registerHooks === 'function') {
  const require = nodeModule.createRequire(import.meta.url);
  /** @type {import('../dist/esm')} */
  const esm = require('../dist/esm');
  nodeModule.registerHooks(esm.registerAndCreateSyncEsmHooks());
} else {
  nodeModule.register('../esm.mjs', import.meta.url);
}
