import type { ApiContext, UserRow, UserIdentityRow, UserView, SiteRow, AdminSiteRow, PublicSiteRow, PublicSite, OwnerSite, AdminSite, WebsiteURL, NumbersResponse, PublicResponse, JsonObject } from './types.ts';
import { databaseHealth } from './health.ts';

// Cloudflare Workers + D1. The Worker entry delegates API requests to onRequest.
const COOKIE = '__Host-xingyu_session';
const SESSION_SECONDS = 14 * 24 * 60 * 60;
// Cloudflare WebCrypto supports at most 100,000 PBKDF2 iterations.
const PBKDF2_ITERATIONS = 100000;
const PAGE_SIZE = 12;
const MAX_BODY_BYTES = 8192;
const encoder = new TextEncoder();
const nowISO = () => new Date().toISOString();
const nowSeconds = () => Math.floor(Date.now() / 1000);

class ApiError extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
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

function method(request: Request, allowed: string): void {
  if (request.method !== allowed) {
    throw new ApiError(405, '此接口不支持该请求方法。', { Allow: allowed });
  }
}

function requireOrigin(request: Request, url: URL): void {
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

export async function onRequest(context: ApiContext): Promise<Response> {
  try {
    const { request, env } = context;
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") return databaseHealth(env);
    if (!env?.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') {
      throw new ApiError(503, '数据库尚未配置：请绑定名为 DB 的 Cloudflare D1 数据库并执行迁移。');
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) requireOrigin(request, url);
    const db = env.DB;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    let cachedUser: UserView | null | undefined;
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
      const row = await db.prepare('SELECT id, email, name, is_admin FROM users WHERE email = ?').bind(email).first<UserIdentityRow>();
      if (!row) throw new Error('User insert failed');
      return json({ user: userView(row) }, 201, { 'Set-Cookie': sessionCookie(token, request) });
    }
    if (path === '/api/login') {
      method(request, 'POST');
      const body = await readJson(request, ['email', 'password']);
      const email = validateEmail(body.email);
      const password = validatePassword(body.password);
      const row = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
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
    if (path === '/api/numbers') {
      method(request, 'GET');
      return json(await listNumbers(db, url));
    }
    if (path === '/api/public') {
      method(request, 'GET');
      return json(await listPublic(db, url));
    }
    let match = /^\/api\/records\/(2027\d{4})$/.exec(path);
    if (match) {
      method(request, 'GET');
      const row = await db.prepare("SELECT * FROM sites WHERE number = ? AND status = 'approved'").bind(match[1]).first<SiteRow>();
      if (!row) throw new ApiError(404, '备案不存在或尚未批准。');
      return json({ site: publicSite(row) });
    }
    if (path === '/api/mine') {
      method(request, 'GET');
      const user = await requireUser();
      const result = await db.prepare('SELECT * FROM sites WHERE user_id = ? ORDER BY id DESC').bind(user.id).all<SiteRow>();
      return json({ sites: result.results.map(ownerSite) });
    }
    if (path === '/api/sites') {
      method(request, 'POST');
      const user = await requireUser();
      const body = await readJson(request, ['number', 'url', 'name', 'webmasterName', 'description']);
      const number = validateNumber(body.number);
      const website = normalizeWebsiteURL(body.url);
      const name = plainText(body.name, '网站名称', 1, 80);
      const webmaster = plainText(body.webmasterName, '站长名称', 1, 40);
      const description = plainText(body.description === undefined ? '' : body.description, '网站介绍', 0, 280, true);
      let result;
      try {
        result = await db.prepare(`INSERT INTO sites (user_id, number, domain, url, name, webmaster_name, description, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(user.id, number, website.domain, website.url, name, webmaster, description, nowISO()).run();
      } catch (error) {
        if (isUnique(error, 'sites.number')) throw new ApiError(409, '此号码已被占用，请选择其他号码。');
        if (isUnique(error, 'sites.domain')) throw new ApiError(409, '此域名已有申请或备案，请勿重复提交。');
        throw error;
      }
      const row = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(result.meta.last_row_id, user.id).first<SiteRow>();
      if (!row) throw new Error('Site insert failed');
      return json({ site: ownerSite(row) }, 201);
    }
    match = /^\/api\/sites\/([1-9]\d{0,14})(\/submit)?$/.exec(path);
    if (match) {
      method(request, match[2] ? 'POST' : 'DELETE');
      const user = await requireUser();
      const id = parseId(match[1]);
      const site = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(id, user.id).first<SiteRow>();
      if (!site) throw new ApiError(404, '申请不存在或不属于当前账号。');
      if (!match[2]) {
        await readJson(request, [], true);
        if (!['pending', 'rejected'].includes(site.status)) throw new ApiError(409, '只能删除待审核或被驳回的申请。');
        const result = await db.prepare("DELETE FROM sites WHERE id = ? AND user_id = ? AND status IN ('pending', 'rejected')")
          .bind(id, user.id).run();
        if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
        return json({ ok: true });
      }
      await readJson(request, [], true);
      if (site.status !== 'rejected' && !(site.status === 'pending' && site.submitted_at === null)) {
        throw new ApiError(409, '只有尚未提交或被驳回的申请可以提交审核。');
      }
      const result = await db.prepare(`UPDATE sites SET status = 'pending', submitted_at = ?, approved_at = NULL,
        rejection_reason = NULL, reviewed_at = NULL, reviewed_by = NULL
        WHERE id = ? AND user_id = ? AND (status = 'rejected' OR (status = 'pending' AND submitted_at IS NULL))`)
        .bind(nowISO(), id, user.id).run();
      if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
      const updated = await db.prepare('SELECT * FROM sites WHERE id = ? AND user_id = ?').bind(id, user.id).first<SiteRow>();
      if (!updated) throw new ApiError(409, '申请已被删除。');
      return json({ site: ownerSite(updated) });
    }
    if (path === '/api/admin/sites') {
      method(request, 'GET');
      await requireAdmin();
      validateQuery(url, ['status']);
      const status = url.searchParams.get('status') || 'pending';
      if (!['pending', 'approved', 'rejected', 'all'].includes(status)) throw new ApiError(400, '审核状态参数不正确。');
      const where = status === 'all' ? '' : status === 'pending'
        ? "WHERE s.status = ? AND s.submitted_at IS NOT NULL" : 'WHERE s.status = ?';
      const statement = db.prepare(`SELECT s.*, u.email FROM sites s JOIN users u ON u.id = s.user_id
        ${where} ORDER BY s.id DESC`);
      const result = await (status === 'all' ? statement : statement.bind(status)).all<AdminSiteRow>();
      return json({ sites: result.results.map(adminSite) });
    }
    match = /^\/api\/admin\/sites\/([1-9]\d{0,14})\/(approve|reject)$/.exec(path);
    if (match) {
      method(request, 'POST');
      const admin = await requireAdmin();
      const id = parseId(match[1]);
      const action = match[2];
      const body = await readJson(request, action === 'reject' ? ['reason'] : ['confirmed'], action === 'approve');
      if (action === 'approve' && body.confirmed !== true) {
        throw new ApiError(400, '请先人工打开网站检查悬挂代码，并明确确认 confirmed 为 true。');
      }
      const reason = action === 'reject' ? plainText(body.reason, '驳回原因', 1, 500, true) : null;
      const site = await db.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
      if (!site) throw new ApiError(404, '申请不存在。');
      if (site.status !== 'pending' || site.submitted_at === null) {
        throw new ApiError(409, '只能审核已手动提交的待审核申请。');
      }
      // No DNS lookup or fetch: confirmed records the administrator's manual inspection.
      const timestamp = nowISO();
      const result = action === 'approve'
        ? await db.prepare(`UPDATE sites SET status = 'approved', approved_at = ?, rejection_reason = NULL,
            reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending' AND submitted_at IS NOT NULL`)
          .bind(timestamp, timestamp, admin.id, id).run()
        : await db.prepare(`UPDATE sites SET status = 'rejected', approved_at = NULL, rejection_reason = ?,
            reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending' AND submitted_at IS NOT NULL`)
          .bind(reason, timestamp, admin.id, id).run();
      if (!result.meta.changes) throw new ApiError(409, '申请状态已改变，请刷新后重试。');
      const updated = await db.prepare('SELECT s.*, u.email FROM sites s JOIN users u ON u.id = s.user_id WHERE s.id = ?').bind(id).first<AdminSiteRow>();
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

function userView(row: UserIdentityRow): UserView {
  return { id: row.id, email: row.email, name: row.name, isAdmin: row.is_admin === 1 };
}

function publicSite(row: PublicSiteRow): PublicSite {
  return { id: row.id, number: row.number, domain: row.domain, url: row.url, name: row.name,
    webmasterName: row.webmaster_name, description: row.description, approvedAt: row.approved_at };
}

function ownerSite(row: SiteRow): OwnerSite {
  return { ...publicSite(row), status: row.status, createdAt: row.created_at,
    submittedAt: row.submitted_at, rejectionReason: row.rejection_reason };
}

function adminSite(row: AdminSiteRow): AdminSite { return { ...ownerSite(row), email: row.email }; }

function parseId(value: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, '申请编号不正确。');
  return id;
}

function validateNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^2027\d{4}$/.test(value)) {
    throw new ApiError(400, '请选择 20270000 至 20279999 的八位备案号码。');
  }
  return value;
}

function validateQuery(url: URL, keys: readonly string[]): void {
  for (const key of url.searchParams.keys()) {
    if (!keys.includes(key) || url.searchParams.getAll(key).length > 1) {
      throw new ApiError(400, '查询参数不正确或重复。');
    }
  }
}

async function listNumbers(db: D1Database, url: URL): Promise<NumbersResponse> {
  validateQuery(url, ['group', 'page']);
  const rawGroup = url.searchParams.get('group') ?? '0';
  const rawPage = url.searchParams.get('page') ?? '1';
  if (!/^[0-9]$/.test(rawGroup)) throw new ApiError(400, '号码分组必须是 0 至 9 的整数。');
  if (!/^(?:[1-9]|10)$/.test(rawPage)) throw new ApiError(400, '号码页码必须是 1 至 10 的整数。');
  const group = Number(rawGroup);
  const page = Number(rawPage);
  const start = 20270000 + group * 1000;
  // Availability/counts use the same D1 snapshot; all statuses reserve a number.
  const result = await db.prepare('SELECT number FROM sites WHERE number >= ? AND number <= ?')
    .bind(String(start), String(start + 999)).all<{ number: string }>();
  const occupied = new Set(result.results.map(row => row.number));
  const numbers = Array.from({ length: 100 }, (_, index) => {
    const number = String(start + (page - 1) * 100 + index);
    return { number, available: !occupied.has(number) };
  });
  return { group, page, pages: 10, numbers, total: 1000, availableTotal: 1000 - occupied.size };
}

export function normalizeWebsiteURL(value: unknown): WebsiteURL {
  const input = plainText(value, '网站网址', 3, 2048);
  if (/[\s\\]/u.test(input) || input.startsWith('//')) throw new ApiError(400, '网址格式不正确。');
  // Bare domain/path is accepted, but an explicitly supplied non-HTTP scheme is not.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(input);
  let parsed;
  try { parsed = new URL(hasScheme ? input : `https://${input}`); }
  catch { throw new ApiError(400, '请输入有效的 http 或 https 公共网站网址。'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
      || (hasScheme && !/^https?:\/\//i.test(input))) {
    throw new ApiError(400, '仅接受无用户名密码的 http 或 https 网站网址。');
  }
  const domain = normalizeDomain(parsed.hostname);
  if (parsed.href.length > 2048) throw new ApiError(400, '网站网址过长。');
  return { domain, url: parsed.href };
}

async function listPublic(db: D1Database, url: URL): Promise<PublicResponse> {
  validateQuery(url, ['search', 'page']);
  const search = plainText(url.searchParams.get('search') || '', '搜索内容', 0, 120);
  const rawPage = url.searchParams.get('page') ?? '1';
  if (!/^[1-9]\d{0,5}$/.test(rawPage)) throw new ApiError(400, '页码必须是 1 至 999999 的整数。');
  const page = Number(rawPage);
  const where = `status = 'approved' AND (? = '' OR instr(lower(domain), ?) > 0 OR instr(lower(name), ?) > 0
    OR instr(lower(description), ?) > 0 OR instr(number, ?) > 0 OR instr(lower(webmaster_name), ?) > 0)`;
  const lower = search.toLowerCase();
  const args = [search, lower, lower, lower, search, lower];
  const results = await db.batch([
    db.prepare(`SELECT id, number, domain, url, name, webmaster_name, description, approved_at FROM sites WHERE ${where}
      ORDER BY approved_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE),
    db.prepare(`SELECT COUNT(*) AS total FROM sites WHERE ${where}`).bind(...args),
    db.prepare("SELECT COUNT(*) AS approved FROM sites WHERE status = 'approved'"),
  ]) as [D1Result<PublicSiteRow>, D1Result<{ total: number }>, D1Result<{ approved: number }>];
  const total = results[1].results[0].total;
  return { sites: results[0].results.map(publicSite), total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    stats: { approved: results[2].results[0].approved } };
}

async function readJson(request: Request, allowed: readonly string[], optional = false): Promise<JsonObject> {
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
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new ApiError(400, '提交内容不是有效 JSON。'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, '提交内容必须是 JSON 对象。');
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw new ApiError(400, '提交内容包含不支持的字段。');
  return body as JsonObject;
}

function plainText(value: unknown, label: string, min: number, max: number, multiline = false): string {
  if (typeof value !== 'string') throw new ApiError(400, `${label}必须是文字。`);
  const text = value.normalize('NFC').trim();
  const length = Array.from(text).length;
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/ : /[\u0000-\u001f\u007f-\u009f]/;
  if (length < min || length > max || controls.test(text) || /[<>\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(text)) {
    throw new ApiError(400, `${label}需为 ${min} 至 ${max} 个字符，且不能含 HTML、控制字符或隐藏方向符号。`);
  }
  return text;
}

function validateEmail(value: unknown): string {
  const email = plainText(value, '邮箱', 5, 254).toLowerCase();
  const match = /^([a-z0-9.!#$%&'*+\/=?^_`{|}~-]+)@([a-z0-9.-]+)$/.exec(email);
  if (!match || match[1].length > 64 || match[1].startsWith('.') || match[1].endsWith('.') || match[1].includes('..')) {
    throw new ApiError(400, '请输入有效邮箱地址。');
  }
  try { normalizeDomain(match[2]); } catch { throw new ApiError(400, '请输入使用有效公共域名的邮箱地址。'); }
  return email;
}

function validatePassword(value: unknown): string {
  if (typeof value !== 'string' || Array.from(value).length < 10 || Array.from(value).length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new ApiError(400, '密码需为 10 至 128 个字符，不能含控制字符。');
  }
  // Passwords are intentionally not trimmed, lowercased or Unicode-normalized.
  return value;
}

export function normalizeDomain(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(400, '域名必须是文字。');
  const input = value.trim().normalize('NFC').toLowerCase();
  if (input.length > 253 || !/^[\p{L}\p{N}\p{M}.-]+$/u.test(input) || !input.includes('.') || input.endsWith('.')) {
    throw new ApiError(400, '请填写完整公共域名或子域名，不含协议、路径、端口或尾部句点。');
  }
  let domain;
  try { domain = new URL(`https://${input}`).hostname; } catch { throw new ApiError(400, '域名格式不正确。'); }
  const labels = domain.split('.');
  const tld = labels.at(-1) || '';
  const reserved = new Set(['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'example', 'onion', 'arpa', 'alt']);
  if (domain.length > 253 || labels.length < 2
      || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld)
      || reserved.has(tld)) {
    throw new ApiError(400, '仅接受有效公共域名或子域名（不接受 IP、本地域名或过长域名）。');
  }
  return domain;
}

function randomHex(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}
function hex(bytes: Uint8Array): string { return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''); }
function unhex(value: string): Uint8Array<ArrayBuffer> { return Uint8Array.from(value.match(/.{2}/g) || [], (byte) => parseInt(byte, 16)); }
async function sha256(value: string): Promise<string> { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))); }
async function hashPassword(password: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const result = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: unhex(salt), iterations, hash: 'SHA-256' }, key, 256);
  return hex(new Uint8Array(result));
}
function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function isUnique(error: unknown, column: string): boolean {
  return String(error instanceof Error ? error.message : error).includes(`UNIQUE constraint failed: ${column}`);
}
function readSessionToken(request: Request): string | null {
  const cookie = request.headers.get('Cookie') || '';
  // The non-prefixed cookie is only used for loopback HTTP development.
  const cookieName = cookieSettings(request).name;
  const tokens = cookie.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`));
  if (tokens.length !== 1) return null;
  const value = tokens[0].slice(cookieName.length + 1);
  return /^[0-9a-f]{64}$/.test(value) ? value : null;
}
function cookieSettings(request: Request): { name: string; secure: boolean } {
  const url = new URL(request.url);
  const localHTTP = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return { name: localHTTP ? 'xingyu_session' : COOKIE, secure: !localHTTP };
}
function sessionCookie(token: string, request: Request, clear = false): string {
  const { name, secure } = cookieSettings(request);
  return `${name}=${token}; Path=/; HttpOnly${secure ? '; Secure' : ''}; SameSite=Strict; Max-Age=${clear ? 0 : SESSION_SECONDS}${clear ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT' : ''}`;
}
async function sessionUser(db: D1Database, request: Request): Promise<UserView | null> {
  const token = readSessionToken(request);
  if (!token) return null;
  const row = await db.prepare(`SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).bind(await sha256(token), nowSeconds()).first<UserIdentityRow>();
  return row ? userView(row) : null;
}
