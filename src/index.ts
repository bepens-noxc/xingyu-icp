import { onRequest } from './api.ts';
import type { Env, PublicSite } from './types.ts';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHTML = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, character => ESCAPES[character] || character);
function websiteURL(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
function page(title: string, content: string, status = 200, headOnly = false): Response {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="星屿备案非官方纪念编号公开记录"><title>${escapeHTML(title)} · 星屿备案</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/record.css"></head><body class="record-body"><header class="record-header"><a href="/">✦ 星屿备案</a><span>PUBLIC RECORD / 非官方纪念编号</span></header><main class="record-main">${content}</main><footer class="record-footer">星屿备案是非官方纪念编号，不是工信部 ICP 备案，不构成官方认证或法律资质。</footer></body></html>`;
  return new Response(headOnly ? null : html, { status, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
function unavailableHome(headOnly: boolean): Response {
  return page('首页资源暂不可用', '<section class="record-card"><h1>首页资源暂不可用</h1><p>部署中缺少首页静态资源。请重新执行 npm run build 并部署完整 Worker 与 public 目录；不需要清空 D1 数据库。</p></section>', 503, headOnly);
}
async function home(request: Request, env: Partial<Env>): Promise<Response> {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!env.ASSETS?.fetch) return unavailableHome(request.method === 'HEAD');
  // html_handling:none is retained for the exact /2027XXXX.html public record URLs.
  // Explicitly map / to /index.html: a missing extension must not become an empty download.
  const target = new URL(request.url);
  target.pathname = '/index.html';
  let asset: Response;
  try { asset = await env.ASSETS.fetch(new Request(target, request)); }
  catch { return unavailableHome(request.method === 'HEAD'); }
  if (asset.status !== 200 && asset.status !== 304) return unavailableHome(request.method === 'HEAD');
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-cache');
  headers.delete('Content-Disposition');
  return new Response(request.method === 'HEAD' || asset.status === 304 ? null : asset.body, { status: asset.status, headers });
}

export default {
  async fetch(request: Request, env: Partial<Env>, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return onRequest({ request, env, waitUntil: promise => ctx?.waitUntil(promise) });
    if (url.pathname === '/') return home(request, env);
    const match = /^\/(2027\d{4})\.html$/.exec(url.pathname);
    if (match) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' } });
      const number = match[1];
      const apiURL = new URL(`/api/records/${number}`, url);
      const response = await onRequest({ request: new Request(apiURL, { method: 'GET', headers: request.headers }), env });
      let data: { site?: PublicSite } = {};
      try { data = await response.json<{ site?: PublicSite }>(); } catch { /* safe unavailable view */ }
      if (!response.ok || !data.site) {
        const unavailable = response.status >= 500;
        return page(unavailable ? '服务暂不可用' : '暂无公开备案记录', `<section class="record-card"><p class="eyebrow">${escapeHTML(number)}</p><h1>${unavailable ? '服务暂不可用' : '暂无公开备案记录'}</h1><p>${unavailable ? '请稍后重试，或联系本站维护者。' : '该号码尚未获得人工审核通过。未申请、待挂码、待审核或被驳回的号码都不会公开申请资料。'}</p><a class="button button-outline" href="/">返回首页</a></section>`, unavailable ? response.status : 404, request.method === 'HEAD');
      }
      const site = data.site;
      const link = websiteURL(site.url);
      const safe = escapeHTML;
      const date = String(site.approvedAt || '').slice(0, 10) || '未记录';
      return page(`星屿ICP备${number}号`, `<article class="record-card"><p class="eyebrow">APPROVED / 已人工审核通过</p><h1>星屿ICP备${safe(number)}号</h1><p class="record-intro">一份留给小站的公开纪念档案。</p><dl class="record-fields"><div><dt>网站名称</dt><dd>${safe(site.name)}</dd></div><div><dt>网站地址</dt><dd>${link ? `<a href="${safe(link)}" target="_blank" rel="noopener noreferrer">${safe(site.url)}</a>` : safe(site.domain)}</dd></div><div><dt>站长名称</dt><dd>${safe(site.webmasterName)}</dd></div><div><dt>网站介绍</dt><dd>${safe(site.description || '暂无介绍')}</dd></div><div><dt>通过日期</dt><dd>${safe(date)}</dd></div></dl><p class="record-notice">本站管理员人工查看了申请网站并确认悬挂代码后通过此申请；这不是官方备案或安全保证。</p><a class="button button-outline" href="/?search=${encodeURIComponent(number)}#public-query">返回编号查询</a></article>`, 200, request.method === 'HEAD');
    }
    if (url.pathname.startsWith('/2027') && url.pathname.endsWith('.html')) return page('编号格式不正确', '<section class="record-card"><h1>编号格式不正确</h1><p>星屿编号为 20270000–20279999 的八位数字。</p><a class="button button-outline" href="/">返回首页</a></section>', 404, request.method === 'HEAD');
    if (!env.ASSETS?.fetch) return new Response('静态资源尚未配置，请配置 Workers assets 绑定 ASSETS。', { status: 503, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Partial<Env>>;
