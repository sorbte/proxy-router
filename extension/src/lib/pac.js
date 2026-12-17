/**
 * PAC（Proxy Auto-Config）生成 + 域名/站点绑定匹配。
 *
 * 功能：
 *  - 多个代理账户（每个账户可以是 http / https / socks5）；
 *  - 站点绑定：按域名把站点绑定到「直连」或某个代理账户；
 *  - 站点绑定优先级高于全局模式（自动 / 直连 / 代理）；
 *  - 自动模式：直连 / 代理双清单按具体度匹配（并列直连优先），未匹配可选直连或代理；
 *  - 全局模式作为兜底：代理 = 全部走默认账户；直连 = 全部直连；不再硬编码本地直连。
 *
 * 纯函数模块，不依赖 chrome.*，Node 单测可直接 import。
 * Chromium 要求 PAC 数据必须是纯 ASCII，因此所有规则/账户信息都会先规范化。
 */
import { t } from '../shared/i18n.js';

/** 协议 → PAC 返回值指令。Chromium 支持的 PAC 指令：PROXY / HTTPS / SOCKS / SOCKS4 / SOCKS5 / DIRECT。 */
const PAC_DIRECTIVE_BY_SCHEME = {
  http: 'PROXY',
  https: 'HTTPS',
  socks5: 'SOCKS5',
};

/** 站点绑定的动作。 */
const BINDING_ACTIONS = ['direct', 'proxy'];

/** 自动模式的未匹配默认走向。 */
export const AUTO_UNMATCHED_VALUES = ['direct', 'proxy'];

/**
 * 新安装 / 从旧版 bypassLocal=true 迁移时，自动模式直连清单里的本地与内网默认项。
 * 这些是普通可编辑规则，不再在 PAC / 路由 / fixed_servers 中硬编码为本地直连。
 */
export const LOCAL_DIRECT_RULES = Object.freeze([
  'localhost',
  '*.local',
  '*.internal',
  '::1',
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '0.0.0.0/8',
]);

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

/**
 * 规范化主机名：小写、去空白、去 IPv6 方括号、去末尾的点。
 * @param {unknown} host
 * @returns {string}
 */
function normalizeHost(host) {
  if (typeof host !== 'string') return '';
  let h = host.trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

/**
 * 把规则转成 ASCII（IDN 域名转 Punycode）。
 * Chrome 要求 PAC 数据必须是纯 ASCII，否则 chrome.proxy.settings.set 会报错。
 * @param {string} rule
 * @returns {string} 无法转换时返回空字符串
 */
function toAsciiRule(rule) {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(rule)) return rule;
  if (rule.includes('*')) return '';
  try {
    const host = new URL('http://' + rule + '/').hostname;
    // eslint-disable-next-line no-control-regex
    return /^[\x00-\x7F]*$/.test(host) ? host : '';
  } catch {
    return '';
  }
}

/**
 * IPv4 字符串 → 0..4294967295；非法返回 -1。
 * 实现保持 ES5 写法，会被内联进生成的 PAC 脚本。
 * @param {unknown} value
 * @returns {number}
 */
export function ipv4ToNumber(value) {
  var text = String(value == null ? '' : value).trim();
  var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return -1;
  var out = 0;
  for (var i = 1; i <= 4; i += 1) {
    var n = Number(m[i]);
    if (n > 255) return -1;
    out = out * 256 + n;
  }
  return out;
}

/**
 * 解析 IPv4 CIDR，返回规范化网络地址与前缀长度；非法返回 null。
 * 仅 Node / 纯函数侧使用，PAC 内联的是更小的 `cidrMatch`。
 * @param {unknown} value
 * @returns {{address:string,prefix:number,canonical:string}|null}
 */
export function parseIpv4Cidr(value) {
  var text = String(value == null ? '' : value).trim();
  var slash = text.indexOf('/');
  if (slash < 1 || text.indexOf('/', slash + 1) >= 0) return null;
  var ip = ipv4ToNumber(text.slice(0, slash));
  var prefixText = text.slice(slash + 1);
  if (ip < 0 || !/^\d{1,2}$/.test(prefixText)) return null;
  var prefix = Number(prefixText);
  if (prefix < 0 || prefix > 32) return null;
  var block = Math.pow(2, 32 - prefix);
  var network = Math.floor(ip / block) * block;
  var address = [24, 16, 8, 0].map(function (shift) {
    return String(Math.floor(network / Math.pow(2, shift)) % 256);
  }).join('.');
  return { address: address, prefix: prefix, canonical: address + '/' + prefix };
}

/**
 * host 是否落在 IPv4 CIDR 规则内。ES5 写法，会被内联进 PAC。
 * @param {unknown} host
 * @param {unknown} rule
 * @returns {boolean}
 */
export function cidrMatch(host, rule) {
  var text = String(rule == null ? '' : rule).trim();
  var slash = text.indexOf('/');
  if (slash < 1) return false;
  var base = ipv4ToNumber(text.slice(0, slash));
  var ip = ipv4ToNumber(host);
  if (base < 0 || ip < 0) return false;
  var prefixText = text.slice(slash + 1);
  if (!/^\d{1,2}$/.test(prefixText)) return false;
  var prefix = Number(prefixText);
  if (prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  var block = Math.pow(2, 32 - prefix);
  return Math.floor(ip / block) === Math.floor(base / block);
}

/**
 * IPv6 地址 → 8 组四位十六进制的统一键（用于精确比较）；非法返回空字符串。
 * 支持 `::` 压缩、方括号、区域 id 与末尾内嵌 IPv4。ES5 写法，会被内联进 PAC。
 * @param {unknown} value
 * @returns {string}
 */
export function ipv6Key(value) {
  var text = String(value == null ? '' : value).trim().toLowerCase();
  if (text.charAt(0) === '[' && text.charAt(text.length - 1) === ']') {
    text = text.slice(1, -1);
  }
  var pct = text.indexOf('%');
  if (pct >= 0) text = text.slice(0, pct);
  if (text.indexOf(':') < 0) return '';
  var halves = text.split('::');
  if (halves.length > 2) return '';

  function expandSide(part) {
    if (!part) return [];
    var items = part.split(':');
    var last = items[items.length - 1];
    if (last.indexOf('.') >= 0) {
      var v4 = ipv4ToNumber(last);
      if (v4 < 0) return null;
      items.pop();
      items.push(Math.floor(v4 / 65536).toString(16));
      items.push((v4 % 65536).toString(16));
    }
    return items;
  }

  var head = expandSide(halves[0]);
  var tail = halves.length === 2 ? expandSide(halves[1]) : [];
  if (!head || !tail) return '';
  var groups;
  if (halves.length === 1) {
    if (head.length !== 8) return '';
    groups = head;
  } else {
    if (head.length + tail.length >= 8) return '';
    var zeros = 8 - head.length - tail.length;
    groups = head.slice();
    for (var i = 0; i < zeros; i += 1) groups.push('0');
    groups = groups.concat(tail);
  }
  for (var j = 0; j < groups.length; j += 1) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[j])) return '';
  }
  for (var k = 0; k < groups.length; k += 1) {
    while (groups[k].length < 4) groups[k] = '0' + groups[k];
  }
  return groups.join(':');
}

/**
 * 把合法 IPv6（任意压缩 / 展开 / 内嵌 IPv4 写法）规范化为唯一的压缩文本：
 * 小写、去前导零、最长零段用 `::` 表示（并列取最左）。非法返回空字符串。
 * @param {unknown} value
 * @returns {string}
 */
function canonicalIpv6(value) {
  const key = ipv6Key(value);
  if (!key) return '';
  const groups = key.split(':').map((group) => group.replace(/^0+(?=.)/, ''));
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== '0') {
      i += 1;
      continue;
    }
    let end = i;
    while (end < groups.length && groups[end] === '0') end += 1;
    if (end - i > bestLen) {
      bestStart = i;
      bestLen = end - i;
    }
    i = end;
  }
  if (bestLen >= 2) {
    const left = groups.slice(0, bestStart).join(':');
    const right = groups.slice(bestStart + bestLen).join(':');
    return `${left}::${right}`;
  }
  return groups.join(':');
}

/**
 * 规范化单条规则：小写、去协议/路径/端口、去首尾点、IDN → Punycode。
 * 语义：`.example.com` 与 `example.com` 等价（匹配根域及子域）。
 * 精确 IPv6 会压缩成唯一规范写法，保证不同拼写在去重 / 冲突检测 / 具体度中一致。
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeRule(text) {
  if (typeof text !== 'string') return '';
  let t = text.trim();
  if (!t || t.startsWith('#') || t.startsWith('//')) return '';
  t = t.toLowerCase();
  t = t.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  if (t.startsWith('[') && t.includes(']')) {
    const end = t.indexOf(']');
    const inner = t.slice(1, end);
    const rest = t.slice(end + 1);
    const restCut = rest.search(/[/?#]/);
    const restHead = restCut >= 0 ? rest.slice(0, restCut) : rest;
    if (restHead && !/^:\d+$/.test(restHead)) return '';
    t = inner;
  } else {
    // IPv4 字面量后的 `/...` 必须是合法 CIDR，不能当成路径截断成一个单主机规则。
    if (/^\d{1,3}(?:\.\d{1,3}){3}\//.test(t)) {
      const cidr = parseIpv4Cidr(t);
      return cidr ? cidr.canonical : '';
    }
    const cut = t.search(/[/?#]/);
    if (cut >= 0) t = t.slice(0, cut);
  }
  // 去掉 :port（IPv6 含多个冒号，不处理）
  if ((t.match(/:/g) || []).length === 1) t = t.replace(/:\d+$/, '');
  t = t.replace(/^\.+/, '').replace(/\.+$/, '');
  if (t.includes('/')) return '';
  if (t.includes(':')) return canonicalIpv6(t);
  return toAsciiRule(t);
}

/**
 * 校验单条域名 / 通配符 / IPv4 CIDR / 精确 IPv6 规则是否可识别。
 * @param {unknown} text
 * @returns {boolean}
 */
export function isValidRuleText(text) {
  const rule = normalizeRule(typeof text === 'string' ? text : '');
  if (!rule || rule.length > 253 || /\s/.test(rule)) return false;
  if (rule.includes('/')) return Boolean(parseIpv4Cidr(rule));
  if (rule.includes(':')) return Boolean(ipv6Key(rule));
  if (rule.includes('*')) {
    return /^[a-z0-9*._-]+$/.test(rule) && !rule.includes('..');
  }
  return /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(rule);
}

/**
 * 把用户输入的清单（数组或按行文本）规范化成规则数组。
 * @param {string[]|string|null|undefined} input
 * @returns {string[]}
 */
export function normalizeWhitelist(input) {
  const lines = Array.isArray(input) ? input : String(input == null ? '' : input).split(/\r?\n/);
  const seen = new Set();
  const rules = [];
  for (const raw of lines) {
    if (typeof raw !== 'string') continue;
    const text = normalizeRule(raw);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    rules.push(text);
  }
  return rules;
}

/**
 * PAC 内使用的通配符匹配（只支持 *，不引入正则）。
 * @param {string} str
 * @param {string} pattern
 * @returns {boolean}
 */
export function wildcardMatch(str, pattern) {
  let s = 0;
  let p = 0;
  let star = -1;
  let mark = 0;
  while (s < str.length) {
    if (p < pattern.length && pattern.charAt(p) === '*') {
      star = p++;
      mark = s;
    } else if (p < pattern.length && pattern.charAt(p) === str.charAt(s)) {
      p++;
      s++;
    } else if (star !== -1) {
      p = star + 1;
      s = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern.charAt(p) === '*') p++;
  return p === pattern.length;
}

/**
 * 单条规则是否命中 host。
 *
 * 规则语义（与 UI 帮助文案一致）：
 * - `*`                 → 命中所有
 * - `example.com`       → example.com 及其所有子域名
 * - `.example.com`      → 同上（兼容常见写法）
 * - `*.example.com`     → example.com 的子域名（不含根域）
 * - `*keyword*`         → 通配符匹配整个 host
 * @param {string} host
 * @param {string} rule
 * @returns {boolean}
 */
export function hostMatchesRule(host, rule) {
  const h = normalizeHost(host);
  let r = String(rule || '').trim().toLowerCase();
  if (!h || !r) return false;
  if (r === '*') return true;
  r = r.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!r) return false;
  if (r.includes('/')) return cidrMatch(h, r);
  if (r.includes(':')) {
    const ruleKey = ipv6Key(r);
    if (!ruleKey) return false;
    const hostKey = ipv6Key(h);
    return Boolean(hostKey) && hostKey === ruleKey;
  }
  if (r.includes('*')) return wildcardMatch(h, r);
  return h === r || (h.length > r.length && h.slice(-(r.length + 1)) === '.' + r);
}

/**
 * @param {string} host
 * @param {string[]} rules 已 normalizeWhitelist 的规则
 * @returns {boolean}
 */
export function matchWhitelist(host, rules) {
  const list = Array.isArray(rules) ? rules : normalizeWhitelist(rules);
  return list.some((rule) => hostMatchesRule(host, rule));
}

/**
 * 将直连 / 代理双清单规范化为存储形态 { unmatched, direct, proxy }。
 * - 同一规范化规则只能在一个清单里；冲突时直连优先（从代理清单移除）。
 * - 清单内部保持用户添加顺序；匹配与 PAC 生成时再按具体度排序。
 * @param {unknown} input
 * @returns {{unmatched:'direct'|'proxy', direct:string[], proxy:string[]}}
 */
export function normalizeAutoRules(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const direct = normalizeWhitelist(Array.isArray(src.direct) ? src.direct : []).filter(
    (rule) => isValidRuleText(rule),
  );
  const directSet = new Set(direct);
  const proxy = normalizeWhitelist(Array.isArray(src.proxy) ? src.proxy : []).filter(
    (rule) => !directSet.has(rule) && isValidRuleText(rule),
  );
  return {
    unmatched: AUTO_UNMATCHED_VALUES.includes(src.unmatched) ? src.unmatched : 'direct',
    direct,
    proxy,
  };
}

/**
 * 一条自动规则的具体度。域名 / 通配符沿用站点绑定的具体度算法；
 * IPv4 CIDR 位于通配符与多标签域名之间，前缀越长越具体。
 * @param {string|{pattern?:string}} rule
 * @returns {number}
 */
export function ruleSpecificity(rule) {
  const text = typeof rule === 'string' ? rule : rule && rule.pattern;
  const pattern = normalizeRule(String(text || '').trim());
  if (!pattern) return 0;
  const cidr = parseIpv4Cidr(pattern);
  if (cidr) return 1_500_000 + cidr.prefix * 1000 + 1;
  return bindingSpecificity(pattern);
}

/**
 * 合并两个自动清单并按优先级排序；具体度相同时直连优先。
 * @param {unknown} autoRules
 * @returns {{pattern:string, action:'direct'|'proxy'}[]}
 */
export function sortAutoRuleEntries(autoRules) {
  const auto = normalizeAutoRules(autoRules);
  const entries = [
    ...auto.direct.map((pattern) => ({ pattern, action: 'direct' })),
    ...auto.proxy.map((pattern) => ({ pattern, action: 'proxy' })),
  ];
  return entries.sort((a, b) => {
    const diff = ruleSpecificity(b.pattern) - ruleSpecificity(a.pattern);
    if (diff) return diff;
    if (a.action !== b.action) return a.action === 'direct' ? -1 : 1;
    return a.pattern.localeCompare(b.pattern);
  });
}

/**
 * 在双清单中为 host 找到最具体的命中规则；并列时直连优先。
 * @param {string} host
 * @param {unknown} autoRules
 * @returns {{action:'direct'|'proxy', pattern:string}|null}
 */
export function matchAutoRule(host, autoRules) {
  const auto = normalizeAutoRules(autoRules);
  const bestMatch = (rules) => {
    let best = null;
    for (const rule of rules) {
      if (!hostMatchesRule(host, rule)) continue;
      if (!best || ruleSpecificity(rule) > ruleSpecificity(best)) best = rule;
    }
    return best;
  };
  const direct = bestMatch(auto.direct);
  const proxy = bestMatch(auto.proxy);
  if (!direct && !proxy) return null;
  if (direct && !proxy) return { action: 'direct', pattern: direct };
  if (proxy && !direct) return { action: 'proxy', pattern: proxy };
  return ruleSpecificity(direct) >= ruleSpecificity(proxy)
    ? { action: 'direct', pattern: direct }
    : { action: 'proxy', pattern: proxy };
}

/**
 * 常见二级公共后缀表（常用后缀的手写子集，不是完整的 Public Suffix List），
 * 用于把站点绑定到“可注册域名”。
 * 例如 a.example.com 与 b.example.com → 绑定 example.com；
 * 而 user.github.io 仍绑定 user.github.io（不会误伤其它 github.io 用户）。
 */
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.hk', 'net.hk', 'org.hk', 'edu.hk', 'gov.hk',
  'com.tw', 'net.tw', 'org.tw', 'edu.tw', 'gov.tw',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'co.kr', 'or.kr', 'ne.kr', 'go.kr',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz', 'govt.nz',
  'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'com.br', 'net.br', 'org.br',
  'co.in', 'net.in', 'org.in', 'gen.in', 'firm.in', 'ind.in',
  'com.mx', 'com.tr', 'com.ru', 'com.ua', 'co.il', 'co.za', 'co.id',
  'co.th', 'com.vn', 'com.my', 'com.ph', 'com.sa', 'com.eg', 'com.ar',
  'com.co', 'com.pe', 'com.ve', 'com.pk', 'com.bd', 'com.np', 'com.kw',
  'com.qa', 'com.om', 'com.bh', 'com.jo', 'com.lb', 'com.dz', 'com.ma',
  'github.io', 'gitlab.io', 'pages.dev', 'vercel.app', 'netlify.app',
  'herokuapp.com', 'cloudfront.net', 'amazonaws.com', 'azurewebsites.net',
  'appspot.com', 'blogspot.com', 'firebaseapp.com', 'web.app', 'workers.dev',
  'nip.io', 'sslip.io', 'xip.io', 'internal', 'localhost.direct',
]);

/**
 * 取 host 的可注册域名（eTLD+1）。IP、localhost、单标签内网主机名原样返回。
 * @param {string} host
 * @returns {string}
 */
export function registrableDomain(host) {
  const h = normalizeHost(host);
  if (!h) return '';
  if (h === 'localhost' || h.endsWith('.localhost')) return h;
  if (h.includes(':')) return h; // IPv6
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(h)) return h; // IPv4
  const labels = h.split('.').filter(Boolean);
  if (labels.length <= 2) return h;
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(labels.slice(-2).join('.'))) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}

/**
 * popup 快捷绑定使用的站点级规则：绑定到可注册域名，从而覆盖同站点的其它子域名
 * （例如在 a.example.com 上绑定，会自动覆盖 b.example.com 这类同域子站）。
 * @param {string} host
 * @returns {string}
 */
export function bindingPatternForHost(host) {
  const h = normalizeHost(host);
  if (!h) return '';
  return registrableDomain(h);
}

/**
 * 校验并规范化代理服务器配置。
 * @param {unknown} proxy
 * @returns {{ok:true, proxy:{scheme:string,host:string,port:number}}|{ok:false,error:string}}
 */
export function validateProxy(proxy) {
  const p = proxy && typeof proxy === 'object' ? proxy : {};
  const scheme = typeof p.scheme === 'string' ? p.scheme.toLowerCase() : '';
  if (!Object.prototype.hasOwnProperty.call(PAC_DIRECTIVE_BY_SCHEME, scheme)) {
    return { ok: false, error: t('代理协议必须是 http / https / socks5 之一') };
  }
  const host = normalizeHost(p.host);
  if (!host) return { ok: false, error: t('代理服务器地址不能为空') };
  if (host.length > 253) return { ok: false, error: t('代理服务器地址过长') };
  if (host.includes(':')) {
    if (!/^[0-9a-f:.]+$/.test(host)) return { ok: false, error: t('IPv6 地址格式不正确') };
  } else {
    if (!/^[a-z0-9._-]+$/i.test(host)) {
      return { ok: false, error: t('代理服务器地址只能包含字母、数字、点、连字符') };
    }
    if (!/[a-z0-9]/i.test(host) || host.split('.').some((label) => !label)) {
      return { ok: false, error: t('代理服务器地址格式不正确') };
    }
  }
  const rawPort = typeof p.port === 'string' && p.port.trim() !== '' ? Number(p.port) : p.port;
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    return { ok: false, error: t('代理端口必须是 1-65535 之间的整数') };
  }
  return { ok: true, proxy: { scheme, host, port: rawPort } };
}

/** PAC 里的 host:port 片段（IPv6 需要方括号）。 */
function directiveHost(host) {
  return host.includes(':') ? `[${host}]` : host;
}

/**
 * 代理账户 → PAC 指令，例如 "PROXY 192.0.2.1:3128" / "HTTPS host:443" / "SOCKS5 host:1080"。
 * @param {{scheme:string,host:string,port:number}} account
 * @returns {string}
 */
export function accountDirective(account) {
  const v = validateProxy(account);
  if (!v.ok) throw new Error(v.error);
  const p = v.proxy;
  return `${PAC_DIRECTIVE_BY_SCHEME[p.scheme]} ${directiveHost(p.host)}:${p.port}`;
}

/**
 * 站点绑定规范化：规则去重（同一域名后者覆盖前者），按匹配优先级排序。
 * @param {unknown[]} input
 * @param {{id:string}[]} accounts
 * @returns {{pattern:string, action:'direct'|'proxy', accountId:string}[]}
 */
export function normalizeBindings(input, accounts = []) {
  const validIds = new Set((accounts || []).map((a) => a && a.id).filter(Boolean));
  const byPattern = new Map();
  const list = Array.isArray(input) ? input : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const pattern = normalizeRule(raw.pattern ?? raw.domain ?? raw.host ?? '');
    if (!pattern || !isValidRuleText(pattern)) continue;
    const action = raw.action;
    if (!BINDING_ACTIONS.includes(action)) continue;
    let accountId = 'default';
    if (action === 'proxy') {
      const candidate = typeof raw.accountId === 'string' ? raw.accountId : 'default';
      accountId = candidate === 'default' || validIds.has(candidate) ? candidate : 'default';
    }
    byPattern.set(pattern, { pattern, action, accountId });
  }
  return sortBindings([...byPattern.values()]);
}

/**
 * 绑定优先级（从高到低）：
 *  1. 「非通配符标签」越多越优先；
 *  2. 这些标签的总字符数越多越优先；
 *  3. 同等匹配范围下，不含通配符的规则优先；
 *  4. 通配规则之间，字面字符越多越优先（*keyword* > *，sub*.example.com > *.example.com）。
 * 结果是 `mail.example.com` > `example.com` > `*.example.com` > `*keyword*` > `*`。
 * @param {{pattern:string}|string} binding
 * @returns {number}
 */
export function bindingSpecificity(binding) {
  const pattern = typeof binding === 'string' ? binding : binding && binding.pattern;
  const text = String(pattern || '');
  if (!text) return 0;
  const labels = text.split('.').filter(Boolean);
  const literalLabels = labels.filter((label) => !label.includes('*'));
  const literalChars = literalLabels.join('').length;
  const allLiteralChars = text.replace(/\*/g, '').length;
  return (
    literalLabels.length * 1000000 +
    literalChars * 1000 +
    (text.includes('*') ? 0 : 100) +
    allLiteralChars
  );
}

/**
 * @param {{pattern:string}[]} bindings
 * @returns {{pattern:string}[]}
 */
export function sortBindings(bindings) {
  return [...(Array.isArray(bindings) ? bindings : [])].sort(
    (a, b) => ruleSpecificity(b) - ruleSpecificity(a),
  );
}

/**
 * 找到 host 命中的第一条绑定（bindings 需要已按优先级排序）。
 * @param {string} host
 * @param {{pattern:string, action:string, accountId:string}[]} bindings
 * @returns {{pattern:string, action:string, accountId:string}|null}
 */
export function matchBinding(host, bindings) {
  const list = Array.isArray(bindings) ? bindings : [];
  for (const binding of list) {
    if (hostMatchesRule(host, binding.pattern)) return binding;
  }
  return null;
}

/**
 * 生成固定代理配置（chrome.proxy fixed_servers 的 value）。
 * 全局「代理」模式不再有任何隐藏的本地直连例外：`<-loopback>` 抵消 Chrome 对
 * 回环地址的隐式绕过。需要本地直连时，请使用全局「直连」、自动模式、或站点绑定。
 * @param {{scheme:string,host:string,port:number}} proxy
 * @returns {chrome.proxy.ProxyConfig}
 */
export function fixedServersValue(proxy) {
  const v = validateProxy(proxy);
  if (!v.ok) throw new Error(v.error);
  const p = v.proxy;
  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: { scheme: p.scheme, host: p.host, port: p.port },
      // 固定服务器默认会隐式绕过回环；显式关闭后，全局「代理」才是真正全部走代理。
      bypassList: ['<-loopback>'],
    },
  };
}

/**
 * 生成 PAC 源码。
 *
 * @param {{
 *   mode?: 'auto'|'direct'|'proxy',
 *   accounts?: {id:string,name?:string,scheme:string,host:string,port:number}[],
 *   defaultAccountId?: string,
 *   auto?: {unmatched?:'direct'|'proxy', direct?:string[], proxy?:string[]},
 *   bindings?: {pattern:string,action:'direct'|'proxy',accountId:string}[],
 * }} config
 * @returns {string}
 */
export function buildPacScript(config = {}) {
  const mode = ['auto', 'direct', 'proxy'].includes(config.mode) ? config.mode : 'auto';
  const accounts = Array.isArray(config.accounts) ? config.accounts.filter(Boolean) : [];
  if (!accounts.length) throw new Error(t('没有可用的代理账户'));

  const accountMap = new Map();
  for (const account of accounts) {
    if (typeof account.id === 'string' && account.id) accountMap.set(account.id, account);
  }
  const fallbackAccount = accountMap.get(config.defaultAccountId) || accounts[0];
  const fallbackDirective = accountDirective(fallbackAccount);

  const ruleType = (pattern) => {
    if (parseIpv4Cidr(pattern)) return 'cidr';
    if (pattern.includes('*')) return 'glob';
    if (ipv6Key(pattern)) return 'ipv6';
    return 'suffix';
  };
  const compilePattern = (pattern) => {
    const type = ruleType(pattern);
    return { t: type, p: type === 'ipv6' ? ipv6Key(pattern) : pattern };
  };

  const bindings = normalizeBindings(config.bindings, accounts).map((binding) => {
    const account = binding.action === 'proxy' ? accountMap.get(binding.accountId) || fallbackAccount : null;
    return {
      ...compilePattern(binding.pattern),
      d: binding.action === 'direct' ? 'DIRECT' : accountDirective(account),
    };
  });

  const auto = normalizeAutoRules(config.auto || {});
  const autoRules = sortAutoRuleEntries(auto).map((entry) => ({
    ...compilePattern(entry.pattern),
    d: entry.action === 'direct' ? 'DIRECT' : fallbackDirective,
  }));
  const autoDefaultDirective = auto.unmatched === 'proxy' ? fallbackDirective : 'DIRECT';

  return `/*
 * Proxy Router PAC (generated)
 * global_mode=${mode} accounts=${accounts.length} bindings=${bindings.length} auto_rules=${autoRules.length} default=${auto.unmatched}
 * site bindings take priority; the most specific auto rule wins.
 * NOTE: PAC data must stay ASCII (Chrome requirement).
 */
var GLOBAL_MODE = ${JSON.stringify(mode)};
var DEFAULT_DIRECTIVE = ${JSON.stringify(fallbackDirective)};
var AUTO_DEFAULT_DIRECTIVE = ${JSON.stringify(autoDefaultDirective)};
var BINDINGS = ${JSON.stringify(bindings)};
var AUTO_RULES = ${JSON.stringify(autoRules)};

${ipv4ToNumber.toString()}

${cidrMatch.toString()}

${ipv6Key.toString()}

function globMatch(str, pattern) {
  var s = 0, p = 0, star = -1, mark = 0;
  while (s < str.length) {
    if (p < pattern.length && pattern.charAt(p) === '*') {
      star = p++;
      mark = s;
    } else if (p < pattern.length && pattern.charAt(p) === str.charAt(s)) {
      p++;
      s++;
    } else if (star !== -1) {
      p = star + 1;
      s = ++mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern.charAt(p) === '*') p++;
  return p === pattern.length;
}

function matchRule(h, type, p) {
  if (type === 'cidr') return cidrMatch(h, p);
  if (type === 'ipv6') return ipv6Key(h) === p;
  if (type === 'glob') return globMatch(h, p);
  return h === p || (h.length > p.length && h.slice(-(p.length + 1)) === '.' + p);
}

function matchListDirective(h, list) {
  for (var i = 0; i < list.length; i++) {
    var rule = list[i];
    if (matchRule(h, rule.t, rule.p)) return rule.d;
  }
  return null;
}

function FindProxyForURL(url, host) {
  try {
    var h = String(host || '').toLowerCase();
    if (h.charAt(0) === '[') h = h.slice(1, h.length - 1);
    if (h.charAt(h.length - 1) === '.') h = h.slice(0, h.length - 1);
    if (!h) return 'DIRECT';

    var bindingDirective = matchListDirective(h, BINDINGS);
    if (bindingDirective) return bindingDirective;

    if (GLOBAL_MODE === 'direct') return 'DIRECT';
    if (GLOBAL_MODE === 'proxy') return DEFAULT_DIRECTIVE;
    var autoDirective = matchListDirective(h, AUTO_RULES);
    if (autoDirective) return autoDirective;
    return AUTO_DEFAULT_DIRECTIVE;
  } catch (err) {
    /* on error fall back to direct */
  }
  return 'DIRECT';
}
`;
}
