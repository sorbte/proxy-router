/**
 * Popup：全局三态切换 + 当前站点快捷绑定 + 当前页面路由 + 出口 IP 检测。
 * 视觉为复古桌面风格；所有写操作仍通过消息交给 service worker。
 */
import {
  describeAutoCounts,
  describeMode,
  describeUnmatched,
  escapeHtml,
  levelOfControlText,
  modeById,
  schemeLabel,
} from '../lib/format.js';
import { describeRoute, effectiveModeId, resolveRoute } from '../lib/route.js';
import { bindingPatternForHost, matchBinding } from '../lib/pac.js';
import { defaultAccountOf, findAccount, ownBinding, STORAGE_KEY } from '../lib/state.js';
import { getRuntimeLocale, initI18n, localizeText, t } from '../shared/i18n.js';
import { attachOverlayScrollbar } from '../shared/scrollbar.js';

initI18n();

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
};

const popupScroller = els.normalView ? els.normalView.querySelector('.window__body') : null;
const popupWindow = document.querySelector('.window');
const overlayScrollbar =
  popupScroller && popupWindow ? attachOverlayScrollbar(popupScroller, popupWindow) : null;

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
        reject(new Error(t('扩展后台没有响应')));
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
  message = localizeText(message);
  if (els.errorText) els.errorText.textContent = message || '';
  els.errorBanner.hidden = !message;
}

function formatTime(ts) {
  if (!ts) return t('尚未应用');
  try {
    return new Date(ts).toLocaleTimeString(getRuntimeLocale() === 'en' ? 'en-US' : 'zh-CN', {
      hour12: false,
    });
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
  const supported = Boolean(activeSite && activeSite.supported);
  const route = supported ? resolveRoute(currentState, activeSite.host) : null;
  // 徽标显示当前页面实际生效的模式（站点绑定优先），没有可绑定的页面时回落到全局模式。
  const badgeMode = effectiveModeId(currentState, supported ? activeSite.host : '');
  els.badge.textContent = modeById(badgeMode).label;
  els.badge.dataset.mode = badgeMode;

  const defaultAccount = defaultAccountOf(currentState);
  if (supported) {
    els.modeTitle.textContent = t('当前页面路由');
    els.modeDesc.textContent = describeRoute(route) || '—';
    els.defaultAccountInfo.textContent = t('全局模式：{mode} · 默认账户：{account}', {
      mode: modeInfo.label,
      account: defaultAccount ? defaultAccount.name : '—',
    });
  } else {
    els.modeTitle.textContent = t('{mode}模式', { mode: modeInfo.label });
    els.modeDesc.textContent = describeMode(currentState);
    els.defaultAccountInfo.textContent = t('默认账户：{account}', {
      account: defaultAccount ? defaultAccount.name : '—',
    });
  }

  const level = diagnostics.levelOfControl || 'unknown';
  const applied = level === 'controlled_by_this_extension';
  els.statusInfo.textContent = levelOfControlText(level);

  const chips = [];
  if (mode === 'auto') {
    const auto = currentState.auto || {};
    chips.push(describeAutoCounts(auto));
    chips.push(t('未匹配{unmatched}', { unmatched: describeUnmatched(auto.unmatched) }));
  }
  if (bindings.length) chips.push(t('{count} 条站点绑定', { count: bindings.length }));
  if (chips.length) {
    els.ruleChip.hidden = false;
    els.ruleChip.textContent = chips.join(' · ');
  } else {
    els.ruleChip.hidden = true;
  }

  let error = '';
  if (currentState.lastError && currentState.lastError.message) {
    error = localizeText(currentState.lastError.message);
  } else if (!applied && level !== 'unknown') {
    error = t('代理设置未被本扩展接管（{level}），可能被其他代理扩展或系统策略覆盖。', {
      level: levelOfControlText(level),
    });
  }
  showError(error);

  els.updatedAt.textContent = currentState.updatedAt
    ? t('更新于 {time}', { time: formatTime(currentState.updatedAt) })
    : t('尚未应用');

  if (lastTestText) {
    els.testResult.hidden = false;
    els.testResult.textContent = lastTestText;
  }
}

function accountOptionsHtml() {
  const accounts = currentState.accounts || [];
  const options = [`<option value="default">${t('走默认')}</option>`];
  for (const account of accounts) {
    const authSuffix =
      account.scheme === 'socks5'
        ? t('·无认证')
        : account.username
          ? t('·认证')
          : '';
    options.push(
      `<option value="${escapeHtml(account.id)}">${escapeHtml(
        t('{name}（{detail}）', {
          name: account.name,
          detail: `${schemeLabel(account.scheme)}${authSuffix}`,
        }),
      )}</option>`,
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
    els.siteHost.textContent = t('当前页面不支持站点绑定');
  } else {
    els.siteHost.textContent = t('无法读取当前标签页');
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
    els.siteChip.textContent = t('已绑定 {pattern}', { pattern: boundPattern });
  } else if (effective) {
    els.siteChip.hidden = false;
    els.siteChip.textContent = t('继承 {pattern}', { pattern: effective.pattern });
  } else {
    els.siteChip.hidden = true;
  }

  if (!hintFlashTimer) {
    let hint;
    if (!supported) {
      hint = t('只有 http / https 站点支持绑定，当前页面不可用；全局模式仍可切换。');
    } else if (own) {
      const account =
        own.action === 'proxy'
          ? own.accountId === 'default'
            ? defaultAccount
            : findAccount(currentState, own.accountId) || defaultAccount
          : null;
      hint = t('已绑定域名 {pattern}（含全部子域名）→ {action}；优先级高于全局模式', {
        pattern: boundPattern,
        action:
          own.action === 'direct'
            ? t('直连')
            : t('代理 · {account}', { account: account ? account.name : t('默认账户') }),
      });
    } else if (effective) {
      hint = t('当前域名继承自 {effective} 的绑定；修改会为 {pattern}（含子域）单独覆盖', {
        effective: effective.pattern,
        pattern: boundPattern,
      });
    } else {
      hint = t('选择后会绑定 {pattern}（含其全部子域名），站点绑定优先级高于全局模式', {
        pattern: boundPattern,
      });
    }
    els.siteHint.textContent = hint;
  }

  const effectiveText = supported ? effectiveRouteText(host) : '';
  els.siteEffective.hidden = !effectiveText;
  els.siteEffective.textContent = effectiveText ? t('当前实际：{route}', { route: effectiveText }) : '';
}

function render() {
  if (!currentState) return;
  const accounts = currentState.accounts || [];
  if (!accounts.length) {
    setView('no-account');
    els.badge.textContent = t('未配置');
    els.badge.dataset.mode = 'none';
    els.updatedAt.textContent = t('未配置代理账户');
    overlayScrollbar?.update();
    return;
  }
  setView('normal');
  renderGlobal();
  renderSite();
  overlayScrollbar?.update();
}

/* ---------------- 数据刷新 ---------------- */

async function refresh() {
  try {
    const [stateRes, site] = await Promise.all([send({ type: 'GET_STATE' }), getActiveSite()]);
    if (!stateRes.ok) {
      showError(localizeText(stateRes.error) || t('读取状态失败'));
      return;
    }
    currentState = stateRes.state;
    diagnostics = stateRes.diagnostics || {};
    activeSite = site;
    render();
  } catch (err) {
    showError(localizeText(err.message));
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
    if (!res.ok) showError(localizeText(res.error) || t('应用代理设置失败'));
    await refresh();
  } catch (err) {
    showError(localizeText(err.message));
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
          ? t('当前域名未单独绑定；继承自 {pattern}，如需解除请到设置页删除该绑定。', {
              pattern: effective.pattern,
            })
          : t('当前域名未绑定，正在跟随全局模式。'),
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
    if (res && !res.ok) showError(localizeText(res.error) || t('保存站点绑定失败'));
    await refresh();
  } catch (err) {
    showError(localizeText(err.message));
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
    if (res && !res.ok) showError(localizeText(res.error) || t('切换账户失败'));
    await refresh();
  } catch (err) {
    showError(localizeText(err.message));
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
    ? t('正在按当前页面路由（{host}）检测出口…', { host: siteHost })
    : t('正在检测全局出口 IP…');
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
            ? t('站点绑定 {pattern}', { pattern: route.pattern })
            : route.reason === 'auto-rule'
              ? t('自动模式 · {kind} {pattern}', {
                  kind: route.action === 'direct' ? t('直连规则') : t('代理规则'),
                  pattern: route.pattern,
                })
              : route.reason === 'auto-default'
                ? t('自动模式 · 未匹配（默认{fallback}）', {
                    fallback: route.unmatched === 'proxy' ? t('代理') : t('直连'),
                  })
                : t('全局');
        prefix =
          route.type === 'direct'
            ? t('当前页面：直连（{why}）', { why })
            : t('当前页面：代理 · {account}（{why}）', { account: route.accountName, why });
      } else {
        prefix = t('全局出口 IP');
      }
      lastTestText = `${prefix} · ${t('出口 IP {ip} · {source} · {elapsed} ms（实时）', {
        ip: res.ip,
        source: res.source,
        elapsed: res.elapsedMs,
      })}`;
    } else {
      els.testResult.className = 'test-result error';
      const detail =
        Array.isArray(res.attempts) && res.attempts.length
          ? t('（{items}）', {
              items: res.attempts
                .map((a) => `${a.source}: ${localizeText(a.error)}`)
                .join(t('；')),
            })
          : '';
      const route = res.route;
      const routeText = route
        ? route.type === 'direct'
          ? t('当前页面：直连')
          : t('当前页面：代理 · {account}', { account: route.accountName })
        : t('全局出口');
      lastTestText = t('{route} 检测失败：{error}{detail}', {
        route: routeText,
        error: localizeText(res.error),
        detail,
      });
    }
    els.testResult.textContent = lastTestText;
  } catch (err) {
    els.testResult.className = 'test-result error';
    lastTestText = localizeText(err.message);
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

overlayScrollbar?.update();

try {
  const manifest = chrome.runtime.getManifest();
  if (els.versionText) els.versionText.textContent = manifest.version;
  const versionEl = document.getElementById('popupVersion');
  if (versionEl) versionEl.textContent = `v${manifest.version}`;
} catch {
  /* ignore */
}

refresh();
