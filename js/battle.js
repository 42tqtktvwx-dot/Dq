/**
 * battle.js — ターン制バトルの進行エンジン
 *
 * 1 ラウンドの流れ:
 *   ラウンド開始（パッシブ・MP回復・行動順決定）
 *     → PLAYER1 → PLAYER2 → ... → PLAYER4（素早さ順、各自 1 行動）
 *     → ボスのターン（フェーズにより 1〜2 回行動）
 *     → ラウンド終了（毒・再生・バフ経過・ブレイク減衰）
 *
 * 「気持ちよさ」は演出の積み重ねで作る:
 *   引く → 溜める → 踏み込む → ヒットストップ → 画面揺れ → 数字 → ノックバック → 戻る
 */

import * as THREE from '../vendor/three.module.js';
import { CONST, ITEMS, ELEMENTS, ELEMENT_KEYS, STATUS } from './data.js';
import { computeDamage } from './character.js';
import { decideBossAction, decideAllyAction, makeItemLookup } from './ai.js';
import { clamp, easeOutCubic, Rng } from './util.js';

const V = new THREE.Vector3();

/** 戦闘結果 */
export const RESULT = { WIN: 'win', LOSE: 'lose', ABORT: 'abort' };

export class Battle {
  constructor(opts) {
    this.party = opts.party;
    this.boss = opts.boss;
    this.stage = opts.stage;
    this.fx = opts.effects;
    this.ui = opts.ui;
    this.audio = opts.audio;
    this.clock = opts.clock;
    this.rng = opts.rng || new Rng();
    this.settings = opts.settings || { shake: true, speed: 1 };

    this.round = 0;
    this.turnIndex = 0;
    this.order = [];
    this.running = false;
    this.aborted = false;
    this.startTime = 0;
    this.elapsed = 0;

    this.inventory = ITEMS.map((i) => ({ ...i }));
    this.getItem = makeItemLookup(this.inventory);

    this.combo = { count: 0, bonus: 0, lastElement: null, max: 0 };
    this.roundsSinceUlt = 0;
    this.totalDamage = 0;
    this.log = [];
    this._tweens = [];
  }

  /* ================= ユーティリティ ================= */

  get alivePartyMembers() { return this.party.filter((p) => p.alive); }

  /** 演出待ち（設定の再生速度を反映） */
  wait(ms) { return this.clock.wait(ms / (this.settings.speed || 1)); }

  /** ヒット位置（胸のあたり） */
  point(c, out = V) {
    const a = c.actor;
    const h = c.isBoss ? 3.6 : 1.35;
    out.set(a.root.position.x, a.root.position.y + h, a.root.position.z);
    return out;
  }

  homePoint(c, out = new THREE.Vector3()) {
    const a = c.actor;
    out.set(a.home.x, a.home.y + (c.isBoss ? 3.6 : 1.35), a.home.z);
    return out;
  }

  say(text, kind = 'info') {
    this.log.push(text);
    this.ui.log(text, kind);
  }

  sync() { this.ui.updateHud(); }

  /* ================= メインループ ================= */

  async run() {
    this.running = true;
    this.startTime = performance.now();
    await this._intro();

    while (this.running) {
      this.round += 1;
      await this._roundStart();
      if (!this.running) break;

      /* --- 味方のターン --- */
      for (let i = 0; i < this.order.length; i++) {
        if (!this.running) break;
        this.turnIndex = i;
        const m = this.order[i];
        if (!m.alive) continue;
        this.ui.setActiveMember(m, i);
        const action = await this._getAction(m, i === 0);
        if (this.aborted) { this.running = false; break; }
        this.stage.setActiveMarker(null);
        await this._performPartyAction(m, action, i === 0);
        this.sync();
        if (this.boss.hp <= 0) { await this._victory(); return this._finish(RESULT.WIN); }
        await this.wait(CONST.T.turnGap);
      }
      if (!this.running) break;
      this.ui.setActiveMember(null);
      this.stage.setActiveMarker(null);

      /* --- ボスのターン --- */
      await this._bossTurn();
      if (!this.running) break;
      if (this.alivePartyMembers.length === 0) { await this._defeat(); return this._finish(RESULT.LOSE); }

      /* --- ラウンド終了処理 --- */
      await this._roundEnd();
      if (this.alivePartyMembers.length === 0) { await this._defeat(); return this._finish(RESULT.LOSE); }
      if (this.boss.hp <= 0) { await this._victory(); return this._finish(RESULT.WIN); }
    }
    return this._finish(this.aborted ? RESULT.ABORT : RESULT.LOSE);
  }

  abort() {
    this.aborted = true;
    this.running = false;
    this.clock.timeScale = 1;
    this.flushTweens();
    this.clock.flush();
  }

  _finish(result) {
    this.running = false;
    this.elapsed = (performance.now() - this.startTime) / 1000;
    return { result, score: this._score(result), rounds: this.round, elapsed: this.elapsed, maxCombo: this.combo.max, breaks: this.boss.breakCount };
  }

  _score(result) {
    const survivors = this.alivePartyMembers.length;
    const hpRatio = this.party.reduce((s, p) => s + p.hpRatio, 0) / this.party.length;
    let score = 0;
    score += Math.round(this.totalDamage * 0.06);
    score += Math.max(0, 26 - this.round) * 180;
    score += survivors * 500;
    score += this.combo.max * 70;
    score += this.boss.breakCount * 300;
    score += Math.round(hpRatio * 800);
    score = Math.round(score * (this.boss.difficulty.scoreMul || 1));
    if (result !== RESULT.WIN) score = Math.round(score * 0.3);
    return Math.max(0, score);
  }

  /* ================= 導入演出 ================= */

  async _intro() {
    const boss = this.boss;
    this.stage.setMood(boss.phase.tint);
    this.audio.playBgm('battle');

    this.stage.rig.focus(this.homePoint(boss), { dist: 17, height: 1.2, fov: 30, side: 1, speed: 1.6 });
    boss.actor.setPose('roar');
    this.audio.play('bossRoar');
    this.fx.banner(boss.name, `${boss.phase.name} — ${boss.phase.label}`, 'boss', 2000);
    this.fx.burst(this.point(boss), { count: 40, color: 0xff5a3c, speed: 7, size: 1.0, life: 0.9, gravity: 1.4, up: 1 });
    this.stage.rig.shake(0.32, 0.8);
    await this.wait(1400);

    boss.actor.setLoop(['idle0', 'idle1'], 0.72);
    this.stage.rig.reset(2.2);

    const d = boss.describe();
    this.say(`${boss.name} が立ちはだかった！`, 'boss');
    this.say(`特性【${d.trait.name}】${d.trait.desc}`, 'info');
    if (boss.rule.id !== 'none') this.say(`戦場【${boss.rule.name}】${boss.rule.desc}`, 'info');
    this.say(`弱点: ${d.weakKnown.map((w) => ELEMENTS[w].name).join('・')}${d.hiddenCount ? `（あと${d.hiddenCount}つ隠れている）` : ''} / 耐性: ${ELEMENTS[d.resist].name}`, 'info');
    this.sync();
    await this.wait(900);
  }

  /* ================= ラウンド ================= */

  async _roundStart() {
    const boss = this.boss;
    // 連携はラウンドをまたいで持続する（切れるのは防御と戦闘不能のときだけ）
    this.roundsSinceUlt += 1;

    for (const p of this.party) {
      p.guarding = false;
      p.coverUsed = false;
      if (p.alive) p.restoreMp(CONST.MP_REGEN_PER_ROUND * (this.boss.rule.mpMul || 1));
    }

    /* パッシブ（ラウンド開始時） */
    for (const p of this.party) {
      if (!p.alive) continue;
      if (p.job.passive.id === 'prayer') {
        const low = this.alivePartyMembers.slice().sort((a, b) => a.hpRatio - b.hpRatio)[0];
        if (low && low.hpRatio < 1) {
          const h = low.heal(low.maxHp * 0.04);
          if (h > 0) this.fx.number(this.point(low), `+${h}`, 'heal');
        }
      } else if (p.job.passive.id === 'war_song') {
        for (const a of this.alivePartyMembers) a.restoreMp(8 * (this.boss.rule.mpMul || 1));
      }
    }

    /* ボスの特性（再生・焦り） */
    for (const e of boss.roundStart(this.round)) {
      if (e.type === 'regen') {
        this.fx.number(this.point(boss), `+${e.amount}`, 'heal');
        this.fx.healFx(this.point(boss).clone().setY(1));
      } else if (e.type === 'impatience' && this.round === CONST.IMPATIENCE_FROM_ROUND) {
        this.say('ヴァルガロスが焦れ始めた…！ 攻撃力が上がり続ける！', 'warn');
        this.fx.banner('IMPATIENCE', '長引くほどボスは強くなる', 'warn', 1600);
      }
    }

    /* 予兆の解禁：前ラウンドに溜めた技は今ラウンドのボスターンで炸裂する */
    if (boss.charge) boss.charge.ready = true;

    /* 行動順（素早さ順） */
    this.order = this.party.filter((p) => p.alive).sort((a, b) => b.spd - a.spd);
    this.ui.setTurnOrder(this.order, boss);
    this.ui.setRound(this.round);
    this.sync();

    this.fx.banner(`ROUND ${this.round}`, '', 'round', 800);
    await this.wait(520);
  }

  async _roundEnd() {
    /* 継続ダメージ・回復 */
    for (const c of [...this.party, this.boss]) {
      if (!c.alive) continue;
      const events = c.tickStatuses();
      for (const e of events) {
        if (e.type === 'burn' || e.type === 'poison') {
          const r = c.applyDamage(e.amount);
          this.fx.number(this.point(c), String(r.dealt), 'damage');
          this.fx.burst(this.point(c), { count: 8, color: e.type === 'burn' ? 0xff7a3c : 0x9dff6a, speed: 2.4, size: 0.4, life: 0.5 });
          c.actor.flash(e.type === 'burn' ? 0xff7a3c : 0x9dff6a, 0.8);
          if (c.isBoss) { this.totalDamage += r.dealt; await this._checkPhase(); }
          if (r.died) await this._onDown(c);
        } else if (e.type === 'regen') {
          const h = c.heal(e.amount);
          if (h > 0) this.fx.number(this.point(c), `+${h}`, 'heal');
        }
      }
    }
    this.boss.endRoundBreak();
    this.sync();
    await this.wait(260);
  }

  /* ================= 行動の取得 ================= */

  async _getAction(member, isFirst) {
    if (member.isPlayerControlled) {
      // 盤面全体が見えていないと判断できないので、コマンド選択中はカメラを寄せない。
      // 誰の番かは足元のリングとカード枠の光で伝える。
      this.stage.setActiveMarker(member.actor);
      const a = await this.ui.requestAction(member, this._ctx());
      return a;
    }
    // CPU は「考えている」間を少し置くとテンポが良くなる
    this.stage.setActiveMarker(member.actor);
    this.ui.showThinking(member);
    await this.wait(430);
    this.ui.showThinking(null);
    const action = decideAllyAction(member, this.party, this.boss, this._ctx(isFirst));
    return action;
  }

  _ctx(isFirst = false) {
    return {
      round: this.round,
      rng: this.rng,
      rule: this.boss.rule,
      getItem: this.getItem,
      inventory: this.inventory,
      lastElement: this.combo.lastElement,
      comboCount: this.combo.count,
      chargeReadyNow: !!(this.boss.charge && this.boss.charge.ready),
      chargeAction: this.boss.charge ? this.boss.charge.action : null,
      roundsSinceUlt: this.roundsSinceUlt,
      isFirstOfRound: isFirst,
    };
  }

  /* ================= 味方の行動 ================= */

  async _performPartyAction(member, action, isFirst) {
    if (!action || !member.alive) return;
    member.stat.actions += 1;
    member.firstOfRound = isFirst;

    switch (action.type) {
      case 'guard':
        await this._doGuard(member);
        break;
      case 'item':
        await this._doItem(member, action.item, action.target);
        break;
      case 'ult':
        await this._doSkill(member, member.job.ult, action.target, true);
        break;
      case 'skill':
        await this._doSkill(member, action.skill, action.target, false);
        break;
      case 'attack':
      default:
        await this._doSkill(member, member.job.basic, this.boss, false);
        break;
    }
  }

  async _doGuard(member) {
    member.guarding = true;
    member.addLb(CONST.LB_ON_GUARD, this.boss.rule.lbMul || 1);
    this.audio.play('guard');
    member.actor.setPose('guard');
    this.fx.shockwave(this.point(member), { color: 0x9fd0ff, size: 0.4, max: 2.4, life: 0.4, flat: false });
    this.say(`${member.name} は身を守っている`);
    // 守りを固めるかわりに連携は途切れる。ここが一番の悩みどころになる。
    this._breakCombo('防御');
    await this.wait(420);
    this.sync();
  }

  async _doItem(member, item, target) {
    if (!item || item.count <= 0) { await this._doSkill(member, member.job.basic, this.boss, false); return; }
    item.count -= 1;
    this.audio.play('item');
    member.actor.setPose('cast0');
    await this.wait(240);
    member.actor.setPose('cast1');

    const boost = member.job.passive.id === 'concoct' ? 1.5 : 1;
    if (member.job.passive.id === 'concoct') member.restoreMp(15);

    const targets = item.target === 'allAllies' ? this.alivePartyMembers
      : item.target === 'boss' ? [this.boss]
        : [target].filter(Boolean);

    for (const t of targets) {
      for (const e of item.effects) {
        await this._applyEffect(member, t, e, boost);
      }
      this.fx.buffFx(this.point(t).clone().setY(0.1), 0xffe08a);
    }
    this.say(`${member.name} は ${item.name} を使った！`);
    this._addCombo(null, false);
    await this.wait(520);
    member.actor.setLoop(['idle0', 'idle1'], 0.5);
    this.sync();
  }

  /**
   * スキル / 通常攻撃 / 必殺技の実行
   */
  async _doSkill(member, sk, target, isUlt) {
    /* コスト */
    if (isUlt) { member.lb = 0; this.roundsSinceUlt = 0; }
    else if (sk.mp > 0) member.spendMp(sk.mp);
    if (sk.basic) member.restoreMp(CONST.MP_ON_BASIC_ATTACK * (this.boss.rule.mpMul || 1));

    member.lastActionId = sk.id;
    this.boss.memory.playerSkillCount.set(sk.id, (this.boss.memory.playerSkillCount.get(sk.id) || 0) + 1);

    /* 対象の確定 */
    const targets = this._resolveTargets(member, sk, target);

    /* 連携カウント */
    const offensive = sk.power > 0 && (sk.target === 'boss' || sk.kind === 'attack');
    this._addCombo(offensive ? this._actualElement(sk) : null, offensive);

    if (isUlt) await this._ultIntro(member, sk);

    /* 演出の型で分岐 */
    const anim = sk.anim || 'melee';
    if (anim === 'melee' || anim === 'ultMelee') await this._animMelee(member, sk, targets, isUlt);
    else if (anim === 'ranged' || anim === 'ultRanged') await this._animRanged(member, sk, targets, isUlt);
    else if (anim === 'cast' || anim === 'ultCast') await this._animCast(member, sk, targets, isUlt);
    else await this._animSupport(member, sk, targets, isUlt);

    /* 連携バースト */
    await this._maybeLinkBurst();

    if (isUlt) {
      this.stage.rig.reset();
      this.clock.timeScale = 1;
    }
    member.actor.setLoop(['idle0', 'idle1'], 0.5);
    this.sync();
  }

  _actualElement(sk) {
    if (sk.element === 'random') {
      if (!sk._rolled) sk._rolled = null;
      return sk._rolled || 'none';
    }
    return sk.element;
  }

  _resolveTargets(member, sk, target) {
    switch (sk.target) {
      case 'boss': return [this.boss];
      case 'allAllies': return this.alivePartyMembers;
      case 'self': return [member];
      case 'allyDead': return [target].filter((t) => t && !t.alive);
      case 'ally': return [target && target.alive ? target : this.alivePartyMembers[0]];
      case 'none': return [];
      default: return [this.boss];
    }
  }

  /* ---------------- アニメーション：近接 ---------------- */

  async _animMelee(member, sk, targets, isUlt) {
    const a = member.actor;
    const target = targets[0] || this.boss;
    const tp = this.homePoint(target);
    const dir = Math.sign(tp.x - a.home.x) || 1;

    /* 1. 引く */
    a.setPose('walk0');
    this.audio.play('step');
    const T = CONST.T;
    await this._tween(T.stepIn, (t) => { a.offset.x = -dir * 0.5 * easeOutCubic(t); });

    /* 2. 溜める */
    a.setPose('attack0');
    if (isUlt) this.audio.play('ultCharge');
    await this.wait(isUlt ? T.windup * 2 : T.windup);

    /* 3. 踏み込む */
    const dashX = tp.x - a.home.x - dir * (target.isBoss ? 3.4 : 1.5);
    const dashZ = tp.z - a.home.z;
    await this._tween(T.dash, (t) => {
      const e = easeOutCubic(t);
      a.offset.x = -dir * 0.5 * (1 - e) + dashX * e;
      a.offset.z = dashZ * e;
    });

    /* 4. ヒット */
    a.setPose('attack1');
    const hits = sk.hits || 1;
    for (let h = 0; h < hits; h++) {
      if (h > 0) {
        a.setPose(h % 2 ? 'attack0' : 'attack1');
        a.offset.x += dir * 0.18;
        await this.wait(CONST.T.perHit);
      }
      await this._hitTargets(member, sk, targets, { hitIndex: h, hits, isUlt });
      if (!target.alive && target.isBoss) break;
    }

    await this.wait(CONST.T.afterHit);

    /* 5. 戻る */
    a.setPose('walk1');
    await this._tween(CONST.T.stepBack, (t) => {
      const e = easeOutCubic(t);
      a.offset.x = (dashX + dir * 0.18 * (hits - 1)) * (1 - e);
      a.offset.z = dashZ * (1 - e);
    });
    a.offset.set(0, 0, 0);
  }

  /* ---------------- アニメーション：遠距離 ---------------- */

  async _animRanged(member, sk, targets, isUlt) {
    const a = member.actor;
    a.setPose('attack0');
    if (isUlt) this.audio.play('ultCharge');
    await this.wait(isUlt ? 460 : 260);
    a.setPose('attack1');

    const from = this.point(member).clone().add(new THREE.Vector3(0.6, 0.2, 0));
    const el = this._actualElement(sk) || 'none';
    const col = (ELEMENTS[el] || ELEMENTS.none).color;
    const hits = sk.hits || 1;

    for (let h = 0; h < hits; h++) {
      const target = targets[Math.min(h, targets.length - 1)] || this.boss;
      const to = this.point(target).clone();
      to.x += (Math.random() - 0.5) * 1.2;
      to.y += (Math.random() - 0.5) * 1.4;
      this.audio.play(sk.fx === 'scan' ? 'scan'
        : (el === 'none' || !ELEMENTS[el]) ? 'pierce'
          : ELEMENTS[el].physical ? (el === 'slash' ? 'slash' : el === 'blunt' ? 'blunt' : 'pierce') : el);
      this.fx.projectile(from, to, { color: col, size: isUlt ? 1.6 : 0.75, life: isUlt ? 0.3 : 0.2 });
      await this.wait(isUlt ? 300 : 200);
      await this._hitTargets(member, sk, [target], { hitIndex: h, hits, isUlt, at: to });
      if (h < hits - 1) await this.wait(90);
    }
    await this.wait(CONST.T.afterHit);
  }

  /* ---------------- アニメーション：詠唱 ---------------- */

  async _animCast(member, sk, targets, isUlt) {
    const a = member.actor;
    const el = this._actualElement(sk) || 'none';
    const col = (ELEMENTS[el] || ELEMENTS.none).color;

    a.setPose('cast0');
    this.fx.rune(new THREE.Vector3(a.home.x, 0.06, a.home.z), { color: col, size: isUlt ? 4.4 : 3.0, life: isUlt ? 1.1 : 0.8 });
    this.audio.play(isUlt ? 'ultCharge' : 'arcane');
    await this.wait(isUlt ? 520 : CONST.T.cast * 0.5);
    a.setPose('cast1');
    this.fx.orb(this.point(member).clone().add(new THREE.Vector3(0.8, 0.6, 0)), { color: col, size: isUlt ? 2.4 : 1.2, life: 0.4, grow: 0.4 });
    await this.wait(isUlt ? 420 : CONST.T.cast * 0.5);

    const hits = sk.hits || 1;
    for (let h = 0; h < hits; h++) {
      await this._hitTargets(member, sk, targets, { hitIndex: h, hits, isUlt });
      if (h < hits - 1) await this.wait(CONST.T.perHit);
    }
    await this.wait(CONST.T.afterHit);
  }

  /* ---------------- アニメーション：支援 ---------------- */

  async _animSupport(member, sk, targets, isUlt) {
    const a = member.actor;
    a.setPose('cast0');
    this.audio.play(sk.fx === 'heal' ? 'heal' : sk.fx === 'holy' ? 'holy' : sk.fx === 'acid' ? 'acid' : 'buff');
    await this.wait(260);
    a.setPose('cast1');
    this.fx.rune(new THREE.Vector3(a.home.x, 0.06, a.home.z), { color: 0xffe08a, size: 3.0, life: 0.8 });
    await this.wait(300);

    /* ワイルドカードなど特殊処理 */
    if (sk.special === 'wildcard') { await this._wildcard(member); return; }

    for (const t of targets) {
      const isBoss = t.isBoss;
      if (sk.power > 0 && isBoss) {
        await this._hitTargets(member, sk, [t], { hitIndex: 0, hits: 1, isUlt });
      }
      for (const e of sk.effects) await this._applyEffect(member, t, e, 1, isUlt);
      if (!isBoss) {
        const healing = sk.effects.some((e) => e.type === 'heal' || e.type === 'healFlat');
        if (healing) this.fx.healFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
        else this.fx.buffFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
      } else {
        this.fx.debuffFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
      }
      await this.wait(90);
    }
    this.say(`${member.name} の ${sk.name}！`);
    await this.wait(420);
  }

  /* ---------------- 必殺技の導入カット ---------------- */

  async _ultIntro(member, sk) {
    this.audio.play('ultCharge');
    this.clock.timeScale = 0.55;
    this.stage.rig.focus(this.homePoint(member), { dist: 8.5, height: 0.7, fov: 24, side: 1, speed: 6 });
    this.fx.banner(sk.name, `${member.name} の必殺技`, 'ult', 1500);
    this.fx.pillar(new THREE.Vector3(member.actor.home.x, 0, member.actor.home.z), { color: member.job.color, width: 3.0, height: 12, life: 0.7 });
    this.fx.flash('#ffffff', 0.42, 0.35);
    this.stage.rig.shake(0.18, 0.5);
    await this.wait(520);
    this.clock.timeScale = 1;
    this.stage.rig.reset(5);
  }

  /* ================= ダメージ処理 ================= */

  /**
   * 対象群にヒット処理を適用する（味方 → ボス、または味方 → 味方の攻撃系）
   */
  async _hitTargets(member, sk, targets, info) {
    const el = this._resolveRandomElement(sk);
    for (const t of targets) {
      if (!t) continue;
      const res = this._computePartyHit(member, t, sk, el, info);
      await this._playHit(member, t, sk, el, res, info);
      if (t.isBoss) {
        this.totalDamage += res.damage;
        member.stat.damageDealt += res.damage;
        this.boss.memory.damageThreat[member.slot] += res.damage;
      }
      /* 効果の付与（最終ヒット時のみ） */
      if (info.hitIndex === info.hits - 1) {
        for (const e of sk.effects) await this._applyEffect(member, t, e, 1, info.isUlt);
        if (sk.special === 'randomDebuff2') await this._randomDebuffs(member, t, 2);
      }
      if (t.isBoss) await this._checkPhase();
      if (t.hp <= 0) await this._onDown(t);
    }
  }

  _resolveRandomElement(sk) {
    if (sk.element !== 'random') return sk.element;
    const el = this.rng.pick(ELEMENT_KEYS);
    sk._rolled = el;
    this.combo.lastElement = el;
    return el;
  }

  /** 味方 → 対象 のダメージ計算 */
  _computePartyHit(member, target, sk, element, info) {
    if (!sk.power) return { damage: 0, crit: false, weak: false, resist: false, absorbed: 0, none: true };

    const em = target.isBoss ? target.elementMult(element) : { mult: 1, weak: false, resist: false, revealed: false };

    /* クリティカル */
    let critRate = CONST.BASE_CRIT + (sk.crit || 0);
    if (member.job.passive.id === 'hawk_eye') critRate += 0.12;
    const crit = this.rng.chance(clamp(critRate, 0, 0.85));

    /* パッシブによる補正 */
    let extra = 1;
    if (member.job.passive.id === 'combo_edge' && this.combo.count >= 2) extra *= 1.15;
    if (member.job.passive.id === 'last_stand' && member.hpRatio <= 0.5) extra *= 1.3;
    if (member.job.passive.id === 'first_strike' && member.firstOfRound) extra *= 1.2;
    if (member.job.passive.id === 'hawk_eye' && em.weak) extra *= 1.2;
    if (member.job.passive.id === 'mana_flow' && em.weak) { extra *= 1.15; member.restoreMp(10); }

    /* 道化師の気まぐれ */
    let whim = 0;
    if (member.job.passive.id === 'whimsy' && info.hitIndex === 0) {
      const r = this.rng.next();
      if (r < 0.2) { extra *= 2; whim = 1; }
      else if (r < 0.3) { extra *= 0.5; whim = -1; }
    }

    /* 大博打（必殺技のばらつき） */
    if (sk.special === 'roulette') extra *= this.rng.range(0.45, 1.9);

    if (target.isBoss) extra *= target.brokenDamageMult;

    const damage = computeDamage(member.atk, target.def, sk.power, {
      pierceDef: sk.pierceDef,
      element: em.mult,
      combo: this._comboMult(),
      crit: crit ? CONST.CRIT_MULT : 1,
      taken: target.damageTakenMul,
      reduction: target.damageReduction,
      extra,
      variance: 1 + (this.rng.next() * 2 - 1) * CONST.VARIANCE,
    });

    return { damage, crit, weak: em.weak, resist: em.resist, revealed: em.revealed, whim, element };
  }

  /** ヒットの実行と演出 */
  async _playHit(member, target, sk, element, res, info) {
    const pos = this.point(target).clone();
    pos.x += (Math.random() - 0.5) * (target.isBoss ? 1.8 : 0.5);
    pos.y += (Math.random() - 0.5) * (target.isBoss ? 1.6 : 0.4);

    if (res.none) return;

    /* 属性エフェクト */
    const scale = info.isUlt ? 1.9 : 1;
    this.fx.elementHit(pos, element, scale);
    if (res.crit) this.fx.critFlare(pos);

    /* 音 */
    if (info.isUlt) this.audio.play('ultHit');
    else if (res.crit) this.audio.play('crit');
    else if (res.weak) this.audio.play('weak');
    else this.audio.play(ELEMENTS[element] && ELEMENTS[element].physical ? (element === 'slash' ? 'slash' : element === 'pierce' ? 'pierce' : 'blunt') : element === 'none' ? 'hit' : element);
    if (target.isBoss) this.audio.play('bossHit');

    /* ヒットストップ・画面揺れ */
    const power = clamp(res.damage / 900, 0.25, 2.2) * (info.isUlt ? 1.6 : 1);
    this.clock.freeze((res.crit ? CONST.T.hitstopCrit : CONST.T.hitstop) * (info.isUlt ? 1.5 : 1));
    this.stage.rig.shake(0.14 * power + (res.crit ? 0.12 : 0), 0.24 + power * 0.08);
    if (res.crit || info.isUlt) this.fx.flash('#ffffff', info.isUlt ? 0.4 : 0.22, 0.2);

    /* ダメージ適用 */
    const applied = target.applyDamage(res.damage);
    target.actor.flash(res.crit ? 0xffffff : 0xff8080, 1);
    target.actor.hop(target.isBoss ? 0.12 : 0.28, 0.24);
    target.actor.offset.x += (target.isBoss ? 0.22 : 0.4) * Math.sign(target.actor.home.x - member.actor.home.x || 1);
    this._recoil(target);
    if (!target.isBoss) target.actor.setPose('hurt');

    /* 数字表示 */
    const kind = res.crit ? 'crit' : res.weak ? 'weak' : res.resist ? 'resist' : 'damage';
    const label = res.damage.toLocaleString('en-US');
    this.fx.number(pos, label, kind);
    if (res.crit) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.1, 0)), 'CRITICAL!', 'crit');
    else if (res.weak) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.0, 0)), 'WEAK!', 'weak');
    else if (res.resist) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.0, 0)), 'RESIST', 'resist');
    if (applied.absorbed > 0) this.fx.number(pos.clone().add(new THREE.Vector3(0, -0.8, 0)), `BARRIER -${applied.absorbed}`, 'guard');
    if (res.whim === 1) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.8, 0)), 'LUCKY!', 'weak');
    if (res.whim === -1) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.8, 0)), 'MISFIRE', 'resist');

    /* 弱点の露呈 */
    if (res.revealed) {
      this.fx.banner('WEAK POINT!', `${ELEMENTS[element].name} が弱点だ！`, 'weak', 1400);
      this.say(`${ELEMENTS[element].name} が弱点だと分かった！`, 'good');
    }

    /* ブレイク値 */
    if (target.isBoss) {
      const gain = sk.power * (sk.breakRate || 1) * CONST.BREAK_GAIN_SCALE * (res.weak ? CONST.BREAK_WEAK_MULT : 1) * (info.isUlt ? 1.3 : 1);
      const broke = target.addBreak(gain);
      const adapted = target.noteElementHit(element);
      if (adapted && info.hitIndex === info.hits - 1) {
        this.say(`ヴァルガロスは ${ELEMENTS[adapted].name} 属性に慣れてきた…！`, 'warn');
        this.fx.number(this.point(target).clone().add(new THREE.Vector3(0, 2.4, 0)), `ADAPT ${ELEMENTS[adapted].name}`, 'resist');
      }
      if (broke) await this._onBreak();
    }

    /* ゲージ */
    member.addLb(CONST.LB_ON_DEAL, this.boss.rule.lbMul || 1);

    this.sync();
    await this.wait(60);
    if (!target.isBoss && target.alive) target.actor.setLoop(['idle0', 'idle1'], 0.5);
  }

  /** ノックバックを元に戻す小さなトゥイーン */
  _recoil(target) {
    const a = target.actor;
    const start = a.offset.x;
    this._tween(280, (t) => { a.offset.x = start * (1 - easeOutCubic(t)); }).then(() => { a.offset.x = 0; });
  }

  /* ================= 効果の適用 ================= */

  async _applyEffect(source, target, e, boost = 1, isUlt = false) {
    if (!target) return;
    const statusMul = source.isBoss ? (this.boss.trait.statusMul || 1) : 1;

    switch (e.type) {
      case 'status': {
        if (e.chance !== undefined && !this.rng.chance(clamp(e.chance * statusMul, 0, 1))) return;
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) {
          if (!t.alive) continue;
          t.addStatus({ status: e.status, mul: (e.mul || 0) * boost, value: (e.value || 0) * boost, ratio: e.ratio || 0, turns: e.turns || 3 });
          const def = STATUS[e.status];
          const good = def && (def.kind === 'buff' || def.kind === 'shield');
          this.fx.number(this.point(t), `${def ? def.short : e.status}`, good ? 'status' : 'resist');
          if (good) this.fx.buffFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
          else this.fx.debuffFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
        }
        this.audio.play(STATUS[e.status] && STATUS[e.status].kind === 'buff' ? 'buff' : 'debuff');
        break;
      }
      case 'heal': {
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) {
          if (!t.alive) continue;
          const amount = source.atk * (e.power / 100) * 0.9 * boost;
          const healed = t.heal(amount);
          source.stat.healDone += healed;
          if (!source.isBoss) this.boss.memory.healThreat[source.slot] += healed;
          this.fx.number(this.point(t), `+${healed}`, 'heal');
          this.fx.healFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
        }
        this.audio.play('heal');
        break;
      }
      case 'healFlat': {
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) {
          if (!t.alive) continue;
          const healed = t.heal(e.value * boost);
          source.stat.healDone += healed;
          if (!source.isBoss) this.boss.memory.healThreat[source.slot] += healed;
          this.fx.number(this.point(t), `+${healed}`, 'heal');
          this.fx.healFx(new THREE.Vector3(t.actor.home.x, 0.1, t.actor.home.z));
        }
        this.audio.play('heal');
        break;
      }
      case 'mp': {
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) {
          if (!t.alive) continue;
          const got = t.restoreMp(e.value >= 9999 ? t.maxMp : e.value * boost * (this.boss.rule.mpMul || 1));
          if (got > 0) this.fx.number(this.point(t), `MP+${got}`, 'mp');
        }
        break;
      }
      case 'lb': {
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) { if (t.alive) t.addLb(e.value * boost); }
        break;
      }
      case 'cleanse': {
        const list = this._effectTargets(source, target, e.to);
        for (const t of list) {
          const removed = t.cleanse();
          if (removed.length) this.fx.number(this.point(t), 'CURE', 'status');
        }
        break;
      }
      case 'dispel': {
        const removed = target.dispelOne();
        if (removed) {
          this.fx.number(this.point(target), 'DISPEL', 'status');
          this.say(`${target.name} の強化を打ち消した！`, 'good');
        }
        break;
      }
      case 'dispelAlly': {
        for (const p of this.alivePartyMembers) {
          const removed = p.purgeBuffs();
          if (removed.length) this.fx.number(this.point(p), 'DISPEL', 'resist');
        }
        break;
      }
      case 'selfHpCost': {
        const cost = Math.max(1, Math.round(source.maxHp * e.ratio));
        source.hp = Math.max(1, source.hp - cost);
        this.fx.number(this.point(source), String(cost), 'damage');
        break;
      }
      case 'revive': {
        if (target && !target.alive) {
          const hp = target.revive(e.ratio * boost);
          target.actor.setLoop(['idle0', 'idle1'], 0.5);
          target.actor.setAlpha(1);
          target.actor.tiltZ = 0;
          this.audio.play('revive');
          this.fx.healFx(new THREE.Vector3(target.actor.home.x, 0.1, target.actor.home.z));
          this.fx.pillar(new THREE.Vector3(target.actor.home.x, 0, target.actor.home.z), { color: 0xfff3c4, width: 2.0, height: 9, life: 0.7 });
          this.fx.number(this.point(target), `REVIVE +${hp}`, 'heal');
          this.say(`${target.name} が復活した！`, 'good');
        }
        break;
      }
      case 'reveal': {
        const w = this.boss.revealHiddenWeakness();
        if (w) {
          this.fx.banner('WEAK POINT!', `${ELEMENTS[w].name} が弱点だ！`, 'weak', 1500);
          this.say(`看破！ ${ELEMENTS[w].name} が弱点だ！`, 'good');
        } else {
          this.say('弱点はもう全て分かっている', 'info');
        }
        break;
      }
      default:
        break;
    }
    this.sync();
  }

  _effectTargets(source, target, to) {
    switch (to) {
      case 'self': return [source];
      case 'allAllies': return source.isBoss ? this.alivePartyMembers : this.alivePartyMembers;
      case 'target':
      default: return [target];
    }
  }

  /** 混沌の笑い：ランダムな弱体を n 個 */
  async _randomDebuffs(member, target, n) {
    const pool = ['atkDown', 'defDown', 'spdDown', 'mark'];
    const picks = this.rng.sample(pool, n);
    for (const id of picks) {
      target.addStatus({ status: id, mul: id === 'mark' ? 0.25 : 0.22, turns: 3 });
      this.fx.number(this.point(target), STATUS[id].short, 'resist');
    }
    this.fx.debuffFx(new THREE.Vector3(target.actor.home.x, 0.1, target.actor.home.z));
    this.audio.play('debuff');
  }

  /** ワイルドカード（道化師） */
  async _wildcard(member) {
    const roll = this.rng.int(0, 3);
    const bossPos = new THREE.Vector3(this.boss.actor.home.x, 0.1, this.boss.actor.home.z);
    if (roll === 0) {
      for (const p of this.alivePartyMembers) {
        const h = p.heal(p.maxHp * 0.35);
        this.fx.number(this.point(p), `+${h}`, 'heal');
        this.fx.healFx(new THREE.Vector3(p.actor.home.x, 0.1, p.actor.home.z));
      }
      this.fx.banner('WILD: 大回復！', '', 'good', 1200);
      this.audio.play('heal');
    } else if (roll === 1) {
      for (const p of this.alivePartyMembers) {
        p.addStatus({ status: 'atkUp', mul: 0.3, turns: 3 });
        p.addStatus({ status: 'defUp', mul: 0.3, turns: 3 });
        this.fx.buffFx(new THREE.Vector3(p.actor.home.x, 0.1, p.actor.home.z));
      }
      this.fx.banner('WILD: 全体強化！', '', 'good', 1200);
      this.audio.play('buff');
    } else if (roll === 2) {
      const dmg = computeDamage(member.atk, this.boss.def, 240, {
        element: this.boss.elementMult('dark').mult, combo: this._comboMult(),
        extra: this.boss.brokenDamageMult, variance: 1 + (this.rng.next() * 2 - 1) * CONST.VARIANCE,
      });
      this.boss.applyDamage(dmg);
      this.totalDamage += dmg;
      member.stat.damageDealt += dmg;
      this.fx.elementHit(this.point(this.boss).clone(), 'dark', 1.6);
      this.fx.number(this.point(this.boss), dmg.toLocaleString('en-US'), 'crit');
      this.fx.banner('WILD: 特大ダメージ！', '', 'good', 1200);
      this.stage.rig.shake(0.35, 0.4);
      this.clock.freeze(120);
      this.audio.play('ultHit');
      this.boss.addBreak(180);
      await this._checkPhase();
      if (this.boss.hp <= 0) await this._onDown(this.boss);
    } else {
      for (const p of this.alivePartyMembers) p.addLb(45);
      this.fx.banner('WILD: 全員のゲージ上昇！', '', 'good', 1200);
      this.audio.play('linkBurst');
    }
    this.fx.shockwave(bossPos, { color: 0xff6f9c, size: 0.5, max: 8, life: 0.6 });
    await this.wait(700);
    this.sync();
  }

  /* ================= コンボ（パーティ連携） ================= */

  _comboMult() {
    return clamp(1 + this.combo.bonus, 1, CONST.COMBO_MULT_MAX);
  }

  _addCombo(element, offensive) {
    const c = this.combo;
    c.count += 1;
    if (c.count > 1) {
      if (!offensive) c.bonus += CONST.COMBO_SUPPORT;
      else if (element && element !== 'none' && element !== c.lastElement) c.bonus += CONST.COMBO_NEW_ELEM;
      else c.bonus += CONST.COMBO_SAME_ELEM;
      if (offensive && element && this.boss.knownWeaknesses.includes(element)) c.bonus += CONST.COMBO_WEAK_BONUS;
    }
    if (offensive && element) c.lastElement = element;
    c.max = Math.max(c.max, c.count);
    if (c.count >= 2) {
      this.audio.play('combo', { n: c.count });
      for (const p of this.alivePartyMembers) p.addLb(CONST.LB_ON_LINK, this.boss.rule.lbMul || 1);
    }
    this.ui.showCombo(c.count, this._comboMult(), this._nextLinkAt());
  }

  /** 次の連携バーストまでの段数 */
  _nextLinkAt() {
    return CONST.LINK_BURST_AT.find((n) => n > this.combo.count) || null;
  }

  /** 連携が途切れる（防御・戦闘不能） */
  _breakCombo(reason) {
    if (this.combo.count >= 3) {
      this.fx.banner('CHAIN BREAK', `${reason}で連携 ×${this.combo.count} が途切れた`, 'warn', 1200);
      this.audio.play('uiDeny');
    }
    this.combo.count = 0;
    this.combo.bonus = 0;
    this.combo.lastElement = null;
    this.ui.showCombo(0, 1, this._nextLinkAt());
  }

  /** 連携が一定段数に達したときのパーティ総攻撃 */
  async _maybeLinkBurst() {
    const idx = CONST.LINK_BURST_AT.indexOf(this.combo.count);
    if (idx < 0 || !this.boss.alive) return;

    const power = CONST.LINK_BURST_POWER[idx];
    const label = idx === 0 ? 'PARTY LINK!' : idx === 1 ? 'OVERDRIVE LINK!!' : 'MAXIMUM LINK!!!';
    this.fx.banner(label, `COMBO ×${this.combo.count}`, 'link', 1500);
    this.audio.play('linkBurst');
    this.clock.timeScale = 0.6;
    this.stage.rig.focus(this.homePoint(this.boss), { dist: 19, height: 1.4, fov: 28, side: 1, speed: 6 });
    await this.wait(320);

    const avgAtk = this.alivePartyMembers.reduce((s, p) => s + p.atk, 0) / Math.max(1, this.alivePartyMembers.length);
    let total = 0;
    for (const p of this.alivePartyMembers) {
      p.actor.setPose('attack1');
      p.actor.hop(0.5, 0.3);
      const pos = this.point(this.boss).clone().add(new THREE.Vector3((Math.random() - 0.5) * 3, (Math.random() - 0.5) * 3, 0));
      this.fx.elementHit(pos, p.job.basic.element, 1.2);
      const dmg = computeDamage(avgAtk, this.boss.def, power / this.alivePartyMembers.length, {
        combo: this._comboMult(), extra: this.boss.brokenDamageMult,
        variance: 1 + (this.rng.next() * 2 - 1) * CONST.VARIANCE,
      });
      const r = this.boss.applyDamage(dmg);
      total += r.dealt;
      p.stat.damageDealt += r.dealt;
      this.fx.number(pos, dmg.toLocaleString('en-US'), 'crit');
      this.boss.addBreak(power * 0.25);
      this.audio.play('crit');
      this.stage.rig.shake(0.22, 0.2);
      this.clock.freeze(60);
      await this.wait(120);
      p.actor.setLoop(['idle0', 'idle1'], 0.5);
    }
    this.totalDamage += total;
    this.fx.flash('#ffe6a0', 0.5, 0.4);
    this.stage.rig.shake(0.5, 0.5);
    this.clock.timeScale = 1;
    this.stage.rig.reset(4);
    this.say(`${label} 連携攻撃で ${total.toLocaleString('en-US')} ダメージ！`, 'good');
    this.sync();
    await this.wait(450);
    await this._checkPhase();
    if (this.boss.hp <= 0) await this._onDown(this.boss);
  }

  /* ================= フェーズ移行 ================= */

  /**
   * HP 割合を見てフェーズが進んだら演出を挟む。
   * ダメージが入りうる箇所からは必ずここを通す。
   */
  async _checkPhase() {
    if (!this.boss.alive) return;
    const phase = this.boss.checkPhase();
    if (!phase) return;

    const boss = this.boss;
    this.audio.play('phase');
    this.audio.play('bossRoar');
    this.clock.timeScale = 0.55;
    this.stage.setMood(phase.tint);
    this.stage.rig.focus(this.homePoint(boss), { dist: 15, height: 0.4, fov: 28, side: 1, speed: 6 });
    this.stage.rig.shake(0.55, 1.1);
    this.fx.flash(phase.id >= 4 ? '#ffe14a' : '#ff5a3c', 0.6, 0.7);
    this.fx.banner(phase.name, phase.label, phase.id >= 4 ? 'bossult' : 'boss', 2200);
    boss.actor.setPose('roar');
    boss.actor.animLoop = null;
    boss.actor.baseColor.setHex(phase.id >= 4 ? 0xffd0a0 : 0xffffff);
    this.fx.shockwave(new THREE.Vector3(boss.actor.home.x, 0.1, boss.actor.home.z), { color: phase.tint, size: 1, max: 26, life: 0.9 });
    this.fx.burst(this.point(boss), { count: 70, color: phase.tint, speed: 11, size: 1.0, life: 1.1, gravity: -3 });
    this.ui.setCharge(null);

    /* BGM もフェーズに合わせて切り替える */
    if (phase.id >= 4) this.audio.playBgm('final');
    else if (phase.id >= 2) this.audio.playBgm('enrage');

    const msg = {
      2: 'ヴァルガロスが憤怒した！ 攻撃が激しくなる！',
      3: 'ヴァルガロスが暴走を始めた！ 1ラウンドに2回行動する！',
      4: 'ヴァルガロスが本気になった！ …だが、ブレイクは通りやすくなっている！',
    }[phase.id] || '';
    if (msg) this.say(msg, 'warn');

    await this.wait(1500);
    this.clock.timeScale = 1;
    this.stage.rig.reset(3);
    if (boss.alive) boss.actor.setLoop(['idle0', 'idle1'], phase.id >= 3 ? 0.5 : 0.72);
    this.sync();
  }

  /* ================= ブレイク ================= */

  async _onBreak() {
    const boss = this.boss;
    this.audio.play('break');
    this.fx.banner('BREAK!!', '大技を阻止！ ボスは次のターン行動できない', 'break', 2200);
    this.fx.flash('#ffffff', 0.7, 0.5);
    this.clock.freeze(220);
    this.clock.timeScale = 0.45;
    this.stage.rig.shake(0.6, 0.8);
    this.stage.rig.focus(this.homePoint(boss), { dist: 18, height: 1.0, fov: 27, side: 1, speed: 7 });
    boss.actor.setPose('broken');
    boss.actor.animLoop = null;
    const p = this.point(boss).clone();
    this.fx.burst(p, { count: 60, color: 0xffe6a0, speed: 12, size: 0.8, life: 0.9, gravity: -6 });
    this.fx.shockwave(new THREE.Vector3(boss.actor.home.x, 0.1, boss.actor.home.z), { color: 0xffe6a0, size: 1, max: 16, life: 0.8 });
    this.say('BREAK！ ヴァルガロスの体勢が崩れた！ 被ダメージ大幅アップ！', 'good');
    await this.wait(900);
    this.clock.timeScale = 1;
    this.stage.rig.reset(3);
    this.sync();
  }

  /* ================= ボスのターン ================= */

  async _bossTurn() {
    const boss = this.boss;
    this.ui.setActiveMember(null);
    this.ui.setBossTurn(true);

    if (boss.broken) {
      this.fx.banner('BOSS STUNNED', 'ブレイク中！ 行動できない', 'break', 1400);
      this.say('ヴァルガロスは体勢を立て直せない！', 'good');
      boss.actor.setPose('broken');
      await this.wait(900);
      boss.actor.setLoop(['idle0', 'idle1'], 0.72);
      this.ui.setBossTurn(false);
      return;
    }

    this.fx.banner('BOSS TURN', '', 'boss', 900);
    await this.wait(480);

    const actions = boss.actionsPerRound;
    for (let i = 0; i < actions; i++) {
      if (!this.running || this.alivePartyMembers.length === 0 || boss.hp <= 0) break;

      /* 溜めていた大技があれば最優先で発動 */
      if (boss.charge && boss.charge.ready) {
        const c = boss.charge.action;
        boss.charge = null;
        boss.memory.lastChargeRound = this.round;
        await this._bossExecute(c, this._chargeTargets(c), true);
        continue;
      }

      const decision = decideBossAction(boss, this.party, this._ctx());
      if (!decision) break;

      if (decision.kind === 'charge') {
        await this._bossStartCharge(decision.action);
      } else {
        await this._bossExecute(decision.action, decision.targets, false);
        boss.memory.lastActionId = decision.action.id;
        if (decision.action.target === 'all') boss.memory.lastAoeRound = this.round;
        if (decision.targets.length === 1 && !decision.targets[0].isBoss) {
          const slot = decision.targets[0].slot;
          boss.memory.focusStreak = slot === boss.memory.lastTargetSlot ? boss.memory.focusStreak + 1 : 0;
          boss.memory.lastTargetSlot = slot;
        }
      }
      if (i < actions - 1) await this.wait(420);
    }

    /* 特性「疾風の翼」：稀に追撃 */
    if (boss.trait.preempt && this.rng.chance(boss.trait.preempt) && this.alivePartyMembers.length && boss.hp > 0) {
      this.say('疾風の翼！ ヴァルガロスがもう一度動いた！', 'warn');
      const extra = decideBossAction(boss, this.party, this._ctx());
      if (extra && extra.kind === 'action') await this._bossExecute(extra.action, extra.targets, false);
    }

    /* 防御の連発を記録（AI の学習用） */
    const guarded = this.party.filter((p) => p.guarding).length;
    boss.memory.guardStreak = guarded >= 2 ? boss.memory.guardStreak + 1 : 0;

    /* 回復役の特定 */
    let best = -1, bestSlot = -1;
    boss.memory.healThreat.forEach((v, i) => { if (v > best) { best = v; bestSlot = i; } });
    if (best > 0) boss.memory.healerSlot = bestSlot;

    this.ui.setBossTurn(false);
    await this.wait(220);
  }

  /** 大技の予兆を開始 */
  async _bossStartCharge(action) {
    const boss = this.boss;
    boss.charge = { action, ready: false };
    boss.memory.chargeCount = (boss.memory.chargeCount || 0) + 1;

    this.audio.play('warning');
    this.audio.play('bossCharge');
    boss.actor.setPose('charge');
    boss.actor.animLoop = null;
    this.stage.rig.focus(this.homePoint(boss), { dist: 17, height: 0.8, fov: 27, side: 1, speed: 5 });
    this.stage.rig.shake(0.14, 1.0);
    this.fx.banner('⚠ WARNING ⚠', `次のターン『${action.name}』<br>${action.warn}`, 'warning', 2600);
    this.fx.rune(new THREE.Vector3(boss.actor.home.x, 0.08, boss.actor.home.z), { color: 0xff3050, size: 9, life: 1.4 });
    this.fx.column(this.point(boss).clone().setY(0.5), { count: 40, color: 0xff3050, radius: 2.4, height: 6, life: 1.2, size: 0.7 });
    this.say(`⚠ ヴァルガロスが『${action.name}』を溜め始めた！ ${action.warn}`, 'warn');
    this.ui.setCharge(action);
    await this.wait(1500);
    boss.actor.setLoop(['idle0', 'idle1'], 0.72);
    this.stage.rig.reset(3);
    this.sync();
  }

  _chargeTargets(c) {
    const alive = this.alivePartyMembers;
    if (c.target === 'all') return alive.slice();
    if (c.target === 'lowest') return [alive.slice().sort((a, b) => a.hpRatio - b.hpRatio)[0]].filter(Boolean);
    return [this.rng.pick(alive)].filter(Boolean);
  }

  /** ボスの攻撃実行 */
  async _bossExecute(action, targets, isCharge) {
    const boss = this.boss;
    if (!targets.length) return;
    this.ui.setCharge(null);

    const isAoe = action.target === 'all';
    this.say(`ヴァルガロス の ${action.name}！`, 'boss');

    /* --- 予備動作 --- */
    if (isCharge) {
      this.clock.timeScale = 0.6;
      this.stage.rig.focus(this.homePoint(boss), { dist: 13, height: -0.4, fov: 26, side: 1, speed: 6 });
      this.fx.banner(action.name, '', 'bossult', 1600);
      this.audio.play('bossRoar');
      boss.actor.setPose('roar');
      this.fx.flash('#ff3050', 0.45, 0.5);
      await this.wait(700);
      this.clock.timeScale = 1;
      this.stage.rig.reset(4);
    } else {
      boss.actor.setPose('attack0');
      this.audio.play('bossCharge');
      await this.wait(300);
    }

    boss.actor.setPose(isAoe || isCharge ? 'roar' : 'attack1');
    boss.actor.hop(0.2, 0.3);

    if (isAoe || isCharge) {
      this.audio.play('bossRoar');
      this.fx.shockwave(new THREE.Vector3(boss.actor.home.x, 0.1, boss.actor.home.z), {
        color: isCharge ? 0xff3050 : 0xff8a4c, size: 1, max: isCharge ? 26 : 18, life: 0.7,
      });
      this.stage.rig.shake(isCharge ? 0.75 : 0.4, isCharge ? 0.9 : 0.5);
      this.fx.flash(isCharge ? '#ff5a3c' : '#ffb060', isCharge ? 0.55 : 0.3, 0.4);
      await this.wait(260);
    } else {
      this.stage.rig.shake(0.18, 0.25);
      await this.wait(160);
    }

    /* --- 各対象へダメージ --- */
    const hits = action.hits || 1;
    let drained = 0;
    for (let h = 0; h < hits; h++) {
      for (const t0 of targets) {
        let t = t0;
        if (!t || !t.alive) continue;

        /* 騎士の「かばう」 */
        if (!isAoe && t.hpRatio <= 0.3) {
          const knight = this.party.find((p) => p.alive && p.job.passive.id === 'guardian' && !p.coverUsed && p !== t);
          if (knight) {
            knight.coverUsed = true;
            this.say(`${knight.name} が ${t.name} をかばった！`, 'good');
            this.fx.number(this.point(knight), 'COVER!', 'status');
            knight.actor.setPose('guard');
            t = knight;
          }
        }

        const res = this._computeBossHit(action, t, isCharge);
        const pos = this.point(t).clone();
        this.fx.elementHit(pos, action.element, isCharge ? 1.5 : 1);
        this.audio.play(res.crit ? 'crit' : 'hit');
        this.clock.freeze(isCharge ? 120 : 70);

        const applied = t.applyDamage(res.damage);
        drained += applied.dealt;
        t.actor.flash(0xff5050, 1);
        t.actor.hop(0.22, 0.24);
        t.actor.setPose(t.guarding ? 'guard' : 'hurt');
        t.actor.offset.x += 0.35;
        this._recoil(t);
        t.addLb(CONST.LB_ON_TAKE, this.boss.rule.lbMul || 1);

        this.fx.number(pos, res.damage.toLocaleString('en-US'), res.crit ? 'boss' : 'boss');
        if (t.guarding) this.fx.number(pos.clone().add(new THREE.Vector3(0, 1.0, 0)), 'GUARD', 'guard');
        if (applied.absorbed > 0) this.fx.number(pos.clone().add(new THREE.Vector3(0, -0.8, 0)), `BARRIER -${applied.absorbed}`, 'guard');

        if (action.effects && h === hits - 1) {
          for (const e of action.effects) await this._applyEffect(boss, t, e, 1);
        }
        if (applied.died) await this._onDown(t);
      }
      if (h < hits - 1) await this.wait(220);
    }

    /* 生命喰らい：吸収 */
    if (action.drain && drained > 0) {
      const heal = boss.heal(drained * action.drain);
      this.fx.number(this.point(boss), `+${heal}`, 'heal');
      this.fx.healFx(this.point(boss).clone().setY(1));
    }
    /* 自身の弱体解除 */
    if (action.selfCleanse) {
      const removed = boss.cleanse();
      if (removed.length) {
        this.fx.number(this.point(boss), 'CLEANSE', 'status');
        this.say('ヴァルガロスは弱体を振り払った！', 'warn');
      }
    }

    this.sync();
    await this.wait(isCharge ? 700 : 420);
    if (boss.alive) boss.actor.setLoop(['idle0', 'idle1'], 0.72);
    for (const p of this.alivePartyMembers) {
      if (!p.guarding) p.actor.setLoop(['idle0', 'idle1'], 0.5);
    }
  }

  _computeBossHit(action, target, isCharge) {
    const boss = this.boss;
    const crit = this.rng.chance(0.06);
    const variance = 1 + (this.rng.next() * 2 - 1) * CONST.VARIANCE;
    const damage = computeDamage(boss.atk, target.def, action.power, {
      element: 1,
      crit: crit ? 1.5 : 1,
      guard: target.guarding ? CONST.GUARD_MULT : 1,
      taken: target.damageTakenMul,
      reduction: target.damageReduction,
      variance,
    });
    return { damage, crit };
  }

  /* ================= 戦闘不能 / 決着 ================= */

  async _onDown(c) {
    if (c.isBoss) {
      c.actor.setPose('hurt');
      return;
    }
    this.audio.play('down');
    c.actor.setPose('down');
    c.actor.animLoop = null;
    c.actor.setAlpha(0.75);
    c.statuses.length = 0;
    c.guarding = false;
    this.fx.number(this.point(c), 'DOWN', 'resist');
    this.fx.burst(this.point(c), { count: 18, color: 0x8899bb, speed: 3, size: 0.5, life: 0.7 });
    this.say(`${c.name} は倒れた…`, 'warn');
    for (const p of this.alivePartyMembers) p.addLb(CONST.LB_ON_ALLY_DOWN, this.boss.rule.lbMul || 1);
    this._breakCombo('戦闘不能');
    this.sync();
    await this.wait(420);
  }

  async _victory() {
    const boss = this.boss;
    this.running = false;
    this.audio.stopBgm(0.5);
    this.clock.timeScale = 0.5;
    this.stage.rig.focus(this.homePoint(boss), { dist: 19, height: 1.2, fov: 28, side: 1, speed: 4 });
    boss.actor.setPose('hurt');
    boss.actor.animLoop = null;

    for (let i = 0; i < 7; i++) {
      const p = this.point(boss).clone().add(new THREE.Vector3((Math.random() - 0.5) * 5, (Math.random() - 0.5) * 5, 0));
      this.fx.elementHit(p, 'fire', 1.4);
      this.fx.flash('#ffffff', 0.3, 0.2);
      this.stage.rig.shake(0.3, 0.25);
      this.audio.play('ultHit');
      await this.wait(180);
    }
    this.clock.timeScale = 1;
    this.fx.flash('#ffffff', 0.95, 0.9);
    this.audio.play('break');
    this.stage.rig.shake(0.8, 1.0);
    this.fx.burst(this.point(boss), { count: 120, color: 0xffd0a0, speed: 14, size: 1.1, life: 1.4, gravity: -4 });
    await this.wait(520);
    boss.actor.setPose('dead');
    boss.actor.setAlpha(0.85);
    this.fx.banner('VICTORY!', 'ヴァルガロスを討ち果たした！', 'victory', 2600);
    this.audio.playBgm('victory');
    for (const p of this.alivePartyMembers) p.actor.setLoop(['win0', 'win1'], 0.34);
    this.stage.rig.reset(1.6);
    this.say('ヴァルガロスを討伐した！', 'good');
    await this.wait(2600);
  }

  async _defeat() {
    this.running = false;
    this.audio.stopBgm(0.4);
    this.stage.rig.focus(this.homePoint(this.boss), { dist: 16, height: 1.6, fov: 30, side: 1, speed: 2 });
    this.boss.actor.setPose('roar');
    this.audio.play('bossRoar');
    this.fx.flash('#300010', 0.75, 1.4);
    this.fx.banner('DEFEAT...', 'パーティは全滅した', 'defeat', 2600);
    this.audio.playBgm('defeat');
    this.say('パーティは全滅した…', 'warn');
    await this.wait(2400);
  }

  /* ================= 小さなトゥイーン ================= */

  /**
   * ゲーム内クロック基準で 0→1 を補間する。
   * ヒットストップ中は自動的に止まるので、演出の同期が崩れない。
   */
  _tween(ms, fn) {
    const dur = Math.max(0.001, ms / (this.settings.speed || 1) / 1000);
    return new Promise((resolve) => {
      this._tweens.push({ start: this.clock.time, dur, fn, resolve });
    });
  }

  /** main のループから毎フレーム呼ぶ */
  tickTweens() {
    const list = this._tweens;
    for (let i = list.length - 1; i >= 0; i--) {
      const tw = list[i];
      const t = clamp((this.clock.time - tw.start) / tw.dur, 0, 1);
      tw.fn(t);
      if (t >= 1) { list.splice(i, 1); tw.resolve(); }
    }
  }

  /** 中断時に走っているトゥイーンを畳む */
  flushTweens() {
    const list = this._tweens.splice(0, this._tweens.length);
    for (const tw of list) { tw.fn(1); tw.resolve(); }
  }
}
