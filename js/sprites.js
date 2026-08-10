/**
 * sprites.js — ドット絵のプロシージャル生成
 *
 * 外部画像を一切使わず、Canvas 2D にピクセル単位で描いてスプライトシートを作る。
 * 生成結果は THREE.CanvasTexture として 3D 空間のビルボードに貼られ、
 * NearestFilter でドットの粒立ちを保ったまま HD-2D の立体空間に置かれる。
 *
 * キャラクター: 1 フレーム 32x40 px、13 ポーズを横 1 列に並べる。
 * ボス       : 1 フレーム 96x96 px、9 ポーズ。
 */

/* ------------------------------------------------------------------
 * 低レベルピクセル描画
 * ---------------------------------------------------------------- */

class PixelPad {
  constructor(ctx, ox, oy, w, h) {
    this.ctx = ctx;
    this.ox = ox; this.oy = oy;
    this.w = w; this.h = h;
    this.shear = 0;      // 上に行くほど横にずれる量（傾き表現）
    this.shearBase = h;  // shear の基準となる y
  }
  _sx(y) {
    return this.shear === 0 ? 0 : Math.round((this.shearBase - y) / this.shearBase * this.shear);
  }
  px(x, y, w, h, color) {
    if (!color) return;
    this.ctx.fillStyle = color;
    for (let j = 0; j < h; j++) {
      const yy = y + j;
      if (yy < 0 || yy >= this.h) continue;
      const dx = this._sx(yy);
      const x0 = Math.max(0, x + dx);
      const x1 = Math.min(this.w, x + dx + w);
      if (x1 > x0) this.ctx.fillRect(this.ox + x0, this.oy + yy, x1 - x0, 1);
    }
  }
  dot(x, y, color) { this.px(x, y, 1, 1, color); }

  /** 太さ w の線（ドット絵向けに整数座標で） */
  line(x0, y0, x1, y1, w, color) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    if (steps === 0) { this.px(x0, y0, w, w, color); return; }
    const half = Math.floor(w / 2);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      this.px(x - half, y - half, w, w, color);
    }
  }
  ellipse(cx, cy, rx, ry, color) {
    for (let y = Math.ceil(cy - ry); y <= cy + ry; y++) {
      const dy = (y - cy) / ry;
      const k = 1 - dy * dy;
      if (k < 0) continue;
      const half = Math.floor(rx * Math.sqrt(k));
      this.px(cx - half, y, half * 2 + 1, 1, color);
    }
  }
  /** 凸多角形のスキャンライン塗り */
  poly(points, color) {
    let minY = Infinity, maxY = -Infinity;
    for (const p of points) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
    for (let y = Math.ceil(minY); y <= Math.floor(maxY); y++) {
      const xs = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
          xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const x0 = Math.round(xs[i]), x1 = Math.round(xs[i + 1]);
        this.px(x0, y, Math.max(1, x1 - x0), 1, color);
      }
    }
  }
}

/**
 * スプライトシートに 1px の輪郭線を足す。
 * 3D 背景の中に置いたときにシルエットがはっきり浮き上がり、
 * HD-2D らしい「絵として置かれたドット絵」の見え方になる。
 * フレーム境界をまたいで滲まないよう、走査は各フレーム内に閉じる。
 */
function addOutline(canvas, frameW, rgba = [10, 6, 18, 236]) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H);
  const src = img.data;
  const dst = new Uint8ClampedArray(src);
  const solid = (x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? false : src[((y * W + x) << 2) + 3] > 128;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) << 2;
      if (src[i + 3] > 128) continue;
      const f = Math.floor(x / frameW);
      const fx0 = f * frameW, fx1 = fx0 + frameW - 1;
      const near = (x > fx0 && solid(x - 1, y)) || (x < fx1 && solid(x + 1, y))
        || solid(x, y - 1) || solid(x, y + 1);
      if (!near) continue;
      dst[i] = rgba[0]; dst[i + 1] = rgba[1]; dst[i + 2] = rgba[2]; dst[i + 3] = rgba[3];
    }
  }
  img.data.set(dst);
  ctx.putImageData(img, 0, 0);
}

/** 色を明るく / 暗くする（"#rrggbb" 前提） */
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (amount >= 0) {
    r += (255 - r) * amount; g += (255 - g) * amount; b += (255 - b) * amount;
  } else {
    r *= 1 + amount; g *= 1 + amount; b *= 1 + amount;
  }
  const to = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

/* ------------------------------------------------------------------
 * キャラクター
 * ---------------------------------------------------------------- */

export const CHAR_W = 32;
export const CHAR_H = 40;
export const CHAR_POSES = ['idle0', 'idle1', 'walk0', 'walk1', 'attack0', 'attack1', 'cast0', 'cast1', 'hurt', 'guard', 'down', 'win0', 'win1'];

const POSE_PARAMS = {
  idle0:   { bob: 0,  lean: 0,  arm: 0,  spread: 1, wpn: 'rest' },
  idle1:   { bob: 1,  lean: 0,  arm: 0,  spread: 1, wpn: 'rest' },
  walk0:   { bob: 0,  lean: 1,  arm: -1, spread: 3, wpn: 'rest' },
  walk1:   { bob: -1, lean: 1,  arm: 1,  spread: -1, wpn: 'rest' },
  attack0: { bob: 0,  lean: -3, arm: -3, spread: 3, wpn: 'up' },
  attack1: { bob: 0,  lean: 4,  arm: 4,  spread: 4, wpn: 'down', swing: true },
  cast0:   { bob: 0,  lean: 0,  arm: -2, spread: 1, wpn: 'high' },
  cast1:   { bob: -1, lean: 0,  arm: -4, spread: 1, wpn: 'high', glow: true },
  hurt:    { bob: 1,  lean: -4, arm: 3,  spread: 3, wpn: 'rest', hurt: true },
  guard:   { bob: 2,  lean: -1, arm: 1,  spread: 2, wpn: 'guard', crouch: 2 },
  down:    { down: true },
  win0:    { bob: -1, lean: 0,  arm: -2, spread: 2, wpn: 'high' },
  win1:    { bob: -3, lean: 0,  arm: -4, spread: 2, wpn: 'high', glow: true },
};

/** 武器を「握り位置から先端へ伸びる線」として描く */
function drawWeapon(p, art, hx, hy, angleDeg, glow) {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad), dy = -Math.cos(rad);
  const metal = art.metal || '#dfe6f2';
  const wood = '#8a5a34';
  const at = (len) => [Math.round(hx + dx * len), Math.round(hy + dy * len)];

  switch (art.weapon) {
    case 'sword': {
      const [tx, ty] = at(16);
      p.line(hx, hy, tx, ty, 2, metal);
      p.line(hx + Math.round(dx * 12), hy + Math.round(dy * 12), tx, ty, 1, shade(metal, 0.5));
      // 鍔
      const px2 = Math.round(-dy * 3), py2 = Math.round(dx * 3);
      p.line(hx - px2, hy - py2, hx + px2, hy + py2, 2, art.accent || '#f6c454');
      p.line(hx, hy, hx - Math.round(dx * 4), hy - Math.round(dy * 4), 2, wood);
      break;
    }
    case 'lance': {
      const [tx, ty] = at(21);
      p.line(hx - Math.round(dx * 5), hy - Math.round(dy * 5), tx, ty, 2, shade(metal, -0.2));
      p.line(at(17)[0], at(17)[1], tx, ty, 3, metal);
      break;
    }
    case 'axe': {
      const [tx, ty] = at(13);
      p.line(hx - Math.round(dx * 3), hy - Math.round(dy * 3), tx, ty, 2, wood);
      const nx = -dy, ny = dx;
      p.poly([
        [tx + nx * 1, ty + ny * 1],
        [tx + nx * 7 + dx * 3, ty + ny * 7 + dy * 3],
        [tx + nx * 7 - dx * 4, ty + ny * 7 - dy * 4],
      ], metal);
      p.poly([
        [tx - nx * 1, ty - ny * 1],
        [tx - nx * 5 + dx * 2, ty - ny * 5 + dy * 2],
        [tx - nx * 5 - dx * 3, ty - ny * 5 - dy * 3],
      ], shade(metal, -0.2));
      break;
    }
    case 'staff': {
      const [tx, ty] = at(17);
      p.line(hx - Math.round(dx * 4), hy - Math.round(dy * 4), tx, ty, 2, wood);
      p.ellipse(tx, ty - 1, 3, 3, glow ? '#ffffff' : art.accent || '#ffd76a');
      p.ellipse(tx, ty - 1, 2, 2, glow ? art.accent || '#ffd76a' : shade(art.accent || '#ffd76a', 0.35));
      break;
    }
    case 'rod': {
      const [tx, ty] = at(14);
      p.line(hx - Math.round(dx * 3), hy - Math.round(dy * 3), tx, ty, 2, shade(metal, -0.1));
      p.px(tx - 2, ty - 2, 5, 2, glow ? '#ffffff' : art.accent);
      p.px(tx - 1, ty - 4, 2, 6, glow ? '#ffffff' : art.accent);
      break;
    }
    case 'dagger': {
      const [tx, ty] = at(9);
      p.line(hx, hy, tx, ty, 2, metal);
      p.line(hx, hy, hx - Math.round(dx * 3), hy - Math.round(dy * 3), 2, '#4a3a2a');
      break;
    }
    case 'bow': {
      // 弓は握りを中心に円弧
      const base = rad + Math.PI / 2;
      const pts = [];
      for (let i = -5; i <= 5; i++) {
        const a = base + (i / 5) * 1.15;
        pts.push([Math.round(hx + Math.cos(a) * 9 - dx * 4), Math.round(hy + Math.sin(a) * 9 - dy * 4)]);
      }
      for (let i = 0; i + 1 < pts.length; i++) p.line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 2, wood);
      p.line(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1], 1, '#e8e0cc');
      break;
    }
    case 'lute': {
      p.ellipse(hx + 1, hy + 2, 5, 6, wood);
      p.ellipse(hx + 1, hy + 2, 3, 4, shade(wood, 0.25));
      p.ellipse(hx + 1, hy + 1, 1, 1, '#3a2418');
      p.line(hx + 1, hy - 4, hx + 4, hy - 12, 2, shade(wood, -0.3));
      p.px(hx + 3, hy - 14, 3, 3, art.accent);
      break;
    }
    case 'flask': {
      p.px(hx - 2, hy - 1, 5, 6, shade(art.accent, -0.1));
      p.px(hx - 1, hy - 4, 3, 3, '#cfe6ee');
      p.px(hx - 2, hy + 1, 5, 3, glow ? '#ffffff' : art.accent);
      break;
    }
    case 'baton': {
      const [tx, ty] = at(11);
      p.line(hx, hy, tx, ty, 2, '#f2f2f2');
      p.px(tx - 2, ty - 1, 5, 2, art.accent);
      p.px(tx - 1, ty - 3, 2, 6, art.accent);
      break;
    }
    default:
      break;
  }
}

/** 頭装備 */
function drawHead(p, art, hx, hy) {
  const hair = art.hair;
  switch (art.head) {
    case 'band':
      p.px(hx - 6, hy - 5, 12, 4, hair);
      p.px(hx - 7, hy - 3, 14, 2, art.accent);
      p.px(hx - 7, hy - 2, 3, 5, hair);
      p.px(hx + 4, hy - 2, 3, 5, hair);
      break;
    case 'wizhat':
      p.poly([[hx, hy - 17], [hx + 7, hy - 3], [hx - 7, hy - 3]], art.outfit);
      p.px(hx - 9, hy - 4, 18, 3, shade(art.outfit, -0.25));
      p.px(hx - 2, hy - 6, 4, 3, art.accent);
      p.px(hx - 5, hy - 3, 10, 3, hair);
      break;
    case 'horn':
      p.px(hx - 6, hy - 5, 12, 5, hair);
      p.line(hx - 6, hy - 4, hx - 9, hy - 10, 2, '#efe3c8');
      p.line(hx + 6, hy - 4, hx + 9, hy - 10, 2, '#efe3c8');
      p.px(hx - 7, hy - 2, 3, 4, hair);
      p.px(hx + 4, hy - 2, 3, 4, hair);
      break;
    case 'hood':
      p.poly([[hx, hy - 12], [hx + 8, hy - 1], [hx - 8, hy - 1]], art.outfit);
      p.px(hx - 8, hy - 2, 16, 3, art.outfit);
      p.px(hx - 5, hy - 3, 10, 2, shade(art.skin, -0.3));
      p.px(hx - 2, hy - 11, 4, 3, art.accent);
      break;
    case 'scarf':
      p.px(hx - 6, hy - 5, 12, 4, hair);
      p.px(hx - 7, hy + 3, 14, 3, art.accent);
      p.px(hx + 5, hy + 4, 5, 2, art.accent);
      p.px(hx - 7, hy - 2, 2, 6, hair);
      break;
    case 'feather':
      p.px(hx - 6, hy - 5, 12, 4, hair);
      p.px(hx - 7, hy - 3, 14, 2, art.outfit);
      p.line(hx + 5, hy - 4, hx + 10, hy - 11, 2, art.accent);
      p.px(hx - 6, hy + 1, 3, 6, hair);
      break;
    case 'helm':
      p.px(hx - 7, hy - 7, 14, 9, art.metal);
      p.px(hx - 7, hy - 2, 14, 2, shade(art.metal, -0.35));
      p.px(hx - 5, hy - 1, 10, 4, '#12161f');
      p.px(hx - 1, hy - 11, 3, 5, art.accent);
      p.px(hx - 4, hy - 13, 9, 3, art.accent);
      break;
    case 'cap':
      p.px(hx - 6, hy - 5, 12, 4, hair);
      p.poly([[hx - 7, hy - 4], [hx + 7, hy - 4], [hx + 2, hy - 11]], art.outfit);
      p.line(hx + 2, hy - 11, hx + 8, hy - 14, 2, art.accent);
      p.px(hx - 8, hy - 1, 4, 7, hair);
      break;
    case 'goggles':
      p.px(hx - 6, hy - 5, 12, 4, hair);
      p.px(hx - 7, hy - 4, 14, 3, '#5a4a3a');
      p.px(hx - 6, hy - 5, 5, 4, art.accent);
      p.px(hx + 2, hy - 5, 5, 4, art.accent);
      p.px(hx - 7, hy + 1, 3, 5, hair);
      break;
    case 'jester':
      p.px(hx - 6, hy - 5, 12, 4, art.outfit);
      p.line(hx - 4, hy - 5, hx - 11, hy - 10, 3, art.outfit);
      p.line(hx + 4, hy - 5, hx + 11, hy - 10, 3, shade(art.outfit, 0.25));
      p.px(hx - 12, hy - 12, 3, 3, art.accent);
      p.px(hx + 10, hy - 12, 3, 3, art.accent);
      p.px(hx - 7, hy - 2, 14, 2, art.accent);
      break;
    default:
      p.px(hx - 6, hy - 5, 12, 5, hair);
      break;
  }
}

function drawCharacterPose(ctx, ox, oy, art, poseName) {
  const p = new PixelPad(ctx, ox, oy, CHAR_W, CHAR_H);
  const P = POSE_PARAMS[poseName];
  const skin = art.skin;
  const skinD = shade(skin, -0.22);
  const outfit = art.outfit;
  const outfitD = shade(outfit, -0.3);
  const outfitL = shade(outfit, 0.2);

  /* 戦闘不能ポーズは横倒し */
  if (P.down) {
    p.px(6, 33, 20, 5, outfitD);
    p.px(7, 31, 17, 3, outfit);
    p.ellipse(24, 33, 4, 3, skinD);
    p.px(20, 29, 8, 3, art.hair);
    p.px(5, 32, 4, 5, outfit);
    p.px(9, 36, 14, 2, shade(outfitD, -0.3));
    p.px(22, 32, 2, 1, '#2a2028');
    p.px(26, 32, 2, 1, '#2a2028');
    return;
  }

  const cx = 16;
  const bob = P.bob || 0;
  const crouch = P.crouch || 0;
  p.shearBase = 34;
  p.shear = P.lean || 0;

  const hipY = 30 + crouch;
  const headY = 13 + bob + crouch;

  /* マント（背面） */
  if (art.cape) {
    p.poly([[cx - 7, 19 + bob], [cx + 7, 19 + bob], [cx + 6, 34], [cx - 6, 34]], art.cape);
    p.px(cx - 6, 32, 12, 2, shade(art.cape, -0.3));
  }

  /* 脚 */
  const sp = P.spread || 0;
  p.px(cx - 5 - Math.round(sp / 2), hipY, 4, 8 - crouch, outfitD);
  p.px(cx + 1 + Math.round(sp / 2), hipY, 4, 8 - crouch, outfitD);
  p.px(cx - 6 - Math.round(sp / 2), 37, 5, 3, '#3b2b22');
  p.px(cx + 1 + Math.round(sp / 2), 37, 5, 3, '#3b2b22');

  /* 胴 */
  p.px(cx - 5, 20 + bob + crouch, 10, 11 - crouch, outfit);
  p.px(cx - 5, 20 + bob + crouch, 10, 2, outfitL);
  p.px(cx - 5, 27 + bob + crouch, 10, 2, art.accent);
  p.px(cx + 2, 22 + bob + crouch, 3, 7 - crouch, outfitD);

  /* 腕 */
  const armY = 22 + bob + crouch;
  const armSwing = P.arm || 0;
  p.px(cx - 8, armY - Math.round(armSwing / 2), 3, 7, outfit);
  p.px(cx - 8, armY + 6 - Math.round(armSwing / 2), 3, 3, skin);
  const handX = cx + 8;
  const handY = armY + 5 + armSwing;
  p.px(cx + 5, armY + armSwing, 3, 7, outfit);
  p.px(handX - 2, handY, 3, 3, skin);

  /* 頭（顔 → 頭装備 → 目 の順。フードや兜で目が潰れないようにする） */
  p.px(cx - 6, headY - 6, 12, 12, skin);
  p.px(cx - 6, headY + 3, 12, 3, skinD);
  drawHead(p, art, cx, headY);
  const eye = art.eye || '#2a2028';
  if (P.hurt) {
    p.px(cx - 5, headY - 1, 4, 2, eye);
    p.px(cx + 1, headY - 1, 4, 2, eye);
  } else {
    p.px(cx - 4, headY - 1, 2, 3, eye);
    p.px(cx + 2, headY - 1, 2, 3, eye);
  }

  /* 盾（騎士のみ） */
  if (art.weapon === 'lance') {
    const sx = cx - 12, sy = armY - 1;
    p.poly([[sx, sy], [sx + 8, sy], [sx + 8, sy + 8], [sx + 4, sy + 12], [sx, sy + 8]], art.metal);
    p.poly([[sx + 2, sy + 2], [sx + 6, sy + 2], [sx + 6, sy + 7], [sx + 4, sy + 10], [sx + 2, sy + 7]], art.accent);
  }

  /* 武器 */
  const wpnAngle = { rest: 22, up: -42, down: 82, high: -8, guard: 96 }[P.wpn] ?? 20;
  drawWeapon(p, art, handX, handY, wpnAngle, P.glow);

  /* 振り抜きの軌跡 */
  if (P.swing) {
    p.shear = 0;
    for (let i = 0; i < 9; i++) {
      const a = (-40 + i * 16) * Math.PI / 180;
      const r = 15;
      p.dot(Math.round(cx + 3 + Math.sin(a) * r), Math.round(20 + bob - Math.cos(a) * r), i % 2 ? '#ffffff' : shade(art.accent, 0.4));
    }
  }
  /* 詠唱の光 */
  if (P.glow) {
    p.shear = 0;
    p.dot(cx - 10, 16, '#ffffff');
    p.dot(cx + 11, 20, '#ffffff');
    p.dot(cx - 12, 24, art.accent);
    p.dot(cx + 12, 12, art.accent);
  }
}

/** 役職 1 つぶんのスプライトシート（Canvas）を作る */
export function makeCharacterSheet(art) {
  const canvas = document.createElement('canvas');
  canvas.width = CHAR_W * CHAR_POSES.length;
  canvas.height = CHAR_H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  CHAR_POSES.forEach((pose, i) => drawCharacterPose(ctx, i * CHAR_W, 0, art, pose));
  addOutline(canvas, CHAR_W);
  return canvas;
}

/* ------------------------------------------------------------------
 * ボス
 * ---------------------------------------------------------------- */

export const BOSS_W = 96;
export const BOSS_H = 96;
export const BOSS_POSES = ['idle0', 'idle1', 'attack0', 'attack1', 'hurt', 'roar', 'charge', 'broken', 'dead'];

const BOSS_ART = {
  scale: '#5b3f8f',
  scaleD: '#3a2560',
  scaleL: '#7d5cc0',
  belly: '#d8c48a',
  bellyD: '#a89660',
  wing: '#2c1c4a',
  wingMem: '#5c2f96',
  horn: '#efe0c0',
  claw: '#f2ecd8',
  eye: '#ff5a3c',
  eyeCharge: '#ffe14a',
};

function drawBossPose(ctx, ox, oy, pose) {
  const p = new PixelPad(ctx, ox, oy, BOSS_W, BOSS_H);
  const A = BOSS_ART;
  const cx = 48;
  const dead = pose === 'dead';
  const broken = pose === 'broken';
  const roar = pose === 'roar' || pose === 'attack1';
  const charge = pose === 'charge';
  const bob = pose === 'idle1' ? 2 : pose === 'attack0' ? -2 : pose === 'attack1' ? 3 : pose === 'hurt' ? 2 : 0;
  const lean = pose === 'attack0' ? -4 : pose === 'attack1' ? 6 : pose === 'hurt' ? -5 : 0;
  const wingOpen = roar || charge ? 1.25 : pose === 'attack0' ? 0.8 : broken || dead ? 0.35 : 1.0;

  if (dead) {
    /* 崩れ落ちた姿 */
    p.ellipse(cx, 82, 30, 9, A.scaleD);
    p.ellipse(cx - 4, 78, 22, 8, A.scale);
    p.poly([[cx - 34, 84], [cx - 6, 70], [cx - 2, 86]], A.wing);
    p.poly([[cx + 34, 84], [cx + 6, 72], [cx + 2, 86]], A.wing);
    p.ellipse(cx + 22, 76, 10, 7, A.scale);
    p.line(cx + 26, 70, cx + 34, 62, 3, A.horn);
    p.line(cx + 18, 70, cx + 12, 62, 3, A.horn);
    p.px(cx + 22, 75, 5, 2, '#40202a');
    p.line(cx - 26, 80, cx - 44, 88, 5, A.scaleD);
    return;
  }

  p.shearBase = 90;
  p.shear = lean;

  /* --- 翼（背面） --- */
  const wy = 41 + bob;
  for (const side of [-1, 1]) {
    const s = side;
    const tip = [cx + s * Math.round(44 * wingOpen), wy - Math.round(24 * wingOpen)];
    const mid = [cx + s * Math.round(34 * wingOpen), wy + 16];
    const low = [cx + s * Math.round(16 * wingOpen), wy + 30];
    p.poly([[cx + s * 8, wy], tip, mid, low], A.wing);
    p.poly([[cx + s * 10, wy + 4], [tip[0] - s * 6, tip[1] + 8], [mid[0] - s * 5, mid[1] - 2], [low[0] - s * 3, low[1] - 6]], A.wingMem);
    // 翼骨
    p.line(cx + s * 8, wy, tip[0], tip[1], 3, A.scaleD);
    p.line(cx + s * 8, wy, mid[0], mid[1], 2, A.scaleD);
    p.line(cx + s * 8, wy, low[0], low[1], 2, A.scaleD);
  }

  /* --- 尾 --- */
  p.line(cx - 6, 72, cx - 24, 78, 7, A.scale);
  p.line(cx - 24, 78, cx - 40, 68, 5, A.scale);
  p.line(cx - 40, 68, cx - 48, 74, 3, A.scaleD);
  p.poly([[cx - 46, 70], [cx - 54, 76], [cx - 44, 78]], A.horn);

  /* --- 胴体 --- */
  p.ellipse(cx, 62 + bob, 22, 20, A.scale);
  p.ellipse(cx, 66 + bob, 14, 14, A.belly);
  for (let i = 0; i < 4; i++) p.px(cx - 12, 58 + bob + i * 5, 24, 2, A.bellyD);
  p.ellipse(cx - 14, 54 + bob, 8, 8, A.scaleL);

  /* --- 脚 / 爪 --- */
  for (const s of [-1, 1]) {
    p.line(cx + s * 14, 74 + bob, cx + s * 20, 86, 7, A.scale);
    p.px(cx + s * 20 - 5, 85, 11, 4, A.scaleD);
    for (let i = -1; i <= 1; i++) p.line(cx + s * 20 + i * 4, 88, cx + s * 20 + i * 4 + s, 92, 2, A.claw);
  }

  /* --- 腕 --- */
  const armSwing = pose === 'attack1' ? 12 : pose === 'attack0' ? -8 : 0;
  for (const s of [-1, 1]) {
    const ex = cx + s * (24 + Math.abs(armSwing) * 0.3);
    const ey = 54 + bob + (s > 0 ? armSwing : Math.round(armSwing * 0.4));
    p.line(cx + s * 16, 50 + bob, ex, ey, 6, A.scale);
    p.ellipse(ex, ey + 2, 5, 5, A.scaleL);
    for (let i = -1; i <= 1; i++) p.line(ex, ey + 4, ex + s * 7 + i * 2, ey + 12, 2, A.claw);
  }

  /* --- 背びれ（シルエットを竜らしくする） --- */
  for (let i = 0; i < 5; i++) {
    const sx = cx - 8 - i * 5, sy = 56 + bob + i * 3;
    p.poly([[sx, sy], [sx - 5, sy - 7 - (4 - i)], [sx + 4, sy - 2]], A.scaleD);
  }

  /* --- 首 / 頭 --- */
  const hy = 26 + bob + (roar ? -4 : 0);
  p.line(cx - 1, 48 + bob, cx + 3, hy + 9, 14, A.scale);
  p.line(cx - 1, 48 + bob, cx + 3, hy + 9, 8, A.scaleL);
  p.ellipse(cx + 4, hy, 17, 13, A.scale);
  p.ellipse(cx + 4, hy + 4, 13, 8, A.scaleL);
  /* 口吻 */
  const jaw = roar || charge ? 8 : 3;
  p.poly([[cx + 14, hy - 3], [cx + 34, hy - 2], [cx + 34, hy + 4], [cx + 14, hy + 7]], A.scale);
  p.poly([[cx + 15, hy + 5], [cx + 33, hy + 4 + jaw], [cx + 33, hy + 10 + jaw], [cx + 15, hy + 10]], A.scaleD);
  /* 牙 */
  for (let i = 0; i < 4; i++) {
    p.line(cx + 18 + i * 5, hy + 5, cx + 18 + i * 5, hy + 9 + Math.floor(jaw / 2), 2, A.claw);
  }
  /* 角 */
  p.line(cx + 2, hy - 11, cx - 9, hy - 25, 5, A.horn);
  p.line(cx + 12, hy - 10, cx + 7, hy - 23, 4, A.horn);
  p.line(cx - 8, hy - 4, cx - 24, hy - 13, 4, A.horn);
  /* 目 */
  const eyeCol = broken ? '#8898b0' : charge ? A.eyeCharge : A.eye;
  const eyeGlow = broken ? '#c8d4e4' : charge ? '#fffbd0' : '#ffd08a';
  if (pose === 'hurt' || broken) {
    p.px(cx + 6, hy - 3, 9, 3, '#2a1830');
  } else {
    p.px(cx + 5, hy - 5, 11, 6, eyeCol);
    p.px(cx + 7, hy - 4, 7, 4, eyeGlow);
    p.px(cx + 10, hy - 5, 2, 6, '#3a1020');
  }
  /* 口の中の火 */
  if (charge || roar) {
    p.ellipse(cx + 27, hy + 6, 6, 5, charge ? '#ffe14a' : '#ff7a3c');
    p.ellipse(cx + 29, hy + 6, 3, 3, '#fffbe0');
  }
  /* ブレイク時のひび */
  if (broken) {
    p.shear = 0;
    p.line(cx - 10, 50, cx + 4, 64, 1, '#ffe6a0');
    p.line(cx + 4, 64, cx - 2, 76, 1, '#ffe6a0');
    p.line(cx + 12, 52, cx + 20, 68, 1, '#ffe6a0');
    p.px(cx - 6, 30, 2, 8, '#ffe6a0');
  }
}

export function makeBossSheet() {
  const canvas = document.createElement('canvas');
  canvas.width = BOSS_W * BOSS_POSES.length;
  canvas.height = BOSS_H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  BOSS_POSES.forEach((pose, i) => drawBossPose(ctx, i * BOSS_W, 0, pose));
  addOutline(canvas, BOSS_W, [8, 4, 14, 244]);
  return canvas;
}

/* ------------------------------------------------------------------
 * 背景・エフェクト用テクスチャ
 * ---------------------------------------------------------------- */

/** 石畳の床（タイル） */
export function makeFloorTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#2a2438';
  g.fillRect(0, 0, size, size);
  const cell = size / 4;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const v = 0.82 + ((x * 7 + y * 13) % 5) * 0.045;
      const base = Math.round(52 * v);
      g.fillStyle = `rgb(${base + 10},${base + 4},${base + 24})`;
      g.fillRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
      g.fillStyle = `rgba(255,255,255,0.05)`;
      g.fillRect(x * cell + 1, y * cell + 1, cell - 2, 2);
      // 罅
      if ((x * 3 + y * 5) % 7 === 0) {
        g.strokeStyle = 'rgba(0,0,0,0.35)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x * cell + 4, y * cell + 6);
        g.lineTo(x * cell + cell - 6, y * cell + cell - 8);
        g.stroke();
      }
    }
  }
  return c;
}

/** 円形グラデーション（パーティクル / 影 / 光） */
export function makeGlowTexture(size = 64, inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)') {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, inner);
  grd.addColorStop(0.45, inner.replace(/,\s*1\)$/, ',0.55)'));
  grd.addColorStop(1, outer);
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

/** 斬撃の三日月 */
export function makeSlashTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  for (let i = 0; i < 3; i++) {
    g.strokeStyle = ['rgba(255,255,255,0.95)', 'rgba(220,236,255,0.6)', 'rgba(160,200,255,0.28)'][i];
    g.lineWidth = [7, 15, 26][i];
    g.lineCap = 'round';
    g.beginPath();
    g.arc(0, 0, size * 0.34, -Math.PI * 0.62, Math.PI * 0.16);
    g.stroke();
  }
  return c;
}

/** 魔法陣 */
export function makeRuneTexture(size = 128, color = '#8fd0ff') {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  g.strokeStyle = color;
  g.lineWidth = 2;
  g.globalAlpha = 0.9;
  for (const r of [size * 0.46, size * 0.36, size * 0.2]) {
    g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
  }
  g.lineWidth = 1.5;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.beginPath();
    g.moveTo(Math.cos(a) * size * 0.36, Math.sin(a) * size * 0.36);
    g.lineTo(Math.cos(a) * size * 0.46, Math.sin(a) * size * 0.46);
    g.stroke();
  }
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * size * 0.34, y = Math.sin(a) * size * 0.34;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.closePath();
  g.stroke();
  return c;
}

/** 岩・柱用のノイズ質感 */
export function makeRockTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#3a3350';
  g.fillRect(0, 0, size, size);
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * size, y = Math.random() * size;
    const v = Math.random();
    g.fillStyle = v > 0.5 ? `rgba(255,255,255,${0.05 + v * 0.06})` : `rgba(0,0,0,${0.06 + v * 0.1})`;
    g.fillRect(x | 0, y | 0, 1 + ((Math.random() * 3) | 0), 1 + ((Math.random() * 2) | 0));
  }
  return c;
}
