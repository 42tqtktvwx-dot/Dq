/**
 * player.js — パーティ編成の組み立て
 *
 * 「人数選択 → キャラクター設定 → パーティ確認」で作られる設定オブジェクトを
 * 実際の PartyMember 配列に変換する。1 人プレイなら残りは自動で CPU になる。
 */

import { JOBS, JOB_BY_ID, DEFAULT_NAMES, CONST } from './data.js';
import { PartyMember } from './character.js';

/**
 * 既定のスロット設定を作る。
 * @param {number} playerCount 人間プレイヤーの人数 1..4
 * @param {object} save セーブデータ（前回の編成があれば引き継ぐ）
 */
export function makeDefaultSetup(playerCount, save) {
  const prev = save && save.lastParty && save.lastParty.slots;
  /* 初心者でも成立する推奨編成（アタッカー / 魔法 / 回復 / 崩し） */
  const recommended = ['swordsman', 'mage', 'priest', 'thief'];

  const slots = [];
  for (let i = 0; i < CONST.PARTY_SIZE; i++) {
    const p = prev && prev[i];
    slots.push({
      name: (p && p.name) || DEFAULT_NAMES[i] || `MEMBER ${i + 1}`,
      jobId: (p && JOB_BY_ID[p.jobId] ? p.jobId : recommended[i]),
      controller: i < playerCount ? 'player' : 'cpu',
    });
  }
  return { playerCount, slots };
}

/** 人数を変えたときに操作者だけ振り直す */
export function applyPlayerCount(setup, playerCount) {
  setup.playerCount = playerCount;
  setup.slots.forEach((s, i) => { s.controller = i < playerCount ? 'player' : 'cpu'; });
  return setup;
}

/** 設定から実際の戦闘用パーティを作る */
export function buildParty(setup) {
  let playerNo = 0;
  return setup.slots.map((s, i) => {
    const job = JOB_BY_ID[s.jobId] || JOBS[0];
    const name = (s.name || '').trim() || DEFAULT_NAMES[i] || `MEMBER ${i + 1}`;
    if (s.controller === 'player') playerNo += 1;
    return new PartyMember(job, name, s.controller, i, s.controller === 'player' ? playerNo : 0);
  });
}

/**
 * 編成の傾向を短く説明する（パーティ確認画面のヒント）。
 * 「この編成は火力寄り／耐久寄り」が一目で分かると、次の周回で別編成を試したくなる。
 */
export function analyseParty(setup) {
  const jobs = setup.slots.map((s) => JOB_BY_ID[s.jobId]).filter(Boolean);
  const has = (id) => jobs.some((j) => j.id === id);
  const roles = jobs.map((j) => j.role);
  const notes = [];

  const healers = roles.filter((r) => r === 'ヒーラー').length + (has('alchemist') ? 1 : 0);
  const tanks = roles.filter((r) => r === '守り').length;
  const breakers = jobs.filter((j) => ['thief', 'jester', 'warrior', 'knight'].includes(j.id)).length;
  const casters = jobs.filter((j) => ['mage', 'alchemist'].includes(j.id)).length;

  if (healers === 0) notes.push({ kind: 'warn', text: '回復役がいない。道具と防御でしのぐ高難度編成。' });
  else notes.push({ kind: 'good', text: '回復役がいる。長期戦に強い。' });

  if (tanks === 0) notes.push({ kind: 'warn', text: '壁役なし。狙われた味方が一気に落ちやすい。' });
  else notes.push({ kind: 'good', text: '騎士がかばうので崩れにくい。' });

  if (breakers >= 2) notes.push({ kind: 'good', text: 'ブレイクが速い。大技を止めやすい。' });
  else if (breakers === 0) notes.push({ kind: 'warn', text: 'ブレイク値を稼ぎにくい。大技は真正面から受けることになる。' });

  if (casters >= 2) notes.push({ kind: 'good', text: '属性が豊富。弱点を突きやすく連携も繋がる。' });

  const elements = new Set();
  for (const j of jobs) {
    elements.add(j.basic.element);
    for (const sk of j.skills) if (sk.element && sk.element !== 'none') elements.add(sk.element);
  }
  elements.delete('none');
  notes.push({ kind: 'info', text: `扱える属性 ${elements.size} 種類。連携は属性を変えるほど倍率が伸びる。` });

  return notes;
}

export { JOBS, JOB_BY_ID };
