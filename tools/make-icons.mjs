/**
 * PWA アイコン生成スクリプト（開発時のみ使用 / ゲーム本体は依存しない）
 *
 *   node tools/make-icons.mjs
 *
 * 外部ライブラリを使わず、Node 標準の zlib だけで PNG を書き出す。
 * 生成物は ./icons/ に入り、それ以降はランタイムで再生成不要。
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';

/* ---------- 最小 PNG エンコーダ ---------- */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

/** RGBA Uint8Array(w*h*4) -> PNG Buffer */
function encodePNG(w, h, rgba) {
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 極小ドット絵キャンバス ---------- */

class Bitmap {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.data = new Uint8Array(w * h * 4);
  }
  set(x, y, [r, g, b, a = 255]) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    if (a >= 255) {
      this.data[i] = r; this.data[i + 1] = g; this.data[i + 2] = b; this.data[i + 3] = 255;
      return;
    }
    const k = a / 255, ik = 1 - k;
    this.data[i] = r * k + this.data[i] * ik;
    this.data[i + 1] = g * k + this.data[i + 1] * ik;
    this.data[i + 2] = b * k + this.data[i + 2] * ik;
    this.data[i + 3] = Math.max(this.data[i + 3], a);
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  disc(cx, cy, r, c) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) {
      for (let x = Math.floor(cx - r); x <= cx + r; x++) {
        const d = Math.hypot(x - cx + 0.5, y - cy + 0.5);
        if (d <= r) this.set(x, y, c);
      }
    }
  }
}

/** 32x32 のロゴ原画（剣＋竜の眼）を描いて返す */
function drawLogo() {
  const S = 32;
  const bm = new Bitmap(S, S);

  // 背景：暗い紫のグラデ + 角丸
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = Math.max(0, Math.abs(x - 15.5) - 10.5);
      const dy = Math.max(0, Math.abs(y - 15.5) - 10.5);
      if (Math.hypot(dx, dy) > 5.2) continue; // 角丸マスク
      const t = y / (S - 1);
      bm.set(x, y, [Math.round(28 + 26 * (1 - t)), Math.round(16 + 14 * (1 - t)), Math.round(48 + 40 * (1 - t)), 255]);
    }
  }

  // 竜の眼（赤い光）
  bm.disc(16, 19, 9, [92, 24, 52, 255]);
  bm.disc(16, 19, 6.4, [190, 40, 60, 255]);
  bm.disc(16, 19, 3.6, [255, 150, 70, 255]);
  bm.rect(15, 14, 2, 11, [40, 8, 18, 255]); // 縦の瞳孔

  // 剣（縦） — 刃・鍔・柄
  bm.rect(15, 3, 2, 16, [236, 242, 255, 255]);
  bm.rect(16, 3, 1, 16, [150, 168, 205, 255]);
  bm.rect(15, 2, 2, 1, [255, 255, 255, 255]);
  bm.rect(11, 19, 10, 2, [246, 196, 84, 255]);
  bm.rect(11, 21, 10, 1, [172, 124, 40, 255]);
  bm.rect(15, 22, 2, 6, [122, 74, 48, 255]);
  bm.rect(14, 28, 4, 2, [246, 196, 84, 255]);

  // ハイライト（上辺）
  for (let x = 6; x < 26; x++) bm.set(x, 2, [255, 255, 255, 40]);
  return bm;
}

/** 原画を最近傍で拡大しつつ、maskable 用に余白（safe zone）を確保 */
function scaleTo(bm, size, pad) {
  const out = new Bitmap(size, size);
  const inner = size - pad * 2;
  const scale = inner / bm.w;
  // 背景は原画の背景色で塗り潰す（maskable でトリミングされても破綻しない）
  out.rect(0, 0, size, size, [24, 14, 42, 255]);
  for (let y = 0; y < inner; y++) {
    for (let x = 0; x < inner; x++) {
      const sx = Math.floor(x / scale), sy = Math.floor(y / scale);
      const i = (sy * bm.w + sx) * 4;
      const a = bm.data[i + 3];
      if (a === 0) continue;
      out.set(x + pad, y + pad, [bm.data[i], bm.data[i + 1], bm.data[i + 2], 255]);
    }
  }
  return out;
}

/* ---------- 出力 ---------- */

mkdirSync('icons', { recursive: true });
const logo = drawLogo();
const targets = [
  ['icons/icon-192.png', 192, 16],
  ['icons/icon-512.png', 512, 44],
  ['icons/icon-maskable-512.png', 512, 96], // maskable: 広めの safe zone
  ['icons/apple-touch-icon.png', 180, 10],
];
for (const [path, size, pad] of targets) {
  const bm = scaleTo(logo, size, pad);
  writeFileSync(path, encodePNG(size, size, bm.data));
  console.log('wrote', path, size + 'x' + size);
}
