/**
 * main.js — 起動処理とメインループ
 *
 * ・three.js のステージを立ち上げ、requestAnimationFrame で回す
 * ・ゲームロジック（battle.js）と描画（scene.js / effects.js）は分離し、
 *   ここが両者を毎フレーム繋ぐ
 * ・iPad Safari 対策（AudioContext の解錠 / タッチ抑止 / 画面回転）もここで面倒を見る
 */

import { Stage } from './scene.js';
import { Effects } from './effects.js';
import { Game } from './game.js';
import { audio } from './audio.js';
import { Clock } from './util.js';
import { installGlobalTouchGuards } from './input.js';
import * as storage from './storage.js';

const MAX_DT = 1 / 20; // 大きなコマ落ちで演出が飛ばないよう上限を設ける

function boot() {
  const canvas = document.getElementById('gl');
  const overlay = document.getElementById('fx-layer');
  const loading = document.getElementById('loading');

  let stage;
  try {
    stage = new Stage(canvas);
  } catch (err) {
    showFatal('WebGL を初期化できませんでした。Safari の設定で WebGL が有効か確認してください。');
    console.error(err);
    return;
  }

  const effects = new Effects(stage, overlay);
  const clock = new Clock();
  const game = new Game({ stage, effects, audio, clock });

  /* --- 音の解錠（iPad は必ずユーザー操作から） --- */
  const save = storage.load();
  audio.setVolumes({ bgm: save.settings.bgm, sfx: save.settings.sfx });
  const unlockAudio = () => {
    if (audio.unlock()) {
      audio.setVolumes({ bgm: game.settings.bgm, sfx: game.settings.sfx });
      if (game.screen === 'title') audio.playBgm('title');
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('touchstart', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    }
  };
  window.addEventListener('pointerdown', unlockAudio);
  window.addEventListener('touchstart', unlockAudio);
  window.addEventListener('keydown', unlockAudio);

  /* --- タッチまわりの下ごしらえ --- */
  installGlobalTouchGuards();

  /* --- 画面サイズ --- */
  const resize = () => {
    stage.resize();
    checkOrientation();
  };
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 220));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', resize);
  resize();

  /* --- バックグラウンドでは音を止める --- */
  document.addEventListener('visibilitychange', () => {
    audio.setMuted(document.hidden);
  });

  /* --- メインループ --- */
  let last = performance.now();
  const frame = (now) => {
    const realDt = Math.min((now - last) / 1000, MAX_DT);
    last = now;
    const dt = clock.advance(realDt);
    if (game.battle) game.battle.tickTweens();
    stage.update(dt, game.settings.shake);
    effects.update(dt);
    stage.render();
    requestAnimationFrame(frame);
  };

  /* --- 開始 --- */
  game.showTitle();
  loading.classList.add('done');
  setTimeout(() => loading.remove(), 700);
  requestAnimationFrame(frame);

  // デバッグ用フック（コンソールから状態を覗けるようにしておく）
  window.__brp = { game, stage, effects, audio, clock };
}

function checkOrientation() {
  const portrait = window.innerHeight > window.innerWidth;
  document.getElementById('rotate-hint').classList.toggle('show', portrait);
}

function showFatal(msg) {
  const loading = document.getElementById('loading');
  if (loading) loading.innerHTML = `<div class="fatal">${msg}</div>`;
}

/* --- Service Worker（PWA / オフライン） --- */
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol === 'file:') return; // ローカルの file:// では登録できない
  window.addEventListener('load', () => {
    // 相対パスなので GitHub Pages のサブディレクトリでもそのまま動く
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
      console.warn('Service Worker の登録に失敗しました:', err);
    });
  });
}

window.addEventListener('error', (e) => {
  console.error('[BOSS RAID PIXEL]', e.message, e.filename, e.lineno);
});

registerSW();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
