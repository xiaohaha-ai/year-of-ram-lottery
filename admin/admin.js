'use strict';

const root = document.querySelector('#root');
const details = document.querySelector('#details');
const message = document.querySelector('#message');
const apiBase = '/api/admin/v1/';
const icons = ['gift', 'voucher', 'tea', 'mug', 'ram', 'candle'];
const views = {
  overview: ['活动总览', '查看参与、抽奖和履约进度。'],
  users: ['参与用户', '按微信昵称、OpenID 或用户编号搜索。'],
  records: ['抽奖记录', '查看抽奖结果，按券码查找并核销礼券。'],
  prizes: ['奖品库存', '调整六个转盘奖品的库存、抽取权重及可用状态。'],
  shipping: ['发货管理', '查看实物中奖者提交的收货信息，登记快递单号。'],
};
const status = {
  ACTIVE: ['进行中', 'good'], UPCOMING: ['待开始', 'warn'], ENDED: ['已结束', ''],
  ADDRESS_REQUIRED: ['待填写地址', ''], PENDING: ['待发货', 'warn'], SHIPPED: ['已发货', 'good'],
  UNUSED: ['待核销', 'warn'], USED: ['已核销', 'good'], EXPIRED: ['已过期', ''],
};
const state = { mode: 'demo', rows: [], authenticated: false, sequence: 0 };
const number = new Intl.NumberFormat('zh-CN');
let messageTimer;

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
  ));
}

async function request(path, data) {
  if (window.readLotteryPreview) {
    if (data !== undefined) throw new Error('正式部署后可使用运营功能');
    return window.readLotteryPreview(path);
  }
  const options = { cache: 'no-store' };
  if (data !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch(apiBase + path, options);
  } catch {
    throw new Error('无法连接管理服务，请重试。');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.code !== 0) {
    const error = new Error(body?.message || '管理服务暂时不可用');
    error.status = response.status;
    throw error;
  }
  return body.data;
}

function brand() {
  return '<span class="brand"><img src="../assets/wheel/ram.png" width="42" height="42" alt=""><span><strong>羊年到</strong><small>抽奖管理</small></span></span>';
}

function gate(configured, error = '') {
  state.authenticated = false;
  state.rows = [];
  state.sequence++;
  if (details.open) details.close();
  root.className = 'gate';
  root.innerHTML = `<section id="main" class="gate-card" aria-labelledby="gate-title">
    ${brand()}
    <h1 id="gate-title">${configured ? '运营登录' : '抽奖管理'}</h1>
    <p class="muted">${configured ? '输入运营密码，查看和管理活动数据。' : escape(error || '请用「启动管理后台.command」设置运营密码后打开。')}</p>
    ${configured ? `<form data-form="login">
      <label class="field">运营密码<input name="password" type="password" maxlength="128" required autocomplete="current-password"></label>
      <p class="error" role="alert">${escape(error)}</p>
      <button class="button primary" type="submit">登录</button>
    </form>` : '<button class="button primary" data-action="retry-session">重新连接</button>'}
    <a class="return-link" href="../">返回活动 H5 ↗</a>
  </section>`;
}

async function start() {
  try {
    const session = await request('session');
    state.mode = session.mode;
    if (session.authenticated) enter();
    else gate(session.configured);
  } catch (error) {
    gate(false, error.message);
  }
}

function navUrl(view, params = {}) {
  const query = new URLSearchParams(params);
  if (view !== 'overview') query.set('view', view);
  return new URL('./', location.href).pathname + (query.size ? '?' + query : '');
}

function currentView() {
  const query = new URLSearchParams(location.search);
  const view = query.get('view');
  query.delete('view');
  return [Object.hasOwn(views, view) ? view : 'overview', query];
}

function navLink(view, text, params, extra = '') {
  return `<a data-nav="${view}" href="${escape(navUrl(view, params))}" ${extra}>${text}</a>`;
}

function enter() {
  state.authenticated = true;
  root.className = 'frame';
  const links = Object.entries(views).map(([view, [name]]) => navLink(view, name)).join('');
  root.innerHTML = `<aside class="sidebar">
    ${navLink('overview', brand(), undefined, 'aria-label="羊年到抽奖管理首页"')}
    <nav class="nav" aria-label="后台导航">${links}</nav>
    <div class="sidebar-foot"><a href="../" target="_blank" rel="noopener">打开活动 H5 ↗</a></div>
  </aside>
  <div class="body">
    <header class="topbar"><span class="muted">新春幸运抽奖</span><div class="top-actions">
      ${state.mode === 'pages' ? '<span>网页体验 · 仅显示此浏览器的抽奖记录</span>' : `<span class="mode">${state.mode === 'demo' ? '本地演示' : '微信活动'}</span><button class="button plain" data-action="logout">退出登录</button>`}
    </div></header>
    <main id="main" tabindex="-1"></main>
  </div>`;
  load();
}

function navigate(url) {
  if (location.pathname + location.search !== url) history.pushState(null, '', url);
  window.scrollTo(0, 0);
  load();
}

function pill(key) {
  const entry = status[key];
  return entry ? `<span class="pill ${entry[1]}">${entry[0]}</span>` : '—';
}

function timeText(value) {
  return value ? escape(value.slice(0, 16).replace('T', ' ')) : '—';
}

function prizeIcon(row) {
  return `<span class="prize"><img src="../assets/wheel/${icons[row.slot]}.png" width="31" height="31" loading="lazy" alt="">${escape(row.prize_name ?? row.name)}</span>`;
}

function overview(data) {
  const metrics = [
    ['参与用户', data.users, 'users'], ['累计抽奖', data.total, 'records'],
    ['今日抽奖', data.today], ['待发货', data.pending, 'shipping'],
  ].map(([label, value, link]) => {
    const content = `<span class="metric-label">${label}</span><strong class="metric-value numeric">${number.format(value)}</strong>`;
    return link ? navLink(link, content, undefined, 'class="metric"') : `<div class="metric">${content}</div>`;
  }).join('');
  const chart = data.trend.map(({ date, count }) => `<div class="chart-column" aria-label="${date}，${count} 次">
    <div class="chart-track"><div class="chart-bar"><span class="chart-value numeric">${number.format(count)}</span></div></div>
    <span class="chart-day">${escape(date.slice(5).replace('-', '/'))}</span></div>`).join('');
  const stock = data.prizes.map(row => `<li>${prizeIcon(row)}<span class="small numeric ${row.available ? 'muted' : ''}">${state.mode === 'pages' ? `已抽 ${number.format(row.issued)} 份` : `余 ${number.format(row.available)} 份`}</span></li>`).join('');
  return `<div class="metrics">${metrics}</div><div class="overview">
    <section class="panel"><div class="panel-head"><h2>近 7 天抽奖</h2><span class="muted small">次 · 北京时间</span></div>
    <div class="chart" role="group" aria-label="最近七天抽奖次数">${chart}</div></section>
    <section class="panel" aria-label="当前库存"><div class="panel-head"><h2>${state.mode === 'pages' ? '体验奖品' : '剩余库存'}</h2>${navLink('prizes', '管理奖品 ›')}</div>
    <ul class="inventory-list">${stock}</ul></section>
  </div>`;
}

function selectedSelect(key, label, choices, query) {
  const options = choices.map(([value, name]) => `<option value="${value}" ${(query.get(key) ?? choices[0][0]) === value ? 'selected' : ''}>${name}</option>`).join('');
  return `<select name="${key}" aria-label="${label}">${options}</select>`;
}

function toolbar(view, query) {
  const shipping = view === 'shipping';
  let filter = '';
  if (shipping) {
    filter = selectedSelect('status', '发货状态', [['PENDING', '待发货'], ['ADDRESS_REQUIRED', '待填写地址'], ['SHIPPED', '已发货'], ['ALL', '全部状态']], query);
  } else if (view === 'records') {
    filter = selectedSelect('kind', '奖品类型', [['', '全部奖品'], ['physical', '实物奖品'], ['coupon', '礼券']], query);
  }
  const hint = view === 'users' ? '昵称 / OpenID / 用户编号' : (shipping ? '昵称 / 抽奖编号 / 快递单号' : '昵称 / 抽奖编号 / 礼券券码');
  const params = new URLSearchParams(query);
  params.delete('page');
  const exportLink = shipping || state.mode === 'pages' ? '' : `<a class="button" href="${apiBase}${view}.csv${params.size ? '?' + escape(params) : ''}">导出 CSV</a>`;
  return `<form class="controls" data-form="search" data-view="${view}" role="search">
    <input class="search" name="q" type="search" placeholder="${hint}" aria-label="${hint}" maxlength="100" value="${escape(query.get('q'))}">
    ${filter}<button class="button" type="submit">搜索</button>
    ${query.has('q') || query.has('kind') || query.has('status') ? navLink(view, '清除筛选', undefined, 'class="button plain"') : ''}
    <div class="grow"></div>${exportLink}
  </form>`;
}

function userLabel(row) {
  return escape(row.nickname || (row.openid ? '微信用户' : '预览用户'));
}

const headings = {
  users: ['参与用户', '首次参与', '最近抽奖', '抽奖次数'],
  records: ['奖品 / 编号', '中奖用户', '抽奖时间', '状态', '操作'],
  shipping: ['实物奖品', '中奖用户', '配送状态', '快递单号', '操作'],
  prizes: ['转盘奖品', '总库存', '已抽出', '剩余', '权重', '状态', '操作'],
};

function rowMarkup(view, row) {
  if (view === 'users') {
    return `<tr><td><strong class="record-title">${userLabel(row)}</strong><span class="record-sub mono">${escape(row.openid || row.id)}</span></td>
      <td class="nowrap">${timeText(row.joined)}</td><td class="nowrap">${timeText(row.last_draw)}</td><td class="numeric">${number.format(row.draws)}</td></tr>`;
  }
  if (view === 'prizes' && state.mode === 'pages') return `<tr><td>${prizeIcon(row)}</td><td>${number.format(row.issued)}</td></tr>`;
  if (view === 'prizes') {
    const activityStatus = !row.enabled ? '<span class="pill">停用</span>' : !row.weight || !row.available ? '<span class="pill warn">不可抽取</span>' : '<span class="pill good">可抽取</span>';
    return `<tr><td>${prizeIcon(row)}</td><td class="numeric">${number.format(row.stock)}</td><td class="numeric">${number.format(row.issued)}</td>
      <td class="numeric">${number.format(row.available)}</td><td class="numeric">${number.format(row.weight)}</td><td>${activityStatus}</td>
      <td class="right"><button class="button action" data-action="prize" data-id="${row.slot}" aria-label="编辑${escape(row.name)}">编辑</button></td></tr>`;
  }
  const prize = `<td>${prizeIcon(row)}<span class="record-sub mono">${escape(row.coupon_code || row.record_id)}</span></td>`;
  if (view === 'shipping') {
    return `<tr>${prize}<td>${userLabel(row)}</td><td>${pill(row.shipping_status)}</td><td class="mono">${escape(row.tracking || '—')}</td>
      <td class="right">${row.shipping_status === 'ADDRESS_REQUIRED' ? '—' : `<button class="button action" data-action="shipment" data-id="${escape(row.record_id)}">${row.shipping_status === 'PENDING' ? '处理发货' : '查看详情'}</button>`}</td></tr>`;
  }
  return `<tr>${prize}<td>${userLabel(row)}</td><td class="nowrap">${timeText(row.created_at)}</td><td>${pill(row.shipping_status || row.state)}</td>
    <td class="right">${row.state === 'UNUSED' && state.mode !== 'pages' ? `<button class="button action" data-action="redeem" data-id="${escape(row.record_id)}">核销</button>` : '—'}</td></tr>`;
}

function table(view, rows) {
  const labels = view === 'prizes' && state.mode === 'pages' ? ['体验奖品', '已抽出'] : headings[view];
  const cols = labels.map(label => `<th scope="col"${label === '操作' ? ' class="right"' : ''}>${label}</th>`).join('');
  const items = rows.map(row => rowMarkup(view, row)).join('') || `<tr><td class="state-text" colspan="${labels.length}">暂无符合条件的${view === 'users' ? '用户' : '记录'}</td></tr>`;
  return `<div class="table-scroll" role="region" aria-label="${views[view][0]}表格" tabindex="0"><table><thead><tr>${cols}</tr></thead><tbody>${items}</tbody></table></div>`;
}

function pagination(view, data, query) {
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  function link(text, page, enabled) {
    if (!enabled) return `<button class="button" disabled>${text}</button>`;
    const params = new URLSearchParams(query);
    params.set('page', page);
    return navLink(view, text, params, 'class="button"');
  }
  return `<footer class="paging"><span class="small numeric">共 ${number.format(data.total)} 条</span><div class="paging-controls">
    ${link('上一页', data.page - 1, data.page > 1)}<span class="small numeric">${data.page} / ${pages}</span>
    ${link('下一页', data.page + 1, data.page < pages)}</div></footer>`;
}

async function load() {
  if (!state.authenticated) return;
  const [view, query] = currentView();
  const sequence = ++state.sequence;
  const main = document.querySelector('#main');
  const [title, description] = views[view];
  const subtitle = state.mode === 'pages' ? { overview: '在同一浏览器打开活动 H5 完成一次抽奖，即可在这里看到记录。', users: '仅显示本浏览器的体验用户。', records: '仅统计点击抽奖产生的记录，首次赠送的体验奖品除外。', prizes: '查看各奖品的体验抽取数量。正式库存由运营后台管理。', shipping: '收货信息和快递单号由正式活动后台管理。' }[view] : description;
  document.title = `${title} · 羊年到抽奖管理`;
  document.querySelectorAll('.nav a').forEach(link => {
    if (link.dataset.nav === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  main.innerHTML = `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-action"></div></div>
    <div id="content"><div class="panel state-text" role="status">正在读取数据…</div></div>`;
  state.rows = [];
  try {
    const data = await request(view + (query.size ? '?' + query : ''));
    if (sequence !== state.sequence) return;
    const content = main.querySelector('#content');
    if (view === 'overview') {
      main.querySelector('.heading-action').innerHTML = pill(data.activity);
      content.innerHTML = overview(data);
      const max = Math.max(1, ...data.trend.map(entry => entry.count));
      content.querySelectorAll('.chart-bar').forEach((bar, index) => {
        bar.style.setProperty('--height', `${data.trend[index].count / max * 83}%`);
      });
    } else if (view === 'prizes') {
      state.rows = data;
      content.innerHTML = `<div class="panel">${table(view, data)}</div>`;
    } else {
      state.rows = data.rows;
      content.innerHTML = `<div class="panel">${toolbar(view, query)}${table(view, data.rows)}${pagination(view, data, query)}</div>`;
    }
  } catch (error) {
    if (sequence !== state.sequence) return;
    if (error.status === 401) gate(true, '登录已过期，请重新输入运营密码。');
    else main.querySelector('#content').innerHTML = `<div class="panel state-text" role="alert">${escape(error.message)} <button class="button" data-action="refresh">刷新</button></div>`;
  }
}

function notify(text) {
  message.textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { message.textContent = ''; }, 3500);
}

function dialog(title, html) {
  details.innerHTML = `<header class="dialog-head"><h2 id="details-title">${title}</h2><button class="button plain" data-action="close-detail" aria-label="关闭详情">关闭</button></header>
    <div class="dialog-body">${html}</div>`;
  details.showModal();
}

function editPrize(row) {
  dialog(`编辑${escape(row.name)}`, `<form data-form="prize" data-id="${row.slot}">
    <label class="field">总库存（已抽出 ${row.issued} 份）<input type="number" name="stock" min="${row.issued}" max="1000000" value="${row.stock}" required></label>
    <label class="field">抽取权重<input type="number" name="weight" min="0" max="10000" value="${row.weight}" required></label>
    <p class="muted small">仅有剩余库存且已启用的奖品参与抽取。权重为 0 时暂停抽取。</p>
    <label class="check"><input type="checkbox" name="enabled" ${row.enabled ? 'checked' : ''}>启用奖品</label>
    <p class="error" role="alert"></p><button class="button primary" type="submit">保存配置</button>
  </form>`);
}

function editShipping(row) {
  const items = [['奖品', row.prize_name], ['收货人', row.name], ['手机号', row.phone], ['详细地址', row.address]];
  if (row.shipping_status === 'SHIPPED') items.push(['快递公司', row.carrier], ['快递单号', row.tracking]);
  const info = `<dl class="dialog-data">${items.map(([label, value]) => `<dt>${label}</dt><dd>${escape(value || '—')}</dd>`).join('')}</dl>`;
  const form = row.shipping_status === 'PENDING' ? `<form data-form="shipment" data-id="${escape(row.record_id)}">
    <label class="field">快递公司<input name="carrier" maxlength="40" required></label>
    <label class="field">快递单号<input name="tracking" maxlength="60" required></label>
    <p class="error" role="alert"></p><button class="button primary" type="submit">确认已发货</button>
  </form>` : '';
  dialog(row.shipping_status === 'PENDING' ? '登记发货' : '发货详情', info + form);
}

function redeemCoupon(row) {
  dialog('确认核销礼券', `<p>礼券 <strong>${escape(row.coupon_code)}</strong> 核销后，中奖用户将看到「已使用」。</p>
    <form data-form="redeem" data-id="${escape(row.record_id)}"><p class="error" role="alert"></p>
      <button class="button primary" type="submit">确认核销</button></form>`);
}

document.addEventListener('click', async event => {
  const link = event.target.closest('a[data-nav]');
  if (link && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    navigate(new URL(link.href).pathname + new URL(link.href).search);
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'retry-session') return start();
  if (action === 'refresh') return load();
  if (action === 'close-detail') return details.close();
  if (action === 'logout') {
    button.disabled = true;
    try {
      await request('logout', {});
      gate(true);
    } catch (error) {
      if (error.status === 401) gate(true);
      else notify(error.message);
    } finally {
      button.disabled = false;
    }
    return;
  }
  const row = state.rows.find(item => String(item.record_id ?? item.slot) === button.dataset.id);
  if (!row) return;
  if (action === 'prize') editPrize(row);
  else if (action === 'shipment') editShipping(row);
  else if (action === 'redeem') redeemCoupon(row);
});

document.addEventListener('change', event => {
  if (event.target.matches('form[data-form="search"] select')) event.target.form.requestSubmit();
});

document.addEventListener('submit', async event => {
  const form = event.target;
  const kind = form.dataset.form;
  if (!kind) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  if (kind === 'search') {
    const query = new URLSearchParams(Object.entries(data).filter(([, value]) => value.trim()));
    navigate(navUrl(form.dataset.view, query));
    return;
  }
  const button = form.querySelector('[type="submit"]');
  const feedback = form.querySelector('.error');
  feedback.textContent = '';
  button.disabled = true;
  try {
    if (kind === 'login') {
      await request('login', data);
      enter();
      return;
    }
    if (kind === 'prize') {
      await request('prizes', { slot: Number(form.dataset.id), stock: Number(data.stock), weight: Number(data.weight), enabled: data.enabled === 'on' });
      notify('奖品配置已保存');
    } else if (kind === 'shipment') {
      await request('shipping', { ...data, record_id: form.dataset.id });
      notify('发货信息已登记');
    } else if (kind === 'redeem') {
      await request('redeem', { record_id: form.dataset.id });
      notify('礼券已核销');
    }
    details.close();
    load();
  } catch (error) {
    if (kind !== 'login' && error.status === 401) gate(true, '登录已过期，请重新输入运营密码。');
    else feedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

details.addEventListener('close', () => {
  if (!details.open) details.replaceChildren();
});
window.addEventListener('popstate', load);
window.addEventListener('storage', event => {
  if (state.mode === 'pages' && (event.key === demoKey || event.key === null)) load();
});
start();
