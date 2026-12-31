import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const required = ['public/index.html', 'public/style.css', 'public/app.js', 'public/_routes.json', 'public/_headers', 'functions/api/[[path]].js', 'migrations/0001.sql'];
for (const file of required) {
  if (!existsSync(file)) throw new Error(`缺少部署文件：${file}`);
  if (!readFileSync(file).length) throw new Error(`部署文件为空：${file}`);
}
for (const file of ['public/app.js', 'functions/api/[[path]].js']) {
  execFileSync(process.execPath, ['--check', resolve(file)], { stdio: 'inherit' });
}
const routes = JSON.parse(readFileSync('public/_routes.json', 'utf8'));
if (routes.version !== 1 || !routes.include.includes('/api/*')) throw new Error('Pages Functions 路由未配置');
const html = readFileSync('public/index.html', 'utf8');
if (!html.includes('app.js') || !html.includes('style.css')) throw new Error('首页未加载应用资源');
console.log('✓ 静态页面与 Functions 语法校验完成');
console.log('✓ Cloudflare Pages 输出目录：public');
console.log('✓ 需在 Pages 控制台添加 D1 绑定：DB；初始化 migrations/0001.sql');
