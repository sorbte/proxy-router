/**
 * 解析某个域名最终会走哪条路由（站点绑定 > 全局模式 > 自动模式双清单 / 未匹配默认）。
 * 纯函数，不依赖 chrome.*，background / popup / 单测共用。
 */
import { matchAutoRule, matchBinding, normalizeAutoRules } from './pac.js';
import { defaultAccountOf, findAccount } from './state.js';
import { t } from '../shared/i18n.js';

/** 没有可用代理账户时，任何「代理」意图都退化为直连。 */
function proxyOrDirect(state, reason, extra = {}) {
  const account = defaultAccountOf(state);
  if (!account) return { type: 'direct', reason: 'no-account', ...extra };
  return { type: 'proxy', reason, account, ...extra };
}

/**
 * @param {object} state 扩展状态
 * @param {string} host 目标域名（不含端口）
 * @returns {{
 *   type: 'direct'|'proxy'|'unknown',
 *   reason: 'binding'|'global'|'auto-rule'|'auto-default'|'no-account'|'empty',
 *   pattern?: string,
 *   action?: 'direct'|'proxy',
 *   unmatched?: 'direct'|'proxy',
 *   account?: object,
 *   binding?: object,
 * }}
 */
export function resolveRoute(state, host) {
  const normalized = String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .replace(/\.$/, '');
  if (!normalized || !state) return { type: 'unknown', reason: 'empty' };

  const binding = matchBinding(normalized, state.bindings || []);
  if (binding) {
    if (binding.action === 'direct') {
      return { type: 'direct', reason: 'binding', pattern: binding.pattern, binding };
    }
    const account =
      binding.accountId === 'default'
        ? defaultAccountOf(state)
        : findAccount(state, binding.accountId) || defaultAccountOf(state);
    if (!account) return { type: 'direct', reason: 'no-account', pattern: binding.pattern, binding };
    return { type: 'proxy', reason: 'binding', pattern: binding.pattern, account, binding };
  }

  if (state.mode === 'direct') return { type: 'direct', reason: 'global' };
  if (state.mode === 'proxy') return proxyOrDirect(state, 'global');
  if (state.mode === 'auto') {
    const auto = normalizeAutoRules(state.auto || {});
    const matched = matchAutoRule(normalized, auto);
    if (matched) {
      const extra = { pattern: matched.pattern, action: matched.action };
      if (matched.action === 'direct') return { type: 'direct', reason: 'auto-rule', ...extra };
      return proxyOrDirect(state, 'auto-rule', extra);
    }
    if (auto.unmatched === 'proxy') return proxyOrDirect(state, 'auto-default', { unmatched: 'proxy' });
    return { type: 'direct', reason: 'auto-default', unmatched: 'direct' };
  }
  return { type: 'direct', reason: 'auto-default', unmatched: 'direct' };
}

/**
 * 某个页面实际生效的「模式 id」，用于工具栏图标 / 徽标：
 * 站点绑定优先，无法判断（内部页面、空 host）时回落到全局模式。
 * @param {object} state
 * @param {string} host http(s) 主机名；空字符串表示页面不能绑定
 * @returns {'auto'|'direct'|'proxy'}
 */
export function effectiveModeId(state, host) {
  if (!state) return 'auto';
  if (!host) return state.mode;
  const route = resolveRoute(state, host);
  if (route.type === 'proxy') return 'proxy';
  if (route.type === 'direct') return 'direct';
  return state.mode;
}

/**
 * 路由的可读描述（popup 用）。
 * @param {ReturnType<typeof resolveRoute>} route
 * @returns {string}
 */
export function describeRoute(route) {
  if (!route || route.type === 'unknown') return '';
  const base =
    route.type === 'direct'
      ? t('直连')
      : t('代理 · {account}', { account: route.account ? route.account.name : t('默认账户') });
  let why = '';
  switch (route.reason) {
    case 'binding':
      why = t('站点绑定 {pattern}', { pattern: route.pattern });
      break;
    case 'auto-rule':
      why = t('自动模式 · {kind} {pattern}', {
        kind: route.action === 'direct' ? t('直连规则') : t('代理规则'),
        pattern: route.pattern,
      });
      break;
    case 'auto-default':
      why = t('自动模式 · 未匹配（{fallback}）', {
        fallback: route.unmatched === 'proxy' ? t('默认代理') : t('默认直连'),
      });
      break;
    case 'no-account':
      why = t('没有可用的代理账户');
      break;
    case 'global':
      why = t(route.type === 'proxy' ? '全局代理' : '全局直连');
      break;
    default:
      why = '';
  }
  return why ? t('{base}（{why}）', { base, why }) : base;
}
