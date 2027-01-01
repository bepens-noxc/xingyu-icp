import type { Env, HealthResponse, TableInfoRow } from './types.ts';

// Fixed identifiers only: request input is never interpolated into a query.
// These columns cover every users/sessions/sites field used by the current API.
const REQUIRED_SCHEMA = {
  users: ['id', 'email', 'name', 'password_hash', 'password_salt', 'password_iterations', 'is_admin', 'created_at'],
  sessions: ['token_hash', 'user_id', 'created_at', 'expires_at'],
  sites: ['id', 'user_id', 'number', 'domain', 'url', 'name', 'webmaster_name', 'description', 'status',
    'created_at', 'submitted_at', 'approved_at', 'rejection_reason', 'reviewed_at', 'reviewed_by'],
} as const;

function json(body: HealthResponse, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    },
  });
}

// This diagnostic never writes, applies migrations, reads application records,
// performs DNS lookups, or fetches a URL. It only probes D1 and column metadata.
export async function databaseHealth(env: Partial<Env>): Promise<Response> {
  const db = env.DB;
  if (!db) {
    return json({
      error: '数据库尚未配置：请绑定名为 DB 的 Cloudflare D1 数据库并执行迁移。',
      database: 'missing',
      schema: 'unknown',
    }, 503);
  }

  try {
    if (typeof db.prepare !== 'function') throw new Error('Invalid D1 binding.');
    const probe = await db.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    if (probe?.ok !== 1) throw new Error('D1 probe failed.');

    const tables = await Promise.all(Object.entries(REQUIRED_SCHEMA).map(async ([table, required]) => {
      const result = await db.prepare(`PRAGMA table_info(${table})`).all<TableInfoRow>();
      if (!result.success || !Array.isArray(result.results)) throw new Error('D1 schema probe failed.');
      const columns = new Set(result.results.map((column) => {
        if (!column || typeof column.name !== 'string') throw new Error('Invalid D1 schema metadata.');
        return column.name;
      }));
      return { empty: columns.size === 0, current: required.every((name) => columns.has(name)) };
    }));

    if (tables.every((table) => table.empty)) {
      return json({
        error: '数据库尚未初始化：请依次执行 migrations/0001.sql 和 migrations/0002.sql。',
        database: 'ready',
        schema: 'empty',
      }, 503);
    }
    if (!tables.every((table) => table.current)) {
      return json({
        error: '数据库结构过旧或不完整：请确认 migrations/0001.sql 已执行，再执行 migrations/0002.sql；请勿删除现有数据。',
        database: 'ready',
        schema: 'outdated',
      }, 503);
    }
    return json({ ok: true, database: 'ready', schema: 'current' });
  } catch (error: unknown) {
    // Binding/transport errors may contain SQL, IDs or secrets. Never serialize
    // the caught value, its message, its cause or any database response metadata.
    return json({
      error: '数据库暂时不可用：请检查 DB 的 D1 绑定及数据库服务后重试。',
      database: 'unavailable',
      schema: 'unknown',
    }, 503);
  }
}
