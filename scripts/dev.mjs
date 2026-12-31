// 本地开发专用；Cloudflare Pages 生产只运行 functions/ 和 public/。
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { onRequest } from '../functions/api/[[path]].js';

const database = new DatabaseSync(process.env.LOCAL_DB || 'local.sqlite');
database.exec(readFileSync(new URL('../migrations/0001.sql', import.meta.url), 'utf8'));
class D1Statement {
  constructor(sql, values = []) { this.sql = sql; this.values = values; }
  bind(...values) { return new D1Statement(this.sql, values); }
  async first(column) {
    const row = database.prepare(this.sql).get(...this.values) || null;
    return column ? row?.[column] ?? null : row;
  }
  execute() {
    const statement = database.prepare(this.sql);
    if (statement.columns().length) {
      return { success: true, results: statement.all(...this.values), meta: { changes: 0, last_row_id: 0 } };
    }
    const result = statement.run(...this.values);
    return { success: true, results: [], meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
  }
  async all() { return this.execute(); }
  async run() { return this.execute(); }
  async raw() { return database.prepare(this.sql).all(...this.values).map(Object.values); }
}
const DB = {
  prepare: sql => new D1Statement(sql),
  exec: async sql => { database.exec(sql); return { count: 1, duration: 0 }; },
  batch: async statements => {
    database.exec('BEGIN');
    try { const result = statements.map(statement => statement.execute()); database.exec('COMMIT'); return result; }
    catch (error) { database.exec('ROLLBACK'); throw error; }
  }
};
const root = resolve('public');
const port = Number(process.env.PORT || 8788);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };
createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host || `localhost:${port}`}`);
    if (url.pathname.startsWith('/api/')) {
      const chunks = []; let length = 0;
      for await (const chunk of incoming) { length += chunk.length; if (length > 65536) { outgoing.writeHead(413); outgoing.end('Request too large'); return; } chunks.push(chunk); }
      const method = incoming.method || 'GET';
      const body = method === 'GET' || method === 'HEAD' || length === 0 ? undefined : Buffer.concat(chunks);
      const request = new Request(url, { method, headers: incoming.headers, body });
      const response = await onRequest({ request, env: { DB }, params: { path: url.pathname.slice(5).split('/') }, waitUntil: promise => promise.catch(console.error) });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    let path = resolve(root, '.' + decodeURIComponent(url.pathname));
    if (path !== root && !path.startsWith(root + '/')) { outgoing.writeHead(403); outgoing.end('Forbidden'); return; }
    if (path === root || url.pathname.endsWith('/')) path = resolve(path, 'index.html');
    if (!existsSync(path)) { outgoing.writeHead(404); outgoing.end('Not found'); return; }
    outgoing.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    outgoing.end(readFileSync(path));
  } catch (error) { console.error(error); outgoing.writeHead(500, { 'Content-Type': 'application/json' }); outgoing.end(JSON.stringify({ error: '本地开发服务异常，请查看终端日志。' })); }
}).listen(port, '0.0.0.0', () => {
  console.log(`星屿本地开发：http://localhost:${port}（本地 SQLite，非 Cloudflare 仿真）`);
  console.log('管理员可用 SQLite 显式设置 is_admin；不要在生产自动授予首位注册者管理员。');
});
