import { register, RegisterOptions, Service } from './index';
import { fileURLToPath, pathToFileURL } from 'url';
import { extname } from 'path';
import * as assert from 'assert';
import { normalizeSlashes, versionGteLt } from './util';
import { createRequire } from 'module';
import { types as utilTypes } from 'util';

// Note: On Windows, URLs look like this: file:///D:/dev/@TypeStrong/ts-node-examples/foo.ts

// NOTE ABOUT MULTIPLE EXPERIMENTAL LOADER APIS
//
// At the time of writing, this file implements 2x different loader APIs.
// Node made a breaking change to the loader API in https://github.com/nodejs/node/pull/37468
//
// We check the node version number and export either the *old* or the *new* API.
//
// Today, we are implementing the *new* API on top of our implementation of the *old* API,
// which relies on copy-pasted code from the *old* hooks implementation in node.
//
// In the future, we will likely invert this: we will copy-paste the *new* API implementation
// from node, build our implementation of the *new* API on top of it, and implement the *old*
// hooks API as a shim to the *new* API.

export interface NodeLoaderHooksAPI1 {
  resolve: NodeLoaderHooksAPI1.ResolveHook;
  getFormat: NodeLoaderHooksAPI1.GetFormatHook;
  transformSource: NodeLoaderHooksAPI1.TransformSourceHook;
}
export namespace NodeLoaderHooksAPI1 {
  export type ResolveHook = NodeLoaderHooksAPI2.ResolveHook;
  export type GetFormatHook = (
    url: string,
    context: {},
    defaultGetFormat: GetFormatHook
  ) => Promise<{ format: NodeLoaderHooksFormat }>;
  export type TransformSourceHook = (
    source: string | Buffer,
    context: { url: string; format: NodeLoaderHooksFormat },
    defaultTransformSource: NodeLoaderHooksAPI1.TransformSourceHook
  ) => Promise<{ source: string | Buffer }>;
}

export interface NodeLoaderHooksAPI2 {
  resolve: NodeLoaderHooksAPI2.ResolveHook;
  load: NodeLoaderHooksAPI2.LoadHook;
}
export namespace NodeLoaderHooksAPI2 {
  export type ResolveHook = (
    specifier: string,
    context: {
      conditions?: NodeImportConditions;
      importAssertions?: NodeImportAssertions;
      parentURL: string;
    },
    defaultResolve: ResolveHook
  ) => Promise<{
    url: string;
    format?: NodeLoaderHooksFormat;
    shortCircuit?: boolean;
  }>;
  export type LoadHook = (
    url: string,
    context: {
      format: NodeLoaderHooksFormat | null | undefined;
      importAssertions?: NodeImportAssertions;
    },
    defaultLoad: NodeLoaderHooksAPI2['load']
  ) => Promise<{
    format: NodeLoaderHooksFormat;
    source: string | Buffer | undefined;
    shortCircuit?: boolean;
  }>;
  export type NodeImportConditions = unknown;
  export interface NodeImportAssertions {
    type?: 'json';
  }
}

export type NodeLoaderHooksFormat =
  | 'builtin'
  | 'commonjs'
  | 'dynamic'
  | 'json'
  | 'module'
  | 'wasm';

export type NodeImportConditions = unknown;
export interface NodeImportAssertions {
  type?: 'json';
}

// The hooks API changed in node version X so we need to check for backwards compatibility.
const newHooksAPI = versionGteLt(process.versions.node, '16.12.0');

/** @internal */
export function filterHooksByAPIVersion(
  hooks: NodeLoaderHooksAPI1 & NodeLoaderHooksAPI2
): NodeLoaderHooksAPI1 | NodeLoaderHooksAPI2 {
  const { getFormat, load, resolve, transformSource } = hooks;
  // Explicit return type to avoid TS's non-ideal inferred type
  const hooksAPI: NodeLoaderHooksAPI1 | NodeLoaderHooksAPI2 = newHooksAPI
    ? { resolve, load, getFormat: undefined, transformSource: undefined }
    : { resolve, getFormat, transformSource, load: undefined };
  return hooksAPI;
}

/** @internal */
export function registerAndCreateEsmHooks(opts?: RegisterOptions) {
  // Automatically performs registration just like `-r ts-node/register`
  const tsNodeInstance = register(opts);

  return createEsmHooks(tsNodeInstance);
}

/**
 * Like `registerAndCreateEsmHooks`, for `module.registerHooks()`.
 * @internal
 */
export function registerAndCreateSyncEsmHooks(opts?: RegisterOptions) {
  return createSyncEsmHooks(register(opts));
}

export function createEsmHooks(tsNodeService: Service) {
  const core = createEsmHooksCore(tsNodeService);

  const hooksAPI = filterHooksByAPIVersion({
    resolve,
    load,
    getFormat,
    transformSource,
  });

  async function resolve(
    specifier: string,
    context: { parentURL: string },
    defaultResolve: typeof resolve
  ): Promise<{ url: string; format?: NodeLoaderHooksFormat }> {
    const defer = async () => {
      const r = await defaultResolve(specifier, context, defaultResolve);
      return r;
    };
    // See: https://github.com/nodejs/node/discussions/41711
    // nodejs will likely implement a similar fallback.  Till then, we can do our users a favor and fallback today.
    async function entrypointFallback(
      cb: () => ReturnType<typeof resolve> | Awaited<ReturnType<typeof resolve>>
    ): ReturnType<typeof resolve> {
      try {
        const resolution = await cb();
        core.rememberEntrypoint(specifier, context, resolution);
        return resolution;
      } catch (esmResolverError) {
        return core.resolveEntrypointViaCommonjs(
          specifier,
          context,
          esmResolverError
        );
      }
    }

    return addShortCircuitFlag(async () => {
      if (!core.shouldResolve(specifier)) {
        return entrypointFallback(defer);
      }
      return entrypointFallback(() =>
        core.nodeResolveImplementation.defaultResolve(
          specifier,
          context,
          defaultResolve
        )
      );
    });
  }

  // `load` from new loader hook API (See description at the top of this file)
  async function load(
    url: string,
    context: {
      format: NodeLoaderHooksFormat | null | undefined;
      importAssertions?: NodeLoaderHooksAPI2.NodeImportAssertions;
    },
    defaultLoad: typeof load
  ): Promise<{
    format: NodeLoaderHooksFormat;
    source: string | Buffer | undefined;
  }> {
    return addShortCircuitFlag(async () => {
      // If we get a format hint from resolve() on the context then use it
      // otherwise call the old getFormat() hook using node's old built-in defaultGetFormat() that ships with ts-node
      const format = core.formatForLoad(url, context);

      let source = undefined;
      if (format !== 'builtin' && format !== 'commonjs') {
        // Call the new defaultLoad() to get the source
        const { source: rawSource } = await defaultLoad(
          url,
          {
            ...context,
            format,
          },
          defaultLoad
        );
        source = core.transformLoadedSource(url, format, rawSource);
      }

      return { format, source };
    }).catch((error) => {
      throw toCloneableError(error);
    });
  }

  async function getFormat(
    url: string,
    context: {},
    defaultGetFormat: typeof getFormat
  ): Promise<{ format: NodeLoaderHooksFormat }> {
    // ts-node's own defaultGetFormat is synchronous; node's old API passed an async one.
    return core.getFormat(url, context, defaultGetFormat as any);
  }

  async function transformSource(
    source: string | Buffer,
    context: { url: string; format: NodeLoaderHooksFormat },
    defaultTransformSource: typeof transformSource
  ): Promise<{ source: string | Buffer }> {
    if (source === null || source === undefined) {
      throw new Error('No source');
    }
    const transformed = core.transformSource(source, context.url);
    if (transformed === undefined)
      return defaultTransformSource(source, context, defaultTransformSource);
    return { source: transformed };
  }

  return hooksAPI;
}

/**
 * Hooks for `module.registerHooks()` (node 22.15+, 23.5+).  They run
 * synchronously on the main thread, so they share the ts-node service, and
 * its type-checker, with the CommonJS `require()` hooks.  `module.register()`,
 * which runs hooks on a separate thread, is deprecated in node 26 (DEP0205).
 * @internal
 */
export interface NodeSyncLoaderHooks {
  resolve(
    specifier: string,
    context: { parentURL?: string; conditions?: readonly string[] },
    nextResolve: (
      specifier: string,
      context?: any
    ) => { url: string; format?: string | null }
  ): { url: string; format?: string | null; shortCircuit?: boolean };
  load(
    url: string,
    context: {
      format?: string | null;
      conditions?: readonly string[];
      importAttributes?: Record<string, string>;
    },
    nextLoad: (
      url: string,
      context?: any
    ) => { format?: string | null; source?: string | Buffer | null }
  ): {
    format?: string | null;
    source?: string | Buffer | null;
    shortCircuit?: boolean;
  };
}

/** @internal */
export function createSyncEsmHooks(
  tsNodeService: Service
): NodeSyncLoaderHooks {
  const core = createEsmHooksCore(tsNodeService);

  // `require()` also passes through hooks registered with `registerHooks()`.
  // ts-node's CommonJS support works through `require.extensions`, so leave
  // `require()` to node and only take part in `import`.
  function isRequire(context: { conditions?: readonly string[] }) {
    return context.conditions?.includes('require') ?? false;
  }

  return {
    resolve(specifier, context, nextResolve) {
      if (isRequire(context)) return nextResolve(specifier, context);
      const parentContext = context as { parentURL: string };
      const attempt = () =>
        core.shouldResolve(specifier)
          ? core.nodeResolveImplementation.defaultResolve(
              specifier,
              parentContext,
              undefined
            )
          : nextResolve(specifier, context);
      let resolution: { url: string; format?: string | null };
      try {
        resolution = attempt();
        core.rememberEntrypoint(specifier, parentContext, resolution);
      } catch (esmResolverError) {
        resolution = core.resolveEntrypointViaCommonjs(
          specifier,
          parentContext,
          esmResolverError
        );
      }
      return { ...resolution, shortCircuit: true };
    },
    load(url, context, nextLoad) {
      if (isRequire(context)) return nextLoad(url, context);
      const format = core.formatForLoad(url, context as any);
      if (format === 'builtin') return nextLoad(url, context);
      if (format === 'commonjs') {
        // Undefined source: node loads the file with the CommonJS loader, where
        // ts-node's `require.extensions` hooks compile it.
        return { format, source: undefined, shortCircuit: true };
      }
      const { source: rawSource } = nextLoad(url, { ...context, format });
      return {
        format,
        source: core.transformLoadedSource(url, format, rawSource),
        shortCircuit: true,
      };
    },
  };
}

/**
 * Logic shared by the asynchronous (`--loader`, `module.register()`) and the
 * synchronous (`module.registerHooks()`) hooks.  Everything here is
 * synchronous.
 */
function createEsmHooksCore(tsNodeService: Service) {
  tsNodeService.enableExperimentalEsmLoaderInterop();

  // Custom implementation that considers additional file extensions and automatically adds file extensions
  const nodeResolveImplementation = tsNodeService.getNodeEsmResolver();
  const nodeGetFormatImplementation = tsNodeService.getNodeEsmGetFormat();
  const extensions = tsNodeService.extensions;

  function isFileUrlOrNodeStyleSpecifier(parsed: ParsedSpecifier) {
    // We only understand file:// URLs, but in node, the specifier can be a node-style `./foo` or `foo`
    const { protocol } = parsed;
    return protocol === null || protocol === 'file:';
  }

  /**
   * Named "probably" as a reminder that this is a guess.
   * node does not explicitly tell us if we're resolving the entrypoint or not.
   */
  function isProbablyEntrypoint(specifier: string, parentURL: string) {
    return parentURL === undefined && specifier.startsWith('file://');
  }
  // Side-channel between `resolve()` and `load()` hooks
  const rememberIsProbablyEntrypoint = new Set();
  const rememberResolvedViaCommonjsFallback = new Set();

  /** False when the specifier must be resolved by node, not by ts-node */
  function shouldResolve(specifier: string) {
    const parsed = parseSpecifier(specifier);
    const { protocol, hostname } = parsed;

    if (!isFileUrlOrNodeStyleSpecifier(parsed)) return false;
    if (protocol !== null && protocol !== 'file:') return false;
    // Malformed file:// URL?  We should always see `null` or `''`
    // TODO file://./foo sets `hostname` to `'.'`.  Perhaps we should special-case this.
    if (hostname) return false;
    return true;
  }

  function rememberEntrypoint(
    specifier: string,
    context: { parentURL: string },
    resolution: { url?: string } | undefined
  ) {
    if (resolution?.url && isProbablyEntrypoint(specifier, context.parentURL))
      rememberIsProbablyEntrypoint.add(resolution.url);
  }

  // See: https://github.com/nodejs/node/discussions/41711
  // nodejs will likely implement a similar fallback.  Till then, we can do our users a favor and fallback today.
  function resolveEntrypointViaCommonjs(
    specifier: string,
    context: { parentURL: string },
    esmResolverError: unknown
  ): { url: string; format: NodeLoaderHooksFormat } {
    if (!isProbablyEntrypoint(specifier, context.parentURL))
      throw esmResolverError;
    try {
      let cjsSpecifier = specifier;
      // Attempt to convert from ESM file:// to CommonJS path
      try {
        if (specifier.startsWith('file://'))
          cjsSpecifier = fileURLToPath(specifier);
      } catch {}
      const resolution = pathToFileURL(
        createRequire(process.cwd()).resolve(cjsSpecifier)
      ).toString();
      rememberIsProbablyEntrypoint.add(resolution);
      rememberResolvedViaCommonjsFallback.add(resolution);
      return { url: resolution, format: 'commonjs' };
    } catch (commonjsResolverError) {
      throw esmResolverError;
    }
  }

  function formatForLoad(
    url: string,
    context: { format?: NodeLoaderHooksFormat | string | null }
  ): NodeLoaderHooksFormat {
    return (context.format ??
      getFormat(url, context, nodeGetFormatImplementation.defaultGetFormat)
        .format) as NodeLoaderHooksFormat;
  }

  function getFormat(
    url: string,
    context: {},
    defaultGetFormat: (
      url: string,
      context: {},
      defaultGetFormat: any
    ) => { format: NodeLoaderHooksFormat }
  ): { format: NodeLoaderHooksFormat } {
    const defer = (overrideUrl: string = url) =>
      defaultGetFormat(overrideUrl, context, defaultGetFormat);

    // See: https://github.com/nodejs/node/discussions/41711
    // nodejs will likely implement a similar fallback.  Till then, we can do our users a favor and fallback today.
    function entrypointFallback(cb: () => { format: NodeLoaderHooksFormat }): {
      format: NodeLoaderHooksFormat;
    } {
      try {
        return cb();
      } catch (getFormatError) {
        if (!rememberIsProbablyEntrypoint.has(url)) throw getFormatError;
        return { format: 'commonjs' };
      }
    }

    const parsed = parseSpecifier(url);

    if (!isFileUrlOrNodeStyleSpecifier(parsed)) {
      return entrypointFallback(defer);
    }

    const { pathname } = parsed;
    assert(
      pathname !== null,
      'ESM getFormat() hook: URL should never have null pathname'
    );

    const nativePath = fileURLToPath(url);

    let nodeSays: { format: NodeLoaderHooksFormat };

    // If file has extension not understood by node, then ask node how it would treat the emitted extension.
    // E.g. .mts compiles to .mjs, so ask node how to classify an .mjs file.
    const ext = extname(nativePath);
    const tsNodeIgnored = tsNodeService.ignored(nativePath);
    const nodeEquivalentExt = extensions.nodeEquivalents.get(ext);
    if (nodeEquivalentExt && !tsNodeIgnored) {
      nodeSays = entrypointFallback(() =>
        defer(pathToFileURL(nativePath + nodeEquivalentExt).href)
      );
    } else {
      try {
        nodeSays = entrypointFallback(defer);
      } catch (e) {
        if (
          e instanceof Error &&
          tsNodeIgnored &&
          extensions.nodeDoesNotUnderstand.includes(ext)
        ) {
          e.message +=
            `\n\n` +
            `Hint:\n` +
            `ts-node is configured to ignore this file.\n` +
            `If you want ts-node to handle this file, consider enabling the "skipIgnore" option or adjusting your "ignore" patterns.\n` +
            `https://typestrong.org/ts-node/docs/scope\n`;
        }
        throw e;
      }
    }
    // For files compiled by ts-node that node believes are either CJS or ESM, check if we should override that classification
    if (
      !tsNodeService.ignored(nativePath) &&
      (nodeSays.format === 'commonjs' || nodeSays.format === 'module')
    ) {
      const { moduleType } =
        tsNodeService.moduleTypeClassifier.classifyModuleByModuleTypeOverrides(
          normalizeSlashes(nativePath)
        );
      if (moduleType === 'cjs') {
        return { format: 'commonjs' };
      } else if (moduleType === 'esm') {
        return { format: 'module' };
      }
    }
    return nodeSays;
  }

  /** Compile `source` if ts-node handles `url`; undefined means "leave it to node" */
  function transformSource(
    source: string | Buffer,
    url: string
  ): string | undefined {
    const parsed = parseSpecifier(url);
    if (!isFileUrlOrNodeStyleSpecifier(parsed)) return undefined;
    const nativePath = fileURLToPath(url);
    if (tsNodeService.ignored(nativePath)) return undefined;
    const sourceAsString =
      typeof source === 'string' ? source : source.toString('utf8');
    return tsNodeService.compile(sourceAsString, nativePath);
  }

  function transformLoadedSource(
    url: string,
    format: string,
    rawSource: string | Buffer | ArrayBuffer | null | undefined
  ): string | Buffer {
    if (rawSource === undefined || rawSource === null) {
      throw new Error(
        `Failed to load raw source: Format was '${format}' and url was '${url}''.`
      );
    }
    const source =
      rawSource instanceof ArrayBuffer || ArrayBuffer.isView(rawSource)
        ? Buffer.from(rawSource as Uint8Array)
        : rawSource;
    return transformSource(source, url) ?? source;
  }

  return {
    nodeResolveImplementation,
    shouldResolve,
    rememberEntrypoint,
    resolveEntrypointViaCommonjs,
    formatForLoad,
    getFormat,
    transformSource,
    transformLoadedSource,
  };
}

/**
 * Async hooks run on a separate loader thread (node 20+), and node copies a
 * thrown value to the main thread.  `TSError` is not a native Error, so it
 * arrives as an empty object and the type errors are lost.  Copy it into a
 * native Error, which keeps the message, stack and diagnostic codes.
 */
function toCloneableError(error: unknown): unknown {
  const isNativeError = utilTypes.isNativeError as (value: unknown) => boolean;
  if (!(error instanceof Error) || isNativeError(error)) return error;
  const copy = new Error(error.message) as Error & Record<string, unknown>;
  copy.name = error.name;
  if (error.stack !== undefined) copy.stack = error.stack;
  for (const key of Object.keys(error)) {
    copy[key] = (error as unknown as Record<string, unknown>)[key];
  }
  return copy;
}

async function addShortCircuitFlag<T>(fn: () => Promise<T>) {
  const ret = await fn();
  // Not sure if this is necessary; being lazy.  Can revisit in the future.
  if (ret == null) return ret;
  return {
    ...ret,
    shortCircuit: true,
  };
}

interface ParsedSpecifier {
  /** Lower-cased scheme with trailing colon, like `url.parse()`; null for paths and bare specifiers */
  protocol: string | null;
  hostname: string | null;
  pathname: string | null;
}

/**
 * The parts of `url.parse()` the hooks need.  `url.parse()` is deprecated
 * (DEP0169) and warns on node 24+ when called outside node_modules.
 */
function parseSpecifier(specifier: string): ParsedSpecifier {
  const scheme = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(specifier);
  if (!scheme) return { protocol: null, hostname: null, pathname: specifier };
  const protocol = `${scheme[1].toLowerCase()}:`;
  if (protocol !== 'file:') return { protocol, hostname: null, pathname: null };
  try {
    const url = new URL(specifier);
    return { protocol, hostname: url.hostname, pathname: url.pathname };
  } catch {
    return { protocol, hostname: null, pathname: null };
  }
}
