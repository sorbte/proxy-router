/**
 * UI 文案格式化小工具（popup / options / background 共用）。
 */
import { MODES, PROTOCOL_LABELS } from './constants.js';

/** @param {string} id */
export function modeById(id) {
  return MODES.find((m) => m.id === id) || MODES[0];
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
  return LEVEL_OF_CONTROL_TEXT[level] || LEVEL_OF_CONTROL_TEXT.unknown;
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
  if (!proxy || !proxy.host) return '未配置代理服务器';
  return `${schemeLabel(proxy.scheme)} · ${proxy.host}:${proxy.port}`;
}

/**
 * 账户展示名，例如 "默认账户 · HTTP proxy.example.com:3128"
 * @param {{name?:string,scheme?:string,host?:string,port?:number}|null|undefined} account
 */
export function describeAccount(account) {
  if (!account) return '未选择账户';
  return `${account.name || '未命名账户'} · ${describeProxy(account)}`;
}

/** @param {number|string} count */
export function describeRuleCount(count) {
  const n = Number(count) || 0;
  return `${n} 条规则`;
}

/**
 * 生成一句全局模式的说明文案。
 * @param {{mode:string,accounts?:object[],defaultAccountId?:string,whitelist:string[]}} state
 */
export function describeMode(state) {
  if (state.mode === 'direct') return '所有流量直连，不使用代理服务器。';
  const account = (state.accounts || []).find((a) => a.id === state.defaultAccountId) || (state.accounts || [])[0];
  const server = describeProxy(account);
  if (state.mode === 'proxy') return `所有流量 → 默认账户 ${server}`;
  return `清单内 ${describeRuleCount((state.whitelist || []).length)}站点 → 默认账户 ${server}；清单外 → 直连`;
}
