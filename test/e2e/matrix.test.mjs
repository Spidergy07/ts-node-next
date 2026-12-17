// End-to-end matrix: pack ts-node-next, install the tarball into scratch
// projects next to different TypeScript versions, and run real .ts files
// through every entrypoint.
//
//   TS_VERSIONS=5,6,7.0.2 node --test test/e2e/
//
// Each entry of TS_VERSIONS is an npm version range for `typescript`.
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TS_VERSIONS = (process.env.TS_VERSIONS ?? '5,6,7.0.2')
  .split(',')
  .map((v) => v.trim())
  .filter(Boolean);
const KEEP = process.env.KEEP_E2E_DIRS === '1';
console.log(`# e2e on node ${process.version}, TypeScript ranges: ${TS_VERSIONS.join(' ')}`);
const NODE = process.execPath;
const npmCli = process.env.npm_execpath;

function run(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 180_000,
    ...opts,
    env: {
      ...process.env,
      // Keep the child output predictable
      FORCE_COLOR: '0',
      NO_COLOR: '1',
      TS_NODE_HISTORY: '',
      ...opts.env,
    },
  });
  if (result.error) throw result.error;
  return result;
}

function npm(args, opts) {
  // Use the npm that runs this test when there is one (`npm test`), else `npm` on PATH.
  return npmCli
    ? run(NODE, [npmCli, ...args], opts)
    : run(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
        shell: process.platform === 'win32',
        ...opts,
      });
}

function show(r) {
  return `status=${r.status}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`;
}

function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      typeof content === 'string' ? content : JSON.stringify(content, null, 2)
    );
  }
}

let workDir;
let tarball;

before(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ts-node-next-e2e-'));
  // Scripts are skipped: `npm test` builds first, and `prepare` would clean.
  const packed = npm(
    ['pack', '--ignore-scripts', '--pack-destination', workDir, ROOT],
    { cwd: workDir }
  );
  assert.equal(packed.status, 0, show(packed));
  tarball = join(
    workDir,
    readdirSync(workDir).find((f) => f.endsWith('.tgz'))
  );
});

after(() => {
  if (workDir && !KEEP) rmSync(workDir, { recursive: true, force: true });
});

const CJS_FILES = {
  'cjs/tsconfig.json': {
    compilerOptions: { strict: true, types: ['node'] },
  },
  'cjs/lib.ts': `export function greet(who: string): string {\n  return 'hello ' + who;\n}\n`,
  'cjs/hello.ts': `import { greet } from './lib';\nconst kind: string = typeof require;\nconsole.log(greet('cjs'), kind);\n`,
  'cjs/bad.ts': `const n: number = 'not a number';\nconsole.log('ran bad.ts', n);\n`,
};

const ESM_FILES = {
  'esm/package.json': { type: 'module' },
  'esm/tsconfig.json': {
    compilerOptions: { module: 'nodenext', strict: true, types: ['node'] },
  },
  'esm/lib.ts': `export function greet(who: string): string {\n  return 'hello ' + who;\n}\n`,
  'esm/main.ts': `import { greet } from './lib.js';\nconst isUrl: boolean = import.meta.url.startsWith('file:');\nconsole.log(greet('esm'), isUrl);\n`,
  'esm/bad.ts': `const n: number = 'not a number';\nconsole.log('ran bad.ts', n);\nexport {};\n`,
};

// Sources under src/ with tsconfig.json one level up: TypeScript 6 reports
// TS5011 (rootDir) because ts-node sets an outDir it never writes to.
const SRC_LAYOUT_FILES = {
  'src-layout/tsconfig.json': {
    compilerOptions: { strict: true, types: ['node'] },
  },
  'src-layout/src/lib.ts': `export const answer = (): number => 42;\n`,
  'src-layout/src/main.ts': `import { answer } from './lib';\nconsole.log('answer', answer());\n`,
};

// Valid for TypeScript 7, unknown (TS5023) or rejected (TS5103) by TypeScript 6.
const TS7_OPTIONS_FILES = {
  'ts7-options/tsconfig.json': {
    compilerOptions: {
      strict: true,
      types: ['node'],
      checkers: 2,
      singleThreaded: true,
      deduplicatePackages: true,
      ignoreDeprecations: '7.0',
    },
  },
  'ts7-options/hello.ts': `const msg: string = 'ts7 options ok';\nconsole.log(msg);\n`,
  'ts7-options/bad.ts': `const n: number = 'x';\nconsole.log(n);\n`,
};

for (const tsRange of TS_VERSIONS) {
  describe(`typescript@${tsRange}`, () => {
    let dir;
    let tsVersion;
    const bin = (name) =>
      join(dir, 'node_modules', '.bin', name) +
      (process.platform === 'win32' ? '.cmd' : '');
    const tsNode = (args, opts) =>
      run(bin('ts-node-next'), args, {
        shell: process.platform === 'win32',
        ...opts,
      });

    before(() => {
      dir = join(workDir, `ts-${tsRange.replace(/[^\w.-]/g, '_')}`);
      mkdirSync(dir);
      write(dir, {
        'package.json': { name: 'e2e-fixture', private: true },
        ...CJS_FILES,
        ...ESM_FILES,
        ...TS7_OPTIONS_FILES,
        ...SRC_LAYOUT_FILES,
      });
      const installed = npm(
        [
          'install',
          '--no-audit',
          '--no-fund',
          '--save-dev',
          tarball,
          `typescript@${tsRange}`,
          '@types/node',
        ],
        { cwd: dir }
      );
      assert.equal(installed.status, 0, show(installed));
      tsVersion = JSON.parse(
        readFileSync(join(dir, 'node_modules/typescript/package.json'), 'utf8')
      ).version;
    });

    const isTs7 = () => Number(tsVersion.split('.')[0]) >= 7;

    test('installs and reports which compiler API it uses', () => {
      const r = tsNode(['-vv'], { cwd: join(dir, 'cjs') });
      assert.equal(r.status, 0, show(r));
      if (isTs7()) {
        assert.match(r.stdout, /compiler v6\.\d+\.\d+/);
        assert.match(
          r.stdout,
          new RegExp(`typescript@${tsVersion.replace(/\./g, '\\.')} has no JavaScript API`)
        );
      } else {
        assert.ok(
          r.stdout.includes(`compiler v${tsVersion}`),
          `expected compiler v${tsVersion}\n${show(r)}`
        );
        assert.doesNotMatch(r.stdout, /no JavaScript API/);
      }
    });

    test('the project keeps its own tsc binary', () => {
      const r = run(bin('tsc'), ['-v'], {
        cwd: dir,
        shell: process.platform === 'win32',
      });
      assert.equal(r.status, 0, show(r));
      assert.match(r.stdout, new RegExp(`Version ${tsVersion.replace(/\./g, '\\.')}`));
    });

    test('CommonJS: node -r ts-node-next/register', () => {
      const r = run(NODE, ['-r', 'ts-node-next/register', 'hello.ts'], {
        cwd: join(dir, 'cjs'),
      });
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello cjs function');
    });

    test("CommonJS: require('ts-node-next').register() from JavaScript", () => {
      const r = run(
        NODE,
        ['-e', "require('ts-node-next').register(); require('./hello.ts')"],
        { cwd: join(dir, 'cjs') }
      );
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello cjs function');
    });

    test('CLI runs a .ts file', () => {
      const r = tsNode(['hello.ts'], { cwd: join(dir, 'cjs') });
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello cjs function');
    });

    test('CLI --eval', () => {
      const r = tsNode(['-e', 'const x: number = 41; console.log(x + 1)'], {
        cwd: join(dir, 'cjs'),
      });
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), '42');
    });

    test('CLI reports type errors', () => {
      const r = tsNode(['bad.ts'], { cwd: join(dir, 'cjs') });
      assert.notEqual(r.status, 0, show(r));
      assert.match(r.stderr, /TS2322/);
      assert.doesNotMatch(r.stdout, /ran bad\.ts/);
    });

    test('register reports type errors', () => {
      const r = run(NODE, ['-r', 'ts-node-next/register', 'bad.ts'], {
        cwd: join(dir, 'cjs'),
      });
      assert.notEqual(r.status, 0, show(r));
      assert.match(r.stderr, /TS2322/);
    });

    test('transpile-only skips type errors (CLI -T and register/transpile-only)', () => {
      const cli = tsNode(['-T', 'bad.ts'], { cwd: join(dir, 'cjs') });
      assert.equal(cli.status, 0, show(cli));
      assert.match(cli.stdout, /ran bad\.ts not a number/);
      const reg = run(
        NODE,
        ['-r', 'ts-node-next/register/transpile-only', 'bad.ts'],
        { cwd: join(dir, 'cjs') }
      );
      assert.equal(reg.status, 0, show(reg));
      assert.match(reg.stdout, /ran bad\.ts not a number/);
      const viaBin = run(bin('ts-node-next-transpile-only'), ['bad.ts'], {
        cwd: join(dir, 'cjs'),
        shell: process.platform === 'win32',
      });
      assert.equal(viaBin.status, 0, show(viaBin));
    });

    test('sources in a subfolder of the tsconfig directory (type-check and -T)', () => {
      for (const args of [['src/main.ts'], ['-T', 'src/main.ts']]) {
        const r = tsNode(args, { cwd: join(dir, 'src-layout') });
        assert.equal(r.status, 0, show(r));
        assert.equal(r.stdout.trim(), 'answer 42');
      }
    });

    test('REPL evaluates input and reports type errors', () => {
      const r = tsNode(['-i'], {
        cwd: join(dir, 'cjs'),
        input: `const y: number = 20\ny * 2\nconst z: string = 5\n.exit\n`,
      });
      assert.equal(r.status, 0, show(r));
      assert.match(r.stdout, /40/);
      assert.match(r.stdout + r.stderr, /TS2322/);
    });

    test('ESM: node --import ts-node-next/register/esm', () => {
      const r = run(
        NODE,
        ['--import', 'ts-node-next/register/esm', 'main.ts'],
        { cwd: join(dir, 'esm') }
      );
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello esm true');
      assert.doesNotMatch(r.stderr, /DeprecationWarning/);
    });

    test('ESM: --import reports type errors', () => {
      const r = run(
        NODE,
        ['--import', 'ts-node-next/register/esm', 'bad.ts'],
        { cwd: join(dir, 'esm') }
      );
      assert.notEqual(r.status, 0, show(r));
      assert.match(r.stderr, /TS2322/);
      assert.doesNotMatch(r.stdout, /ran bad\.ts/);
    });

    test('ESM: --import with TS_NODE_TRANSPILE_ONLY', () => {
      const r = run(
        NODE,
        ['--import', 'ts-node-next/register/esm', 'bad.ts'],
        { cwd: join(dir, 'esm'), env: { TS_NODE_TRANSPILE_ONLY: 'true' } }
      );
      assert.equal(r.status, 0, show(r));
      assert.match(r.stdout, /ran bad\.ts not a number/);
    });

    test('ESM: register() from a custom --import script', () => {
      write(dir, {
        'esm/register-custom.mjs': `import { register } from 'node:module';\nregister('ts-node-next/esm', import.meta.url);\n`,
      });
      const r = run(NODE, ['--import', './register-custom.mjs', 'main.ts'], {
        cwd: join(dir, 'esm'),
      });
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello esm true');
    });

    test('ESM: CLI --esm and ts-node-next-esm', () => {
      const r = tsNode(['--esm', 'main.ts'], { cwd: join(dir, 'esm') });
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello esm true');
      const r2 = run(bin('ts-node-next-esm'), ['main.ts'], {
        cwd: join(dir, 'esm'),
        shell: process.platform === 'win32',
      });
      assert.equal(r2.status, 0, show(r2));
      assert.equal(r2.stdout.trim(), 'hello esm true');
    });

    test('ESM: CLI --esm reports type errors', () => {
      const r = tsNode(['--esm', 'bad.ts'], { cwd: join(dir, 'esm') });
      assert.notEqual(r.status, 0, show(r));
      assert.match(r.stderr, /TS2322/);
    });

    test('ESM: legacy --loader ts-node-next/esm', () => {
      const r = run(
        NODE,
        ['--no-warnings', '--loader', 'ts-node-next/esm', 'main.ts'],
        { cwd: join(dir, 'esm') }
      );
      assert.equal(r.status, 0, show(r));
      assert.equal(r.stdout.trim(), 'hello esm true');
    });

    test('ESM: type errors from off-thread hooks keep their message', () => {
      // --loader and a custom register() run the hooks on node's loader thread.
      for (const args of [
        ['--no-warnings', '--loader', 'ts-node-next/esm', 'bad.ts'],
        ['--no-warnings', '--import', './register-custom.mjs', 'bad.ts'],
      ]) {
        const r = run(NODE, args, { cwd: join(dir, 'esm') });
        assert.notEqual(r.status, 0, show(r));
        assert.match(r.stderr, /Unable to compile TypeScript/, show(r));
        assert.match(r.stderr, /TS2322/, show(r));
      }
    });

    test('tsconfig options that only TypeScript 7 knows', (t) => {
      if (!isTs7()) {
        t.skip('only meaningful when TypeScript 7 is installed');
        return;
      }
      const ok = tsNode(['hello.ts'], { cwd: join(dir, 'ts7-options') });
      assert.equal(ok.status, 0, show(ok));
      assert.equal(ok.stdout.trim(), 'ts7 options ok');
      const bad = tsNode(['bad.ts'], { cwd: join(dir, 'ts7-options') });
      assert.notEqual(bad.status, 0, show(bad));
      assert.match(bad.stderr, /TS2322/);
      assert.doesNotMatch(bad.stderr, /TS5023|TS5025|TS5103/);
    });
  });
}
