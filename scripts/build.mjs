import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const required = ['public/index.html', 'public/style.css', 'public/app.js', 'public/record.css', 'public/_headers', 'src/index.js', 'src/api.js', 'wrangler.jsonc', 'migrations/0001.sql', 'migrations/0002.sql'];
for (const file of required) {
  if (!existsSync(file)) throw new Error(`缺少部署文件：${file}`);
  if (!readFileSync(file).length) throw new Error(`部署文件为空：${file}`);
}
for (const file of ['public/app.js', 'src/index.js', 'src/api.js', 'scripts/configure.mjs', 'scripts/deploy-ci.mjs', 'scripts/dev.mjs']) {
  execFileSync(process.execPath, ['--check', resolve(file)], { stdio: 'inherit' });
}
const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8').replace(/^\s*\/\/.*$/gm, ''));
if (config.main !== 'src/index.js' || config.assets?.binding !== 'ASSETS' || !config.assets?.run_worker_first?.includes('/api/*') || !config.assets.run_worker_first.includes('/2027*.html')) throw new Error('Workers 路由或静态资源未配置');
if (!config.d1_databases?.some(database => database.binding === 'DB')) throw new Error('Workers 缺少 D1 绑定 DB');
const html = readFileSync('public/index.html', 'utf8');
if (!html.includes('app.js') || !html.includes('style.css')) throw new Error('首页未加载应用资源');
console.log('✓ Workers 与静态页面语法校验完成');
console.log('✓ Worker 入口：src/index.js；静态资源：public');
console.log('✓ D1 绑定：DB；需顺序执行迁移 0001.sql 和 0002.sql');
