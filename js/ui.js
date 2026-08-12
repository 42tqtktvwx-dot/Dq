/**
 * ui.js — 戦闘 UI（ゲーム機の画面を意識した大きなタッチ UI）
 *
 * 情報の優先順位:
 *   1. ボスの HP / フェーズ / ブレイク / 予兆   … 一番上に大きく
 *   2. 味方 4 人の HP / MP / 必殺ゲージ / 状態  … 一番下に横並び
 *   3. 行動順・ラウンド                        … 端にコンパクトに
 *   4. コマンド                                … 親指が届く下部に巨大ボタン
 */

import * as THREE from '../vendor/three.module.js';
import { ELEMENTS, STATUS, CONST } from './data.js';
import { bindTap, ActorPicker } from './input.js';
import { formatNumber } from './util.js';

const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};

export class UI {
  constructor({ stage, audio }) {
    this.stage = stage;
    this.audio = audio;
    this.picker = new ActorPicker(stage);

    this.root = document.getElementById('battle-ui');
    this.bossPanel = document.getElementById('boss-panel');
    this.partyBar = document.getElementById('party-bar');
    this.cmdPanel = document.getElementById('command-panel');
    this.subPanel = document.getElementById('sub-panel');
    this.turnOrderEl = document.getElementById('turn-order');
    this.roundEl = document.getElementById('round-badge');
    this.comboEl = document.getElementById('combo-display');
    this.chargeEl = document.getElementById('charge-warning');
    this.logEl = document.getElementById('log-line');
    this.promptEl = document.getElementById('turn-prompt');
    this.stageWrap = document.getElementById('stage-wrap');

    this.party = null;
    this.boss = null;
    this.cards = [];
    this._resolver = null;
    this._mode = 'idle';
    this._pendingSkill = null;
    this._pendingItem = null;
    this._activeMember = null;
    this._logTimer = null;
    this._unbinds = [];
    this._battle = null;

    this._installStageTap();
  }

  /* ================= セットアップ ================= */

  setup(party, boss, battle) {
    this.party = party;
    this.boss = boss;
    this._battle = battle;
    this._buildBossPanel();
    this._buildPartyBar();
    this._buildCommandPanel();
    this.subPanel.innerHTML = '';
    this.subPanel.classList.remove('show');
    this.comboEl.classList.remove('show');
    this.chargeEl.classList.remove('show');
    this.logEl.textContent = '';
    this.updateHud();
  }

  teardown() {
    for (const u of this._unbinds) u();
    this._unbinds.length = 0;
    this.cards.length = 0;
    this._resolver = null;
    this._mode = 'idle';
  }

  _bind(node, fn, sound = 'uiSelect') {
    this._unbinds.push(bindTap(node, fn, { sound: () => this.audio.play(sound) }));
  }

  /* ---------------- ボスパネル ---------------- */

  _buildBossPanel() {
    this.bossPanel.innerHTML = `
      <div class="boss-head">
        <div class="boss-name"></div>
        <div class="boss-phase"></div>
      </div>
      <div class="bar boss-hp"><div class="bar-fill"></div><div class="bar-ghost"></div><div class="bar-text"></div></div>
      <div class="bar boss-break"><div class="bar-fill"></div><div class="bar-text">BREAK</div></div>
      <div class="boss-tags"></div>`;
    this.bossName = this.bossPanel.querySelector('.boss-name');
    this.bossPhase = this.bossPanel.querySelector('.boss-phase');
    this.bossHpFill = this.bossPanel.querySelector('.boss-hp .bar-fill');
    this.bossHpGhost = this.bossPanel.querySelector('.boss-hp .bar-ghost');
    this.bossHpText = this.bossPanel.querySelector('.boss-hp .bar-text');
    this.bossBreakFill = this.bossPanel.querySelector('.boss-break .bar-fill');
    this.bossBreakText = this.bossPanel.querySelector('.boss-break .bar-text');
    this.bossTags = this.bossPanel.querySelector('.boss-tags');
    this.bossName.textContent = this.boss.name;
    this._ghostHp = 1;
  }

  /* ---------------- 味方カード ---------------- */

  _buildPartyBar() {
    this.partyBar.innerHTML = '';
    this.cards = this.party.map((m) => {
      const card = el('div', 'pcard');
      card.dataset.slot = String(m.slot);
      card.style.setProperty('--job-color', m.job.accent);
      card.innerHTML = `
        <div class="pcard-top">
          <span class="pc-tag"></span>
          <span class="pc-name"></span>
        </div>
        <div class="pc-job"></div>
        <div class="bar pc-hp"><div class="bar-fill"></div><div class="bar-text"></div></div>
        <div class="pc-row">
          <div class="bar pc-mp"><div class="bar-fill"></div></div>
          <div class="bar pc-lb"><div class="bar-fill"></div><div class="lb-label">LB</div></div>
        </div>
        <div class="pc-status"></div>`;
      this.partyBar.appendChild(card);
      const refs = {
        member: m, root: card,
        tag: card.querySelector('.pc-tag'),
        name: card.querySelector('.pc-name'),
        job: card.querySelector('.pc-job'),
        hpFill: card.querySelector('.pc-hp .bar-fill'),
        hpText: card.querySelector('.pc-hp .bar-text'),
        mpFill: card.querySelector('.pc-mp .bar-fill'),
        lbFill: card.querySelector('.pc-lb .bar-fill'),
        status: card.querySelector('.pc-status'),
      };
      refs.tag.textContent = m.isPlayerControlled ? `P${m.playerNo}` : 'CPU';
      refs.tag.classList.toggle('cpu', !m.isPlayerControlled);
      refs.name.textContent = m.name;
      refs.job.textContent = `${m.job.name}・${m.job.role}`;
      this._bind(card, () => this._onTargetTap(m), 'uiSelect');
      return refs;
    });
  }

  /* ---------------- コマンドパネル ---------------- */

  _buildCommandPanel() {
    this.cmdPanel.innerHTML = '';
    const defs = [
      { id: 'attack', label: 'こうげき', sub: 'MP回復', cls: 'cmd-attack' },
      { id: 'skill', label: 'スキル', sub: '3種', cls: 'cmd-skill' },
      { id: 'guard', label: 'ぼうぎょ', sub: '被害62%減', cls: 'cmd-guard' },
      { id: 'item', label: 'どうぐ', sub: '共有', cls: 'cmd-item' },
    ];
    this.cmdButtons = {};
    for (const d of defs) {
      const b = el('button', `cmd ${d.cls}`, `<span class="cmd-label">${d.label}</span><span class="cmd-sub">${d.sub}</span>`);
      b.type = 'button';
      this.cmdPanel.appendChild(b);
      this.cmdButtons[d.id] = b;
      this._bind(b, () => this._onCommand(d.id));
    }
    const ult = el('button', 'cmd cmd-ult', '<span class="cmd-label">必殺技</span><span class="cmd-sub">ゲージMAX</span>');
    ult.type = 'button';
    this.cmdPanel.appendChild(ult);
    this.cmdButtons.ult = ult;
    this._bind(ult, () => this._onCommand('ult'));
  }

  /* ================= HUD 更新 ================= */

  updateHud() {
    if (!this.boss) return;
    const b = this.boss;

    /* ボス HP */
    const r = b.hpRatio;
    this.bossHpFill.style.width = `${(r * 100).toFixed(2)}%`;
    this._ghostHp += (r - this._ghostHp) * 0.25;
    if (this._ghostHp < r) this._ghostHp = r;
    this.bossHpGhost.style.width = `${(this._ghostHp * 100).toFixed(2)}%`;
    this.bossHpText.textContent = `${formatNumber(b.hp)} / ${formatNumber(b.maxHp)}`;
    this.bossPanel.classList.toggle('danger', r <= 0.15);

    /* フェーズ */
    this.bossPhase.textContent = `${b.phase.name} — ${b.phase.label}`;
    this.bossPanel.dataset.phase = String(b.phase.id);

    /* ブレイク */
    this.bossBreakFill.style.width = `${(b.breakRatio * 100).toFixed(1)}%`;
    this.bossPanel.classList.toggle('broken', b.broken);
    this.bossBreakText.textContent = b.broken ? 'BREAK！ 被ダメージ大UP' : `BREAK ${Math.round(b.breakRatio * 100)}%`;

    /* 弱点・特性・状態 */
    const tags = [];
    b.weaknesses.forEach((w, i) => {
      if (b.weakKnown[i]) tags.push(`<span class="tag weak">弱点 ${ELEMENTS[w].name}</span>`);
      else tags.push('<span class="tag unknown">弱点 ?</span>');
    });
    tags.push(`<span class="tag resist">耐性 ${ELEMENTS[b.resist].name}</span>`);
    tags.push(`<span class="tag trait">${b.trait.name}</span>`);
    if (b.rule && b.rule.id !== 'none') tags.push(`<span class="tag rule">${b.rule.name}</span>`);
    for (const s of b.statuses) {
      const d = STATUS[s.status];
      if (!d) continue;
      tags.push(`<span class="tag ${d.kind}">${d.short}${s.turns}</span>`);
    }
    this.bossTags.innerHTML = tags.join('');

    /* 味方 */
    for (const c of this.cards) {
      const m = c.member;
      c.root.classList.toggle('down', !m.alive);
      c.root.classList.toggle('low', m.alive && m.hpRatio <= 0.3);
      c.root.classList.toggle('guarding', m.guarding);
      c.hpFill.style.width = `${(m.hpRatio * 100).toFixed(1)}%`;
      c.hpText.textContent = m.alive ? `${Math.ceil(m.hp)} / ${m.maxHp}` : '戦闘不能';
      c.mpFill.style.width = `${(m.mpRatio * 100).toFixed(1)}%`;
      c.lbFill.style.width = `${((m.lb / CONST.LB_MAX) * 100).toFixed(1)}%`;
      c.root.classList.toggle('lb-ready', m.lbReady && m.alive);
      const st = m.statuses.map((s) => {
        const d = STATUS[s.status];
        if (!d) return '';
        return `<span class="chip ${d.kind}">${d.short}<b>${s.turns}</b></span>`;
      }).join('');
      c.status.innerHTML = st;
    }
  }

  setRound(n) {
    this.roundEl.textContent = `ROUND ${n}`;
  }

  setTurnOrder(order, boss) {
    const items = order.map((m) => `<div class="to-item" data-slot="${m.slot}" style="--job-color:${m.job.accent}">
        <span class="to-tag">${m.isPlayerControlled ? 'P' + m.playerNo : 'CPU'}</span>
        <span class="to-name">${m.name}</span>
      </div>`).join('');
    this.turnOrderEl.innerHTML = `<div class="to-label">行動順</div>${items}<div class="to-item boss"><span class="to-name">${boss.shortName || 'BOSS'}</span></div>`;
  }

  setActiveMember(m, index) {
    this._activeMember = m;
    for (const c of this.cards) c.root.classList.toggle('active', !!m && c.member === m);
    const items = this.turnOrderEl.querySelectorAll('.to-item');
    items.forEach((it) => it.classList.toggle('current', !!m && it.dataset.slot === String(m.slot)));
    if (!m) this.promptEl.classList.remove('show');
  }

  showThinking(m) {
    if (!m) { this.promptEl.classList.remove('show'); return; }
    this.promptEl.innerHTML = `<span class="prompt-tag cpu">CPU</span><span class="prompt-name">${m.name}</span><span class="prompt-msg">が考えている…</span>`;
    this.promptEl.classList.add('show');
  }

  /**
   * 連携表示。連携はラウンドをまたいで続くので、消さずに出しっぱなしにする。
   * 「次の連携バーストまであと何段か」を常に見せることで、
   * 防御するか押し切るかの判断材料になる。
   */
  showCombo(count, mult, nextAt) {
    if (!count || count < 2) { this.comboEl.classList.remove('show'); return; }
    const remain = nextAt ? nextAt - count : 0;
    this.comboEl.innerHTML =
      `<div class="combo-n">COMBO <b>×${count}</b></div>`
      + `<div class="combo-mul">ダメージ ×${mult.toFixed(2)}</div>`
      + (remain > 0 ? `<div class="combo-next">連携バーストまで あと ${remain}</div>` : '');
    this.comboEl.classList.add('show');
    this.comboEl.classList.remove('pop');
    // 強制リフローで CSS アニメーションを再生し直す
    void this.comboEl.offsetWidth;
    this.comboEl.classList.add('pop');
  }

  setCharge(action) {
    if (!action) { this.chargeEl.classList.remove('show'); return; }
    this.chargeEl.innerHTML = `<span class="cw-icon">⚠</span><span class="cw-name">${action.name}</span><span class="cw-desc">${action.warn}</span>`;
    this.chargeEl.classList.add('show');
  }

  setBossTurn(on) {
    this.root.classList.toggle('boss-turn', on);
    if (on) this.hideCommands();
  }

  log(text, kind = 'info') {
    this.logEl.className = `log-line log-${kind} show`;
    this.logEl.innerHTML = text;
    if (this._logTimer) clearTimeout(this._logTimer);
    this._logTimer = setTimeout(() => this.logEl.classList.remove('show'), 3600);
  }

  /* ================= 行動入力 ================= */

  /**
   * プレイヤーの行動を待つ。
   * @returns {Promise<object>}
   */
  requestAction(member, ctx) {
    this._ctx = ctx;
    this._mode = 'command';
    this._pendingSkill = null;
    this._pendingItem = null;
    this.subPanel.classList.remove('show');
    this._showCommands(member);
    this.promptEl.innerHTML = `<span class="prompt-tag">P${member.playerNo}</span><span class="prompt-name">${member.name}</span><span class="prompt-msg">のターン</span>`;
    this.promptEl.classList.add('show');
    return new Promise((resolve) => { this._resolver = resolve; });
  }

  cancelRequest() {
    if (this._resolver) {
      const r = this._resolver;
      this._resolver = null;
      this._mode = 'idle';
      this.hideCommands();
      r({ type: 'guard' });
    }
  }

  _resolve(action) {
    if (!this._resolver) return;
    const r = this._resolver;
    this._resolver = null;
    this._mode = 'idle';
    this.promptEl.classList.remove('show');
    this.hideCommands();
    this.subPanel.classList.remove('show');
    this._clearTargeting();
    r(action);
  }

  _showCommands(member) {
    this.cmdPanel.classList.add('show');
    const b = this.cmdButtons;
    b.ult.classList.toggle('ready', member.lbReady);
    b.ult.classList.toggle('disabled', !member.lbReady);
    b.ult.querySelector('.cmd-sub').textContent = member.lbReady ? member.job.ult.name : `${Math.floor(member.lb)}%`;
    const noItems = this._ctx && this._ctx.rule && this._ctx.rule.noItems;
    const anyItem = !noItems && this._battle && this._battle.inventory.some((i) => i.count > 0);
    b.item.classList.toggle('disabled', !anyItem);
    b.item.querySelector('.cmd-sub').textContent = noItems ? '使用不可' : `残り${this._battle ? this._battle.inventory.reduce((s, i) => s + i.count, 0) : 0}`;
    b.skill.querySelector('.cmd-sub').textContent = `MP ${Math.floor(member.mp)}`;
  }

  hideCommands() {
    this.cmdPanel.classList.remove('show');
    this.subPanel.classList.remove('show');
  }

  _onCommand(id) {
    const m = this._activeMember;
    // 対象選択中はコマンドを受け付けない（誤タップで意図しない行動が確定するのを防ぐ）
    if (!m || !this._resolver || this._mode !== 'command') return;
    switch (id) {
      case 'attack':
        this._resolve({ type: 'attack' });
        break;
      case 'guard':
        this._resolve({ type: 'guard' });
        break;
      case 'ult':
        if (!m.lbReady) { this.audio.play('uiDeny'); return; }
        this._resolve({ type: 'ult', skill: m.job.ult });
        break;
      case 'skill':
        this._openSkillList(m);
        break;
      case 'item':
        this._openItemList(m);
        break;
      default:
        break;
    }
  }

  /* ---------------- スキル一覧 ---------------- */

  _openSkillList(m) {
    const rows = m.skills.map((sk) => {
      const usable = m.canUse(sk);
      const elName = sk.element && sk.element !== 'none'
        ? `<span class="s-elem" style="--ec:${(ELEMENTS[sk.element] || ELEMENTS.none).css}">${sk.element === 'random' ? '?' : ELEMENTS[sk.element].name}</span>` : '';
      const weak = sk.element && this.boss.knownWeaknesses.includes(sk.element) ? '<span class="s-weak">弱点!</span>' : '';
      return `<button type="button" class="srow ${usable ? '' : 'disabled'}" data-id="${sk.id}">
          <span class="s-main">${elName}<span class="s-name">${sk.name}</span>${weak}</span>
          <span class="s-cost">MP ${sk.mp}</span>
          <span class="s-desc">${sk.desc}</span>
        </button>`;
    }).join('');
    this._openSub('スキルを選ぶ', rows, (id) => {
      const sk = m.skills.find((s) => s.id === id);
      if (!sk) return;
      if (!m.canUse(sk)) { this.audio.play('uiDeny'); return; }
      this._chooseSkill(m, sk);
    });
  }

  _openItemList(m) {
    if (this._ctx && this._ctx.rule && this._ctx.rule.noItems) { this.audio.play('uiDeny'); return; }
    const inv = this._battle.inventory;
    const rows = inv.map((it) => `
      <button type="button" class="srow ${it.count > 0 ? '' : 'disabled'}" data-id="${it.id}">
        <span class="s-main"><span class="s-name">${it.name}</span></span>
        <span class="s-cost">×${it.count}</span>
        <span class="s-desc">${it.desc}</span>
      </button>`).join('');
    this._openSub('どうぐを選ぶ', rows, (id) => {
      const it = inv.find((i) => i.id === id);
      if (!it || it.count <= 0) { this.audio.play('uiDeny'); return; }
      this._pendingItem = it;
      this._pendingSkill = null;
      this._afterChoose(m, it.target);
    });
  }

  _openSub(title, rowsHtml, onPick) {
    this.subPanel.innerHTML = `
      <div class="sub-head"><span>${title}</span><button type="button" class="sub-back">もどる</button></div>
      <div class="sub-rows" data-scroll>${rowsHtml}</div>`;
    this.subPanel.classList.add('show');
    const back = this.subPanel.querySelector('.sub-back');
    this._bind(back, () => { this.subPanel.classList.remove('show'); }, 'uiBack');
    this.subPanel.querySelectorAll('.srow').forEach((btn) => {
      this._bind(btn, () => onPick(btn.dataset.id));
    });
  }

  _chooseSkill(m, sk) {
    this._pendingSkill = sk;
    this._pendingItem = null;
    this._afterChoose(m, sk.target);
  }

  /** 対象選択が要るかどうかを判断して、要らなければ即実行 */
  _afterChoose(m, targetType) {
    if (targetType === 'ally' || targetType === 'allyDead') {
      this._beginTargeting(targetType);
      return;
    }
    this._commitPending(targetType === 'self' ? m : this.boss);
  }

  _commitPending(target) {
    if (this._pendingItem) {
      this._resolve({ type: 'item', item: this._pendingItem, target });
    } else if (this._pendingSkill) {
      this._resolve({ type: 'skill', skill: this._pendingSkill, target });
    }
  }

  /* ---------------- 対象選択 ---------------- */

  _beginTargeting(kind) {
    this._mode = 'target';
    this._targetKind = kind;
    this.subPanel.classList.remove('show');
    const valid = this.party.filter((p) => (kind === 'allyDead' ? !p.alive : p.alive));
    if (!valid.length) { this.audio.play('uiDeny'); this._mode = 'command'; this.subPanel.classList.add('show'); return; }
    if (valid.length === 1) { this._commitPending(valid[0]); return; }
    this._validTargets = valid;
    for (const c of this.cards) c.root.classList.toggle('targetable', valid.includes(c.member));
    this.root.classList.add('targeting');
    this.cmdPanel.classList.add('locked');
    this.promptEl.innerHTML = `<span class="prompt-msg">対象をタップ（キャラクターでも下のカードでもOK）</span><button type="button" class="prompt-cancel">やめる</button>`;
    this.promptEl.classList.add('show');
    const cancel = this.promptEl.querySelector('.prompt-cancel');
    this._bind(cancel, () => {
      this._clearTargeting();
      this._mode = 'command';
      this.subPanel.classList.add('show');
      this.promptEl.innerHTML = `<span class="prompt-tag">P${this._activeMember.playerNo}</span><span class="prompt-name">${this._activeMember.name}</span><span class="prompt-msg">のターン</span>`;
    }, 'uiBack');
  }

  _clearTargeting() {
    this.root.classList.remove('targeting');
    this.cmdPanel.classList.remove('locked');
    for (const c of this.cards) c.root.classList.remove('targetable');
    this._validTargets = null;
  }

  _onTargetTap(member) {
    if (this._mode !== 'target') return;
    if (!this._validTargets || !this._validTargets.includes(member)) { this.audio.play('uiDeny'); return; }
    this._commitPending(member);
  }

  /** 3D 空間のキャラクターを直接タップして選ぶ */
  _installStageTap() {
    const wrap = this.stageWrap;
    if (!wrap) return;
    wrap.addEventListener('pointerdown', (ev) => {
      if (this._mode !== 'target' || !this._validTargets) return;
      const rect = wrap.getBoundingClientRect();
      const candidates = this._validTargets.map((m) => ({
        combatant: m,
        world: new THREE.Vector3(m.actor.home.x, m.actor.home.y + 1.2, m.actor.home.z),
        radius: 78,
      }));
      const hit = this.picker.pick(ev.clientX - rect.left, ev.clientY - rect.top, candidates);
      if (hit) {
        this.audio.play('uiSelect');
        this._commitPending(hit);
      }
    });
  }
}

