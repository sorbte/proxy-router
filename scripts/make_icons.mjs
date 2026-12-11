/**
 * 生成扩展图标（无第三方依赖，仅使用 Node 内置模块）。
 *
 * 基础图标：深蓝 #0B1F8C 底 + 白色像素路由符号。
 * 模式图标：自动（蓝）/ 直连（灰）/ 代理（绿）三种底色，用于工具栏按当前页面
 * 实际路由切换 `chrome.action.setIcon`。按 16×16 网格以像素中心采样绘制，
 * 低尺寸保持硬边。
 *
 * 用法：npm run icons
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'extension', 'icons');

const BASE_COLOR = '#0b1f8c';
const WHITE = '#ffffff';
const MODE_COLORS = {
  auto: '#2563eb',
  direct: '#64748b',
  proxy: '#059669',
};

// 16×16 网格上的白色形状（扩展图标的像素规范）
const RECTS = [
  [2, 10, 3, 3],
  [5, 11, 2, 2],
  [6, 5, 2, 8],
  [6, 5, 3, 2],
];
const POLYGON = [
  [9, 3],
  [9, 9],
  [14, 6],
];

// ---- 极简 PNG 编码（8 位 RGBA，无滤波） ----------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseHex(hex) {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function insideTriangle(px, py) {
  const [ax, ay] = POLYGON[0];
  const [bx, by] = POLYGON[1];
  const [cx, cy] = POLYGON[2];
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function build(size, backgroundHex) {
  const [br, bg, bb] = parseHex(backgroundHex);
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 16;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const gx = (x + 0.5) / scale;
      const gy = (y + 0.5) / scale;
      let white = false;
      for (const [rx, ry, rw, rh] of RECTS) {
        if (gx >= rx && gx < rx + rw && gy >= ry && gy < ry + rh) {
          white = true;
          break;
        }
      }
      if (!white) white = insideTriangle(gx, gy);
      const offset = (y * size + x) * 4;
      rgba[offset] = white ? 255 : br;
      rgba[offset + 1] = white ? 255 : bg;
      rgba[offset + 2] = white ? 255 : bb;
      rgba[offset + 3] = 255;
    }
  }
  return encodePng(size, rgba);
}

const SIZES = [16, 32, 48, 128];
fs.mkdirSync(OUT, { recursive: true });

for (const size of SIZES) {
  fs.writeFileSync(path.join(OUT, `icon${size}.png`), build(size, BASE_COLOR));
  console.log(`icon${size}.png`);
}
for (const [mode, color] of Object.entries(MODE_COLORS)) {
  for (const size of SIZES) {
    const name = `icon${size}-${mode}.png`;
    fs.writeFileSync(path.join(OUT, name), build(size, color));
    console.log(name);
  }
}

console.log(`wrote ${SIZES.length * (1 + Object.keys(MODE_COLORS).length)} icons to ${path.relative(ROOT, OUT)}`);
