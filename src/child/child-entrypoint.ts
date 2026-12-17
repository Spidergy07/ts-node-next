import { BootstrapState, bootstrap, bootstrapUntilPhase4 } from '../bin';
import { argPrefix, compress, decompress } from './argv-payload';
import { getEsmHookMode } from './esm-hook-mode';
import { pathToFileURL } from 'url';

const base64ConfigArg = process.argv[2];
if (!base64ConfigArg.startsWith(argPrefix)) throw new Error('unexpected argv');
const base64Payload = base64ConfigArg.slice(argPrefix.length);
const state = decompress(base64Payload) as BootstrapState;

state.isInChildProcess = true;
state.tsNodeScript = __filename;
state.parseArgvResult.argv = process.argv;
state.parseArgvResult.restArgs = process.argv.slice(3);

// Modify and re-compress the payload delivered to subsequent child processes.
// This logic may be refactored into bin.ts by https://github.com/TypeStrong/ts-node/issues/1831
if (state.isCli) {
  const stateForChildren: BootstrapState = {
    ...state,
    isCli: false,
  };
  state.parseArgvResult.argv[2] = `${argPrefix}${compress(stateForChildren)}`;
}

// Install the ESM hooks.  With `--loader` (old node), node already did it.
const esmHookMode = getEsmHookMode();
if (esmHookMode === 'sync') {
  // Bound to the service in `phase4`.
  const nodeModule = require('module');
  nodeModule.registerHooks(
    (require('./child-loader') as typeof import('./child-loader')).syncProxy
  );
} else if (esmHookMode === 'register') {
  // The loader thread needs the config to build its own service.
  bootstrapUntilPhase4(state);
  const nodeModule = require('module');
  nodeModule.register(
    pathToFileURL(require.resolve('../../child-loader.mjs')).toString(),
    {
      data: {
        // Structured clone rejects functions; JSON drops them, like the
        // argv payload does.
        preloadedConfig: JSON.parse(
          JSON.stringify(state.phase3Result!.preloadedConfig)
        ),
      },
    }
  );
}

bootstrap(state);
