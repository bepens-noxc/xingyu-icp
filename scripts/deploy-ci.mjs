// GitHub Actions 专用；不打印凭据，也不自动迁移或修改生产数据库。
import { appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const required = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'D1_DATABASE_ID'];
const values = Object.fromEntries(required.map(name => [name, (process.env[name] || '').trim()]));
const missing = required.filter(name => !values[name]);
const invalid = [];
if (values.CLOUDFLARE_API_TOKEN && /\s/.test(values.CLOUDFLARE_API_TOKEN)) invalid.push('CLOUDFLARE_API_TOKEN');
if (values.CLOUDFLARE_ACCOUNT_ID && !/^[a-f0-9]{32}$/i.test(values.CLOUDFLARE_ACCOUNT_ID)) invalid.push('CLOUDFLARE_ACCOUNT_ID');
if (values.D1_DATABASE_ID && (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(values.D1_DATABASE_ID) || values.D1_DATABASE_ID === '00000000-0000-0000-0000-000000000000')) invalid.push('D1_DATABASE_ID');
const ready = missing.length === 0 && invalid.length === 0;
const args = process.argv.slice(2);
const checkOnly = args.length === 1 && args[0] === '--check';
if (args.length && !checkOnly) {
  console.error('用法：node scripts/deploy-ci.mjs [--check]');
  process.exit(1);
}
function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + '\n');
}
if (checkOnly && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
if (!ready) {
  const reasons = [missing.length ? `缺少 Secrets：${missing.join('、')}` : '', invalid.length ? `格式不正确：${invalid.join('、')}` : ''].filter(Boolean).join('；');
  console.log(`未部署：${reasons}。`);
  summary(`### Workers 未部署\n\n${reasons}。请在 GitHub 仓库 Settings → Secrets and variables → Actions 配置，然后在 Actions 手动 Run workflow，或推送 main。\n\n没有发布 Worker，也没有修改数据库。`);
  if (checkOnly) {
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::warning::${reasons}；部署任务已跳过。`);
    process.exit(0);
  }
  process.exit(1);
}
if (checkOnly) {
  console.log('✓ 自动部署所需 Secrets 已配置，未打印任何值。');
  process.exit(0);
}
// Concurrent main runs can finish tests out of order. Do not publish a stale commit.
if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_SHA) {
  const branch = spawnSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' });
  if (branch.error || branch.status !== 0 || !branch.stdout.trim()) {
    console.error('无法确认 main 的最新提交，已停止部署。');
    process.exit(1);
  }
  if (branch.stdout.split(/\s+/)[0] !== process.env.GITHUB_SHA) {
    console.log('未部署：main 已有更新提交，避免旧版本覆盖新版本。');
    summary('### 已跳过旧提交\n\nmain 已更新，本次不发布，新的 main 工作流会执行部署。');
    process.exit(0);
  }
}
console.log('开始部署 Workers（不执行 D1 迁移）。');
const result = spawnSync('npm', ['run', 'deploy'], { stdio: 'inherit', env: { ...process.env, ...values } });
if (result.error || result.status !== 0) {
  console.error('Workers 部署失败，请查看 Wrangler 日志。');
  process.exit(result.status || 1);
}
summary('### Workers 部署完成\n\n已发布本次提交的 Worker 和静态资源。D1 数据库及已有数据未自动迁移；首次使用请确认数据库已初始化。');
