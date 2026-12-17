/**
 * 扩展状态（模式 / 多代理账户 / 站点绑定 / 自动模式双清单与未匹配默认）的默认值、校验与存取。
 * chrome.* 只出现在函数内部，Node 单测可以 import 纯函数部分。
 *
 * 数据模型（version=3）：
 * {
 *   version: 3,
 *   mode: 'auto' | 'direct' | 'proxy',            // 全局模式
 *   accounts: [{ id, name, scheme, host, port,
 *                username?, password? }],          // 代理账户；SOCKS5 不支持账密，不保存这两个字段
 *   defaultAccountId: string,                     // 无账户时为空字符串
 *   bindings: [{ pattern, action: 'direct'|'proxy', accountId: 'default' | accountId }],
 *   auto: {
 *     unmatched: 'direct' | 'proxy',              // 未命中任何清单时的默认走向
 *     direct: string[],                           // 自动直连规则（可编辑；默认含本地/内网项）
 *     proxy: string[]                             // 自动代理规则（使用默认账户）
 *   },
 *   updatedAt, lastError
 * }
 *
 * 旧版存储（version 1/2 的 whitelist + auto.bypassLocal）在 sanitizeState 中单向迁移；
 * 这一迁移只用于本机 storage 升级，不用于备份/清单文件导入。
 */

import { MODES } from './constants.js';
import {
  LOCAL_DIRECT_RULES,
  normalizeAutoRules,
  normalizeBindings,
  normalizeWhitelist,
  validateProxy,
} from './pac.js';
import { t } from '../shared/i18n.js';

export const STORAGE_KEY = 'proxyRouterState';
export const STATE_VERSION = 3;

/** v1 单代理配置迁移时生成的账户 id / 名称（不含任何服务器地址）。 */
export const LEGACY_ACCOUNT = Object.freeze({
  id: 'account-default',
  name: '默认账户',
});

/**
 * 全新默认状态：没有任何代理账户，全部直连。
 * 代理账户必须由用户自己添加，扩展不预置任何服务器。
 * @returns {object}
 */
export function defaultState() {
  return {
    version: STATE_VERSION,
    mode: 'direct',
    accounts: [],
    defaultAccountId: '',
    bindings: [],
    auto: normalizeAutoRules({ unmatched: 'direct', direct: [...LOCAL_DIRECT_RULES], proxy: [] }),
    updatedAt: 0,
    lastError: null,
  };
}

/** @param {object} state @param {string} id */
export function findAccount(state, id) {
  if (!state || !Array.isArray(state.accounts)) return null;
  return state.accounts.find((account) => account.id === id) || null;
}

/** @param {object} state */
export function defaultAccountOf(state) {
  if (!state) return null;
  return findAccount(state, state.defaultAccountId) || state.accounts[0] || null;
}

/** 生成不重复的账户 id。 */
export function newAccountId(accounts) {
  const used = new Set((accounts || []).map((account) => account.id));
  let index = accounts.length + 1;
  let id = `account-${index}`;
  while (used.has(id)) {
    index += 1;
    id = `account-${index}`;
  }
  return id;
}

/**
 * 账户规范化：非法账户丢弃；id / name 补齐。
 * 允许一个账户都没有；只有 v1 迁移数据（单个 proxy 字段）有效时才生成一个账户。
 * @param {unknown} input
 * @param {unknown} legacyProxy v1 版本的单个代理配置（用于迁移）
 * @param {boolean} [allowLegacyMigration] 是否允许读取旧单代理字段
 * @returns {{id:string,name:string,scheme:string,host:string,port:number}[]}
 */
function sanitizeAccounts(input, legacyProxy, allowLegacyMigration = true) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  const usedIds = new Set();

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const result = validateProxy(raw);
    if (!result.ok) continue;
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
    if (!id || usedIds.has(id)) {
      let index = out.length + 1;
      id = `account-${index}`;
      while (usedIds.has(id)) {
        index += 1;
        id = `account-${index}`;
      }
    }
    usedIds.add(id);
    const name =
      typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim().slice(0, 40)
        : t('账户 {number}', { number: out.length + 1 });
    const username = typeof raw.username === 'string' ? raw.username.trim().slice(0, 128) : '';
    const password = typeof raw.password === 'string' ? raw.password.slice(0, 256) : '';
    const account = { id, name, ...result.proxy };
    // 只有填写了用户名才视为需要代理认证；密码允许为空。
    // Chromium 的 SOCKS5 客户端不支持用户名/密码认证，因此该协议下丢弃凭据字段。
    if (username && result.proxy.scheme !== 'socks5') {
      account.username = username;
      account.password = password;
    }
    out.push(account);
  }

  if (!out.length && allowLegacyMigration) {
    const legacy = validateProxy(legacyProxy);
    if (legacy.ok) out.push({ ...LEGACY_ACCOUNT, name: t(LEGACY_ACCOUNT.name), ...legacy.proxy });
  }
  return out;
}

/**
 * 把任意（旧版本 / 被手工改坏）输入收敛成合法状态。
 * @param {unknown} raw
 * @param {{allowLegacyMigration?: boolean}} [options]
 *   本地 storage 读取 / 写入默认允许一次旧结构迁移；备份导入传 allowLegacyMigration:false，
 *   禁止读取旧 proxy / whitelist / bypassLocal 字段。
 * @returns {object}
 */
export function sanitizeState(raw, options = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowLegacyMigration = options.allowLegacyMigration !== false;
  const state = defaultState();

  if (MODES.some((m) => m.id === src.mode)) state.mode = src.mode;

  state.accounts = sanitizeAccounts(
    src.accounts,
    allowLegacyMigration ? src.proxy : undefined,
    allowLegacyMigration,
  );
  state.defaultAccountId =
    typeof src.defaultAccountId === 'string' &&
    state.accounts.some((account) => account.id === src.defaultAccountId)
      ? src.defaultAccountId
      : state.accounts.length
        ? state.accounts[0].id
        : '';

  // 没有任何账户时「自动 / 代理」都没有可用链路：统一收敛为直连，
  // 避免状态里留下一个“模式显示自动、实际全部直连”的组合（导入空备份时可能出现）。
  if (!state.accounts.length) state.mode = 'direct';

  state.bindings = normalizeBindings(src.bindings, state.accounts);

  // v3 新结构：auto.direct / auto.proxy 已出现时照常规范化（空数组代表用户删光了本地默认项）。
  const hasNewAutoShape = Boolean(
    src.auto &&
      typeof src.auto === 'object' &&
      (Array.isArray(src.auto.direct) || Array.isArray(src.auto.proxy)),
  );
  if (hasNewAutoShape || !allowLegacyMigration) {
    state.auto = normalizeAutoRules(src.auto);
  } else {
    // 单向迁移旧版本的本机存储：whitelist 全部成为代理清单；
    // 旧 bypassLocal 为 true（默认）时把原先硬编码的本地/内网地址放进直连清单。
    const legacyBypassLocal = !(
      src.auto &&
      typeof src.auto === 'object' &&
      src.auto.bypassLocal === false
    );
    state.auto = normalizeAutoRules({
      unmatched: 'direct',
      direct: legacyBypassLocal ? [...LOCAL_DIRECT_RULES] : [],
      proxy: normalizeWhitelist(Array.isArray(src.whitelist) ? src.whitelist : []),
    });
  }

  if (typeof src.updatedAt === 'number' && src.updatedAt > 0) state.updatedAt = src.updatedAt;

  const le = src.lastError;
  if (le && typeof le === 'object' && typeof le.message === 'string' && le.message) {
    state.lastError = {
      message: le.message.slice(0, 500),
      at: typeof le.at === 'number' ? le.at : 0,
      mode: typeof le.mode === 'string' ? le.mode : '',
    };
  }

  return state;
}

/** @returns {Promise<object>} 从 chrome.storage.local 读取并规范化 */
export async function loadState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return sanitizeState(stored && stored[STORAGE_KEY]);
}

/** @param {object} state */
export async function saveState(state) {
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

/**
 * 站点绑定工具：找出「当前域名自己的绑定」（pattern 与 host 完全一致）。
 * @param {string} host
 * @param {{pattern:string,action:string,accountId:string}[]} bindings
 */
export function ownBinding(host, bindings) {
  const normalized = String(host || '').trim().toLowerCase();
  return (bindings || []).find((binding) => binding.pattern === normalized) || null;
}

/**
 * 根据代理认证挑战（host + port）找到对应账户的凭据。
 * @param {object[]} accounts
 * @param {string} host 挑战方主机（代理服务器地址）
 * @param {number|string} port 挑战方端口
 * @returns {{id:string, username:string, password?:string}|null}
 */
export function findAuthAccount(accounts, host, port) {
  const normalized = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '');
  const targetPort = Number(port);
  if (!normalized || !Number.isInteger(targetPort) || targetPort <= 0) return null;
  for (const account of accounts || []) {
    if (!account || !account.username || account.scheme === 'socks5') continue;
    if (String(account.host || '').toLowerCase() === normalized && Number(account.port) === targetPort) {
      return account;
    }
  }
  return null;
}
