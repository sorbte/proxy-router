/**
 * UI 文案格式化小工具（popup / options / background 共用）。
 */
import { MODES, PROTOCOL_LABELS } from './constants.js';
import { t } from '../shared/i18n.js';

/** @param {string} id */
export function modeById(id) {
  const mode = MODES.find((m) => m.id === id) || MODES[0];
  return { ...mode, label: t(mode.label) };
}

/** @param {string} scheme */
export function schemeLabel(scheme) {
  return PROTOCOL_LABELS[scheme] || String(scheme || '').toUpperCase();
}

/** `levelOfControl` → 中文状态文案。 */
const LEVEL_OF_CONTROL_TEXT = {
  controlled_by_this_extension: '已生效',
  controllable_by_this_extension: '可控制',
  controlled_by_other_extensions: '被其他扩展接管',
  not_controllable: '被系统策略限制',
  unknown: '未知',
};

/** @param {string} level */
export function levelOfControlText(level) {
  return t(LEVEL_OF_CONTROL_TEXT[level] || LEVEL_OF_CONTROL_TEXT.unknown);
}

/** HTML 转义（UI 拼接少量 innerHTML 时使用）。 */
export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * "HTTP · proxy.example.com:3128"
 * @param {{scheme?:string,host?:string,port?:number}|null|undefined} proxy
 */
export function describeProxy(proxy) {
  if (!proxy || !proxy.host) return t('未配置代理服务器');
  return `${schemeLabel(proxy.scheme)} · ${proxy.host}:${proxy.port}`;
}

/**
 * 账户展示名，例如 "默认账户 · HTTP proxy.example.com:3128"
 * @param {{name?:string,scheme?:string,host?:string,port?:number}|null|undefined} account
 */
export function describeAccount(account) {
  if (!account) return t('未选择账户');
  return `${account.name || t('未命名账户')} · ${describeProxy(account)}`;
}

/** @param {number|string} count */
export function describeRuleCount(count) {
  const n = Number(count) || 0;
  return t('{count} 条规则', { count: n });
}

/** @param {{direct?:string[],proxy?:string[]}|null|undefined} auto */
export function describeAutoCounts(auto) {
  const direct = auto && Array.isArray(auto.direct) ? auto.direct.length : 0;
  const proxy = auto && Array.isArray(auto.proxy) ? auto.proxy.length : 0;
  return t('直连 {direct} / 代理 {proxy}', { direct, proxy });
}

/** @param {string|undefined} unmatched */
export function describeUnmatched(unmatched) {
  return unmatched === 'proxy' ? t('代理') : t('直连');
}

/**
 * 生成一句全局模式的说明文案。
 * @param {{mode:string,accounts?:object[],defaultAccountId?:string,auto?:{unmatched?:string,direct?:string[],proxy?:string[]}}} state
 */
export function describeMode(state) {
  if (state.mode === 'direct') return t('所有流量直连，不使用代理服务器。');
  const account = (state.accounts || []).find((a) => a.id === state.defaultAccountId) || (state.accounts || [])[0];
  const server = describeProxy(account);
  if (state.mode === 'proxy') return t('所有流量 → 默认账户 {server}', { server });
  const auto = state.auto || {};
  return t('{counts}；未匹配 → {fallback}', {
    counts: describeAutoCounts(auto),
    fallback: auto.unmatched === 'proxy' ? t('默认账户 {server}', { server }) : t('直连'),
  });
}
