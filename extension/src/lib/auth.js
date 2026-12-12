/**
 * 代理认证挑战 → 选择要回填的账户。
 *
 * 为什么要单独处理：Chromium 对 **HTTPS 代理**的 407 挑战有时不提供
 * `details.challenger.host`（或端口），只按旧逻辑「host 和 port 必须都有」会直接
 * 放弃回答，浏览器就会弹出代理登录框；表现为「凭据明明配置好了，某些页面却弹窗」。
 *
 * 选择顺序：
 *  1. 挑战方地址已知：只匹配同一 host（端口未知时忽略端口）的带凭据账户，
 *     多个匹配时优先当前请求实际路由到的账户，其次默认账户；
 *  2. 挑战方地址为空：按当前请求的实际路由取账户；只有一个带凭据账户时直接用它；
 *  3. 都不满足则返回 null，交给浏览器处理，绝不把凭据发给不明确的代理。
 */

import { resolveRoute } from './route.js';
import { defaultAccountOf } from './state.js';

/** 从请求 URL 取 http(s) 主机名；其它协议返回空字符串。 */
export function hostnameOfUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  } catch {
    return '';
  }
}

/** 挑战方主机名规范化（小写、去 IPv6 方括号）。 */
function normalizeChallengerHost(host) {
  return String(host || '')
    .trim()
    .toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]$/, '');
}

/**
 * @param {object} state 扩展状态
 * @param {{isProxy?:boolean,url?:string,challenger?:{host?:string,port?:number}}} details
 * @returns {{id:string,username:string,password?:string}|null}
 */
export function pickProxyAuthAccount(state, details) {
  if (!state || !details || details.isProxy !== true) return null;
  const accounts = (state.accounts || []).filter(
    (account) => account && typeof account.username === 'string' && account.username,
  );
  if (!accounts.length) return null;

  const challenger = details.challenger || {};
  const challengerHost = normalizeChallengerHost(challenger.host);
  const challengerPort = Number(challenger.port) || 0;

  const urlHost = hostnameOfUrl(details.url);
  const route = urlHost ? resolveRoute(state, urlHost) : null;
  const routeAccount = route && route.type === 'proxy' ? route.account : null;

  const preferRouteThenDefault = (candidates) => {
    if (routeAccount) {
      const matched = candidates.find((account) => account.id === routeAccount.id);
      if (matched) return matched;
    }
    const defaultAccount = defaultAccountOf(state);
    if (defaultAccount) {
      const matched = candidates.find((account) => account.id === defaultAccount.id);
      if (matched) return matched;
    }
    return candidates[0];
  };

  if (!challengerHost) {
    // HTTPS 代理的挑战可能不带挑战方地址：按这个请求实际应走的路由回填。
    if (routeAccount && routeAccount.username) return routeAccount;
    if (accounts.length === 1) return accounts[0];
    return null;
  }

  const candidates = accounts.filter((account) => {
    if (String(account.host || '').trim().toLowerCase() !== challengerHost) return false;
    if (challengerPort && Number(account.port) !== challengerPort) return false;
    return true;
  });
  if (!candidates.length) return null;
  return preferRouteThenDefault(candidates);
}
