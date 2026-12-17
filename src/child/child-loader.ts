import type { NodeLoaderHooksAPI1, NodeLoaderHooksAPI2 } from '..';
import type { NodeSyncLoaderHooks } from '../esm';
import { filterHooksByAPIVersion } from '../esm';

let hooks: NodeLoaderHooksAPI1 & NodeLoaderHooksAPI2;
let syncHooks: NodeSyncLoaderHooks | undefined;

/** @internal */
export function lateBindHooks(
  _hooks: NodeLoaderHooksAPI1 | NodeLoaderHooksAPI2
) {
  hooks = _hooks as NodeLoaderHooksAPI1 & NodeLoaderHooksAPI2;
}

/** @internal */
export function lateBindSyncHooks(_hooks: NodeSyncLoaderHooks) {
  syncHooks = _hooks;
}

/**
 * Hooks for `module.registerHooks()`.  Registered before the ts-node service
 * exists; until it is bound, they defer to node.
 * @internal
 */
export const syncProxy: NodeSyncLoaderHooks = {
  resolve(specifier, context, nextResolve) {
    return syncHooks
      ? syncHooks.resolve(specifier, context, nextResolve)
      : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    return syncHooks
      ? syncHooks.load(url, context, nextLoad)
      : nextLoad(url, context);
  },
};

const proxy: NodeLoaderHooksAPI1 & NodeLoaderHooksAPI2 = {
  resolve(...args: Parameters<NodeLoaderHooksAPI1['resolve']>) {
    return (hooks?.resolve ?? args[2])(...args);
  },
  load(...args: Parameters<NodeLoaderHooksAPI2['load']>) {
    return (hooks?.load ?? args[2])(...args);
  },
  getFormat(...args: Parameters<NodeLoaderHooksAPI1['getFormat']>) {
    return (hooks?.getFormat ?? args[2])(...args);
  },
  transformSource(...args: Parameters<NodeLoaderHooksAPI1['transformSource']>) {
    return (hooks?.transformSource ?? args[2])(...args);
  },
};

/** @internal */
export const { resolve, load, getFormat, transformSource } =
  filterHooksByAPIVersion(proxy) as NodeLoaderHooksAPI1 & NodeLoaderHooksAPI2;

/**
 * Runs on the loader thread when the hooks are installed with
 * `module.register()` (node 20.6 to 22.14).  The ts-node service created on
 * the main thread cannot be shared with this thread, so build one here from the
 * same preloaded config.
 * @internal
 */
export function initialize(data: { preloadedConfig?: unknown } | undefined) {
  if (!data?.preloadedConfig) return;
  const { createServiceFromPreloadedConfig } =
    require('../bin') as typeof import('../bin');
  const { createEsmHooks } = require('../esm') as typeof import('../esm');
  const service = createServiceFromPreloadedConfig(
    data.preloadedConfig as any
  );
  lateBindHooks(createEsmHooks(service));
}
