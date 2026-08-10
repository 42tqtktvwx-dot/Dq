/**
 * audio.js — Web Audio API による効果音・BGM の完全プロシージャル生成
 *
 * 外部音声ファイルは一切使わない。すべてオシレータとノイズから合成する。
 * BGM は 25ms 間隔の先読みスケジューラでチップチューン風シーケンスを鳴らし、
 * 戦闘フェーズに合わせて「通常 → 憤怒 → 終焉」と曲が切り替わる。
 *
 * iPadOS Safari は AudioContext をユーザー操作から resume する必要があるため、
 * 最初のタップで unlock() を呼ぶこと。
 */

const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

/* ------------------------------------------------------------------
 * 楽曲データ
 *  melody: 1小節16ステップ。 0=休符, -1=前の音を伸ばす, それ以外は MIDI ノート
 * ---------------------------------------------------------------- */

const HOLD = -1, REST = 0;

const TRACKS = {
  title: {
    bpm: 92, loop: true, lead: 'triangle', leadGain: 0.16, arp: false, drums: 'soft',
    chords: [57, 53, 60, 55], // Am F C G
    melody: [
      [69, HOLD, HOLD, HOLD, 72, HOLD, HOLD, HOLD, 71, HOLD, HOLD, HOLD, 69, HOLD, HOLD, REST],
      [65, HOLD, HOLD, HOLD, 69, HOLD, HOLD, HOLD, 72, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST],
      [76, HOLD, HOLD, HOLD, 74, HOLD, HOLD, HOLD, 72, HOLD, HOLD, HOLD, 71, HOLD, HOLD, REST],
      [69, HOLD, HOLD, HOLD, 67, HOLD, HOLD, HOLD, 69, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST],
    ],
  },

  battle: {
    bpm: 150, loop: true, lead: 'square', leadGain: 0.19, arp: true, drums: 'rock',
    chords: [57, 53, 55, 57], // Am F G Am
    melody: [
      [69, HOLD, REST, 72, 71, HOLD, 69, REST, 76, HOLD, HOLD, REST, 74, 72, 71, REST],
      [69, HOLD, REST, 69, 72, HOLD, 71, REST, 69, HOLD, HOLD, REST, 67, 69, 71, REST],
      [71, HOLD, REST, 74, 76, HOLD, 74, REST, 79, HOLD, HOLD, HOLD, 78, 76, 74, REST],
      [76, HOLD, REST, 72, 74, HOLD, 72, REST, 69, HOLD, HOLD, HOLD, HOLD, HOLD, REST, REST],
    ],
  },

  enrage: {
    bpm: 166, loop: true, lead: 'square', leadGain: 0.2, arp: true, drums: 'rock', octaveLayer: true,
    chords: [57, 53, 55, 52], // Am F G E  (ハーモニックマイナーの緊張)
    melody: [
      [81, HOLD, 79, 81, 76, HOLD, REST, 76, 77, HOLD, 76, 77, 79, HOLD, HOLD, REST],
      [77, HOLD, 76, 77, 72, HOLD, REST, 72, 74, HOLD, 72, 74, 76, HOLD, HOLD, REST],
      [79, HOLD, 78, 79, 74, HOLD, REST, 74, 76, HOLD, 74, 76, 78, HOLD, HOLD, REST],
      [80, HOLD, HOLD, 79, 76, HOLD, 80, HOLD, 79, HOLD, 76, HOLD, 68, HOLD, HOLD, REST],
    ],
  },

  final: {
    bpm: 182, loop: true, lead: 'sawtooth', leadGain: 0.17, arp: true, drums: 'blast', octaveLayer: true,
    chords: [57, 58, 60, 52], // Am Bb C E  (半音上昇の不穏さ)
    melody: [
      [81, 84, 81, 76, 81, 84, 81, 76, 83, HOLD, 81, 79, 81, HOLD, HOLD, REST],
      [82, 85, 82, 77, 82, 85, 82, 77, 84, HOLD, 82, 80, 82, HOLD, HOLD, REST],
      [84, 87, 84, 79, 84, 87, 84, 79, 86, HOLD, 84, 83, 84, HOLD, HOLD, REST],
      [88, HOLD, 87, 85, 84, HOLD, 83, 81, 80, HOLD, HOLD, HOLD, 68, HOLD, REST, REST],
    ],
  },

  victory: {
    bpm: 138, loop: false, lead: 'square', leadGain: 0.22, arp: false, drums: 'fanfare',
    chords: [60, 65, 67, 60], // C F G C
    melody: [
      [72, HOLD, 72, HOLD, 72, HOLD, HOLD, HOLD, 76, HOLD, HOLD, HOLD, HOLD, HOLD, REST, REST],
      [77, HOLD, HOLD, HOLD, 76, HOLD, HOLD, HOLD, 74, HOLD, HOLD, HOLD, HOLD, HOLD, REST, REST],
      [74, HOLD, 76, HOLD, 79, HOLD, HOLD, HOLD, 76, HOLD, 74, HOLD, 72, HOLD, HOLD, REST],
      [84, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST, REST],
    ],
  },

  defeat: {
    bpm: 74, loop: false, lead: 'triangle', leadGain: 0.18, arp: false, drums: 'none',
    chords: [57, 56, 55, 53], // Am Ab G F 半音下降
    melody: [
      [69, HOLD, HOLD, HOLD, HOLD, HOLD, 67, HOLD, 65, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST],
      [68, HOLD, HOLD, HOLD, HOLD, HOLD, 65, HOLD, 63, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST],
      [67, HOLD, HOLD, HOLD, HOLD, HOLD, 63, HOLD, 62, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST],
      [57, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, HOLD, REST, REST],
    ],
  },
};

/* ドラムパターン: [kick, snare, hat] の 16 ステップマスク */
const DRUMS = {
  none:    { k: 0, s: 0, h: 0 },
  soft:    { k: 0b1000000010000000, s: 0b0000100000001000, h: 0b1010101010101010 },
  rock:    { k: 0b1000001010000010, s: 0b0000100000001000, h: 0b1010101010101010 },
  blast:   { k: 0b1010101010101010, s: 0b0000100000001010, h: 0b1111111111111111 },
  fanfare: { k: 0b1000100010001000, s: 0b0010001000100010, h: 0b0000000000000000 },
};

/* ------------------------------------------------------------------ */

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.master = null;
    this.sfxBus = null;
    this.bgmBus = null;
    this.noiseBuf = null;
    this._timer = null;
    this._track = null;
    this._trackName = null;
    this._nextNoteTime = 0;
    this._step = 0;
    this._bar = 0;
    this.settings = { bgm: 0.55, sfx: 0.8 };
    this._muted = false;
  }

  /** iPad の最初のタップから呼ぶこと */
  unlock() {
    if (this.ready) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      this.ctx = new AC();
    } catch {
      return false;
    }
    const ctx = this.ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.9;

    // クリッピング防止。派手な同時発音でも歪ませない。
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 22;
    comp.ratio.value = 8;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;

    this.sfxBus = ctx.createGain();
    this.bgmBus = ctx.createGain();
    this.sfxBus.gain.value = this.settings.sfx;
    this.bgmBus.gain.value = this.settings.bgm;
    this.sfxBus.connect(this.master);
    this.bgmBus.connect(this.master);
    this.master.connect(comp);
    comp.connect(ctx.destination);

    // ノイズ源は 1 秒ぶんを使い回す（毎回生成しない）
    const len = Math.floor(ctx.sampleRate);
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    this.ready = true;
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  setVolumes({ bgm, sfx }) {
    if (typeof bgm === 'number') this.settings.bgm = bgm;
    if (typeof sfx === 'number') this.settings.sfx = sfx;
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.bgmBus.gain.setTargetAtTime(this._muted ? 0 : this.settings.bgm, t, 0.05);
    this.sfxBus.gain.setTargetAtTime(this.settings.sfx, t, 0.05);
  }

  /* ---------------- 低レベルボイス ---------------- */

  _env(node, t, { a = 0.005, d = 0.08, s = 0, r = 0.08, peak = 1, dur = 0.15 }) {
    const g = node.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    const sustainLevel = Math.max(0.0002, peak * s);
    if (s > 0) {
      g.exponentialRampToValueAtTime(sustainLevel, t + a + d);
      g.setValueAtTime(sustainLevel, t + Math.max(a + d, dur));
      g.exponentialRampToValueAtTime(0.0001, t + Math.max(a + d, dur) + r);
    } else {
      g.exponentialRampToValueAtTime(0.0001, t + a + d);
    }
  }

  /** 単音（オシレータ + エンベロープ + 任意でピッチスイープ） */
  tone(bus, t, { type = 'square', freq = 440, freq2 = null, gain = 0.2, a = 0.004, d = 0.1, s = 0, r = 0.08, dur = 0.12, detune = 0, filter = null }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (freq2 !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq2), t + Math.max(0.02, dur));
    if (detune) osc.detune.setValueAtTime(detune, t);

    const g = ctx.createGain();
    this._env(g, t, { a, d, s, r, peak: gain, dur });

    let tail = g;
    if (filter) {
      const f = ctx.createBiquadFilter();
      f.type = filter.type || 'lowpass';
      f.frequency.setValueAtTime(filter.freq || 2000, t);
      if (filter.freq2) f.frequency.exponentialRampToValueAtTime(Math.max(60, filter.freq2), t + dur);
      f.Q.value = filter.q || 1;
      g.connect(f);
      tail = f;
    }
    osc.connect(g);
    tail.connect(bus);
    osc.start(t);
    osc.stop(t + dur + r + 0.12);
    return osc;
  }

  /** ノイズ（打撃・爆発・風） */
  noise(bus, t, { gain = 0.2, dur = 0.15, type = 'lowpass', freq = 1800, freq2 = null, q = 1, a = 0.002, d = null }) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (freq2 !== null) f.frequency.exponentialRampToValueAtTime(Math.max(60, freq2), t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    this._env(g, t, { a, d: d ?? dur, s: 0, r: 0.02, peak: gain, dur });
    src.connect(f); f.connect(g); g.connect(bus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.1);
  }

  /* ---------------- 効果音 ---------------- */

  play(name, opt = {}) {
    if (!this.ready) return;
    const t = this.ctx.currentTime + 0.001;
    const B = this.sfxBus;
    switch (name) {
      case 'uiMove':
        this.tone(B, t, { type: 'square', freq: 660, gain: 0.09, dur: 0.05, d: 0.05 });
        break;
      case 'uiSelect':
        this.tone(B, t, { type: 'square', freq: 880, gain: 0.13, dur: 0.06, d: 0.06 });
        this.tone(B, t + 0.055, { type: 'square', freq: 1320, gain: 0.11, dur: 0.09, d: 0.09 });
        break;
      case 'uiBack':
        this.tone(B, t, { type: 'square', freq: 520, gain: 0.1, dur: 0.06, d: 0.06 });
        this.tone(B, t + 0.05, { type: 'square', freq: 330, gain: 0.09, dur: 0.09, d: 0.09 });
        break;
      case 'uiDeny':
        this.tone(B, t, { type: 'square', freq: 200, freq2: 130, gain: 0.14, dur: 0.16, d: 0.16 });
        break;
      case 'step':
        this.noise(B, t, { gain: 0.08, dur: 0.06, type: 'bandpass', freq: 700, q: 1.4 });
        break;

      case 'slash':
        this.noise(B, t, { gain: 0.32, dur: 0.14, type: 'highpass', freq: 2600, freq2: 900, q: 0.8 });
        this.tone(B, t, { type: 'sawtooth', freq: 1400, freq2: 420, gain: 0.1, dur: 0.11, d: 0.11 });
        break;
      case 'pierce':
        this.noise(B, t, { gain: 0.22, dur: 0.09, type: 'bandpass', freq: 3400, q: 3 });
        this.tone(B, t, { type: 'square', freq: 2200, freq2: 900, gain: 0.09, dur: 0.08, d: 0.08 });
        break;
      case 'blunt':
        this.tone(B, t, { type: 'sine', freq: 180, freq2: 55, gain: 0.42, dur: 0.2, d: 0.2 });
        this.noise(B, t, { gain: 0.24, dur: 0.12, type: 'lowpass', freq: 1400, freq2: 300 });
        break;
      case 'hit':
        this.noise(B, t, { gain: 0.26, dur: 0.1, type: 'lowpass', freq: 2200, freq2: 500 });
        this.tone(B, t, { type: 'square', freq: 320, freq2: 120, gain: 0.16, dur: 0.09, d: 0.09 });
        break;
      case 'crit':
        this.noise(B, t, { gain: 0.4, dur: 0.2, type: 'highpass', freq: 1800, freq2: 400 });
        this.tone(B, t, { type: 'square', freq: 1760, gain: 0.16, dur: 0.06, d: 0.06 });
        this.tone(B, t + 0.05, { type: 'square', freq: 2640, gain: 0.14, dur: 0.1, d: 0.1 });
        this.tone(B, t, { type: 'sine', freq: 140, freq2: 45, gain: 0.4, dur: 0.28, d: 0.28 });
        break;
      case 'weak':
        this.tone(B, t, { type: 'square', freq: 1200, gain: 0.13, dur: 0.05, d: 0.05 });
        this.tone(B, t + 0.045, { type: 'square', freq: 1600, gain: 0.13, dur: 0.05, d: 0.05 });
        this.tone(B, t + 0.09, { type: 'square', freq: 2100, gain: 0.14, dur: 0.1, d: 0.1 });
        break;
      case 'guard':
        this.tone(B, t, { type: 'triangle', freq: 380, freq2: 240, gain: 0.22, dur: 0.16, d: 0.16 });
        this.noise(B, t, { gain: 0.14, dur: 0.1, type: 'bandpass', freq: 1200, q: 2 });
        break;
      case 'miss':
        this.noise(B, t, { gain: 0.16, dur: 0.14, type: 'highpass', freq: 1800, freq2: 3000 });
        break;

      case 'fire':
        this.noise(B, t, { gain: 0.34, dur: 0.5, type: 'lowpass', freq: 2400, freq2: 260, a: 0.01 });
        this.tone(B, t, { type: 'sawtooth', freq: 320, freq2: 60, gain: 0.2, dur: 0.42, d: 0.42 });
        break;
      case 'ice':
        for (let i = 0; i < 5; i++) {
          this.tone(B, t + i * 0.045, { type: 'triangle', freq: 1800 + i * 420, gain: 0.12, dur: 0.13, d: 0.13 });
        }
        this.noise(B, t, { gain: 0.16, dur: 0.3, type: 'highpass', freq: 3800 });
        break;
      case 'thunder':
        this.noise(B, t, { gain: 0.42, dur: 0.36, type: 'highpass', freq: 900, freq2: 180, a: 0.001 });
        this.tone(B, t, { type: 'square', freq: 90, freq2: 40, gain: 0.34, dur: 0.34, d: 0.34 });
        this.tone(B, t + 0.02, { type: 'sawtooth', freq: 2600, freq2: 700, gain: 0.13, dur: 0.18, d: 0.18 });
        break;
      case 'wind':
        this.noise(B, t, { gain: 0.2, dur: 0.42, type: 'bandpass', freq: 900, freq2: 2600, q: 1.2, a: 0.06 });
        break;
      case 'arcane':
        this.tone(B, t, { type: 'sine', freq: 520, freq2: 1560, gain: 0.16, dur: 0.24, d: 0.24 });
        this.tone(B, t + 0.03, { type: 'sine', freq: 780, freq2: 2340, gain: 0.1, dur: 0.24, d: 0.24 });
        break;
      case 'dark':
        this.tone(B, t, { type: 'sawtooth', freq: 160, freq2: 48, gain: 0.28, dur: 0.5, d: 0.5, filter: { type: 'lowpass', freq: 900, freq2: 180 } });
        break;
      case 'acid':
        this.noise(B, t, { gain: 0.22, dur: 0.4, type: 'bandpass', freq: 2400, freq2: 700, q: 2, a: 0.03 });
        break;
      case 'scan':
        this.tone(B, t, { type: 'sine', freq: 900, freq2: 2400, gain: 0.14, dur: 0.2, d: 0.2 });
        this.tone(B, t + 0.16, { type: 'sine', freq: 2400, gain: 0.12, dur: 0.14, d: 0.14 });
        break;

      case 'heal':
        [784, 988, 1175, 1568].forEach((f, i) =>
          this.tone(B, t + i * 0.055, { type: 'sine', freq: f, gain: 0.17, dur: 0.34, d: 0.34 }));
        break;
      case 'holy':
        [523, 659, 784, 1047, 1319].forEach((f, i) =>
          this.tone(B, t + i * 0.04, { type: 'triangle', freq: f, gain: 0.16, dur: 0.6, d: 0.6 }));
        break;
      case 'buff':
        this.tone(B, t, { type: 'square', freq: 440, freq2: 880, gain: 0.13, dur: 0.2, d: 0.2 });
        this.tone(B, t + 0.08, { type: 'square', freq: 660, freq2: 1320, gain: 0.11, dur: 0.2, d: 0.2 });
        break;
      case 'debuff':
        this.tone(B, t, { type: 'sawtooth', freq: 520, freq2: 180, gain: 0.15, dur: 0.28, d: 0.28, filter: { type: 'lowpass', freq: 1600, freq2: 400 } });
        break;
      case 'revive':
        [392, 523, 659, 784, 1047, 1319].forEach((f, i) =>
          this.tone(B, t + i * 0.07, { type: 'triangle', freq: f, gain: 0.18, dur: 0.5, d: 0.5 }));
        break;
      case 'item':
        this.tone(B, t, { type: 'square', freq: 1046, gain: 0.12, dur: 0.06, d: 0.06 });
        this.tone(B, t + 0.06, { type: 'square', freq: 1568, gain: 0.12, dur: 0.1, d: 0.1 });
        break;

      case 'combo': {
        const n = Math.min(12, opt.n || 1);
        this.tone(B, t, { type: 'square', freq: 660 * Math.pow(1.0595, n * 2), gain: 0.14, dur: 0.09, d: 0.09 });
        break;
      }
      case 'linkBurst':
        [523, 784, 1047, 1568, 2093].forEach((f, i) =>
          this.tone(B, t + i * 0.035, { type: 'square', freq: f, gain: 0.16, dur: 0.2, d: 0.2 }));
        this.noise(B, t, { gain: 0.28, dur: 0.3, type: 'highpass', freq: 1400, freq2: 500 });
        break;
      case 'ultCharge':
        this.tone(B, t, { type: 'sawtooth', freq: 110, freq2: 880, gain: 0.2, dur: 0.7, d: 0.7, filter: { type: 'lowpass', freq: 400, freq2: 5000 } });
        break;
      case 'ultHit':
        this.noise(B, t, { gain: 0.5, dur: 0.7, type: 'lowpass', freq: 4000, freq2: 180, a: 0.002 });
        this.tone(B, t, { type: 'sine', freq: 160, freq2: 34, gain: 0.5, dur: 0.75, d: 0.75 });
        this.tone(B, t, { type: 'sawtooth', freq: 900, freq2: 120, gain: 0.16, dur: 0.4, d: 0.4 });
        break;

      case 'bossHit':
        this.tone(B, t, { type: 'sine', freq: 120, freq2: 36, gain: 0.44, dur: 0.34, d: 0.34 });
        this.noise(B, t, { gain: 0.3, dur: 0.22, type: 'lowpass', freq: 1200, freq2: 200 });
        break;
      case 'bossRoar':
        this.tone(B, t, { type: 'sawtooth', freq: 70, freq2: 150, gain: 0.4, dur: 1.1, d: 1.1, filter: { type: 'lowpass', freq: 700, freq2: 2200, q: 3 } });
        this.tone(B, t + 0.03, { type: 'square', freq: 47, freq2: 96, gain: 0.3, dur: 1.0, d: 1.0 });
        this.noise(B, t, { gain: 0.24, dur: 1.0, type: 'bandpass', freq: 400, freq2: 1400, q: 0.8, a: 0.08 });
        break;
      case 'bossCharge':
        this.tone(B, t, { type: 'sawtooth', freq: 60, freq2: 300, gain: 0.26, dur: 1.2, d: 1.2, filter: { type: 'lowpass', freq: 300, freq2: 2600 } });
        break;
      case 'warning':
        for (let i = 0; i < 3; i++) {
          this.tone(B, t + i * 0.18, { type: 'square', freq: 1100, gain: 0.15, dur: 0.1, d: 0.1 });
          this.tone(B, t + i * 0.18 + 0.09, { type: 'square', freq: 820, gain: 0.13, dur: 0.09, d: 0.09 });
        }
        break;
      case 'break':
        this.noise(B, t, { gain: 0.5, dur: 0.55, type: 'highpass', freq: 2200, freq2: 300, a: 0.001 });
        [1319, 1047, 784, 523].forEach((f, i) =>
          this.tone(B, t + i * 0.045, { type: 'square', freq: f, gain: 0.2, dur: 0.24, d: 0.24 }));
        this.tone(B, t, { type: 'sine', freq: 200, freq2: 40, gain: 0.5, dur: 0.7, d: 0.7 });
        break;
      case 'phase':
        this.tone(B, t, { type: 'sawtooth', freq: 220, freq2: 55, gain: 0.3, dur: 0.9, d: 0.9, filter: { type: 'lowpass', freq: 2400, freq2: 300 } });
        this.noise(B, t, { gain: 0.3, dur: 0.8, type: 'lowpass', freq: 900, freq2: 160 });
        break;
      case 'down':
        this.tone(B, t, { type: 'triangle', freq: 400, freq2: 90, gain: 0.26, dur: 0.6, d: 0.6 });
        break;
      case 'levelWarn':
        this.tone(B, t, { type: 'square', freq: 1500, gain: 0.1, dur: 0.05, d: 0.05 });
        break;
      default:
        break;
    }
  }

  /* ---------------- BGM ---------------- */

  playBgm(name) {
    if (!this.ready) { this._pendingBgm = name; return; }
    if (this._trackName === name) return;
    this._trackName = name;
    this._track = TRACKS[name] || null;
    this._step = 0;
    this._bar = 0;
    this._nextNoteTime = this.ctx.currentTime + 0.06;
    if (!this._timer) this._timer = setInterval(() => this._scheduler(), 25);
    // 曲切り替えを滑らかに
    const t = this.ctx.currentTime;
    this.bgmBus.gain.cancelScheduledValues(t);
    this.bgmBus.gain.setValueAtTime(0.0001, t);
    this.bgmBus.gain.linearRampToValueAtTime(this._muted ? 0 : this.settings.bgm, t + 0.35);
  }

  stopBgm(fade = 0.4) {
    if (!this.ready) { this._pendingBgm = null; return; }
    const t = this.ctx.currentTime;
    this.bgmBus.gain.cancelScheduledValues(t);
    this.bgmBus.gain.setValueAtTime(this.bgmBus.gain.value, t);
    this.bgmBus.gain.linearRampToValueAtTime(0.0001, t + fade);
    this._trackName = null;
    this._track = null;
    if (this._timer) { clearInterval(this._timer); this._timer = null; }
  }

  /** タブが隠れたときなどに一時停止 */
  setMuted(m) {
    this._muted = m;
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this.bgmBus.gain.setTargetAtTime(m ? 0 : this.settings.bgm, t, 0.08);
    this.sfxBus.gain.setTargetAtTime(m ? 0 : this.settings.sfx, t, 0.08);
  }

  _scheduler() {
    const tr = this._track;
    if (!tr) return;
    const ctx = this.ctx;
    const stepDur = 60 / tr.bpm / 4; // 16分音符
    while (this._nextNoteTime < ctx.currentTime + 0.16) {
      this._scheduleStep(this._nextNoteTime, stepDur);
      this._nextNoteTime += stepDur;
      this._step++;
      if (this._step >= 16) {
        this._step = 0;
        this._bar++;
        if (this._bar >= tr.melody.length) {
          if (tr.loop) this._bar = 0;
          else { this._track = null; this._trackName = null; return; }
        }
      }
    }
  }

  _scheduleStep(t, stepDur) {
    const tr = this._track;
    const B = this.bgmBus;
    const step = this._step;
    const bar = this._bar;
    const root = tr.chords[bar % tr.chords.length];

    /* --- リード --- */
    const row = tr.melody[bar];
    const n = row[step];
    if (n > 0) {
      // 次の HOLD を数えて音長を決める
      let len = 1;
      for (let i = step + 1; i < 16 && row[i] === HOLD; i++) len++;
      const dur = stepDur * len * 0.92;
      const f = midi(n);
      this.tone(B, t, { type: tr.lead, freq: f, gain: tr.leadGain, dur, a: 0.006, d: dur * 0.55, s: 0.55, r: 0.05 });
      if (tr.octaveLayer) {
        this.tone(B, t, { type: 'square', freq: f * 2, gain: tr.leadGain * 0.32, dur: dur * 0.6, a: 0.004, d: dur * 0.4, s: 0.3, r: 0.04, detune: 6 });
      }
    }

    /* --- ベース（8分刻み） --- */
    if (step % 2 === 0) {
      const isOff = (step / 2) % 2 === 1;
      const bf = midi(root - 12 + (isOff ? 7 : 0));
      this.tone(B, t, { type: 'square', freq: bf, gain: 0.2, dur: stepDur * 1.5, a: 0.004, d: stepDur * 1.1, s: 0.25, r: 0.03,
        filter: { type: 'lowpass', freq: 900 } });
    }

    /* --- アルペジオ（コードトーンを16分で） --- */
    if (tr.arp) {
      const chordTones = [0, 3, 7, 12]; // マイナートライアド + オクターブ
      const tone = chordTones[step % chordTones.length];
      this.tone(B, t, { type: 'square', freq: midi(root + 12 + tone), gain: 0.045, dur: stepDur * 0.8, a: 0.002, d: stepDur * 0.7 });
    }

    /* --- ドラム --- */
    const dp = DRUMS[tr.drums] || DRUMS.none;
    const mask = 1 << (15 - step);
    if (dp.k & mask) {
      this.tone(B, t, { type: 'sine', freq: 150, freq2: 44, gain: 0.42, dur: 0.14, d: 0.14 });
    }
    if (dp.s & mask) {
      this.noise(B, t, { gain: 0.2, dur: 0.13, type: 'bandpass', freq: 1900, q: 0.9 });
      this.tone(B, t, { type: 'triangle', freq: 240, freq2: 160, gain: 0.1, dur: 0.09, d: 0.09 });
    }
    if (dp.h & mask) {
      this.noise(B, t, { gain: step % 4 === 0 ? 0.07 : 0.04, dur: 0.035, type: 'highpass', freq: 7000 });
    }
  }
}

export const audio = new AudioEngine();
