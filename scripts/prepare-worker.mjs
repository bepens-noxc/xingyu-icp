// Tests/dev use the same TS source compiled once. Strict checking runs in typecheck/build.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
mkdirSync('.cache/worker', { recursive: true });
execFileSync(process.execPath, ['--opt', '--sparkplug', resolve('node_modules/typescript/bin/tsc'), '-p', 'tsconfig.worker.json', '--noEmit', 'false', '--noCheck', '--rewriteRelativeImportExtensions', '--outDir', '.cache/worker', '--rootDir', 'src'], { stdio: 'inherit' });
