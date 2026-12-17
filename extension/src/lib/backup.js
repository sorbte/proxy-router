/**
 * 备份文件：格式定义、导出构建、导入解析与版本兼容校验。
 *
 * 备份文件是 UTF-8 JSON，结构如下（formatVersion = 2，数据版本 = 3）：
 * {
 *   app: 'proxy-router',
 *   kind: 'backup',
 *   format: 'proxy-router-backup',
 *   formatVersion: 2,                     // 备份文件格式版本
 *   createdAt: 1765680000000,             // 导出时间（毫秒时间戳）
 *   extensionVersion: '2.1.0',            // 导出时扩展的版本
 *   stateVersion: 3,                      // 配置数据模型版本（state.js 的 STATE_VERSION）
 *   includesCredentials: true,            // 是否包含 HTTP / HTTPS 账户用户名 / 密码（SOCKS5 无凭据）
 *   counts: { accounts, authAccounts, bindings, rules, directRules, proxyRules },
 *   checksum: { algorithm: 'sha256', value: '<hex>' },   // payload 的规范化 JSON 摘要
 *   payload: { version, mode, accounts, defaultAccountId, bindings, auto: { unmatched, direct, proxy } }
 * }
 *
 * 导入时的版本匹配规则（v2.0.0 起不向下兼容旧备份，任一项不满足都拒绝导入）：
 *  1. app / kind / format 三个信封标记必须匹配，formatVersion 必须是数值且恰好等于当前支持版本；
 *     高于当前 → 提示升级扩展；低于当前 → 明确拒绝旧版备份；
 *  2. payload.version 必须是数值且恰好等于当前 STATE_VERSION；高于当前 → 提示升级扩展；
 *     低于当前 → 明确拒绝旧版备份；v3 必须包含 accounts / bindings 数组与
 *     auto.{unmatched,direct,proxy}，含旧版 proxy / whitelist / bypassLocal 字段直接拒绝；
 *  3. 扩展版本只做提示；本机 storage 的单向迁移（sanitizeState）不用于备份导入，
 *     导入时固定传 allowLegacyMigration:false。
 *
 * 除 SHA-256 摘要使用 WebCrypto 外没有外部依赖，Node 单测可直接 import。
 */

import { sanitizeState, STATE_VERSION } from './state.js';
import { isNewerVersion } from './update.js';
import { t } from '../shared/i18n.js';

/** 备份文件标识。 */
export const BACKUP_APP = 'proxy-router';
export const BACKUP_KIND = 'backup';
export const BACKUP_FORMAT = 'proxy-router-backup';

/** 备份文件格式版本（与配置数据版本无关；2.0.0 起为 2，不向下兼容）。 */
export const BACKUP_FORMAT_VERSION = 2;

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
    bindings: source.bindings.map((binding) => ({
      pattern: binding.pattern,
      action: binding.action,
      accountId: binding.accountId,
    })),
    auto: {
      unmatched: source.auto.unmatched,
      direct: [...source.auto.direct],
      proxy: [...source.auto.proxy],
    },
  };
}

/**
 * 配置内容统计（账户 / 含凭据账户 / 绑定 / 清单规则）。
 * @param {{accounts?:object[],bindings?:object[],auto?:{direct?:string[],proxy?:string[]}}|null|undefined} source
 * @returns {{accounts:number,authAccounts:number,bindings:number,rules:number,directRules:number,proxyRules:number}}
 */
export function backupCounts(source) {
  const accounts = asArray(source && source.accounts);
  const direct = asArray(source && source.auto && source.auto.direct);
  const proxy = asArray(source && source.auto && source.auto.proxy);
  return {
    accounts: accounts.length,
    authAccounts: accounts.filter((account) => account && account.username).length,
    bindings: asArray(source && source.bindings).length,
    rules: direct.length + proxy.length,
    directRules: direct.length,
    proxyRules: proxy.length,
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
 * 备份文件名：proxy-router-backup-v2.1.0-20261217-0914.json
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
    const byteLength =
      typeof TextEncoder === 'function'
        ? new TextEncoder().encode(raw).length
        : raw.length * 3;
    if (raw.length > BACKUP_MAX_BYTES || byteLength > BACKUP_MAX_BYTES) {
      return fail('too-large', t('备份文件过大（超过 8 MB），请确认选择的是 Proxy Router 备份文件。'));
    }
    try {
      raw = JSON.parse(raw);
    } catch {
      return fail('not-json', t('备份文件不是有效的 JSON 文本，可能已损坏或不是本扩展导出的文件。'));
    }
  }
  if (!isPlainObject(raw)) {
    return fail('not-backup', t('备份文件结构不正确：根节点必须是一个 JSON 对象。'));
  }
  if (raw.app !== BACKUP_APP || raw.kind !== BACKUP_KIND) {
    return fail(
      'not-backup',
      t('这不是 Proxy Router 的备份文件（缺少 app=proxy-router / kind=backup 标记）。'),
    );
  }
  if (raw.format !== BACKUP_FORMAT) {
    return fail(
      'not-backup',
      t('这不是 Proxy Router 的备份文件（缺少 format=proxy-router-backup 标记）。'),
    );
  }

  // ---- 版本匹配性检查 1/2：备份格式版本 ----
  const formatVersion = raw.formatVersion;
  if (typeof formatVersion !== 'number' || !Number.isInteger(formatVersion) || formatVersion < 1) {
    return fail('format-invalid', t('备份文件缺少有效的格式版本（formatVersion）。'));
  }
  if (formatVersion > BACKUP_FORMAT_VERSION) {
    return fail(
      'format-too-new',
      t('备份文件的格式版本为 v{version}，当前扩展只支持到 v{supported}；请先升级 Proxy Router 再导入。', {
        version: formatVersion,
        supported: BACKUP_FORMAT_VERSION,
      }),
    );
  }
  if (formatVersion < BACKUP_FORMAT_VERSION) {
    return fail(
      'format-too-old',
      t('备份格式版本为 v{version}，当前版本只接受 v{supported} 的新版备份；旧版备份不再兼容，无法导入。', {
        version: formatVersion,
        supported: BACKUP_FORMAT_VERSION,
      }),
    );
  }

  const payload = isPlainObject(raw.payload) ? raw.payload : null;
  if (!payload) {
    return fail('missing-payload', t('备份文件缺少配置内容（payload），无法导入。'));
  }

  // ---- 版本匹配性检查 2/2：配置数据版本 ----
  const stateVersion = payload.version;
  if (typeof stateVersion !== 'number' || !Number.isInteger(stateVersion) || stateVersion < 1) {
    return fail('schema-invalid', t('备份文件缺少有效的数据版本（state.version），无法确认兼容性。'));
  }
  if (stateVersion > STATE_VERSION) {
    return fail(
      'schema-too-new',
      t('备份文件的数据版本为 v{version}，当前扩展只支持到 v{supported}；请先升级 Proxy Router 再导入。', {
        version: stateVersion,
        supported: STATE_VERSION,
      }),
    );
  }
  if (stateVersion < STATE_VERSION) {
    return fail(
      'schema-too-old',
      t('备份数据版本为 v{version}，当前版本只接受 v{supported} 的新版备份；旧版备份不再兼容，无法导入。', {
        version: stateVersion,
        supported: STATE_VERSION,
      }),
    );
  }
  if (
    !isPlainObject(payload.auto) ||
    !Array.isArray(payload.auto.direct) ||
    !Array.isArray(payload.auto.proxy) ||
    (payload.auto.unmatched !== 'direct' && payload.auto.unmatched !== 'proxy') ||
    !Array.isArray(payload.accounts) ||
    !Array.isArray(payload.bindings)
  ) {
    return fail(
      'schema-invalid',
      t('备份文件的数据结构不是 v3：需要 accounts / bindings 数组，以及含 unmatched、direct、proxy 的 auto 双清单，无法导入。'),
    );
  }
  const legacyFields = [];
  if (Object.prototype.hasOwnProperty.call(payload, 'proxy')) legacyFields.push('proxy');
  if (Object.prototype.hasOwnProperty.call(payload, 'whitelist')) legacyFields.push('whitelist');
  if (Object.prototype.hasOwnProperty.call(payload.auto, 'bypassLocal')) {
    legacyFields.push('auto.bypassLocal');
  }
  if (legacyFields.length) {
    return fail(
      'schema-invalid',
      t('备份 payload 含旧版字段（{fields}），v3 导入不会迁移旧结构，无法导入。', {
        fields: legacyFields.join(t('、')),
      }),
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
      message: t('备份文件没有校验值，无法验证内容是否完整。'),
    });
  } else {
    const actual = await sha256Hex(canonicalJson(payload));
    if (!actual) {
      warnings.push({
        code: 'checksum-missing',
        message: t('当前环境无法计算校验值，已跳过完整性校验。'),
      });
    } else if (actual !== expected.toLowerCase()) {
      checksumOk = false;
      warnings.push({
        code: 'checksum-mismatch',
        message: t('备份文件校验值不一致：文件可能被修改或损坏，配置仍会按当前内容导入。'),
      });
    } else {
      checksumOk = true;
    }
  }

  // ---- 扩展版本差异（仅提示；格式与数据版本已在上面严格匹配）----
  const sourceExtensionVersion =
    typeof raw.extensionVersion === 'string' ? raw.extensionVersion.trim() : '';
  if (sourceExtensionVersion && currentExtensionVersion) {
    if (isNewerVersion(sourceExtensionVersion, currentExtensionVersion)) {
      warnings.push({
        code: 'extension-newer',
        message: t('备份由更新版本的扩展（v{source}）导出，当前为 v{current}；新增的设置项会被忽略。', {
          source: sourceExtensionVersion,
          current: currentExtensionVersion,
        }),
      });
    } else if (isNewerVersion(currentExtensionVersion, sourceExtensionVersion)) {
      warnings.push({
        code: 'extension-older',
        message: t('备份来自较旧的扩展版本（v{source}，当前 v{current}）；格式与数据版本相同，已按当前规则校验。', {
          source: sourceExtensionVersion,
          current: currentExtensionVersion,
        }),
      });
    }
  }

  // ---- 内容规范化：非法项会被丢弃，这里把差异如实告知 ----
  const state = sanitizeState(payload, { allowLegacyMigration: false });
  const counts = backupCounts(state);
  const rawAuto = payload.auto && typeof payload.auto === 'object' ? payload.auto : {};
  const rawAccounts = asArray(payload.accounts);
  const rawCounts = {
    accounts: rawAccounts.length,
    authAccounts: rawAccounts.filter((account) => account && account.username).length,
    bindings: asArray(payload.bindings).length,
    rules: asArray(rawAuto.direct).length + asArray(rawAuto.proxy).length,
    directRules: asArray(rawAuto.direct).length,
    proxyRules: asArray(rawAuto.proxy).length,
  };

  if (typeof payload.mode === 'string' && !MODE_IDS.includes(payload.mode)) {
    warnings.push({
      code: 'mode-invalid',
      message: t('备份中的全局模式「{mode}」无法识别，已回退为「直连」。', { mode: payload.mode }),
    });
  }
  const droppedAccounts = rawCounts.accounts - counts.accounts;
  if (droppedAccounts > 0) {
    warnings.push({
      code: 'accounts-dropped',
      message: t('有 {count} 个账户的协议、地址或端口无效，已跳过。', { count: droppedAccounts }),
    });
  }
  const droppedBindings = rawCounts.bindings - counts.bindings;
  if (droppedBindings > 0) {
    warnings.push({
      code: 'bindings-dropped',
      message: t('有 {count} 条站点绑定无效或与已有规则重复，已跳过或合并。', { count: droppedBindings }),
    });
  }
  const droppedRules = rawCounts.rules - counts.rules;
  if (droppedRules > 0) {
    warnings.push({
      code: 'rules-dropped',
      message: t('有 {count} 条清单规则重复或无法识别，已合并或跳过。', { count: droppedRules }),
    });
  }
  const socks5WithCredentials = rawAccounts.some(
    (account) =>
      account &&
      String(account.scheme || '').toLowerCase() === 'socks5' &&
      (Boolean(account.username) || Boolean(account.password)),
  );
  if (socks5WithCredentials) {
    warnings.push({
      code: 'socks5-credentials-dropped',
      message: t('Chromium 不支持 SOCKS5 用户名 / 密码认证，备份中 SOCKS5 账户的凭据已被忽略。'),
    });
  }
  if (raw.includesCredentials === false && counts.accounts > 0) {
    warnings.push({
      code: 'no-credentials',
      message: t('这份备份未包含 HTTP / HTTPS 账户的用户名与密码，需要认证的代理在导入后要重新填写凭据。'),
    });
  }
  if (!counts.accounts && !counts.bindings && !counts.rules) {
    warnings.push({
      code: 'empty-backup',
      message: t('备份中没有任何配置，导入后会得到一个空配置（全部直连）。'),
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
