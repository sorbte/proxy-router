/**
 * Popup：全局三态切换 + 当前站点快捷绑定 + 当前页面路由 + 出口 IP 检测。
 * 视觉为复古桌面风格；所有写操作仍通过消息交给 service worker。
 */
import {
  describeMode,
  describeRuleCount,
  escapeHtml,
  levelOfControlText,
  modeById,
  schemeLabel,
} from '../lib/format.js';
import { describeRoute, resolveRoute } from '../lib/route.js';
import { bindingPatternForHost, matchBinding } from '../lib/pac.js';
import { defaultAccountOf, findAccount, ownBinding, STORAGE_KEY } from '../lib/state.js';

const $ = (id) => document.getElementById(id);

const els = {
  normalView: $('normalView'),
  noAccountView: $('noAccountView'),
  segmented: $('segmented'),
  segments: Array.from(document.querySelectorAll('.segment')),
  badge: $('modeBadge'),
  siteCard: $('siteCard'),
  siteHost: $('siteHost'),
  siteChip: $('siteChip'),
  siteSegmented: $('siteSegmented'),
  siteOptions: Array.from(document.querySelectorAll('.site-option')),
  siteAccountRow: $('siteAccountRow'),
  siteAccount: $('siteAccount'),
  siteHint: $('siteHint'),
  siteEffective: $('siteEffective'),
  modeTitle: $('modeTitle'),
  modeDesc: $('modeDesc'),
  ruleChip: $('ruleChip'),
  statusInfo: $('statusInfo'),
  defaultAccountInfo: $('defaultAccountInfo'),
  errorBanner: $('errorBanner'),
  errorText: $('errorText'),
  testBtn: $('testBtn'),
  optionsBtn: $('optionsBtn'),
  testResult: $('testResult'),
  updatedAt: $('updatedAt'),
  refreshBtn: $('refreshBtn'),
  versionText: $('versionText'),
  popupScroll: $('popupScroll'),
  popupScrollThumb: $('popupScrollThumb'),
};

let currentState = null;
let diagnostics = {};
let activeSite = { supported: false, host: '', url: '' };
let busy = false;
let lastTestText = '';
let hintFlashTimer = null;

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      if (!response) {
        reject(new Error('扩展后台没有响应'));
        return;
      }
      resolve(response);
    });
  });
}

function setBusy(value) {
  busy = value;
  els.testBtn.disabled = value;
  els.segments.forEach((btn) => {
    btn.disabled = value;
  });
  els.siteOptions.forEach((btn) => {
    btn.disabled = value || !activeSite.supported;
  });
}

async function waitUntilIdle(timeout = 6000) {
  const started = Date.now();
  while (busy && Date.now() - started < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function showError(message) {
  if (els.errorText) els.errorText.textContent = message || '';
  els.errorBanner.hidden = !message;
}

function formatTime(ts) {
  if (!ts) return '尚未应用';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '—';
  }
}

async function getActiveSite() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.url) return { supported: false, host: '', url: (tab && tab.url) || '' };
    let url;
    try {
      url = new URL(tab.url);
    } catch {
      return { supported: false, host: '', url: tab.url };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { supported: false, host: '', url: tab.url };
    }
    return { supported: true, host: url.hostname.toLowerCase(), url: tab.url };
  } catch (err) {
    return { supported: false, host: '', url: '', error: String((err && err.message) || err) };
  }
}

/* ---------------- 渲染 ---------------- */

function setView(name) {
  els.normalView.hidden = name !== 'normal';
  els.noAccountView.hidden = name !== 'no-account';
}

function renderGlobal() {
  const mode = currentState.mode;
  const modeInfo = modeById(mode);
  const bindings = currentState.bindings || [];

  els.segments.forEach((btn) => {
    const checked = btn.dataset.mode === mode;
    btn.setAttribute('aria-checked', String(checked));
    btn.tabIndex = checked ? 0 : -1;
  });
  els.badge.textContent = modeInfo.label;
  els.badge.dataset.mode = mode;

  const supported = Boolean(activeSite && activeSite.supported);
  const defaultAccount = defaultAccountOf(currentState);
  if (supported) {
    const route = resolveRoute(currentState, activeSite.host);
    els.modeTitle.textContent = '当前页面路由';
    els.modeDesc.textContent = describeRoute(route) || '—';
    els.defaultAccountInfo.textContent = `全局模式：${modeInfo.label} · 默认账户：${
      defaultAccount ? defaultAccount.name : '—'
    }`;
  } else {
    els.modeTitle.textContent = `${modeInfo.label}模式`;
    els.modeDesc.textContent = describeMode(currentState);
    els.defaultAccountInfo.textContent = `默认账户：${defaultAccount ? defaultAccount.name : '—'}`;
  }

  const level = diagnostics.levelOfControl || 'unknown';
  const applied = level === 'controlled_by_this_extension';
  els.statusInfo.textContent = levelOfControlText(level);

  const chips = [];
  if (mode === 'auto') chips.push(describeRuleCount((currentState.whitelist || []).length));
  if (bindings.length) chips.push(`${bindings.length} 条站点绑定`);
  if (chips.length) {
    els.ruleChip.hidden = false;
    els.ruleChip.textContent = chips.join(' · ');
  } else {
    els.ruleChip.hidden = true;
  }

  let error = '';
  if (currentState.lastError && currentState.lastError.message) {
    error = currentState.lastError.message;
  } else if (!applied && level !== 'unknown') {
    error = `代理设置未被本扩展接管（${levelOfControlText(level)}），可能被其他代理扩展或系统策略覆盖。`;
  }
  showError(error);

  els.updatedAt.textContent = currentState.updatedAt
    ? `更新于 ${formatTime(currentState.updatedAt)}`
    : '尚未应用';

  if (lastTestText) {
    els.testResult.hidden = false;
    els.testResult.textContent = lastTestText;
  }
}

function accountOptionsHtml() {
  const accounts = currentState.accounts || [];
  const options = ['<option value="default">走默认</option>'];
  for (const account of accounts) {
    const authSuffix = account.username ? '·认证' : '';
    options.push(
      `<option value="${escapeHtml(account.id)}">${escapeHtml(account.name)}（${escapeHtml(
        `${schemeLabel(account.scheme)}${authSuffix}`,
      )}）</option>`,
    );
  }
  return options.join('');
}

function effectiveRouteText(host) {
  if (!host || !currentState) return '';
  return describeRoute(resolveRoute(currentState, host));
}

function renderSite() {
  if (!currentState) return;
  const supported = Boolean(activeSite && activeSite.supported);
  const host = supported ? activeSite.host : '';
  const boundPattern = supported ? bindingPatternForHost(host) : '';
  els.siteCard.classList.toggle('disabled', !supported);

  if (supported) {
    els.siteHost.textContent = host;
  } else if (activeSite && activeSite.url) {
    els.siteHost.textContent = '当前页面不支持站点绑定';
  } else {
    els.siteHost.textContent = '无法读取当前标签页';
  }

  const own = supported ? ownBinding(boundPattern, currentState.bindings) : null;
  const effective = supported ? matchBinding(host, currentState.bindings) : null;
  const selectedAction = own ? own.action : 'none';

  els.siteOptions.forEach((btn) => {
    btn.disabled = !supported || busy;
    const checked = btn.dataset.binding === selectedAction;
    btn.setAttribute('aria-checked', String(checked));
  });

  const defaultAccount = defaultAccountOf(currentState);
  if (defaultAccount) {
    const html = accountOptionsHtml();
    if (els.siteAccount.innerHTML !== html) els.siteAccount.innerHTML = html;
    let selectedValue = 'default';
    if (own && own.action === 'proxy' && own.accountId && own.accountId !== 'default') {
      const exists = (currentState.accounts || []).some((account) => account.id === own.accountId);
      selectedValue = exists ? own.accountId : 'default';
    }
    els.siteAccount.value = selectedValue;
  }
  els.siteAccountRow.hidden = !(supported && selectedAction === 'proxy');

  if (own) {
    els.siteChip.hidden = false;
    els.siteChip.textContent = `已绑定 ${boundPattern}`;
  } else if (effective) {
    els.siteChip.hidden = false;
    els.siteChip.textContent = `继承 ${effective.pattern}`;
  } else {
    els.siteChip.hidden = true;
  }

  if (!hintFlashTimer) {
    let hint;
    if (!supported) {
      hint = '只有 http / https 站点支持绑定，当前页面不可用；全局模式仍可切换。';
    } else if (own) {
      const account =
        own.action === 'proxy'
          ? own.accountId === 'default'
            ? defaultAccount
            : findAccount(currentState, own.accountId) || defaultAccount
          : null;
      hint = `已绑定域名 ${boundPattern}（含全部子域名）→ ${
        own.action === 'direct' ? '直连' : `代理 · ${account ? account.name : '默认账户'}`
      }；优先级高于全局模式`;
    } else if (effective) {
      hint = `当前域名继承自 ${effective.pattern} 的绑定；修改会为 ${boundPattern}（含子域）单独覆盖`;
    } else {
      hint = `选择后会绑定 ${boundPattern}（含其全部子域名），站点绑定优先级高于全局模式`;
    }
    els.siteHint.textContent = hint;
  }

  const effectiveText = supported ? effectiveRouteText(host) : '';
  els.siteEffective.hidden = !effectiveText;
  els.siteEffective.textContent = effectiveText ? `当前实际：${effectiveText}` : '';
}

function render() {
  if (!currentState) return;
  const accounts = currentState.accounts || [];
  if (!accounts.length) {
    setView('no-account');
    els.badge.textContent = '未配置';
    els.badge.dataset.mode = 'none';
    els.updatedAt.textContent = '未配置代理账户';
    updatePopupScroll();
    return;
  }
  setView('normal');
  renderGlobal();
  renderSite();
  updatePopupScroll();
}

/* ---------------- 悬浮滚动条（不占宽、悬停 / 滚动时出现） ---------------- */

let scrollPulseTimer = 0;

function activeScroller() {
  if (!els.normalView || els.normalView.hidden) return null;
  return els.normalView.querySelector('.window__body');
}

function updatePopupScroll() {
  if (!els.popupScroll || !els.popupScrollThumb) return;
  const scroller = activeScroller();
  if (!scroller) {
    els.popupScroll.hidden = true;
    els.popupScroll.classList.remove('is-visible');
    return;
  }
  const overflow = scroller.scrollHeight - scroller.clientHeight;
  if (overflow <= 2) {
    els.popupScroll.hidden = true;
    els.popupScroll.classList.remove('is-visible');
    return;
  }
  els.popupScroll.hidden = false;
  const track = els.popupScroll.clientHeight;
  if (!track) return;
  const thumbHeight = Math.max(28, Math.round((scroller.clientHeight / scroller.scrollHeight) * track));
  const maxTop = Math.max(0, track - thumbHeight);
  const ratio = overflow > 0 ? scroller.scrollTop / overflow : 0;
  els.popupScrollThumb.style.height = `${thumbHeight}px`;
  els.popupScrollThumb.style.transform = `translateY(${Math.round(maxTop * ratio)}px)`;
}

function showPopupScroll() {
  if (!els.popupScroll || els.popupScroll.hidden) return;
  clearTimeout(scrollPulseTimer);
  els.popupScroll.classList.add('is-visible');
}

function hidePopupScrollSoon(delay = 900) {
  clearTimeout(scrollPulseTimer);
  scrollPulseTimer = setTimeout(() => {
    if (els.popupScroll) els.popupScroll.classList.remove('is-visible');
  }, delay);
}

function bindPopupScroll() {
  const scroller = els.normalView ? els.normalView.querySelector('.window__body') : null;
  if (scroller) {
    scroller.addEventListener(
      'scroll',
      () => {
        updatePopupScroll();
        showPopupScroll();
        hidePopupScrollSoon(900);
      },
      { passive: true },
    );
  }
  if (els.popupScroll) {
    els.popupScroll.addEventListener('mouseenter', showPopupScroll);
    els.popupScroll.addEventListener('mouseleave', () => hidePopupScrollSoon(250));
  }
  window.addEventListener('resize', updatePopupScroll);
  if (typeof ResizeObserver !== 'undefined' && els.normalView) {
    new ResizeObserver(updatePopupScroll).observe(els.normalView);
  }
  if (typeof MutationObserver !== 'undefined' && els.normalView) {
    new MutationObserver(updatePopupScroll).observe(els.normalView, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  }
  updatePopupScroll();
}

/* ---------------- 数据刷新 ---------------- */

async function refresh() {
  try {
    const [stateRes, site] = await Promise.all([send({ type: 'GET_STATE' }), getActiveSite()]);
    if (!stateRes.ok) {
      showError(stateRes.error || '读取状态失败');
      return;
    }
    currentState = stateRes.state;
    diagnostics = stateRes.diagnostics || {};
    activeSite = site;
    render();
  } catch (err) {
    showError(err.message);
  }
}

/* ---------------- 操作 ---------------- */

async function setMode(mode) {
  if (busy || !currentState || currentState.mode === mode) return;
  setBusy(true);
  showError('');
  try {
    const res = await send({ type: 'SET_MODE', mode });
    currentState = res.state;
    render();
    if (!res.ok) showError(res.error || '应用代理设置失败');
    await refresh();
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(false);
    renderSite();
  }
}

function flashSiteHint(text) {
  clearTimeout(hintFlashTimer);
  hintFlashTimer = setTimeout(() => {
    hintFlashTimer = null;
  }, 2500);
  els.siteHint.textContent = text;
}

async function setSiteBinding(action) {
  if (!currentState || !activeSite.supported) return;
  await waitUntilIdle();
  const host = activeSite.host;
  const boundPattern = bindingPatternForHost(host);
  const own = ownBinding(boundPattern, currentState.bindings);

  if (action === 'none') {
    if (!own) {
      const effective = matchBinding(host, currentState.bindings);
      flashSiteHint(
        effective
          ? `当前域名未单独绑定；继承自 ${effective.pattern}，如需解除请到设置页删除该绑定。`
          : '当前域名未绑定，正在跟随全局模式。',
      );
      renderSite();
      return;
    }
  }

  setBusy(true);
  showError('');
  try {
    let res;
    if (action === 'none') {
      res = await send({ type: 'DELETE_BINDING', pattern: boundPattern });
    } else if (action === 'direct') {
      res = await send({ type: 'SET_BINDING', pattern: boundPattern, action: 'direct' });
    } else {
      const accountId = els.siteAccount.value || 'default';
      res = await send({ type: 'SET_BINDING', pattern: boundPattern, action: 'proxy', accountId });
    }
    if (res && res.state) currentState = res.state;
    if (res && !res.ok) showError(res.error || '保存站点绑定失败');
    await refresh();
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(false);
    renderSite();
  }
}

async function changeSiteAccount() {
  if (!currentState || !activeSite.supported || busy) return;
  await waitUntilIdle();
  const host = activeSite.host;
  const boundPattern = bindingPatternForHost(host);
  const own = ownBinding(boundPattern, currentState.bindings);
  if (!own || own.action !== 'proxy') return;
  const accountId = els.siteAccount.value || 'default';
  setBusy(true);
  try {
    const res = await send({ type: 'SET_BINDING', pattern: boundPattern, action: 'proxy', accountId });
    if (res && res.state) currentState = res.state;
    if (res && !res.ok) showError(res.error || '切换账户失败');
    await refresh();
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(false);
    renderSite();
  }
}

async function runExitTest() {
  if (busy) return;
  setBusy(true);
  els.testResult.hidden = false;
  els.testResult.className = 'test-result';
  const siteHost = activeSite && activeSite.supported ? activeSite.host : '';
  const pendingText = siteHost
    ? `正在按当前页面路由（${siteHost}）检测出口…`
    : '正在检测全局出口 IP…';
  els.testResult.textContent = pendingText;
  lastTestText = pendingText;
  try {
    const res = await send({ type: 'TEST_EXIT', host: siteHost || undefined });
    if (res.ok) {
      els.testResult.className = 'test-result ok';
      const route = res.route;
      let prefix;
      if (route) {
        const why =
          route.reason === 'binding'
            ? `站点绑定 ${route.pattern}`
            : route.reason === 'auto-list'
              ? '自动清单命中'
              : route.reason === 'local'
                ? '本地/内网地址'
                : '全局';
        prefix =
          route.type === 'direct'
            ? `当前页面：直连（${why}）`
            : `当前页面：代理 · ${route.accountName}（${why}）`;
      } else {
        prefix = '全局出口 IP';
      }
      lastTestText = `${prefix} · 出口 IP ${res.ip} · ${res.source} · ${res.elapsedMs} ms（实时）`;
    } else {
      els.testResult.className = 'test-result error';
      const detail =
        Array.isArray(res.attempts) && res.attempts.length
          ? '（' + res.attempts.map((a) => `${a.source}: ${a.error}`).join('；') + '）'
          : '';
      const route = res.route;
      const routeText = route
        ? route.type === 'direct'
          ? '当前页面：直连'
          : `当前页面：代理 · ${route.accountName}`
        : '全局出口';
      lastTestText = `${routeText} 检测失败：${res.error}${detail}`;
    }
    els.testResult.textContent = lastTestText;
  } catch (err) {
    els.testResult.className = 'test-result error';
    lastTestText = err.message;
    els.testResult.textContent = lastTestText;
  } finally {
    setBusy(false);
  }
}

/* ---------------- 事件 ---------------- */

els.segments.forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

els.segmented.addEventListener('keydown', (event) => {
  const key = event.key;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const focused = document.activeElement;
  const index = els.segments.indexOf(focused);
  if (index < 0) return;
  let next = index;
  if (key === 'ArrowLeft' || key === 'ArrowUp') next = (index + els.segments.length - 1) % els.segments.length;
  if (key === 'ArrowRight' || key === 'ArrowDown') next = (index + 1) % els.segments.length;
  if (key === 'Home') next = 0;
  if (key === 'End') next = els.segments.length - 1;
  const target = els.segments[next];
  target.focus();
  target.click();
});

els.siteOptions.forEach((btn) => {
  btn.addEventListener('click', () => setSiteBinding(btn.dataset.binding));
});

els.siteSegmented.addEventListener('keydown', (event) => {
  const key = event.key;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const focused = document.activeElement;
  const index = els.siteOptions.indexOf(focused);
  if (index < 0) return;
  let next = index;
  if (key === 'ArrowLeft' || key === 'ArrowUp') next = (index + els.siteOptions.length - 1) % els.siteOptions.length;
  if (key === 'ArrowRight' || key === 'ArrowDown') next = (index + 1) % els.siteOptions.length;
  if (key === 'Home') next = 0;
  if (key === 'End') next = els.siteOptions.length - 1;
  const target = els.siteOptions[next];
  target.focus();
  target.click();
});

els.siteAccount.addEventListener('change', changeSiteAccount);
els.testBtn.addEventListener('click', runExitTest);
els.refreshBtn.addEventListener('click', refresh);
els.optionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());
document.querySelectorAll('[data-action="open-options"]').forEach((btn) => {
  btn.addEventListener('click', () => chrome.runtime.openOptionsPage());
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) refresh();
});

bindPopupScroll();

try {
  const manifest = chrome.runtime.getManifest();
  if (els.versionText) els.versionText.textContent = manifest.version;
  const versionEl = document.getElementById('popupVersion');
  if (versionEl) versionEl.textContent = `v${manifest.version}`;
} catch {
  /* ignore */
}

refresh();
