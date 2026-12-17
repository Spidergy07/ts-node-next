import { versionGteLt } from '../util';

/**
 * How the child process spawned by `ts-node --esm` installs the ESM hooks.
 *
 * - `sync`: `module.registerHooks()` (node 22.15+, 23.5+).  Hooks run on the
 *   main thread and share the ts-node service with the CommonJS hooks.
 * - `register`: `module.register()` (node 20.6+).  Hooks run on a separate
 *   loader thread, which builds its own ts-node service from the preloaded
 *   config.  Stock ts-node 10.9 binds its hooks from the main thread, which
 *   never reaches the loader thread on node 20+, so ESM imports were not
 *   resolved (TypeStrong/ts-node#1997, #2033).
 * - `loader`: `--loader` (older node, hooks on the main thread).
 * @internal
 */
export type EsmHookMode = 'sync' | 'register' | 'loader';

/** @internal */
export function getEsmHookMode(): EsmHookMode {
  const nodeModule = require('module') as {
    registerHooks?: unknown;
    register?: unknown;
  };
  if (typeof nodeModule.registerHooks === 'function') return 'sync';
  if (
    typeof nodeModule.register === 'function' &&
    versionGteLt(process.versions.node, '20.0.0')
  )
    return 'register';
  return 'loader';
}
