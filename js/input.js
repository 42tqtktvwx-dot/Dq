/**
 * input.js — iPad のタッチ操作まわり
 *
 * ・pointerdown で即反応させ、押した瞬間の手応えを出す
 * ・誤タップ防止（押した要素の上で離したときだけ確定 / 連打ガード）
 * ・ダブルタップズーム、ピンチ、長押しメニュー、バウンススクロールを抑止
 */

const TAP_SLOP = 26;       // 指が滑ってもタップと見なす距離(px)
const REPEAT_GUARD_MS = 180;

/**
 * 押し込み感のあるタップハンドラを取り付ける。
 * @param {HTMLElement} el
 * @param {(ev:PointerEvent)=>void} onTap
 * @param {{sound?:()=>void, guard?:number}} opt
 * @returns {()=>void} 解除関数
 */
export function bindTap(el, onTap, opt = {}) {
  let startX = 0, startY = 0, pid = null, last = 0;
  const guard = opt.guard ?? REPEAT_GUARD_MS;

  const down = (ev) => {
    if (el.classList.contains('disabled') || el.hasAttribute('disabled')) return;
    pid = ev.pointerId;
    startX = ev.clientX; startY = ev.clientY;
    el.classList.add('pressed');
    if (el.setPointerCapture) {
      try { el.setPointerCapture(ev.pointerId); } catch { /* 一部端末で失敗する */ }
    }
  };

  const up = (ev) => {
    if (pid !== ev.pointerId) return;
    pid = null;
    el.classList.remove('pressed');
    if (el.classList.contains('disabled') || el.hasAttribute('disabled')) return;
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (Math.hypot(dx, dy) > TAP_SLOP) return;
    const now = performance.now();
    if (now - last < guard) return;
    last = now;
    if (opt.sound) opt.sound();
    onTap(ev);
  };

  const cancel = () => { pid = null; el.classList.remove('pressed'); };

  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerleave', cancel);

  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', cancel);
    el.removeEventListener('pointerleave', cancel);
  };
}

/** iPad Safari のブラウザ的な挙動を抑えて「アプリらしく」する */
export function installGlobalTouchGuards() {
  // ピンチズーム（Safari 独自イベント）
  for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(name, (e) => e.preventDefault(), { passive: false });
  }
  // ダブルタップズーム
  let lastTouchEnd = 0;
  document.addEventListener('touchend', (e) => {
    const now = Date.now();
    if (now - lastTouchEnd <= 320) e.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });

  // バウンススクロール（スクロール可能な領域は data-scroll で除外）
  document.addEventListener('touchmove', (e) => {
    let n = e.target;
    while (n && n !== document.body) {
      if (n.dataset && n.dataset.scroll !== undefined) return;
      n = n.parentElement;
    }
    if (e.cancelable) e.preventDefault();
  }, { passive: false });

  // 長押しの選択・コンテキストメニュー
  document.addEventListener('contextmenu', (e) => e.preventDefault());
}

/**
 * 3D 空間のキャラクターを直接タップして対象選択するためのヒットテスト。
 * three.js の Raycaster を使わず、スクリーン投影＋矩形判定で軽量に済ませる。
 */
export class ActorPicker {
  constructor(stage) {
    this.stage = stage;
    this._p = { x: 0, y: 0, behind: false };
  }

  /**
   * @param {number} x クライアント座標
   * @param {number} y
   * @param {Array<{combatant:object, world:import('../vendor/three.module.js').Vector3, radius:number}>} candidates
   */
  pick(x, y, candidates) {
    let best = null, bestD = Infinity;
    for (const c of candidates) {
      this.stage.project(c.world, this._p);
      if (this._p.behind) continue;
      const d = Math.hypot(this._p.x - x, this._p.y - y);
      if (d < c.radius && d < bestD) { bestD = d; best = c.combatant; }
    }
    return best;
  }
}
