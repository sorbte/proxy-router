/**
 * 版本比较与 GitHub Release 解析（纯函数，便于单测 / 本地验证）。
 */

export const LATEST_RELEASE_API = 'https://api.github.com/repos/sorbte/proxy-router/releases/latest';
export const RELEASES_PAGE = 'https://github.com/sorbte/proxy-router/releases';

/**
 * 解析 `v1.2.3` / `1.2.3` 形式为数字数组；无法解析时返回 null。
 * @param {unknown} value
 * @returns {number[]|null}
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * 语义化版本比较：a > b 返回 1，a < b 返回 -1，相等返回 0。
 * 无法解析的版本按字符串比较兜底。
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return String(a).localeCompare(String(b));
  for (let index = 0; index < 3; index += 1) {
    if (left[index] > right[index]) return 1;
    if (left[index] < right[index]) return -1;
  }
  return 0;
}

/** @param {string} candidate @param {string} current */
export function isNewerVersion(candidate, current) {
  return compareVersions(candidate, current) > 0;
}

/**
 * 从 release assets 中找出扩展 zip 附件。
 * @param {{name?:string,browser_download_url?:string}[]} assets
 */
export function pickExtensionAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  return list.find((asset) => asset && typeof asset.name === 'string' && /^proxy-router-extension-v.+\.zip$/.test(asset.name)) || null;
}
