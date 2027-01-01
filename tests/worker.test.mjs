import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.ts';
import { D1Mock } from './d1-mock.mjs';
const ORIGIN = 'https://xingyu.example.com';
const PASSWORD = 'Worker-test-password';
async function call(DB, path, { method = 'GET', body, cookie, ASSETS } = {}) {
  const headers = { Origin: ORIGIN };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return worker.fetch(new Request(ORIGIN + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { DB, ASSETS }, { waitUntil() {} });
}
async function json(DB, path, options) {
  const response = await call(DB, path, options);
  return { status: response.status, data: await response.json(), cookie: response.headers.get('Set-Cookie')?.split(';')[0] };
}

test('Workers 首页和静态资源走 ASSETS，不要求 D1 或调用外网', async () => {
  let calls = 0;
  const ASSETS = { fetch: async request => { calls++; return new Response(new URL(request.url).pathname, { headers: { 'X-Test-Asset': 'true' } }); } };
  for (const path of ['/', '/style.css', '/app.js', '/record.css']) {
    const response = await call(undefined, path, { ASSETS });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Test-Asset'), 'true');
    assert.equal(await response.text(), path === '/' ? '/index.html' : path);
    if (path === '/') {
      assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
      assert.equal(response.headers.get('Content-Disposition'), null);
    }
  }
  assert.equal(calls, 4);
});

test('Workers API 不落入首页资源或 SPA 回退', async () => {
  let calls = 0;
  const response = await call(undefined, '/api/public', { ASSETS: { fetch: () => { calls++; return new Response('Wrong'); } } });
  assert.equal(response.status, 503);
  assert.match(response.headers.get('Content-Type'), /application\/json/);
  assert.equal(calls, 0);
  assert.match((await response.json()).error, /DB/);
});

test('未公开和格式错误的编号页不泄露任何申请信息，HEAD 与方法限制正确', async () => {
  const DB = new D1Mock().migrate();
  try {
    for (const path of ['/20270000.html', '/20279999.html', '/202712345.html']) {
      const response = await call(DB, path);
      assert.equal(response.status, 404);
      assert.match(response.headers.get('Content-Type'), /text\/html/);
      assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    const head = await call(DB, '/20270000.html', { method: 'HEAD' });
    assert.equal(head.status, 404);
    assert.equal(await head.text(), '');
    const post = await call(DB, '/20270000.html', { method: 'POST', body: {} });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('Allow'), 'GET, HEAD');
  } finally { DB.close(); }
});

test('选号人工审核后编号详情公开，仅显示允许字段并安全转义', async () => {
  const DB = new D1Mock().migrate();
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error('No network allowed for manual review'); };
  try {
    const admin = await json(DB, '/api/register', { method: 'POST', body: { email: 'admin@example.com', name: '星屿站长', password: PASSWORD } });
    assert.equal(admin.status, 201);
    assert.equal(admin.data.user.isAdmin, true);
    const owner = await json(DB, '/api/register', { method: 'POST', body: { email: 'private-owner@example.com', name: '旅人', password: PASSWORD } });
    const created = await json(DB, '/api/sites', { method: 'POST', cookie: owner.cookie, body: { number: '20271234', url: 'https://notes.example.com/journal', name: '南风来信', webmasterName: '南风', description: '一本网络手记' } });
    assert.equal(created.status, 201);
    const id = created.data.site.id;
    const pending = await call(DB, '/20271234.html');
    assert.equal(pending.status, 404);
    assert.equal((await pending.text()).includes('南风来信'), false);
    assert.equal((await json(DB, `/api/sites/${id}/submit`, { method: 'POST', cookie: owner.cookie, body: {} })).status, 200);
    assert.equal((await json(DB, `/api/admin/sites/${id}/approve`, { method: 'POST', cookie: admin.cookie, body: { confirmed: true } })).status, 200);
    const approved = await call(DB, '/20271234.html');
    assert.equal(approved.status, 200);
    const text = await approved.text();
    for (const value of ['20271234', '南风来信', '南风', 'https://notes.example.com/journal', 'noopener noreferrer']) assert.ok(text.includes(value), value);
    assert.equal(text.includes('private-owner@example.com'), false);
    assert.equal(text.includes('password_hash'), false);
    await DB.prepare('UPDATE sites SET name = ? WHERE id = ?').bind('<img src=x onerror=alert(1)>', id).run();
    const escaped = await (await call(DB, '/20271234.html')).text();
    assert.ok(escaped.includes('&lt;img'));
    assert.equal(escaped.includes('<img src=x'), false);
    const head = await call(DB, '/20271234.html', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(networkCalls, 0);
  } finally { globalThis.fetch = originalFetch; DB.close(); }
});

test('缺少数据库的详情页是明确服务错误，不显示伪造通过记录', async () => {
  const response = await call(undefined, '/20271234.html');
  assert.equal(response.status, 503);
  assert.match(await response.text(), /服务暂不可用/);
});

// Cloudflare html_handling:none serves exact asset paths; unlike the old local
// ASSETS mock it does not automatically rewrite / to /index.html.
test('首页显式请求 index.html，修正 HTML 类型与下载响应头并保留查询', async () => {
  const html = '<!doctype html><html><title>星屿备案</title><body>首页</body></html>';
  let requested;
  const ASSETS = { fetch: async request => {
    requested = new URL(request.url);
    if (requested.pathname !== '/index.html') return new Response(null, { status: 404 });
    return new Response(request.method === 'HEAD' ? null : html, { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="download"',
      'Cache-Control': 'public, max-age=86400', ETag: '"example"',
    } });
  } };
  const response = await call(undefined, '/?search=20271234', { ASSETS });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('Content-Disposition'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  assert.equal(response.headers.get('ETag'), '"example"');
  assert.equal(requested.pathname, '/index.html');
  assert.equal(requested.searchParams.get('search'), '20271234');
  assert.equal(await response.text(), html);
  const head = await call(undefined, '/', { method: 'HEAD', ASSETS });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(await head.text(), '');
});

test('首页资源缺失或绑定异常时返回可读 HTML 错误，不再返回空下载', async () => {
  for (const ASSETS of [undefined, { fetch: async () => new Response(null, { status: 404 }) }, { fetch: async () => { throw new Error('private upstream detail'); } }]) {
    const response = await call(undefined, '/', { ASSETS });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
    assert.equal(response.headers.get('Content-Disposition'), null);
    const body = await response.text();
    assert.match(body, /首页资源暂不可用/);
    assert.equal(body.includes('private upstream detail'), false);
  }
});

test('首页不接受写入方法，静态找不到页面仍为404不伪造首页', async () => {
  let requests = 0;
  const ASSETS = { fetch: async () => { requests++; return new Response(null, { status: 404 }); } };
  const post = await call(undefined, '/', { method: 'POST', body: {}, ASSETS });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD');
  assert.equal(requests, 0);
  const notFound = await call(undefined, '/does-not-exist', { ASSETS });
  assert.equal(notFound.status, 404);
});
