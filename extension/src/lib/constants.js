/**
 * 全局常量：三种模式、三种代理协议、出口 IP 检测端点。
 * 该文件不依赖 chrome.*，可被 Node 测试直接 import。
 */

export const MODES = [
  { id: 'auto', label: '自动', badge: 'A', color: '#2563eb' },
  { id: 'direct', label: '直连', badge: 'D', color: '#64748b' },
  { id: 'proxy', label: '代理', badge: 'P', color: '#059669' },
];

const ICON_SIZES = [16, 32, 48, 128];

/** 基础品牌图标（默认图标 / 出错时的回退图标）。 */
export const BASE_ICONS = Object.fromEntries(
  ICON_SIZES.map((size) => [String(size), `icons/icon${size}.png`]),
);

/** 按模式切换的工具栏图标：当前页面实际路由决定用哪一组。 */
export const MODE_ICONS = Object.fromEntries(
  MODES.map((mode) => [
    mode.id,
    Object.fromEntries(ICON_SIZES.map((size) => [String(size), `icons/icon${size}-${mode.id}.png`])),
  ]),
);

export const PROTOCOLS = [
  { id: 'http', label: 'HTTP', defaultPort: 3128 },
  { id: 'https', label: 'HTTPS', defaultPort: 443 },
  { id: 'socks5', label: 'SOCKS5', defaultPort: 1080 },
];

export const PROTOCOL_LABELS = Object.fromEntries(PROTOCOLS.map((p) => [p.id, p.label]));

/**
 * 出口 IP 检测端点（按顺序尝试，全部为公共只读服务，不接收本扩展的任何数据）。
 * 返回 JSON 的端点需要指定字段，返回纯文本的端点直接解析。
 */
export const EXIT_PROBES = [
  { url: 'https://ipinfo.io/ip', kind: 'text', label: 'ipinfo.io' },
  { url: 'https://icanhazip.com', kind: 'text', label: 'icanhazip.com' },
  { url: 'https://ifconfig.me/ip', kind: 'text', label: 'ifconfig.me' },
  { url: 'http://ip-api.com/json/?fields=query', kind: 'json', field: 'query', label: 'ip-api.com' },
];
