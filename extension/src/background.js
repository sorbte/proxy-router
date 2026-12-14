/**
 * Proxy Router — MV3 service worker（多代理账户 + 站点绑定）。
 *
 * 职责：
 *  1. 作为扩展状态的唯一权威来源（chrome.storage.local）；
 *  2. 把状态转换成 chrome.proxy 配置并应用：
 *     - 有站点绑定时一律使用 PAC（绑定优先级高于全局模式）；
 *     - 无绑定时：直连 → direct；代理 → fixed_servers(默认账户)；自动 → PAC；
 *  3. 给 popup 与 options 提供消息接口（账户增删改、默认账户、站点绑定）；
 *  4. 浏览器启动、扩展安装/更新、SW 唤醒时 reconcile（自愈）；
 *  5. 「检测出口 IP」测试能力；
 *  6. 配置备份的导出、导入与导入前快照撤销。
 */

import { BASE_ICONS, EXIT_PROBES, MODE_ICONS, MODES } from './lib/constants.js';
import {
  BACKUP_STORAGE_KEY,
  backupFilename,
  backupToText,
  buildBackup,
  parseBackup,
} from './lib/backup.js';
import {
  buildPacScript,
  fixedServersValue,
  normalizeRule,
  validateProxy,
} from './lib/pac.js';
import {
  defaultAccountOf,
  defaultState,
  findAccount,
  loadState,
  newAccountId,
  sanitizeState,
  saveState,
  STORAGE_KEY,
} from './lib/state.js';
import { levelOfControlText } from './lib/format.js';
import { createSerialQueue } from './lib/serial.js';
import { effectiveModeId, resolveRoute } from './lib/route.js';
import { pickProxyAuthAccount } from './lib/auth.js';
import {
  LATEST_RELEASE_API,
  RELEASES_PAGE,
  isNewerVersion,
} from './lib/update.js';

/** @type {object|null} */
let cachedState = null;
/** @type {Promise<object>|null} */
let initPromise = null;
/**
 * 串行队列，避免并发写入造成状态错乱；同时保证 SW 冷启动时的 reconcile
 * 一定排在用户操作之前执行，不会出现「旧配置后写、覆盖新绑定」的问题。
 */
const enqueue = createSerialQueue();

/** 该状态下需要 PAC 吗？（自动模式，或存在站点绑定） */
function needsPac(state) {
  return state.mode === 'auto' || (state.bindings || []).length > 0;
}

/** 是否至少配置了一个代理账户。 */
function hasAccounts(state) {
  return Array.isArray(state.accounts) && state.accounts.length > 0;
}

/** 把状态映射成 chrome.proxy.settings 的 value。 */
function desiredProxyValue(state) {
  // 没有任何代理账户时，「自动 / 代理」都退化为直连，不写入无效配置。
  if (!hasAccounts(state)) return { mode: 'direct' };
  if (!needsPac(state)) {
    if (state.mode === 'direct') return { mode: 'direct' };
    return fixedServersValue(defaultAccountOf(state), state.auto.bypassLocal !== false);
  }
  return {
    mode: 'pac_script',
    pacScript: {
      data: buildPacScript({
        mode: state.mode,
        accounts: state.accounts,
        defaultAccountId: state.defaultAccountId,
        whitelist: state.whitelist,
        bindings: state.bindings,
        bypassLocal: state.auto.bypassLocal,
      }),
      mandatory: false,
    },
  };
}

async function getLevelOfControl() {
  try {
    const current = await chrome.proxy.settings.get({ incognito: false });
    return current && current.levelOfControl ? current.levelOfControl : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 判断 Chrome 实际生效的代理配置是否与期望一致（PAC 比较 data；fixed_servers 比较 singleProxy）。 */
function sameProxyValue(expected, actual) {
  if (!actual || actual.mode !== expected.mode) return false;
  if (expected.mode === 'pac_script') {
    return Boolean(actual.pacScript) && actual.pacScript.data === expected.pacScript.data;
  }
  if (expected.mode === 'fixed_servers') {
    const e = expected.rules && expected.rules.singleProxy;
    const a = actual.rules && actual.rules.singleProxy;
    const sameProxy = Boolean(e && a && a.scheme === e.scheme && a.host === e.host && a.port === e.port);
    const expectedBypass = ((expected.rules && expected.rules.bypassList) || []).slice().sort().join('\n');
    const actualBypass = ((actual.rules && actual.rules.bypassList) || []).slice().sort().join('\n');
    return sameProxy && expectedBypass === actualBypass;
  }
  return true;
}

/**
 * 应用配置到 Chrome。返回 {ok, error}。
 * @param {object} state
 */
async function applyToChrome(state) {
  let value;
  try {
    value = desiredProxyValue(state);
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }

  try {
    await chrome.proxy.settings.set({ value, scope: 'regular' });
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }

  // 读回校验：极少数情况下（SW 冷启动、并发写入）会出现「设置已提交但生效值不是最新」，
  // 这里发现不一致就重试一次，仍不一致则报错并在 popup 提示。
  try {
    let current = await chrome.proxy.settings.get({ incognito: false });
    if (!sameProxyValue(value, current.value)) {
      console.warn('[proxy-router] applied proxy value mismatch, retrying once');
      await chrome.proxy.settings.set({ value, scope: 'regular' });
      current = await chrome.proxy.settings.get({ incognito: false });
      if (!sameProxyValue(value, current.value)) {
        return { ok: false, error: '代理配置写入后未生效（读回值与期望不一致），请重试或检查其他代理扩展/策略。' };
      }
    }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }

  const levelOfControl = await getLevelOfControl();
  if (levelOfControl !== 'controlled_by_this_extension') {
    return {
      ok: false,
      error: `代理设置未被本扩展接管（levelOfControl=${levelOfControl}），可能被其他代理扩展或系统策略覆盖。`,
    };
  }
  return { ok: true };
}

/** 从标签页 URL 取 http(s) 主机名；chrome:// 等内部页面返回空字符串。 */
function tabHost(tab) {
  try {
    const url = new URL(tab && tab.url ? tab.url : '');
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/** 当前状态是否成功应用（决定徽标是否显示错误）。 */
function stateApplied(state) {
  return !(state.lastError && state.lastError.message);
}

/** 标签页实际生效的模式：站点绑定优先，内部页面回落到全局模式。 */
function badgeModeForTab(state, tab) {
  return effectiveModeId(state, tabHost(tab));
}

/** 给单个标签页绘制图标 / 徽标 / 提示：按该标签页实际路由，而不是全局模式。 */
async function paintTabBadge(tab, state, ok) {
  if (!tab || tab.id == null) return;
  const modeId = badgeModeForTab(state, tab);
  const badge = MODES.find((mode) => mode.id === modeId) || MODES[0];
  const host = tabHost(tab);
  try {
    await chrome.action.setBadgeText({ tabId: tab.id, text: ok ? badge.badge : '!' });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: ok ? badge.color : '#dc2626' });
    await chrome.action.setIcon({ tabId: tab.id, path: ok ? MODE_ICONS[modeId] : BASE_ICONS });
    const title = `Proxy Router · ${ok ? badge.label : '代理未生效'}${host ? ` · ${host}` : ''}`;
    await chrome.action.setTitle({ tabId: tab.id, title });
  } catch {
    /* ignore */
  }
}

/** 刷新默认徽标与全部标签页：状态提交、启动、安装时调用。 */
async function refreshActionBadges(state, ok = true) {
  const globalBadge = MODES.find((mode) => mode.id === state.mode) || MODES[0];
  try {
    await chrome.action.setBadgeText({ text: ok ? globalBadge.badge : '!' });
    await chrome.action.setBadgeBackgroundColor({ color: ok ? globalBadge.color : '#dc2626' });
    await chrome.action.setIcon({ path: ok ? MODE_ICONS[state.mode] : BASE_ICONS });
    await chrome.action.setTitle({ title: `Proxy Router · ${ok ? globalBadge.label : '代理未生效'}` });
  } catch {
    /* ignore */
  }

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  await Promise.all(tabs.map((tab) => paintTabBadge(tab, state, ok)));
}

/** 活动标签页切换时只刷新当前标签页。 */
async function refreshActiveTabBadge() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;
    const state = await getState();
    await paintTabBadge(tab, state, stateApplied(state));
  } catch {
    /* ignore */
  }
}

async function getState(force = false) {
  if (!cachedState || force) cachedState = await loadState();
  return cachedState;
}

/** 规范化 + 落盘 + 应用 + 更新徽标。 */
async function commitDraft(draftInput) {
  const draft = sanitizeState(draftInput);
  draft.updatedAt = Date.now();
  draft.lastError = null;

  const result = await applyToChrome(draft);
  if (!result.ok) {
    draft.lastError = { message: result.error, at: Date.now(), mode: draft.mode };
  }

  await saveState(draft);
  cachedState = draft;
  await refreshActionBadges(draft, result.ok);
  return { ok: result.ok, state: draft, error: result.error || null };
}

/**
 * 在最新状态基础上修改并提交。mutator 收到深拷贝，返回新状态。
 * @param {(state:object)=>object} mutator
 */
async function commit(mutator) {
  const previous = await getState(true);
  return commitDraft(mutator(structuredClone(previous)));
}

async function getDiagnostics(state) {
  const levelOfControl = await getLevelOfControl();
  const diagnostics = {
    levelOfControl,
    levelOfControlText: levelOfControlText(levelOfControl),
    needsPac: hasAccounts(state) && needsPac(state),
    bindingCount: (state.bindings || []).length,
    authListener: authListenerRegistered,
    authAccountCount: (state.accounts || []).filter((account) => account.username).length,
  };
  try {
    const current = await chrome.proxy.settings.get({ incognito: false });
    diagnostics.currentValue = current.value;
  } catch {
    /* ignore */
  }
  if (diagnostics.needsPac) {
    try {
      diagnostics.pacScript = buildPacScript({
        mode: state.mode,
        accounts: state.accounts,
        defaultAccountId: state.defaultAccountId,
        whitelist: state.whitelist,
        bindings: state.bindings,
        bypassLocal: state.auto.bypassLocal,
      });
      diagnostics.pacSize = diagnostics.pacScript.length;
    } catch (err) {
      diagnostics.pacError = err && err.message ? err.message : String(err);
    }
  }
  return diagnostics;
}

/**
 * 检测出口 IP（全局探针路由）。
 */
async function testExit() {
  return fetchExitProbes();
}

/** 探针 URL 的主机名（用于临时把探针强制到“当前站点实际路由”）。 */
const PROBE_HOSTNAMES = Array.from(
  new Set(
    EXIT_PROBES.map((probe) => {
      try {
        return new URL(probe.url).hostname.toLowerCase();
      } catch {
        return '';
      }
    }).filter(Boolean),
  ),
);

/**
 * 按「当前站点实际路由」检测出口 IP。
 *
 * 做法：临时生成一份 PAC（正常规则 + 把探针域名强制到当前站点的实际路由：
 * 绑定直连 → 探针直连；绑定某账户 → 探针走该账户），fetch 探针拿到真实出口 IP，
 * 随后立即恢复原代理配置。这样显示的出口就是当前站点此刻实际使用的链路。
 *
 * @param {string} host 当前站点域名
 */
async function testExitForSite(host) {
  const state = await getState(true);
  const route = resolveRoute(state, host);
  if (!route || route.type === 'unknown') return fetchExitProbes();

  const routeInfo = {
    type: route.type,
    reason: route.reason,
    pattern: route.pattern || '',
    accountName: route.type === 'proxy' && route.account ? route.account.name : '',
  };

  const forcedBindings = PROBE_HOSTNAMES.map((probeHost) => ({
    pattern: probeHost,
    action: route.type === 'proxy' ? 'proxy' : 'direct',
    accountId: route.type === 'proxy' && route.account ? route.account.id : 'default',
  }));

  try {
    const pacData = buildPacScript({
      mode: state.mode,
      accounts: state.accounts,
      defaultAccountId: state.defaultAccountId,
      whitelist: state.whitelist,
      // 放在最后：normalizeBindings 里同 pattern 后者覆盖前者，保证探针一定走目标路由
      bindings: [...(state.bindings || []), ...forcedBindings],
      bypassLocal: state.auto.bypassLocal,
    });
    await chrome.proxy.settings.set({
      value: { mode: 'pac_script', pacScript: { data: pacData, mandatory: false } },
      scope: 'regular',
    });
  } catch (err) {
    return {
      ok: false,
      error: '临时应用检测路由失败：' + (err && err.message ? err.message : String(err)),
      route: routeInfo,
    };
  }

  try {
    const result = await fetchExitProbes();
    return { ...result, route: routeInfo };
  } finally {
    // 无论成功失败都恢复用户原本的代理配置
    try {
      await applyToChrome(state);
    } catch (err) {
      console.error('[proxy-router] restore proxy config after exit test failed', err);
    }
  }
}

/** 按顺序尝试所有探针，返回第一个成功的结果。 */
async function fetchExitProbes() {
  const started = Date.now();
  const attempts = [];

  for (const probe of EXIT_PROBES) {
    const url = probe.url + (probe.url.includes('?') ? '&' : '?') + '_ts=' + Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const ip = parseProbe(text, probe);
      if (!ip) throw new Error('响应中没有找到 IP 地址');
      return {
        ok: true,
        ip,
        source: probe.label,
        url: probe.url,
        elapsedMs: Date.now() - started,
        attempts,
      };
    } catch (err) {
      const message =
        err && err.name === 'AbortError' ? '超时（8 秒）' : err && err.message ? err.message : String(err);
      attempts.push({ source: probe.label, url: probe.url, error: message });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    error: '出口 IP 检测失败：所有检测端点都不可达（代理服务器可能不可用，或当前网络受限）。',
    attempts,
    elapsedMs: Date.now() - started,
  };
}

function parseProbe(text, probe) {
  const raw = String(text || '').trim();
  const ipv4 = raw.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
  const ipv6 = raw.match(/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){2,7}\b/i);
  if (probe.kind === 'json') {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj[probe.field] === 'string' && obj[probe.field].trim()) {
        return obj[probe.field].trim();
      }
    } catch {
      /* fallthrough */
    }
  }
  return (ipv4 && ipv4[0]) || (ipv6 && ipv6[0]) || '';
}

/** 检查 GitHub 最新 Release；只返回元信息，更新包由设置页下载。 */
async function checkForUpdates() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
    const release = await response.json();
    const current = chrome.runtime.getManifest().version;
    const latest = String(release.tag_name || '').replace(/^v/i, '');
    return {
      ok: true,
      current,
      latest,
      hasUpdate: isNewerVersion(latest, current),
      releaseName: typeof release.name === 'string' ? release.name : '',
      releaseUrl: typeof release.html_url === 'string' ? release.html_url : RELEASES_PAGE,
      notes: typeof release.body === 'string' ? release.body.slice(0, 4000) : '',
    };
  } catch (err) {
    const message =
      err && err.name === 'AbortError' ? '请求超时（12 秒）' : err && err.message ? err.message : String(err);
    return { ok: false, error: '检查更新失败：' + message };
  } finally {
    clearTimeout(timer);
  }
}

/** 浏览器启动 / 扩展安装 / SW 唤醒时的自愈逻辑。 */
async function reconcile(reason) {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  let state;
  if (!stored || !stored[STORAGE_KEY]) {
    state = defaultState();
    state.updatedAt = Date.now();
    await saveState(state);
  } else {
    state = sanitizeState(stored[STORAGE_KEY]);
  }

  // 历史数据或手工改坏的存储可能留下“无账户但模式为自动/代理”：统一收敛为直连。
  if (!(state.accounts || []).length && state.mode !== 'direct') {
    state.mode = 'direct';
    await saveState(state);
  }

  const result = await applyToChrome(state);
  if (!result.ok) {
    state.lastError = { message: result.error, at: Date.now(), mode: state.mode };
    await saveState(state);
  } else if (state.lastError) {
    // 之前失败过、这次应用成功：清掉残留错误，避免徽标 / 提示一直显示旧错误。
    state.lastError = null;
    await saveState(state);
  }
  cachedState = state;
  await refreshActionBadges(state, result.ok);
  console.info(`[proxy-router] reconcile(${reason}) mode=${state.mode} ok=${result.ok}`);
  return state;
}

// ---------------------------------------------------------------------------
// 配置备份（导出 / 导入 / 导入前快照撤销）
// ---------------------------------------------------------------------------

/** 当前扩展版本：写入备份信封，参与导入时的版本比对。 */
function extensionVersion() {
  try {
    return String(chrome.runtime.getManifest().version || '');
  } catch {
    return '';
  }
}

/**
 * 导出当前配置。只读快照，不进串行队列，避免占用写入通道。
 * @param {{includeCredentials?:boolean}|null} message
 */
async function handleExportBackup(message) {
  const includeCredentials = !(message && message.includeCredentials === false);
  const state = await getState(true);
  const version = extensionVersion();
  try {
    const backup = await buildBackup(state, { includeCredentials, extensionVersion: version });
    return {
      ok: true,
      filename: backupFilename(version),
      text: backupToText(backup),
      includeCredentials,
      counts: backup.counts,
      createdAt: backup.createdAt,
    };
  } catch (err) {
    return { ok: false, error: '导出备份失败：' + (err && err.message ? err.message : String(err)) };
  }
}

/**
 * 把「当前配置」写入单槽快照，供导入后一键撤销。
 * 快照写失败时必须中止导入：否则用户以为可以撤销，实际没有退路。
 */
async function saveRollbackSnapshot(state) {
  const snapshot = await buildBackup(state, {
    includeCredentials: true,
    extensionVersion: extensionVersion(),
  });
  await chrome.storage.local.set({ [BACKUP_STORAGE_KEY]: snapshot });
  return snapshot;
}

/**
 * 导入备份：版本匹配校验 → 保存撤销快照 → 覆盖当前配置 → 应用代理设置。
 * 版本校验在后台再执行一次：设置页的预检只用于展示，不能作为写入依据。
 */
async function handleImportBackup(message) {
  const text = message && typeof message.text === 'string' ? message.text : '';
  if (!text.trim()) return { ok: false, error: '没有可导入的备份内容' };
  const version = extensionVersion();

  return enqueue(async () => {
    const parsed = await parseBackup(text, { currentExtensionVersion: version });
    if (!parsed.ok) return { ok: false, code: parsed.code, error: parsed.error };

    const previous = await getState(true);
    try {
      await saveRollbackSnapshot(previous);
    } catch (err) {
      return {
        ok: false,
        error:
          '导入已取消：无法保存「导入前快照」（' +
          (err && err.message ? err.message : String(err)) +
          '）。当前配置未做任何修改。',
      };
    }

    const committed = await commitDraft(parsed.state);
    return {
      ok: true,
      applied: committed.ok,
      error: committed.error || null,
      state: committed.state,
      warnings: parsed.warnings,
      counts: parsed.meta.counts,
    };
  });
}

/** 读取撤销快照的元信息（只读，不进队列）。 */
async function handleGetBackupSnapshot() {
  try {
    const stored = await chrome.storage.local.get(BACKUP_STORAGE_KEY);
    const snapshot = stored && stored[BACKUP_STORAGE_KEY];
    if (!snapshot) return { ok: true, snapshot: null };
    const parsed = await parseBackup(snapshot, { currentExtensionVersion: extensionVersion() });
    if (!parsed.ok) return { ok: true, snapshot: null, problem: parsed.error };
    return {
      ok: true,
      snapshot: {
        createdAt: Number(snapshot.createdAt) > 0 ? Number(snapshot.createdAt) : 0,
        extensionVersion:
          typeof snapshot.extensionVersion === 'string' ? snapshot.extensionVersion : '',
        stateVersion: Number(snapshot.stateVersion) > 0 ? Number(snapshot.stateVersion) : 0,
        counts: parsed.meta.counts,
        mode: parsed.state.mode,
        defaultAccountName: parsed.meta.defaultAccountName,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: '读取撤销快照失败：' + (err && err.message ? err.message : String(err)),
    };
  }
}

/**
 * 用撤销快照恢复配置。快照是一次性的：恢复后清空，
 * 避免「撤销导入」按钮在恢复后变成「重新导入」。
 */
async function handleRestoreBackupSnapshot() {
  const version = extensionVersion();
  return enqueue(async () => {
    const stored = await chrome.storage.local.get(BACKUP_STORAGE_KEY);
    const snapshot = stored && stored[BACKUP_STORAGE_KEY];
    if (!snapshot) return { ok: false, error: '没有可撤销的导入快照' };

    const parsed = await parseBackup(snapshot, { currentExtensionVersion: version });
    if (!parsed.ok) return { ok: false, code: parsed.code, error: '快照无法读取：' + parsed.error };

    const committed = await commitDraft(parsed.state);
    try {
      await chrome.storage.local.remove(BACKUP_STORAGE_KEY);
    } catch (err) {
      console.warn('[proxy-router] clear rollback snapshot failed', err);
    }
    return {
      ok: true,
      applied: committed.ok,
      error: committed.error || null,
      state: committed.state,
      counts: parsed.meta.counts,
    };
  });
}

// ---------------------------------------------------------------------------
// 消息处理
// ---------------------------------------------------------------------------

async function handleSetAccount(message) {
  const raw = message.account && typeof message.account === 'object' ? message.account : {};
  const result = validateProxy(raw);
  if (!result.ok) return { ok: false, error: result.error };
  // 代理认证：用户名非空才视为需要认证，密码允许为空
  const username = typeof raw.username === 'string' ? raw.username.trim().slice(0, 128) : '';
  const password = typeof raw.password === 'string' ? raw.password.slice(0, 256) : '';

  return enqueue(async () => {
    const previous = await getState(true);
    const draft = structuredClone(previous);
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : '';
    let accountId = typeof raw.id === 'string' ? raw.id.trim() : '';
    let account = accountId ? findAccount(draft, accountId) : null;
    if (account) {
      account.scheme = result.proxy.scheme;
      account.host = result.proxy.host;
      account.port = result.proxy.port;
      if (name) account.name = name;
      if (username) {
        account.username = username;
        account.password = password;
      } else {
        delete account.username;
        delete account.password;
      }
    } else {
      accountId = newAccountId(draft.accounts);
      const newAccount = {
        id: accountId,
        name: name || `账户 ${draft.accounts.length + 1}`,
        ...result.proxy,
      };
      if (username) {
        newAccount.username = username;
        newAccount.password = password;
      }
      draft.accounts.push(newAccount);
      if (!findAccount(draft, draft.defaultAccountId)) draft.defaultAccountId = accountId;
    }
    const committed = await commitDraft(draft);
    return { ...committed, accountId };
  });
}

async function handleDeleteAccount(message) {
  const accountId = typeof message.accountId === 'string' ? message.accountId : '';
  return enqueue(async () => {
    const previous = await getState(true);
    if (!findAccount(previous, accountId)) {
      return { ok: false, error: '账户不存在', state: previous };
    }
    const draft = structuredClone(previous);
    draft.accounts = draft.accounts.filter((account) => account.id !== accountId);
    if (draft.defaultAccountId === accountId) {
      draft.defaultAccountId = draft.accounts[0] ? draft.accounts[0].id : '';
    }
    // 没有账户时「自动 / 代理」已无意义，回到直连，避免状态与行为不一致。
    if (!draft.accounts.length) draft.mode = 'direct';
    draft.bindings = draft.bindings.map((binding) =>
      binding.accountId === accountId ? { ...binding, accountId: 'default' } : binding,
    );
    return commitDraft(draft);
  });
}

async function handleSetDefaultAccount(message) {
  const accountId = typeof message.accountId === 'string' ? message.accountId : '';
  return enqueue(async () => {
    const previous = await getState(true);
    if (!findAccount(previous, accountId)) {
      return { ok: false, error: '账户不存在', state: previous };
    }
    const draft = structuredClone(previous);
    draft.defaultAccountId = accountId;
    return commitDraft(draft);
  });
}

async function handleSetBinding(message) {
  const pattern = normalizeRule(message.pattern);
  if (!pattern) return { ok: false, error: '域名规则不能为空' };
  const action = message.action;

  return enqueue(async () => {
    const previous = await getState(true);
    const draft = structuredClone(previous);

    if (action === 'none') {
      draft.bindings = draft.bindings.filter((binding) => binding.pattern !== pattern);
      const committed = await commitDraft(draft);
      return { ...committed, pattern };
    }

    if (action !== 'direct' && action !== 'proxy') {
      return { ok: false, error: '绑定动作必须是 direct / proxy / none', state: previous };
    }
    if (action === 'proxy' && !hasAccounts(draft)) {
      return { ok: false, error: '请先添加代理账户，再绑定站点到代理', state: previous };
    }

    let accountId = 'default';
    if (action === 'proxy') {
      const candidate = typeof message.accountId === 'string' && message.accountId ? message.accountId : 'default';
      if (candidate !== 'default' && !findAccount(draft, candidate)) {
        return { ok: false, error: '代理账户不存在', state: previous };
      }
      accountId = candidate;
    }

    draft.bindings = [
      ...draft.bindings.filter((binding) => binding.pattern !== pattern),
      { pattern, action, accountId },
    ];
    const committed = await commitDraft(draft);
    return { ...committed, pattern };
  });
}

async function handleMessage(message) {
  const type = message && message.type;

  switch (type) {
    case 'GET_STATE': {
      await initPromise;
      const state = await getState(true);
      return { ok: true, state, diagnostics: await getDiagnostics(state) };
    }

    case 'SET_MODE': {
      const mode = message.mode;
      if (!MODES.some((m) => m.id === mode)) return { ok: false, error: '未知的模式：' + String(mode) };
      return enqueue(async () => {
        const previous = await getState(true);
        if (mode !== 'direct' && !hasAccounts(previous)) {
          return { ok: false, error: '请先添加代理账户，再使用「自动」或「代理」模式', state: previous };
        }
        return commitDraft({ ...structuredClone(previous), mode });
      });
    }

    case 'SET_ACCOUNT': {
      return handleSetAccount(message);
    }

    case 'DELETE_ACCOUNT': {
      return handleDeleteAccount(message);
    }

    case 'SET_DEFAULT_ACCOUNT': {
      return handleSetDefaultAccount(message);
    }

    case 'SET_WHITELIST': {
      const whitelist = Array.isArray(message.whitelist) ? message.whitelist : [];
      return enqueue(() => commit((s) => ({ ...s, whitelist })));
    }

    case 'SET_BINDING': {
      return handleSetBinding(message);
    }

    case 'DELETE_BINDING': {
      return handleSetBinding({ pattern: message.pattern, action: 'none' });
    }

    case 'SET_AUTO_OPTIONS': {
      const auto = message.auto && typeof message.auto === 'object' ? message.auto : {};
      return enqueue(() => commit((s) => ({ ...s, auto: { ...s.auto, ...auto } })));
    }

    case 'RESET_STATE': {
      return enqueue(() => commitDraft(defaultState()));
    }

    case 'TEST_EXIT': {
      const host = typeof message.host === 'string' ? message.host.trim() : '';
      // 带当前站点域名时，按“站点实际路由（绑定优先）”做实时出口检测；
      // 否则退化为全局探针检测。
      return host ? enqueue(() => testExitForSite(host)) : testExit();
    }

    case 'CHECK_UPDATE': {
      return checkForUpdates();
    }

    case 'EXPORT_BACKUP': {
      return handleExportBackup(message);
    }

    case 'IMPORT_BACKUP': {
      return handleImportBackup(message);
    }

    case 'GET_BACKUP_SNAPSHOT': {
      return handleGetBackupSnapshot();
    }

    case 'RESTORE_BACKUP_SNAPSHOT': {
      return handleRestoreBackupSnapshot();
    }

    default:
      return { ok: false, error: '未知消息类型：' + String(type) };
  }
}

// ---------------------------------------------------------------------------
// 代理认证（用户名/密码）
// ---------------------------------------------------------------------------

/** 浏览器是否成功注册了代理认证监听（MV3 需要 webRequestAuthProvider 权限）。 */
let authListenerRegistered = false;

/**
 * 处理代理认证挑战：按挑战方 host:port 找到配置了用户名密码的账户并回填凭据。
 * 只处理 isProxy 的挑战，网站自身的 401 交给浏览器默认处理。
 */
async function handleProxyAuthChallenge(details) {
  if (!details || details.isProxy !== true) return {};
  let state = cachedState;
  if (!state) {
    try {
      state = await loadState();
      cachedState = state;
    } catch {
      return {};
    }
  }
  const account = pickProxyAuthAccount(state, details);
  if (!account) return {};
  return {
    authCredentials: {
      username: account.username,
      password: typeof account.password === 'string' ? account.password : '',
    },
  };
}

function registerProxyAuthHandler() {
  try {
    chrome.webRequest.onAuthRequired.addListener(
      (details, callback) => {
        handleProxyAuthChallenge(details)
          .then((response) => callback(response))
          .catch(() => callback({}));
      },
      { urls: ['<all_urls>'] },
      ['asyncBlocking'],
    );
    authListenerRegistered = true;
    console.info('[proxy-router] proxy auth listener registered');
  } catch (err) {
    authListenerRegistered = false;
    console.error('[proxy-router] failed to register proxy auth listener', err);
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  Promise.resolve()
    .then(() => handleMessage(message))
    .then((response) => sendResponse(response))
    .catch((err) => {
      console.error('[proxy-router] message failed', err);
      sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    });
  return true; // 异步响应
});

chrome.runtime.onInstalled.addListener((details) => {
  initPromise = enqueue(() => reconcile(`installed:${details.reason}`));
  initPromise.catch((err) => console.error(err));
});

chrome.runtime.onStartup.addListener(() => {
  initPromise = enqueue(() => reconcile('startup'));
  initPromise.catch((err) => console.error(err));
});

// 工具栏图标 / 徽标 / 提示跟着“当前标签页实际生效的路由”走，而不是全局模式：
// 切换标签页、页面导航完成时重新计算；站点绑定优先于全局模式。
chrome.tabs.onActivated.addListener(() => {
  refreshActiveTabBadge();
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  getState()
    .then((state) => paintTabBadge(tab, state, stateApplied(state)))
    .catch(() => {});
});

chrome.windows.onFocusChanged.addListener(() => {
  refreshActiveTabBadge();
});

chrome.proxy.onProxyError.addListener((details) => {
  console.warn('[proxy-router] chrome.proxy error:', details && details.error);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue) {
    cachedState = sanitizeState(changes[STORAGE_KEY].newValue);
  }
});

// service worker 每次被唤醒都重新应用一次配置（幂等）。
// 必须走串行队列：保证冷启动 reconcile 先于随后的用户操作完成，
// 否则可能出现「绑定已保存、但浏览器仍应用旧 PAC」的竞态。
initPromise = enqueue(() => reconcile('worker-start'));
initPromise.catch((err) => console.error(err));

// 注册代理认证监听（必须顶层注册，service worker 被认证事件唤醒时才能收到）。
registerProxyAuthHandler();
