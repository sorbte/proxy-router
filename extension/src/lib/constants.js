/**
 * 全局常量：三种模式、三种代理协议、出口 IP 检测端点。
 * 该文件不依赖 chrome.*，可被 Node 测试直接 import。
 */

export const MODES = [
  { id: 'auto', label: '自动', badge: 'A', color: '#2563eb' },
  { id: 'direct', label: '直连', badge: 'D', color: '#64748b' },
  { id: 'proxy', label: '代理', badge: 'P', color: '#059669' },
];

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
