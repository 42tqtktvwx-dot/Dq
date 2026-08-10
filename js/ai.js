/**
 * ai.js — ボス AI と味方 CPU AI
 *
 * ■ ボス AI の方針
 *   ランダムではなく「盤面を読む」。ただし理不尽にはしない。
 *   - 弱った味方を狙う / 回復役を警戒する / 防御が薄い相手を選ぶ
 *   - 全体攻撃は連発しない
 *   - 同じ相手を延々と集中攻撃しない（FINAL 以外）
 *   - 満タンの相手を一撃で沈める選択はしない（＝「運が悪かっただけ」で負けない）
 *   - プレイヤーが同じ戦法を繰り返すと対策してくる
 *
 * ■ 味方 CPU の方針
 *   役職ごとに「らしい」優先順位を持つ。最適解は出さないが、馬鹿もしない。
 */

import { STATUS } from './data.js';
import { computeDamage } from './character.js';
import { clamp } from './util.js';

/* ==================================================================
 * 共通ヘルパー
 * ================================================================ */

/** 技 1 回ぶんの見積もりダメージ（乱数・コンボ抜き） */
function estimate(actor, target, sk, opts = {}) {
  if (!sk.power) return 0;
  const em = target.isBoss ? target.elementMult(sk.element).mult : 1;
  const hits = sk.hits || 1;
  const one = computeDamage(actor.atk, target.def, sk.power, {
    pierceDef: sk.pierceDef,
    element: em,
    taken: target.damageTakenMul,
    reduction: target.damageReduction,
    extra: (opts.extra || 1) * (target.isBoss ? target.brokenDamageMult : 1),
  });
  return one * hits;
}

const aliveOf = (party) => party.filter((p) => p.alive);
const deadOf = (party) => party.filter((p) => !p.alive);
const lowestHp = (list) => list.slice().sort((a, b) => a.hpRatio - b.hpRatio)[0] || null;

/* ==================================================================
 * ボス AI
 * ================================================================ */

/**
 * ボスの 1 行動を決める。
 * @returns {{kind:'charge'|'action', action:object, targets:Array}}
 */
export function decideBossAction(boss, party, ctx) {
  const alive = aliveOf(party);
  if (!alive.length) return null;

  /* --- 予兆つき大技を始めるか判断 --- */
  const chargeChoice = maybeStartCharge(boss, party, ctx);
  if (chargeChoice) return { kind: 'charge', action: chargeChoice, targets: [] };

  /* --- 通常行動を重み付き抽選 --- */
  const pool = boss.availableActions();
  const avgHp = alive.reduce((s, p) => s + p.hpRatio, 0) / alive.length;
  const partyBuffCount = party.reduce(
    (s, p) => s + p.statuses.filter((st) => STATUS[st.status] && STATUS[st.status].kind === 'buff').length, 0);

  const scored = pool.map((a) => {
    let w = a.weight;

    if (a.target === 'all') {
      // 全体攻撃は連発しない。パーティが元気なときほど有効。
      if (ctx.round - boss.memory.lastAoeRound <= 1) w *= 0.25;
      w *= 0.55 + avgHp * 1.1;
      // 瀕死だらけのときの全体攻撃は「詰み」になりやすいので抑制する
      if (avgHp < 0.28) w *= 0.35;
      if (alive.length <= 2) w *= 0.6;
    } else {
      w *= 0.75 + (1 - avgHp) * 0.7;
    }

    if (a.id === 'purge') w *= partyBuffCount >= 3 ? 3.2 : 0.25;
    if (a.id === 'devour') w *= boss.hpRatio < 0.5 ? 1.8 : 0.9;
    if (a.id === 'intimidate') {
      const atkBuffed = party.filter((p) => p.alive && p.hasStatus('atkUp')).length;
      w *= atkBuffed >= 2 ? 2.2 : 0.4;
    }
    if (a.id === 'curse_eye') {
      // 回復役が生きているならマークで潰しにいく
      w *= boss.memory.healerSlot >= 0 && party[boss.memory.healerSlot].alive ? 1.9 : 0.8;
    }
    // 防御を連発されたら、削るより弱体で崩す
    if (boss.memory.guardStreak >= 2 && a.effects && a.effects.length) w *= 1.7;
    // 同じ行動の繰り返しを避ける
    if (a.id === boss.memory.lastActionId) w *= 0.45;

    return { a, w: Math.max(0.01, w) };
  });

  const action = weightedPick(scored, ctx.rng);
  const targets = pickTargets(boss, party, action, ctx);
  return { kind: 'action', action, targets };
}

/** 大技の予兆を始めるか */
function maybeStartCharge(boss, party, ctx) {
  if (boss.charge) return null;
  const charges = boss.availableCharges();
  if (!charges.length) return null;

  const since = ctx.round - (boss.memory.lastChargeRound ?? -99);
  let p = 0;
  if (boss.phase.id === 2) p = since >= 3 ? 0.42 : 0;
  else if (boss.phase.id === 3) p = since >= 3 ? 0.55 : 0;
  else if (boss.phase.id === 4) p = since >= 2 ? 0.85 : 0.2;

  // 初回のフェーズ移行直後は必ず一度予告して「見せ場」を作る
  if (boss.memory.chargeCount === 0 && boss.phase.id >= 2 && since >= 2) p = Math.max(p, 0.8);
  if (!ctx.rng.chance(p)) return null;

  const alive = aliveOf(party);
  const scored = charges.map((c) => {
    let w = c.weight;
    if (c.target === 'lowest') {
      const low = lowestHp(alive);
      // 瀕死狙いの大技は、相手が減りすぎているときは避ける（詰み防止）
      w *= alive.length >= 3 && low && low.hpRatio > 0.35 ? 1.6 : 0.3;
    }
    if (c.target === 'all' && alive.length <= 2) w *= 0.5;
    if (c.phase < boss.phase.id) w *= 0.6;   // 新しい技を優先して見せる
    return { a: c, w: Math.max(0.01, w) };
  });
  return weightedPick(scored, ctx.rng);
}

/** 単体攻撃の対象を選ぶ */
function pickTargets(boss, party, action, ctx) {
  const alive = aliveOf(party);
  if (action.target === 'all') return alive.slice();
  if (action.target === 'lowest') return [lowestHp(alive)];

  /* 挑発は最優先 */
  const taunter = alive.find((p) => p.hasTaunt);
  if (taunter) return [taunter];

  const maxDmg = Math.max(1, ...boss.memory.damageThreat);
  const maxHeal = Math.max(1, ...boss.memory.healThreat);

  const scored = alive.map((p) => {
    let s = 1;
    // 追い詰められている相手を狙う（トドメの意識）
    s += (1 - p.hpRatio) * 1.5;
    // 火力を出している相手を警戒
    s += (boss.memory.damageThreat[p.slot] / maxDmg) * 1.1;
    // 回復役は最重要警戒対象
    s += (boss.memory.healThreat[p.slot] / maxHeal) * 1.6;
    // 防御が薄い相手ほど通りやすい
    s += clamp(1 - p.def / 140, 0, 1) * 0.8;
    // 同じ相手ばかり殴らない（FINAL は容赦しない）
    if (p.slot === boss.memory.lastTargetSlot) {
      s *= boss.phase.id >= 4 ? 0.95 : (boss.memory.focusStreak >= 2 ? 0.35 : 0.75);
    }
    // バリア持ちは狙っても効率が悪い
    if (p.barrierValue > 0) s *= 0.7;

    /* --- 公平性の担保 ---
       満タンの相手を 1 発で沈める選択はしない。「理不尽」を避けるための最重要ルール。 */
    const dmg = estimate(boss, p, action);
    if (p.hpRatio > 0.92 && dmg >= p.hp) s *= 0.08;
    // 最後の 1 人を確殺できてしまう場合も、一度だけ猶予を与える
    if (alive.length === 1 && dmg >= p.hp && p.hpRatio > 0.5) s *= 0.25;

    return { a: p, w: Math.max(0.02, s) };
  });

  return [weightedPick(scored, ctx.rng)];
}

function weightedPick(scored, rng) {
  let total = 0;
  for (const s of scored) total += s.w;
  let r = rng.next() * total;
  for (const s of scored) {
    r -= s.w;
    if (r <= 0) return s.a;
  }
  return scored[scored.length - 1].a;
}

/* ==================================================================
 * 味方 CPU AI
 * ================================================================ */

/**
 * CPU 味方の行動を決める。
 * @returns {{type:'attack'|'skill'|'ult'|'guard'|'item', skill?:object, item?:object, target?:object}}
 */
export function decideAllyAction(me, party, boss, ctx) {
  const allies = party.filter((p) => p.alive);
  const dead = deadOf(party);
  const critical = allies.filter((p) => p.hpRatio < 0.32);
  const hurt = allies.filter((p) => p.hpRatio < 0.62);
  const incomingBig = !!boss.charge;           // 次に大技が来る
  const bossBroken = boss.broken;

  /* ---------- 1. 必殺技の使いどころ ---------- */
  const ultChoice = considerUlt(me, party, boss, ctx, { critical, dead, bossBroken, incomingBig });
  if (ultChoice) return ultChoice;

  /* ---------- 2. 蘇生 ---------- */
  if (dead.length) {
    const res = me.skills.find((s) => s.kind === 'revive' && me.canUse(s));
    if (res) return { type: 'skill', skill: res, target: dead[0] };
    const feather = ctx.getItem('feather');
    if (feather && feather.count > 0 && !ctx.rule.noItems && dead.length >= 1 && allies.length <= 2) {
      return { type: 'item', item: feather, target: dead[0] };
    }
  }

  /* ---------- 3. 緊急回復 ---------- */
  if (critical.length) {
    const heal = bestHeal(me, ctx);
    if (heal) {
      const t = lowestHp(critical);
      if (heal.kind === 'item') return { type: 'item', item: heal.item, target: heal.item.target === 'allAllies' ? null : t };
      return { type: 'skill', skill: heal.skill, target: t };
    }
  }

  /* ---------- 4. 大技の予兆への備え ---------- */
  if (incomingBig && ctx.chargeReadyNow) {
    const prep = prepareForCharge(me, party, boss, ctx, { hurt, critical });
    if (prep) return prep;
  }

  /* ---------- 5. 役職ごとの方針 ---------- */
  const byJob = jobPolicy(me, party, boss, ctx, { allies, hurt, critical, bossBroken, incomingBig });
  if (byJob) return byJob;

  /* ---------- 6. 既定：一番強い攻撃 ---------- */
  return bestOffense(me, boss, ctx) || { type: 'attack' };
}

/** 必殺技を今使うべきか */
function considerUlt(me, party, boss, ctx, s) {
  if (!me.lbReady) return null;
  const ult = me.job.ult;
  const isSupportUlt = ult.kind === 'heal' || ult.kind === 'buff';

  if (isSupportUlt) {
    if (s.dead.length >= 1 || s.critical.length >= 2) return { type: 'ult', skill: ult };
    if (s.incomingBig && ctx.chargeReadyNow && party.filter((p) => p.alive && p.hpRatio < 0.7).length >= 3) {
      return { type: 'ult', skill: ult };
    }
    if (boss.phase.id >= 3 && ctx.round % 4 === 0) return { type: 'ult', skill: ult };
    return null;
  }

  // 攻撃系：ブレイク中／トドメ／終盤に叩き込む
  if (s.bossBroken) return { type: 'ult', skill: ult };
  if (boss.hpRatio < 0.2) return { type: 'ult', skill: ult };
  if (boss.phase.id >= 3 && ctx.round >= 8) return { type: 'ult', skill: ult };
  // ゲージを腐らせない
  if (ctx.roundsSinceUlt > 6) return { type: 'ult', skill: ult };
  return null;
}

/** 使える回復手段のうち良いものを返す */
function bestHeal(me, ctx) {
  const skills = me.skills.filter((s) => s.kind === 'heal' && me.canUse(s));
  if (skills.length) return { kind: 'skill', skill: skills[0] };
  if (!ctx.rule.noItems) {
    const herb = ctx.getItem('herb');
    if (herb && herb.count > 0) return { kind: 'item', item: herb };
    const dew = ctx.getItem('dew');
    if (dew && dew.count > 0) return { kind: 'item', item: dew };
  }
  return null;
}

/**
 * 予告された大技で自分が沈むかどうかを見積もる。
 * 「WARNING が出たら備える」という、プレイヤーに期待するのと同じ判断を CPU にもさせる。
 */
function lethalIncoming(me, boss, ctx) {
  const c = ctx.chargeAction;
  if (!c || !ctx.chargeReadyNow) return false;
  if (c.target === 'one') return false;                       // 自分に来るとは限らない
  if (c.target === 'lowest' && me.hpRatio > 0.35) return false;
  const dmg = computeDamage(boss.atk, me.def, c.power, {
    reduction: me.damageReduction, taken: me.damageTakenMul,
  });
  return dmg >= me.hp + me.barrierValue;
}

/** 大技が来る直前の備え */
function prepareForCharge(me, party, boss, ctx, s) {
  // 守り系スキル（バリア・軽減）があれば最優先
  const ward = me.skills.find((sk) =>
    me.canUse(sk) && sk.effects.some((e) => e.status === 'barrier' || e.status === 'guardUp' || (e.status === 'defUp' && e.to === 'allAllies')));
  if (ward) return { type: 'skill', skill: ward, target: null };

  // 受ければ沈む一撃なら、連携を捨ててでも防御する
  if (lethalIncoming(me, boss, ctx)) {
    const heal = me.skills.find((sk) => sk.kind === 'heal' && me.canUse(sk));
    if (heal && me.job.role === 'ヒーラー') return { type: 'skill', skill: heal, target: lowestHp(party.filter((p) => p.alive)) };
    return { type: 'guard' };
  }

  // 全体回復で耐久力を底上げ
  if (s.hurt.length >= 3) {
    const heal = bestHeal(me, ctx);
    if (heal) {
      const t = lowestHp(s.hurt);
      if (heal.kind === 'item') return { type: 'item', item: heal.item, target: heal.item.target === 'allAllies' ? null : t };
      return { type: 'skill', skill: heal.skill, target: t };
    }
  }

  // 攻撃を弱める / ブレイクを狙う
  const atkDown = me.skills.find((sk) => me.canUse(sk) && sk.effects.some((e) => e.status === 'atkDown'));
  if (atkDown && !boss.hasStatus('atkDown')) return { type: 'skill', skill: atkDown, target: boss };

  const breaker = bestBreaker(me, boss);
  if (breaker && boss.breakRatio > 0.55) return { type: 'skill', skill: breaker, target: boss };

  // 自分が危ないなら防御
  if (me.hpRatio < 0.5 && me.job.role !== 'ヒーラー') return { type: 'guard' };
  return null;
}

/** ブレイク値をいちばん稼げる技 */
function bestBreaker(me, boss) {
  let best = null, bestVal = 0;
  for (const sk of me.skills) {
    if (!me.canUse(sk) || !sk.power) continue;
    const em = boss.elementMult(sk.element);
    const val = sk.power * (sk.hits || 1) * (sk.breakRate || 1) * (em.weak ? 2 : 1);
    if (val > bestVal) { bestVal = val; best = sk; }
  }
  return best;
}

/** いちばんダメージが出る攻撃（コンボの属性分散も少し考慮） */
function bestOffense(me, boss, ctx) {
  let best = null, bestVal = -1;
  const consider = (sk) => {
    if (!me.canUse(sk)) return;
    if (!sk.power && sk.kind === 'attack') return;
    let val = estimate(me, boss, sk);
    // 連携：直前と違う属性なら少し優遇
    if (sk.element && sk.element !== 'none' && sk.element !== ctx.lastElement) val *= 1.08;
    // MP を使い切らない配慮
    if (sk.mp > 0 && me.mp - sk.mp < me.maxMp * 0.15) val *= 0.8;
    if (val > bestVal) { bestVal = val; best = sk; }
  };
  for (const sk of me.skills) consider(sk);

  const basicVal = estimate(me, boss, me.job.basic);
  // 通常攻撃は MP が回復するぶん、僅差なら選ぶ価値がある
  if (bestVal < basicVal * 1.12) return { type: 'attack' };
  return best ? { type: 'skill', skill: best, target: boss } : { type: 'attack' };
}

/** 状態異常・弱体を撒く判断 */
function tryDebuff(me, boss, priority = ['defDown', 'atkDown', 'spdDown']) {
  for (const want of priority) {
    if (boss.hasStatus(want)) continue;
    const sk = me.skills.find((s) => me.canUse(s) && s.effects.some((e) => e.status === want));
    if (sk) return { type: 'skill', skill: sk, target: boss };
  }
  return null;
}

/** 味方バフを撒く判断 */
function tryBuff(me, party, want) {
  const missing = party.filter((p) => p.alive && !p.hasStatus(want)).length;
  if (missing < 2) return null;
  const sk = me.skills.find((s) => me.canUse(s) && s.effects.some((e) => e.status === want && e.to === 'allAllies'));
  return sk ? { type: 'skill', skill: sk, target: null } : null;
}

/** 役職ごとの「らしさ」 */
function jobPolicy(me, party, boss, ctx, s) {
  switch (me.job.id) {
    case 'priest': {
      const needHeal = s.allies.filter((p) => p.hpRatio < 0.68);
      if (needHeal.length >= 1) {
        const heal = me.skills.find((sk) => sk.kind === 'heal' && me.canUse(sk));
        if (heal && (needHeal.length >= 2 || lowestHp(needHeal).hpRatio < 0.55)) {
          return { type: 'skill', skill: heal, target: lowestHp(needHeal) };
        }
      }
      if (boss.phase.id >= 2 && ctx.round % 3 === 1) {
        const ward = me.skills.find((sk) => sk.id === 'pr_ward' && me.canUse(sk));
        if (ward) return { type: 'skill', skill: ward, target: null };
      }
      return null;
    }

    case 'knight': {
      if (!party.some((p) => p.alive && p.hasTaunt) && s.allies.some((p) => p.hpRatio < 0.5)) {
        const taunt = me.skills.find((sk) => sk.id === 'kn_taunt' && me.canUse(sk));
        if (taunt) return { type: 'skill', skill: taunt, target: me };
      }
      if (s.hurt.length >= 2) {
        const wall = me.skills.find((sk) => sk.id === 'kn_wall' && me.canUse(sk));
        if (wall) return { type: 'skill', skill: wall, target: null };
      }
      if (boss.breakRatio > 0.6) {
        const bash = me.skills.find((sk) => sk.id === 'kn_bash' && me.canUse(sk));
        if (bash) return { type: 'skill', skill: bash, target: boss };
      }
      return null;
    }

    case 'thief': {
      const d = tryDebuff(me, boss, ['atkDown', 'spdDown']);
      if (d && ctx.rng.chance(0.85)) return d;
      if (boss.breakRatio > 0.5 || s.bossBroken) {
        const br = bestBreaker(me, boss);
        if (br) return { type: 'skill', skill: br, target: boss };
      }
      const poison = me.skills.find((sk) => sk.id === 'th_poison' && me.canUse(sk));
      if (poison && !boss.hasStatus('poison')) return { type: 'skill', skill: poison, target: boss };
      return null;
    }

    case 'alchemist': {
      const d = tryDebuff(me, boss, ['defDown']);
      if (d) return d;
      if (s.hurt.length >= 1 && lowestHp(s.hurt).hpRatio < 0.5) {
        const elix = me.skills.find((sk) => sk.id === 'al_elixir' && me.canUse(sk));
        if (elix) return { type: 'skill', skill: elix, target: lowestHp(s.hurt) };
      }
      return null;
    }

    case 'bard': {
      if (ctx.round <= 2 || !party.some((p) => p.alive && p.hasStatus('atkUp'))) {
        const b = tryBuff(me, party, 'atkUp');
        if (b) return b;
      }
      if (boss.phase.id >= 2 && !party.some((p) => p.alive && p.hasStatus('spdUp'))) {
        const b = tryBuff(me, party, 'spdUp');
        if (b) return b;
      }
      const bossBuffs = boss.statuses.filter((st) => STATUS[st.status] && STATUS[st.status].kind === 'buff').length;
      if (bossBuffs > 0) {
        const dis = me.skills.find((sk) => sk.id === 'bd_discord' && me.canUse(sk));
        if (dis) return { type: 'skill', skill: dis, target: boss };
      }
      // MP が細っている味方がいれば通常攻撃で全体 MP 供給
      if (party.some((p) => p.alive && p.maxMp > 0 && p.mpRatio < 0.25)) return { type: 'attack' };
      return null;
    }

    case 'archer': {
      if (boss.weakKnown.includes(false)) {
        const scan = me.skills.find((sk) => sk.id === 'ar_scan' && me.canUse(sk));
        if (scan) return { type: 'skill', skill: scan, target: boss };
      }
      return null;
    }

    case 'warrior': {
      // 背水が乗っているときはリスクを取って大振り
      if (me.hpRatio < 0.5) {
        const smash = me.skills.find((sk) => sk.id === 'wr_smash' && me.canUse(sk));
        if (smash && me.hp > me.maxHp * 0.2) return { type: 'skill', skill: smash, target: boss };
      }
      if (ctx.round <= 2 || !party.some((p) => p.alive && p.hasStatus('atkUp'))) {
        const roar = me.skills.find((sk) => sk.id === 'wr_roar' && me.canUse(sk));
        if (roar && ctx.rng.chance(0.7)) return { type: 'skill', skill: roar, target: null };
      }
      if (boss.breakRatio > 0.62) {
        const q = me.skills.find((sk) => sk.id === 'wr_quake' && me.canUse(sk));
        if (q) return { type: 'skill', skill: q, target: boss };
      }
      return null;
    }

    case 'mage': {
      // 判明している弱点があるならそれを撃つ
      for (const w of boss.knownWeaknesses) {
        const sk = me.skills.find((k) => k.element === w && me.canUse(k));
        if (sk) return { type: 'skill', skill: sk, target: boss };
      }
      return null;
    }

    case 'jester': {
      if (boss.breakRatio > 0.55) {
        const chaos = me.skills.find((sk) => sk.id === 'js_chaos' && me.canUse(sk));
        if (chaos) return { type: 'skill', skill: chaos, target: boss };
      }
      if (ctx.rng.chance(0.22)) {
        const wild = me.skills.find((sk) => sk.id === 'js_wild' && me.canUse(sk));
        if (wild) return { type: 'skill', skill: wild, target: null };
      }
      return null;
    }

    case 'swordsman':
    default:
      return null;
  }
}

/** 道具の在庫を引く小さなヘルパー（battle.js から ctx 経由で使う） */
export function makeItemLookup(inventory) {
  return (id) => inventory.find((it) => it.id === id) || null;
}

