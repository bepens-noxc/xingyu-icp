(() => {
  'use strict';

  type View = 'home' | 'dashboard' | 'admin';
  type AuthMode = 'login' | 'register';
  type SiteStatus = 'pending' | 'approved' | 'rejected';
  type ToastKind = 'normal' | 'error';
  type ClickHandler = (event: MouseEvent) => void | Promise<unknown>;

  interface User {
    id: number;
    email: string;
    name: string;
    isAdmin: boolean;
  }

  interface PublicSite {
    id: number;
    number: string;
    domain: string;
    url: string;
    name: string;
    webmasterName: string;
    description: string;
    approvedAt: string | null;
  }

  interface OwnerSite extends PublicSite {
    status: SiteStatus;
    createdAt: string;
    submittedAt: string | null;
    rejectionReason: string | null;
  }

  interface AdminSite extends OwnerSite {
    email: string;
  }

  interface PublicResponse {
    sites: PublicSite[];
    total: number;
    page: number;
    pages: number;
    stats: { approved: number };
  }

  interface NumberEntry {
    number: string;
    available: boolean;
  }

  interface NumbersResponse {
    group: number;
    page: number;
    pages: number;
    numbers: NumberEntry[];
    total: number;
    availableTotal: number;
  }

  interface SessionResponse { user: User | null }
  interface AuthResponse { user: User }
  interface MineResponse { sites: OwnerSite[] }
  interface AdminResponse { sites: AdminSite[] }
  interface OwnerSiteResponse { site: OwnerSite }
  interface AdminSiteResponse { site: AdminSite }
  interface OkResponse { ok: true }

  interface LoginBody { email: string; password: string }
  interface RegisterBody extends LoginBody { name: string }
  interface CreateSiteBody {
    number: string;
    url: string;
    name: string;
    webmasterName: string;
    description: string;
  }
  interface ApproveBody { confirmed: true }
  interface RejectBody { reason: string }
  type EmptyBody = Record<string, never>;
  type RequestBody = LoginBody | RegisterBody | CreateSiteBody | ApproveBody | RejectBody | EmptyBody;

  type ReadPath = '/me' | '/mine' | `/public?${string}` | `/numbers?${string}` | `/admin/sites?${string}`;
  type SubmitPath = `/sites/${string}/submit`;
  type DeletePath = `/sites/${string}`;
  type ApprovePath = `/admin/sites/${string}/approve`;
  type RejectPath = `/admin/sites/${string}/reject`;
  type ApiPath = ReadPath | '/login' | '/register' | '/logout' | '/sites'
    | SubmitPath | DeletePath | ApprovePath | RejectPath;
  type ApiPayload = SessionResponse | AuthResponse | PublicResponse | NumbersResponse
    | MineResponse | AdminResponse | OwnerSiteResponse | AdminSiteResponse | OkResponse;

  type ApiResponse<P extends ApiPath> =
    P extends '/me' ? SessionResponse :
    P extends '/login' | '/register' ? AuthResponse :
    P extends `/public?${string}` ? PublicResponse :
    P extends `/numbers?${string}` ? NumbersResponse :
    P extends '/mine' ? MineResponse :
    P extends `/admin/sites?${string}` ? AdminResponse :
    P extends '/sites' | SubmitPath ? OwnerSiteResponse :
    P extends ApprovePath | RejectPath ? AdminSiteResponse : OkResponse;

  type ApiOptions<P extends ApiPath> =
    P extends ReadPath ? { method?: 'GET'; body?: never } :
    P extends '/login' ? { method: 'POST'; body: LoginBody } :
    P extends '/register' ? { method: 'POST'; body: RegisterBody } :
    P extends '/sites' ? { method: 'POST'; body: CreateSiteBody } :
    P extends ApprovePath ? { method: 'POST'; body: ApproveBody } :
    P extends RejectPath ? { method: 'POST'; body: RejectBody } :
    P extends '/logout' | SubmitPath ? { method: 'POST'; body?: EmptyBody } :
    { method: 'DELETE'; body?: EmptyBody };

  interface ApiRequestOptions {
    method?: 'GET' | 'HEAD' | 'POST' | 'DELETE';
    body?: RequestBody;
  }

  interface State {
    user: User | null;
    publicPage: number;
    publicSearch: string;
    publicData: PublicResponse | null;
    toastTimer: number | null;
    currentView: View;
    selectedNumber: string;
    numberGroup: number;
    numberPage: number;
    numberData: NumbersResponse | null;
    numberRequest: number;
    publicRequest: number;
    mineRequest: number;
    adminRequest: number;
  }

  interface ElementOptions {
    className?: string;
    text?: unknown;
    id?: string;
    type?: string;
    href?: string;
    title?: string;
    name?: string;
    value?: unknown;
    autocomplete?: string;
    ariaLabel?: string;
    ariaLive?: 'off' | 'polite' | 'assertive';
    attributes?: Record<string, string | number | boolean | null | undefined>;
  }

  interface MetadataItem { label: string; value: string }

  class ServerApiError extends Error {
    readonly status: number;

    constructor(message: string, status: number) {
      super(message);
      this.name = 'ServerApiError';
      this.status = status;
    }
  }

  function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  function isArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
  }

  function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === 'string';
  }

  function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  }

  function isView(value: unknown): value is View {
    return value === 'home' || value === 'dashboard' || value === 'admin';
  }

  function isSiteStatus(value: unknown): value is SiteStatus {
    return value === 'pending' || value === 'approved' || value === 'rejected';
  }

  function isUser(value: unknown): value is User {
    return isObject(value) && isCount(value.id) && value.id > 0
      && typeof value.email === 'string' && typeof value.name === 'string'
      && typeof value.isAdmin === 'boolean';
  }

  function isPublicSite(value: unknown): value is PublicSite {
    return isObject(value) && isCount(value.id) && value.id > 0
      && typeof value.number === 'string' && validNumber(value.number)
      && typeof value.domain === 'string' && typeof value.url === 'string'
      && typeof value.name === 'string' && typeof value.webmasterName === 'string'
      && typeof value.description === 'string' && isNullableString(value.approvedAt);
  }

  function isOwnerSite(value: unknown): value is OwnerSite {
    return isPublicSite(value) && isObject(value) && isSiteStatus(value.status)
      && typeof value.createdAt === 'string' && isNullableString(value.submittedAt)
      && isNullableString(value.rejectionReason);
  }

  function isAdminSite(value: unknown): value is AdminSite {
    return isOwnerSite(value) && isObject(value) && typeof value.email === 'string';
  }

  function isNumberEntry(value: unknown): value is NumberEntry {
    return isObject(value) && typeof value.number === 'string'
      && typeof value.available === 'boolean';
  }

  function isApiPayload(path: ApiPath, value: unknown): value is ApiPayload {
    if (!isObject(value)) return false;
    if (path === '/me') return value.user === null || isUser(value.user);
    if (path === '/login' || path === '/register') return isUser(value.user);
    if (path.startsWith('/public?')) {
      return isArray(value.sites) && value.sites.every(isPublicSite)
        && isCount(value.total) && isCount(value.page) && value.page >= 1
        && isCount(value.pages) && value.pages >= 1 && isObject(value.stats)
        && isCount(value.stats.approved);
    }
    if (path.startsWith('/numbers?')) {
      return isCount(value.group) && value.group <= 9 && isCount(value.page)
        && value.page >= 1 && value.page <= 10 && value.pages === 10
        && value.total === 1000 && isCount(value.availableTotal) && value.availableTotal <= 1000
        && isArray(value.numbers) && value.numbers.every(isNumberEntry);
    }
    if (path === '/mine') return isArray(value.sites) && value.sites.every(isOwnerSite);
    if (path.startsWith('/admin/sites?')) return isArray(value.sites) && value.sites.every(isAdminSite);
    if (path === '/sites' || (path.startsWith('/sites/') && path.endsWith('/submit'))) {
      return isOwnerSite(value.site);
    }
    if (path.startsWith('/admin/sites/')) return isAdminSite(value.site);
    return value.ok === true;
  }

  function responseFormatError(path: ApiPath): string {
    if (path.startsWith('/public?')) return '公开名录返回格式异常，请稍后重试。';
    if (path.startsWith('/numbers?')) return '号码表返回格式异常，未使用任何模拟号码。请重新读取。';
    if (path === '/mine') return '申请记录返回格式异常，请稍后重试。';
    if (path.startsWith('/admin/sites?')) return '审核列表返回格式异常，请稍后重试。';
    if (path === '/login') return '登录响应缺少账户信息，请稍后重试。';
    if (path === '/register') return '注册响应缺少账户信息，请稍后重试。';
    return '请求没有完成，请稍后再试。';
  }

  const API_ROOT = '/api';
  const state: State = {
    user: null,
    publicPage: 1,
    publicSearch: '',
    publicData: null,
    toastTimer: null,
    currentView: 'home',
    selectedNumber: '',
    numberGroup: 0,
    numberPage: 1,
    numberData: null,
    numberRequest: 0,
    publicRequest: 0,
    mineRequest: 0,
    adminRequest: 0
  };

  const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T | null => root.querySelector<T>(selector);
  const $$ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T[] => Array.from(root.querySelectorAll<T>(selector));

  function byId<T extends HTMLElement = HTMLElement>(id: string, required?: true): T;
  function byId<T extends HTMLElement = HTMLElement>(id: string, required: false): T | null;
  function byId<T extends HTMLElement = HTMLElement>(id: string, required = true): T | null {
    const node = document.getElementById(id);
    if (!node && required) throw new Error(`页面缺少必要元素：${id}`);
    return node as T | null;
  }

  const refs = {
    home: byId('home-view'),
    dashboard: byId('dashboard-view'),
    admin: byId('admin-view'),
    accountActions: byId('account-actions'),
    publicList: byId('public-site-list'),
    publicPagination: byId('public-pagination'),
    statApproved: byId('stat-approved'),
    statResults: byId('stat-results'),
    searchInput: byId<HTMLInputElement>('search-input'),
    mineList: byId('mine-site-list'),
    adminList: byId('admin-list'),
    pendingCount: byId('pending-count'),
    authDialog: byId<HTMLDialogElement>('auth-dialog'),
    rejectDialog: byId<HTMLDialogElement>('reject-dialog'),
    toast: byId('toast')
  };

  function safeString(value: unknown): string {
    if (value === null || value === undefined) return '';
    return typeof value === 'string' ? value : String(value);
  }

  function createElement<K extends keyof HTMLElementTagNameMap>(tag: K, options: ElementOptions = {}, children: Node | string | (Node | string)[] = []): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = safeString(options.text);
    if (options.id) node.id = options.id;
    if (options.type) node.setAttribute('type', options.type);
    if (options.href) node.setAttribute('href', options.href);
    if (options.title) node.setAttribute('title', options.title);
    if (options.name) node.setAttribute('name', options.name);
    if (options.value !== undefined) node.setAttribute('value', safeString(options.value));
    if (options.autocomplete) node.setAttribute('autocomplete', options.autocomplete);
    if (options.ariaLabel) node.setAttribute('aria-label', options.ariaLabel);
    if (options.ariaLive) node.setAttribute('aria-live', options.ariaLive);
    if (options.attributes) {
      Object.entries(options.attributes).forEach(([key, value]) => {
        if (value !== undefined && value !== null) node.setAttribute(key, safeString(value));
      });
    }
    const list = Array.isArray(children) ? children : [children];
    list.filter(Boolean).forEach((child) => node.append(child));
    return node;
  }

  function clear(node: Node | null): void {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function friendlyError(error: unknown): string {
    if (!error) return '请求没有完成，请稍后再试。';
    const name = error instanceof Error ? error.name : isObject(error) && typeof error.name === 'string' ? error.name : '';
    const message = error instanceof Error ? error.message : isObject(error) && typeof error.message === 'string' ? error.message : '';
    if (name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(message)) {
      return '暂时无法连接服务端，请检查网络后重试。';
    }
    return message || '请求没有完成，请稍后再试。';
  }

  function api<P extends ApiPath>(path: P, options?: ApiOptions<P>): Promise<ApiResponse<P>>;
  async function api(path: ApiPath, options: ApiRequestOptions = {}): Promise<ApiPayload> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const method = options.method || 'GET';
    const config: RequestInit = { method, credentials: 'include', headers };
    if (options.body !== undefined || !['GET', 'HEAD'].includes(method)) {
      headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(options.body === undefined ? {} : options.body);
    }
    const response = await fetch(`${API_ROOT}${path}`, config);
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }
    if (!response.ok) {
      const message = isObject(payload) && typeof payload.error === 'string'
        ? payload.error
        : `服务端返回 ${response.status}，请稍后再试。`;
      throw new ServerApiError(message, response.status);
    }
    if (!isApiPayload(path, payload)) throw new Error(responseFormatError(path));
    return payload;
  }

  function showToast(message: unknown, kind: ToastKind = 'normal'): void {
    if (state.toastTimer !== null) window.clearTimeout(state.toastTimer);
    refs.toast.textContent = safeString(message);
    refs.toast.classList.toggle('is-error', kind === 'error');
    refs.toast.classList.add('is-visible');
    state.toastTimer = window.setTimeout(() => refs.toast.classList.remove('is-visible'), 4200);
  }

  function setLoading(container: HTMLElement | null, message: string): void {
    if (!container) return;
    clear(container);
    container.setAttribute('aria-busy', 'true');
    const loading = createElement('div', { className: 'loading-state', attributes: { role: 'status' } }, [
      createElement('span', { className: 'loading-mark', attributes: { 'aria-hidden': 'true' } }),
      createElement('p', { text: message })
    ]);
    container.append(loading);
  }

  function setError(container: HTMLElement | null, message: string, retry: ClickHandler): void {
    if (!container) return;
    clear(container);
    container.setAttribute('aria-busy', 'false');
    const retryButton = createElement('button', { className: 'button button-outline button-small', type: 'button', text: '重新读取' });
    retryButton.addEventListener('click', retry);
    container.append(createElement('div', { className: 'error-state', attributes: { role: 'alert' } }, [
      createElement('span', { className: 'empty-mark', text: '!' }),
      createElement('p', { text: message }),
      retryButton
    ]));
  }

  function setEmpty(container: HTMLElement | null, message: string, actionText?: string, action?: ClickHandler): void {
    if (!container) return;
    clear(container);
    container.setAttribute('aria-busy', 'false');
    const children = [
      createElement('span', { className: 'empty-mark', text: '·' }),
      createElement('p', { text: message })
    ];
    if (actionText && action) {
      const button = createElement('button', { className: 'button button-outline button-small', type: 'button', text: actionText });
      button.addEventListener('click', action);
      children.push(button);
    }
    container.append(createElement('div', { className: 'empty-state' }, children));
  }

  function formatCount(value: unknown): string {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) && number >= 0 ? new Intl.NumberFormat('zh-CN').format(number) : '—';
  }

  function formatDate(value: unknown): string {
    const raw = safeString(value).trim();
    if (!raw) return '日期待同步';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    try {
      return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
    } catch (_) {
      return raw.slice(0, 10);
    }
  }

  function validNumber(value: unknown): boolean {
    return /^2027\d{4}$/.test(safeString(value));
  }

  function formatNumber(value: unknown): string {
    const raw = safeString(value).trim();
    return validNumber(raw) ? `星屿ICP备${raw}号` : '编号待同步';
  }

  function numberDetailUrl(number: string): string {
    return validNumber(number) ? `${window.location.origin}/${number}.html` : '';
  }

  function safeWebsiteUrl(value: unknown): string {
    const raw = safeString(value).trim();
    if (!raw) return '';
    const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
      return parsed.href;
    } catch (_) {
      return '';
    }
  }

  function websiteNode(domain: string): HTMLSpanElement | HTMLAnchorElement {
    const text = safeString(domain).trim() || '域名待同步';
    const href = safeWebsiteUrl(text);
    if (!href) return createElement('span', { className: 'site-domain', text });
    return createElement('a', {
      className: 'site-domain',
      text,
      href,
      attributes: { target: '_blank', rel: 'noopener noreferrer' }
    });
  }

  function statusBadge(status: string, submittedAt: string | null = null): HTMLSpanElement {
    const labels: Record<SiteStatus, string> = { pending: submittedAt ? '待人工审核' : '待挂码 / 未提交', approved: '已通过', rejected: '已驳回 · 可重新提交' };
    const value = safeString(status).toLowerCase();
    return createElement('span', {
      className: `status-badge ${isSiteStatus(value) ? value : ''}`,
      text: isSiteStatus(value) ? labels[value] : '状态待同步'
    });
  }

  function numberBlock(site: PublicSite, beforeApproved = false): HTMLDivElement {
    const number = createElement('div', { className: 'site-number' });
    const value = safeString(site && site.number);
    if (!beforeApproved && validNumber(value)) {
      number.append(createElement('a', { text: formatNumber(value), href: numberDetailUrl(value), className: 'number-detail-link' }));
    } else number.append(document.createTextNode(formatNumber(value)));
    number.append(createElement('span', { className: 'site-number-note', text: beforeApproved
      ? '申请已创建即可挂码；通过后公开编号详情。'
      : '本站非官方纪念编号，不代表工信部备案。' }));
    return number;
  }

  function siteBody(site: PublicSite): HTMLDivElement {
    const body = createElement('div', { className: 'site-card-body' });
    body.append(websiteNode(site && (site.url || site.domain)));
    const name = safeString(site && site.name).trim();
    if (name) body.append(createElement('h3', { className: 'site-name', text: name }));
    const webmaster = safeString(site && site.webmasterName).trim();
    if (webmaster) body.append(createElement('p', { className: 'site-webmaster', text: `站长：${webmaster}` }));
    const description = safeString(site && site.description).trim();
    if (description) body.append(createElement('p', { className: 'site-description', text: description }));
    return body;
  }

  function metadata(items: MetadataItem[]): HTMLDivElement {
    const row = createElement('div', { className: 'site-meta' });
    items.filter((item) => item && item.value).forEach((item) => {
      row.append(createElement('span', { text: `${item.label} ${item.value}` }));
    });
    return row;
  }

  function renderPublicSites(data: PublicResponse): void {
    const sites = Array.isArray(data && data.sites) ? data.sites : [];
    if (!sites.length) {
      const message = state.publicSearch
        ? '没有找到匹配的公开记录，换一个关键词试试。'
        : '这里还没有已通过的公开记录。';
      setEmpty(refs.publicList, message);
      return;
    }
    clear(refs.publicList);
    refs.publicList.setAttribute('aria-busy', 'false');
    sites.forEach((site) => {
      const card = createElement('article', { className: 'site-card public-site-card' });
      const head = createElement('div', { className: 'site-card-head' }, [numberBlock(site, false), statusBadge('approved')]);
      const body = siteBody(site);
      const meta = metadata([{ label: '通过于', value: formatDate(site && site.approvedAt) }]);
      card.append(head, body, meta);
      refs.publicList.append(card);
    });
  }

  function renderPagination(data: PublicResponse): void {
    clear(refs.publicPagination);
    const pages = Math.max(0, Number(data && data.pages) || 0);
    const current = Math.max(1, Number(data && data.page) || state.publicPage);
    if (pages <= 1) return;
    const previous = createElement('button', { className: 'page-button', type: 'button', text: '上一页', attributes: { 'aria-label': '上一页' } });
    previous.disabled = current <= 1;
    previous.addEventListener('click', () => loadPublic(current - 1));
    refs.publicPagination.append(previous);
    const start = Math.max(1, current - 2);
    const end = Math.min(pages, start + 4);
    for (let page = start; page <= end; page += 1) {
      const button = createElement('button', {
        className: `page-button${page === current ? ' is-current' : ''}`,
        type: 'button',
        text: page,
        attributes: { 'aria-label': `第 ${page} 页`, 'aria-current': page === current ? 'page' : undefined }
      });
      button.disabled = page === current;
      button.addEventListener('click', () => loadPublic(page));
      refs.publicPagination.append(button);
    }
    const next = createElement('button', { className: 'page-button', type: 'button', text: '下一页', attributes: { 'aria-label': '下一页' } });
    next.disabled = current >= pages;
    next.addEventListener('click', () => loadPublic(current + 1));
    refs.publicPagination.append(next);
  }

  async function loadPublic(page = state.publicPage): Promise<void> {
    state.publicPage = Math.max(1, Number(page) || 1);
    const params = new URLSearchParams({ page: String(state.publicPage) });
    if (state.publicSearch) params.set('search', state.publicSearch);
    setLoading(refs.publicList, '正在从服务端读取公开名录……');
    refs.statApproved.textContent = '读取中…';
    refs.statResults.textContent = '读取中…';
    clear(refs.publicPagination);
    try {
      const data = await api(`/public?${params.toString()}`);
      if (!data || !Array.isArray(data.sites)) throw new Error('公开名录返回格式异常，请稍后重试。');
      state.publicData = data;
      refs.statApproved.textContent = formatCount(data.stats && data.stats.approved);
      refs.statResults.textContent = formatCount(data.total);
      renderPublicSites(data);
      renderPagination(data);
    } catch (error) {
      state.publicData = null;
      refs.statApproved.textContent = '—';
      refs.statResults.textContent = '—';
      setError(refs.publicList, friendlyError(error), () => loadPublic(state.publicPage));
    }
  }

  function setAuthError(id: string, message = ''): void {
    const node = byId(id);
    if (node) node.textContent = safeString(message);
  }

  function openDialog(dialog: HTMLDialogElement | null): void {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeDialog(dialog: HTMLDialogElement | null): void {
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function switchAuth(mode: AuthMode): void {
    const isRegister = mode === 'register';
    byId('login-tab').classList.toggle('is-active', !isRegister);
    byId('register-tab').classList.toggle('is-active', isRegister);
    byId('login-tab').setAttribute('aria-selected', String(!isRegister));
    byId('register-tab').setAttribute('aria-selected', String(isRegister));
    byId('login-panel').hidden = isRegister;
    byId('register-panel').hidden = !isRegister;
    setAuthError('login-error');
    setAuthError('register-error');
  }

  function openAuth(mode: AuthMode = 'login'): void {
    switchAuth(mode);
    openDialog(refs.authDialog);
    window.setTimeout(() => {
      const input = $<HTMLInputElement>(mode === 'register' ? '#register-panel input' : '#login-panel input');
      if (input) input.focus();
    }, 30);
  }

  function makeButton(text: string, className: string, handler?: ClickHandler, type: HTMLButtonElement['type'] = 'button'): HTMLButtonElement {
    const button = createElement('button', { className, type, text });
    if (handler) button.addEventListener('click', handler);
    return button;
  }

  function numberStatus(message = '', isError = false): void {
    const node = byId('number-picker-status');
    node.textContent = message;
    node.classList.toggle('error', isError);
  }

  function syncSelectedNumber() {
    byId('selected-number-display').textContent = state.selectedNumber ? `已选：${formatNumber(state.selectedNumber)}` : '尚未选择编号';
    byId<HTMLInputElement>('application-number').value = state.selectedNumber;
    byId<HTMLButtonElement>('number-continue-button').disabled = !state.selectedNumber;
    $$<HTMLButtonElement>('.number-cell', byId('number-grid')).forEach((button) => {
      const selected = button.dataset.number === state.selectedNumber;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  }

  function mountNumberPicker(view: 'home' | 'dashboard'): void {
    const slot = byId(view === 'dashboard' ? 'dashboard-number-slot' : 'home-number-slot');
    const picker = byId('number-picker');
    if (slot && picker.parentNode !== slot) slot.append(picker);
    syncSelectedNumber();
  }

  function selectNumber(number: string): void {
    if (!validNumber(number)) return;
    state.selectedNumber = number;
    syncSelectedNumber();
    numberStatus('已选中；创建申请前不会预留。可继续填写资料。');
  }

  function renderNumberGroups() {
    const tabs = byId('number-group-tabs');
    clear(tabs);
    for (let group = 0; group <= 9; group += 1) {
      const button = makeButton(String(group), `number-group-button${group === state.numberGroup ? ' is-current' : ''}`, () => loadNumbers(group, 1));
      button.setAttribute('aria-label', `${group} 分表，2027${group}000–2027${group}999`);
      button.setAttribute('aria-pressed', String(group === state.numberGroup));
      tabs.append(button);
    }
    byId<HTMLSelectElement>('quick-number-group').value = String(state.numberGroup);
  }

  function renderNumberPagination() {
    const nav = byId('number-pagination');
    clear(nav);
    const previous = makeButton('上一页', 'page-button', () => loadNumbers(state.numberGroup, state.numberPage - 1));
    previous.disabled = state.numberPage <= 1;
    nav.append(previous);
    for (let page = 1; page <= 10; page += 1) {
      const button = makeButton(String(page), `page-button${page === state.numberPage ? ' is-current' : ''}`, () => loadNumbers(state.numberGroup, page));
      button.disabled = page === state.numberPage;
      button.setAttribute('aria-label', `第 ${page} 页，尾号 ${String((page - 1) * 100).padStart(3, '0')}–${String(page * 100 - 1).padStart(3, '0')}`);
      if (page === state.numberPage) button.setAttribute('aria-current', 'page');
      nav.append(button);
    }
    const next = makeButton('下一页', 'page-button', () => loadNumbers(state.numberGroup, state.numberPage + 1));
    next.disabled = state.numberPage >= 10;
    nav.append(next);
  }

  function renderNumbers(data: NumbersResponse): void {
    const grid = byId('number-grid');
    clear(grid);
    grid.setAttribute('aria-busy', 'false');
    const fragment = document.createDocumentFragment();
    data.numbers.forEach((entry) => {
      const button = makeButton('', `number-cell ${entry.available ? 'is-available' : 'is-occupied'}`, () => selectNumber(entry.number));
      button.dataset.number = entry.number;
      button.disabled = !entry.available;
      button.setAttribute('aria-label', `${entry.number}，${entry.available ? '空闲，可选' : '已占用，不可选'}`);
      button.title = entry.number;
      button.append(createElement('span', { className: 'number-cell-prefix', text: entry.number.slice(0, 5) }), createElement('strong', { text: entry.number.slice(5) }));
      fragment.append(button);
    });
    grid.append(fragment);
    if (state.selectedNumber && data.numbers.some(entry => entry.number === state.selectedNumber && !entry.available)) {
      state.selectedNumber = '';
      numberStatus('刚才选择的号码已被占用，请重新选择。', true);
    }
    byId('number-table-summary').textContent = `${data.group} 分表 · 第 ${data.page}/10 页 · 本表共 1,000 个，空闲 ${formatCount(data.availableTotal)} 个`;
    renderNumberPagination();
    syncSelectedNumber();
  }

  async function loadNumbers(group = state.numberGroup, page = state.numberPage): Promise<NumbersResponse | null> {
    group = Math.max(0, Math.min(9, Number(group) || 0));
    page = Math.max(1, Math.min(10, Number(page) || 1));
    const request = ++state.numberRequest;
    state.numberGroup = group;
    state.numberPage = page;
    state.numberData = null;
    renderNumberGroups();
    clear(byId('number-pagination'));
    byId('number-table-summary').textContent = `正在读取 ${group} 分表第 ${page} 页……`;
    setLoading(byId('number-grid'), '正在读取真实号码状态……');
    try {
      const data = await api(`/numbers?group=${group}&page=${page}`);
      if (request !== state.numberRequest) return null;
      const prefix = `2027${group}`;
      const start = (page - 1) * 100;
      if (!data || Number(data.group) !== group || Number(data.page) !== page || Number(data.pages) !== 10 || !Array.isArray(data.numbers) || data.numbers.length !== 100 || data.numbers.some(entry => !entry || typeof entry.number !== 'string' || !entry.number.startsWith(prefix) || !validNumber(entry.number) || Number(entry.number.slice(5)) < start || Number(entry.number.slice(5)) >= start + 100 || typeof entry.available !== 'boolean') || new Set(data.numbers.map(entry => entry.number)).size !== 100) {
        throw new Error('号码表返回格式异常，未使用任何模拟号码。请重新读取。');
      }
      data.numbers.sort((a, b) => a.number.localeCompare(b.number));
      state.numberData = data;
      renderNumbers(data);
      return data;
    } catch (error) {
      if (request !== state.numberRequest) return null;
      byId('number-table-summary').textContent = `${group} 分表第 ${page} 页读取失败`;
      setError(byId('number-grid'), friendlyError(error), () => loadNumbers(group, page));
      return null;
    }
  }

  async function quickChooseNumber(number: string): Promise<void> {
    if (!validNumber(number)) {
      numberStatus('请输入 20270000–20279999 范围内的 8 位编号。', true);
      return;
    }
    const group = Number(number[4]);
    const page = Math.floor(Number(number.slice(5)) / 100) + 1;
    numberStatus('正在确认此编号是否空闲……');
    const data = await loadNumbers(group, page);
    if (!data) {
      numberStatus('未能确认号码状态，请在号码表读取成功后再选择。', true);
      return;
    }
    const entry = data.numbers.find(item => item.number === number);
    if (!entry || !entry.available) {
      numberStatus(`${number} 已被占用，请选择其他空闲编号。`, true);
      return;
    }
    selectNumber(number);
  }

  function continueApplication() {
    if (!state.selectedNumber) {
      numberStatus('请先选择一个空闲号码。', true);
      return;
    }
    if (!state.user) {
      showToast('号码已选好。登录后会带到申请表，本次页面内保留。');
      openAuth('login');
      return;
    }
    showView('dashboard');
    window.setTimeout(() => {
      byId<HTMLFormElement>('site-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $<HTMLInputElement>('#site-form input[name="url"]')?.focus({ preventScroll: true });
    }, 40);
  }

  function updateAuthUI() {
    clear(refs.accountActions);
    if (!state.user) {
      const login = makeButton('登录', 'button button-quiet', () => openAuth('login'));
      const register = makeButton('注册', 'button button-dark button-small', () => openAuth('register'));
      login.id = 'login-button';
      register.id = 'register-button';
      refs.accountActions.append(login, register);
      return;
    }
    const label = safeString(state.user.name).trim() || safeString(state.user.email).trim() || '我的账户';
    const userButton = makeButton('', 'account-user', () => showView('dashboard'));
    userButton.title = '打开我的星屿';
    userButton.append(createElement('span', { className: 'account-dot', attributes: { 'aria-hidden': 'true' } }), document.createTextNode(label));
    refs.accountActions.append(userButton, makeButton('我的星屿', 'button button-quiet button-small', () => showView('dashboard')));
    if (state.user.isAdmin) refs.accountActions.append(makeButton('审核台', 'button button-outline button-small', () => showView('admin')));
    refs.accountActions.append(makeButton('退出', 'button button-quiet button-small', logout));
  }

  function showView(view: View): void {
    if (view === 'admin' && !(state.user && state.user.isAdmin)) {
      showToast('请使用管理员账户登录后访问审核台。', 'error');
      openAuth('login');
      return;
    }
    if (view === 'dashboard' && !state.user) {
      showToast('登录后才能管理你的申请。', 'error');
      openAuth('login');
      return;
    }
    const views = { home: refs.home, dashboard: refs.dashboard, admin: refs.admin };
    Object.entries(views).forEach(([key, node]) => {
      if (node) node.hidden = key !== view;
    });
    state.currentView = view;
    if (view === 'home' || view === 'dashboard') mountNumberPicker(view);
    $$<HTMLAnchorElement>('.main-nav a').forEach((link) => {
      link.setAttribute('aria-current', link.dataset.view === view && view === 'home' ? 'page' : 'false');
    });
    if (view === 'dashboard') loadMine();
    if (view === 'admin') loadAdmin();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function scrollToSection(id: string): void {
    showView('home');
    window.setTimeout(() => {
      const section = byId(id);
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 20);
  }

  async function logout() {
    try {
      await api('/logout', { method: 'POST' });
      state.user = null;
      updateAuthUI();
      showView('home');
      showToast('你已安全退出星屿。');
    } catch (error) {
      showToast(friendlyError(error), 'error');
    }
  }

  function setButtonBusy(button: HTMLButtonElement | null, busy: boolean, busyText = '处理中…'): void {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalText) button.dataset.originalText = button.textContent || '';
      button.disabled = true;
      button.textContent = busyText;
    } else {
      button.disabled = false;
      if (button.dataset.originalText) {
        button.textContent = button.dataset.originalText;
        delete button.dataset.originalText;
      }
    }
  }

  async function loadSession() {
    try {
      const data = await api('/me');
      state.user = data && data.user ? data.user : null;
      updateAuthUI();
    } catch (_) {
      state.user = null;
      updateAuthUI();
    }
  }

  function copyText(value: unknown, successMessage = '已复制到剪贴板。'): void {
    const text = safeString(value);
    if (!text) {
      showToast('没有可复制的内容。', 'error');
      return;
    }
    const fallback = () => {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch (_) { copied = false; }
      area.remove();
      if (copied) showToast(successMessage);
      else showToast('复制失败，请手动选择文本。', 'error');
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => showToast(successMessage)).catch(fallback);
    } else {
      fallback();
    }
  }

  function hangingCode(site: PublicSite): HTMLDivElement {
    const wrapper = createElement('div', { className: 'hanging-code' });
    wrapper.append(createElement('p', { className: 'quiet-note', text: '把这段 HTML 放到申请网站并发布，确保访客可见，再提交人工审核。' }));
    const code = footerCode(site);
    wrapper.append(createElement('div', { className: 'code-box' }, [
      createElement('code', { text: code }),
      makeButton('复制悬挂代码', 'copy-button', () => copyText(code, '悬挂代码已复制，请放到申请网站。'))
    ]));
    return wrapper;
  }

  function createMineCard(site: OwnerSite): HTMLElement {
    const status = safeString(site && site.status).toLowerCase();
    const card = createElement('article', { className: 'site-card mine-site-card' });
    const badge = statusBadge(status, site.submittedAt);
    const head = createElement('div', { className: 'site-card-head' }, [
      numberBlock(site, status !== 'approved'),
      badge
    ]);
    card.append(head, siteBody(site));
    card.append(metadata([
      { label: '创建于', value: formatDate(site && site.createdAt) },
      { label: '送审于', value: site.submittedAt ? formatDate(site.submittedAt) : '' },
      { label: '通过于', value: status === 'approved' ? formatDate(site.approvedAt) : '' }
    ]));
    card.append(hangingCode(site));
    if (status === 'rejected') {
      const reason = safeString(site && site.rejectionReason).trim() || '管理员没有附上退回原因，请联系站点维护者。';
      card.append(createElement('div', { className: 'rejection-note' }, [
        createElement('strong', { text: '退回原因' }),
        createElement('span', { text: reason })
      ]));
    }
    const footer = createElement('div', { className: 'site-card-footer' });
    const footerText = status === 'approved'
      ? '管理员人工检查挂码后通过，已进入公开名录。'
      : status === 'rejected'
        ? '请按驳回原因改正网站上的代码，再提交同一份申请。'
        : site.submittedAt ? '已送审，等待管理员人工查看网站。' : '请先把编号链接挂到申请网站，完成后提交审核。';
    footer.append(createElement('span', { className: 'quiet-note', text: footerText }));
    const actions = createElement('div', { className: 'site-card-actions' });
    if ((status === 'pending' && !site.submittedAt) || status === 'rejected') {
      const submit = makeButton(status === 'rejected' ? '已改正，重新提交' : '已挂好，提交审核', 'button button-dark button-small', async () => {
        if (!window.confirm('请确认已在申请网站发布对应编号链接。现在提交给管理员人工审核吗？')) return;
        setButtonBusy(submit, true, '提交审核中…');
        try {
          await api(`/sites/${encodeURIComponent(safeString(site.id))}/submit`, { method: 'POST', body: {} });
          showToast('申请已送审，请等待管理员人工查看网站。');
          await loadMine();
        } catch (error) {
          showToast(friendlyError(error), 'error');
        } finally {
          setButtonBusy(submit, false);
        }
      });
      actions.append(submit);
    }
    if (status === 'pending' || status === 'rejected') {
      const remove = makeButton('删除申请', 'button button-quiet button-small delete-button', async () => {
        const confirmed = window.confirm('确定删除这份申请吗？删除后无法恢复。');
        if (!confirmed) return;
        setButtonBusy(remove, true, '删除中…');
        try {
          await api(`/sites/${encodeURIComponent(safeString(site && site.id))}`, { method: 'DELETE' });
          showToast('申请已删除，号码已释放。');
          await loadMine();
          await loadNumbers();
        } catch (error) {
          showToast(friendlyError(error), 'error');
        } finally {
          setButtonBusy(remove, false);
        }
      });
      actions.append(remove);
    }
    if (status === 'approved') actions.append(makeButton('复制编号链接代码', 'button button-outline button-small', () => copyText(footerCode(site), '编号页脚代码已复制。')));
    if (actions.childElementCount) footer.append(actions);
    card.append(footer);
    return card;
  }

  async function loadMine() {
    if (!state.user) {
      setEmpty(refs.mineList, '登录后才能看到你的申请记录。', '去登录', () => openAuth('login'));
      return;
    }
    setLoading(refs.mineList, '正在读取你的申请记录……');
    try {
      const data = await api('/mine');
      if (!data || !Array.isArray(data.sites)) throw new Error('申请记录返回格式异常，请稍后重试。');
      if (!data.sites.length) {
        setEmpty(refs.mineList, '你还没有提交过申请。完成上方表单，留下一颗属于你的星。', '填写申请', () => {
          const input = $<HTMLInputElement>('#site-form input[name="url"]');
          if (input) input.focus();
        });
        return;
      }
      clear(refs.mineList);
      refs.mineList.setAttribute('aria-busy', 'false');
      data.sites.forEach((site) => refs.mineList.append(createMineCard(site)));
    } catch (error) {
      setError(refs.mineList, friendlyError(error), loadMine);
    }
  }

  function footerCode(site?: Pick<PublicSite, 'number'>): string {
    if (!site || !validNumber(site.number)) return '';
    const origin = window.location.origin === 'null' ? '' : window.location.origin;
    const href = `${origin}/${site.number}.html`;
    const escapeHtml = (value: unknown): string => safeString(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(formatNumber(site.number))}</a>`;
  }

  function syncSearchUrl(value: string): void {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set('search', value);
    else url.searchParams.delete('search');
    url.hash = 'public-query';
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }

  function updateFooterCode() {
    const code = byId('footer-code', false);
    if (code) code.textContent = footerCode();
  }

  async function submitSite(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!state.user) {
      openAuth('login');
      return;
    }
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const formStatus = byId('site-form-status');
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const formData = new FormData(form);
    const number = safeString(formData.get('number')).trim();
    const url = safeString(formData.get('url')).trim();
    const name = safeString(formData.get('name')).trim();
    const webmasterName = safeString(formData.get('webmasterName')).trim();
    const description = safeString(formData.get('description')).trim();
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    if (!validNumber(number) || !url || !name || !webmasterName) {
      formStatus.textContent = '请先选择八位空闲号码，并填写网站网址、网站名称和站长名称。';
      formStatus.classList.add('error');
      return;
    }
    setButtonBusy(submit, true, '创建申请中…');
    try {
      await api('/sites', { method: 'POST', body: { number, url, name, webmasterName, description } });
      form.reset();
      state.selectedNumber = '';
      syncSelectedNumber();
      byId('description-count').textContent = '0';
      showToast('申请已创建。请复制下方悬挂代码，放到网站并发布，再提交审核。');
      await loadMine();
      await loadNumbers();
    } catch (error) {
      formStatus.textContent = friendlyError(error);
      formStatus.classList.add('error');
      showToast(friendlyError(error), 'error');
      if (error instanceof ServerApiError && error.status === 409) await loadNumbers();
    } finally {
      setButtonBusy(submit, false);
    }
  }

  function createAdminCard(site: AdminSite): HTMLElement {
    const card = createElement('article', { className: 'site-card admin-card' });
    const head = createElement('div', { className: 'site-card-head' }, [
      numberBlock(site, true),
      statusBadge('pending')
    ]);
    card.append(head, siteBody(site));
    const email = safeString(site && site.email).trim();
    if (email) card.append(createElement('p', { className: 'admin-applicant' }, [
      createElement('strong', { text: '申请人：' }),
      document.createTextNode(email)
    ]));
    card.append(metadata([
      { label: '创建于', value: formatDate(site.createdAt) },
      { label: '送审于', value: formatDate(site.submittedAt) }
    ]));
    card.append(hangingCode(site));
    const visit = createElement('a', { className: 'button button-outline button-small', text: '打开申请网站，人工检查 ↗', href: safeWebsiteUrl(site.url || site.domain), attributes: { target: '_blank', rel: 'noopener noreferrer' } });
    card.append(visit);
    const confirm = createElement('input', { type: 'checkbox', ariaLabel: '我已人工打开网站并确认悬挂了该编号链接' });
    const confirmation = createElement('label', { className: 'manual-confirmation' }, [confirm, createElement('span', { text: '我已人工打开网站，并确认悬挂了上方编号链接且指向本站。' })]);
    card.append(confirmation);
    const actions = createElement('div', { className: 'admin-card-actions' });
    const approve = makeButton('通过申请', 'button approve-button', async () => {
      if (!confirm.checked) { showToast('请先人工查看申请网站并勾选确认。', 'error'); return; }
      setButtonBusy(approve, true, '审核中…');
      try {
        await api(`/admin/sites/${encodeURIComponent(safeString(site.id))}/approve`, { method: 'POST', body: { confirmed: true } });
        showToast('申请已通过，并加入公开名录。');
        await loadAdmin();
        await loadPublic();
      } catch (error) {
        showToast(friendlyError(error), 'error');
      } finally {
        setButtonBusy(approve, false);
        approve.disabled = !confirm.checked;
      }
    });
    approve.disabled = true;
    confirm.addEventListener('change', () => { approve.disabled = !confirm.checked; });
    const reject = makeButton('退回申请', 'button reject-button', () => {
      byId<HTMLInputElement>('reject-site-id').value = safeString(site && site.id);
      const reasonInput = byId<HTMLFormElement>('reject-form').querySelector<HTMLTextAreaElement>('[name="reason"]');
      if (reasonInput) reasonInput.value = '';
      setAuthError('reject-error');
      openDialog(refs.rejectDialog);
      window.setTimeout(() => reasonInput?.focus(), 30);
    });
    actions.append(approve, reject);
    card.append(actions);
    return card;
  }

  async function loadAdmin() {
    if (!(state.user && state.user.isAdmin)) return;
    setLoading(refs.adminList, '正在读取待审核申请……');
    refs.pendingCount.textContent = '读取中…';
    try {
      const data = await api('/admin/sites?status=pending');
      if (!data || !Array.isArray(data.sites)) throw new Error('审核列表返回格式异常，请稍后重试。');
      refs.pendingCount.textContent = `${formatCount(data.sites.length)} 份`;
      if (!data.sites.length) {
        setEmpty(refs.adminList, '目前没有待审核申请。慢一点也很好。');
        return;
      }
      clear(refs.adminList);
      refs.adminList.setAttribute('aria-busy', 'false');
      data.sites.forEach((site) => refs.adminList.append(createAdminCard(site)));
    } catch (error) {
      refs.pendingCount.textContent = '—';
      setError(refs.adminList, friendlyError(error), loadAdmin);
    }
  }

  async function submitReject(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const reason = safeString(new FormData(form).get('reason')).trim();
    const id = safeString(new FormData(form).get('siteId')).trim();
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    setAuthError('reject-error');
    if (!reason) {
      setAuthError('reject-error', '请写下退回原因。');
      return;
    }
    setButtonBusy(submit, true, '提交中…');
    try {
      await api(`/admin/sites/${encodeURIComponent(id)}/reject`, { method: 'POST', body: { reason } });
      closeDialog(refs.rejectDialog);
      showToast('申请已退回，原因已发送到申请人的控制台。');
      await loadAdmin();
    } catch (error) {
      setAuthError('reject-error', friendlyError(error));
    } finally {
      setButtonBusy(submit, false);
    }
  }

  async function submitLogin(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const data = new FormData(form);
    const email = safeString(data.get('email')).trim();
    const password = safeString(data.get('password'));
    setAuthError('login-error');
    setButtonBusy(submit, true, '登录中…');
    try {
      const result = await api('/login', { method: 'POST', body: { email, password } });
      if (!result || !result.user) throw new Error('登录响应缺少账户信息，请稍后重试。');
      state.user = result.user;
      updateAuthUI();
      closeDialog(refs.authDialog);
      form.reset();
      showToast(`欢迎回来，${safeString(state.user.name).trim() || '星屿旅人'}。`);
      showView('dashboard');
    } catch (error) {
      setAuthError('login-error', friendlyError(error));
    } finally {
      setButtonBusy(submit, false);
    }
  }

  async function submitRegister(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const data = new FormData(form);
    const email = safeString(data.get('email')).trim();
    const name = safeString(data.get('name')).trim();
    const password = safeString(data.get('password'));
    const passwordConfirm = safeString(data.get('passwordConfirm'));
    setAuthError('register-error');
    if (!email || Array.from(name).length < 2 || Array.from(name).length > 40 || Array.from(password).length < 10 || Array.from(password).length > 128) {
      setAuthError('register-error', '请填写有效邮箱；昵称需为 2–40 字，密码需为 10–128 个字符。');
      return;
    }
    if (password !== passwordConfirm) {
      setAuthError('register-error', '两次输入的密码不一致。');
      return;
    }
    setButtonBusy(submit, true, '创建中…');
    try {
      const result = await api('/register', { method: 'POST', body: { email, password, name } });
      if (!result || !result.user) throw new Error('注册响应缺少账户信息，请稍后重试。');
      state.user = result.user;
      updateAuthUI();
      closeDialog(refs.authDialog);
      form.reset();
      showToast('账户已创建，欢迎来到星屿。');
      showView('dashboard');
    } catch (error) {
      setAuthError('register-error', friendlyError(error));
    } finally {
      setButtonBusy(submit, false);
    }
  }

  function wireEvents() {
    byId('login-button')?.addEventListener('click', () => openAuth('login'));
    byId('register-button')?.addEventListener('click', () => openAuth('register'));
    byId('auth-close')?.addEventListener('click', () => closeDialog(refs.authDialog));
    byId('reject-close')?.addEventListener('click', () => closeDialog(refs.rejectDialog));
    byId('login-tab')?.addEventListener('click', () => switchAuth('login'));
    byId('register-tab')?.addEventListener('click', () => switchAuth('register'));
    byId<HTMLFormElement>('login-form')?.addEventListener('submit', submitLogin);
    byId<HTMLFormElement>('register-form')?.addEventListener('submit', submitRegister);
    byId<HTMLFormElement>('reject-form')?.addEventListener('submit', submitReject);
    byId<HTMLFormElement>('site-form')?.addEventListener('submit', submitSite);
    byId('refresh-mine-button')?.addEventListener('click', loadMine);
    byId('refresh-admin-button')?.addEventListener('click', loadAdmin);
    byId('dashboard-logout-button')?.addEventListener('click', logout);
    byId('hero-apply-button')?.addEventListener('click', () => scrollToSection('number-selection'));
    byId('refresh-numbers-button')?.addEventListener('click', () => loadNumbers());
    byId<HTMLButtonElement>('number-continue-button')?.addEventListener('click', continueApplication);
    byId<HTMLFormElement>('number-quick-form')?.addEventListener('submit', event => {
      event.preventDefault();
      const suffix = byId<HTMLInputElement>('quick-number-suffix').value.trim();
      if (!/^\d{1,3}$/.test(suffix)) { numberStatus('请输入 0–999 的尾号。', true); return; }
      quickChooseNumber(`2027${byId<HTMLSelectElement>('quick-number-group').value}${suffix.padStart(3, '0')}`);
    });
    byId<HTMLFormElement>('number-full-form')?.addEventListener('submit', event => {
      event.preventDefault();
      quickChooseNumber(byId<HTMLInputElement>('quick-number-full').value.trim());
    });
    byId('announcement-close')?.addEventListener('click', () => byId('announcement-close').closest<HTMLElement>('.announcement')?.setAttribute('hidden', ''));
    byId('description-count')?.closest('label')?.querySelector('textarea')?.addEventListener('input', (event) => {
      const textarea = event.currentTarget;
      if (textarea instanceof HTMLTextAreaElement) byId('description-count').textContent = String(textarea.value.length);
    });
    byId<HTMLFormElement>('public-search-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      state.publicSearch = safeString(refs.searchInput.value).trim();
      syncSearchUrl(state.publicSearch);
      state.publicPage = 1;
      loadPublic(1);
    });
    $$<HTMLAnchorElement>('.main-nav a, .brand, .footer-brand').forEach((link) => {
      link.addEventListener('click', (event) => {
        const view = link.dataset.view;
        const section = link.dataset.scroll;
        if (isView(view)) {
          event.preventDefault();
          showView(view);
        } else if (section) {
          event.preventDefault();
          scrollToSection(section);
        }
      });
    });
    [refs.authDialog, refs.rejectDialog].forEach((dialog) => {
      dialog?.addEventListener('click', (event) => {
        if (event.target === dialog) closeDialog(dialog);
      });
    });
  }

  async function init() {
    byId('current-year').textContent = String(new Date().getFullYear());
    updateFooterCode();
    wireEvents();
    updateAuthUI();
    const initialSearch = new URLSearchParams(window.location.search).get('search')?.trim() || '';
    state.publicSearch = initialSearch.slice(0, 120);
    refs.searchInput.value = state.publicSearch;
    loadNumbers(0, 1);
    await loadSession();
    loadPublic(1);
    if (window.location.hash === '#public-query' || state.publicSearch) scrollToSection('public-query');
  }

  init();
})();
