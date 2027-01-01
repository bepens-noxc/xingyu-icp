import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const compiler = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
for (const config of ['tsconfig.worker.json', 'tsconfig.client.json']) {
  execFileSync(process.execPath, [ '--opt', '--sparkplug', compiler, '--project', config ], { stdio: 'inherit' });
}
console.log('✓ Worker 和浏览器 TypeScript 严格类型检查通过');
