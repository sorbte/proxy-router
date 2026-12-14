/**
 * 备份文件：格式定义、导出构建、导入解析与版本兼容校验。
 *
 * 备份文件是 UTF-8 JSON，结构如下（formatVersion = 1）：
 * {
 *   app: 'proxy-router',
 *   kind: 'backup',
 *   format: 'proxy-router-backup',
 *   formatVersion: 1,                     // 备份文件格式版本
 *   createdAt: 1765680000000,             // 导出时间（毫秒时间戳）
 *   extensionVersion: '1.2.0',            // 导出时扩展的版本
 *   stateVersion: 2,                      // 配置数据模型版本（state.js 的 STATE_VERSION）
 *   includesCredentials: true,            // 是否包含账户用户名 / 密码
 *   counts: { accounts, authAccounts, bindings, rules },
 *   checksum: { algorithm: 'sha256', value: '<hex>' },   // payload 的规范化 JSON 摘要
 *   payload: { version, mode, accounts, defaultAccountId, whitelist, bindings, auto }
 * }
 *
 * 导入时的版本匹配规则（任一项不满足都拒绝导入，避免把不认识的数据写进存储）：
 *  1. format 必须是 proxy-router-backup，formatVersion 必须在 1..当前支持版本 之间；
 *  2. payload.version 必须在 1..当前 STATE_VERSION 之间；高于当前版本 → 拒绝并提示升级扩展；
 *  3. 低于当前版本 → 交给 sanitizeState 迁移 / 规范化；
 *  4. 扩展版本只做提示（备份比当前扩展新时给出警告），数据是否可用由 1、2 决定。
 *
 * 除 SHA-256 摘要使用 WebCrypto 外没有外部依赖，Node 单测可直接 import。
 */

import { sanitizeState, STATE_VERSION } from './state.js';
import { isNewerVersion } from './update.js';

/** 备份文件标识。 */
export const BACKUP_APP = 'proxy-router';
export const BACKUP_KIND = 'backup';
export const BACKUP_FORMAT = 'proxy-router-backup';

/** 备份文件格式版本（与配置数据版本无关）。 */
export const BACKUP_FORMAT_VERSION = 1;

/** 撤销快照在 chrome.storage.local 里的键（单槽：始终保存最近一次导入前的配置）。 */
export const BACKUP_STORAGE_KEY = 'proxyRouterStateBackup';

/** 单个备份文件的体积上限（读取前先拒绝，避免解析超大文件拖垮设置页）。 */
export const BACKUP_MAX_BYTES = 8 * 1024 * 1024;

const MODE_IDS = ['auto', 'direct', 'proxy'];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function fail(code, error) {
  return { ok: false, code, error };
}

/**
 * 规范化 JSON 文本：对象键按字典序排序，数组保持顺序。
 * 用于计算校验值，保证同一份配置在任何机器上得到同一个摘要。
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value);
    return text === undefined ? 'null' : text;
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  const body = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',');
  return `{${body}}`;
}

/**
 * 计算 SHA-256 十六进制摘要。运行环境没有 WebCrypto 时返回空字符串（校验值退化为“不可验证”）。
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function sha256Hex(text) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle || typeof TextEncoder !== 'function') return '';
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return '';
  }
}

/**
 * 只保留需要备份的配置字段（丢弃 lastError / updatedAt 这类运行时字段）。
 * @param {object} state
 * @param {{includeCredentials?: boolean}} options
 * @returns {object} payload
 */
export function backupPayload(state, { includeCredentials = true } = {}) {
  const source = sanitizeState(state);
  const accounts = source.accounts.map((account) => {
    const out = {
      id: account.id,
      name: account.name,
      scheme: account.scheme,
      host: account.host,
      port: account.port,
    };
    if (includeCredentials && account.username) {
      out.username = account.username;
      out.password = typeof account.password === 'string' ? account.password : '';
    }
    return out;
  });

  return {
    version: STATE_VERSION,
    mode: source.mode,
    accounts,
    defaultAccountId: source.defaultAccountId,
    whitelist: [...source.whitelist],
    bindings: source.bindings.map((binding) => ({
      pattern: binding.pattern,
      action: binding.action,
      accountId: binding.accountId,
    })),
    auto: { bypassLocal: source.auto.bypassLocal !== false },
  };
}

/**
 * 配置内容统计（账户 / 含凭据账户 / 绑定 / 清单规则）。
 * @param {{accounts?:object[],bindings?:object[],whitelist?:string[]}|null|undefined} source
 * @returns {{accounts:number,authAccounts:number,bindings:number,rules:number}}
 */
export function backupCounts(source) {
  const accounts = asArray(source && source.accounts);
  return {
    accounts: accounts.length,
    authAccounts: accounts.filter((account) => account && account.username).length,
    bindings: asArray(source && source.bindings).length,
    rules: asArray(source && source.whitelist).length,
  };
}

/**
 * 构建可直接写盘的备份对象。
 * @param {object} state 当前配置
 * @param {{includeCredentials?:boolean, extensionVersion?:string, createdAt?:number}} options
 * @returns {Promise<object>} 备份信封
 */
export async function buildBackup(state, options = {}) {
  const includeCredentials = options.includeCredentials !== false;
  const createdAt = Number(options.createdAt) > 0 ? Number(options.createdAt) : Date.now();
  const payload = backupPayload(state, { includeCredentials });
  const counts = backupCounts(payload);
  const value = await sha256Hex(canonicalJson(payload));

  const envelope = {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt,
    extensionVersion:
      typeof options.extensionVersion === 'string' ? options.extensionVersion.trim() : '',
    stateVersion: payload.version,
    includesCredentials: includeCredentials,
    counts,
    payload,
  };
  if (value) envelope.checksum = { algorithm: 'sha256', value };
  return envelope;
}

/**
 * 备份对象 → 落盘文本（缩进 2 空格，方便人工查看与排查）。
 * @param {object} backup
 * @returns {string}
 */
export function backupToText(backup) {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/**
 * 备份文件名：proxy-router-backup-v1.2.0-20261214-0914.json
 * @param {string} extensionVersion
 * @param {Date} [date]
 * @returns {string}
 */
export function backupFilename(extensionVersion, date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`;
  const version = String(extensionVersion || '')
    .trim()
    .replace(/^v/i, '');
  return `proxy-router-backup-v${version || 'unknown'}-${stamp}.json`;
}

/**
 * 解析并校验备份文件，返回可直接提交的状态。
 *
 * @param {string|object} source 备份文件文本或已解析的对象
 * @param {{currentExtensionVersion?:string}} options
 * @returns {Promise<
 *   | {ok:true, state:object, meta:object, warnings:{code:string,message:string}[]}
 *   | {ok:false, code:string, error:string}
 * >}
 */
export async function parseBackup(source, options = {}) {
  const currentExtensionVersion =
    typeof options.currentExtensionVersion === 'string' ? options.currentExtensionVersion.trim() : '';

  let raw = source;
  if (typeof raw === 'string') {
    if (raw.length > BACKUP_MAX_BYTES) {
      return fail('too-large', '备份文件过大（超过 8 MB），请确认选择的是 Proxy Router 备份文件。');
    }
    try {
      raw = JSON.parse(raw);
    } catch {
      return fail('not-json', '备份文件不是有效的 JSON 文本，可能已损坏或不是本扩展导出的文件。');
    }
  }
  if (!isPlainObject(raw)) {
    return fail('not-backup', '备份文件结构不正确：根节点必须是一个 JSON 对象。');
  }
  if (raw.format !== BACKUP_FORMAT) {
    return fail(
      'not-backup',
      '这不是 Proxy Router 的备份文件（缺少 format=proxy-router-backup 标记）。',
    );
  }

  // ---- 版本匹配性检查 1/2：备份格式版本 ----
  const formatVersion = Number(raw.formatVersion);
  if (!Number.isInteger(formatVersion) || formatVersion < 1) {
    return fail('format-invalid', '备份文件缺少有效的格式版本（formatVersion）。');
  }
  if (formatVersion > BACKUP_FORMAT_VERSION) {
    return fail(
      'format-too-new',
      `备份文件的格式版本为 v${formatVersion}，当前扩展只支持到 v${BACKUP_FORMAT_VERSION}；请先升级 Proxy Router 再导入。`,
    );
  }

  const payload = isPlainObject(raw.payload) ? raw.payload : null;
  if (!payload) {
    return fail('missing-payload', '备份文件缺少配置内容（payload），无法导入。');
  }

  // ---- 版本匹配性检查 2/2：配置数据版本 ----
  const stateVersion = Number(payload.version === undefined ? raw.stateVersion : payload.version);
  if (!Number.isInteger(stateVersion) || stateVersion < 1) {
    return fail('schema-invalid', '备份文件缺少有效的数据版本（state.version），无法确认兼容性。');
  }
  if (stateVersion > STATE_VERSION) {
    return fail(
      'schema-too-new',
      `备份文件的数据版本为 v${stateVersion}，当前扩展只支持到 v${STATE_VERSION}；请先升级 Proxy Router 再导入。`,
    );
  }

  /** @type {{code:string,message:string}[]} */
  const warnings = [];

  // ---- 完整性校验（不通过只提示，不阻止导入）----
  let checksumOk = null;
  const expected = isPlainObject(raw.checksum) ? String(raw.checksum.value || '').trim() : '';
  if (!expected) {
    warnings.push({
      code: 'checksum-missing',
      message: '备份文件没有校验值，无法验证内容是否完整。',
    });
  } else {
    const actual = await sha256Hex(canonicalJson(payload));
    if (!actual) {
      warnings.push({
        code: 'checksum-missing',
        message: '当前环境无法计算校验值，已跳过完整性校验。',
      });
    } else if (actual !== expected.toLowerCase()) {
      checksumOk = false;
      warnings.push({
        code: 'checksum-mismatch',
        message: '备份文件校验值不一致：文件可能被修改或损坏，配置仍会按当前内容导入。',
      });
    } else {
      checksumOk = true;
    }
  }

  // ---- 版本差异（向后兼容提示）----
  if (formatVersion < BACKUP_FORMAT_VERSION) {
    warnings.push({
      code: 'format-older',
      message: `备份格式版本为 v${formatVersion}，已按当前版本 v${BACKUP_FORMAT_VERSION} 的兼容规则读取。`,
    });
  }
  if (stateVersion < STATE_VERSION) {
    warnings.push({
      code: 'schema-older',
      message: `备份数据版本为 v${stateVersion}，低于当前 v${STATE_VERSION}，导入时会自动迁移。`,
    });
  }
  const sourceExtensionVersion =
    typeof raw.extensionVersion === 'string' ? raw.extensionVersion.trim() : '';
  if (sourceExtensionVersion && currentExtensionVersion) {
    if (isNewerVersion(sourceExtensionVersion, currentExtensionVersion)) {
      warnings.push({
        code: 'extension-newer',
        message: `备份由更新版本的扩展（v${sourceExtensionVersion}）导出，当前为 v${currentExtensionVersion}；新增的设置项会被忽略。`,
      });
    } else if (isNewerVersion(currentExtensionVersion, sourceExtensionVersion)) {
      warnings.push({
        code: 'extension-older',
        message: `备份来自旧版本（v${sourceExtensionVersion}），导入时会按当前 v${currentExtensionVersion} 的规则迁移。`,
      });
    }
  }

  // ---- 内容规范化：非法项会被丢弃，这里把差异如实告知 ----
  const state = sanitizeState(payload);
  const counts = backupCounts(state);
  const rawCounts = backupCounts(payload);

  if (typeof payload.mode === 'string' && !MODE_IDS.includes(payload.mode)) {
    warnings.push({
      code: 'mode-invalid',
      message: `备份中的全局模式「${payload.mode}」无法识别，已回退为「直连」。`,
    });
  }
  const droppedAccounts = rawCounts.accounts - counts.accounts;
  if (droppedAccounts > 0) {
    warnings.push({
      code: 'accounts-dropped',
      message: `有 ${droppedAccounts} 个账户的协议、地址或端口无效，已跳过。`,
    });
  }
  const droppedBindings = rawCounts.bindings - counts.bindings;
  if (droppedBindings > 0) {
    warnings.push({
      code: 'bindings-dropped',
      message: `有 ${droppedBindings} 条站点绑定无效或与已有规则重复，已跳过或合并。`,
    });
  }
  const droppedRules = rawCounts.rules - counts.rules;
  if (droppedRules > 0) {
    warnings.push({
      code: 'rules-dropped',
      message: `有 ${droppedRules} 条清单规则重复或无法识别，已合并或跳过。`,
    });
  }
  if (raw.includesCredentials === false && counts.accounts > 0) {
    warnings.push({
      code: 'no-credentials',
      message: '这份备份未包含账户用户名与密码，需要认证的代理在导入后要重新填写凭据。',
    });
  }
  if (!counts.accounts && !counts.bindings && !counts.rules) {
    warnings.push({
      code: 'empty-backup',
      message: '备份中没有任何配置，导入后会得到一个空配置（全部直连）。',
    });
  }

  const defaultAccount =
    state.accounts.find((account) => account.id === state.defaultAccountId) || state.accounts[0] || null;

  return {
    ok: true,
    state,
    meta: {
      formatVersion,
      stateVersion,
      extensionVersion: sourceExtensionVersion,
      createdAt: Number(raw.createdAt) > 0 ? Number(raw.createdAt) : 0,
      includesCredentials: raw.includesCredentials === true,
      checksumOk,
      counts,
      rawCounts,
      mode: state.mode,
      defaultAccountName: defaultAccount ? defaultAccount.name : '',
    },
    warnings,
  };
}
