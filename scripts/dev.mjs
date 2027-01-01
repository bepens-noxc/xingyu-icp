// 本地开发专用；生产 Worker 入口是 src/index.ts，不部署此脚本。
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import worker from '../src/index.ts';
import { D1Mock } from '../tests/d1-mock.mjs';

const DB = new D1Mock(process.env.LOCAL_DB || 'local.sqlite').migrate();
const root = resolve('public');
const port = Number(process.env.PORT || 8788);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };
const ASSETS = {
  async fetch(request) {
    const url = new URL(request.url);
    let path;
    try { path = resolve(root, '.' + decodeURIComponent(url.pathname)); }
    catch { return new Response('Bad path', { status: 400 }); }
    if (path !== root && !path.startsWith(root + '/')) return new Response('Forbidden', { status: 403 });
    if (path === root || url.pathname.endsWith('/')) path = resolve(path, 'index.html');
    if (!existsSync(path) || !statSync(path).isFile() || /\/(?:_headers|_routes\.json|\.assetsignore)$/.test(path)) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : readFileSync(path), { headers: { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
  },
};
createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host || `localhost:${port}`}`);
    const chunks = []; let length = 0;
    for await (const chunk of incoming) { length += chunk.length; if (length > 65536) { outgoing.writeHead(413); outgoing.end('Request too large'); return; } chunks.push(chunk); }
    const method = incoming.method || 'GET';
    const body = method === 'GET' || method === 'HEAD' || length === 0 ? undefined : Buffer.concat(chunks);
    const request = new Request(url, { method, headers: incoming.headers, body });
    const response = await worker.fetch(request, { DB, ASSETS }, { waitUntil: promise => promise.catch(console.error) });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { console.error(error); outgoing.writeHead(500, { 'Content-Type': 'application/json' }); outgoing.end(JSON.stringify({ error: '本地开发服务异常，请查看终端日志。' })); }
}).listen(port, '0.0.0.0', () => {
  console.log(`星屿本地开发：http://localhost:${port}（本地 SQLite，非 Cloudflare 仿真）`);
  console.log('全新空数据库中第一个成功注册的用户自动成为管理员；请先注册站长账号再公开网站。');
});
