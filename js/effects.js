/**
 * effects.js — 演出まわり
 *
 * ・GPU パーティクル（1 ドローコールのプール）
 * ・板ポリのエフェクト（斬撃・魔法陣・衝撃波・飛び道具）プール
 * ・ダメージ数字（DOM プール／3D 座標から投影）
 * ・画面フラッシュ／バナー
 *
 * 「当たった瞬間の気持ちよさ」を最優先に、ヒットストップ・カメラ揺れ・
 * 光・数字のポップを同時に叩き込めるよう API をまとめている。
 */

import * as THREE from '../vendor/three.module.js';
import { makeGlowTexture, makeSlashTexture, makeRuneTexture } from './sprites.js';
import { ELEMENTS } from './data.js';
import { clamp, easeOutCubic, easeOutBack } from './util.js';

const PARTICLE_MAX = 700;
const QUAD_MAX = 28;
const NUMBER_POOL = 26;

const PARTICLE_VS = `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (260.0 / max(0.001, -mv.z));
  gl_Position = projectionMatrix * mv;
}`;

const PARTICLE_FS = `
uniform sampler2D uMap;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec4 t = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(vColor, 1.0) * t * vAlpha;
  if (gl_FragColor.a < 0.01) discard;
}`;

/** リング（衝撃波）テクスチャ */
function makeRingTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  for (let i = 0; i < 3; i++) {
    g.strokeStyle = ['rgba(255,255,255,0.95)', 'rgba(255,255,255,0.45)', 'rgba(255,255,255,0.18)'][i];
    g.lineWidth = [4, 10, 20][i];
    g.beginPath();
    g.arc(0, 0, size * 0.36, 0, Math.PI * 2);
    g.stroke();
  }
  return c;
}

/** 星形のきらめき（クリティカル用） */
function makeStarTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.translate(size / 2, size / 2);
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, size / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  for (let i = 0; i < 2; i++) {
    g.rotate(Math.PI / 4);
    g.beginPath();
    g.moveTo(0, -size / 2); g.lineTo(size * 0.09, 0); g.lineTo(0, size / 2); g.lineTo(-size * 0.09, 0);
    g.closePath(); g.fill();
    g.beginPath();
    g.moveTo(-size / 2, 0); g.lineTo(0, size * 0.09); g.lineTo(size / 2, 0); g.lineTo(0, -size * 0.09);
    g.closePath(); g.fill();
  }
  return c;
}

export class Effects {
  /**
   * @param {import('./scene.js').Stage} stage
   * @param {HTMLElement} overlayEl ダメージ数字などを載せる DOM レイヤ
   */
  constructor(stage, overlayEl) {
    this.stage = stage;
    this.overlay = overlayEl;
    this.scene = stage.scene;
    this._tmp = new THREE.Vector3();
    this._proj = { x: 0, y: 0, behind: false };

    /* --- テクスチャ --- */
    this.tex = {
      glow: new THREE.CanvasTexture(makeGlowTexture(64)),
      slash: new THREE.CanvasTexture(makeSlashTexture(128)),
      rune: new THREE.CanvasTexture(makeRuneTexture(128, '#ffffff')),
      ring: new THREE.CanvasTexture(makeRingTexture(128)),
      star: new THREE.CanvasTexture(makeStarTexture(64)),
    };

    this._initParticles();
    this._initQuads();
    this._initNumbers();

    /* 画面フラッシュ / バナー用 DOM */
    this.flashEl = document.getElementById('fx-flash');
    this.bannerEl = document.getElementById('fx-banner');
    this._flashLeft = 0;
    this._flashDur = 0;
    this._flashMax = 0;
    this._bannerTimer = null;
  }

  /* ---------------- パーティクル ---------------- */

  _initParticles() {
    const geo = new THREE.BufferGeometry();
    this.pPos = new Float32Array(PARTICLE_MAX * 3);
    this.pCol = new Float32Array(PARTICLE_MAX * 3);
    this.pSize = new Float32Array(PARTICLE_MAX);
    this.pAlpha = new Float32Array(PARTICLE_MAX);
    this.pVel = new Float32Array(PARTICLE_MAX * 3);
    this.pLife = new Float32Array(PARTICLE_MAX);
    this.pMaxLife = new Float32Array(PARTICLE_MAX);
    this.pGrav = new Float32Array(PARTICLE_MAX);
    this.pDrag = new Float32Array(PARTICLE_MAX);
    this.pSize0 = new Float32Array(PARTICLE_MAX);
    this._pHead = 0;

    geo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1));
    geo.setDrawRange(0, PARTICLE_MAX);

    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this.tex.glow } },
      vertexShader: PARTICLE_VS,
      fragmentShader: PARTICLE_FS,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.scene.add(this.points);
    this.pGeo = geo;
    this.pMat = mat;
  }

  /** パーティクルを 1 個確保（リングバッファなので取りこぼしても破綻しない） */
  _spawnParticle(x, y, z, vx, vy, vz, color, size, life, gravity, drag) {
    const i = this._pHead;
    this._pHead = (this._pHead + 1) % PARTICLE_MAX;
    this.pPos[i * 3] = x; this.pPos[i * 3 + 1] = y; this.pPos[i * 3 + 2] = z;
    this.pVel[i * 3] = vx; this.pVel[i * 3 + 1] = vy; this.pVel[i * 3 + 2] = vz;
    const c = _COLOR.set(color);
    this.pCol[i * 3] = c.r; this.pCol[i * 3 + 1] = c.g; this.pCol[i * 3 + 2] = c.b;
    this.pSize[i] = size; this.pSize0[i] = size;
    this.pAlpha[i] = 1;
    this.pLife[i] = life; this.pMaxLife[i] = life;
    this.pGrav[i] = gravity; this.pDrag[i] = drag;
  }

  /**
   * 爆発状にパーティクルを撒く
   */
  burst(pos, {
    count = 18, color = 0xffffff, speed = 4, spread = 1, size = 0.5, life = 0.6,
    gravity = -6, drag = 2.4, up = 0, dir = null, cone = 1,
  } = {}) {
    for (let i = 0; i < count; i++) {
      let vx, vy, vz;
      if (dir) {
        const s = speed * (0.5 + Math.random() * 0.8);
        vx = dir.x * s + (Math.random() - 0.5) * cone * s;
        vy = dir.y * s + (Math.random() - 0.5) * cone * s;
        vz = dir.z * s + (Math.random() - 0.5) * cone * s * 0.5;
      } else {
        const a = Math.random() * Math.PI * 2;
        const b = (Math.random() - 0.5) * Math.PI;
        const s = speed * (0.35 + Math.random() * 0.9);
        vx = Math.cos(a) * Math.cos(b) * s * spread;
        vy = Math.sin(b) * s * spread + up;
        vz = Math.sin(a) * Math.cos(b) * s * spread * 0.55;
      }
      this._spawnParticle(
        pos.x + (Math.random() - 0.5) * 0.35,
        pos.y + (Math.random() - 0.5) * 0.35,
        pos.z + (Math.random() - 0.5) * 0.25,
        vx, vy, vz, color,
        size * (0.6 + Math.random() * 0.8),
        life * (0.7 + Math.random() * 0.6),
        gravity, drag,
      );
    }
  }

  /** 上へ立ち上る柱状のパーティクル（回復・強化） */
  column(pos, { count = 20, color = 0xffffff, radius = 0.7, height = 3, life = 0.9, size = 0.42 } = {}) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = radius * (0.4 + Math.random() * 0.8);
      this._spawnParticle(
        pos.x + Math.cos(a) * r, pos.y + Math.random() * 0.4, pos.z + Math.sin(a) * r * 0.6,
        Math.cos(a) * 0.25, height * (0.6 + Math.random() * 0.7), Math.sin(a) * 0.25,
        color, size * (0.7 + Math.random() * 0.6), life * (0.7 + Math.random() * 0.5), 1.2, 0.5,
      );
    }
  }

  /* ---------------- 板ポリエフェクト ---------------- */

  _initQuads() {
    this.quads = [];
    const geo = new THREE.PlaneGeometry(1, 1);
    this._quadGeo = geo;
    for (let i = 0; i < QUAD_MAX; i++) {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, fog: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      mesh.renderOrder = 6;
      this.scene.add(mesh);
      this.quads.push({ mesh, mat, active: false, t: 0, dur: 1, onUpdate: null, billboard: true });
    }
    this._qHead = 0;
  }

  _takeQuad() {
    for (let n = 0; n < QUAD_MAX; n++) {
      const q = this.quads[(this._qHead + n) % QUAD_MAX];
      if (!q.active) { this._qHead = (this._qHead + n + 1) % QUAD_MAX; return q; }
    }
    // 全部使用中なら一番古いものを奪う
    const q = this.quads[this._qHead];
    this._qHead = (this._qHead + 1) % QUAD_MAX;
    return q;
  }

  spawnQuad({ tex = 'glow', color = 0xffffff, pos, size = 2, life = 0.4, rot = 0, billboard = true, blending = THREE.AdditiveBlending, opacity = 1, onUpdate = null }) {
    const q = this._takeQuad();
    q.mat.map = this.tex[tex] || this.tex.glow;
    q.mat.color.setHex(color);
    q.mat.blending = blending;
    q.mat.opacity = opacity;
    q.mat.needsUpdate = true;
    q.mesh.position.copy(pos);
    q.mesh.scale.set(size, size, 1);
    q.mesh.rotation.set(0, 0, rot);
    q.mesh.visible = true;
    q.active = true;
    q.t = 0;
    q.dur = life;
    q.billboard = billboard;
    q.onUpdate = onUpdate;
    q.baseSize = size;
    q.baseOpacity = opacity;
    q.rot0 = rot;
    return q;
  }

  /** 斬撃の三日月 */
  slash(pos, { color = 0xffffff, size = 3.4, rot = 0, life = 0.26 } = {}) {
    this.spawnQuad({
      tex: 'slash', color, pos, size, rot, life,
      onUpdate: (q, t) => {
        q.mesh.scale.setScalar(q.baseSize * (0.6 + easeOutCubic(t) * 0.75));
        q.mat.opacity = (1 - t) * 1.0;
      },
    });
  }

  /** 衝撃波リング（地面に水平） */
  shockwave(pos, { color = 0xffffff, size = 1, max = 7, life = 0.45, flat = true } = {}) {
    const q = this.spawnQuad({
      tex: 'ring', color, pos, size, life, billboard: !flat,
      onUpdate: (qq, t) => {
        qq.mesh.scale.setScalar(size + (max - size) * easeOutCubic(t));
        qq.mat.opacity = (1 - t) * 0.9;
      },
    });
    if (flat) {
      q.mesh.rotation.set(-Math.PI / 2, 0, 0);
      q.billboard = false;
    }
    return q;
  }

  /** 魔法陣（足元に展開） */
  rune(pos, { color = 0x8fd0ff, size = 3.4, life = 0.9 } = {}) {
    const q = this.spawnQuad({
      tex: 'rune', color, pos, size, life, billboard: false,
      onUpdate: (qq, t) => {
        qq.mesh.rotation.z = t * 2.4;
        qq.mesh.scale.setScalar(size * (0.5 + easeOutBack(clamp(t * 2.2, 0, 1)) * 0.5));
        qq.mat.opacity = t < 0.7 ? 1 : (1 - t) / 0.3;
      },
    });
    q.mesh.rotation.set(-Math.PI / 2, 0, 0);
    return q;
  }

  /** 光る球（詠唱時の溜め・ヒットの芯） */
  orb(pos, { color = 0xffffff, size = 1.4, life = 0.35, grow = 2.2 } = {}) {
    this.spawnQuad({
      tex: 'glow', color, pos, size, life,
      onUpdate: (q, t) => {
        q.mesh.scale.setScalar(q.baseSize * (1 + (grow - 1) * easeOutCubic(t)));
        q.mat.opacity = 1 - t;
      },
    });
  }

  /** A から B へ飛ぶ弾（矢・魔法弾） */
  projectile(from, to, { color = 0xffffff, size = 0.7, life = 0.24, trail = true, trailColor = null } = {}) {
    const a = from.clone(), b = to.clone();
    this.spawnQuad({
      tex: 'glow', color, pos: a, size, life,
      onUpdate: (q, t) => {
        q.mesh.position.lerpVectors(a, b, easeOutCubic(t * 0.85 + t * t * 0.15));
        q.mat.opacity = t > 0.85 ? (1 - t) / 0.15 : 1;
        q.mesh.scale.set(q.baseSize * (1.6 - t * 0.4), q.baseSize * 0.7, 1);
        if (trail && Math.random() < 0.7) {
          this._spawnParticle(
            q.mesh.position.x, q.mesh.position.y, q.mesh.position.z,
            (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.6, 0,
            trailColor ?? color, 0.3, 0.22, 0, 3,
          );
        }
      },
    });
  }

  /** 太い光の柱（必殺技） */
  pillar(pos, { color = 0xffffff, width = 2.2, height = 16, life = 0.55 } = {}) {
    const q = this.spawnQuad({
      tex: 'glow', color, pos: new THREE.Vector3(pos.x, pos.y + height / 2, pos.z), size: 1, life,
      onUpdate: (qq, t) => {
        const w = width * (t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8 * 0.6);
        qq.mesh.scale.set(w, height, 1);
        qq.mat.opacity = 1 - t * t;
      },
    });
    return q;
  }

  /* ---------------- ダメージ数字 ---------------- */

  _initNumbers() {
    this.numbers = [];
    for (let i = 0; i < NUMBER_POOL; i++) {
      const el = document.createElement('div');
      el.className = 'dmg';
      el.style.display = 'none';
      this.overlay.appendChild(el);
      this.numbers.push({ el, active: false, t: 0, dur: 1, x: 0, y: 0, rise: 0, drift: 0, scale: 1 });
    }
    this._nHead = 0;
  }

  /**
   * ダメージ数字を出す
   * @param {THREE.Vector3} worldPos
   * @param {string} text
   * @param {'damage'|'crit'|'weak'|'resist'|'heal'|'mp'|'guard'|'miss'|'status'|'boss'} kind
   */
  number(worldPos, text, kind = 'damage', delay = 0) {
    const spawn = () => {
      const slot = this.numbers[this._nHead];
      this._nHead = (this._nHead + 1) % NUMBER_POOL;
      this.stage.project(worldPos, this._proj);
      slot.el.textContent = text;
      slot.el.className = `dmg dmg-${kind}`;
      slot.el.style.display = 'block';
      slot.x = this._proj.x + (Math.random() - 0.5) * 34;
      slot.y = this._proj.y - 12;
      slot.active = true;
      slot.t = 0;
      slot.dur = kind === 'crit' || kind === 'boss' ? 1.25 : 0.95;
      slot.rise = kind === 'crit' || kind === 'boss' ? 92 : 66;
      slot.drift = (Math.random() - 0.5) * 26;
      slot.big = kind === 'crit' || kind === 'boss';
      slot.el.style.transform = `translate(-50%,-50%) translate(${slot.x}px,${slot.y}px) scale(0.2)`;
    };
    if (delay > 0) setTimeout(spawn, delay);
    else spawn();
  }

  _updateNumbers(dt) {
    for (const s of this.numbers) {
      if (!s.active) continue;
      s.t += dt;
      const t = s.t / s.dur;
      if (t >= 1) { s.active = false; s.el.style.display = 'none'; continue; }
      // 出現時に大きく弾み、その後ゆっくり上へ流れる
      const pop = t < 0.18 ? easeOutBack(t / 0.18) : 1;
      const settle = t < 0.32 ? 1 + (1 - t / 0.32) * (s.big ? 0.42 : 0.22) : 1;
      const y = s.y - easeOutCubic(clamp(t * 1.5, 0, 1)) * s.rise - (t > 0.6 ? (t - 0.6) * 30 : 0);
      const x = s.x + s.drift * t;
      const alpha = t > 0.72 ? 1 - (t - 0.72) / 0.28 : 1;
      s.el.style.opacity = alpha;
      s.el.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) scale(${(pop * settle).toFixed(3)})`;
    }
  }

  /* ---------------- 画面全体 ---------------- */

  flash(color = '#ffffff', alpha = 0.5, dur = 0.3) {
    if (!this.flashEl) return;
    this.flashEl.style.background = color;
    this._flashMax = alpha;
    this._flashLeft = dur;
    this._flashDur = dur;
    this.flashEl.style.opacity = alpha;
  }

  /** 画面中央の大きな文字（COMBO / BREAK / WARNING など） */
  banner(text, sub = '', kind = 'normal', dur = 1200) {
    if (!this.bannerEl) return;
    this.bannerEl.innerHTML = `<div class="banner-main">${text}</div>${sub ? `<div class="banner-sub">${sub}</div>` : ''}`;
    this.bannerEl.className = `fx-banner show banner-${kind}`;
    if (this._bannerTimer) clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => {
      this.bannerEl.className = 'fx-banner';
    }, dur);
  }

  clearBanner() {
    if (this._bannerTimer) clearTimeout(this._bannerTimer);
    if (this.bannerEl) this.bannerEl.className = 'fx-banner';
  }

  /* ---------------- 属性ごとのヒット演出プリセット ---------------- */

  /**
   * 属性に応じたヒット演出をまとめて出す
   * @param {THREE.Vector3} pos ヒット位置
   * @param {string} element 属性キー
   * @param {number} scale 規模（1 = 通常、2 = 必殺技級）
   */
  elementHit(pos, element, scale = 1) {
    const col = (ELEMENTS[element] || ELEMENTS.none).color;
    const s = scale;
    switch (element) {
      case 'slash':
        this.slash(pos, { color: 0xffffff, size: 3.2 * s, rot: -0.5 + Math.random() * 1.0 });
        this.burst(pos, { count: 12 * s, color: 0xdfe9ff, speed: 7 * s, size: 0.36 * s, life: 0.32, gravity: -4 });
        break;
      case 'pierce':
        this.burst(pos, { count: 10 * s, color: 0xc9f4ff, speed: 9 * s, size: 0.3 * s, life: 0.26, gravity: -3, spread: 0.55 });
        this.orb(pos, { color: 0xc9f4ff, size: 0.9 * s, life: 0.2, grow: 2.6 });
        break;
      case 'blunt':
        this.shockwave(pos, { color: 0xffd9a8, size: 0.6, max: 4.4 * s, life: 0.35, flat: false });
        this.burst(pos, { count: 14 * s, color: 0xffd9a8, speed: 6 * s, size: 0.5 * s, life: 0.42, gravity: -9 });
        break;
      case 'fire':
        this.burst(pos, { count: 26 * s, color: 0xff7a3c, speed: 5.4 * s, size: 0.72 * s, life: 0.6, gravity: 2.4, drag: 2, up: 1.6 });
        this.burst(pos, { count: 10 * s, color: 0xffe14a, speed: 3.4 * s, size: 0.5 * s, life: 0.4, gravity: 3.2 });
        this.orb(pos, { color: 0xffb060, size: 2.0 * s, life: 0.34, grow: 2.4 });
        break;
      case 'ice':
        this.burst(pos, { count: 20 * s, color: 0x7fd6ff, speed: 6.6 * s, size: 0.42 * s, life: 0.55, gravity: -7 });
        this.shockwave(pos, { color: 0xbfeaff, size: 0.5, max: 3.6 * s, life: 0.4, flat: false });
        break;
      case 'thunder':
        this.pillar(pos, { color: 0xffe64a, width: 1.5 * s, height: 13, life: 0.34 });
        this.burst(pos, { count: 22 * s, color: 0xffe64a, speed: 9 * s, size: 0.4 * s, life: 0.3, gravity: -2 });
        this.flash('#fff6b0', 0.28 * Math.min(1.4, s), 0.16);
        break;
      case 'wind':
        this.burst(pos, { count: 22 * s, color: 0x9dffc4, speed: 8 * s, size: 0.4 * s, life: 0.42, gravity: 0.6, drag: 1.2 });
        break;
      case 'light':
        this.pillar(pos, { color: 0xfff3c4, width: 2.0 * s, height: 15, life: 0.5 });
        this.burst(pos, { count: 18 * s, color: 0xfff3c4, speed: 4 * s, size: 0.55 * s, life: 0.6, gravity: 1.4 });
        break;
      case 'dark':
        this.burst(pos, { count: 24 * s, color: 0xc08cff, speed: 4.6 * s, size: 0.8 * s, life: 0.7, gravity: 0.8, drag: 1.6 });
        this.orb(pos, { color: 0x7a2ee0, size: 2.4 * s, life: 0.42, grow: 1.8 });
        break;
      default:
        this.burst(pos, { count: 14 * s, color: col, speed: 5.4 * s, size: 0.45 * s, life: 0.4, gravity: -3 });
        this.orb(pos, { color: col, size: 1.3 * s, life: 0.26, grow: 2.2 });
        break;
    }
    this.stage.pulseLight(col, 4.5 * s, pos.x, pos.y, pos.z);
  }

  /** クリティカルの追加演出 */
  critFlare(pos) {
    this.spawnQuad({
      tex: 'star', color: 0xfff0a0, pos, size: 5.5, life: 0.42,
      onUpdate: (q, t) => {
        q.mesh.scale.setScalar(q.baseSize * (0.3 + easeOutCubic(t) * 1.1));
        q.mesh.rotation.z = t * 1.4;
        q.mat.opacity = 1 - t;
      },
    });
    this.burst(pos, { count: 22, color: 0xfff0a0, speed: 10, size: 0.42, life: 0.4, gravity: -5 });
  }

  /** 回復の演出 */
  healFx(pos) {
    this.column(pos, { count: 24, color: 0x8effc0, radius: 0.6, height: 3.4, life: 0.85, size: 0.42 });
    this.rune(pos, { color: 0x8effc0, size: 2.6, life: 0.7 });
    this.stage.pulseLight(0x8effc0, 3.4, pos.x, pos.y + 1, pos.z);
  }

  buffFx(pos, color = 0xffd76a) {
    this.column(pos, { count: 18, color, radius: 0.5, height: 3.0, life: 0.7, size: 0.36 });
    this.shockwave(pos, { color, size: 0.4, max: 2.6, life: 0.5, flat: true });
  }

  debuffFx(pos, color = 0xc08cff) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      this._spawnParticle(
        pos.x + Math.cos(a) * 1.6, pos.y + 2.6, pos.z + Math.sin(a) * 1.0,
        -Math.cos(a) * 0.9, -2.2, -Math.sin(a) * 0.6, color, 0.42, 0.62, -1.2, 0.9,
      );
    }
    this.shockwave(pos, { color, size: 3.0, max: 0.4, life: 0.45, flat: true });
  }

  /* ---------------- 更新 ---------------- */

  update(dt) {
    /* パーティクル */
    let any = false;
    for (let i = 0; i < PARTICLE_MAX; i++) {
      if (this.pLife[i] <= 0) { if (this.pAlpha[i] !== 0) { this.pAlpha[i] = 0; any = true; } continue; }
      any = true;
      this.pLife[i] -= dt;
      if (this.pLife[i] <= 0) { this.pAlpha[i] = 0; continue; }
      const i3 = i * 3;
      const d = Math.max(0, 1 - this.pDrag[i] * dt);
      this.pVel[i3] *= d;
      this.pVel[i3 + 1] = this.pVel[i3 + 1] * d + this.pGrav[i] * dt;
      this.pVel[i3 + 2] *= d;
      this.pPos[i3] += this.pVel[i3] * dt;
      this.pPos[i3 + 1] += this.pVel[i3 + 1] * dt;
      this.pPos[i3 + 2] += this.pVel[i3 + 2] * dt;
      const k = this.pLife[i] / this.pMaxLife[i];
      this.pAlpha[i] = k * k;
      this.pSize[i] = this.pSize0[i] * (0.35 + k * 0.75);
    }
    if (any) {
      this.pGeo.attributes.position.needsUpdate = true;
      this.pGeo.attributes.aAlpha.needsUpdate = true;
      this.pGeo.attributes.aSize.needsUpdate = true;
      this.pGeo.attributes.aColor.needsUpdate = true;
    }

    /* 板ポリ */
    const camPos = this.stage.camera.position;
    for (const q of this.quads) {
      if (!q.active) continue;
      q.t += dt;
      const t = q.t / q.dur;
      if (t >= 1) { q.active = false; q.mesh.visible = false; continue; }
      if (q.onUpdate) q.onUpdate(q, t);
      else q.mat.opacity = 1 - t;
      if (q.billboard) {
        q.mesh.rotation.y = Math.atan2(camPos.x - q.mesh.position.x, camPos.z - q.mesh.position.z);
      }
    }

    /* 数字 */
    this._updateNumbers(dt);

    /* フラッシュ */
    if (this._flashLeft > 0) {
      this._flashLeft = Math.max(0, this._flashLeft - dt);
      this.flashEl.style.opacity = String(this._flashMax * (this._flashLeft / this._flashDur));
    }
  }

  /** 画面遷移時に演出を全消し */
  clear() {
    for (let i = 0; i < PARTICLE_MAX; i++) { this.pLife[i] = 0; this.pAlpha[i] = 0; }
    this.pGeo.attributes.aAlpha.needsUpdate = true;
    for (const q of this.quads) { q.active = false; q.mesh.visible = false; }
    for (const s of this.numbers) { s.active = false; s.el.style.display = 'none'; }
    this._flashLeft = 0;
    if (this.flashEl) this.flashEl.style.opacity = '0';
    this.clearBanner();
  }

  dispose() {
    this.clear();
    this.scene.remove(this.points);
    this.pGeo.dispose();
    this.pMat.dispose();
    for (const q of this.quads) { this.scene.remove(q.mesh); q.mat.dispose(); }
    this._quadGeo.dispose();
    for (const k of Object.keys(this.tex)) this.tex[k].dispose();
    for (const s of this.numbers) s.el.remove();
  }
}

const _COLOR = new THREE.Color();
