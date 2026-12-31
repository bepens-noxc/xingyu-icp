import { onRequest } from './api.js';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
function websiteURL(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}
function page(title, content, status = 200, headOnly = false) {
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="星屿备案非官方纪念编号公开记录"><title>${escapeHTML(title)} · 星屿备案</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/record.css"></head><body class="record-body"><header class="record-header"><a href="/">✦ 星屿备案</a><span>PUBLIC RECORD / 非官方纪念编号</span></header><main class="record-main">${content}</main><footer class="record-footer">星屿备案是非官方纪念编号，不是工信部 ICP 备案，不构成官方认证或法律资质。</footer></body></html>`;
  return new Response(headOnly ? null : html, { status, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return onRequest({ request, env, waitUntil: promise => ctx?.waitUntil(promise) });
    const match = /^\/(2027\d{4})\.html$/.exec(url.pathname);
    if (match) {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...SECURITY_HEADERS, Allow: 'GET, HEAD' } });
      const number = match[1];
      const apiURL = new URL(`/api/records/${number}`, url);
      const response = await onRequest({ request: new Request(apiURL, { method: 'GET', headers: request.headers }), env });
      let data;
      try { data = await response.json(); } catch { data = {}; }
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
    if (!env?.ASSETS?.fetch) return new Response('静态资源尚未配置，请配置 Workers assets 绑定 ASSETS。', { status: 503, headers: { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } });
    return env.ASSETS.fetch(request);
  },
};
