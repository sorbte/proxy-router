/**
 * 轻量双语（简体中文 / English）运行时。
 *
 * - 源码与 HTML 默认仍以简体中文为基准；EN_MESSAGES 用中文源文本（含 {name} 占位符）
 *   映射到英文。这样不会改动中文界面，也能在源码里直接搜索到文案。
 * - 偏好保存在扩展页共享的 localStorage：auto（跟随浏览器语言）/ zh-CN / en。
 *   默认 auto：浏览器语言以 zh 开头时中文，其它语言（含英文）显示英文。
 * - 纯函数模块（format / route / backup / autoRules 等）也使用 t()：Node 单测默认
 *   zh 不受影响；扩展页面在加载时调用 initI18n() 设置运行时语言。
 * - 静态 HTML 通过 applyStaticI18n() 遍历文本节点与 placeholder / title / aria-label
 *   翻译；少量含内联标签的复杂段落可用 data-i18n-html="<中文 key>" 整段替换。
 */
import { EN_MESSAGES } from './i18n-messages.js';

export const LOCALE_STORAGE_KEY = 'proxyRouterLocale';
/** Mirror of the resolved UI locale for the service worker (toolbar titles). */
export const UI_LOCALE_KEY = 'proxyRouterUiLocale';
export const LOCALE_PREFERENCES = ['auto', 'zh-CN', 'en'];
export const SUPPORTED_LANGUAGES = ['zh-CN', 'en'];

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** @type {'zh-CN'|'en'} */
let runtimeLocale = 'zh-CN';

function browserLanguage() {
  // Prefer Chromium's UI language so the auto choice matches the locale Chrome
  // uses for manifest strings in _locales; navigator.languages can be ordered
  // differently when the user configures preferred content languages.
  if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
    try {
      const uiLanguage = chrome.i18n.getUILanguage();
      if (uiLanguage) return String(uiLanguage).toLowerCase();
    } catch {
      /* fall back to navigator */
    }
  }
  if (typeof navigator === 'undefined') return 'en';
  const list = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language || 'en'];
  return String(list[0] || 'en').toLowerCase();
}

/** 把 auto / zh-CN / en 偏好解析成实际运行时语言。 */
export function resolveLocale(preference) {
  if (preference === 'en') return 'en';
  if (preference === 'zh-CN') return 'zh-CN';
  return browserLanguage().startsWith('zh') ? 'zh-CN' : 'en';
}

/** 读取用户保存的语言偏好；无效值回退 auto。 */
export function getLocalePreference() {
  if (typeof localStorage === 'undefined') return 'auto';
  try {
    const value = localStorage.getItem(LOCALE_STORAGE_KEY);
    return LOCALE_PREFERENCES.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/** 保存语言偏好（不改运行时，调用方通常随后 reload）。 */
export function setLocalePreference(preference) {
  const value = LOCALE_PREFERENCES.includes(preference) ? preference : 'auto';
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, value);
    } catch {
      /* localStorage 不可用时忽略持久化 */
    }
  }
  return value;
}

export function getRuntimeLocale() {
  return runtimeLocale;
}

/** 设置运行时语言；用于初始化或单测。 */
export function setRuntimeLocale(locale) {
  runtimeLocale = locale === 'en' ? 'en' : 'zh-CN';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = runtimeLocale;
  }
  return runtimeLocale;
}

export function isEnglish() {
  return runtimeLocale === 'en';
}

function interpolate(template, params) {
  if (!params || typeof params !== 'object') return template;
  return template.replace(/\{(\w+)\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : whole,
  );
}

/**
 * 翻译一条以中文源文本为 key 的文案，并替换 {name} 占位符。
 * 英文词典缺失时回退中文源文本（界面仍可用）。
 * @param {string} source
 * @param {Record<string, unknown>} [params]
 */
export function t(source, params) {
  const key = String(source);
  const template =
    runtimeLocale === 'en' && Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)
      ? EN_MESSAGES[key]
      : key;
  return interpolate(template, params);
}

/**
 * 翻译一个可能来自后台/其他上下文的完整字符串（无参数模板）。
 * 找不到精确映射时原样返回，避免吞掉错误详情。
 */
export function localizeText(value) {
  if (value == null) return value;
  const source = String(value);
  if (runtimeLocale !== 'en') return source;
  if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, source)) return EN_MESSAGES[source];
  // Background / service-worker errors are produced in the default (zh) module
  // locale; these patterns localize the common dynamic messages when displayed.
  let match = /^代理设置未被本扩展接管（levelOfControl=([^）]+)），可能被其他代理扩展或系统策略覆盖。$/.exec(source);
  if (match) {
    return `Proxy settings are not controlled by this extension (levelOfControl=${match[1]}); another proxy extension or system policy may override them.`;
  }
  match = /^导入已取消：无法保存「导入前快照」（([\s\S]*)）。当前配置未做任何修改。$/.exec(source);
  if (match) {
    return `Import cancelled: could not save the pre-import snapshot (${match[1]}). The current configuration was not modified.`;
  }
  const prefixes = [
    ['检查更新失败：', 'Update check failed: '],
    ['导出备份失败：', 'Could not export backup: '],
    ['临时应用检测路由失败：', 'Temporarily applying the check route failed: '],
    ['读取撤销快照失败：', 'Could not read undo snapshot: '],
    ['快照无法读取：', 'Could not read snapshot: '],
    ['未知的模式：', 'Unknown mode: '],
    ['未知消息类型：', 'Unknown message type: '],
  ];
  for (const [zhPrefix, enPrefix] of prefixes) {
    if (source.startsWith(zhPrefix)) return enPrefix + localizeText(source.slice(zhPrefix.length));
  }
  return source;
}

function normalizeStatic(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasCjk(value) {
  return CJK_RE.test(String(value || ''));
}

function translateStaticValue(raw) {
  if (!hasCjk(raw)) return null;
  const key = normalizeStatic(raw);
  if (!key || !Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) return null;
  const translated = EN_MESSAGES[key];
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  // 纯中文片段通常不需要保留内部空白；保留节点首尾空白可维持布局与行内间距。
  return `${lead}${translated}${trail}`;
}

const I18N_ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP_SELECTOR = 'script, style, noscript, [data-i18n-skip]';

/**
 * 翻译静态 DOM（文本节点、常用属性、document.title 与显式 data-i18n-html 块）。
 * 只在英文模式执行；中文模式保留源码，不产生额外 DOM 改动。
 */
export function applyStaticI18n(root = typeof document !== 'undefined' ? document : null) {
  if (!root || runtimeLocale !== 'en') return;

  if (root === document && document.title) {
    const titleKey = normalizeStatic(document.title);
    if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, titleKey)) {
      document.title = EN_MESSAGES[titleKey];
    }
  }

  const scope = root === document && root.body ? root.body : root;
  // Optional per-element key override for the same Chinese label used in
  // different contexts (e.g. "代理账户" as a field label vs a page title).
  for (const el of scope.querySelectorAll('[data-i18n-key]')) {
    if (el.closest(SKIP_SELECTOR)) continue;
    const key = el.getAttribute('data-i18n-key') || '';
    if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) {
      el.textContent = EN_MESSAGES[key];
    }
  }
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode);
  for (const node of textNodes) {
    const parent = node.parentElement;
    if (!parent || parent.closest(SKIP_SELECTOR)) continue;
    if (parent.closest('[data-i18n-html]')) continue;
    const translated = translateStaticValue(node.nodeValue);
    if (translated !== null) node.nodeValue = translated;
  }

  for (const el of scope.querySelectorAll(I18N_ATTRIBUTES.map((name) => `[${name}]`).join(','))) {
    if (el.closest(SKIP_SELECTOR)) continue;
    for (const attr of I18N_ATTRIBUTES) {
      if (!el.hasAttribute(attr)) continue;
      const raw = el.getAttribute(attr) || '';
      if (!hasCjk(raw)) continue;
      const key = normalizeStatic(raw);
      if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) {
        el.setAttribute(attr, EN_MESSAGES[key]);
      }
    }
  }

  for (const el of scope.querySelectorAll('[data-i18n-html]')) {
    if (el.closest(SKIP_SELECTOR)) continue;
    const key = el.getAttribute('data-i18n-html') || '';
    if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) {
      el.innerHTML = EN_MESSAGES[key];
    }
  }
}

/** 在扩展页面加载时调用：读取偏好、设置语言并翻译静态标记。 */
export function initI18n() {
  const preference = getLocalePreference();
  const locale = resolveLocale(preference);
  runtimeLocale = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
    applyStaticI18n(document);
  }
  // 让 service worker 的工具栏提示使用同一语言。界面页不直接写扩展存储，
  // 而是把已解析的语言交给 service worker（它只保存独立的界面偏好键）。
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
    try {
      const pending = chrome.runtime.sendMessage({ type: 'SET_UI_LOCALE', locale });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* ignore */
    }
  }
  return locale;
}
