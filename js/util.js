/**
 * util.js — 汎用ユーティリティ
 * 乱数・数値操作・ゲーム時間（ヒットストップ / スローモーション対応）。
 */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeOutBack = (t) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

/** 決定的な擬似乱数（seed 指定でリプレイ可能） */
export class Rng {
  constructor(seed = (Math.random() * 0xffffffff) >>> 0) {
    this.s = seed >>> 0 || 1;
  }
  /** mulberry32 */
  next() {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo, hi) { return lo + this.next() * (hi - lo); }
  int(lo, hi) { return Math.floor(this.range(lo, hi + 1)); }
  chance(p) { return this.next() < p; }
  pick(arr) { return arr[Math.floor(this.next() * arr.length)]; }
  /** 配列から重複なしで n 個取り出す */
  sample(arr, n) {
    const copy = arr.slice();
    const out = [];
    while (out.length < n && copy.length) out.push(copy.splice(Math.floor(this.next() * copy.length), 1)[0]);
    return out;
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

/**
 * ゲーム内クロック。
 * timeScale を落とせばスローモーション、freeze すればヒットストップになる。
 * 演出待ちの wait() はすべてこのクロックを基準にするため、
 * 「ヒットの瞬間だけ世界が止まる」表現が自然に実現できる。
 */
export class Clock {
  constructor() {
    this.time = 0;          // ゲーム内経過秒
    this.realTime = 0;      // 実時間経過秒
    this.timeScale = 1;
    this.freezeLeft = 0;    // 残りヒットストップ（実時間秒）
    this._waiters = [];
  }
  /** 実 dt（秒）を渡して進める */
  advance(realDt) {
    this.realTime += realDt;
    let dt = realDt;
    if (this.freezeLeft > 0) {
      this.freezeLeft -= realDt;
      dt = 0;
    }
    dt *= this.timeScale;
    this.time += dt;
    if (this._waiters.length) {
      // 期限が来た waiter を解決（配列は小さいので線形走査で十分）
      for (let i = this._waiters.length - 1; i >= 0; i--) {
        if (this.time >= this._waiters[i].at) {
          const w = this._waiters.splice(i, 1)[0];
          w.resolve();
        }
      }
    }
    return dt;
  }
  /** ゲーム内時間で ms ミリ秒待つ */
  wait(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => this._waiters.push({ at: this.time + ms / 1000, resolve }));
  }
  /** ヒットストップ（実時間ベースで完全停止） */
  freeze(ms) {
    this.freezeLeft = Math.max(this.freezeLeft, ms / 1000);
  }
  /** 待機中の Promise をすべて解決（画面遷移時のクリーンアップ用） */
  flush() {
    const ws = this._waiters;
    this._waiters = [];
    for (const w of ws) w.resolve();
  }
}

/** 数値を 1,234 形式に */
export function formatNumber(n) {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** mm:ss */
export function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}
