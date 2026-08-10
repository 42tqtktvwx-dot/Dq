/**
 * storage.js — localStorage による永続化
 * 端末のプライベートモード等で例外が出ても、ゲームが止まらないよう全て安全側に倒す。
 */

const KEY = 'brp.save.v1';

const DEFAULT_SAVE = {
  settings: { bgm: 0.55, sfx: 0.8, shake: true, speed: 1 },
  /** 直近のパーティ編成（人数選択画面から復元） */
  lastParty: null,
  /** 入力済みプレイヤー名の履歴（サジェスト用） */
  nameHistory: [],
  stats: { battles: 0, wins: 0, losses: 0, bestScore: 0, bestRank: '-', bestTimeSec: 0, maxCombo: 0, totalBreaks: 0 },
  unlocked: { hard: false, nightmare: false },
  /** 最後に選んだ難易度 */
  difficulty: 'normal',
};

function deepMerge(base, over) {
  if (!over || typeof over !== 'object') return base;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over)) {
    const b = base ? base[k] : undefined;
    const o = over[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && o && typeof o === 'object' && !Array.isArray(o)
      ? deepMerge(b, o) : o;
  }
  return out;
}

let cache = null;

export function load() {
  if (cache) return cache;
  let parsed = null;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  cache = deepMerge(DEFAULT_SAVE, parsed);
  return cache;
}

export function save(patch) {
  const data = deepMerge(load(), patch || {});
  cache = data;
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* 容量不足・プライベートモード等。ゲーム進行は継続する。 */
  }
  return cache;
}

export function resetSave() {
  cache = null;
  try { localStorage.removeItem(KEY); } catch { /* noop */ }
  return load();
}

/** 名前履歴に追加（重複排除・最大12件） */
export function rememberName(name) {
  const n = (name || '').trim();
  if (!n) return;
  const data = load();
  const hist = [n, ...data.nameHistory.filter((x) => x !== n)].slice(0, 12);
  save({ nameHistory: hist });
}

/** 戦闘結果を反映 */
export function recordResult({ won, score, rank, timeSec, maxCombo, breaks, difficulty }) {
  const s = load().stats;
  const patch = {
    stats: {
      battles: s.battles + 1,
      wins: s.wins + (won ? 1 : 0),
      losses: s.losses + (won ? 0 : 1),
      bestScore: Math.max(s.bestScore, score),
      bestRank: pickBetterRank(s.bestRank, rank),
      bestTimeSec: won && (s.bestTimeSec === 0 || timeSec < s.bestTimeSec) ? Math.round(timeSec) : s.bestTimeSec,
      maxCombo: Math.max(s.maxCombo, maxCombo),
      totalBreaks: s.totalBreaks + breaks,
    },
  };
  if (won) {
    patch.unlocked = { hard: true };
    if (difficulty === 'hard' || difficulty === 'nightmare') patch.unlocked.nightmare = true;
  }
  return save(patch);
}

const RANK_ORDER = ['-', 'D', 'C', 'B', 'A', 'S'];
function pickBetterRank(a, b) {
  return RANK_ORDER.indexOf(b) > RANK_ORDER.indexOf(a) ? b : a;
}
