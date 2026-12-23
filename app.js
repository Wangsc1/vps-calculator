const $ = (id) => document.getElementById(id);
const els = Object.fromEntries([
  'price', 'currency', 'currencySymbol', 'priceCny', 'tradeDate', 'dueDate', 'currencyRate',
  'remainingCny', 'remainingOriginal', 'daysRemaining', 'dueCaption',
  'remainingProgressBar', 'remainingPercent',
  'exportRenewalAmount', 'exportRenewalCycle', 'exportTradeDate', 'exportRateInfo', 'exportDealBadge', 'exportSale', 'exportPremium',
  'premium', 'salePrice', 'toast', 'themeButton', 'calculator',
  'copyDetails', 'exportImage', 'imageDialog', 'imageStage', 'generatedImage',
  'downloadImage', 'nativeShare', 'closeDialog', 'githubLink', 'imageStatus'
].map((id) => [id, $(id)]));

const cycleButtons = [...document.querySelectorAll('#cycleOptions button')];
const resultPanel = els.calculator.querySelector('.result-panel');
const valueMain = resultPanel.querySelector('.value-main');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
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
let valuation;
let manualSale = null; // null means automatic; a sale of zero is explicit.
let adjustment = 0;    // Signed premium from legacy URLs, in cents.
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
  return [id, label];
}));

const moneyFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 12, useGrouping: false });
const fmt = (cents) => moneyFormat.format(cents / 100);
const decimal = (cents) => (cents / 100).toFixed(2);

function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

// All monetary results are integer cents. Round only after applying both
// the day fraction and the full exchange rate, never an intermediate amount.
function roundCents(value) {
  const magnitude = Math.abs(value);
  return Math.sign(value) * Math.round(magnitude + magnitude * Number.EPSILON);
}

function readAmount(input) {
  const value = input.valueAsNumber;
  if (!Number.isFinite(value)) return null;
  const cents = roundCents(value * 100);
  if (value < 0 || !Number.isSafeInteger(cents)) {
    input.value = '0';
    return 0;
  }
  return cents;
}

function showToast(text) {
  els.toast.textContent = text;
  els.toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => els.toast.classList.remove('show'), 1800);
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    let copied = false;
    try {
      area.select();
      copied = document.execCommand('copy');
    } catch (_) {
      // Some browsers disable both clipboard APIs.
    } finally {
      area.remove();
    }
    if (!copied) return showToast('复制失败，请检查剪贴板权限');
  }
  showToast(message);
}

function setCycle(days) {
  cycleDays = cycleNames[days] ? days : 365;
  cycleButtons.forEach((button) => {
    const active = Number(button.dataset.days) === cycleDays;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function loadState(reset = false) {
  if (reset || performance.getEntriesByType('navigation')[0]?.type === 'reload') {
    history.replaceState(null, '', location.pathname);
  }
  const params = new URLSearchParams(location.search);
  for (const id of ['price', 'tradeDate', 'dueDate', 'salePrice']) {
    els[id].value = params.get(id) ?? '';
  }
  els.currency.value = params.get('currency') || 'USD';
  if (!els.currency.value) els.currency.value = 'USD';
  setCycle(Number(params.get('cycle')));
  manualSale = readAmount(els.salePrice);
  const premium = roundCents(Number(params.get('premium')) * 100);
  adjustment = manualSale === null && Number.isSafeInteger(premium) ? premium : 0;
  if (!els.tradeDate.value) els.tradeDate.value = localDateString();
  if (!els.dueDate.value) {
    const due = new Date();
    due.setFullYear(due.getFullYear() + 1);
    els.dueDate.value = localDateString(due);
  }
}

function updateCurrencyUi() {
  els.currencySymbol.textContent = els.currency.value;
  els.currencyRate.textContent = exchangeRate === null ? '正在获取汇率…' : rateText();
}

function estimate(price, days, cycle, rate) {
  return {
    price, days,
    original: roundCents(price * days / cycle),
    renewal: rate === null ? null : roundCents(price * rate),
    remaining: rate === null ? null : roundCents(price * days * rate / cycle)
  };
}

function calculate() {
  // Date inputs expose UTC midnight, so a calendar day is always 24 hours here.
  const duration = els.dueDate.valueAsNumber - els.tradeDate.valueAsNumber;
  const days = Number.isFinite(duration) ? Math.max(0, duration / MS_DAY) : 0;
  valuation = estimate(readAmount(els.price) ?? 0, days, cycleDays, exchangeRate);
  renderValue(valuation);
  updateDeal();
}

function renderValue({ price, days, original, remaining, renewal }) {
  for (const id of ['tradeDate', 'dueDate']) {
    const parts = els[id].value.split('-');
    dateDisplays[id].textContent = parts.length === 3
      ? `${parts[0]}年${Number(parts[1])}月${Number(parts[2])}日`
      : '选择日期';
  }
  const hasRate = remaining !== null;
  const percent = Math.min(1, days / cycleDays) * 100;
  els.priceCny.textContent = `≈ ¥${hasRate ? fmt(renewal) : '—'}`;
  els.exportRenewalAmount.textContent = `${fmt(price)} ${els.currency.value}`;
  els.exportRenewalCycle.textContent = cycleNames[cycleDays];
  els.exportTradeDate.textContent = els.tradeDate.value ? `${els.tradeDate.value} 交易` : '';
  els.exportRateInfo.textContent = hasRate ? `汇率 · ${rateText()}` : '汇率获取中';
  els.remainingProgressBar.style.width = `${percent.toFixed(1)}%`;
  els.remainingPercent.textContent = `${Math.round(percent)}%`;
  const amount = hasRate ? fmt(remaining) : '—';
  const originalText = fmt(original);
  valueMain.toggleAttribute('data-long', amount.length > 8);
  valueMain.toggleAttribute('data-wide', amount.length > 11 || originalText.length > 15);
  if (amount !== els.remainingCny.textContent) {
    els.remainingCny.textContent = amount;
    if (hasRate && !reducedMotion.matches) {
      els.remainingCny.getAnimations().forEach((anim) => anim.cancel());
      els.remainingCny.animate([{ transform: 'translateY(4px)', opacity: .76 },
        { transform: 'translateY(0)', opacity: 1 }], { duration: 180, easing: 'ease-out' });
    }
  }
  els.remainingOriginal.textContent = `≈ ${originalText} ${els.currency.value}`;
  els.daysRemaining.textContent = String(days);
  els.dueCaption.textContent = els.dueDate.value || '未选择';
  for (const id of ['copyDetails', 'exportImage', 'premium', 'salePrice']) els[id].disabled = !hasRate;
}

function updateDeal() {
  const { remaining } = valuation;
  const ready = remaining !== null;
  const sale = ready ? manualSale ?? Math.max(0, remaining + adjustment) : null;
  const premium = ready ? sale - remaining : null;
  valuation.sale = sale;
  valuation.premium = premium;
  if (document.activeElement !== els.salePrice) {
    els.salePrice.value = ready ? decimal(sale) : '';
  }
  els.premium.value = ready ? decimal(premium) : '';
  resultPanel.toggleAttribute('data-large-deal', ready && Math.max(decimal(sale).length, els.premium.value.length) > 10);
  els.exportDealBadge.hidden = !ready;
  if (!ready) return;
  els.exportSale.textContent = decimal(sale);
  els.exportPremium.textContent = decimal(premium);
  els.exportDealBadge.textContent = premium > 0 ? '溢价转让' : premium < 0 ? '折价转让' : '原价转让';
  els.exportDealBadge.dataset.state = premium > 0 ? 'premium' : premium < 0 ? 'discount' : 'par';
}

async function fetchRate(attempt = 0) {
  clearTimeout(rateRetryTimer);
  rateRetryTimer = 0;
  const code = els.currency.value;
  const requestId = ++rateRequestId;
  if (attempt === 0) {
    exchangeRate = code === 'CNY' ? 1 : null;
    updateCurrencyUi();
    calculate();
    els.currencyRate.title = code === 'CNY' ? '人民币无需换算' : '正在获取最新汇率';
  }
  if (code === 'CNY') return;

  let data;
  try {
    const res = await fetch(`https://api.frankfurter.dev/v2/rate/${code}/CNY`, {
      cache: 'no-store', signal: AbortSignal.timeout(8000)
    });
    if (requestId !== rateRequestId) return;
    if ([400, 404, 422].includes(res.status)) {
      els.currencyRate.textContent = '暂无汇率，请切换币种';
      els.currencyRate.title = '该币种暂无汇率，请切换币种';
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    if (data.base !== code || data.quote !== 'CNY' || !Number.isFinite(data.rate) || data.rate <= 0) {
      throw new Error('汇率无效');
    }
  } catch (_) {
    if (requestId !== rateRequestId) return;
    els.currencyRate.textContent = '正在重试汇率…';
    els.currencyRate.title = '汇率获取失败，正在自动重试';
    const delay = RATE_RETRY_MS[Math.min(attempt, RATE_RETRY_MS.length - 1)];
    rateRetryTimer = setTimeout(() => fetchRate(attempt + 1), delay);
    return;
  }
  if (requestId !== rateRequestId) return;
  exchangeRate = data.rate;
  updateCurrencyUi();
  els.currencyRate.title = `更新于 ${data.date || '今天'}`;
  calculate();
}

function rateText() {
  return `1 ${els.currency.value} ≈ ${rateFormat.format(exchangeRate)} CNY`;
}

function resultText() {
  const { price, days, original, remaining, renewal, sale, premium } = valuation;
  return [
    '## VPS 剩余价值',
    `- 续费价格：${fmt(price)} ${els.currency.value} / ${cycleNames[cycleDays]}（约 ¥${fmt(renewal)}）`,
    `- 交易日期：${els.tradeDate.value || '-'}`,
    `- 到期日期：${els.dueDate.value || '-'}`,
    `- 剩余：${days} 天，价值 ¥${fmt(remaining)}（约 ${fmt(original)} ${els.currency.value}）`,
    `- 溢价 / 折价：${premium >= 0 ? '+' : ''}¥${fmt(premium)}`,
    `- 售出价格：¥${fmt(sale)}`,
    `- 汇率：${rateText()}`
  ].join('\n');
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
  const color = dark ? '#0d0e18' : '#f5f6fc';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeMode = themeMode;
  document.documentElement.style.colorScheme = theme;
  document.documentElement.style.backgroundColor = color;
  document.querySelector('meta[name="color-scheme"]').content = theme;
  document.querySelector('meta[name="theme-color"]').content = color;
  const label = `外观：${THEME_LABELS[themeMode]}；日间、跟随系统、夜间，点击或拖动切换`;
  els.themeButton.title = label;
  els.themeButton.setAttribute('aria-label', label);
  updateThemeThumb();
}

function toggleTheme(event) {
  if (themeDragMoved) { themeDragMoved = false; return; }
  if (event.detail > 0) {
    const track = themeTrack.getBoundingClientRect();
    const index = Math.floor((event.clientX - track.left) * 3 / track.width);
    setThemeMode(SLIDER_MODES[Math.min(2, Math.max(0, index))]);
    return;
  }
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
    els.remainingCny.getAnimations().forEach((anim) => anim.cancel());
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
  $('reset').addEventListener('click', () => {
    loadState(true);
    fetchRate();
    showToast('计算参数已重置');
  });
  ['price', 'tradeDate', 'dueDate'].forEach((id) => els[id].addEventListener('input', calculate));
  ['tradeDate', 'dueDate'].forEach((id) => els[id].addEventListener('change', calculate));
  els.currency.addEventListener('change', () => fetchRate());
  const retryPendingRate = () => { if (rateRetryTimer) fetchRate(); };
  window.addEventListener('online', retryPendingRate);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) retryPendingRate(); });

  cycleButtons.forEach((btn) => btn.addEventListener('click', () => {
    setCycle(Number(btn.dataset.days));
    calculate();
  }));

  els.salePrice.addEventListener('focus', () => {
    if (manualSale === null) els.salePrice.value = '';
  });
  els.salePrice.addEventListener('input', () => {
    manualSale = readAmount(els.salePrice);
    adjustment = 0;
    updateDeal();
  });
  els.salePrice.addEventListener('blur', updateDeal);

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
  bindEvents();
  // Remove legacy rate caches; every page load requests the provider's latest rate.
  try { localStorage.removeItem('vps-value-rates-v1'); localStorage.removeItem('vps-value-state-v1'); } catch (_) {}
  fetchRate();
  const repo = document.documentElement.dataset.repo;
  if (repo) els.githubLink.href = repo;
}

init();
