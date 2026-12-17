import { dirname } from 'path';
import type * as _ts from 'typescript';

/**
 * TypeScript 7 is the native (Go) compiler.  Its `typescript` npm package
 * exports only `version` and `versionMajorMinor`; there is no in-process
 * JavaScript compiler API before 7.1, and the API that 7.1 adds lives on a
 * different entrypoint with a different shape.  ts-node needs the classic API,
 * so when the resolved compiler does not have it, ts-node-next loads the
 * TypeScript 6 API from `@typescript/typescript6` instead.
 *
 * See https://github.com/TypeStrong/ts-node/issues/2174
 */

/** Package that provides the TypeScript 6 JavaScript API. */
export const FALLBACK_COMPILER_PACKAGE = '@typescript/typescript6';

/**
 * Members of the TypeScript API that ts-node calls.  If any of them is missing,
 * the module cannot be driven by ts-node.  Checked instead of the version
 * number so that a future `typescript` that ships the classic API again, or a
 * custom `compiler`, is used as-is.
 * @internal
 */
const REQUIRED_FUNCTIONS = [
  'createLanguageService',
  'createDocumentRegistry',
  'createProgram',
  'transpileModule',
  'parseJsonConfigFileContent',
  'readConfigFile',
  'findConfigFile',
  'formatDiagnostics',
  'flattenDiagnosticMessageText',
] as const;

/** @internal */
export function hasUsableCompilerApi(mod: unknown): boolean {
  if (mod == null || (typeof mod !== 'object' && typeof mod !== 'function'))
    return false;
  const ts = mod as Record<string, unknown>;
  if (typeof ts.version !== 'string') return false;
  if (ts.sys == null || typeof ts.sys !== 'object') return false;
  if (ts.ScriptTarget == null || ts.ModuleKind == null) return false;
  return REQUIRED_FUNCTIONS.every((name) => typeof ts[name] === 'function');
}

/**
 * Describes a compiler that was replaced by the fallback.
 * Must be JSON-serializable: it travels to child processes.
 */
export interface CompilerFallbackInfo {
  /** Absolute path of the compiler that was rejected, or undefined if it could not be resolved at all */
  rejectedPath: string | undefined;
  /** Name the user asked for, e.g. `typescript` */
  rejectedName: string;
  /** Version reported by the rejected compiler, if any */
  rejectedVersion: string | undefined;
  /** Version of the TypeScript API used instead */
  fallbackVersion: string;
}

/**
 * Find the TypeScript 6 API.  The project's own copy wins so that users can
 * pin a version; otherwise the copy installed as ts-node-next's dependency.
 *
 * Returns the path of the real `typescript.js`, not of the
 * `@typescript/typescript6` re-export, because ts-node derives the location of
 * the default `lib.*.d.ts` files from the compiler path.
 * @internal
 */
export function resolveFallbackCompiler(
  relativeToPath: string
): string | undefined {
  let wrapperPackageJson: string | undefined;
  for (const paths of [[relativeToPath], [__dirname]]) {
    try {
      wrapperPackageJson = require.resolve(
        `${FALLBACK_COMPILER_PACKAGE}/package.json`,
        { paths }
      );
      break;
    } catch {}
  }
  if (wrapperPackageJson === undefined) return undefined;
  const wrapperDir = dirname(wrapperPackageJson);
  try {
    // `@typescript/typescript6` is a thin re-export of its `@typescript/old`
    // dependency, which is an alias of typescript@6.
    return require.resolve('@typescript/old', { paths: [wrapperDir] });
  } catch {
    return require.resolve(FALLBACK_COMPILER_PACKAGE, { paths: [wrapperDir] });
  }
}

/** @internal */
export function createMissingFallbackError(
  name: string,
  rejectedPath: string | undefined,
  rejectedVersion: string | undefined
) {
  const what = rejectedPath
    ? `"${name}"${rejectedVersion ? ` (version ${rejectedVersion})` : ''} at ${rejectedPath}`
    : `"${name}"`;
  return new Error(
    `ts-node-next: ${what} does not provide the TypeScript compiler API that ts-node needs.\n` +
      `TypeScript 7 is a native compiler with no JavaScript API before 7.1, so ts-node-next falls back to ` +
      `the TypeScript 6 API from "${FALLBACK_COMPILER_PACKAGE}", but that package could not be found.\n` +
      `Install it next to your project: npm i -D ${FALLBACK_COMPILER_PACKAGE}`
  );
}

/**
 * Compiler options that TypeScript 7 accepts in tsconfig.json but TypeScript 6
 * reports as unknown (TS5023 / TS5025).  They only tune the native compiler
 * (parallelism, output, package deduplication) and do not change emit, so
 * ignoring them under the TypeScript 6 API is safe.
 * @internal
 */
export const TS7_ONLY_COMPILER_OPTIONS = [
  'checkers',
  'singleThreaded',
  'deduplicatePackages',
  'quiet',
  'pprofDir',
];

const UNKNOWN_OPTION_CODES = [
  5023, // Unknown compiler option '{0}'.
  5025, // Unknown compiler option '{0}'. Did you mean '{1}'?
];

/**
 * Drop "unknown compiler option" errors caused by TypeScript 7-only options.
 * @internal
 */
export function filterTs7OnlyOptionErrors(
  ts: { flattenDiagnosticMessageText: typeof _ts.flattenDiagnosticMessageText },
  errors: readonly _ts.Diagnostic[]
): _ts.Diagnostic[] {
  return errors.filter((d) => {
    if (!UNKNOWN_OPTION_CODES.includes(d.code)) return true;
    const text = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    return !TS7_ONLY_COMPILER_OPTIONS.some((name) =>
      text.startsWith(`Unknown compiler option '${name}'.`)
    );
  });
}

/**
 * Values of `ignoreDeprecations` that TypeScript 6 accepts.  TypeScript 7
 * accepts others ("7.0"), which TypeScript 6 rejects with TS5103.
 */
const TS6_IGNORE_DEPRECATIONS = ['5.0', '6.0'];

/**
 * Adjust parsed compiler options, written for TypeScript 7, so that the
 * TypeScript 6 API accepts them the way TypeScript 7 does.
 * @internal
 */
export function adaptCompilerOptionsForFallback(options: _ts.CompilerOptions) {
  // A config that is valid for TypeScript 7 cannot contain options that were
  // removed in 7.0; the only deprecated values that can reach the TypeScript 6
  // API are ts-node's own defaults (for example `moduleResolution: node` from
  // the implicit @tsconfig/node16 config).  "6.0" silences those, and replaces
  // values such as "7.0" that TypeScript 6 would reject.
  const ignoreDeprecations: unknown = options.ignoreDeprecations;
  if (
    typeof ignoreDeprecations !== 'string' ||
    !TS6_IGNORE_DEPRECATIONS.includes(ignoreDeprecations)
  ) {
    options.ignoreDeprecations = '6.0';
  }
  for (const name of TS7_ONLY_COMPILER_OPTIONS) delete options[name];
}
