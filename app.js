const $ = (id) => document.getElementById(id);
const els = Object.fromEntries([
  'price', 'currency', 'currencySymbol', 'priceCny', 'tradeDate', 'dueDate', 'currencyRate',
  'remainingCny', 'remainingOriginal', 'daysRemaining', 'dueCaption',
  'remainingProgressBar', 'remainingPercent',
  'exportRenewalAmount', 'exportRenewalCycle', 'exportTradeDate', 'exportRateInfo', 'exportDealBadge',
  'premium', 'salePrice', 'toast', 'themeButton', 'calculator',
  'copyDetails', 'exportImage', 'imageDialog', 'imageStage', 'generatedImage',
  'downloadImage', 'nativeShare', 'closeDialog', 'githubLink', 'imageStatus'
].map((id) => [id, $(id)]));

const cycleButtons = [...document.querySelectorAll('#cycleOptions button')];
const resultPanel = els.calculator.querySelector('.result-panel');
const imageSpinner = els.imageStage.querySelector('.spinner');
const themeTrack = els.themeButton.querySelector('.theme-track');
const themeThumb = els.themeButton.querySelector('.theme-thumb');

const cycleNames = { 30: '月付', 90: '季付', 180: '半年付', 365: '年付', 730: '两年付', 1095: '三年付' };
const MS_DAY = 86400000;
const RATE_RETRY_MS = [2000, 4000, 8000, 15000, 30000];
const THEME_MODES = ['system', 'light', 'dark'];
const SLIDER_MODES = ['light', 'system', 'dark'];
const THEME_LABELS = { system: '跟随系统', light: '日间模式', dark: '夜间模式' };

let cycleDays = 365;
let remainingCny = 0;
let remainingOriginal = 0;
let lastDealEdit = 'premium';
let generatedBlob = null;
let exchangeRate = null;
let rateRequestId = 0;
let rateRetryTimer = 0;
let themeMode = 'system';
let themeDragMoved = false;

const dateDisplays = Object.fromEntries(['tradeDate', 'dueDate'].map((id) => {
  const input = els[id];
  const label = document.createElement('span');
  label.className = 'date-display';
  label.setAttribute('aria-hidden', 'true');
  input.before(label);
  input.parentElement.classList.add('has-date-display');
  return [id, label];
}));

const currentRate = () => (els.currency.value === 'CNY' ? 1 : exchangeRate);

function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseLocalDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmt(value, digits = 2) {
  return Number.isFinite(value)
    ? value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : '0.00';
}

function toNumber(input, fallback = 0) {
  const value = Number.parseFloat(input.value);
  return Number.isFinite(value) ? value : fallback;
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 1800);
}

async function copyText(text, message = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  showToast(message);
}

function loadState() {
  els.price.value = '';
  els.currency.value = 'USD';
  els.premium.value = '';
  els.salePrice.value = '';
  els.tradeDate.value = '';
  els.dueDate.value = '';

  const reloading = performance.getEntriesByType('navigation')[0]?.type === 'reload';
  const params = new URLSearchParams(reloading ? '' : location.search);
  if (reloading) history.replaceState(null, '', location.pathname);

  const state = {};
  for (const key of ['price', 'currency', 'tradeDate', 'dueDate', 'premium', 'salePrice']) {
    if (params.has(key)) state[key] = params.get(key);
  }
  if (params.has('cycle')) state.cycleDays = Number(params.get('cycle'));

  if (state.price != null) els.price.value = state.price;
  if (state.currency && [...els.currency.options].some((o) => o.value === state.currency)) {
    els.currency.value = state.currency;
  }
  if (state.tradeDate) els.tradeDate.value = state.tradeDate;
  if (state.dueDate) els.dueDate.value = state.dueDate;
  if (state.premium != null) els.premium.value = state.premium;
  if (state.salePrice != null) els.salePrice.value = state.salePrice;

  cycleDays = cycleNames[state.cycleDays] ? Number(state.cycleDays) : 365;
  lastDealEdit = state.salePrice != null ? 'sale' : 'premium';
  cycleButtons.forEach((b) => b.classList.toggle('active', Number(b.dataset.days) === cycleDays));
}

function setDefaults() {
  if (!els.tradeDate.value) els.tradeDate.value = localDateString();
  if (!els.dueDate.value) {
    const due = new Date();
    due.setFullYear(due.getFullYear() + 1);
    els.dueDate.value = localDateString(due);
  }
}

function updateCurrencyUi() {
  const code = els.currency.value;
  els.currencySymbol.textContent = code;
  const rate = currentRate();
  const value = document.createElement('span');
  value.className = 'exchange-rate-value';
  value.textContent = Number.isFinite(rate) ? rate.toFixed(4) : '…';
  const caption = document.createElement('span');
  caption.className = 'exchange-rate-caption';
  caption.textContent = '汇率';
  els.currencyRate.replaceChildren('· ', caption, ' ', value, ' CNY');
}

function calculate() {
  for (const id of ['tradeDate', 'dueDate']) {
    const parts = els[id].value.split('-');
    dateDisplays[id].textContent = parts.length === 3
      ? `${parts[0]}年${Number(parts[1])}月${Number(parts[2])}日`
      : '选择日期';
  }

  const price = Math.max(0, toNumber(els.price));
  const rate = currentRate() ?? NaN;
  const hasRate = Number.isFinite(rate);
  const trade = parseLocalDate(els.tradeDate.value);
  const due = parseLocalDate(els.dueDate.value);
  const days = trade && due ? Math.max(0, Math.ceil((due - trade) / MS_DAY)) : 0;
  const ratio = cycleDays ? Math.min(1, Math.max(0, days / cycleDays)) : 0;

  remainingOriginal = cycleDays ? (price / cycleDays) * days : 0;
  remainingCny = remainingOriginal * rate;

  els.priceCny.textContent = `≈ ¥${hasRate ? fmt(price * rate) : '—'}`;
  els.exportRenewalAmount.textContent = `${fmt(price)} ${els.currency.value}`;
  els.exportRenewalCycle.textContent = cycleNames[cycleDays];
  els.exportTradeDate.textContent = els.tradeDate.value ? `${els.tradeDate.value} 交易` : '';
  els.exportRateInfo.textContent = hasRate ? `汇率 · 1 ${els.currency.value} ≈ ${rate.toFixed(4)} CNY` : '汇率获取中';
  els.remainingProgressBar.style.width = `${(ratio * 100).toFixed(1)}%`;
  els.remainingPercent.textContent = `${Math.round(ratio * 100)}%`;
  els.remainingCny.textContent = hasRate ? fmt(remainingCny) : '—';
  els.remainingOriginal.textContent = `≈ ${fmt(remainingOriginal)} ${els.currency.value}`;
  els.daysRemaining.textContent = String(days);
  els.dueCaption.textContent = due ? `${els.dueDate.value} 到期` : '未选择到期日';

  for (const id of ['copyDetails', 'exportImage', 'premium', 'salePrice']) els[id].disabled = !hasRate;
  if (hasRate) syncDealFields();
}

function syncDealFields() {
  if (lastDealEdit === 'sale') {
    const sale = Number.parseFloat(els.salePrice.value);
    els.premium.value = Number.isFinite(sale) ? (sale - remainingCny).toFixed(2) : '';
  } else {
    const premium = Number.parseFloat(els.premium.value);
    const value = Number.isFinite(premium) ? premium : 0;
    if (document.activeElement !== els.salePrice) {
      els.salePrice.value = (remainingCny + value).toFixed(2);
    }
  }
  updateDealBadge();
}

function updateDealBadge() {
  const premium = Number.parseFloat(els.premium.value) || 0;
  els.exportDealBadge.textContent = premium > 0 ? '溢价转让' : premium < 0 ? '折价转让' : '原价转让';
  els.exportDealBadge.dataset.state = premium > 0 ? 'premium' : premium < 0 ? 'discount' : 'par';
}

async function fetchRate(attempt = 0) {
  clearTimeout(rateRetryTimer);
  const code = els.currency.value;
  const requestId = ++rateRequestId;
  if (attempt === 0) {
    exchangeRate = code === 'CNY' ? 1 : null;
    updateCurrencyUi();
    calculate();
  }
  els.currencyRate.title = code === 'CNY' ? '人民币无需换算' : attempt ? '汇率获取失败，正在自动重试' : '正在获取最新汇率';
  if (code === 'CNY') return;

  try {
    const res = await fetch(
      `https://api.frankfurter.dev/v1/latest?from=${encodeURIComponent(code)}&to=CNY`,
      { cache: 'no-store', signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const value = Number(data.rates?.CNY);
    if (!Number.isFinite(value) || value <= 0) throw new Error('汇率无效');
    if (requestId !== rateRequestId) return;
    exchangeRate = Number(value.toFixed(4));
    updateCurrencyUi();
    els.currencyRate.title = `更新于 ${data.date || '今天'}`;
    calculate();
  } catch (_) {
    if (requestId !== rateRequestId) return;
    // Keep the "…" placeholder and retry quietly until the rate arrives.
    els.currencyRate.title = '汇率获取失败，正在自动重试';
    rateRetryTimer = setTimeout(() => fetchRate(attempt + 1), RATE_RETRY_MS[Math.min(attempt, RATE_RETRY_MS.length - 1)]);
  }
}

function resultText() {
  const rate = currentRate();
  const premium = Number.parseFloat(els.premium.value) || 0;
  const sale = toNumber(els.salePrice, remainingCny);
  return `## VPS 剩余价值\n` +
    `- 续费价格：${els.price.value || 0} ${els.currency.value} / ${cycleNames[cycleDays]}（约 ¥${fmt(toNumber(els.price) * rate)}）\n` +
    `- 交易日期：${els.tradeDate.value || '-'}\n- 到期日期：${els.dueDate.value || '-'}\n` +
    `- 剩余：${els.daysRemaining.textContent} 天，价值 ¥${fmt(remainingCny)}（约 ${fmt(remainingOriginal)} ${els.currency.value}）\n` +
    `- 溢价 / 折价：${premium >= 0 ? '+' : ''}¥${fmt(premium)}\n- 售出价格：¥${fmt(sale)}\n` +
    `- 汇率：1 ${els.currency.value} ≈ ${rate.toFixed(4)} CNY`;
}

const systemTheme = matchMedia('(prefers-color-scheme: dark)');

function themeRange() {
  return Math.max(0, themeTrack.clientWidth - themeThumb.offsetWidth - 6);
}

function themeOffset(mode) {
  return (themeRange() * SLIDER_MODES.indexOf(mode)) / 2;
}

function updateThemeThumb() {
  themeThumb.dataset.mode = themeMode;
  els.themeButton.style.setProperty('--theme-x', `${themeOffset(themeMode)}px`);
  els.themeButton.setAttribute('aria-valuenow', String(SLIDER_MODES.indexOf(themeMode)));
  els.themeButton.setAttribute('aria-valuetext', THEME_LABELS[themeMode]);
}

function setThemeMode(mode) {
  try { localStorage.setItem('vps-value-theme', mode); } catch (_) {}
  applyTheme(mode);
}

function applyTheme(mode) {
  themeMode = THEME_MODES.includes(mode) ? mode : 'system';
  const dark = themeMode === 'dark' || (themeMode === 'system' && systemTheme.matches);
  const theme = dark ? 'dark' : 'light';
  const color = dark ? '#0b0c0f' : '#f5f6f8';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeMode = themeMode;
  document.documentElement.style.colorScheme = theme;
  document.documentElement.style.backgroundColor = color;
  document.querySelector('meta[name="color-scheme"]').content = theme;
  document.querySelector('meta[name="theme-color"]').content = color;
  const label = `外观：${THEME_LABELS[themeMode]}；左右拖动或点击切换`;
  els.themeButton.title = label;
  els.themeButton.setAttribute('aria-label', label);
  updateThemeThumb();
}

function toggleTheme() {
  if (themeDragMoved) { themeDragMoved = false; return; }
  setThemeMode(THEME_MODES[(THEME_MODES.indexOf(themeMode) + 1) % THEME_MODES.length]);
}

function initThemeSlider() {
  const button = els.themeButton;
  let drag = null;
  const modeAt = (offset) => SLIDER_MODES[Math.min(2, Math.max(0, Math.round((offset / (themeRange() || 1)) * 2)))];

  button.setAttribute('role', 'slider');
  button.setAttribute('aria-valuemin', '0');
  button.setAttribute('aria-valuemax', '2');

  button.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    drag = { id: event.pointerId, startX: event.clientX, startOffset: themeOffset(themeMode), moved: false, mode: themeMode };
    button.setPointerCapture?.(event.pointerId);
  });

  button.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    button.classList.add('dragging');
    const offset = Math.min(themeRange(), Math.max(0, drag.startOffset + dx));
    button.style.setProperty('--theme-x', `${offset}px`);
    drag.mode = modeAt(offset);
    themeThumb.dataset.mode = drag.mode;
  });

  const finish = (event, cancelled) => {
    if (!drag || event.pointerId !== drag.id) return;
    const finished = drag;
    drag = null;
    button.classList.remove('dragging');
    try { button.releasePointerCapture?.(event.pointerId); } catch (_) {}
    if (!finished.moved) return;
    themeDragMoved = true;
    setTimeout(() => { themeDragMoved = false; }, 80);
    if (cancelled) updateThemeThumb();
    else setThemeMode(finished.mode);
  };

  button.addEventListener('pointerup', (event) => finish(event, false));
  button.addEventListener('pointercancel', (event) => finish(event, true));
  button.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    setThemeMode(SLIDER_MODES[Math.min(2, Math.max(0, SLIDER_MODES.indexOf(themeMode) + step))]);
  });
  window.addEventListener('resize', updateThemeThumb);
}

function initTheme() {
  initThemeSlider();
  let saved = 'system';
  try { saved = localStorage.getItem('vps-value-theme') || 'system'; } catch (_) {}
  applyTheme(saved);
  systemTheme.addEventListener('change', () => { if (themeMode === 'system') applyTheme('system'); });
}

function setImageStatus(text) {
  els.imageStatus.textContent = text;
}

function canCopyImage() {
  return !!(navigator.clipboard?.write && window.ClipboardItem);
}

async function copyImageBlob(source) {
  if (!canCopyImage()) throw new Error('clipboard image unsupported');
  // Keep write() inside the click gesture; Safari accepts a Promise that resolves after rendering.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': source })]);
}

function exportAndCopyImage() {
  const blobPromise = generateImage();
  if (!canCopyImage()) {
    blobPromise.then((blob) => { if (blob) setImageStatus('当前浏览器不支持复制图片，可长按图片保存'); });
    return;
  }
  copyImageBlob(blobPromise.then((blob) => { if (!blob) throw new Error('image failed'); return blob; }))
    .then(() => setImageStatus('图片已复制到剪贴板'))
    .catch(() => blobPromise.then((blob) => { if (blob) setImageStatus('自动复制失败，可长按图片保存'); }));
}

async function generateImage() {
  if (!window.htmlToImage) { showToast('图片模块加载失败，请稍后重试'); return null; }
  generatedBlob = null;
  setImageStatus('正在生成图片…');
  els.imageDialog.showModal();
  els.generatedImage.style.display = 'none';
  imageSpinner.style.display = 'block';

  try {
    updateDealBadge();
    resultPanel.classList.add('exporting-card');
    await document.fonts.ready;
    // Match the canvas to the rendered layout; widening only the clone leaves
    // mobile child columns at their original width and creates blank space.
    const bounds = resultPanel.getBoundingClientRect();
    const width = Math.ceil(bounds.width);
    const height = Math.ceil(bounds.height);
    const bg = getComputedStyle(resultPanel).backgroundColor;
    const dataUrl = await htmlToImage.toPng(resultPanel, {
      pixelRatio: 2,
      cacheBust: true,
      backgroundColor: bg,
      width,
      height,
      style: { boxShadow: 'none', margin: '0' }
    });
    const blob = await (await fetch(dataUrl)).blob();
    generatedBlob = blob;
    const url = URL.createObjectURL(blob);
    if (els.generatedImage.src.startsWith('blob:')) URL.revokeObjectURL(els.generatedImage.src);
    els.generatedImage.src = url;
    els.downloadImage.href = url;
    els.downloadImage.download = `vps-value-${localDateString()}.png`;
    els.generatedImage.style.display = 'block';
    return blob;
  } catch (err) {
    console.error(err);
    els.imageDialog.close();
    showToast('图片生成失败');
    return null;
  } finally {
    resultPanel.classList.remove('exporting-card');
    imageSpinner.style.display = 'none';
  }
}

function bindEvents() {
  ['price', 'tradeDate', 'dueDate'].forEach((id) => els[id].addEventListener('input', calculate));
  ['tradeDate', 'dueDate'].forEach((id) => els[id].addEventListener('change', calculate));
  els.currency.addEventListener('change', () => fetchRate());
  window.addEventListener('online', () => { if (exchangeRate == null) fetchRate(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && exchangeRate == null) fetchRate(); });

  cycleButtons.forEach((btn) => btn.addEventListener('click', () => {
    cycleDays = Number(btn.dataset.days);
    cycleButtons.forEach((b) => b.classList.toggle('active', b === btn));
    calculate();
  }));

  els.salePrice.addEventListener('focus', () => {
    // Clear only the automatic amount before typing begins. Do not intercept
    // native insertion or selection: mobile number keyboards need both intact.
    if (lastDealEdit !== 'sale') els.salePrice.value = '';
  });
  els.salePrice.addEventListener('blur', () => {
    if (lastDealEdit !== 'sale') syncDealFields();
  });
  els.salePrice.addEventListener('input', () => { lastDealEdit = 'sale'; syncDealFields(); });

  els.themeButton.addEventListener('click', toggleTheme);
  els.copyDetails.addEventListener('click', () => copyText(resultText(), '计算结果已复制'));
  els.exportImage.addEventListener('click', exportAndCopyImage);
  els.closeDialog.addEventListener('click', () => els.imageDialog.close());
  els.imageDialog.addEventListener('click', (e) => { if (e.target === els.imageDialog) els.imageDialog.close(); });
  els.nativeShare.addEventListener('click', async () => {
    if (!generatedBlob) return;
    const file = new File([generatedBlob], 'vps-value.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'VPS 剩余价值' }); return; } catch (_) {}
    }
    showToast('当前浏览器不支持图片分享，请下载保存');
  });
}

function init() {
  initTheme();
  loadState();
  setDefaults();
  bindEvents();
  // Remove legacy rate caches; every page load requests the provider's latest rate.
  try { localStorage.removeItem('vps-value-rates-v1'); localStorage.removeItem('vps-value-state-v1'); } catch (_) {}
  fetchRate();
  const repo = document.documentElement.dataset.repo;
  if (repo) els.githubLink.href = repo;
}

init();
