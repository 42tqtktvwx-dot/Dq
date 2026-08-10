/**
 * game.js — 画面遷移とゲーム全体の進行
 *
 * TITLE → PLAYER SELECT → CHARACTER SETUP → PARTY CONFIRM → BATTLE → RESULT
 */

import { JOBS, JOB_BY_ID, DIFFICULTIES, BOSS, ELEMENTS, rankOf } from './data.js';
import { makeDefaultSetup, applyPlayerCount, buildParty, analyseParty } from './player.js';
import { Boss } from './boss.js';
import { Battle, RESULT } from './battle.js';
import { UI } from './ui.js';
import { bindTap } from './input.js';
import { Rng, formatTime, formatNumber } from './util.js';
import * as storage from './storage.js';

const SCREENS = ['title', 'players', 'setup', 'confirm', 'battle', 'result'];

export class Game {
  constructor({ stage, effects, audio, clock }) {
    this.stage = stage;
    this.fx = effects;
    this.audio = audio;
    this.clock = clock;
    this.save = storage.load();
    this.settings = { ...this.save.settings };
    this.difficultyId = this.save.difficulty || 'normal';
    this.setup = makeDefaultSetup(1, this.save);
    this.activeSlot = 0;
    this.battle = null;
    this.ui = new UI({ stage: this.stage, audio: this.audio });
    this._unbinds = [];
    this.screen = null;
  }

  /* ================= 共通 ================= */

  tap(node, fn, sound = 'uiSelect') {
    if (!node) return;
    this._unbinds.push(bindTap(node, fn, { sound: () => this.audio.play(sound) }));
  }

  /** 画面固有のイベントを剥がす（ボタンの多重登録防止） */
  _clearBinds() {
    for (const u of this._unbinds) u();
    this._unbinds.length = 0;
  }

  show(name) {
    this.screen = name;
    for (const s of SCREENS) {
      const node = document.getElementById(`screen-${s}`);
      if (node) node.classList.toggle('active', s === name);
    }
    document.body.dataset.screen = name;
  }

  get difficulty() {
    return DIFFICULTIES.find((d) => d.id === this.difficultyId) || DIFFICULTIES[0];
  }

  isUnlocked(d) {
    if (!d.locked) return true;
    return !!this.save.unlocked[d.id];
  }

  /* ================= タイトル ================= */

  showTitle() {
    this._clearBinds();
    this.show('title');
    this.audio.playBgm('title');
    this.stage.rig.reset(1.2);

    const s = this.save.stats;
    const recEl = document.getElementById('title-records');
    recEl.innerHTML = `
      <div class="rec"><span>挑戦</span><b>${s.battles}</b></div>
      <div class="rec"><span>勝利</span><b>${s.wins}</b></div>
      <div class="rec"><span>最高スコア</span><b>${formatNumber(s.bestScore)}</b></div>
      <div class="rec"><span>最高ランク</span><b>${s.bestRank}</b></div>
      <div class="rec"><span>最速撃破</span><b>${s.bestTimeSec ? formatTime(s.bestTimeSec) : '—'}</b></div>
      <div class="rec"><span>最大連携</span><b>×${s.maxCombo}</b></div>`;

    this._renderDifficulty(document.getElementById('title-difficulty'));

    this.tap(document.getElementById('btn-start'), () => this.showPlayerSelect());
    this.tap(document.getElementById('btn-howto'), () => this.toggleHowTo(true));
    this.tap(document.getElementById('btn-settings'), () => this.toggleSettings(true));
    this.tap(document.getElementById('howto-close'), () => this.toggleHowTo(false), 'uiBack');
    this.tap(document.getElementById('settings-close'), () => this.toggleSettings(false), 'uiBack');
    this._bindSettings();
  }

  _renderDifficulty(host) {
    if (!host) return;
    host.innerHTML = DIFFICULTIES.map((d) => {
      const locked = !this.isUnlocked(d);
      return `<button type="button" class="diff ${d.id === this.difficultyId ? 'on' : ''} ${locked ? 'locked' : ''}" data-id="${d.id}">
        <span class="d-name">${d.name}${locked ? ' 🔒' : ''}</span>
        <span class="d-desc">${locked ? '勝利すると解放' : d.desc}</span>
      </button>`;
    }).join('');
    host.querySelectorAll('.diff').forEach((b) => {
      this.tap(b, () => {
        const d = DIFFICULTIES.find((x) => x.id === b.dataset.id);
        if (!this.isUnlocked(d)) { this.audio.play('uiDeny'); return; }
        this.difficultyId = d.id;
        storage.save({ difficulty: d.id });
        this._renderDifficulty(host);
      });
    });
  }

  toggleHowTo(on) {
    document.getElementById('howto').classList.toggle('show', on);
  }

  toggleSettings(on) {
    document.getElementById('settings').classList.toggle('show', on);
  }

  _bindSettings() {
    const bgm = document.getElementById('set-bgm');
    const sfx = document.getElementById('set-sfx');
    const shake = document.getElementById('set-shake');
    const speed = document.getElementById('set-speed');
    if (!bgm) return;
    bgm.value = String(Math.round(this.settings.bgm * 100));
    sfx.value = String(Math.round(this.settings.sfx * 100));
    shake.checked = !!this.settings.shake;
    speed.value = String(this.settings.speed || 1);

    const apply = () => {
      this.settings.bgm = Number(bgm.value) / 100;
      this.settings.sfx = Number(sfx.value) / 100;
      this.settings.shake = shake.checked;
      this.settings.speed = Number(speed.value);
      this.audio.setVolumes({ bgm: this.settings.bgm, sfx: this.settings.sfx });
      if (this.battle) this.battle.settings = this.settings;
      storage.save({ settings: this.settings });
    };
    bgm.oninput = apply;
    sfx.oninput = apply;
    shake.onchange = apply;
    speed.onchange = apply;

    this.tap(document.getElementById('set-reset'), () => {
      if (!window.confirm('セーブデータ（記録・解放状況）を消去しますか？')) return;
      this.save = storage.resetSave();
      this.settings = { ...this.save.settings };
      this.difficultyId = 'normal';
      this.toggleSettings(false);
      this.showTitle();
    }, 'uiBack');
  }

  /* ================= 人数選択 ================= */

  showPlayerSelect() {
    this._clearBinds();
    this.show('players');
    const host = document.getElementById('player-buttons');
    host.innerHTML = [1, 2, 3, 4].map((n) => `
      <button type="button" class="pbtn" data-n="${n}">
        <span class="pb-num">${n}</span>
        <span class="pb-label">${n === 1 ? 'PLAYER' : 'PLAYERS'}</span>
        <span class="pb-note">${n === 1 ? '残り3人はCPUが担当' : n === 4 ? '1台を4人で囲んで遊ぶ' : `残り${4 - n}人はCPU`}</span>
      </button>`).join('');
    host.querySelectorAll('.pbtn').forEach((b) => {
      this.tap(b, () => {
        const n = Number(b.dataset.n);
        this.setup = applyPlayerCount(makeDefaultSetup(n, this.save), n);
        this.activeSlot = 0;
        this.showSetup();
      });
    });
    this.tap(document.getElementById('players-back'), () => this.showTitle(), 'uiBack');
  }

  /* ================= キャラクター設定 ================= */

  showSetup() {
    this._clearBinds();
    this.show('setup');
    this._renderSetup();
    this.tap(document.getElementById('setup-back'), () => this.showPlayerSelect(), 'uiBack');
    this.tap(document.getElementById('setup-next'), () => this.showConfirm());
    this.tap(document.getElementById('setup-random'), () => {
      const rng = new Rng();
      const picks = rng.sample(JOBS.map((j) => j.id), 4);
      this.setup.slots.forEach((s, i) => { s.jobId = picks[i]; });
      this._renderSetup();
    });
  }

  _renderSetup() {
    const slotHost = document.getElementById('setup-slots');
    slotHost.innerHTML = this.setup.slots.map((s, i) => {
      const job = JOB_BY_ID[s.jobId];
      return `<button type="button" class="sslot ${i === this.activeSlot ? 'on' : ''}" data-i="${i}" style="--job-color:${job.accent}">
          <span class="ss-tag ${s.controller}">${s.controller === 'player' ? 'PLAYER' : 'CPU'}</span>
          <span class="ss-name">${escapeHtml(s.name)}</span>
          <span class="ss-job">${job.name}</span>
          <span class="ss-role">${job.role}</span>
        </button>`;
    }).join('');
    slotHost.querySelectorAll('.sslot').forEach((b) => {
      this.tap(b, () => { this.activeSlot = Number(b.dataset.i); this._renderSetup(); });
    });

    const slot = this.setup.slots[this.activeSlot];
    const job = JOB_BY_ID[slot.jobId];

    /* 名前と操作方式 */
    const nameInput = document.getElementById('setup-name');
    nameInput.value = slot.name;
    nameInput.oninput = () => {
      slot.name = nameInput.value.slice(0, 8);
      const btn = slotHost.querySelector(`.sslot[data-i="${this.activeSlot}"] .ss-name`);
      if (btn) btn.textContent = slot.name;
    };
    nameInput.onblur = () => {
      slot.name = (nameInput.value || '').trim().slice(0, 8) || `MEMBER ${this.activeSlot + 1}`;
      nameInput.value = slot.name;
      storage.rememberName(slot.name);
      this._renderSetup();
    };

    const ctrlHost = document.getElementById('setup-controller');
    ctrlHost.innerHTML = `
      <button type="button" class="ctrl ${slot.controller === 'player' ? 'on' : ''}" data-c="player">PLAYER</button>
      <button type="button" class="ctrl ${slot.controller === 'cpu' ? 'on' : ''}" data-c="cpu">CPU</button>`;
    ctrlHost.querySelectorAll('.ctrl').forEach((b) => {
      this.tap(b, () => {
        slot.controller = b.dataset.c;
        this.setup.playerCount = this.setup.slots.filter((s) => s.controller === 'player').length;
        this._renderSetup();
      });
    });

    /* 役職グリッド */
    const gridHost = document.getElementById('setup-jobs');
    gridHost.innerHTML = JOBS.map((j) => `
      <button type="button" class="jcard ${j.id === slot.jobId ? 'on' : ''}" data-id="${j.id}" style="--job-color:${j.accent}">
        <span class="j-name">${j.name}</span>
        <span class="j-role">${j.role}</span>
      </button>`).join('');
    gridHost.querySelectorAll('.jcard').forEach((b) => {
      this.tap(b, () => { slot.jobId = b.dataset.id; this._renderSetup(); });
    });

    /* 役職の詳細 */
    document.getElementById('setup-detail').innerHTML = this._jobDetailHtml(job);
  }

  _jobDetailHtml(job) {
    const bar = (label, v, max) => `<div class="stat"><span>${label}</span><i style="width:${Math.round((v / max) * 100)}%"></i><b>${v}</b></div>`;
    const skills = [job.basic, ...job.skills].map((sk) => {
      const e = sk.element && sk.element !== 'none'
        ? `<span class="s-elem" style="--ec:${(ELEMENTS[sk.element] || ELEMENTS.none).css}">${sk.element === 'random' ? '?' : ELEMENTS[sk.element].name}</span>` : '';
      return `<li>${e}<b>${sk.name}</b>${sk.mp ? `<span class="mp">MP${sk.mp}</span>` : '<span class="mp free">通常</span>'}<span class="d">${sk.desc}</span></li>`;
    }).join('');
    return `
      <div class="jd-body" style="--job-color:${job.accent}">
      <div class="jd-head">
        <span class="jd-name">${job.name}</span>
        <span class="jd-role">${job.role}</span>
      </div>
      <p class="jd-tag">${job.tagline}</p>
      <div class="jd-stats">
        ${bar('HP', job.stats.hp, 1300)}
        ${bar('ATK', job.stats.atk, 800)}
        ${bar('DEF', job.stats.def, 100)}
        ${bar('SPD', job.stats.spd, 90)}
        ${bar('MP', job.stats.mp, 140)}
      </div>
      <div class="jd-passive"><b>パッシブ / ${job.passive.name}</b><span>${job.passive.desc}</span></div>
      <ul class="jd-skills">${skills}</ul>
      <div class="jd-ult"><b>必殺技 / ${job.ult.name}</b><span>${job.ult.desc}</span></div>
      </div>`;
  }

  /* ================= パーティ確認 ================= */

  showConfirm() {
    this._clearBinds();
    this.show('confirm');
    const notes = analyseParty(this.setup);
    document.getElementById('confirm-party').innerHTML = this.setup.slots.map((s) => {
      const j = JOB_BY_ID[s.jobId];
      return `<div class="cmember" style="--job-color:${j.accent}">
        <span class="cm-tag ${s.controller}">${s.controller === 'player' ? 'PLAYER' : 'CPU'}</span>
        <span class="cm-name">${escapeHtml(s.name)}</span>
        <span class="cm-job">${j.name}</span>
        <span class="cm-role">${j.role}</span>
        <span class="cm-line">${j.tagline}</span>
        <span class="cm-ult">必殺 / ${j.ult.name}</span>
      </div>`;
    }).join('');
    document.getElementById('confirm-notes').innerHTML = notes.map((n) => `<li class="n-${n.kind}">${n.text}</li>`).join('');
    this._renderDifficulty(document.getElementById('confirm-difficulty'));

    this.tap(document.getElementById('confirm-back'), () => this.showSetup(), 'uiBack');
    this.tap(document.getElementById('confirm-fight'), () => this.startBattle());
  }

  /* ================= 戦闘 ================= */

  async startBattle() {
    this._clearBinds();
    storage.save({ lastParty: { slots: this.setup.slots.map((s) => ({ ...s })) } });
    this.save = storage.load();

    const rng = new Rng();
    const rule = rng.pick(BOSS.rules);
    const party = buildParty(this.setup);
    const boss = new Boss(rng, this.difficulty, rule);

    if (rule.bladeStorm) {
      for (const p of party) { p.extAtkMul = 1.15; p.extDefMul = 0.85; }
    }

    /* 3D アクターを生成して結びつける */
    this.stage.clearActors();
    this.fx.clear();
    party.forEach((m, i) => { m.actor = this.stage.createPartyActor(m.job, i); });
    boss.actor = this.stage.createBossActor();
    this.stage.rig.reset(100);
    this.stage.rig.update(1, false);

    this.show('battle');
    this.ui.teardown();

    this.battle = new Battle({
      party, boss, stage: this.stage, effects: this.fx, ui: this.ui,
      audio: this.audio, clock: this.clock, rng, settings: this.settings,
    });
    this.ui.setup(party, boss, this.battle);
    this.ui.setRound(0);

    this.tap(document.getElementById('battle-menu'), () => this.toggleBattleMenu(true), 'uiBack');
    this.tap(document.getElementById('bmenu-resume'), () => this.toggleBattleMenu(false), 'uiBack');
    this.tap(document.getElementById('bmenu-retire'), () => {
      if (!window.confirm('戦闘を中断してタイトルへ戻りますか？')) return;
      this.toggleBattleMenu(false);
      this.battle.abort();
      this.ui.cancelRequest();
    }, 'uiBack');
    this._bindSettings();

    const outcome = await this.battle.run();
    if (outcome.result === RESULT.ABORT) {
      this.audio.stopBgm(0.3);
      this.ui.teardown();
      this.showTitle();
      return;
    }
    this.showResult(outcome, party, boss);
  }

  toggleBattleMenu(on) {
    document.getElementById('battle-menu-panel').classList.toggle('show', on);
  }

  /* ================= 結果 ================= */

  showResult(outcome, party, boss) {
    this._clearBinds();
    const won = outcome.result === RESULT.WIN;
    const rank = won ? rankOf(outcome.score) : 'D';

    storage.recordResult({
      won, score: outcome.score, rank, timeSec: outcome.elapsed,
      maxCombo: outcome.maxCombo, breaks: outcome.breaks, difficulty: this.difficultyId,
    });
    this.save = storage.load();

    this.fx.clearBanner();
    this.stage.setActiveMarker(null);
    this.show('result');
    document.getElementById('result-title').textContent = won ? 'VICTORY' : 'DEFEAT';
    document.getElementById('result-title').className = won ? 'result-title win' : 'result-title lose';
    document.getElementById('result-sub').textContent = won
      ? `${boss.name} を討ち果たした！`
      : `${boss.name} には あと一歩 届かなかった…`;

    document.getElementById('result-score').innerHTML = `
      <div class="rank rank-${rank}">${rank}</div>
      <div class="score-num">${formatNumber(outcome.score)}</div>
      <div class="score-label">SCORE</div>`;

    const bossLeft = Math.max(0, boss.hp);
    document.getElementById('result-stats').innerHTML = `
      <div class="rstat"><span>ラウンド</span><b>${outcome.rounds}</b></div>
      <div class="rstat"><span>タイム</span><b>${formatTime(outcome.elapsed)}</b></div>
      <div class="rstat"><span>最大連携</span><b>×${outcome.maxCombo}</b></div>
      <div class="rstat"><span>ブレイク</span><b>${outcome.breaks}回</b></div>
      <div class="rstat"><span>与ダメージ</span><b>${formatNumber(this.battle.totalDamage)}</b></div>
      <div class="rstat"><span>ボス残りHP</span><b>${formatNumber(bossLeft)}</b></div>`;

    document.getElementById('result-members').innerHTML = party.map((m) => `
      <div class="rmember ${m.alive ? '' : 'down'}" style="--job-color:${m.job.accent}">
        <span class="rm-name">${escapeHtml(m.name)}</span>
        <span class="rm-job">${m.job.name}</span>
        <span class="rm-dmg">与ダメ <b>${formatNumber(m.stat.damageDealt)}</b></span>
        <span class="rm-heal">回復 <b>${formatNumber(m.stat.healDone)}</b></span>
        <span class="rm-taken">被ダメ <b>${formatNumber(m.stat.damageTaken)}</b></span>
      </div>`).join('');

    /* 次に繋げる一言（もう一回やりたくさせる） */
    document.getElementById('result-advice').innerHTML = this._advice(outcome, party, boss, won);

    const unlockEl = document.getElementById('result-unlock');
    const newlyHard = won && this.difficultyId === 'normal';
    unlockEl.innerHTML = newlyHard ? '<b>HARD が解放されている！</b>' : '';
    unlockEl.classList.toggle('show', !!newlyHard);

    this.audio.playBgm(won ? 'victory' : 'defeat');

    this.tap(document.getElementById('result-again'), () => this.startBattle());
    this.tap(document.getElementById('result-party'), () => this.showSetup(), 'uiBack');
    this.tap(document.getElementById('result-title-btn'), () => this.showTitle(), 'uiBack');
  }

  _advice(outcome, party, boss, won) {
    const tips = [];
    if (!won) {
      if (outcome.breaks === 0) tips.push('ブレイクを 1 度も取れなかった。盗賊・戦士・騎士・道化師はブレイク値を大きく削れる。');
      if (boss.hpRatio < 0.2) tips.push('あと一歩だった！ 同じ編成でもう一度いける。');
      const healers = party.filter((p) => p.job.role === 'ヒーラー').length;
      if (healers === 0) tips.push('僧侶を入れると生存率が大きく変わる。');
      if (outcome.maxCombo < 4) tips.push('属性を変えながら攻撃すると連携が伸び、×4 でパーティ連携が発動する。');
    } else {
      if (outcome.maxCombo < 8) tips.push('連携 ×8 まで繋ぐと OVERDRIVE LINK が発動する。狙ってみよう。');
      if (outcome.rounds > 16) tips.push('もっと短いラウンドで倒すとスコアが伸びる。');
      tips.push('別の編成だと戦い方が丸ごと変わる。10 種の役職を試してみよう。');
    }
    tips.push(`今回の弱点は ${boss.weaknesses.map((w) => ELEMENTS[w].name).join('・')} ／ 特性は【${boss.trait.name}】だった。次は変わる。`);
    return tips.map((t) => `<li>${t}</li>`).join('');
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export { RESULT };
