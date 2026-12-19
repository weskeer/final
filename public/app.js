'use strict';

const $ = id => document.getElementById(id);
const money = new Intl.NumberFormat('zh-TW', {
  style: 'currency', currency: 'TWD', currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 0, maximumFractionDigits: 2
});
const dates = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short' });
const statusLabels = { open: '開放訂購', upcoming: '即將開始', closed: '已截止' };
const productName = product => product.product_name;
const formatDate = value => value ? dates.format(new Date(value)) : '時間未提供';
const cents = value => Math.round(value * 100);
const amount = value => money.format(value);
const sum = items => items.reduce((total, item) => total + cents(item.price) * item.quantity, 0);
const field = (form, name) => form.elements.namedItem(name);
const editors = new Map();
const tasks = new Set();
let token = sessionStorage.getItem('token') || '';
let viewer = null;
let nextAfterLogin = 'home';
let currentRoute = '';
let noticeRoute;
let routeRequest;
let dateTimer;
let homeGroups = [];
let homeFilter = 'all';
let editor;

function element(tag, text, parent, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  parent?.append(node);
  return node;
}

function link(parent, text, route, className = 'button secondary') {
  const node = element('a', text, parent, className);
  node.href = '#' + route;
  return node;
}

function button(parent, text, handler, className = 'secondary') {
  const node = element('button', text, parent, className);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function notify(message = '', type = '') {
  noticeRoute = message ? location.hash.slice(1) || 'home' : undefined;
  $('message').textContent = message;
  $('notice').classList.toggle('error', type === 'error');
  $('notice').hidden = !message;
}

function formError(form, text = '') {
  const node = form.querySelector('.form-error');
  node.textContent = text;
  node.hidden = !text;
}

function signOut(expired = false) {
  const previous = currentRoute;
  token = '';
  viewer = null;
  editor = undefined;
  editors.clear();
  sessionStorage.removeItem('token');
  sessionStorage.removeItem('uid');
  $('confirmation').close();
  $('login').reset();
  $('register').reset();
  $('search').value = '';
  homeFilter = 'all';
  syncFilters();
  nextAfterLogin = expired && previous && !['login', 'register', 'account'].includes(previous)
    ? previous : 'home';
  go('login', true);
  notify(expired ? '登入已逾時，請重新登入。' : '已登出。', expired ? 'error' : '');
}

async function api(path, { method = 'GET', data, signal } = {}) {
  const requestToken = token;
  const headers = new Headers();
  if (requestToken) headers.set('Authorization', 'Bearer ' + requestToken);
  if (data !== undefined) headers.set('Content-Type', 'application/json');
  let response;
  try {
    response = await fetch('/api' + path, {
      method, headers, signal, body: data === undefined ? undefined : JSON.stringify(data)
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('目前無法連上系統，請檢查網路後再試。');
  }

  const json = await response.json().catch(() => null);
  if (response.status === 401 && requestToken && token === requestToken && path !== '/login') {
    signOut(true);
    throw new DOMException('登入已逾時', 'AbortError');
  }
  if (!response.ok) {
    throw Object.assign(new Error(json?.error || '目前無法完成操作，請稍後再試。'), { status: response.status });
  }
  if (json === null) throw new Error('系統回應異常，請再試一次。');
  return json;
}

function show(id, route = id) {
  for (const section of $('main').querySelectorAll(':scope > section')) section.hidden = section.id !== id;
  $('navigation').hidden = !viewer;
  $('headerActions').hidden = !viewer;
  $('accountLink').textContent = viewer?.name || '會員';
  const nav = route === 'detail' ? 'home' : route;
  for (const link of document.querySelectorAll('[data-nav], #accountLink')) {
    const selected = (link.dataset.nav ?? 'account') === nav;
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function focusHeading(section) {
  section.querySelector('h1[tabindex="-1"], h2[tabindex="-1"]')?.focus({ preventScroll: true });
}

function go(route, replace = false) {
  if (replace) {
    history.replaceState(null, '', '#' + route);
    void renderRoute();
  } else if (location.hash === '#' + route) {
    void renderRoute();
  } else {
    location.hash = route;
  }
}

function routeState(target, text, action, kind = 'p') {
  target.replaceChildren();
  const card = element('div', undefined, target, 'panel empty');
  const label = element(kind, text, card);
  if (action) action(card);
  return label;
}

function busyState(target) {
  routeState(target, '載入中…').setAttribute('role', 'status');
}

function errorState(target, error) {
  const label = routeState(target, error.message, card => {
    button(card, '重新載入', () => void renderRoute());
  });
  label.setAttribute('role', 'alert');
}

function status(group) {
  if (!group) return 'unknown';
  const now = Date.now();
  if (now < Date.parse(group.start_date)) return 'upcoming';
  if (now >= Date.parse(group.end_date)) return 'closed';
  return 'open';
}

function watchDates(groups, redraw) {
  clearTimeout(dateTimer);
  const now = Date.now();
  let next = Infinity;
  for (const group of groups.filter(Boolean)) {
    for (const date of [group.start_date, group.end_date]) {
      const time = Date.parse(date);
      if (time > now && time < next) next = time;
    }
  }
  if (Number.isFinite(next)) {
    dateTimer = setTimeout(() => {
      redraw();
      watchDates(groups, redraw);
    }, Math.min(2147483647, next - now + 15));
  }
}

function badge(parent, group) {
  const value = status(group);
  return element('span', statusLabels[value] || '團購已無法查看', parent, 'badge ' + value);
}

function groupHeading(parent, title, group, level = 'h2') {
  const top = element('div', undefined, parent, 'card-top');
  const heading = element(level, title, top);
  if (level === 'h1') heading.tabIndex = -1;
  badge(top, group);
}

function scheduleText(parent, group) {
  element('p', '開始 ' + formatDate(group.start_date), parent, 'meta');
  element('p', '截止 ' + formatDate(group.end_date), parent, 'meta');
}

function syncFilters() {
  for (const control of $('filters').querySelectorAll('button')) {
    control.setAttribute('aria-pressed', String(control.dataset.filter === homeFilter));
  }
}

function renderHome() {
  const target = $('groups');
  target.replaceChildren();
  $('homeTools').hidden = !homeGroups.length;
  const keyword = $('search').value.trim().toLocaleLowerCase('zh-TW');
  const priority = { open: 0, upcoming: 1, closed: 2 };
  const list = homeGroups.filter(group => {
    const names = [group.group_name, ...group.products.map(productName)];
    return (homeFilter === 'all' || status(group) === homeFilter)
      && names.some(name => name.toLocaleLowerCase('zh-TW').includes(keyword));
  }).sort((a, b) => {
    const state = status(a);
    return priority[state] - priority[status(b)]
      || (state === 'closed' ? Date.parse(b.end_date) - Date.parse(a.end_date)
        : state === 'upcoming' ? Date.parse(a.start_date) - Date.parse(b.start_date)
          : Date.parse(a.end_date) - Date.parse(b.end_date));
  });
  if (!list.length) {
    routeState(target, homeGroups.length ? '找不到符合條件的團購。' : '目前還沒有團購。', card => {
      if (homeGroups.length) button(card, '清除篩選', () => {
        $('search').value = '';
        homeFilter = 'all';
        syncFilters();
        renderHome();
        $('search').focus();
      });
      else link(card, '發起團購', 'create', 'button primary');
    });
  }
  for (const group of list) {
    const card = element('article', undefined, target, 'card');
    groupHeading(card, group.group_name, group);
    const info = element('div', undefined, card);
    scheduleText(info, group);
    element('p', group.products.map(productName).join('、'), card);
    const actions = element('div', undefined, card, 'actions');
    link(actions, '查看商品', 'groups/' + group._id);
    if (group.creator_id === viewer._id) element('span', '你發起的團購', actions, 'hint');
  }
}

function orderLines(parent, order) {
  const list = element('ul', undefined, parent, 'order-lines');
  for (const item of order.items) {
    const row = element('li', undefined, list);
    element('span', item.product_name + ' × ' + item.quantity, row);
    element('span', amount(cents(item.price) * item.quantity / 100), row, 'amount');
  }
}

function confirmAction(title, message, label, kind = 'danger') {
  const dialog = $('confirmation');
  $('confirmTitle').textContent = title;
  $('confirmText').textContent = message;
  $('confirmAction').textContent = label;
  $('confirmAction').className = kind;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

async function destructive(key, control, { title, message, label, path, done, success }) {
  if (tasks.has(key) || $('confirmation').open) return;
  tasks.add(key);
  const originalRoute = currentRoute;
  const requestToken = token;
  try {
    if (!await confirmAction(title, message, label) || token !== requestToken) return;
    control.disabled = true;
    await api(path, { method: 'DELETE' });
    if (token !== requestToken || currentRoute !== originalRoute) return;
    done();
    notify(success);
  } catch (error) {
    if (error.name !== 'AbortError' && currentRoute === originalRoute) notify(error.message, 'error');
  } finally {
    tasks.delete(key);
    control.disabled = false;
  }
}

function cancelOrder(control, group) {
  return destructive('order:' + group._id, control, {
    title: '取消訂單？',
    message: '你在「' + group.group_name + '」訂購的所有商品都會取消。',
    label: '確認取消訂單',
    path: '/groups/' + group._id + '/order',
    done: () => go('mine'),
    success: '訂單已取消。'
  });
}

function renderOrders(orders) {
  const target = $('orders');
  target.replaceChildren();
  if (!orders.length) {
    routeState(target, '你目前沒有訂單。', card => link(card, '瀏覽團購', 'home', 'button primary'));
  }
  for (const order of orders) {
    const group = order.group_buying_id;
    const card = element('article', undefined, target, 'card');
    groupHeading(card, group?.group_name || '原團購已無法查看', group);
    if (group) element('p', '截止 ' + formatDate(group.end_date), card, 'meta');
    orderLines(card, order);
    element('p', '合計 ' + amount(order.total_amount), card, 'amount');
    if (group) {
      const actions = element('div', undefined, card, 'actions');
      link(actions, status(group) === 'open' ? '修改訂單' : '查看團購', 'groups/' + group._id + '?from=mine');
      if (status(group) === 'open') button(actions, '取消訂單', event => cancelOrder(event.currentTarget, group), 'quiet-danger');
    }
  }
}

function renderManage(groups) {
  const target = $('owned');
  target.replaceChildren();
  if (!groups.length) {
    routeState(target, '你目前還沒有發起團購。', card => link(card, '發起團購', 'create', 'button primary'));
  }
  for (const group of groups) {
    const card = element('article', undefined, target, 'card');
    groupHeading(card, group.group_name, group);
    const info = element('div', undefined, card);
    scheduleText(info, group);
    element('p', group.products.length + ' 項商品 · ' + group.order_count + ' 筆訂單', card);
    const actions = element('div', undefined, card, 'actions');
    link(actions, '訂單統計', 'manage/' + group._id + '/orders', 'button primary');
    link(actions, '編輯團購', 'manage/' + group._id + '/edit');
    if (!group.order_count) button(actions, '刪除團購', event => {
      void destructive('group:' + group._id, event.currentTarget, {
        title: '刪除團購？',
        message: '「' + group.group_name + '」及其商品將從團購列表移除。',
        label: '確認刪除團購',
        path: '/groups/' + group._id,
        done: () => go('manage'),
        success: '團購已刪除。'
      });
    }, 'quiet-danger');
    else element('p', '已有訂單，無法刪除。', card, 'hint');
  }
}

function renderDetail(group, target, from) {
  target.replaceChildren();
  const heading = element('div', undefined, target, 'page-heading');
  groupHeading(heading, group.group_name, group, 'h1');
  const stateBadge = heading.querySelector('.badge');
  const grid = element('div', undefined, target, 'detail-grid');
  const form = element('form', undefined, grid, 'panel stack');
  element('h2', '商品', form);
  const details = element('aside', undefined, grid, 'panel stack');
  element('h2', '團購時間', details);
  scheduleText(details, group);

  const isOwner = group.creator_id === viewer._id;
  const previousOrder = group.my_order;
  const inputs = [];
  if (isOwner) link(details, '查看訂單統計', 'manage/' + group._id + '/orders');
  const reason = element('p', undefined, details, 'hint');
  const receipt = previousOrder && element('div', undefined, details, 'stack receipt');
  if (receipt) {
    element('h3', '你的訂單', receipt);
    orderLines(receipt, previousOrder);
    element('p', '合計 ' + amount(previousOrder.total_amount), receipt, 'amount');
  }
  for (const product of group.products) {
    const row = element('div', undefined, form, 'quantity-row');
    const label = element('label', product.product_name, row);
    element('span', amount(product.price) + '／件', label, 'hint');
    if (!isOwner) {
      const input = element('input', undefined, row);
      input.id = 'quantity-' + product._id;
      input.setAttribute('aria-label', product.product_name + '數量');
      Object.assign(input, { type: 'number', inputMode: 'numeric', min: 0, max: 999, step: 1, name: product._id });
      input.value = previousOrder?.items.find(item => item.product_id === product._id)?.quantity ?? '0';
      label.htmlFor = input.id;
      inputs.push({ input, product });
    }
  }

  const refresh = button(details, '重新載入商品', () => void renderRoute());
  refresh.hidden = true;
  const feedback = element('p', '', form, 'form-error');
  feedback.setAttribute('role', 'alert');
  feedback.hidden = true;
  const totalRow = element('div', undefined, form, 'total-row');
  element('span', '合計', totalRow);
  const total = element('output', undefined, totalRow, 'amount');
  total.setAttribute('aria-live', 'polite');
  const actions = element('div', undefined, form, 'actions');
  const submit = element('button', previousOrder ? '儲存訂單修改' : '送出訂單', actions, 'primary');
  submit.type = 'submit';
  const cancel = previousOrder && button(actions, '取消訂單', event => cancelOrder(event.currentTarget, group), 'quiet-danger');

  function items() {
    return inputs.filter(({ input }) => input.validity.valid && Number(input.value) > 0)
      .map(({ input, product }) => ({
        product_id: product._id, price: product.price, name: product.product_name, quantity: Number(input.value)
      }));
  }

  function refreshTotal() {
    const result = sum(items());
    total.value = Number.isSafeInteger(result) ? amount(result / 100) : '金額過高';
    totalRow.hidden = status(group) !== 'open' || isOwner;
  }

  function refreshAvailability() {
    const state = status(group);
    const editable = !isOwner && state === 'open';
    stateBadge.className = 'badge ' + state;
    stateBadge.textContent = statusLabels[state];
    for (const { input } of inputs) {
      input.hidden = !editable;
      input.disabled = !editable;
    }
    if (receipt) receipt.hidden = editable;
    actions.hidden = !editable;
    reason.textContent = isOwner ? '發起人可在訂單統計查看訂購情況。'
      : state === 'closed' ? '團購已截止，訂單已鎖定。'
        : state === 'upcoming' ? '開始後即可訂購。' : '每項商品可選 0 至 999 件。截止前可修改或取消訂單。';
    refreshTotal();
  }

  form.addEventListener('input', () => {
    formError(form);
    refreshTotal();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (status(group) !== 'open' || isOwner) return refreshAvailability();
    const selected = items().map(({ product_id, quantity, price, name }) => ({
      product_id, quantity, expected_price: price, expected_name: name
    }));
    if (!selected.length) return formError(form, '請至少選擇一項商品。');
    return submitForm(form, async () => {
      try {
        await api('/groups/' + group._id + '/order', { method: 'PUT', data: { items: selected } });
      } catch (error) {
        if (error.status === 409) refresh.hidden = false;
        throw error;
      }
      if (currentRoute !== 'groups/' + group._id + (from === 'mine' ? '?from=mine' : '')) return;
      go('mine');
      notify(previousOrder ? '訂單已更新。' : '已成功送出訂單。');
    }, cancel ? [cancel] : []);
  });
  refreshAvailability();
  watchDates([group], refreshAvailability);
}

function localDate(value) {
  const date = new Date(value);
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function newDraft() {
  const now = new Date();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  return {
    group_name: '', start_date: localDate(now), end_date: localDate(tomorrow),
    products: [{ product_name: '', price: '' }]
  };
}

function editableValues(group) {
  return {
    group_name: group.group_name, start_date: localDate(group.start_date),
    end_date: localDate(group.end_date),
    products: group.products.map(product => ({ ...product, price: String(product.price) }))
  };
}

function captureEditor() {
  const form = $('groupForm');
  return {
    group_name: field(form, 'group_name').value,
    start_date: field(form, 'start_date').value,
    end_date: field(form, 'end_date').value,
    products: [...$('products').children].map(row => ({
      ...(row.dataset.id ? { _id: row.dataset.id } : {}),
      product_name: row.querySelector('[name="product_name"]').value,
      price: row.querySelector('[name="price"]').value
    }))
  };
}

function keepDraft() {
  if (editor && !$('groupForm').hidden) editors.set(editor.key, captureEditor());
}

function updateRemoveButtons() {
  const rows = [...$('products').children];
  for (const [index, row] of rows.entries()) {
    const remove = row.querySelector('button');
    if (!remove) continue;
    remove.disabled = rows.length === 1;
    remove.setAttribute('aria-label', '移除第 ' + (index + 1) + ' 項商品');
  }
}

function addProduct(product, locked = false) {
  const row = element('div', undefined, $('products'), 'product-row');
  if (product._id) row.dataset.id = product._id;
  const name = element('input', undefined, element('label', '商品名稱', row));
  Object.assign(name, { name: 'product_name', required: true, value: product.product_name, disabled: locked });
  const price = element('input', undefined, element('label', '單價（NT$）', row));
  Object.assign(price, { name: 'price', type: 'number', min: 0, step: '0.01', inputMode: 'decimal',
    required: true, value: product.price, disabled: locked });
  if (!locked) button(row, '移除', () => {
    const fallback = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    updateRemoveButtons();
    (fallback?.querySelector('input') || $('addProduct')).focus();
    keepDraft();
  });
  updateRemoveButtons();
  return name;
}

function showEditor(key, group) {
  const locked = Boolean(group && status(group) === 'closed');
  const ordered = Boolean(group?.order_count);
  editor = { key, group, locked, productLocked: locked || ordered };
  const stored = group ? editableValues(group) : newDraft();
  const values = { ...stored, ...editors.get(key) };
  if (editor.productLocked) {
    values.start_date = stored.start_date;
    values.products = stored.products;
  }
  if (locked) values.end_date = stored.end_date;
  const form = $('groupForm');
  $('formTitle').querySelector('h1').textContent = group ? '編輯團購' : '發起團購';
  $('saveGroup').textContent = group ? '儲存變更' : '發起團購';
  const lockedText = locked ? '團購已截止，只能修改團購名稱。'
    : ordered ? '已有訂單，只能修改團購名稱與截止時間。' : '';
  $('groupLock').textContent = lockedText;
  $('groupLock').hidden = !lockedText;
  for (const name of ['group_name', 'start_date', 'end_date']) {
    field(form, name).value = values[name];
  }
  field(form, 'start_date').disabled = locked || ordered;
  field(form, 'end_date').disabled = locked;
  $('products').replaceChildren();
  for (const product of values.products) addProduct(product, editor.productLocked);
  $('addProduct').hidden = editor.productLocked;
  formError(form);
  $('editorState').replaceChildren();
  form.hidden = false;
}

async function submitForm(form, perform, related = []) {
  if (form.dataset.busy) return;
  form.dataset.busy = 'true';
  const submit = form.querySelector('button[type="submit"]');
  const label = submit.textContent;
  const submittedRoute = currentRoute;
  submit.disabled = true;
  submit.textContent = '處理中…';
  for (const control of related) control.disabled = true;
  formError(form);
  try {
    await perform();
  } catch (error) {
    if (error.name !== 'AbortError' && currentRoute === submittedRoute && form.isConnected && !form.closest('section')?.hidden) {
      formError(form, error.message);
    }
  } finally {
    delete form.dataset.busy;
    // The editor can be opened on another route while the previous save is in flight.
    if (form !== $('groupForm') || submit.textContent === '處理中…') submit.textContent = label;
    submit.disabled = false;
    for (const control of related) control.disabled = false;
  }
}

function displayStats(group, orders) {
  const target = $('statsContent');
  target.replaceChildren();
  const heading = element('div', undefined, target, 'page-heading');
  groupHeading(heading, group.group_name + ' · 訂單統計', group, 'h1');
  element('p', '截止 ' + formatDate(group.end_date), heading);

  const metrics = element('dl', undefined, target, 'stats-grid');
  const counts = new Map();
  let totalQuantity = 0;
  let totalCents = 0;
  for (const order of orders) {
    totalCents += cents(order.total_amount);
    for (const item of order.items) {
      totalQuantity += item.quantity;
      const key = item.product_id || item.product_name;
      const entry = counts.get(key) || { name: item.product_name, quantity: 0, cents: 0 };
      entry.quantity += item.quantity;
      entry.cents += cents(item.price) * item.quantity;
      counts.set(key, entry);
    }
  }
  for (const [label, value] of [['訂單數', orders.length], ['商品件數', totalQuantity], ['訂單總額', amount(totalCents / 100)]]) {
    const card = element('div', undefined, metrics, 'panel');
    element('dt', label, card);
    element('dd', String(value), card);
  }

  const content = element('div', undefined, target, 'stats-content');
  if (!orders.length) {
    routeState(content, '目前還沒有訂單。');
    return;
  }
  const summary = element('div', undefined, content, 'panel stack');
  const summaryTitle = element('h2', '商品數量統計', summary);
  summaryTitle.id = 'productStatsTitle';
  const scroller = element('div', undefined, summary, 'table-scroll');
  const table = element('table', undefined, scroller);
  table.setAttribute('aria-labelledby', summaryTitle.id);
  const header = table.createTHead().insertRow();
  for (const name of ['商品', '數量', '小計']) element('th', name, header).scope = 'col';
  const tableBody = table.createTBody();
  for (const entry of counts.values()) {
    const row = tableBody.insertRow();
    row.insertCell().textContent = entry.name;
    row.insertCell().textContent = entry.quantity;
    row.insertCell().textContent = amount(entry.cents / 100);
  }
  element('h2', '訂購明細', content);
  const cards = element('div', undefined, content, 'cards');
  for (const order of orders) {
    const card = element('article', undefined, cards, 'card');
    element('h3', order.user_id?.name || '會員資料已無法查看', card);
    if (order.updatedAt) element('p', '更新 ' + formatDate(order.updatedAt), card, 'meta');
    orderLines(card, order);
    element('p', '合計 ' + amount(order.total_amount), card, 'amount');
  }
}

function renderAccount() {
  const target = $('accountContent');
  target.replaceChildren();
  const details = element('dl', undefined, target);
  for (const [name, value] of [['姓名', viewer.name], ['帳號', viewer.username], ['聯絡電話', viewer.phone]]) {
    element('dt', name, details);
    element('dd', value || '未提供', details);
  }
  button(target, '登出', () => signOut());
}

function showAuth(route) {
  const register = route === 'register';
  show('authPage');
  $('authTitle').textContent = register ? '註冊會員' : '登入';
  $('login').hidden = register;
  $('register').hidden = !register;
  const switcher = $('authSwitch');
  switcher.textContent = register ? '已有帳號？ ' : '還沒有帳號？ ';
  link(switcher, register ? '登入' : '註冊會員', register ? 'login' : 'register', 'inline');
  formError($('register'));
  formError($('login'));
  focusHeading($('authPage'));
}

async function renderRoute() {
  routeRequest?.abort();
  routeRequest = new AbortController();
  const signal = routeRequest.signal;
  clearTimeout(dateTimer);
  const route = location.hash.slice(1) || 'home';
  currentRoute = route;
  if (noticeRoute && noticeRoute !== route) notify();

  if (!viewer && token) {
    try {
      viewer = await api('/me', { signal });
      if (signal.aborted) return;
    } catch (error) {
      if (error.name === 'AbortError') return;
      showAuth('login');
      notify(error.message, 'error');
      return;
    }
  }
  if (!viewer) {
    if (!['login', 'register'].includes(route)) {
      nextAfterLogin = route === 'account' ? 'home' : route;
      go('login', true);
      return;
    }
    showAuth(route);
    return;
  }

  const parts = route.split('?');
  const path = parts[0];
  const parameters = new URLSearchParams(parts[1]);
  const detailMatch = /^groups\/([0-9a-f]{24})$/i.exec(path);
  const manageMatch = /^manage\/([0-9a-f]{24})\/(edit|orders)$/i.exec(path);
  const options = { signal };
  let target;
  try {
    if (path === 'home') {
      show('home');
      focusHeading($('home'));
      $('homeTools').hidden = true;
      target = $('groups');
      busyState(target);
      const groups = await api('/groups', options);
      if (signal.aborted) return;
      homeGroups = groups;
      renderHome();
      watchDates(groups, renderHome);
    } else if (path === 'mine' || path === 'manage') {
      show(path);
      focusHeading($(path));
      const mine = path === 'mine';
      target = $(mine ? 'orders' : 'owned');
      busyState(target);
      const data = await api(mine ? '/orders' : '/groups?owned=1', options);
      if (signal.aborted) return;
      const redraw = () => mine ? renderOrders(data) : renderManage(data);
      redraw();
      watchDates(mine ? data.map(order => order.group_buying_id) : data, redraw);
    } else if (detailMatch) {
      const from = parameters.get('from') === 'mine' ? 'mine' : 'home';
      show('detail', from);
      $('detailBack').href = '#' + from;
      $('detailBack').textContent = from === 'mine' ? '‹ 返回我的訂單' : '‹ 返回團購列表';
      target = $('detailContent');
      busyState(target);
      const group = await api('/groups/' + detailMatch[1], options);
      if (signal.aborted) return;
      renderDetail(group, target, from);
      focusHeading($('detail'));
    } else if (path === 'create' || manageMatch?.[2] === 'edit') {
      show('create', manageMatch ? 'manage' : 'create');
      $('groupForm').hidden = true;
      $('formTitle').querySelector('h1').textContent = manageMatch ? '編輯團購' : '發起團購';
      let group;
      if (manageMatch) {
        target = $('editorState');
        busyState(target);
        group = await api('/groups/' + manageMatch[1], options);
        if (signal.aborted) return;
        if (group.creator_id !== viewer._id) throw new Error('這項操作僅限團購發起人。');
      }
      showEditor(path, group);
      focusHeading($('create'));
    } else if (manageMatch?.[2] === 'orders') {
      show('stats', 'manage');
      target = $('statsContent');
      busyState(target);
      const base = '/groups/' + manageMatch[1];
      const [group, orders] = await Promise.all([api(base, options), api(base + '/orders', options)]);
      if (signal.aborted) return;
      displayStats(group, orders);
      watchDates([group], () => displayStats(group, orders));
      focusHeading($('stats'));
    } else if (path === 'account') {
      show('account');
      renderAccount();
      focusHeading($('account'));
    } else {
      go('home', true);
    }
  } catch (error) {
    if (error.name !== 'AbortError' && !signal.aborted) {
      if (target) errorState(target, error);
      else notify(error.message, 'error');
    }
  }
}

for (const [formId, endpoint] of [['login', '/login'], ['register', '/register']]) {
  const form = $(formId);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    void submitForm(form, async () => {
      const session = await api(endpoint, { method: 'POST', data: values });
      if (currentRoute !== formId) return;
      token = session.token;
      viewer = session.user;
      sessionStorage.setItem('token', token);
      sessionStorage.setItem('uid', viewer._id);
      form.reset();
      const destination = nextAfterLogin;
      nextAfterLogin = 'home';
      go(destination, true);
      notify(formId === 'register' ? '註冊成功，已登入。' : '');
    });
  });
}

$('groupForm').addEventListener('input', () => {
  keepDraft();
  formError($('groupForm'));
});

$('groupForm').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const record = editor;
  const values = captureEditor();
  void submitForm(form, async () => {
    const data = { group_name: values.group_name };
    const group = record.group;
    const original = group && editableValues(group);
    for (const key of ['start_date', 'end_date']) {
      if (!field(form, key).disabled && (!original || values[key] !== original[key])) {
        const date = new Date(values[key]);
        if (!Number.isFinite(+date)) throw new Error('請選擇有效的開始與截止時間。');
        data[key] = date.toISOString();
      }
    }
    if (!record.productLocked) {
      data.products = values.products.map(product => ({ ...product, price: Number(product.price) }));
    }
    await api('/groups' + (group ? '/' + group._id : ''), { method: group ? 'PUT' : 'POST', data });
    editors.delete(record.key);
    if (currentRoute !== record.key) return;
    editor = undefined;
    go('manage');
    notify(group ? '團購已更新。' : '團購已發起。');
  });
});

$('addProduct').addEventListener('click', () => {
  addProduct({ product_name: '', price: '' }).focus();
  keepDraft();
});

$('resetGroup').addEventListener('click', async () => {
  const record = editor;
  if (!(await confirmAction('重設表單？', '此表單中尚未儲存的變更將被清除。', '重設表單', 'primary'))) return;
  if (record !== editor || currentRoute !== record.key) return;
  editors.delete(record.key);
  showEditor(record.key, record.group);
  field($('groupForm'), 'group_name').focus();
});

$('dismissNotice').addEventListener('click', () => notify());
$('search').addEventListener('input', renderHome);
$('filters').addEventListener('click', event => {
  if (!event.target.dataset.filter) return;
  homeFilter = event.target.dataset.filter;
  syncFilters();
  renderHome();
});
document.querySelector('header').addEventListener('click', event => {
  const anchor = event.target.closest('a[href^="#"]');
  const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
  if (anchor && !modified && anchor.hash === location.hash) {
    event.preventDefault();
    void renderRoute();
  }
});
window.addEventListener('hashchange', () => {
  $('confirmation').close();
  window.scrollTo(0, 0);
  void renderRoute();
});

void renderRoute();
