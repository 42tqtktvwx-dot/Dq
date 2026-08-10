/**
 * scene.js — three.js による HD-2D ステージ
 *
 * 3D の舞台（床・柱・空・霧・ライト）の中に、ドット絵スプライトを
 * ビルボードとして配置する。カメラは望遠気味（低 FOV）で、
 * 奥行きの圧縮と被写界深度風の霧により HD-2D らしい画づくりをする。
 */

import * as THREE from '../vendor/three.module.js';
import {
  makeCharacterSheet, makeBossSheet, makeFloorTexture, makeGlowTexture,
  makeRockTexture, CHAR_W, CHAR_H, CHAR_POSES, BOSS_W, BOSS_H, BOSS_POSES,
} from './sprites.js';
import { clamp, lerp } from './util.js';

/* 舞台のレイアウト定数（横視点の JRPG 配置：味方が左、ボスが右） */
export const LAYOUT = {
  party: [
    { x: -2.0, z: 1.9 },
    { x: -3.7, z: 0.5 },
    { x: -5.2, z: -0.9 },
    { x: -6.7, z: -2.3 },
  ],
  boss: { x: 4.8, y: 3.3, z: -1.6 },
  /** 望遠気味（低 FOV）＋引きの構図。味方とボスが常に同時に見える距離。 */
  camera: { pos: new THREE.Vector3(0.2, 6.2, 19.4), target: new THREE.Vector3(-0.5, 3.0, -1.4), fov: 32 },
};

const CHAR_SCALE = 0.062;  // px -> world（32x40px → 約 2.0 x 2.5 ユニット）
const BOSS_SCALE = 0.066;  // 96x96px → 約 6.3 ユニット

/* ------------------------------------------------------------------
 * スプライトアクター
 * ---------------------------------------------------------------- */

export class Actor {
  /**
   * @param {HTMLCanvasElement} sheet スプライトシート
   * @param {string[]} poses ポーズ名の並び
   */
  constructor(sheet, poses, frameW, frameH, scale) {
    this.poses = poses;

    const tex = new THREE.CanvasTexture(sheet);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.repeat.set(1 / poses.length, 1);
    this.texture = tex;

    const geo = new THREE.PlaneGeometry(frameW * scale, frameH * scale);
    // 足元を原点にする
    geo.translate(0, (frameH * scale) / 2, 0);
    this.mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, alphaTest: 0.45, depthWrite: true, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.renderOrder = 2;

    this.root = new THREE.Group();
    this.root.add(this.mesh);

    /* 接地影 */
    const shadowTex = new THREE.CanvasTexture(makeGlowTexture(64, 'rgba(0,0,0,1)', 'rgba(0,0,0,0)'));
    this.shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.45, depthWrite: false });
    const sw = frameW * scale * 0.75;
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(sw, sw * 0.42), this.shadowMat);
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.02;
    this.shadow.renderOrder = 1;
    this.root.add(this.shadow);

    this.baseColor = new THREE.Color(0xffffff);
    this.animLoop = null;
    this.animTime = 0;
    this._flash = 0;
    this._flashColor = new THREE.Color(0xffffff);
    this.hopT = 0;
    this.hopH = 0;
    this.offset = new THREE.Vector3();
    this.home = new THREE.Vector3();
    this.tiltZ = 0;
  }

  setHome(x, y, z) {
    this.home.set(x, y, z);
    this.root.position.copy(this.home);
  }

  /** 単発ポーズ */
  setPose(name) {
    if (!this.poses.includes(name)) return;
    this.animLoop = null;
    this._applyFrame(name);
  }

  /** ループアニメ（フレーム名の配列 + 1コマの秒数） */
  setLoop(names, frameSec = 0.42) {
    this.animLoop = { names: names.filter((n) => this.poses.includes(n)), frameSec };
    this.animTime = 0;
    if (this.animLoop.names.length) this._applyFrame(this.animLoop.names[0]);
  }

  _applyFrame(name) {
    const i = this.poses.indexOf(name);
    if (i >= 0) this.texture.offset.x = i / this.poses.length;
  }

  flash(color, strength = 1) {
    this._flashColor.set(color);
    this._flash = strength;
  }

  hop(height = 0.35, dur = 0.28) {
    this.hopH = height;
    this.hopT = dur;
    this._hopTotal = dur;
  }

  setAlpha(a) {
    this.mat.opacity = a;
    this.mat.transparent = true;
    this.shadowMat.opacity = 0.45 * a;
  }

  update(dt, cameraPos) {
    if (this.animLoop && this.animLoop.names.length > 1) {
      this.animTime += dt;
      const i = Math.floor(this.animTime / this.animLoop.frameSec) % this.animLoop.names.length;
      this._applyFrame(this.animLoop.names[i]);
    }

    if (this._flash > 0) {
      this._flash = Math.max(0, this._flash - dt * 6);
      this.mat.color.copy(this.baseColor).lerp(this._flashColor, this._flash);
    } else {
      this.mat.color.copy(this.baseColor);
    }

    let hopY = 0;
    if (this.hopT > 0) {
      this.hopT = Math.max(0, this.hopT - dt);
      const t = 1 - this.hopT / this._hopTotal;
      hopY = Math.sin(t * Math.PI) * this.hopH;
    }

    this.root.position.set(
      this.home.x + this.offset.x,
      this.home.y + this.offset.y + hopY,
      this.home.z + this.offset.z,
    );
    this.mesh.rotation.z = this.tiltZ;
    // 影は本体の高さに追従せず地面に残す
    this.shadow.position.y = 0.02 - (this.root.position.y - this.home.y);
    const sc = clamp(1 - (this.root.position.y - this.home.y) * 0.35, 0.5, 1.1);
    this.shadow.scale.set(sc, sc, 1);

    // Y 軸ビルボード
    if (cameraPos) {
      this.mesh.rotation.y = Math.atan2(cameraPos.x - this.root.position.x, cameraPos.z - this.root.position.z);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.texture.dispose();
    this.shadow.geometry.dispose();
    this.shadowMat.map.dispose();
    this.shadowMat.dispose();
  }
}

/* ------------------------------------------------------------------
 * カメラリグ
 * ---------------------------------------------------------------- */

class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.basePos = LAYOUT.camera.pos.clone();
    this.baseTarget = LAYOUT.camera.target.clone();
    this.wantPos = this.basePos.clone();
    this.wantTarget = this.baseTarget.clone();
    this.curPos = this.basePos.clone();
    this.curTarget = this.baseTarget.clone();
    this.baseFov = LAYOUT.camera.fov;
    this.wantFov = this.baseFov;
    this.curFov = this.baseFov;
    this.shakeAmt = 0;
    this.shakeT = 0;
    this.shakeDur = 0;
    this.speed = 4.2;
  }

  /**
   * 対象位置に寄る。
   * dist は「対象からの水平距離」。fov と合わせて画角に収まる大きさが決まるので、
   * 大きい対象（ボス = 高さ約 7.5）ほど dist を大きく取ること。
   */
  focus(point, { dist = 14, height = 2.2, fov = 28, side = 1, speed = 4.5 } = {}) {
    const dir = new THREE.Vector3(side * 0.5, 0, 1).normalize();
    this.wantTarget.copy(point);
    this.wantPos.copy(point).addScaledVector(dir, dist).setY(point.y + height);
    this.wantFov = fov;
    this.speed = speed;
  }

  reset(speed = 3.4) {
    this.wantPos.copy(this.basePos);
    this.wantTarget.copy(this.baseTarget);
    this.wantFov = this.baseFov;
    this.speed = speed;
  }

  shake(amount = 0.3, dur = 0.32) {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
    this.shakeDur = Math.max(this.shakeDur, dur);
    this.shakeT = this.shakeDur;
  }

  update(dt, shakeEnabled = true) {
    const k = 1 - Math.exp(-this.speed * dt);
    this.curPos.lerp(this.wantPos, k);
    this.curTarget.lerp(this.wantTarget, k);
    this.curFov = lerp(this.curFov, this.wantFov, k);

    let sx = 0, sy = 0, sz = 0;
    if (this.shakeT > 0) {
      this.shakeT = Math.max(0, this.shakeT - dt);
      const f = shakeEnabled ? (this.shakeT / this.shakeDur) * this.shakeAmt : 0;
      const p = this.shakeT * 62;
      sx = Math.sin(p * 1.7) * f;
      sy = Math.cos(p * 2.3) * f * 0.8;
      sz = Math.sin(p * 1.1) * f * 0.4;
      if (this.shakeT === 0) this.shakeAmt = 0;
    }

    this.camera.position.set(this.curPos.x + sx, this.curPos.y + sy, this.curPos.z + sz);
    this.camera.lookAt(this.curTarget.x + sx * 0.3, this.curTarget.y + sy * 0.3, this.curTarget.z);
    if (Math.abs(this.camera.fov - this.curFov) > 0.01) {
      this.camera.fov = this.curFov;
      this.camera.updateProjectionMatrix();
    }
  }
}

/* ------------------------------------------------------------------
 * ステージ本体
 * ---------------------------------------------------------------- */

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, powerPreference: 'high-performance',
      stencil: false, depth: true,
    });
    this.renderer.setClearColor(0x0a0713, 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x140d24, 16, 52);

    this.camera = new THREE.PerspectiveCamera(LAYOUT.camera.fov, 16 / 9, 0.1, 220);
    this.rig = new CameraRig(this.camera);

    this.time = 0;
    this.quality = 1;
    this._disposables = [];
    this._markerFade = 0;
    this._markerActor = null;
    this._buildWorld();

    this.charSheets = new Map();
    this.actors = [];
  }

  /* ---------- 世界の構築 ---------- */

  _buildWorld() {
    const S = this.scene;

    /* 空（背面スフィアにグラデーション） */
    const skyCanvas = document.createElement('canvas');
    skyCanvas.width = 8; skyCanvas.height = 256;
    const sg = skyCanvas.getContext('2d');
    const grd = sg.createLinearGradient(0, 0, 0, 256);
    grd.addColorStop(0.0, '#160a2c');
    grd.addColorStop(0.42, '#2a1147');
    grd.addColorStop(0.7, '#4a1a44');
    grd.addColorStop(1.0, '#170e26');
    sg.fillStyle = grd; sg.fillRect(0, 0, 8, 256);
    const skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(110, 24, 16),
      new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false }),
    );
    sky.renderOrder = -10;
    S.add(sky);
    this._track(sky.geometry, sky.material, skyTex);

    /* 巨大な赤い月 */
    const moonTex = new THREE.CanvasTexture(makeGlowTexture(128, 'rgba(255,120,90,1)', 'rgba(255,60,40,0)'));
    const moon = new THREE.Mesh(
      new THREE.PlaneGeometry(34, 34),
      new THREE.MeshBasicMaterial({ map: moonTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
    );
    moon.position.set(22, 22, -72);
    moon.renderOrder = -9;
    S.add(moon);
    this.moon = moon;
    this._track(moon.geometry, moon.material, moonTex);

    const moonDisc = new THREE.Mesh(
      new THREE.CircleGeometry(7.4, 32),
      new THREE.MeshBasicMaterial({ color: 0xff8a5c, fog: false, depthWrite: false }),
    );
    moonDisc.position.set(22, 22, -71.5);
    moonDisc.renderOrder = -9;
    S.add(moonDisc);
    this._track(moonDisc.geometry, moonDisc.material);

    /* 床 */
    const floorTex = new THREE.CanvasTexture(makeFloorTexture(128));
    floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(9, 9);
    floorTex.magFilter = THREE.NearestFilter;
    floorTex.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(17, 48),
      new THREE.MeshLambertMaterial({ map: floorTex }),
    );
    floor.rotation.x = -Math.PI / 2;
    S.add(floor);
    this._track(floor.geometry, floor.material, floorTex);

    /* 床の縁（立体感を出すリング） */
    const rockTex = new THREE.CanvasTexture(makeRockTexture(64));
    rockTex.wrapS = rockTex.wrapT = THREE.RepeatWrapping;
    rockTex.repeat.set(10, 1);
    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(17.05, 16.2, 1.8, 48, 1, true),
      new THREE.MeshLambertMaterial({ map: rockTex, side: THREE.DoubleSide }),
    );
    rim.position.y = -0.9;
    S.add(rim);
    this._track(rim.geometry, rim.material, rockTex);

    /* 中央の魔法円（うっすら光る） */
    const circleTex = new THREE.CanvasTexture(makeGlowTexture(128, 'rgba(150,90,255,1)', 'rgba(90,40,180,0)'));
    const circle = new THREE.Mesh(
      new THREE.PlaneGeometry(22, 22),
      new THREE.MeshBasicMaterial({ map: circleTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.22 }),
    );
    circle.rotation.x = -Math.PI / 2;
    circle.position.y = 0.03;
    S.add(circle);
    this.floorGlow = circle;
    this._track(circle.geometry, circle.material, circleTex);

    /* 柱（3D の奥行き） */
    const pillarMat = new THREE.MeshLambertMaterial({ map: rockTex });
    const pillarGeo = new THREE.BoxGeometry(1, 1, 1);
    const pillars = [
      [-12, 7, -9], [-9, 10, -16], [11, 8.5, -12], [15, 6, -6],
      [-15, 5.5, 2], [13, 11, -19], [-4, 9, -20], [3, 6.5, -17],
    ];
    for (const [x, h, z] of pillars) {
      const m = new THREE.Mesh(pillarGeo, pillarMat);
      m.position.set(x, h / 2 - 0.4, z);
      m.scale.set(1.9 + (Math.abs(x) % 3) * 0.2, h, 1.9);
      m.rotation.y = (x * 0.37 + z * 0.11) % Math.PI;
      S.add(m);
    }
    // 折れた柱（廃墟感）
    for (const [x, h, z] of [[-7.5, 2.4, -6], [8.5, 3.0, -8], [-13, 2.0, -3]]) {
      const m = new THREE.Mesh(pillarGeo, pillarMat);
      m.position.set(x, h / 2 - 0.4, z);
      m.scale.set(1.6, h, 1.6);
      m.rotation.set(0.06, x, 0.05);
      S.add(m);
    }
    this._track(pillarGeo, pillarMat);

    /* 遠景の山影 */
    const ridgeMat = new THREE.MeshBasicMaterial({ color: 0x1a0f2e, fog: false, side: THREE.DoubleSide });
    for (let i = 0; i < 3; i++) {
      const shape = new THREE.Shape();
      const w = 200, segs = 22;
      shape.moveTo(-w / 2, 0);
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const y = 8 + Math.sin(t * 9 + i * 2.1) * 5 + Math.sin(t * 21 + i) * 2.4 + i * 3;
        shape.lineTo(-w / 2 + t * w, Math.max(1, y));
      }
      shape.lineTo(w / 2, 0);
      const g = new THREE.ShapeGeometry(shape);
      const m = new THREE.Mesh(g, ridgeMat.clone());
      m.material.color.setHex([0x241436, 0x1b0f2a, 0x120a1e][i]);
      m.position.set(0, -2, -68 + i * 9);
      S.add(m);
      this._track(g, m.material);
    }
    this._track(null, ridgeMat);

    /* 舞い上がる火の粉 */
    const emberCount = 220;
    const emberGeo = new THREE.BufferGeometry();
    const ep = new Float32Array(emberCount * 3);
    const ev = new Float32Array(emberCount);
    for (let i = 0; i < emberCount; i++) {
      ep[i * 3] = (Math.random() - 0.5) * 46;
      ep[i * 3 + 1] = Math.random() * 22;
      ep[i * 3 + 2] = -26 + Math.random() * 34;
      ev[i] = 0.35 + Math.random() * 0.9;
    }
    emberGeo.setAttribute('position', new THREE.BufferAttribute(ep, 3));
    const emberTex = new THREE.CanvasTexture(makeGlowTexture(32, 'rgba(255,190,120,1)', 'rgba(255,120,40,0)'));
    const emberMat = new THREE.PointsMaterial({
      size: 0.3, map: emberTex, transparent: true, blending: THREE.AdditiveBlending,
      depthWrite: false, opacity: 0.7, sizeAttenuation: true,
    });
    this.embers = new THREE.Points(emberGeo, emberMat);
    this.emberVel = ev;
    S.add(this.embers);
    this._track(emberGeo, emberMat, emberTex);

    /* ライト */
    this.hemi = new THREE.HemisphereLight(0x8f7bd8, 0x2a1c40, 1.15);
    S.add(this.hemi);
    this.keyLight = new THREE.DirectionalLight(0xffd9b0, 0.85);
    this.keyLight.position.set(-8, 12, 9);
    S.add(this.keyLight);
    this.bossLight = new THREE.PointLight(0xff5a3c, 2.2, 30, 2);
    this.bossLight.position.set(LAYOUT.boss.x, 4.5, LAYOUT.boss.z);
    S.add(this.bossLight);
    this.fxLight = new THREE.PointLight(0xffffff, 0, 26, 2);
    this.fxLight.position.set(0, 3, 2);
    S.add(this.fxLight);
    this._bossLightBase = 2.0;

    /* 行動中のキャラクターの足元に出すリング */
    const markTex = new THREE.CanvasTexture(makeGlowTexture(64, 'rgba(255,220,120,1)', 'rgba(255,180,40,0)'));
    this.activeMarker = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 1.3),
      new THREE.MeshBasicMaterial({ map: markTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }),
    );
    this.activeMarker.rotation.x = -Math.PI / 2;
    this.activeMarker.position.y = 0.05;
    this.activeMarker.renderOrder = 1;
    S.add(this.activeMarker);
    this._track(this.activeMarker.geometry, this.activeMarker.material, markTex);
  }

  /** 行動中のキャラクターを足元のリングで示す（カメラを動かさずに「誰の番か」を伝える） */
  setActiveMarker(actor) {
    this._markerActor = actor || null;
  }

  _track(geo, mat, tex) {
    this._disposables.push({ geo, mat, tex });
  }

  /* ---------- アクター生成 ---------- */

  createPartyActor(job, slotIndex) {
    let sheet = this.charSheets.get(job.id);
    if (!sheet) {
      sheet = makeCharacterSheet(job.art);
      this.charSheets.set(job.id, sheet);
    }
    const a = new Actor(sheet, CHAR_POSES, CHAR_W, CHAR_H, CHAR_SCALE);
    const pos = LAYOUT.party[slotIndex];
    a.setHome(pos.x, 0, pos.z);
    a.setLoop(['idle0', 'idle1'], 0.5 + slotIndex * 0.045);
    this.scene.add(a.root);
    this.actors.push(a);
    return a;
  }

  createBossActor() {
    if (!this._bossSheet) this._bossSheet = makeBossSheet();
    const a = new Actor(this._bossSheet, BOSS_POSES, BOSS_W, BOSS_H, BOSS_SCALE);
    a.setHome(LAYOUT.boss.x, 0, LAYOUT.boss.z);
    a.setLoop(['idle0', 'idle1'], 0.72);
    a.shadowMat.opacity = 0.55;
    a.shadow.scale.set(1.35, 1.15, 1);
    this.scene.add(a.root);
    this.actors.push(a);
    this.bossActor = a;
    return a;
  }

  clearActors() {
    for (const a of this.actors) {
      this.scene.remove(a.root);
      a.dispose();
    }
    this.actors.length = 0;
    this.bossActor = null;
  }

  /** フェーズに応じて舞台の色を変える */
  setMood(tint, intensity = 1) {
    this.bossLight.color.setHex(tint);
    this._bossLightBase = 2.0 * intensity;
    this.bossLight.intensity = this._bossLightBase;
    this.floorGlow.material.color.setHex(tint);
    this.moon.material.color.setHex(tint);
    this.scene.fog.color.setHex(tint === 0x7a5cff ? 0x140d24 : 0x1c0d1c);
    this.renderer.setClearColor(tint === 0x7a5cff ? 0x0a0713 : 0x120610, 1);
  }

  /** ワールド座標をスクリーン座標(px)に */
  project(vec3, out) {
    const v = vec3.clone().project(this.camera);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    out.x = (v.x * 0.5 + 0.5) * w;
    out.y = (-v.y * 0.5 + 0.5) * h;
    out.behind = v.z > 1;
    return out;
  }

  resize() {
    const el = this.canvas.parentElement || document.body;
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality >= 1 ? 2 : 1.25);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  update(dt, shakeEnabled) {
    this.time += dt;
    this.rig.update(dt, shakeEnabled);
    for (const a of this.actors) a.update(dt, this.camera.position);

    /* 火の粉を上へ流す */
    const pos = this.embers.geometry.attributes.position;
    const arr = pos.array;
    for (let i = 0; i < this.emberVel.length; i++) {
      arr[i * 3 + 1] += this.emberVel[i] * dt;
      arr[i * 3] += Math.sin(this.time * 0.6 + i) * dt * 0.24;
      if (arr[i * 3 + 1] > 24) { arr[i * 3 + 1] = -1; arr[i * 3] = (Math.random() - 0.5) * 46; }
    }
    pos.needsUpdate = true;

    /* 床の明滅 */
    this.floorGlow.material.opacity = 0.18 + Math.sin(this.time * 1.6) * 0.05;
    this.bossLight.intensity = this._bossLightBase + Math.sin(this.time * 2.4) * 0.35;

    /* 行動中マーカー */
    const mk = this.activeMarker;
    this._markerFade = clamp(this._markerFade + (this._markerActor ? dt * 4 : -dt * 5), 0, 1);
    if (this._markerActor) mk.position.set(this._markerActor.home.x, 0.05, this._markerActor.home.z);
    mk.material.opacity = this._markerFade * (0.55 + Math.sin(this.time * 4) * 0.22);
    mk.scale.setScalar(1 + Math.sin(this.time * 4) * 0.06);

    /* エフェクト用ライトは自然減衰 */
    if (this.fxLight.intensity > 0) {
      this.fxLight.intensity = Math.max(0, this.fxLight.intensity - dt * 26);
    }
  }

  pulseLight(color, intensity, x, y, z) {
    this.fxLight.color.setHex(color);
    this.fxLight.intensity = intensity;
    this.fxLight.position.set(x, y, z);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.clearActors();
    for (const d of this._disposables) {
      if (d.geo) d.geo.dispose();
      if (d.mat) d.mat.dispose();
      if (d.tex) d.tex.dispose();
    }
    this._disposables.length = 0;
    this.renderer.dispose();
  }
}

