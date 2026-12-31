(() => {
  'use strict';

  const API_ROOT = '/api';
  const state = {
    user: null,
    publicPage: 1,
    publicSearch: '',
    publicData: null,
    toastTimer: null,
    currentView: 'home'
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const byId = (id) => document.getElementById(id);

  const refs = {
    home: byId('home-view'),
    dashboard: byId('dashboard-view'),
    admin: byId('admin-view'),
    accountActions: byId('account-actions'),
    publicList: byId('public-site-list'),
    publicPagination: byId('public-pagination'),
    statApproved: byId('stat-approved'),
    statResults: byId('stat-results'),
    searchInput: byId('search-input'),
    mineList: byId('mine-site-list'),
    adminList: byId('admin-list'),
    pendingCount: byId('pending-count'),
    authDialog: byId('auth-dialog'),
    rejectDialog: byId('reject-dialog'),
    toast: byId('toast')
  };

  function safeString(value) {
    if (value === null || value === undefined) return '';
    return typeof value === 'string' ? value : String(value);
  }

  function createElement(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = safeString(options.text);
    if (options.id) node.id = options.id;
    if (options.type) node.type = options.type;
    if (options.href) node.href = options.href;
    if (options.title) node.title = options.title;
    if (options.name) node.name = options.name;
    if (options.value !== undefined) node.value = safeString(options.value);
    if (options.autocomplete) node.autocomplete = options.autocomplete;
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

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function friendlyError(error) {
    if (!error) return '请求没有完成，请稍后再试。';
    if (error.name === 'TypeError' || /failed to fetch|networkerror|load failed/i.test(error.message || '')) {
      return '暂时无法连接服务端，请检查网络后重试。';
    }
    return error.message || '请求没有完成，请稍后再试。';
  }

  async function api(path, options = {}) {
    const config = {
      method: options.method || 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' }
    };
    if (options.body !== undefined || !['GET', 'HEAD'].includes(config.method)) {
      config.headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(options.body === undefined ? {} : options.body);
    }
    const response = await fetch(`${API_ROOT}${path}`, config);
    let payload = null;
    try {
      payload = await response.json();
    } catch (_) {
      payload = null;
    }
    if (!response.ok) {
      const message = payload && typeof payload.error === 'string'
        ? payload.error
        : `服务端返回 ${response.status}，请稍后再试。`;
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function showToast(message, kind = 'normal') {
    clearTimeout(state.toastTimer);
    refs.toast.textContent = safeString(message);
    refs.toast.classList.toggle('is-error', kind === 'error');
    refs.toast.classList.add('is-visible');
    state.toastTimer = window.setTimeout(() => refs.toast.classList.remove('is-visible'), 4200);
  }

  function setLoading(container, message) {
    if (!container) return;
    clear(container);
    container.setAttribute('aria-busy', 'true');
    const loading = createElement('div', { className: 'loading-state', attributes: { role: 'status' } }, [
      createElement('span', { className: 'loading-mark', attributes: { 'aria-hidden': 'true' } }),
      createElement('p', { text: message })
    ]);
    container.append(loading);
  }

  function setError(container, message, retry) {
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

  function setEmpty(container, message, actionText, action) {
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

  function formatCount(value) {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) && number >= 0 ? new Intl.NumberFormat('zh-CN').format(number) : '—';
  }

  function formatDate(value) {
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

  function formatNumber(value) {
    const raw = safeString(value).trim();
    if (!raw) return '星屿备 · 编号待生成';
    if (/星屿备/.test(raw)) return raw;
    if (/^\d+$/.test(raw)) return `星屿备 ${raw.padStart(6, '0')} 号`;
    return raw;
  }

  function safeWebsiteUrl(value) {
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

  function websiteNode(domain) {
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

  function statusBadge(status) {
    const labels = { pending: '待验证 / 待审核', approved: '已通过', rejected: '已退回' };
    const value = safeString(status).toLowerCase();
    return createElement('span', {
      className: `status-badge ${value}`,
      text: labels[value] || '状态待同步'
    });
  }

  function numberBlock(site, beforeApproved = false) {
    const number = createElement('div', { className: 'site-number', text: formatNumber(site && site.number) });
    const note = beforeApproved
      ? '这是申请编号，不是已备案；通过前不会公开。'
      : '本站非官方纪念编号，不代表工信部备案。';
    number.append(createElement('span', { className: 'site-number-note', text: note }));
    return number;
  }

  function siteBody(site) {
    const body = createElement('div', { className: 'site-card-body' });
    body.append(websiteNode(site && site.domain));
    const name = safeString(site && site.name).trim();
    if (name) body.append(createElement('h3', { className: 'site-name', text: name }));
    const description = safeString(site && site.description).trim();
    if (description) body.append(createElement('p', { className: 'site-description', text: description }));
    return body;
  }

  function metadata(items) {
    const row = createElement('div', { className: 'site-meta' });
    items.filter((item) => item && item.value).forEach((item) => {
      row.append(createElement('span', { text: `${item.label} ${item.value}` }));
    });
    return row;
  }

  function renderPublicSites(data) {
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

  function renderPagination(data) {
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

  async function loadPublic(page = state.publicPage) {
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

  function setAuthError(id, message = '') {
    const node = byId(id);
    if (node) node.textContent = safeString(message);
  }

  function openDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function switchAuth(mode) {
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

  function openAuth(mode = 'login') {
    switchAuth(mode);
    openDialog(refs.authDialog);
    window.setTimeout(() => {
      const input = $(mode === 'register' ? '#register-panel input' : '#login-panel input');
      if (input) input.focus();
    }, 30);
  }

  function makeButton(text, className, handler, type = 'button') {
    const button = createElement('button', { className, type, text });
    if (handler) button.addEventListener('click', handler);
    return button;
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

  function showView(view) {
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
    $$('.main-nav a').forEach((link) => {
      link.setAttribute('aria-current', link.dataset.view === view && view === 'home' ? 'page' : 'false');
    });
    if (view === 'dashboard') loadMine();
    if (view === 'admin') loadAdmin();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function scrollToSection(id) {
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

  function setButtonBusy(button, busy, busyText = '处理中…') {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalText) button.dataset.originalText = button.textContent;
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

  function copyText(value, successMessage = '已复制到剪贴板。') {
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

  function dnsRecord(site) {
    const host = safeString(site && site.verificationHost).trim();
    const value = safeString(site && site.verificationValue).trim();
    const wrapper = createElement('div', { className: 'dns-record' });
    const title = createElement('div', { className: 'dns-record-title' }, [
      createElement('span', { text: '添加一条 TXT 记录' }),
      createElement('span', { text: 'DNS' })
    ]);
    wrapper.append(title);
    if (!host && !value) {
      wrapper.append(createElement('p', { className: 'dns-help', text: '验证记录暂未从服务端返回，请稍后刷新申请记录。' }));
      return wrapper;
    }
    const rows = [
      ['主机', host || '服务端未返回'],
      ['类型', 'TXT'],
      ['值', value || '服务端未返回']
    ];
    rows.forEach(([label, text]) => {
      const copy = makeButton('复制', 'copy-button', () => copyText(text, `${label}已复制。`));
      wrapper.append(createElement('div', { className: 'dns-record-row' }, [
        createElement('span', { className: 'dns-record-label', text: label }),
        createElement('code', { className: 'dns-record-value', text }),
        copy
      ]));
    });
    wrapper.append(createElement('p', { className: 'dns-help', text: '请在域名服务商后台保存后，等待 DNS 生效，再点击「验证 DNS」。' }));
    return wrapper;
  }

  function createMineCard(site) {
    const status = safeString(site && site.status).toLowerCase();
    const card = createElement('article', { className: 'site-card mine-site-card' });
    const badge = statusBadge(status);
    if (status === 'pending') badge.textContent = site.verifiedAt ? '已验证 · 待审核' : '待 DNS 验证';
    const head = createElement('div', { className: 'site-card-head' }, [
      numberBlock(site, status !== 'approved'),
      badge
    ]);
    card.append(head, siteBody(site));
    card.append(metadata([
      { label: '提交于', value: formatDate(site && site.createdAt) },
      { label: '验证于', value: status === 'approved' ? formatDate(site && site.verifiedAt) : '' }
    ]));
    if (status === 'pending') {
      card.append(dnsRecord(site));
    }
    if (status === 'rejected') {
      const reason = safeString(site && site.rejectionReason).trim() || '管理员没有附上退回原因，请联系站点维护者。';
      card.append(createElement('div', { className: 'rejection-note' }, [
        createElement('strong', { text: '退回原因' }),
        createElement('span', { text: reason })
      ]));
    }
    const footer = createElement('div', { className: 'site-card-footer' });
    const footerText = status === 'approved'
      ? '已通过 DNS 验证与人工审核，已进入公开名录。'
      : status === 'rejected'
        ? '可删除这份申请，修改后重新提交。'
        : '完成 DNS 验证后，管理员才可以审核。';
    footer.append(createElement('span', { className: 'quiet-note', text: footerText }));
    const actions = createElement('div', { className: 'site-card-actions' });
    if (status === 'pending' && !site.verifiedAt) {
      const verify = makeButton('验证 DNS', 'button button-dark button-small', async () => {
        setButtonBusy(verify, true, '查询 DNS…');
        try {
          await api(`/sites/${encodeURIComponent(safeString(site && site.id))}/verify`, { method: 'POST' });
          showToast('DNS 验证成功，申请已进入审核队列。');
          await loadMine();
        } catch (error) {
          showToast(friendlyError(error), 'error');
        } finally {
          setButtonBusy(verify, false);
        }
      });
      actions.append(verify);
    }
    if (status === 'pending' || status === 'rejected') {
      const remove = makeButton('删除申请', 'button button-quiet button-small delete-button', async () => {
        const confirmed = window.confirm('确定删除这份申请吗？删除后无法恢复。');
        if (!confirmed) return;
        setButtonBusy(remove, true, '删除中…');
        try {
          await api(`/sites/${encodeURIComponent(safeString(site && site.id))}`, { method: 'DELETE' });
          showToast('申请已删除。');
          await loadMine();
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
          const input = $('#site-form input[name="domain"]');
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

  function footerCode(site) {
    const rawOrigin = safeString(window.location.origin);
    const origin = rawOrigin && rawOrigin !== 'null' ? rawOrigin : '';
    const query = safeString(site && (site.domain || site.number)).trim();
    const href = `${origin}/` + (query ? `?search=${encodeURIComponent(query)}` : '') + '#public-query';
    const escapeHtml = value => safeString(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const label = site ? `${formatNumber(site.number)} · 非官方纪念编号` : '星屿备案 · 非官方纪念编号';
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(label)}</a>`;
  }

  function syncSearchUrl(value) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set('search', value);
    else url.searchParams.delete('search');
    url.hash = 'public-query';
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }

  function updateFooterCode() {
    const code = byId('footer-code');
    if (code) code.textContent = footerCode();
  }

  async function submitSite(event) {
    event.preventDefault();
    if (!state.user) {
      openAuth('login');
      return;
    }
    const form = event.currentTarget;
    const formStatus = byId('site-form-status');
    const submit = form.querySelector('button[type="submit"]');
    const formData = new FormData(form);
    const domain = safeString(formData.get('domain')).trim();
    const name = safeString(formData.get('name')).trim();
    const description = safeString(formData.get('description')).trim();
    formStatus.textContent = '';
    formStatus.classList.remove('error');
    if (!domain || !name) {
      formStatus.textContent = '请先填写域名和网站名称。';
      formStatus.classList.add('error');
      return;
    }
    setButtonBusy(submit, true, '提交中…');
    try {
      await api('/sites', { method: 'POST', body: { domain, name, description } });
      form.reset();
      byId('description-count').textContent = '0';
      showToast('申请已创建。请按申请记录中的说明完成 DNS 验证。');
      await loadMine();
    } catch (error) {
      formStatus.textContent = friendlyError(error);
      formStatus.classList.add('error');
      showToast(friendlyError(error), 'error');
    } finally {
      setButtonBusy(submit, false);
    }
  }

  function createAdminCard(site) {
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
      { label: '提交于', value: formatDate(site && site.createdAt) },
      { label: '验证于', value: formatDate(site && site.verifiedAt) }
    ]));
    const actions = createElement('div', { className: 'admin-card-actions' });
    const approve = makeButton('通过申请', 'button approve-button', async () => {
      setButtonBusy(approve, true, '审核中…');
      try {
        await api(`/admin/sites/${encodeURIComponent(safeString(site && site.id))}/approve`, { method: 'POST' });
        showToast('申请已通过，并加入公开名录。');
        await loadAdmin();
      } catch (error) {
        showToast(friendlyError(error), 'error');
      } finally {
        setButtonBusy(approve, false);
      }
    });
    const reject = makeButton('退回申请', 'button reject-button', () => {
      byId('reject-site-id').value = safeString(site && site.id);
      byId('reject-form').querySelector('[name="reason"]').value = '';
      setAuthError('reject-error');
      openDialog(refs.rejectDialog);
      window.setTimeout(() => byId('reject-form').querySelector('[name="reason"]').focus(), 30);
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

  async function submitReject(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const reason = safeString(new FormData(form).get('reason')).trim();
    const id = safeString(new FormData(form).get('siteId')).trim();
    const submit = form.querySelector('button[type="submit"]');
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

  async function submitLogin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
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

  async function submitRegister(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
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
    byId('login-form')?.addEventListener('submit', submitLogin);
    byId('register-form')?.addEventListener('submit', submitRegister);
    byId('reject-form')?.addEventListener('submit', submitReject);
    byId('site-form')?.addEventListener('submit', submitSite);
    byId('refresh-mine-button')?.addEventListener('click', loadMine);
    byId('refresh-admin-button')?.addEventListener('click', loadAdmin);
    byId('dashboard-logout-button')?.addEventListener('click', logout);
    byId('hero-apply-button')?.addEventListener('click', () => showView('dashboard'));
    byId('copy-footer-button')?.addEventListener('click', () => copyText(footerCode(), '页脚 HTML 已复制。'));
    byId('announcement-close')?.addEventListener('click', () => byId('announcement-close').closest('.announcement').setAttribute('hidden', ''));
    byId('description-count')?.closest('label')?.querySelector('textarea')?.addEventListener('input', (event) => {
      byId('description-count').textContent = String(event.target.value.length);
    });
    byId('public-search-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      state.publicSearch = safeString(refs.searchInput.value).trim();
      syncSearchUrl(state.publicSearch);
      state.publicPage = 1;
      loadPublic(1);
    });
    $$('.main-nav a, .brand, .footer-brand').forEach((link) => {
      link.addEventListener('click', (event) => {
        const view = link.dataset.view;
        const section = link.dataset.scroll;
        if (view) {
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
    await loadSession();
    loadPublic(1);
    if (window.location.hash === '#public-query' || state.publicSearch) scrollToSection('public-query');
  }

  init();
})();
