// Cloudflare Pages Functions. No dependencies; DB must be a D1 binding.
const COOKIE = '__Host-xingyu_session';
const SESSION_SECONDS = 14 * 24 * 60 * 60;
// Cloudflare WebCrypto supports at most 100,000 PBKDF2 iterations.
const PBKDF2_ITERATIONS = 100000;
const PAGE_SIZE = 12;
const MAX_BODY_BYTES = 8192;
const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const encoder = new TextEncoder();
const nowISO = () => new Date().toISOString();
const nowSeconds = () => Math.floor(Date.now() / 1000);

class ApiError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      ...headers,
    },
  });
}

function method(request, allowed) {
  if (request.method !== allowed) {
    throw new ApiError(405, '此接口不支持该请求方法。', { Allow: allowed });
  }
}

function requireOrigin(request, url) {
  // All writes, including login and logout, require an explicit same-origin header.
  const origin = request.headers.get('Origin');
  if (!origin || origin !== url.origin) {
    throw new ApiError(403, '写入请求必须来自本站同源页面。');
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new ApiError(403, '不允许跨站写入请求。');
  }
}

export async function onRequest(context) {
  try {
    const { request, env } = context;
    const url = new URL(request.url);
    if (!env?.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') {
      throw new ApiError(503, '数据库尚未配置：请绑定名为 DB 的 Cloudflare D1 数据库并执行迁移。');
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) requireOrigin(request, url);
    const db = env.DB;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let cachedUser;
    const currentUser = async () => {
      if (cachedUser === undefined) cachedUser = await sessionUser(db, request);
      return cachedUser;
    };
    const requireUser = async () => {
      const user = await currentUser();
      if (!user) throw new ApiError(401, '请先登录。');
      return user;
    };
    const requireAdmin = async () => {
      const user = await requireUser();
      if (!user.isAdmin) throw new ApiError(403, '只有管理员可以执行此操作。');
      return user;
    };

    if (path === '/api/me') {
      method(request, 'GET');
      return json({ user: await currentUser() });
    }
    if (path === '/api/register') {
      method(request, 'POST');
      const body = await readJson(request, ['email', 'password', 'name']);
      const email = validateEmail(body.email);
      const name = plainText(body.name, '昵称', 2, 40);
      const password = validatePassword(body.password);
      const salt = randomHex(16);
      const passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
      const token = randomHex(32);
      const tokenHash = await sha256(token);
      const timestamp = nowISO();
      try {
        // Decide the first-user role inside the INSERT, never from a separate count.
        // D1 serializes writers and this batch is atomic: concurrent registrations
        // cannot both bootstrap admins, and a failed session insert rolls back the user.
        await db.batch([
          db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowSeconds()),
          db.prepare(`INSERT INTO users (email, name, password_hash, password_salt, password_iterations, is_admin, created_at)
            SELECT ?, ?, ?, ?, ?, CASE WHEN NOT EXISTS (SELECT 1 FROM users) THEN 1 ELSE 0 END, ?`)
            .bind(email, name, passwordHash, salt, PBKDF2_ITERATIONS, timestamp),
          db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
            SELECT ?, id, ?, ? FROM users WHERE email = ?`).bind(tokenHash, timestamp, nowSeconds() + SESSION_SECONDS, email),
        ]);
      } catch (error) {
        if (isUnique(error, 'users.email')) throw new ApiError(409, '此邮箱已注册，请直接登录。');
        throw error;
      }
      const row = await db.prepare('SELECT id, email, name, is_admin FROM users WHERE email = ?').bind(email).first();
      return json({ user: userView(row) }, 201, { 'Set-Cookie': sessionCookie(token, request) });
    }
    if (path === '/api/login') {
      method(request, 'POST');
      const body = await readJson(request, ['email', 'password']);
      const email = validateEmail(body.email);
      const password = validatePassword(body.password);
      const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
      // Do comparable work for unknown accounts; never distinguish wrong email/password.
      const candidate = await hashPassword(password, row?.password_salt || '00'.repeat(16), row?.password_iterations || PBKDF2_ITERATIONS);
      if (!row || !constantTimeEqual(candidate, row.password_hash)) {
        throw new ApiError(401, '邮箱或密码不正确。');
      }
      const token = randomHex(32);
      const tokenHash = await sha256(token);
      const oldToken = readSessionToken(request);
      const statements = [db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(nowSeconds())];
      if (oldToken) statements.push(db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(oldToken)));
      statements.push(db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .bind(tokenHash, row.id, nowISO(), nowSeconds() + SESSION_SECONDS));
      await db.batch(statements);
      return json({ user: userView(row) }, 200, { 'Set-Cookie': sessionCookie(token, request) });
    }
    if (path === '/api/logout') {
      method(request, 'POST');
      await readJson(request, [], true);
      const token = readSessionToken(request);
      if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
      return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', request, true) });
    }
    if (path === '/api/public') {
      method(request, 'GET');
      return json(await listPublic(db, url));
    }
    if (path === '/api/mine') {
      method(request, 'GET');
      const user = await requireUser();
      const result = await db.prepare('SELECT * FROM sites WHERE user_id = ? ORDER BY id DESC').bind(user.id).all();
      return json({ sites: result.results.map(ownerSite) });
    }
    if (path === '/api/sites') {
      method(request, 'POST');
      const user = await requireUser();
      const body = await readJson(request, ['domain', 'name', 'description']);
      const domain = normalizeDomain(body.domain);
      const name = plainText(body.name, '网站名称', 1, 80);
      const description = plainText(body.description === undefined ? '' : body.description, '网站介绍', 0, 280, true);
      let result;
      try {
        result = await db.prepare(`INSERT INTO sites (user_id, domain, name, description, verification_token, created_at)
          VALUES (?, ?, ?, ?, ?, ?)`).bind(user.id, domain, name, description, randomHex(32), nowISO()).run();
      } catch (error) {
        if (isUnique(error, 'sites.domain')) throw new ApiError(409, '此域名已有申请或备案，请勿重复提交。');
        throw error;
      }
      const row = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(result.meta.last_row_id, user.id).first();
      return json({ site: ownerSite(row) }, 201);
    }
    let match = /^\/api\/sites\/([1-9]\d{0,14})(\/verify)?$/.exec(path);
    if (match) {
      method(request, match[2] ? 'POST' : 'DELETE');
      const user = await requireUser();
      const id = parseId(match[1]);
      const site = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(id, user.id).first();
      // A foreign owner's site is indistinguishable from a nonexistent site.
      if (!site) throw new ApiError(404, '申请不存在或不属于当前账号。');
      if (!match[2]) {
        if (!['pending', 'rejected'].includes(site.status)) throw new ApiError(409, '只能删除待审核或被驳回的申请。');
        const result = await db.prepare("DELETE FROM sites WHERE id = ? AND user_id = ? AND status IN ('pending', 'rejected')")
          .bind(id, user.id).run();
        if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
        return json({ ok: true });
      }
      await readJson(request, [], true);
      if (site.status !== 'pending') throw new ApiError(409, '只有待审核的申请可以进行 DNS 验证。');
      if (site.verified_at) return json({ site: ownerSite(site) });
      await verifyDNS(site.domain, site.verification_token);
      const result = await db.prepare("UPDATE sites SET verified_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'")
        .bind(nowISO(), id, user.id).run();
      if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
      const updated = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(id, user.id).first();
      if (!updated) throw new ApiError(409, '申请已被删除。');
      return json({ site: ownerSite(updated) });
    }
    if (path === '/api/admin/sites') {
      method(request, 'GET');
      await requireAdmin();
      validateQuery(url, ['status']);
      const status = url.searchParams.get('status') || 'pending';
      if (!['pending', 'approved', 'rejected', 'all'].includes(status)) throw new ApiError(400, '审核状态参数不正确。');
      const sql = `SELECT s.*, u.email FROM sites s JOIN users u ON u.id = s.user_id
        ${status === 'all' ? '' : 'WHERE s.status = ?'} ORDER BY s.id DESC`;
      const statement = db.prepare(sql);
      const result = await (status === 'all' ? statement : statement.bind(status)).all();
      return json({ sites: result.results.map(adminSite) });
    }
    match = /^\/api\/admin\/sites\/([1-9]\d{0,14})\/(approve|reject)$/.exec(path);
    if (match) {
      method(request, 'POST');
      await requireAdmin();
      const id = parseId(match[1]);
      const action = match[2];
      const body = await readJson(request, action === 'reject' ? ['reason'] : [], action === 'approve');
      const reason = action === 'reject' ? plainText(body.reason, '驳回原因', 1, 500, true) : null;
      const site = await db.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first();
      if (!site) throw new ApiError(404, '申请不存在。');
      if (site.status !== 'pending') throw new ApiError(409, '只能审核待审核的申请。');
      if (action === 'approve' && !site.verified_at) throw new ApiError(409, '必须先完成 DNS TXT 所有权验证才能批准。');
      const result = action === 'approve'
        ? await db.prepare("UPDATE sites SET status = 'approved', approved_at = ?, rejection_reason = NULL WHERE id = ? AND status = 'pending' AND verified_at IS NOT NULL")
          .bind(nowISO(), id).run()
        : await db.prepare("UPDATE sites SET status = 'rejected', approved_at = NULL, rejection_reason = ? WHERE id = ? AND status = 'pending'")
          .bind(reason, id).run();
      if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
      const updated = await db.prepare('SELECT s.*, u.email FROM sites s JOIN users u ON u.id = s.user_id WHERE s.id = ?').bind(id).first();
      if (!updated) throw new ApiError(409, '申请已被删除。');
      return json({ site: adminSite(updated) });
    }
    throw new ApiError(404, '接口不存在。');
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status, error.headers);
    // Never expose SQL, passwords, session values or internal exception details.
    return json({ error: '服务暂时不可用，请确认 D1 已执行迁移后稍后重试。' }, 500);
  }
}

function userView(row) {
  return { id: row.id, email: row.email, name: row.name, isAdmin: row.is_admin === 1 };
}

const numberFor = (id) => `星屿备 ${String(id).padStart(6, '0')} 号`;
const verificationHost = (domain) => `_xingyu-icp.${domain}`;
const verificationValue = (token) => `xingyu-verification=${token}`;

function publicSite(row) {
  return { id: row.id, number: numberFor(row.id), domain: row.domain, name: row.name,
    description: row.description, approvedAt: row.approved_at };
}

function ownerSite(row) {
  return { id: row.id, number: numberFor(row.id), domain: row.domain, name: row.name,
    description: row.description, status: row.status, verificationHost: verificationHost(row.domain),
    verificationValue: verificationValue(row.verification_token), createdAt: row.created_at,
    verifiedAt: row.verified_at, rejectionReason: row.rejection_reason };
}

function adminSite(row) {
  return { id: row.id, number: numberFor(row.id), domain: row.domain, name: row.name,
    description: row.description, status: row.status, createdAt: row.created_at,
    verifiedAt: row.verified_at, email: row.email };
}

function parseId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, '申请编号不正确。');
  return id;
}

function validateQuery(url, keys) {
  for (const key of url.searchParams.keys()) {
    if (!keys.includes(key) || url.searchParams.getAll(key).length > 1) {
      throw new ApiError(400, '查询参数不正确或重复。');
    }
  }
}

async function listPublic(db, url) {
  validateQuery(url, ['search', 'page']);
  const search = plainText(url.searchParams.get('search') || '', '搜索内容', 0, 120);
  const rawPage = url.searchParams.get('page') || '1';
  if (!/^[1-9]\d{0,5}$/.test(rawPage)) throw new ApiError(400, '页码必须是 1 至 999999 的整数。');
  const page = Number(rawPage);
  const where = `status = 'approved' AND (? = '' OR instr(lower(domain), ?) > 0 OR instr(lower(name), ?) > 0
    OR instr(lower(description), ?) > 0 OR instr('星屿备 ' || printf('%06d', id) || ' 号', ?) > 0)`;
  const args = [search, search.toLowerCase(), search.toLowerCase(), search.toLowerCase(), search];
  // A D1 batch gives the list/count/statistics one transactional snapshot.
  const results = await db.batch([
    db.prepare(`SELECT id, domain, name, description, approved_at FROM sites WHERE ${where}
      ORDER BY approved_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE),
    db.prepare(`SELECT COUNT(*) AS total FROM sites WHERE ${where}`).bind(...args),
    db.prepare("SELECT COUNT(*) AS approved FROM sites WHERE status = 'approved'"),
  ]);
  const total = results[1].results[0].total;
  return { sites: results[0].results.map(publicSite), total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    stats: { approved: results[2].results[0].approved } };
}

async function readJson(request, allowed, optional = false) {
  const contentType = request.headers.get('Content-Type') || '';
  if (request.body === null && optional) return {};
  if (!/^application\/json(?:\s*;.*)?$/i.test(contentType)) throw new ApiError(415, '请使用 application/json 提交数据。');
  const length = request.headers.get('Content-Length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    throw new ApiError(413, '提交内容过大。');
  }
  let text = '';
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BODY_BYTES) {
          await reader.cancel();
          throw new ApiError(413, '提交内容过大。');
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, '提交内容必须是有效 UTF-8 JSON。');
    } finally {
      reader.releaseLock();
    }
  }
  if (!text && optional) return {};
  let body;
  try { body = JSON.parse(text); } catch { throw new ApiError(400, '提交内容不是有效 JSON。'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, '提交内容必须是 JSON 对象。');
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new ApiError(400, '提交内容包含不支持的字段。');
  return body;
}

function plainText(value, label, min, max, multiline = false) {
  if (typeof value !== 'string') throw new ApiError(400, `${label}必须是文字。`);
  const text = value.normalize('NFC').trim();
  const length = Array.from(text).length;
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/ : /[\u0000-\u001f\u007f-\u009f]/;
  if (length < min || length > max || controls.test(text) || /[<>\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(text)) {
    throw new ApiError(400, `${label}需为 ${min} 至 ${max} 个字符，且不能含 HTML、控制字符或隐藏方向符号。`);
  }
  return text;
}

function validateEmail(value) {
  const email = plainText(value, '邮箱', 5, 254).toLowerCase();
  const match = /^([a-z0-9.!#$%&'*+\/=?^_`{|}~-]+)@([a-z0-9.-]+)$/.exec(email);
  if (!match || match[1].length > 64 || match[1].startsWith('.') || match[1].endsWith('.') || match[1].includes('..')) {
    throw new ApiError(400, '请输入有效邮箱地址。');
  }
  try { normalizeDomain(match[2]); } catch { throw new ApiError(400, '请输入使用有效公共域名的邮箱地址。'); }
  return email;
}

function validatePassword(value) {
  if (typeof value !== 'string' || Array.from(value).length < 10 || Array.from(value).length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new ApiError(400, '密码需为 10 至 128 个字符，不能含控制字符。');
  }
  // Passwords are intentionally not trimmed, lowercased or Unicode-normalized.
  return value;
}

export function normalizeDomain(value) {
  if (typeof value !== 'string') throw new ApiError(400, '域名必须是文字。');
  const input = value.trim().normalize('NFC').toLowerCase();
  if (input.length > 253 || !/^[\p{L}\p{N}\p{M}.-]+$/u.test(input) || !input.includes('.') || input.endsWith('.')) {
    throw new ApiError(400, '请填写完整公共域名或子域名，不含协议、路径、端口或尾部句点。');
  }
  let domain;
  try { domain = new URL(`https://${input}`).hostname; } catch { throw new ApiError(400, '域名格式不正确。'); }
  const labels = domain.split('.');
  const tld = labels.at(-1);
  const reserved = new Set(['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'example', 'onion', 'arpa', 'alt']);
  if (domain.length + '_xingyu-icp.'.length > 253 || labels.length < 2
      || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)
      || reserved.has(tld)) {
    throw new ApiError(400, '仅接受有效公共域名或子域名（不接受 IP、本地域名或过长域名）。');
  }
  return domain;
}

function randomHex(bytes) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}
function hex(bytes) { return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''); }
function unhex(value) { return Uint8Array.from(value.match(/.{2}/g), (byte) => parseInt(byte, 16)); }
async function sha256(value) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))); }
async function hashPassword(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const result = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unhex(salt), iterations, hash: 'SHA-256' }, key, 256);
  return hex(new Uint8Array(result));
}
function constantTimeEqual(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function isUnique(error, column) {
  return String(error?.message || error).includes(`UNIQUE constraint failed: ${column}`);
}
function readSessionToken(request) {
  const cookie = request.headers.get('Cookie') || '';
  // The non-prefixed cookie is only used for loopback HTTP development.
  const cookieName = cookieSettings(request).name;
  const tokens = cookie.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`));
  if (tokens.length !== 1) return null;
  const value = tokens[0].slice(cookieName.length + 1);
  return /^[0-9a-f]{64}$/.test(value) ? value : null;
}
function cookieSettings(request) {
  const url = new URL(request.url);
  const localHTTP = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return { name: localHTTP ? 'xingyu_session' : COOKIE, secure: !localHTTP };
}
function sessionCookie(token, request, clear = false) {
  const { name, secure } = cookieSettings(request);
  return `${name}=${token}; Path=/; HttpOnly${secure ? '; Secure' : ''}; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_SECONDS}${clear ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : ''}`;
}
async function sessionUser(db, request) {
  const token = readSessionToken(request);
  if (!token) return null;
  const row = await db.prepare(`SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).bind(await sha256(token), nowSeconds()).first();
  return row ? userView(row) : null;
}

// DNS TXT RDATA is one or more quoted character-strings, not multiple records.
// Join segments within a record; handle escaped quotes/backslashes and \DDD octets.
export function parseTXT(data) {
  if (typeof data !== 'string' || data.length > 4096) return null;
  const input = data.trim();
  if (!input.startsWith('"')) return /^[^"\\\s]+$/.test(input) ? input : null;
  let i = 0;
  let output = '';
  while (i < input.length) {
    while (/\s/.test(input[i] || '') && i < input.length) i++;
    if (i === input.length) break;
    if (input[i++] !== '"') return null;
    let closed = false;
    while (i < input.length) {
      const char = input[i++];
      if (char === '"') { closed = true; break; }
      if (char !== '\\') { output += char; continue; }
      if (i >= input.length) return null;
      if (/\d/.test(input[i])) {
        const digits = input.slice(i, i + 3);
        if (!/^\d{3}$/.test(digits) || Number(digits) > 255) return null;
        output += String.fromCharCode(Number(digits));
        i += 3;
      } else {
        output += input[i++];
      }
    }
    if (!closed || (i < input.length && !/\s/.test(input[i]))) return null;
  }
  return output;
}

async function verifyDNS(domain, token) {
  // Revalidate persisted data; never fetch a user-supplied URL or the user's web host.
  domain = normalizeDomain(domain);
  const host = verificationHost(domain);
  const url = new URL(DOH_URL);
  url.searchParams.set('name', host);
  url.searchParams.set('type', 'TXT');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let response;
  let answer;
  try {
    response = await fetch(url.toString(), {
      method: 'GET', headers: { Accept: 'application/dns-json' },
      redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) throw new Error('resolver unavailable');
    // Bound the resolver response as well, even though its address is fixed/trusted.
    const raw = await response.text();
    if (raw.length > 65536) throw new Error('resolver response too large');
    answer = JSON.parse(raw);
  } catch {
    throw new ApiError(502, 'DNS 查询暂时失败，请稍后重试；请确认 TXT 记录已保存。');
  } finally {
    clearTimeout(timer);
  }
  if (!answer || answer.Status !== 0 || answer.TC === true || !Array.isArray(answer.Answer)) {
    throw new ApiError(409, '尚未找到正确的 DNS TXT 记录。新记录可能需要几分钟生效，请稍后重试。');
  }
  const expected = verificationValue(token);
  const matches = answer.Answer.some((record) => record.type === 16
    && typeof record.name === 'string' && record.name.toLowerCase().replace(/\.$/, '') === host
    && parseTXT(record.data) === expected);
  if (!matches) throw new ApiError(409, 'TXT 记录内容不匹配。请核对记录名称和完整验证值，等待 DNS 生效后重试。');
}
