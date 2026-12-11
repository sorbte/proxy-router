/**
 * 解析某个域名最终会走哪条路由（站点绑定 > 全局模式 > 自动清单兜底）。
 * 纯函数，不依赖 chrome.*，background / popup / 单测共用。
 */
import { isLocalHostName, matchBinding, matchWhitelist } from './pac.js';
import { defaultAccountOf, findAccount } from './state.js';

/** 没有可用代理账户时，任何「代理」意图都退化为直连。 */
function proxyOrDirect(state, reason) {
  const account = defaultAccountOf(state);
  if (!account) return { type: 'direct', reason: 'no-account' };
  return { type: 'proxy', reason, account };
}

/**
 * @param {object} state 扩展状态
 * @param {string} host 目标域名（不含端口）
 * @returns {{
 *   type: 'direct'|'proxy'|'unknown',
 *   reason: 'local'|'binding'|'global'|'auto-list'|'auto-default'|'no-account'|'empty',
 *   pattern?: string,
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

  const bypassLocal = !(state.auto && state.auto.bypassLocal === false);
  if (bypassLocal && isLocalHostName(normalized)) {
    return { type: 'direct', reason: 'local' };
  }

  const binding = matchBinding(normalized, state.bindings || []);
  if (binding) {
    if (binding.action === 'direct') {
      return { type: 'direct', reason: 'binding', pattern: binding.pattern, binding };
    }
    const account =
      binding.accountId === 'default'
        ? defaultAccountOf(state)
        : findAccount(state, binding.accountId) || defaultAccountOf(state);
    if (!account) return { type: 'direct', reason: 'no-account', binding };
    return { type: 'proxy', reason: 'binding', pattern: binding.pattern, account, binding };
  }

  if (state.mode === 'direct') return { type: 'direct', reason: 'global' };
  if (state.mode === 'proxy') return proxyOrDirect(state, 'global');
  if (matchWhitelist(normalized, state.whitelist || [])) {
    return proxyOrDirect(state, 'auto-list');
  }
  return { type: 'direct', reason: 'auto-default' };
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
    route.type === 'direct' ? '直连' : `代理 · ${route.account ? route.account.name : '默认账户'}`;
  let why = '';
  switch (route.reason) {
    case 'local':
      why = '本地/内网地址';
      break;
    case 'binding':
      why = `站点绑定 ${route.pattern}`;
      break;
    case 'auto-list':
      why = '自动清单命中';
      break;
    case 'auto-default':
      why = '自动模式 · 未命中清单';
      break;
    case 'no-account':
      why = '没有可用的代理账户';
      break;
    case 'global':
      why = route.type === 'proxy' ? '全局代理' : '全局直连';
      break;
    default:
      why = '';
  }
  return why ? `${base}（${why}）` : base;
}
