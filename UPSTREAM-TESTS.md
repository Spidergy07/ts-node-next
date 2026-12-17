# Upstream test suite on current node

`npm run test-upstream` runs the ava suite that ships with ts-node 10.9.2. It is not part of `npm test` or CI: many of its tests encode the behaviour of node 12 to 18, and they fail on node 20+ for reasons that have nothing to do with TypeScript 7. The release gate is `npm test` (the packed-tarball matrix in `test/e2e/matrix.test.mjs`).

No upstream test was deleted. This file records how the suite does on a current machine, next to stock ts-node 10.9.2 run the same way.

## Result

node 26.13.1, npm 12.2.3, TypeScript 5.9.3 (the repo's dev dependency), macOS arm64, checkout path without spaces:

| | passed | failed | skipped | uncaught exceptions |
| --- | ---: | ---: | ---: | ---: |
| stock ts-node 10.9.2 | 134 | 121 | 3 | 1 |
| ts-node-next 10.10.0 | 228 | 56 | 3 | 0 |

Every test that fails on ts-node-next also fails on stock 10.9.2. The 56 failures fall into these groups.

| tests | cause |
| ---: | --- |
| 32 | `resolver.spec`: the harness talks to the loader through `process.__test_setloader__`, which `src/test/test-loader.mjs` defines on the loader's global. Since node 20 `--loader` hooks run on a separate thread, so the function never reaches the test process. Harness limitation. |
| 11 | `register.spec`: the tests expect `require()` of a `.ts` file with `export` to throw `Unexpected token 'export'` once ts-node is disabled. Node 26 strips types natively, so the file now loads. |
| 1 | `should support compiler scope specified via tsconfig.json`: same cause. The `.ts` files outside the scope are expected to fail to load; node 26 loads them itself. |
| 4 | `esm-loader › moduleTypes` (override to CJS inside an ESM project): ts-node 10.9's `--loader` installs the CommonJS `require` hooks from inside the loader. With off-thread loaders they land on the loader thread, so `require('./src/cjs-subdir')` in the main thread finds no `.ts` handler. `--import ts-node-next/register/esm` installs both in the main thread and covers this case (tested in the e2e matrix). |
| 1 | `esm-loader › Ensure context passed to loader by node has only expected properties`: inspects the loader context through the same main-thread back channel. |
| 1 | `esm-loader › should use source maps`: under the legacy `--loader` flag node does not source-map stack traces from the loader thread. `--enable-source-maps` or `--import ts-node-next/register/esm` gives mapped traces. |
| 1 | `esm-loader › supports import assertions`: the fixture uses `import ... assert { type: 'json' }`, syntax that node 22 removed in favour of `with { type: 'json' }`. |
| 1 | `esm-loader › throws ERR_REQUIRE_ESM`: node 22.12+ can `require()` ES modules, so the error no longer happens. |
| 1 | `esm-loader › defers to fallback loaders`: the expected stack trace (`at defaultResolve`) changed in node 22+. |
| 3 | `repl › top level await`: the tests compare raw REPL stream output; node 26's REPL echoes and redraws differently. Top-level await itself works: in `should allow evaluating top level await` every awaited value is printed as expected and only the trailing `> ` prompt is missing from the captured output. |

## Tests changed in this fork

These upstream tests were updated because the expected value changed for a documented reason, not to hide a failure:

* `src/test/fs-helpers.ts`: `fs.rmdirSync(dir, { recursive: true })` was removed in node 26; uses `fs.rmSync`.
* `index.spec.ts`, ModuleKind check: adds `Node18` (101), `Node20` (102) and `Preserve` (200) from TypeScript 5.8+.
* `transpilers.spec.ts`: swc 1.16 reports an unknown target as `Unknown ES version`; JSON imports are emitted as `with { type: 'json' }` (the ts-node-maintained fix), so the test expects `with`.
* `repl/repl-environment.spec.ts`: the binary is now named `ts-node-next`.
* `repl/repl.spec.ts`: the stdin case imports `./repl-ignored-diagnostics/index` without `.ts`. With `.ts`, node 26 loads the file through native type stripping and ts-node never sees it.

## Reproduce

```sh
npm ci
npm run test-upstream
```

Run it from a path without spaces: several upstream fixtures build shell commands without quoting.
