import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { D1Mock } from './d1-mock.mjs';
import { onRequest, normalizeDomain, normalizeWebsiteURL } from '../src/api.ts';

const realFetch = globalThis.fetch;
before(() => { globalThis.fetch = async () => { throw new Error('External network forbidden in API tests'); }; });
after(() => { globalThis.fetch = realFetch; });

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
async function createSite(db, cookie, url = 'notes.example.com', options = {}) {
  const number = options.number || String((db.sqlite.prepare('SELECT MAX(CAST(number AS INTEGER)) AS n FROM sites').get().n ?? 20269999) + 1);
  const result = await call(db, '/api/sites', { method: 'POST', cookie,
    body: { number, url, name: '星屿测试小站', webmasterName: '星屿站长', description: '真实数据库里的申请' }, ...options });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.site;
}
async function submit(db, cookie, id) {
  const result = await call(db, `/api/sites/${id}/submit`, { method: 'POST', cookie });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.site;
}
async function approve(db, cookie, id) {
  const result = await call(db, `/api/admin/sites/${id}/approve`, { method: 'POST', cookie, body: { confirmed: true } });
  assert.equal(result.status, 200, JSON.stringify(result.data));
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

test('选号申请、人工审核及公开私有隔离', async (t) => {
  const db = database(); t.after(() => db.close());
  const admin = await register(db, 'reviewer@example.com', '审核管理员');
  const owner = await register(db);
  const other = await register(db, 'other@example.com', '其他站长');
  let site;
  await t.test('匿名和非管理员无法读取审核或修改其他账号', async () => {
    for (const [path, method, body] of [
      ['/api/mine', 'GET'], ['/api/admin/sites', 'GET'], ['/api/sites', 'POST', {}],
      ['/api/sites/1/submit', 'POST'], ['/api/sites/1', 'DELETE'],
      ['/api/admin/sites/1/approve', 'POST', { confirmed: true }],
      ['/api/admin/sites/1/reject', 'POST', { reason: '不合格' }],
    ]) assert.equal((await call(db, path, { method, body })).status, 401);
    assert.equal((await call(db, '/api/admin/sites', { cookie: owner.cookie })).status, 403);
    assert.equal((await call(db, '/api/admin/sites', { cookie: admin.cookie })).status, 200);
  });
  await t.test('用户选择八位号码和完整网址，新申请立即占用但尚未提交', async () => {
    site = await createSite(db, owner.cookie, 'https://Notes.Example.COM/check?x=1', { number: '20270123' });
    assert.equal(site.number, '20270123');
    assert.equal(site.url, 'https://notes.example.com/check?x=1');
    assert.equal(site.domain, 'notes.example.com');
    assert.equal(site.webmasterName, '星屿站长');
    assert.equal(site.status, 'pending');
    assert.equal(site.submittedAt, null);
    assert.equal(site.approvedAt, null);
    assert.deepEqual(Object.keys(site).sort(), ['approvedAt','createdAt','description','domain','id','name','number','rejectionReason','status','submittedAt','url','webmasterName'].sort());
    assert.deepEqual((await call(db, '/api/mine', { cookie: owner.cookie })).data.sites, [site]);
    assert.deepEqual((await call(db, '/api/mine', { cookie: other.cookie })).data.sites, []);
    assert.deepEqual((await call(db, '/api/admin/sites?status=pending', { cookie: admin.cookie })).data.sites, []);
    assert.equal((await call(db, '/api/public')).data.total, 0);
    assert.equal((await call(db, `/api/records/${site.number}`)).status, 404);
    const numbers = (await call(db, '/api/numbers?group=0&page=2')).data;
    assert.deepEqual(numbers.numbers[23], { number: site.number, available: false });
    assert.equal(numbers.availableTotal, 999);
  });
  await t.test('号码域名全局唯一，外人不能提交删除批准或驳回', async () => {
    for (const body of [
      { number: site.number, url: 'other.example.com' },
      { number: '20270124', url: 'http://NOTES.example.com/different' },
    ]) assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: other.cookie,
      body: { name: '重复申请', webmasterName: '其他站长', ...body } })).status, 409);
    for (const [path, method, body, status] of [
      [`/api/sites/${site.id}/submit`, 'POST', undefined, 404],
      [`/api/sites/${site.id}`, 'DELETE', undefined, 404],
      [`/api/admin/sites/${site.id}/approve`, 'POST', { confirmed: true }, 403],
      [`/api/admin/sites/${site.id}/reject`, 'POST', { reason: '越权' }, 403],
    ]) assert.equal((await call(db, path, { method, cookie: other.cookie, body })).status, status);
  });
  await t.test('未提交申请不能批准或驳回', async () => {
    for (const [action, body] of [['approve', { confirmed: true }], ['reject', { reason: '未挂代码' }]]) {
      assert.equal((await call(db, `/api/admin/sites/${site.id}/${action}`, { method: 'POST', cookie: admin.cookie, body })).status, 409);
    }
    assert.equal((await db.prepare('SELECT status FROM sites WHERE id=?').bind(site.id).first()).status, 'pending');
  });
  await t.test('手动提交仅接受空正文或空对象，重复提交失败', async () => {
    assert.equal((await call(db, `/api/sites/${site.id}/submit`, { method: 'POST', cookie: owner.cookie, body: { status: 'approved' } })).status, 400);
    site = await submit(db, owner.cookie, site.id);
    assert.ok(site.submittedAt);
    assert.equal(site.status, 'pending');
    assert.equal((await call(db, `/api/sites/${site.id}/submit`, { method: 'POST', cookie: owner.cookie, body: {} })).status, 409);
    const list = (await call(db, '/api/admin/sites', { cookie: admin.cookie })).data.sites;
    assert.deepEqual(list, [{ ...site, email: 'owner@example.com' }]);
  });
  await t.test('confirmed 缺失、false、字符串、数字及额外字段都不能批准', async () => {
    for (const body of [undefined, {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 }, { confirmed: true, unexpected: true }]) {
      assert.equal((await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: admin.cookie, body })).status, 400);
    }
    assert.equal((await call(db, '/api/public')).data.total, 0);
  });
  await t.test('人工确认批准后公开字段和记录查询严格白名单且持久记录审核人', async () => {
    const reviewed = await approve(db, admin.cookie, site.id);
    assert.equal(reviewed.status, 'approved'); assert.ok(reviewed.approvedAt);
    const list = (await call(db, '/api/public?search=20270123&page=1')).data;
    assert.equal(list.total, 1); assert.equal(list.stats.approved, 1);
    const publicRow = list.sites[0];
    assert.deepEqual(Object.keys(publicRow).sort(), ['approvedAt','description','domain','id','name','number','url','webmasterName'].sort());
    assert.deepEqual((await call(db, `/api/records/${site.number}`)).data, { site: publicRow });
    assert.equal(JSON.stringify(list).includes('owner@example.com'), false);
    const stored = await db.prepare('SELECT reviewed_at, reviewed_by FROM sites WHERE id=?').bind(site.id).first();
    assert.equal(stored.reviewed_by, admin.data.user.id); assert.equal(stored.reviewed_at, reviewed.approvedAt);
    assert.equal((await call(db, `/api/sites/${site.id}`, { method: 'DELETE', cookie: owner.cookie })).status, 409);
    assert.equal((await call(db, `/api/sites/${site.id}/submit`, { method: 'POST', cookie: owner.cookie })).status, 409);
    assert.equal((await call(db, `/api/admin/sites/${site.id}/approve`, { method: 'POST', cookie: admin.cookie, body: { confirmed: true } })).status, 409);
    for (const query of ['notes', '测试小站', '数据库', '星屿站长']) {
      assert.equal((await call(db, '/api/public?search=' + encodeURIComponent(query))).data.total, 1);
    }
    for (const query of ["' OR 1=1 --", '%', '_', '不存在']) {
      const result = (await call(db, '/api/public?search=' + encodeURIComponent(query))).data;
      assert.equal(result.total, 0); assert.equal(result.stats.approved, 1);
    }
    assert.deepEqual((await call(db, '/api/public?page=2')).data.sites, []);
  });
  await t.test('驳回理由必填，重提交清空驳回和审核字段并可再获批准', async () => {
    let rejected = await createSite(db, owner.cookie, 'rejected.example.com');
    rejected = await submit(db, owner.cookie, rejected.id);
    for (const body of [{}, { reason: '' }, { reason: ' ' }, { reason: null }]) {
      assert.equal((await call(db, `/api/admin/sites/${rejected.id}/reject`, { method: 'POST', cookie: admin.cookie, body })).status, 400);
    }
    const result = await call(db, `/api/admin/sites/${rejected.id}/reject`, { method: 'POST', cookie: admin.cookie, body: { reason: '未发现悬挂代码' } });
    assert.equal(result.status, 200); assert.equal(result.data.site.status, 'rejected');
    assert.equal(result.data.site.rejectionReason, '未发现悬挂代码');
    assert.equal((await call(db, `/api/records/${rejected.number}`)).status, 404);
    assert.equal((await call(db, '/api/admin/sites?status=rejected', { cookie: admin.cookie })).data.sites.length, 1);
    const resubmitted = await submit(db, owner.cookie, rejected.id);
    assert.equal(resubmitted.status, 'pending'); assert.ok(resubmitted.submittedAt);
    assert.equal(resubmitted.rejectionReason, null); assert.equal(resubmitted.approvedAt, null);
    assert.deepEqual(await db.prepare('SELECT reviewed_at, reviewed_by FROM sites WHERE id=?').bind(rejected.id).first(), { reviewed_at: null, reviewed_by: null });
    await approve(db, admin.cookie, rejected.id);
  });
  await t.test('自己的 pending 和 rejected 可删除并释放号码域名', async () => {
    for (const rejected of [false, true]) {
      const removable = await createSite(db, owner.cookie, 'release.example.com', { number: '20279999' });
      if (rejected) {
        await submit(db, owner.cookie, removable.id);
        assert.equal((await call(db, `/api/admin/sites/${removable.id}/reject`, { method: 'POST', cookie: admin.cookie, body: { reason: '重做' } })).status, 200);
      }
      assert.equal((await call(db, '/api/numbers?group=9&page=10')).data.availableTotal, 999);
      assert.deepEqual((await call(db, `/api/sites/${removable.id}`, { method: 'DELETE', cookie: owner.cookie })).data, { ok: true });
      const available = (await call(db, '/api/numbers?group=9&page=10')).data;
      assert.equal(available.availableTotal, 1000); assert.equal(available.numbers[99].available, true);
    }
    assert.equal((await call(db, '/api/admin/sites?status=all', { cookie: admin.cookie })).data.sites.length, 2);
  });
});

test('号码范围、分组及每页100条分页', async () => {
  const db = database();
  try {
    for (let group = 0; group < 10; group++) {
      for (const page of [1, 10]) {
        const result = await call(db, `/api/numbers?group=${group}&page=${page}`);
        assert.equal(result.status, 200);
        assert.deepEqual(Object.keys(result.data).sort(), ['availableTotal','group','numbers','page','pages','total'].sort());
        assert.equal(result.data.group, group); assert.equal(result.data.page, page);
        assert.equal(result.data.pages, 10); assert.equal(result.data.total, 1000);
        assert.equal(result.data.availableTotal, 1000); assert.equal(result.data.numbers.length, 100);
        assert.equal(result.data.numbers[0].number, String(20270000 + group * 1000 + (page - 1) * 100));
        assert.equal(result.data.numbers[99].number, String(20270099 + group * 1000 + (page - 1) * 100));
        assert.ok(result.data.numbers.every(item => item.available === true));
      }
    }
    for (const query of ['group=10','group=-1','group=00','group=','page=0','page=11','page=1.5','page=01','page=','group=0&group=1','page=1&page=2','other=x']) {
      assert.equal((await call(db, '/api/numbers?' + query)).status, 400, query);
    }
    const owner = await register(db);
    for (const number of ['20269999','20280000','2027000','202700000','2027abcd','２０２７００００',20270000,null]) {
      assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: owner.cookie, body: { number, url: 'range.example.com', name: '名称', webmasterName: '站长' } })).status, 400);
    }
    for (const path of ['/api/records/20270000','/api/records/20280000','/api/records/1','/api/sites/1/verify']) {
      assert.equal((await call(db, path)).status, 404);
    }
  } finally { db.close(); }
});

test('真实SQLite并发选号及域名占用冲突只有一个成功者', async () => {
  const db = database();
  try {
    const owner = await register(db);
    const apply = (number, url) => call(db, '/api/sites', { method: 'POST', cookie: owner.cookie,
      body: { number, url, name: '并发申请', webmasterName: '站长' } });
    const numberRace = await Promise.all(Array.from({ length: 5 }, (_, i) => apply('20275555', `race${i}.example.com`)));
    assert.deepEqual(numberRace.map(x => x.status).sort(), [201,409,409,409,409]);
    const domainRace = await Promise.all(Array.from({ length: 5 }, (_, i) => apply(String(20275600 + i), 'https://global.example.com/' + i)));
    assert.deepEqual(domainRace.map(x => x.status).sort(), [201,409,409,409,409]);
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM sites').first()).c, 2);
    assert.equal((await call(db, '/api/numbers?group=5&page=6')).data.availableTotal, 998);
    assert.equal((await call(db, '/api/public')).data.total, 0);
  } finally { db.close(); }
});

test('网址、字段、同源写保护和JSON严格校验', async (t) => {
  const db = database(); t.after(() => db.close());
  const owner = await register(db);
  const valid = { number: '20270000', url: 'valid.example.com', name: '有效网站', webmasterName: '站长', description: '' };
  await t.test('公共http/https可保留路径，无协议补https和国际域名规范化', async () => {
    assert.deepEqual(normalizeWebsiteURL('  BLOG.Example.COM/path?q=1  '), { domain: 'blog.example.com', url: 'https://blog.example.com/path?q=1' });
    assert.deepEqual(normalizeWebsiteURL('http://example.com:8080/check'), { domain: 'example.com', url: 'http://example.com:8080/check' });
    assert.equal(normalizeWebsiteURL('https://例子.com/').domain, 'xn--fsqu00a.com');
    assert.equal(normalizeDomain('my-site.example.co.uk'), 'my-site.example.co.uk');
    const site = await createSite(db, owner.cookie, 'http://normal.example.com/check');
    assert.equal(site.url, 'http://normal.example.com/check');
  });
  await t.test('拒绝IP、本地、其他协议、用户名密码及恶意网址而不fetch', async () => {
    const original = globalThis.fetch; let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('Must not fetch'); };
    try {
      for (const url of ['localhost','http://server.local','server.internal','host.invalid','host.test','host.onion',
        '127.0.0.1','https://192.168.1.1/path','10.0.0.1','http://169.254.169.254','0x7f000001','2130706433','127.1','http://[::1]',
        'ftp://example.com','file:///etc/passwd','javascript:alert(1)','data:text/html,hi','//example.com',
        'https://user:pass@example.com','https://user@example.com','user@example.com','https:example.com',
        'https://example.com./','a..example.com','-bad.example.com','bad-.example.com','_bad.example.com',
        'example.com\\evil','example.com\u0000','https://exa mple.com','https://example.com/\npath',
        'a'.repeat(64) + '.example.com', null, 123, ['example.com']]) {
        assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: owner.cookie, body: { ...valid, url } })).status, 400, JSON.stringify(url));
      }
      const site = await createSite(db, owner.cookie, 'manual.example.com');
      await submit(db, owner.cookie, site.id); await approve(db, owner.cookie, site.id);
      assert.equal(calls, 0);
    } finally { globalThis.fetch = original; }
  });
  await t.test('禁止额外字段、HTML、控制字符和非法网站站长名称', async () => {
    for (const bad of [{ name: '' },{ name: 'n'.repeat(81) },{ name: null },{ name: '<img>' },{ name: 'hidden\u202evalue' },
      { webmasterName: '' },{ webmasterName: 'n'.repeat(41) },{ webmasterName: null },{ webmasterName: '<script>' },
      { description: 'd'.repeat(281) },{ description: null },{ description: '<img src=x>' },{ user_id: 1 },
      { status: 'approved' },{ approvedAt: 'now' },{ submittedAt: 'now' },{ domain: 'extra.example.com' },{ verification_token: 'x' },{ id: 1 }]) {
      assert.equal((await call(db, '/api/sites', { method: 'POST', cookie: owner.cookie, body: { ...valid, ...bad } })).status, 400);
    }
    const multiline = await createSite(db, owner.cookie, 'multiline.example.com', { body: { ...valid, number: '20270002', url: 'multiline.example.com', description: '第一行\n第二行' } });
    assert.equal(multiline.description, '第一行\n第二行');
  });
  await t.test('所有写请求必须显式同源，包括登录登出', async () => {
    for (const origin of [null, 'https://evil.example.com']) {
      for (const [path, body] of [['/api/register', { email: 'csrf@example.com', name: '注册昵称', password: PASSWORD }],
        ['/api/login', { email: 'owner@example.com', password: PASSWORD }], ['/api/logout', undefined], ['/api/sites', valid]]) {
        assert.equal((await call(db, path, { method: 'POST', cookie: owner.cookie, origin, body })).status, 403);
      }
    }
    assert.equal((await call(db, '/api/logout', { method: 'POST', cookie: owner.cookie, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await call(db, '/api/me', { cookie: owner.cookie })).data.user.id, owner.data.user.id);
  });
  await t.test('注册严格字段类型白名单和最短密码', async () => {
    const good = { email: 'newuser@example.com', name: '有效昵称', password: PASSWORD };
    for (const bad of [{ email: 'a@b' },{ email: 'a..b@example.com' },{ email: 'user@localhost' },{ email: 'user@192.168.1.1' },
      { email: 1234 },{ password: '123456789' },{ password: 'x'.repeat(129) },{ password: ['1234567890'] },{ password: 'password\u0000bad' },
      { name: '字' },{ name: 'n'.repeat(41) },{ name: '<script>bad</script>' },{ isAdmin: true },{ is_admin: 1 },{ id: 1 }]) {
      assert.equal((await call(db, '/api/register', { method: 'POST', body: { ...good, ...bad } })).status, 400);
    }
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM users').first()).c, 1);
  });
  await t.test('JSON体积内容类型未知字段方法及重复查询参数都返回error', async () => {
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{broken', headers: { 'Content-Type': 'application/json' } })).status, 400);
    for (const body of [null, [], 'text', 123]) assert.equal((await call(db, '/api/login', { method: 'POST', body })).status, 400);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: 'x'.repeat(8193), headers: { 'Content-Type': 'application/json' } })).status, 413);
    assert.equal((await call(db, '/api/logout', { method: 'POST', cookie: owner.cookie, body: { unexpected: true } })).status, 400);
    assert.equal((await call(db, '/api/login', { method: 'POST', raw: '{"__proto__":{"isAdmin":true}}', headers: { 'Content-Type': 'application/json' } })).status, 400);
    for (const query of ['page=0','page=-1','page=1.2','page=1000000','page=','page=1&page=2','search=a&search=b','unknown=x','search='+'x'.repeat(121)]) {
      assert.equal((await call(db, '/api/public?' + query)).status, 400, query);
    }
    for (const query of ['status=unknown','status=pending&status=all','extra=1']) {
      assert.equal((await call(db, '/api/admin/sites?' + query, { cookie: owner.cookie })).status, 400, query);
    }
    const wrong = await call(db, '/api/me', { method: 'POST' });
    assert.equal(wrong.status, 405); assert.equal(wrong.headers.get('Allow'), 'GET');
    assert.equal((await call(db, '/api/not-real')).status, 404);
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

// Real SQLite migration safety tests are appended below.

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

test('D1模拟迁移记录幂等、外键和batch原子性及新批准约束', async () => {
  const db = database();
  try {
    const owner = await register(db, 'constraints@example.com', '约束测试用户');
    const site = await createSite(db, owner.cookie, 'constraints.example.com');
    db.migrate(); db.migrate();
    assert.deepEqual((await db.prepare('SELECT name FROM d1_migrations ORDER BY name').all()).results,
      [{ name: '0001.sql' }, { name: '0002.sql' }]);
    assert.deepEqual((await call(db, '/api/mine', { cookie: owner.cookie })).data.sites, [site]);
    await assert.rejects(db.prepare("UPDATE sites SET status='approved', approved_at='now' WHERE id=?").bind(site.id).run(), /CHECK constraint failed/);
    await assert.rejects(db.prepare("UPDATE sites SET status='rejected', rejection_reason='bad' WHERE id=?").bind(site.id).run(), /CHECK constraint failed/);
    await assert.rejects(db.batch([
      db.prepare("UPDATE users SET name='改变昵称' WHERE id=?").bind(owner.data.user.id),
      db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').bind('a'.repeat(64),999,'now',1),
    ]), /FOREIGN KEY constraint failed/);
    assert.equal((await db.prepare('SELECT name FROM users WHERE id=?').bind(owner.data.user.id).first()).name, '约束测试用户');
    await submit(db, owner.cookie, site.id);
    await approve(db, owner.cookie, site.id);
    const columns = (await db.prepare('PRAGMA table_info(sites)').all()).results.map(row => row.name);
    for (const removed of ['verification_token','verified_at']) assert.equal(columns.includes(removed), false);
    await db.prepare('DELETE FROM users WHERE id=?').bind(owner.data.user.id).run();
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM sites').first()).c, 0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS c FROM sessions').first()).c, 0);
  } finally { db.close(); }
});

async function legacySite(db, userId, id, status = 'pending') {
  const createdAt = '2026-12-01T00:00:00.000Z';
  const approvedAt = status === 'approved' ? '2026-12-02T00:00:00.000Z' : null;
  await db.prepare(`INSERT INTO sites(id,user_id,domain,name,description,status,verification_token,
    created_at,verified_at,approved_at,rejection_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id,userId,`legacy${id}.example.com`,`旧站${id}`,'迁移保留的介绍',status,`legacy-token-${id}`,
      createdAt,status === 'approved' ? createdAt : null,approvedAt,status === 'rejected' ? '旧驳回原因' : null).run();
}

test('旧数据库无损迁移所有状态，编号边界和会话不变且无DNS依赖', async () => {
  const db = new D1Mock().migrate('0001.sql');
  try {
    const admin = await register(db, 'legacy-admin@example.com', '旧管理员');
    const owner = await register(db, 'legacy-owner@example.com', '旧用户昵称');
    for (const [id,status] of [[1,'pending'],[2,'approved'],[10000,'rejected']]) await legacySite(db,owner.data.user.id,id,status);
    const users = (await db.prepare('SELECT * FROM users ORDER BY id').all()).results;
    const sessions = (await db.prepare('SELECT * FROM sessions ORDER BY token_hash').all()).results;
    const legacy = (await db.prepare('SELECT * FROM sites ORDER BY id').all()).results;
    db.migrate();
    assert.deepEqual((await db.prepare('SELECT * FROM users ORDER BY id').all()).results, users);
    assert.deepEqual((await db.prepare('SELECT * FROM sessions ORDER BY token_hash').all()).results, sessions);
    assert.equal((await call(db,'/api/me',{ cookie: owner.cookie })).data.user.name,'旧用户昵称');
    const sites = (await db.prepare('SELECT * FROM sites ORDER BY id').all()).results;
    assert.equal(sites.length, legacy.length);
    assert.deepEqual(sites.map(site => site.number),['20270000','20270001','20279999']);
    for (let i=0;i<sites.length;i++) {
      const site=sites[i], previous=legacy[i];
      for (const field of ['id','user_id','domain','name','description','status','created_at','approved_at','rejection_reason']) {
        assert.equal(site[field],previous[field],field);
      }
      assert.equal(site.webmaster_name,'旧用户昵称');
      assert.equal(site.url,`https://${previous.domain}/`);
      assert.equal(site.submitted_at,previous.created_at);
    }
    assert.deepEqual((await call(db,'/api/admin/sites?status=pending',{ cookie: admin.cookie })).data.sites.map(site => site.number),['20270000']);
    const list = (await call(db,'/api/public')).data;
    assert.equal(list.total,1); assert.equal(list.sites[0].number,'20270001');
    const snapshot = (await db.prepare('SELECT * FROM sites ORDER BY id').all()).results;
    db.migrate();
    assert.deepEqual((await db.prepare('SELECT * FROM sites ORDER BY id').all()).results,snapshot);
    await approve(db,admin.cookie,1);
    await submit(db,owner.cookie,10000);
    await approve(db,admin.cookie,10000);
    assert.equal((await call(db,'/api/public')).data.total,3);
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
  } finally { db.close(); }
});

test('旧编号越界使0002整个事务失败，保留旧数据并可修复后重跑', async () => {
  for (const badId of [0,10001,100000]) {
    const db = new D1Mock().migrate('0001.sql');
    try {
      const owner = await register(db,`invalid${badId}@example.com`,'旧数据用户');
      await legacySite(db,owner.data.user.id,1);
      await legacySite(db,owner.data.user.id,badId);
      const before = (await db.prepare('SELECT * FROM sites ORDER BY id').all()).results;
      const sessions = (await db.prepare('SELECT * FROM sessions').all()).results;
      assert.throws(() => db.migrate(),/CHECK constraint failed/);
      assert.deepEqual((await db.prepare('SELECT * FROM sites ORDER BY id').all()).results,before);
      assert.deepEqual((await db.prepare('SELECT * FROM sessions').all()).results,sessions);
      assert.deepEqual((await db.prepare('SELECT name FROM d1_migrations').all()).results,[{ name:'0001.sql' }]);
      assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='sites_v2'").first(),null);
      assert.equal((await call(db,'/api/me',{ cookie: owner.cookie })).data.user.id,owner.data.user.id);
      await db.prepare('UPDATE sites SET id=2 WHERE id=?').bind(badId).run();
      db.migrate();
      assert.deepEqual((await db.prepare('SELECT number FROM sites ORDER BY id').all()).results,[{ number:'20270000' },{ number:'20270001' }]);
    } finally { db.close(); }
  }
});
