import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { D1Mock } from './d1-mock.mjs';
import { databaseHealth } from '../src/health.ts';

const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async () => { throw new Error('External network forbidden in health tests'); };
});
after(() => { globalThis.fetch = realFetch; });

async function call(env = {}) {
  const response = await databaseHealth(env);
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('Referrer-Policy'), 'same-origin');
  assert.equal(response.headers.has('Set-Cookie'), false);
  const data = await response.json();
  if (response.status >= 400) {
    assert.deepEqual(Object.keys(data).sort(), ['database', 'error', 'schema']);
    assert.equal(typeof data.error, 'string');
    assert.ok(data.error.length);
  }
  return { status: response.status, data };
}

// SQLite itself disallows writes, while this allowlist also rejects reads of
// users/sessions/sites records. Only the constant probe and schema PRAGMAs pass.
function readonlyDatabase(db) {
  db.sqlite.exec('PRAGMA query_only = ON');
  const queries = [];
  return {
    queries,
    binding: {
      prepare(sql) {
        assert.match(sql, /^(?:SELECT 1 AS ok|PRAGMA table_info\((?:users|sessions|sites)\))$/);
        queries.push(sql);
        const statement = db.prepare(sql);
        return {
          first: (...args) => statement.first(...args),
          all: (...args) => statement.all(...args),
        };
      },
    },
  };
}

function assertSchemaQueries(queries) {
  assert.deepEqual(queries.slice().sort(), [
    'SELECT 1 AS ok',
    'PRAGMA table_info(users)',
    'PRAGMA table_info(sessions)',
    'PRAGMA table_info(sites)',
  ].sort());
}

test('health 未绑定 DB 返回明确 503 且不访问 ASSETS 或网络', async () => {
  const missing = await call({ ASSETS: { fetch() { throw new Error('Assets must not be fetched'); } } });
  assert.equal(missing.status, 503);
  assert.deepEqual({ database: missing.data.database, schema: missing.data.schema },
    { database: 'missing', schema: 'unknown' });
  assert.match(missing.data.error, /DB.*D1.*迁移/);
});

test('health 真实 SQLite 空 schema 返回 503 并建议两次迁移', async () => {
  const db = new D1Mock();
  try {
    const guard = readonlyDatabase(db);
    const response = await call({ DB: guard.binding });
    assert.equal(response.status, 503);
    assert.equal(response.data.database, 'ready');
    assert.equal(response.data.schema, 'empty');
    assert.match(response.data.error, /migrations\/0001\.sql.*migrations\/0002\.sql/);
    assertSchemaQueries(guard.queries);
    assert.deepEqual(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all(), []);
  } finally { db.close(); }
});

test('health 真实 SQLite 仅 0001 返回 outdated 而非连接失败', async () => {
  const db = new D1Mock().migrate('0001.sql');
  try {
    const before = db.sqlite.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all();
    const guard = readonlyDatabase(db);
    const response = await call({ DB: guard.binding });
    assert.equal(response.status, 503);
    assert.equal(response.data.database, 'ready');
    assert.equal(response.data.schema, 'outdated');
    assert.match(response.data.error, /请.*migrations\/0002\.sql/);
    assertSchemaQueries(guard.queries);
    assert.deepEqual(db.sqlite.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all(), before);
    assert.equal(JSON.stringify(response.data).includes('verification_token'), false);
  } finally { db.close(); }
});

test('health 真实 SQLite 两迁移完成返回精确 ready/current 且只读元数据', async () => {
  const db = new D1Mock().migrate();
  try {
    const guard = readonlyDatabase(db);
    const response = await call({ DB: guard.binding });
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, { ok: true, database: 'ready', schema: 'current' });
    assertSchemaQueries(guard.queries);
  } finally { db.close(); }
});

test('health 部分 schema 和缺失任一必需新字段均判定 outdated', async (t) => {
  for (const missing of ['number', 'url', 'webmaster_name', 'submitted_at', 'approved_at', 'reviewed_at', 'reviewed_by']) {
    await t.test(`sites 缺失 ${missing}`, async () => {
      const db = new D1Mock().migrate();
      try {
        const columns = db.sqlite.prepare('PRAGMA table_info(sites)').all().map(row => row.name);
        db.sqlite.exec('DROP TABLE sites');
        db.sqlite.exec(`CREATE TABLE sites (${columns.filter(name => name !== missing).map(name => `"${name}" TEXT`).join(', ')})`);
        const guard = readonlyDatabase(db);
        const response = await call({ DB: guard.binding });
        assert.equal(response.status, 503);
        assert.equal(response.data.database, 'ready');
        assert.equal(response.data.schema, 'outdated');
        assert.match(response.data.error, /migrations\/0002\.sql/);
        assertSchemaQueries(guard.queries);
      } finally { db.close(); }
    });
  }
  await t.test('sessions 缺失不可误报 current', async () => {
    const db = new D1Mock().migrate();
    try {
      db.sqlite.exec('DROP TABLE sessions');
      const response = await call({ DB: readonlyDatabase(db).binding });
      assert.equal(response.status, 503);
      assert.equal(response.data.schema, 'outdated');
    } finally { db.close(); }
  });
});

test('health 异常 DB 返回安全 503，不泄露 SQL、ID、错误或 cause', async (t) => {
  const secret = 'private-database-id:abc token-secret SELECT email FROM users';
  const failures = [
    ['无效 binding', {}],
    ['prepare 同步异常', { prepare() { throw new Error(secret, { cause: secret }); } }],
    ['SELECT 异步异常', { prepare() { return { async first() { throw new Error(secret); } }; } }],
    ['非 Error 异常', { prepare() { throw { message: secret, id: secret }; } }],
    ['空 SELECT 结果', { prepare() { return { async first() { return null; } }; } }],
    ['SELECT 结果异常', { prepare() { return { async first() { return { ok: 0 }; } }; } }],
    ['PRAGMA 异常', { prepare(sql) { return sql.startsWith('SELECT')
      ? { async first() { return { ok: 1 }; } }
      : { async all() { throw new Error(secret); } }; } }],
    ['PRAGMA 返回失败', { prepare(sql) { return sql.startsWith('SELECT')
      ? { async first() { return { ok: 1 }; } }
      : { async all() { return { success: false, results: [], error: secret }; } }; } }],
    ['PRAGMA 元数据无效', { prepare(sql) { return sql.startsWith('SELECT')
      ? { async first() { return { ok: 1 }; } }
      : { async all() { return { success: true, results: [{ name: 123, id: secret }] }; } }; } }],
  ];
  for (const [name, DB] of failures) {
    await t.test(name, async () => {
      const response = await call({ DB });
      assert.equal(response.status, 503);
      assert.equal(response.data.database, 'unavailable');
      assert.equal(response.data.schema, 'unknown');
      assert.match(response.data.error, /DB.*D1.*绑定/);
      const text = JSON.stringify(response.data);
      for (const forbidden of [secret, 'abc', 'token-secret', 'SELECT', 'cause', 'Error']) {
        assert.equal(text.includes(forbidden), false, forbidden);
      }
    });
  }
});

test('health 真实 SQLite 连接关闭是 unavailable 而不是 outdated', async () => {
  const db = new D1Mock().migrate();
  db.close();
  const response = await call({ DB: db });
  assert.equal(response.status, 503);
  assert.equal(response.data.database, 'unavailable');
  assert.equal(response.data.schema, 'unknown');
  assert.equal(JSON.stringify(response.data).includes('closed'), false);
});
