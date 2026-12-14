/**
 * 扩展状态（模式 / 多代理账户 / 站点绑定 / 白名单 / 自动模式选项）的默认值、校验与存取。
 * chrome.* 只出现在函数内部，Node 单测可以 import 纯函数部分。
 *
 * 数据模型（version=2）：
 * {
 *   version: 2,
 *   mode: 'auto' | 'direct' | 'proxy',            // 全局模式
 *   accounts: [{ id, name, scheme, host, port,
 *                username?, password? }],          // 代理账户，可为空
 *   defaultAccountId: string,                     // 无账户时为空字符串
 *   whitelist: string[],                          // 自动模式的代理域名清单（使用默认账户）
 *   bindings: [{ pattern, action: 'direct'|'proxy', accountId: 'default' | accountId }],
 *   auto: { bypassLocal: boolean },
 *   updatedAt, lastError
 * }
 */

import { MODES } from './constants.js';
import { normalizeBindings, normalizeWhitelist, validateProxy } from './pac.js';

export const STORAGE_KEY = 'proxyRouterState';
export const STATE_VERSION = 2;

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
    whitelist: [],
    bindings: [],
    auto: { bypassLocal: true },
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
 * @returns {{id:string,name:string,scheme:string,host:string,port:number}[]}
 */
function sanitizeAccounts(input, legacyProxy) {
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
        : `账户 ${out.length + 1}`;
    const username = typeof raw.username === 'string' ? raw.username.trim().slice(0, 128) : '';
    const password = typeof raw.password === 'string' ? raw.password.slice(0, 256) : '';
    const account = { id, name, ...result.proxy };
    // 只有填写了用户名才视为需要代理认证；密码允许为空。
    if (username) {
      account.username = username;
      account.password = password;
    }
    out.push(account);
  }

  if (!out.length) {
    const legacy = validateProxy(legacyProxy);
    if (legacy.ok) out.push({ ...LEGACY_ACCOUNT, ...legacy.proxy });
  }
  return out;
}

/**
 * 把任意（旧版本 / 被手工改坏）输入收敛成合法状态。
 * @param {unknown} raw
 * @returns {object}
 */
export function sanitizeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const state = defaultState();

  if (MODES.some((m) => m.id === src.mode)) state.mode = src.mode;

  state.accounts = sanitizeAccounts(src.accounts, src.proxy);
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

  state.whitelist = normalizeWhitelist(Array.isArray(src.whitelist) ? src.whitelist : []);
  state.bindings = normalizeBindings(src.bindings, state.accounts);

  if (src.auto && typeof src.auto === 'object' && src.auto.bypassLocal === false) {
    state.auto.bypassLocal = false;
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
    if (!account || !account.username) continue;
    if (String(account.host || '').toLowerCase() === normalized && Number(account.port) === targetPort) {
      return account;
    }
  }
  return null;
}
