import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('scripts/deploy-ci.mjs');
// Deliberately synthetic values, never read a user's real credentials in tests.
const fixture = {
  CLOUDFLARE_API_TOKEN: 'fake-token-for-tests-only',
  CLOUDFLARE_ACCOUNT_ID: '1234567890abcdef1234567890abcdef',
  D1_DATABASE_ID: '12345678-1234-1234-1234-123456789abc',
};
function run(args = ['--check'], changes = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'xingyu-deploy-'));
  const env = { ...process.env };
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'D1_DATABASE_ID', 'GITHUB_SHA', 'GITHUB_STEP_SUMMARY', 'GITHUB_OUTPUT']) delete env[key];
  Object.assign(env, { GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: join(directory, 'output'), GITHUB_STEP_SUMMARY: join(directory, 'summary') }, changes);
  try {
    const result = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8', timeout: 10000 });
    const stdout = result.stdout || '';
    const stderr = result.stderr || '';
    for (const value of Object.values(fixture)) assert.equal((stdout + stderr).includes(value), false);
    return { status: result.status, text: stdout + stderr, output: existsSync(env.GITHUB_OUTPUT) ? readFileSync(env.GITHUB_OUTPUT, 'utf8') : '', summary: existsSync(env.GITHUB_STEP_SUMMARY) ? readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') : '' };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('部署检查没有 Secrets 时明确跳过，输出不假称成功', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.equal(result.output, 'ready=false\n');
  for (const name of Object.keys(fixture)) assert.ok(result.text.includes(name));
  assert.match(result.summary, /未部署/);
  assert.equal(result.summary.includes('部署完成'), false);
});

test('缺少凭据时直接部署失败，不能尝试实际发布', () => {
  const result = run([]);
  assert.equal(result.status, 1);
  assert.match(result.text, /未部署/);
  assert.equal(result.text.includes('开始部署'), false);
});

test('有效部署检查只输出 ready=true，不发布、不泄露值', () => {
  const result = run(['--check'], fixture);
  assert.equal(result.status, 0);
  assert.equal(result.output, 'ready=true\n');
  assert.equal(result.summary, '');
});

test('不正确的资源 ID 和空白 Token 被阻止，不打印敏感值', () => {
  for (const invalid of [
    { CLOUDFLARE_ACCOUNT_ID: 'not-an-account-id' },
    { D1_DATABASE_ID: 'xingyu-icp-db' },
    { D1_DATABASE_ID: '00000000-0000-0000-0000-000000000000' },
    { CLOUDFLARE_API_TOKEN: 'fake token with spaces' },
  ]) {
    const result = run(['--check'], { ...fixture, ...invalid });
    assert.equal(result.status, 0);
    assert.equal(result.output, 'ready=false\n');
    assert.match(result.text, /格式不正确/);
    for (const value of Object.values(invalid)) assert.equal(result.text.includes(value), false);
  }
});

test('未知参数不会发布，使用说明明确', () => {
  const result = run(['--unknown'], fixture);
  assert.equal(result.status, 1);
  assert.match(result.text, /用法/);
});

test('Actions 只在 main 推送或手动触发时部署，通过测试且凭据有效才发布', () => {
  const yaml = readFileSync('.github/workflows/ci.yml', 'utf8');
  assert.match(yaml, /workflow_dispatch:/);
  assert.match(yaml, /needs: \[validate, deployment-config\]/);
  assert.match(yaml, /needs\.deployment-config\.outputs\.ready == 'true'/);
  assert.match(yaml, /github\.ref == 'refs\/heads\/main'/);
  assert.match(yaml, /github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(yaml, /cancel-in-progress: false/);
  assert.equal(yaml.includes('pull_request_target'), false);
  assert.equal(yaml.includes('migrations apply'), false);
  assert.match(yaml, /contents: read/);
});

test('旧 main 提交会跳过发布，分支查询失败会停止部署', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingyu-deploy-tools-'));
  try {
    const git = join(directory, 'git');
    writeFileSync(git, '#!/bin/sh\nprintf "%s\\trefs/heads/main\\n" newer-sha\n', { mode: 0o700 });
    const old = run([], { ...fixture, PATH: directory + ':' + process.env.PATH, GITHUB_SHA: 'older-sha' });
    assert.equal(old.status, 0);
    assert.match(old.text, /已有更新提交/);
    assert.equal(old.text.includes('开始部署'), false);
    writeFileSync(git, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const failed = run([], { ...fixture, PATH: directory + ':' + process.env.PATH, GITHUB_SHA: 'older-sha' });
    assert.equal(failed.status, 1);
    assert.match(failed.text, /无法确认 main/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('已验证最新提交才执行 npm run deploy，并正确报告发布成功或失败', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xingyu-deploy-command-'));
  try {
    writeFileSync(join(directory, 'git'), '#!/bin/sh\nprintf "%s\\trefs/heads/main\\n" latest-sha\n', { mode: 0o700 });
    const npm = join(directory, 'npm');
    const marker = join(directory, 'command');
    writeFileSync(npm, '#!/bin/sh\nprintf "%s %s\\n" "$1" "$2" > "$DEPLOY_TEST_COMMAND"\nexit 0\n', { mode: 0o700 });
    const env = { ...fixture, PATH: directory + ':' + process.env.PATH, GITHUB_SHA: 'latest-sha', DEPLOY_TEST_COMMAND: marker };
    const success = run([], env);
    assert.equal(success.status, 0);
    assert.equal(readFileSync(marker, 'utf8'), 'run deploy\n');
    assert.match(success.summary, /Workers 部署完成/);
    writeFileSync(npm, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const failed = run([], env);
    assert.equal(failed.status, 1);
    assert.match(failed.text, /部署失败/);
    assert.equal(failed.summary.includes('部署完成'), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
