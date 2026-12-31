import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { D1Mock } from './d1-mock.mjs';
import { onRequest, normalizeDomain, parseTXT } from '../functions/api/[[path]].js';

const ORIGIN = 'https://xingyu.example.com';
const PASSWORD = 'Reliable-password-2026';
function database() { return new D1Mock().migrate(); }
async function call(db, path, { method = 'GET', body, cookie, origin = ORIGIN, base = ORIGIN, headers = {}, raw } = {}) {
  const allHeaders = { ...headers };
  if (cookie) allHeaders.Cookie = cookie;
  if (!['GET', 'HEAD'].includes(method) && origin !== null) allHeaders.Origin = origin;
  if (body !== undefined && !allHeaders['Content-Type']) allHeaders['Content-Type'] = 'application/json';
  const request = new Request(base + path, { method, headers: allHeaders,
    ...(raw !== undefined ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const response = await onRequest({ request, env: db ? { DB: db } : {} });
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const data = await response.json();
  if (response.status >= 400) {
    assert.deepEqual(Object.keys(data), ['error']);
    assert.equal(typeof data.error, 'string');
    assert.ok(data.error.length);
  }
  return { status: response.status, data, headers: response.headers,
    cookie: response.headers.get('Set-Cookie')?.split(';')[0] };
}
async function register(db, email = 'owner@example.com', name = 'TenletterOwner', options = {}) {
  const result = await call(db, '/api/register', { method: 'POST', body: { email, name, password: PASSWORD }, ...options });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result;
}
async function createSite(db, cookie, domain = 'notes.example.com', options = {}) {
  const result = await call(db, '/api/sites', { method: 'POST', cookie,
    body: { domain, name: '星屿测试小站', description: '真实数据库里的申请' }, ...options });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.site;
}
function sha(value) { return createHash('sha256').update(value).digest('hex'); }

// Every account/hash/session/query below uses real SQLite + real WebCrypto.
test('账号、持久化会话及认证安全', async (t) => {
  const db = database();
  t.after(() => db.close());
  let account;
  await t.test('匿名 me 不泄露用户，首个成功注册者自动成为管理员', async () => {
    assert.deepEqual((await call(db, '/api/me')).data, { user: null });
    account = await register(db, 'OWNER@EXAMPLE.COM', '十字符以上的星屿用户昵称');
    assert.deepEqual(Object.keys(account.data.user).sort(), ['email', 'id', 'isAdmin', 'name']);
    assert.equal(account.data.user.email, 'owner@example.com');
    assert.equal(account.data.user.isAdmin, true);
    assert.match(account.headers.get('Set-Cookie'), /^__Host-xingyu_session=[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=1209600$/);
  });
  await t.test('密码经 PBKDF2 加盐，会话只存 token 的 SHA-256', async () => {
    const row = await db.prepare('SELECT * FROM users').first();
    assert.match(row.password_hash, /^[0-9a-f]{64}$/);
    assert.match(row.password_salt, /^[0-9a-f]{32}$/);
    assert.equal(row.password_iterations, 100000);
    assert.equal(row.is_admin, 1);
    assert.notEqual(row.password_hash, PASSWORD);
    const token = account.cookie.split('=')[1];
    const session = await db.prepare('SELECT * FROM sessions').first();
    assert.equal(session.token_hash, sha(token));
    assert.notEqual(session.token_hash, token);
    assert.equal((await call(db, '/api/me', { cookie: account.cookie })).data.user.id, row.id);
  });
  await t.test('邮箱不区分大小写且重复注册不会覆盖密码或会话', async () => {
    const response = await call(db, '/api/register', { method: 'POST', body: {
      email: 'OWNER@example.com', name: 'ReplacementNickname', password: 'different-password' } });
    assert.equal(response.status, 409);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM users').first()).count, 1);
    assert.equal((await call(db, '/api/me', { cookie: account.cookie })).data.user.email, 'owner@example.com');
  });
  await t.test('错误邮箱与错误密码均返回通用 401', async () => {
    const wrongPassword = await call(db, '/api/login', { method: 'POST', body: { email: 'owner@example.com', password: 'wrong-password-2026' } });
    const wrongEmail = await call(db, '/api/login', { method: 'POST', body: { email: 'absent@example.com', password: PASSWORD } });
    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongEmail.status, 401);
    assert.deepEqual(wrongPassword.data, wrongEmail.data);
  });
  await t.test('登录轮换当前 token，登出使持久化会话失效', async () => {
    const login = await call(db, '/api/login', { method: 'POST', cookie: account.cookie,
      body: { email: 'Owner@example.com', password: PASSWORD } });
    assert.equal(login.status, 200);
    assert.notEqual(login.cookie, account.cookie);
    assert.deepEqual((await call(db, '/api/me', { cookie: account.cookie })).data, { user: null });
    assert.equal((await call(db, '/api/me', { cookie: login.cookie })).data.user.id, account.data.user.id);
    const logout = await call(db, '/api/logout', { method: 'POST', cookie: login.cookie });
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.data, { ok: true });
    assert.match(logout.headers.get('Set-Cookie'), /Max-Age=0; Expires=Thu, 01 Jan 1970/);
    assert.deepEqual((await call(db, '/api/me', { cookie: login.cookie })).data, { user: null });
  });
  await t.test('过期、伪造以及重复 Cookie 不提供身份', async () => {
    const login = await call(db, '/api/login', { method: 'POST', body: { email: 'owner@example.com', password: PASSWORD } });
    await db.prepare('UPDATE sessions SET expires_at = 0').run();
    for (const cookie of [login.cookie, '__Host-xingyu_session=' + 'f'.repeat(64), `${login.cookie}; ${login.cookie}`]) {
      assert.deepEqual((await call(db, '/api/me', { cookie })).data, { user: null });
    }
  });
});

test('所有权、DNS 验证、管理员审核及公开隐私', async (t) => {
  const db = database();
  t.after(() => db.close());
  const admin = await register(db, 'reviewer@example.com', 'IndependentReviewAdmin');
  const owner = await register(db);
  const other = await register(db, 'other@example.com', 'AnotherTenletterUser');
  let site;
  await t.test('首位注册管理员可审核，后续账号不能获得管理权限', async () => {
    assert.equal(admin.data.user.isAdmin, true);
    assert.equal(owner.data.user.isAdmin, false);
    assert.equal(other.data.user.isAdmin, false);
    assert.equal((await call(db, '/api/me', { cookie: admin.cookie })).data.user.isAdmin, true);
    assert.equal((await call(db, '/api/admin/sites', { cookie: admin.cookie })).status, 200);
    assert.equal((await call(db, '/api/admin/sites', { cookie: owner.cookie })).status, 403);
  });
  await t.test('匿名无法读取 mine/admin，也无法写申请或审核', async () => {
    for (const [path, method, body] of [
      ['/api/mine', 'GET'], ['/api/admin/sites', 'GET'],
      ['/api/sites', 'POST', { domain: 'safe.example.com', name: '站点' }],
      ['/api/sites/1/verify', 'POST'], ['/api/sites/1', 'DELETE'],
      ['/api/admin/sites/1/approve', 'POST'], ['/api/admin/sites/1/reject', 'POST', { reason: '不合格' }],
    ]) assert.equal((await call(db, path, { method, body })).status, 401);
  });
  await t.test('创建子域申请，规范域名，编号和随机 DNS 证明仅所有者可见', async () => {
    site = await createSite(db, owner.cookie, 'Notes.Example.COM');
    assert.equal(site.number, '星屿备 000001 号');
    assert.equal(site.domain, 'notes.example.com');
    assert.equal(site.status, 'pending');
    assert.equal(site.verifiedAt, null);
    assert.equal(site.verificationHost, '_xingyu-icp.notes.example.com');
    assert.match(site.verificationValue, /^xingyu-verification=[0-9a-f]{64}$/);
    assert.deepEqual((await call(db, '/api/mine', { cookie: owner.cookie })).data.sites, [site]);
    assert.deepEqual((await call(db, '/api/mine', { cookie: other.cookie })).data.sites, []);
    assert.deepEqual((await call(db, '/api/public')).data.sites, []);
  });
  await t.test('域名全局唯一；外人不能验证、删除或审核', async () => {
    assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: other.cookie,
      body: { domain: 'NOTES.example.com', name: '重复申请' } })).status, 409);
    assert.equal((await call(db, `/api/sites/${site.id}/verify`, { method: 'POST', cookie: other.cookie })).status, 404);
    assert.equal((await call(db, `/api/sites/${site.id}`, { method: 'DELETE', cookie: other.cookie })).status, 404);
    assert.equal((await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: owner.cookie })).status, 403);
    assert.equal((await call(db, `/api/admin/sites/${site.id}/reject`, { method: 'POST', cookie: owner.cookie, body: { reason: '越权' } })).status, 403);
  });
  await t.test('管理员可看提交邮箱但审核列表无验证秘密，未验证不能批准', async () => {
    const list = await call(db, '/api/admin/sites?status=pending', { cookie: admin.cookie });
    assert.equal(list.status, 200);
    assert.equal(list.data.sites[0].email, 'owner@example.com');
    assert.equal('verificationValue' in list.data.sites[0], false);
    const result = await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: admin.cookie });
    assert.equal(result.status, 409);
    assert.match(result.data.error, /DNS/);
  });
  await t.test('固定 Cloudflare DoH，DNS 查询异常友好且记录不匹配不置验证状态', async () => {
    const original = globalThis.fetch;
    t.after(() => { globalThis.fetch = original; });
    let calls = 0;
    globalThis.fetch = async (value, options) => {
      calls++;
      const url = new URL(value);
      assert.equal(url.origin + url.pathname, 'https://cloudflare-dns.com/dns-query');
      assert.equal(url.searchParams.get('name'), site.verificationHost);
      assert.equal(url.searchParams.get('type'), 'TXT');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Accept, 'application/dns-json');
      return Response.json({ Status: 0, Answer: [{ type: 16, name: site.verificationHost + '.', data: '"wrong-token"' }] });
    };
    const failed = await call(db, `/api/sites/${site.id}/verify`, { method: 'POST', cookie: owner.cookie });
    assert.equal(failed.status, 409);
    assert.equal(calls, 1);
    assert.equal((await db.prepare('SELECT verified_at FROM sites WHERE id = ?').bind(site.id).first()).verified_at, null);
    globalThis.fetch = async () => { throw new Error('network timeout'); };
    assert.equal((await call(db, `/api/sites/${site.id}/verify`, { method: 'POST', cookie: owner.cookie })).status, 502);
    globalThis.fetch = original;
  });
  await t.test('分段且带十进制转义的 TXT 正确验证；匹配记录名和类型', async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async () => Response.json({ Status: 0, Answer: [
        { type: 1, name: site.verificationHost + '.', data: JSON.stringify(site.verificationValue) },
        { type: 16, name: 'wrong.example.com.', data: JSON.stringify(site.verificationValue) },
      ] });
      assert.equal((await call(db, `/api/sites/${site.id}/verify`, { method: 'POST', cookie: owner.cookie })).status, 409);
      const split = `"xingyu-verification\\061" "${site.verificationValue.split('=')[1]}"`;
      globalThis.fetch = async () => Response.json({ Status: 0, Answer: [{ type: 16, name: site.verificationHost.toUpperCase() + '.', data: split }] });
      const result = await call(db, `/api/sites/${site.id}/verify`, { method: 'POST', cookie: owner.cookie });
      assert.equal(result.status, 200);
      assert.ok(result.data.site.verifiedAt);
      assert.equal(result.data.site.status, 'pending');
      assert.equal((await call(db, '/api/public')).data.total, 0);
    } finally { globalThis.fetch = original; }
  });
  await t.test('验证后管理员批准才公开，公开字段严格白名单且不能删除已批准条目', async () => {
    const result = await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: admin.cookie });
    assert.equal(result.status, 200);
    assert.equal(result.data.site.status, 'approved');
    const list = (await call(db, '/api/public?search=notes&page=1')).data;
    assert.equal(list.total, 1);
    assert.equal(list.pages, 1);
    assert.equal(list.stats.approved, 1);
    assert.equal(list.sites[0].number, site.number);
    assert.ok(list.sites[0].approvedAt);
    assert.deepEqual(Object.keys(list.sites[0]).sort(), ['approvedAt', 'description', 'domain', 'id', 'name', 'number']);
    assert.equal(JSON.stringify(list).includes('owner@example.com'), false);
    assert.equal(JSON.stringify(list).includes(site.verificationValue), false);
    assert.equal((await call(db, `/api/sites/${site.id}`, { method: 'DELETE', cookie: owner.cookie })).status, 409);
    assert.equal((await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: admin.cookie })).status, 409);
  });
  await t.test('搜索编号、文字、分页和全局 approved 统计，SQL/LIKE 字符按普通搜索处理', async () => {
    for (const search of [site.number, '测试小站', '数据库']) {
      assert.equal((await call(db, '/api/public?search=' + encodeURIComponent(search))).data.total, 1);
    }
    for (const search of ["' OR 1=1 --", '%', '_', '不存在']) {
      const result = (await call(db, '/api/public?search=' + encodeURIComponent(search))).data;
      assert.equal(result.total, 0);
      assert.equal(result.stats.approved, 1);
    }
    assert.deepEqual((await call(db, '/api/public?page=2')).data.sites, []);
  });
  await t.test('驳回理由持久化，拒绝空原因；只能所有者删除待审核和被驳回条目', async () => {
    const rejected = await createSite(db, owner.cookie, 'rejected.example.com');
    const pending = await createSite(db, owner.cookie, 'pending.example.com');
    assert.notEqual(rejected.verificationValue, pending.verificationValue);
    assert.equal((await call(db, `/api/admin/sites/${rejected.id}/reject`, { method: 'POST', cookie: admin.cookie, body: { reason: ' ' } })).status, 400);
    const result = await call(db, `/api/admin/sites/${rejected.id}/reject`, { method: 'POST', cookie: admin.cookie, body: { reason: '介绍不完整，请完善后重新申请。' } });
    assert.equal(result.status, 200);
    assert.equal(result.data.site.status, 'rejected');
    const mine = (await call(db, '/api/mine', { cookie: owner.cookie })).data.sites;
    assert.equal(mine.find((item) => item.id === rejected.id).rejectionReason, '介绍不完整，请完善后重新申请。');
    assert.equal((await call(db, `/api/sites/${rejected.id}/verify`, { method: 'POST', cookie: owner.cookie })).status, 409);
    assert.equal((await call(db, `/api/sites/${pending.id}`, { method: 'DELETE', cookie: admin.cookie })).status, 404);
    for (const id of [rejected.id, pending.id]) {
      assert.deepEqual((await call(db, `/api/sites/${id}`, { method: 'DELETE', cookie: owner.cookie })).data, { ok: true });
    }
    assert.equal((await call(db, '/api/public')).data.total, 1);
    const replacement = await createSite(db, owner.cookie, 'rejected.example.com');
    assert.ok(replacement.id > pending.id); // deleted readable numbers are not recycled
  });
});

test('严格输入边界、同源写入及统一错误响应', async (t) => {
  const db = database();
  t.after(() => db.close());
  const owner = await register(db, 'security@example.com', 'SecurityTestNickname');
  await t.test('所有写接口拒绝缺失、伪造及子域 Origin，不支持跨域 CORS', async () => {
    for (const [path, method] of [
      ['/api/register', 'POST'], ['/api/login', 'POST'], ['/api/logout', 'POST'],
      ['/api/sites', 'POST'], ['/api/sites/1/verify', 'POST'], ['/api/sites/1', 'DELETE'],
      ['/api/admin/sites/1/approve', 'POST'], ['/api/admin/sites/1/reject', 'POST'],
    ]) {
      for (const origin of [null, 'null', 'https://attacker.example', 'https://sub.xingyu.example.com', ORIGIN + '/']) {
        const response = await call(db, path, { method, origin, cookie: owner.cookie });
        assert.equal(response.status, 403);
        assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
      }
    }
    assert.equal((await call(db, '/api/logout', { method: 'POST', cookie: owner.cookie, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await call(db, '/api/me', { cookie: owner.cookie })).data.user.id, owner.data.user.id);
  });
  await t.test('注册昵称二至四十字符、邮箱有效、密码至少十字符，拒绝类型错误和管理员字段注入', async () => {
    const valid = { email: 'newuser@example.com', name: 'TenletterNickname', password: PASSWORD };
    for (const bad of [
      { email: 'a@b' }, { email: 'not-an-email' }, { email: 'a..b@example.com' },
      { email: 'user@localhost' }, { email: 'user@192.168.1.1' }, { email: 'user@host.local' },
      { email: 1234 }, { password: '123456789' }, { password: 'x'.repeat(129) },
      { password: ['1234567890'] }, { password: 'password\u0000bad' },
      { name: '字' }, { name: 'n'.repeat(41) }, { name: '<script>alert(1)</script>' },
      { isAdmin: true }, { is_admin: 1 }, { id: 1 },
    ]) assert.equal((await call(db, '/api/register', { method: 'POST', body: { ...valid, ...bad } })).status, 400);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM users').first()).count, 1);
  });
  await t.test('不合格域名、IP、私有本地地址、路径和端口永不触发网络请求', async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('Must not fetch'); };
    try {
      const malicious = ['localhost', 'server.local', 'server.internal', 'host.invalid', 'host.test', 'host.onion',
        '127.0.0.1', '192.168.1.1', '10.0.0.1', '169.254.169.254', '0x7f000001', '2130706433', '127.1',
        '[::1]', 'https://example.com', 'example.com/path', 'example.com:443', 'user@example.com',
        'example.com?x=1', 'example.com#fragment', 'example.com.', 'a..example.com', '-bad.example.com',
        'bad-.example.com', '_bad.example.com', 'example.com\\evil', 'example.com\u0000',
        'a'.repeat(64) + '.example.com', 'a'.repeat(244) + '.com',
        "example.com'; DROP TABLE users; --", '<svg/onload=alert(1)>.com', null, 123, ['example.com']];
      for (const domain of malicious) {
        const response = await call(db, '/api/sites', { method: 'POST', cookie: owner.cookie, body: { domain, name: '正常网站' } });
        assert.equal(response.status, 400, JSON.stringify(domain));
      }
      assert.equal(calls, 0);
      assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM sites').first()).count, 0);
    } finally { globalThis.fetch = original; }
    assert.equal(normalizeDomain('  BLOG.Example.COM  '), 'blog.example.com');
    assert.equal(normalizeDomain('例子.com'), 'xn--fsqu00a.com');
    assert.equal(normalizeDomain('my-site.example.co.uk'), 'my-site.example.co.uk');
  });
  await t.test('网站名称介绍限制，拒绝隐藏字符、HTML和伪造状态字段', async () => {
    for (const bad of [{ name: '' }, { name: 'n'.repeat(81) }, { name: null },
      { name: 'hidden\u202evalue' }, { description: 'd'.repeat(281) }, { description: null },
      { description: '<img src=x onerror=alert(1)>' }, { user_id: 1 }, { verifiedAt: 'now' },
      { status: 'approved' }, { verificationValue: 'attacker' }]) {
      assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: owner.cookie,
        body: { domain: 'valid.example.com', name: '有效名称', ...bad } })).status, 400);
    }
    const site = await createSite(db, owner.cookie, 'multiline.example.com', { body: { domain: 'multiline.example.com', name: '有效名称', description: '第一行\n第二行' } });
    assert.equal(site.description, '第一行\n第二行');
  });
  await t.test('正文 JSON、内容类型、最大字节数、未知字段和参数均有明确错误', async () => {
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{broken', headers: { 'Content-Type': 'application/json' } })).status, 400);
    for (const body of [null, [], 'text', 123]) assert.equal((await call(db, '/api/login', { method: 'POST', body })).status, 400);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: 'x'.repeat(8193), headers: { 'Content-Type': 'application/json' } })).status, 413);
    assert.equal((await call(db, '/api/logout', { method: 'POST', cookie: owner.cookie, body: { unexpected: true } })).status, 400);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{"__proto__":{"isAdmin":true}}', headers: { 'Content-Type': 'application/json' } })).status, 400);
    for (const query of ['page=0', 'page=-1', 'page=1.2', 'page=1000000', 'page=1&page=2', 'search=a&search=b', 'unknown=x', 'search=' + 'x'.repeat(121)]) {
      assert.equal((await call(db, '/api/public?' + query)).status, 400, query);
    }
    const wrongMethod = await call(db, '/api/me', { method: 'POST' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('Allow'), 'GET');
    assert.equal((await call(db, '/api/not-real')).status, 404);
    assert.equal((await call(db, '/api/sites/0/verify', { method: 'POST', cookie: owner.cookie })).status, 404);
    assert.equal((await call(db, '/api/logout', { method: 'POST', cookie: owner.cookie })).status, 200);
  });
});

test('安全 Cookie 在 HTTPS 和 HTTP 开发环境有明确区别', async (t) => {
  const db = database();
  t.after(() => db.close());
  for (const [base, secure, cookieName] of [
    ['https://preview.example.com', true, '__Host-xingyu_session'],
    ['http://localhost:8788', false, 'xingyu_session'],
    ['http://127.0.0.1:8788', false, 'xingyu_session'],
    ['http://[::1]:8788', false, 'xingyu_session'],
    ['http://nonlocal.example.com', true, '__Host-xingyu_session'],
  ]) {
    await t.test(base, async () => {
      const login = await register(db, `cookie${secure}${cookieName}${db.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get().c}@example.com`,
        'CookieTestNickname', { base, origin: base });
      const setCookie = login.headers.get('Set-Cookie');
      assert.equal(setCookie.startsWith(cookieName + '='), true);
      assert.equal(setCookie.includes('; Secure'), secure);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Strict/);
      assert.equal(setCookie.includes('Domain='), false);
      assert.equal((await call(db, '/api/me', { cookie: login.cookie, base })).data.user.id, login.data.user.id);
      const logout = await call(db, '/api/logout', { method: 'POST', cookie: login.cookie, base, origin: base });
      assert.equal(logout.headers.get('Set-Cookie').includes('; Secure'), secure);
    });
  }
});

test('数据库缺失或迁移未执行返回安全、清晰的 JSON 错误', async () => {
  const missing = await call(null, '/api/me');
  assert.equal(missing.status, 503);
  assert.match(missing.data.error, /DB.*D1.*迁移/);
  const db = new D1Mock();
  try {
    const response = await call(db, '/api/public');
    assert.equal(response.status, 500);
    assert.match(response.data.error, /迁移/);
    assert.equal(response.data.error.includes('no such table'), false);
  } finally { db.close(); }
});

test('D1 模拟遵守迁移幂等、外键、batch 原子性和数据库批准约束', async () => {
  const db = database();
  try {
    db.migrate();
    const owner = await register(db, 'constraints@example.com', 'ConstraintTestNickname');
    const site = await createSite(db, owner.cookie, 'constraints.example.com');
    await assert.rejects(db.prepare("UPDATE sites SET status='approved', approved_at='now' WHERE id=?").bind(site.id).run(), /CHECK constraint failed/);
    await assert.rejects(db.batch([
      db.prepare("UPDATE users SET name='UpdatedNickname' WHERE id=?").bind(owner.data.user.id),
      db.prepare('INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind('a'.repeat(64), 999, 'now', 1),
    ]), /FOREIGN KEY constraint failed/);
    assert.equal((await db.prepare('SELECT name FROM users WHERE id=?').bind(owner.data.user.id).first()).name, 'ConstraintTestNickname');
    await db.prepare('DELETE FROM users WHERE id=?').bind(owner.data.user.id).run();
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM sessions').first()).c, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM sites').first()).c, 0);
  } finally { db.close(); }
});

test('DNS TXT 解析正确拼接分段、转义与引号，拒绝不完整 RDATA', () => {
  for (const [data, value] of [
    ['"xingyu-verification=abcdef"', 'xingyu-verification=abcdef'],
    ['"xingyu-" "verification=" "abcdef"', 'xingyu-verification=abcdef'],
    ['"xingyu-verification\\061abcdef"', 'xingyu-verification=abcdef'],
    ['"hello\\\"world"', 'hello"world'],
    ['"hello\\\\world"', 'hello\\world'],
    ['  "one"   "two"  ', 'onetwo'], ['xingyu-verification=abcdef', 'xingyu-verification=abcdef'],
  ]) assert.equal(parseTXT(data), value, data);
  for (const data of ['"unterminated', '"abc"garbage', '"a""b"', '"\\999"', '"\\12"', '\\broken', '"abc\\', null, 'x'.repeat(4097)]) {
    assert.equal(parseTXT(data), null, String(data));
  }
});

test('D1 文件数据库跨关闭和重开保持用户、哈希会话与申请', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = mkdtempSync(join(tmpdir(), 'xingyu-d1-'));
  let db = new D1Mock(join(directory, 'persistent.sqlite')).migrate();
  try {
    const owner = await register(db, 'persistent@example.com', 'PersistentTestNickname');
    const site = await createSite(db, owner.cookie, 'persistent.example.com');
    db.close();
    db = new D1Mock(join(directory, 'persistent.sqlite'));
    assert.equal((await call(db, '/api/me', { cookie: owner.cookie })).data.user.id, owner.data.user.id);
    assert.deepEqual((await call(db, '/api/mine', { cookie: owner.cookie })).data.sites, [site]);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('短邮箱及常用中文昵称可以注册和登录，只有密码要求至少十字符', async () => {
  const db = database();
  try {
    const account = await register(db, 'a@b.cc', '星屿');
    assert.equal(account.data.user.email, 'a@b.cc');
    assert.equal(account.data.user.name, '星屿');
    assert.equal(account.data.user.isAdmin, true);
    const login = await call(db, '/api/login', { method: 'POST', body: { email: 'A@B.CC', password: PASSWORD } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.id, account.data.user.id);
    const other = await register(db, 'b@c.cc', '海边小岛');
    assert.equal(other.data.user.name, '海边小岛');
    const rows = (await db.prepare('SELECT password_salt, password_hash FROM users').all()).results;
    assert.notEqual(rows[0].password_salt, rows[1].password_salt);
    assert.notEqual(rows[0].password_hash, rows[1].password_hash);
  } finally { db.close(); }
});

// Bootstrap is decided by the same SQL INSERT that creates the user, not a
// request-level SELECT count. Every batch below uses real SQLite transactions.
test('并发注册只产生一位首位管理员，权限在会话与重新登录中保持', async () => {
  const db = database();
  try {
    const accounts = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      register(db, `race${i}@example.com`, `注册用户${i}`)));
    assert.equal(accounts.filter(account => account.data.user.isAdmin).length, 1);
    const rows = (await db.prepare('SELECT id, is_admin FROM users ORDER BY id').all()).results;
    assert.equal(rows.length, 6);
    assert.equal(rows[0].is_admin, 1);
    assert.ok(rows.slice(1).every(row => row.is_admin === 0));
    for (const account of accounts) {
      const admin = account.data.user.id === rows[0].id;
      assert.equal(account.data.user.isAdmin, admin);
      assert.equal((await call(db, '/api/me', { cookie: account.cookie })).data.user.isAdmin, admin);
      assert.equal((await call(db, '/api/admin/sites', { cookie: account.cookie })).status, admin ? 200 : 403);
    }
    const first = accounts.find(account => account.data.user.isAdmin);
    const login = await call(db, '/api/login', { method: 'POST', body: { email: first.data.user.email, password: PASSWORD } });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.isAdmin, true);
  } finally { db.close(); }
});

test('无效的首次注册不会占用管理员名额', async () => {
  const db = database();
  try {
    const invalid = await call(db, '/api/register', { method: 'POST', body: { email: 'bad@example.com', name: '旅人', password: 'short' } });
    assert.equal(invalid.status, 400);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM users').first()).n, 0);
    const first = await register(db, 'valid-first@example.com', '星屿主人');
    assert.equal(first.data.user.isAdmin, true);
  } finally { db.close(); }
});

test('会话写入失败会回滚整个注册，下一次成功注册仍获得管理员', async () => {
  const db = database();
  try {
    db.sqlite.exec(`CREATE TRIGGER test_fail_session BEFORE INSERT ON sessions
      BEGIN SELECT RAISE(ABORT, 'test session insert failure'); END;`);
    const failed = await call(db, '/api/register', { method: 'POST', body: { email: 'rollback@example.com', name: '星屿主人', password: PASSWORD } });
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.has('Set-Cookie'), false);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM users').first()).n, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 0);
    db.sqlite.exec('DROP TRIGGER test_fail_session');
    const first = await register(db, 'rollback@example.com', '星屿主人');
    assert.equal(first.data.user.isAdmin, true);
  } finally { db.close(); }
});

test('相同邮箱并发注册只提交一个管理员账号，后续注册仍为普通用户', async () => {
  const db = database();
  try {
    const results = await Promise.all(Array.from({ length: 3 }, () => call(db, '/api/register', {
      method: 'POST', body: { email: 'duplicate-first@example.com', name: '星屿主人', password: PASSWORD }
    })));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409, 409]);
    assert.equal(results.find(result => result.status === 201).data.user.isAdmin, true);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM users').first()).n, 1);
    const next = await register(db, 'second@example.com', '星屿旅人');
    assert.equal(next.data.user.isAdmin, false);
    assert.equal((await db.prepare('SELECT SUM(is_admin) AS n FROM users').first()).n, 1);
  } finally { db.close(); }
});

test('已有用户但管理员被撤销时，新注册者不能接管网站', async () => {
  const db = database();
  try {
    const first = await register(db, 'former-admin@example.com', '星屿主人');
    await db.prepare('UPDATE users SET is_admin = 0 WHERE id = ?').bind(first.data.user.id).run();
    assert.equal((await call(db, '/api/admin/sites', { cookie: first.cookie })).status, 403);
    const next = await register(db, 'not-an-admin@example.com', '星屿旅人');
    assert.equal(next.data.user.isAdmin, false);
    assert.equal((await db.prepare('SELECT SUM(is_admin) AS n FROM users').first()).n, 0);
  } finally { db.close(); }
});
