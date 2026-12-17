/**
 * 自动模式双清单的文本导入 / 导出（v2 格式，不向下兼容旧版纯文本清单）。
 *
 * 新格式（UTF-8 .txt）：
 *   # Proxy Router auto rules v2
 *   [direct]
 *   localhost
 *   *.local
 *   [proxy]
 *   example.com
 *
 * 规则语义与 PAC 共用：域名（根域及子域）、*.example.com（仅子域）、通配符 *、
 * IPv4 CIDR 与精确 IPv6。同一规则不能同时出现在两个清单；导入时文件中的动作会
 * 覆盖当前清单里同一规则的旧归类，其余现有规则保留（合并）。
 */
import { isValidRuleText, normalizeAutoRules, normalizeRule } from './pac.js';
import { t } from '../shared/i18n.js';

export const AUTO_RULES_FILE_VERSION = 2;
export const AUTO_RULES_HEADER = '# Proxy Router auto rules v2';
/** 单个清单文本的体积上限（1 MB），避免超大文本拖垮设置页。 */
export const AUTO_RULES_FILE_MAX_BYTES = 1024 * 1024;

/**
 * @param {unknown} autoInput
 * @returns {string}
 */
export function formatAutoRulesFile(autoInput) {
  const auto = normalizeAutoRules(autoInput);
  return [
    AUTO_RULES_HEADER,
    '# One rule per line. Keep the header and both section names.',
    '[direct]',
    ...auto.direct,
    '[proxy]',
    ...auto.proxy,
    '',
  ].join('\n');
}

/**
 * 解析新版清单文件；旧版无头纯文本、缺分段、非法规则的输入都会被拒绝。
 * @param {unknown} source
 * @returns {{ok:true, auto:{unmatched:'direct',direct:string[],proxy:string[]}}|{ok:false,code:string,error:string}}
 */
export function parseAutoRulesFile(source) {
  if (typeof source !== 'string') {
    return { ok: false, code: 'invalid-type', error: t('清单文件内容不是文本。') };
  }
  const byteLength =
    typeof TextEncoder === 'function'
      ? new TextEncoder().encode(source).length
      : source.length * 3;
  if (source.length > AUTO_RULES_FILE_MAX_BYTES || byteLength > AUTO_RULES_FILE_MAX_BYTES) {
    return {
      ok: false,
      code: 'too-large',
      error: t('清单文件过大（超过 1 MB），请确认选择的是新版自动模式清单文本。'),
    };
  }
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  let headerSeen = false;
  let section = '';
  const seenSections = new Set();
  const direct = [];
  const proxy = [];
  const directSet = new Set();
  const proxySet = new Set();

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    const lineNo = i + 1;
    if (!raw) continue;
    if (!headerSeen) {
      if (raw !== AUTO_RULES_HEADER) {
        return {
          ok: false,
          code: 'legacy-format',
          error: t(
            '这不是新版（v2）自动模式清单文件：缺少文件头「# Proxy Router auto rules v2」。旧版纯文本清单不再兼容，请重新导出或按新版 [direct] / [proxy] 分段创建。',
          ),
        };
      }
      headerSeen = true;
      continue;
    }
    if (raw.startsWith('#') || raw.startsWith('//')) continue;
    // 只把 [字母开头] 当作分段名，避免把 [::1] / [2001:db8::1] 这类 IPv6 规则误判。
    const sectionMatch = /^\[([A-Za-z][A-Za-z0-9_-]*)\]$/.exec(raw);
    if (sectionMatch) {
      const name = sectionMatch[1].trim().toLowerCase();
      if (name !== 'direct' && name !== 'proxy') {
        return {
          ok: false,
          code: 'invalid-section',
          error: t('第 {line} 行的分段「[{section}]」无法识别；只支持 [direct] 与 [proxy]。', {
            line: lineNo,
            section: sectionMatch[1],
          }),
        };
      }
      section = name;
      seenSections.add(name);
      continue;
    }
    if (!section) {
      return {
        ok: false,
        code: 'rule-outside-section',
        error: t('第 {line} 行的规则不在任何分段内；请放在 [direct] 或 [proxy] 之后。', {
          line: lineNo,
        }),
      };
    }
    const rule = normalizeRule(raw);
    if (!rule || !isValidRuleText(raw)) {
      return {
        ok: false,
        code: 'invalid-rule',
        error: t('第 {line} 行的规则「{rule}」无法识别；支持域名、通配符、IPv4 CIDR 与精确 IPv6。', {
          line: lineNo,
          rule: raw.slice(0, 80),
        }),
      };
    }
    if (section === 'direct') {
      if (!directSet.has(rule)) {
        directSet.add(rule);
        direct.push(rule);
      }
    } else if (!proxySet.has(rule)) {
      proxySet.add(rule);
      proxy.push(rule);
    }
  }

  if (!headerSeen) {
    return {
      ok: false,
      code: 'empty',
      error: t('清单文件为空；需要「# Proxy Router auto rules v2」文件头以及 [direct] / [proxy] 分段。'),
    };
  }
  if (!seenSections.size) {
    return {
      ok: false,
      code: 'missing-section',
      error: t('清单文件缺少 [direct] / [proxy] 分段；旧版纯文本清单不再兼容。'),
    };
  }
  const conflicts = direct.filter((rule) => proxySet.has(rule));
  if (conflicts.length) {
    return {
      ok: false,
      code: 'duplicate-conflict',
      error: t('规则 {rules}{more} 同时出现在 [direct] 与 [proxy]；同一规则只能在一个清单。', {
        rules: conflicts.slice(0, 3).join(t('、')),
        more: conflicts.length > 3 ? t(' 等') : '',
      }),
    };
  }
  return {
    ok: true,
    auto: normalizeAutoRules({ unmatched: 'direct', direct, proxy }),
  };
}

/**
 * 把导入的清单合并到当前自动模式：现有其它规则保留；文件里的规则若已在另一清单则移动过去。
 * @param {unknown} currentInput
 * @param {unknown} incomingInput
 * @returns {{auto:{unmatched:'direct'|'proxy',direct:string[],proxy:string[]}, added:number, moved:number, duplicates:number}}
 */
export function mergeAutoRules(currentInput, incomingInput) {
  const current = normalizeAutoRules(currentInput);
  const incoming = normalizeAutoRules(incomingInput);
  let direct = [...current.direct];
  let proxy = [...current.proxy];
  let added = 0;
  let moved = 0;
  let duplicates = 0;

  const apply = (rules, action) => {
    for (const rule of rules) {
      const inDirect = direct.includes(rule);
      const inProxy = proxy.includes(rule);
      if (action === 'direct') {
        if (inDirect) {
          duplicates += 1;
          continue;
        }
        if (inProxy) {
          proxy = proxy.filter((item) => item !== rule);
          moved += 1;
        } else {
          added += 1;
        }
        direct.push(rule);
      } else {
        if (inProxy) {
          duplicates += 1;
          continue;
        }
        if (inDirect) {
          direct = direct.filter((item) => item !== rule);
          moved += 1;
        } else {
          added += 1;
        }
        proxy.push(rule);
      }
    }
  };

  apply(incoming.direct, 'direct');
  apply(incoming.proxy, 'proxy');
  const auto = normalizeAutoRules({ unmatched: current.unmatched, direct, proxy });
  return { auto, added, moved, duplicates };
}
