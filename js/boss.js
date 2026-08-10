/**
 * boss.js — ボス「厄災竜ヴァルガロス」
 *
 * このゲームの主役はボスである。
 *  - フェーズで戦い方が変わる
 *  - 大技には必ず予兆（WARNING）があり、理不尽な即死はない
 *  - ブレイクゲージを削り切れば大技を止められる（＝プレイヤー側の切り札）
 *  - 特性・弱点・戦場ルールが毎回変わるのでリプレイ性が生まれる
 */

import { Combatant } from './character.js';
import { BOSS, CONST, ELEMENT_KEYS, ELEMENTS } from './data.js';
import { clamp } from './util.js';

/** 「慣れ」が発生し始めるヒット数と、以降 1 段階進むごとのヒット数 */
const ADAPT_THRESHOLD = 6;
const ADAPT_STEP = 4;

export class Boss extends Combatant {
  /**
   * @param {import('./util.js').Rng} rng
   * @param {object} difficulty DIFFICULTIES の 1 要素
   * @param {object} rule BOSS.rules の 1 要素
   */
  constructor(rng, difficulty, rule) {
    const base = BOSS.base;
    super({
      id: 'boss',
      name: BOSS.name,
      base: { hp: Math.round(base.hp * difficulty.hpMul), atk: base.atk * difficulty.atkMul, def: base.def, spd: base.spd, mp: 0 },
      isBoss: true,
    });

    this.difficulty = difficulty;
    this.rule = rule;

    /* --- 特性 --- */
    this.trait = rng.pick(BOSS.traits);
    this.extAtkMul = 1;
    this.extDefMul = this.trait.defMul || 1;
    this.extSpdMul = this.trait.spdMul || 1;
    if (rule.bladeStorm) { this.extAtkMul *= 1.15; this.extDefMul *= 0.85; }

    /* --- 弱点 / 耐性（毎戦ランダム） --- */
    const picked = rng.sample(ELEMENT_KEYS, 3);
    this.weaknesses = [picked[0], picked[1]];
    this.weakKnown = [true, false];       // 1 つは最初から見えている
    this.resist = picked[2];

    /* --- フェーズ --- */
    this.phaseIndex = 0;
    this.phase = BOSS.phases[0];

    /* --- ブレイク --- */
    const breakResist = (this.trait.breakResist || 1) * (rule.breakMul || 1);
    this.breakBase = CONST.BREAK_BASE * breakResist;
    this.breakThreshold = this.breakBase;
    this.breakGauge = 0;
    this.broken = false;
    this.brokenRoundsLeft = 0;
    this.breakCount = 0;

    /* --- 大技の予兆 --- */
    this.charge = null;   // { action, ready:boolean }

    /* --- 属性への「慣れ」 --- */
    this.adaptation = new Map();

    /* --- AI の記憶 --- */
    this.memory = {
      lastTargetSlot: -1,
      focusStreak: 0,
      guardStreak: 0,          // パーティが防御を連発した回数
      healerSlot: -1,
      healThreat: [0, 0, 0, 0],
      damageThreat: [0, 0, 0, 0],
      lastAoeRound: -99,
      lastChargeRound: -99,
      chargeCount: 0,
      lastActionId: null,
      playerSkillCount: new Map(),
    };

    this.impatience = 0;      // 長期戦での焦り（ATK 上昇）
    this.extraActions = difficulty.extraAction ? 1 : 0;
  }

  /* ---------- ステータス ---------- */

  get atk() {
    let mul = this.statMul('atk') * this.extAtkMul * this.phase.atkMul;
    if (this.trait.wrath) mul *= 1 + this.trait.wrath * (1 - this.hpRatio);
    mul *= 1 + this.impatience;
    return this.baseAtk * mul;
  }

  get def() {
    return this.baseDef * this.statMul('def') * this.extDefMul * this.phase.defMul * (this.broken ? 0.75 : 1);
  }

  get spd() {
    return this.baseSpd * this.statMul('spd') * this.extSpdMul * this.phase.spdMul;
  }

  /** 1 ラウンドあたりの行動回数 */
  get actionsPerRound() {
    if (this.broken) return 0;
    return 1 + this.phase.extraActions + this.extraActions;
  }

  /* ---------- 属性相性 ---------- */

  /**
   * 属性倍率を返す。隠れた弱点を突いた場合は自動で露呈する。
   * @returns {{mult:number, weak:boolean, resist:boolean, revealed:boolean}}
   */
  elementMult(element) {
    // 'random'（道化師の技）のように実属性が未確定のものは中立として扱う。
    // 実際の命中時には battle 側で具体的な属性へ解決されてから再度呼ばれる。
    if (!element || element === 'none' || !ELEMENTS[element]) {
      return { mult: 1, weak: false, resist: false, revealed: false };
    }
    let mult = 1, weak = false, resist = false, revealed = false;
    const wi = this.weaknesses.indexOf(element);
    if (wi >= 0) {
      weak = true;
      mult *= CONST.WEAK_MULT;
      if (!this.weakKnown[wi]) { this.weakKnown[wi] = true; revealed = true; }
    }
    if (element === this.resist) { resist = true; mult *= CONST.RESIST_MULT; }
    if (this.trait.magicCut && !ELEMENTS[element].physical) mult *= 1 - this.trait.magicCut;
    if (this.trait.physUp && ELEMENTS[element].physical) mult *= 1 + this.trait.physUp;
    mult *= this.adaptMult(element);
    return { mult, weak, resist, revealed };
  }

  /**
   * 同じ属性で殴り続けると「慣れ」て軽減されるようになる。
   * 連携システムが属性を散らすほど得になるよう設計されているのと噛み合う、
   * 「同じ戦法の繰り返しへの対策」。
   */
  adaptMult(element) {
    const n = this.adaptation.get(element) || 0;
    if (n < ADAPT_THRESHOLD) return 1;
    const stacks = Math.floor((n - ADAPT_THRESHOLD) / ADAPT_STEP) + 1;
    return Math.max(0.6, 1 - 0.08 * stacks);
  }

  /**
   * 属性ヒットを記録。新たに「慣れ」段階へ到達したらその属性を返す。
   */
  noteElementHit(element) {
    if (!element || element === 'none') return null;
    const before = this.adaptMult(element);
    const n = (this.adaptation.get(element) || 0) + 1;
    this.adaptation.set(element, n);
    const after = this.adaptMult(element);
    return after < before ? element : null;
  }

  /** 未発見の弱点を 1 つ暴く（看破の矢） */
  revealHiddenWeakness() {
    const i = this.weakKnown.indexOf(false);
    if (i < 0) return null;
    this.weakKnown[i] = true;
    return this.weaknesses[i];
  }

  get knownWeaknesses() {
    return this.weaknesses.filter((_, i) => this.weakKnown[i]);
  }

  /* ---------- ブレイク ---------- */

  /**
   * ブレイク値を加算。閾値に達したらブレイク状態に入る。
   * @returns {boolean} 今回ブレイクしたか
   */
  addBreak(amount) {
    if (this.broken) return false;
    let a = amount;
    if (this.phase.breakResist) a /= this.phase.breakResist; // FINAL は削りやすい
    this.breakGauge += a;
    if (this.breakGauge >= this.breakThreshold) {
      this.breakGauge = this.breakThreshold;
      this.broken = true;
      this.brokenRoundsLeft = 1;
      this.breakCount += 1;
      this.charge = null;              // 予兆されていた大技をキャンセル
      this.purgeBuffs();
      return true;
    }
    return false;
  }

  get breakRatio() { return clamp(this.breakGauge / this.breakThreshold, 0, 1); }

  /** ブレイク中の被ダメージ倍率 */
  get brokenDamageMult() {
    if (!this.broken) return 1;
    return CONST.BREAK_DAMAGE_MULT + (this.trait.breakBonus || 0);
  }

  /** ラウンド終了時のブレイク処理 */
  endRoundBreak() {
    if (this.broken) {
      this.brokenRoundsLeft -= 1;
      if (this.brokenRoundsLeft <= 0) {
        this.broken = false;
        this.breakGauge = 0;
        this.breakThreshold = Math.round(this.breakThreshold * CONST.BREAK_THRESHOLD_GROWTH);
      }
      return;
    }
    this.breakGauge = Math.max(0, this.breakGauge * (1 - CONST.BREAK_DECAY_PER_ROUND));
  }

  /* ---------- フェーズ ---------- */

  /**
   * HP に応じてフェーズを進める。進んだら新しいフェーズを返す。
   */
  checkPhase() {
    const r = this.hpRatio;
    let next = this.phaseIndex;
    for (let i = BOSS.phases.length - 1; i > this.phaseIndex; i--) {
      if (r <= BOSS.phases[i].at) { next = i; break; }
    }
    if (next === this.phaseIndex) return null;
    this.phaseIndex = next;
    this.phase = BOSS.phases[next];
    // フェーズ移行時は自身の弱体を振り払う（が、強化はそのまま）
    this.cleanse();
    this.charge = null;
    return this.phase;
  }

  /* ---------- 行動テーブル ---------- */

  /** 現在のフェーズで使える通常行動 */
  availableActions() {
    return BOSS.actions.filter((a) => a.phase <= this.phase.id);
  }

  /** 現在のフェーズで使える大技（予兆つき） */
  availableCharges() {
    return BOSS.charges.filter((a) => a.phase <= this.phase.id);
  }

  /** ラウンド開始時の特性処理 */
  roundStart(round) {
    const out = [];
    if (this.trait.regen && this.alive) {
      const h = this.heal(this.maxHp * this.trait.regen);
      if (h > 0) out.push({ type: 'regen', amount: h });
    }
    if (round >= CONST.IMPATIENCE_FROM_ROUND) {
      this.impatience = (round - CONST.IMPATIENCE_FROM_ROUND + 1) * CONST.IMPATIENCE_ATK_PER_ROUND;
      out.push({ type: 'impatience', value: this.impatience });
    }
    return out;
  }

  /** 表示用の特性・ルール説明 */
  describe() {
    return {
      trait: this.trait,
      rule: this.rule,
      weakKnown: this.knownWeaknesses,
      hiddenCount: this.weakKnown.filter((k) => !k).length,
      resist: this.resist,
    };
  }
}
