/**
 * character.js — 戦闘参加者のデータモデル
 *
 * 描画とは完全に切り離した「純粋なゲームロジック側」の存在。
 * battle.js がこれを操作し、scene.js / effects.js が結果を演出する。
 */

import { CONST, STATUS } from './data.js';
import { clamp } from './util.js';

export class Combatant {
  constructor({ id, name, base, isBoss = false }) {
    this.id = id;
    this.name = name;
    this.isBoss = isBoss;

    this.maxHp = Math.round(base.hp);
    this.hp = this.maxHp;
    this.maxMp = Math.round(base.mp ?? 0);
    this.mp = this.maxMp;
    this.baseAtk = base.atk;
    this.baseDef = base.def;
    this.baseSpd = base.spd;

    this.lb = 0;
    this.statuses = [];
    this.guarding = false;
    /** 戦績（結果画面と AI 判断に使う） */
    this.stat = { damageDealt: 0, damageTaken: 0, healDone: 0, actions: 0 };
  }

  get alive() { return this.hp > 0; }
  get hpRatio() { return clamp(this.hp / this.maxHp, 0, 1); }
  get mpRatio() { return this.maxMp ? clamp(this.mp / this.maxMp, 0, 1) : 0; }
  get lbReady() { return this.lb >= CONST.LB_MAX; }

  /* ---------- ステータス補正 ---------- */

  /** 指定ステータスの倍率（1.0 が基準） */
  statMul(stat) {
    let sum = 0;
    for (const s of this.statuses) {
      const def = STATUS[s.status];
      if (!def || def.stat !== stat) continue;
      sum += def.kind === 'debuff' ? -s.mul : s.mul;
    }
    return 1 + clamp(sum, CONST.STAT_MOD_MIN, CONST.STAT_MOD_MAX);
  }

  get atk() { return this.baseAtk * this.statMul('atk') * (this.extAtkMul || 1); }
  get def() { return this.baseDef * this.statMul('def') * (this.extDefMul || 1); }
  get spd() { return this.baseSpd * this.statMul('spd') * (this.extSpdMul || 1); }

  /** 被ダメージ軽減（鉄壁の陣など） */
  get damageReduction() {
    let r = 0;
    for (const s of this.statuses) if (s.status === 'guardUp') r += s.mul;
    return clamp(r, 0, 0.75);
  }

  /** 被ダメージ増加（マーク） */
  get damageTakenMul() {
    let r = 0;
    for (const s of this.statuses) if (s.status === 'mark') r += s.mul;
    return 1 + clamp(r, 0, 1.5);
  }

  get hasTaunt() { return this.statuses.some((s) => s.status === 'taunt'); }
  get barrierValue() {
    let v = 0;
    for (const s of this.statuses) if (s.status === 'barrier') v += s.value;
    return v;
  }

  hasStatus(id) { return this.statuses.some((s) => s.status === id); }

  /**
   * 状態を付与。同じ種類は「強い方 / 長い方」で上書きし、無限に積み重ならないようにする。
   */
  addStatus({ status, mul = 0, value = 0, ratio = 0, turns = 3 }) {
    const def = STATUS[status];
    if (!def) return null;
    const existing = this.statuses.find((s) => s.status === status);
    if (existing) {
      if (status === 'barrier') {
        existing.value = Math.max(existing.value, value);
      } else {
        existing.mul = Math.max(existing.mul, mul);
        existing.ratio = Math.max(existing.ratio, ratio);
      }
      existing.turns = Math.max(existing.turns, turns);
      return existing;
    }
    const s = { status, mul, value, ratio, turns };
    this.statuses.push(s);
    return s;
  }

  removeStatus(id) {
    const i = this.statuses.findIndex((s) => s.status === id);
    if (i >= 0) this.statuses.splice(i, 1);
  }

  /** 有利な効果を 1 つ剥がす（不協和音など） */
  dispelOne() {
    const i = this.statuses.findIndex((s) => STATUS[s.status] && STATUS[s.status].kind === 'buff');
    if (i < 0) return null;
    return this.statuses.splice(i, 1)[0];
  }

  /** すべての不利な効果を解除 */
  cleanse() {
    const removed = [];
    this.statuses = this.statuses.filter((s) => {
      const d = STATUS[s.status];
      const bad = d && (d.kind === 'debuff' || d.kind === 'dot');
      if (bad) removed.push(s);
      return !bad;
    });
    return removed;
  }

  /** 自分にかかった強化をすべて解除（ボスの咆哮など） */
  purgeBuffs() {
    const removed = [];
    this.statuses = this.statuses.filter((s) => {
      const d = STATUS[s.status];
      const good = d && (d.kind === 'buff' || d.kind === 'shield' || d.kind === 'hot');
      if (good) removed.push(s);
      return !good;
    });
    return removed;
  }

  /** ラウンド終了時の持続効果処理。発生したイベントの配列を返す。 */
  tickStatuses() {
    const events = [];
    for (const s of this.statuses) {
      if (s.status === 'burn' || s.status === 'poison') {
        const dmg = Math.max(1, Math.round(this.maxHp * s.ratio));
        events.push({ type: s.status, amount: dmg });
      } else if (s.status === 'regen') {
        const heal = Math.max(1, Math.round(this.maxHp * s.ratio));
        events.push({ type: 'regen', amount: heal });
      }
    }
    for (let i = this.statuses.length - 1; i >= 0; i--) {
      this.statuses[i].turns -= 1;
      if (this.statuses[i].turns <= 0) {
        events.push({ type: 'expire', status: this.statuses[i].status });
        this.statuses.splice(i, 1);
      }
    }
    return events;
  }

  /* ---------- HP / MP / ゲージ ---------- */

  /** バリアを消費してからHPを削る。実際に減ったHPと吸収量を返す。 */
  applyDamage(raw) {
    let remaining = Math.max(0, Math.round(raw));
    let absorbed = 0;
    for (const s of this.statuses) {
      if (s.status !== 'barrier' || remaining <= 0) continue;
      const take = Math.min(s.value, remaining);
      s.value -= take;
      remaining -= take;
      absorbed += take;
    }
    this.statuses = this.statuses.filter((s) => s.status !== 'barrier' || s.value > 0);
    const before = this.hp;
    this.hp = Math.max(0, this.hp - remaining);
    const dealt = before - this.hp;
    this.stat.damageTaken += dealt;
    return { dealt, absorbed, died: before > 0 && this.hp === 0 };
  }

  heal(amount) {
    if (!this.alive) return 0;
    const before = this.hp;
    this.hp = Math.min(this.maxHp, this.hp + Math.max(0, Math.round(amount)));
    return this.hp - before;
  }

  restoreMp(amount) {
    const before = this.mp;
    this.mp = clamp(this.mp + Math.round(amount), 0, this.maxMp);
    return this.mp - before;
  }

  spendMp(amount) {
    if (this.mp < amount) return false;
    this.mp -= amount;
    return true;
  }

  addLb(amount, mul = 1) {
    if (!this.alive) return;
    this.lb = clamp(this.lb + amount * mul, 0, CONST.LB_MAX);
  }

  revive(ratio) {
    if (this.alive) return 0;
    this.hp = Math.max(1, Math.round(this.maxHp * ratio));
    this.statuses.length = 0;
    return this.hp;
  }
}

/* ------------------------------------------------------------------ */

export class PartyMember extends Combatant {
  /**
   * @param {object} job JOBS の 1 要素
   * @param {string} name 表示名
   * @param {'player'|'cpu'} controller
   * @param {number} slot 隊列位置 0..3
   * @param {number} playerNo 人間プレイヤー番号（CPU は 0）
   */
  constructor(job, name, controller, slot, playerNo) {
    super({ id: `p${slot}`, name, base: job.stats });
    this.job = job;
    this.controller = controller;
    this.slot = slot;
    this.playerNo = playerNo;
    /** 直近に使った行動 ID（ボス AI の学習に使う） */
    this.lastActionId = null;
    /** 騎士の「かばう」が今ラウンド使用済みか */
    this.coverUsed = false;
  }

  get isPlayerControlled() { return this.controller === 'player'; }

  /** 使用可能なスキル一覧（MP 不足でも表示はする） */
  get skills() { return this.job.skills; }

  canUse(sk) {
    if (!this.alive) return false;
    if (sk.ult) return this.lbReady;
    return this.mp >= sk.mp;
  }
}

/* ------------------------------------------------------------------
 * ダメージ計算（AI の見積もりと実際の処理で同じ式を使う）
 * ------------------------------------------------------------------ */

/**
 * 1 ヒットぶんのダメージを求める。
 * @param {number} atk         攻撃側の実効 ATK
 * @param {number} def         防御側の実効 DEF
 * @param {number} power       技の威力（100 = 標準）
 * @param {object} o           追加倍率
 * @returns {number}
 */
export function computeDamage(atk, def, power, o = {}) {
  const pierce = clamp(o.pierceDef || 0, 0, 1);
  const effDef = def * (1 - pierce);
  const mitigation = CONST.DEF_K / (CONST.DEF_K + Math.max(0, effDef));
  let dmg = atk * (power / 100) * mitigation;
  dmg *= o.element ?? 1;
  dmg *= o.combo ?? 1;
  dmg *= o.crit ?? 1;
  dmg *= o.guard ?? 1;
  dmg *= o.taken ?? 1;
  dmg *= o.reduction !== undefined ? 1 - o.reduction : 1;
  dmg *= o.extra ?? 1;
  dmg *= o.variance ?? 1;
  return Math.max(1, Math.round(dmg));
}
