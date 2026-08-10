/**
 * data.js — ゲームバランスとコンテンツ定義
 *
 * ここを読むだけでゲーム設計が分かるように、数値と意味を一箇所へ集約している。
 * 「役職 10 種 × 4 人編成 = 戦い方が変わる」を成立させるため、
 * 各役職は「火力 / 耐久 / 回復 / 弱体 / 支援 / ブレイク」のどれに寄っているかを
 * role タグで明示している。
 */

/* ============================================================
 * 基本定数
 * ========================================================== */

export const CONST = {
  PARTY_SIZE: 4,

  /** ダメージ = ATK * power/100 * (DEF_K / (DEF_K + DEF)) */
  DEF_K: 100,
  /** ダメージ乱数の振れ幅（±） */
  VARIANCE: 0.07,
  /** 基礎クリティカル率とその倍率 */
  BASE_CRIT: 0.07,
  CRIT_MULT: 1.8,
  /** 弱点 / 耐性の倍率 */
  WEAK_MULT: 1.6,
  RESIST_MULT: 0.55,
  /** 防御コマンドの被ダメージ倍率 */
  GUARD_MULT: 0.38,

  /** ステータス補正の上下限（合計値） */
  STAT_MOD_MIN: -0.7,
  STAT_MOD_MAX: 1.5,

  /** 必殺技ゲージ */
  LB_MAX: 100,
  LB_ON_DEAL: 11,
  LB_ON_TAKE: 13,
  LB_ON_GUARD: 8,
  LB_ON_ALLY_DOWN: 22,
  LB_ON_LINK: 4,

  /** MP */
  MP_REGEN_PER_ROUND: 10,
  MP_ON_BASIC_ATTACK: 9,

  /**
   * コンボ（パーティ連携）
   *
   * 連携はラウンドをまたいで持続する。切れるのは
   *   ・誰かが「ぼうぎょ」を選んだとき
   *   ・味方が戦闘不能になったとき
   * の 2 つだけ。つまり「予兆が来た。防御して守るか、連携を伸ばして押し切るか」
   * という判断そのものがゲームの芯になる。
   */
  COMBO_SAME_ELEM: 0.03,
  COMBO_NEW_ELEM: 0.07,
  COMBO_SUPPORT: 0.025,
  COMBO_WEAK_BONUS: 0.05,
  COMBO_MULT_MAX: 1.65,
  /** この段数に到達した瞬間、パーティ連携の追撃が発生する */
  LINK_BURST_AT: [6, 13, 21, 30],
  LINK_BURST_POWER: [170, 280, 400, 560],

  /** ブレイク */
  BREAK_BASE: 1000,
  BREAK_GAIN_SCALE: 0.55,
  BREAK_WEAK_MULT: 2.0,
  BREAK_DECAY_PER_ROUND: 0.06,
  BREAK_THRESHOLD_GROWTH: 1.3,
  BREAK_DAMAGE_MULT: 1.55,

  /** 長期戦の抑止（膠着防止） */
  IMPATIENCE_FROM_ROUND: 20,
  IMPATIENCE_ATK_PER_ROUND: 0.08,

  /** 演出タイミング（ミリ秒 / ゲーム内時間） */
  T: {
    stepIn: 240,
    windup: 200,
    dash: 130,
    hitstop: 95,
    hitstopCrit: 150,
    afterHit: 260,
    perHit: 150,
    stepBack: 260,
    cast: 520,
    turnGap: 170,
  },
};

/* ============================================================
 * 属性
 * ========================================================== */

export const ELEMENTS = {
  slash:   { name: '斬', color: 0xdfe9ff, css: '#dfe9ff', physical: true },
  pierce:  { name: '突', color: 0xc9f4ff, css: '#c9f4ff', physical: true },
  blunt:   { name: '打', color: 0xffd9a8, css: '#ffd9a8', physical: true },
  fire:    { name: '火', color: 0xff7a3c, css: '#ff7a3c', physical: false },
  ice:     { name: '氷', color: 0x7fd6ff, css: '#7fd6ff', physical: false },
  thunder: { name: '雷', color: 0xffe64a, css: '#ffe64a', physical: false },
  wind:    { name: '風', color: 0x9dffc4, css: '#9dffc4', physical: false },
  light:   { name: '光', color: 0xfff3c4, css: '#fff3c4', physical: false },
  dark:    { name: '闇', color: 0xc08cff, css: '#c08cff', physical: false },
  none:    { name: '—', color: 0xffffff, css: '#ffffff', physical: false },
};

export const ELEMENT_KEYS = ['slash', 'pierce', 'blunt', 'fire', 'ice', 'thunder', 'wind', 'light', 'dark'];

/* ============================================================
 * 状態効果テンプレート
 * ========================================================== */

export const STATUS = {
  atkUp:    { name: '攻撃UP',  short: 'ATK▲', kind: 'buff',   stat: 'atk' },
  atkDown:  { name: '攻撃DOWN', short: 'ATK▼', kind: 'debuff', stat: 'atk' },
  defUp:    { name: '防御UP',  short: 'DEF▲', kind: 'buff',   stat: 'def' },
  defDown:  { name: '防御DOWN', short: 'DEF▼', kind: 'debuff', stat: 'def' },
  spdUp:    { name: '速度UP',  short: 'SPD▲', kind: 'buff',   stat: 'spd' },
  spdDown:  { name: '速度DOWN', short: 'SPD▼', kind: 'debuff', stat: 'spd' },
  burn:     { name: '火傷',    short: '火傷',  kind: 'dot' },
  poison:   { name: '毒',      short: '毒',    kind: 'dot' },
  regen:    { name: '再生',    short: '再生',  kind: 'hot' },
  barrier:  { name: 'バリア',  short: '盾',    kind: 'shield' },
  mark:     { name: '弱点露呈', short: 'MARK', kind: 'debuff' },
  guardUp:  { name: '軽減',    short: '軽減',  kind: 'buff' },
  taunt:    { name: '挑発',    short: '挑発',  kind: 'buff' },
};

/* ============================================================
 * 役職（10 種）
 *
 * stats: hp / atk / def / spd / mp
 * skills: 3 つ + 必殺技 1 つ。通常攻撃は basic。
 * ========================================================== */

/** 通常攻撃の共通ひな型 */
const basic = (o) => ({
  id: o.id, name: o.name, mp: 0, kind: o.kind || 'attack',
  target: o.target || 'boss', element: o.element, power: o.power,
  hits: o.hits || 1, breakRate: o.breakRate ?? 1.0, crit: o.crit || 0,
  anim: o.anim || 'melee', fx: o.fx || o.element,
  desc: o.desc, effects: o.effects || [], basic: true,
});

const skill = (o) => ({
  id: o.id, name: o.name, mp: o.mp, kind: o.kind || 'attack',
  target: o.target || 'boss', element: o.element || 'none', power: o.power || 0,
  hits: o.hits || 1, breakRate: o.breakRate ?? 1.0, crit: o.crit || 0,
  pierceDef: o.pierceDef || 0, anim: o.anim || 'melee', fx: o.fx || o.element || 'buff',
  desc: o.desc, effects: o.effects || [], special: o.special || null,
  ult: !!o.ult,
});

/** 効果ヘルパー */
const eff = {
  stat: (id, mul, turns, to = 'target') => ({ type: 'status', status: id, mul, turns, to }),
  dot: (id, ratio, turns, to = 'target', chance = 1) => ({ type: 'status', status: id, ratio, turns, to, chance }),
  shield: (value, turns, to = 'allAllies') => ({ type: 'status', status: 'barrier', value, turns, to }),
  mark: (mul, turns) => ({ type: 'status', status: 'mark', mul, turns, to: 'target' }),
  heal: (power, to = 'target') => ({ type: 'heal', power, to }),
  mp: (value, to = 'target') => ({ type: 'mp', value, to }),
  lb: (value, to = 'target') => ({ type: 'lb', value, to }),
  cleanse: (to = 'allAllies') => ({ type: 'cleanse', to }),
  dispel: () => ({ type: 'dispel', to: 'target' }),
  selfHpCost: (ratio) => ({ type: 'selfHpCost', ratio }),
  revive: (ratio) => ({ type: 'revive', ratio }),
  reveal: () => ({ type: 'reveal' }),
};

export const JOBS = [
  {
    id: 'swordsman', name: '剣士', role: 'アタッカー', tagline: 'コンボの起点になる万能剣',
    color: 0x63b3ff, accent: '#63b3ff',
    art: { skin: '#f6c9a0', hair: '#3c5e9e', outfit: '#3f6fbf', accent: '#e8eef8', metal: '#d9e2f2', head: 'band', weapon: 'sword', cape: '#2a4c8a' },
    stats: { hp: 900, atk: 640, def: 62, spd: 58, mp: 60 },
    passive: { id: 'combo_edge', name: '連撃の心得', desc: 'コンボ2以上のとき与ダメージ+15%' },
    basic: basic({ id: 'sw_atk', name: '斬りつけ', element: 'slash', power: 62, desc: '素早い袈裟斬り。' }),
    skills: [
      skill({ id: 'sw_double', name: '二段斬り', mp: 12, element: 'slash', power: 44, hits: 2, breakRate: 1.2, desc: '斬×2。ブレイク値を稼ぎやすい。' }),
      skill({ id: 'sw_helm', name: '兜割り', mp: 18, element: 'blunt', power: 108, breakRate: 1.4, effects: [eff.stat('defDown', 0.25, 3)], desc: '打。ボスの防御を25%下げる(3T)。' }),
      skill({ id: 'sw_gale', name: '疾風剣', mp: 16, element: 'wind', power: 80, effects: [eff.stat('spdUp', 0.3, 3, 'self')], desc: '風。自分の素早さ+30%(3T)。属性を変えて連携を繋ぐ。' }),
    ],
    ult: skill({ id: 'sw_ult', name: '剣聖・無銘斬', mp: 0, ult: true, element: 'slash', power: 88, hits: 4, breakRate: 2.0, crit: 0.2, anim: 'ultMelee', desc: '斬×4の連続剣。' }),
  },

  {
    id: 'mage', name: '魔法使い', role: '属性砲台', tagline: '弱点を突けば火力は最強',
    color: 0xc08cff, accent: '#c08cff',
    art: { skin: '#f2c49a', hair: '#7a4fd6', outfit: '#6d3fd0', accent: '#ffd76a', metal: '#c9a2ff', head: 'wizhat', weapon: 'staff', cape: '#4c2a94' },
    stats: { hp: 640, atk: 780, def: 38, spd: 50, mp: 120 },
    passive: { id: 'mana_flow', name: '魔力循環', desc: '弱点を突いたとき与ダメージ+15%・MP+10' },
    basic: basic({ id: 'mg_atk', name: '魔力弾', element: 'none', power: 58, anim: 'ranged', fx: 'arcane', desc: '無属性の魔力弾。' }),
    skills: [
      skill({ id: 'mg_fire', name: 'ファイアボルト', mp: 16, element: 'fire', power: 120, anim: 'cast', effects: [eff.dot('burn', 0.022, 3, 'target', 0.6)], desc: '火。60%で火傷(継続ダメージ)。' }),
      skill({ id: 'mg_ice', name: 'アイスニードル', mp: 16, element: 'ice', power: 54, hits: 2, anim: 'cast', effects: [eff.stat('spdDown', 0.2, 3)], desc: '氷×2。ボスの素早さ-20%(3T)。' }),
      skill({ id: 'mg_thunder', name: 'サンダーブレイク', mp: 26, element: 'thunder', power: 138, breakRate: 1.8, anim: 'cast', desc: '雷。ブレイク値を大きく削る。' }),
    ],
    ult: skill({ id: 'mg_ult', name: 'メギド・カタストロフ', mp: 0, ult: true, element: 'fire', power: 380, breakRate: 1.4, anim: 'ultCast', effects: [eff.mp(20, 'allAllies')], desc: '超高温の大爆発。味方全体のMPも回復。' }),
  },

  {
    id: 'warrior', name: '戦士', role: '重量アタッカー', tagline: '追い詰められるほど強い',
    color: 0xff8a5c, accent: '#ff8a5c',
    art: { skin: '#e8a878', hair: '#b0421f', outfit: '#8c4326', accent: '#ffb26b', metal: '#cfd6de', head: 'horn', weapon: 'axe', cape: null },
    stats: { hp: 1180, atk: 700, def: 70, spd: 34, mp: 40 },
    passive: { id: 'last_stand', name: '背水', desc: '自分のHPが50%以下のとき与ダメージ+30%' },
    basic: basic({ id: 'wr_atk', name: '打ちつけ', element: 'blunt', power: 66, desc: '斧の重い一撃。' }),
    skills: [
      skill({ id: 'wr_smash', name: 'パワースマッシュ', mp: 14, element: 'blunt', power: 155, breakRate: 1.3, effects: [eff.selfHpCost(0.08)], desc: '打。自分のHPを8%消費する大振り。' }),
      skill({ id: 'wr_quake', name: '大地割り', mp: 20, element: 'blunt', power: 98, breakRate: 2.3, desc: '打。ブレイク特化の地割り。' }),
      skill({ id: 'wr_roar', name: '雄叫び', mp: 12, kind: 'buff', target: 'allAllies', element: 'none', anim: 'support', fx: 'buff', effects: [eff.stat('atkUp', 0.2, 3, 'allAllies'), eff.stat('taunt', 1, 2, 'self')], desc: '味方全体のATK+20%(3T)。自分が狙われやすくなる。' }),
    ],
    ult: skill({ id: 'wr_ult', name: '滅殺・剛拳乱舞', mp: 0, ult: true, element: 'blunt', power: 128, hits: 3, breakRate: 2.5, anim: 'ultMelee', effects: [eff.selfHpCost(0.12)], desc: '打×3の乱打。自分のHPを12%消費。' }),
  },

  {
    id: 'priest', name: '僧侶', role: 'ヒーラー', tagline: '全滅を防ぐ生命線',
    color: 0xffe8a8, accent: '#ffe8a8',
    art: { skin: '#f8d0ab', hair: '#f0e2c0', outfit: '#f2f0e6', accent: '#ffd45e', metal: '#ffe9a8', head: 'hood', weapon: 'rod', cape: '#dcd4c0' },
    stats: { hp: 780, atk: 520, def: 50, spd: 46, mp: 130 },
    passive: { id: 'prayer', name: '祈りの加護', desc: 'ラウンド開始時、最もHPが低い味方をHP4%回復' },
    basic: basic({ id: 'pr_atk', name: '聖なる一撃', element: 'light', power: 56, fx: 'light', desc: '光を纏う杖打。' }),
    skills: [
      skill({ id: 'pr_heal', name: 'ヒール', mp: 14, kind: 'heal', target: 'ally', element: 'none', anim: 'support', fx: 'heal', effects: [eff.heal(112)], desc: '味方1人のHPを回復。' }),
      skill({ id: 'pr_ward', name: '聖なる守り', mp: 20, kind: 'buff', target: 'allAllies', element: 'none', anim: 'support', fx: 'holy', effects: [eff.stat('defUp', 0.35, 2, 'allAllies'), eff.shield(190, 2, 'allAllies')], desc: '全体DEF+35%(2T)＋190のバリア。予兆が出たら使い時。' }),
      skill({ id: 'pr_res', name: 'リザレクト', mp: 30, kind: 'revive', target: 'allyDead', element: 'none', anim: 'support', fx: 'holy', effects: [eff.revive(0.6)], desc: '戦闘不能の味方をHP60%で復活。' }),
    ],
    ult: skill({ id: 'pr_ult', name: '神威・楽園の光', mp: 0, ult: true, kind: 'heal', target: 'allAllies', element: 'none', anim: 'ultSupport', fx: 'holy', effects: [eff.heal(175, 'allAllies'), eff.cleanse('allAllies'), eff.lb(20, 'allAllies')], desc: '全体大回復＋状態異常全解除＋全員のゲージ+20。' }),
  },

  {
    id: 'thief', name: '盗賊', role: '弱体・ブレイク', tagline: '速さで場を作る崩し役',
    color: 0x8affc0, accent: '#8affc0',
    art: { skin: '#e9b98d', hair: '#2f7f5b', outfit: '#26694c', accent: '#8affc0', metal: '#b9c6cf', head: 'scarf', weapon: 'dagger', cape: '#1c4f3a' },
    stats: { hp: 720, atk: 560, def: 44, spd: 88, mp: 70 },
    passive: { id: 'first_strike', name: '先手必勝', desc: 'ラウンドで最初に行動したとき与ダメージ+20%' },
    basic: basic({ id: 'th_atk', name: '二連刺突', element: 'pierce', power: 26, hits: 2, desc: '突×2の素早い刺突。' }),
    skills: [
      skill({ id: 'th_poison', name: '毒牙', mp: 12, element: 'pierce', power: 68, effects: [eff.dot('poison', 0.016, 4)], desc: '突。毒(4T)。長期戦でじわじわ効く。' }),
      skill({ id: 'th_bind', name: '影縫い', mp: 16, element: 'dark', power: 86, effects: [eff.stat('atkDown', 0.25, 3)], desc: '闇。ボスのATK-25%(3T)。被害を大きく減らせる。' }),
      skill({ id: 'th_vital', name: '急所突き', mp: 18, element: 'pierce', power: 94, crit: 0.45, breakRate: 2.0, desc: '突。高いクリティカル率とブレイク値。' }),
    ],
    ult: skill({ id: 'th_ult', name: '千手・影乱舞', mp: 0, ult: true, element: 'pierce', power: 62, hits: 6, breakRate: 3.0, anim: 'ultMelee', desc: '突×6の乱舞。ブレイクゲージを一気に削る。' }),
  },

  {
    id: 'archer', name: '弓使い', role: '弱点看破', tagline: '弱点を暴いて全員の火力を上げる',
    color: 0xa8e05f, accent: '#a8e05f',
    art: { skin: '#f0c49a', hair: '#c9a227', outfit: '#5f8c3a', accent: '#d7f07a', metal: '#c8b06a', head: 'feather', weapon: 'bow', cape: '#3f6b28' },
    stats: { hp: 740, atk: 660, def: 46, spd: 72, mp: 80 },
    passive: { id: 'hawk_eye', name: '鷹の目', desc: 'クリティカル率+12%・弱点ダメージ+20%' },
    basic: basic({ id: 'ar_atk', name: '射撃', element: 'pierce', power: 62, anim: 'ranged', desc: '狙いすました一射。' }),
    skills: [
      skill({ id: 'ar_pierce', name: '貫通矢', mp: 14, element: 'pierce', power: 114, pierceDef: 0.5, anim: 'ranged', desc: '突。防御力を50%無視する。' }),
      skill({ id: 'ar_scan', name: '看破の矢', mp: 10, element: 'none', power: 30, anim: 'ranged', fx: 'scan', effects: [eff.reveal(), eff.mark(0.2, 3)], desc: '隠された弱点を1つ暴き、被ダメージ+20%(3T)。' }),
      skill({ id: 'ar_rain', name: '五月雨撃ち', mp: 22, element: 'wind', power: 40, hits: 4, anim: 'ranged', breakRate: 1.3, desc: '風×4の連射。' }),
    ],
    ult: skill({ id: 'ar_ult', name: '天穿・流星の矢', mp: 0, ult: true, element: 'pierce', power: 350, pierceDef: 1.0, breakRate: 1.5, anim: 'ultRanged', desc: '防御を完全に無視する一射。' }),
  },

  {
    id: 'knight', name: '騎士', role: '守り', tagline: '仲間を庇い、全滅を遠ざける',
    color: 0xd0d8e8, accent: '#d0d8e8',
    art: { skin: '#eec49b', hair: '#8c93a8', outfit: '#8f9bb3', accent: '#5fa8ff', metal: '#e3e9f5', head: 'helm', weapon: 'lance', cape: '#3a5bb0', eye: '#7fd6ff' },
    stats: { hp: 1250, atk: 480, def: 96, spd: 40, mp: 70 },
    passive: { id: 'guardian', name: '守護の誓い', desc: 'HP30%以下の味方への単体攻撃を1ラウンド1回かばう' },
    basic: basic({ id: 'kn_atk', name: 'ランス突き', element: 'pierce', power: 54, desc: '構えたまま突く。' }),
    skills: [
      skill({ id: 'kn_bash', name: 'シールドバッシュ', mp: 12, element: 'blunt', power: 80, breakRate: 1.9, effects: [eff.stat('atkDown', 0.15, 2)], desc: '打。ブレイク値＋ボスATK-15%(2T)。' }),
      skill({ id: 'kn_taunt', name: '挑発', mp: 8, kind: 'buff', target: 'self', element: 'none', anim: 'support', fx: 'buff', effects: [eff.stat('taunt', 1, 2, 'self'), eff.stat('defUp', 0.5, 2, 'self')], desc: '自分に攻撃を集める。DEF+50%(2T)。' }),
      skill({ id: 'kn_wall', name: '鉄壁の陣', mp: 22, kind: 'buff', target: 'allAllies', element: 'none', anim: 'support', fx: 'holy', effects: [eff.stat('defUp', 0.3, 2, 'allAllies'), eff.stat('guardUp', 0.3, 1, 'allAllies')], desc: '全体DEF+30%(2T)＋被ダメージ30%軽減(1T)。' }),
    ],
    ult: skill({ id: 'kn_ult', name: '聖盾・不滅の城壁', mp: 0, ult: true, element: 'blunt', power: 190, anim: 'ultMelee', fx: 'holy', effects: [eff.shield(420, 3, 'allAllies'), eff.heal(9999, 'self')], desc: '全体に420のバリア＋自分は全回復。反撃の一撃も入る。' }),
  },

  {
    id: 'bard', name: '吟遊詩人', role: '支援', tagline: 'パーティ全体を底上げする',
    color: 0xffa8d8, accent: '#ffa8d8',
    art: { skin: '#f7cba6', hair: '#e06aa8', outfit: '#c44f92', accent: '#ffd9ef', metal: '#f0c46a', head: 'cap', weapon: 'lute', cape: '#8e3468' },
    stats: { hp: 800, atk: 500, def: 54, spd: 64, mp: 110 },
    passive: { id: 'war_song', name: '戦場の詩', desc: 'ラウンド開始時、味方全体のMPを8回復' },
    basic: basic({ id: 'bd_atk', name: '音撃', element: 'none', power: 52, anim: 'ranged', fx: 'arcane', effects: [eff.mp(10, 'allAllies')], desc: '衝撃波。味方全体のMP+10。' }),
    skills: [
      skill({ id: 'bd_brave', name: '勇気の歌', mp: 16, kind: 'buff', target: 'allAllies', element: 'none', anim: 'support', fx: 'buff', effects: [eff.stat('atkUp', 0.25, 3, 'allAllies')], desc: '全体ATK+25%(3T)。開幕に強い。' }),
      skill({ id: 'bd_swift', name: '疾走の歌', mp: 16, kind: 'buff', target: 'allAllies', element: 'none', anim: 'support', fx: 'buff', effects: [eff.stat('spdUp', 0.35, 3, 'allAllies')], desc: '全体SPD+35%(3T)。行動順が味方有利になる。' }),
      skill({ id: 'bd_discord', name: '不協和音', mp: 18, element: 'dark', power: 90, breakRate: 1.6, effects: [eff.dispel()], desc: '闇。ボスの強化を1つ打ち消す。' }),
    ],
    ult: skill({ id: 'bd_ult', name: '終焉序曲・英雄譚', mp: 0, ult: true, kind: 'buff', target: 'allAllies', element: 'none', anim: 'ultSupport', fx: 'buff', effects: [eff.stat('atkUp', 0.4, 3, 'allAllies'), eff.lb(35, 'allAllies'), eff.mp(9999, 'allAllies')], desc: '全体ATK+40%(3T)・MP全回復・全員のゲージ+35。' }),
  },

  {
    id: 'alchemist', name: '錬金術師', role: '弱体・爆撃', tagline: '道具とデバフで盤面を作る',
    color: 0x6fe6d8, accent: '#6fe6d8',
    art: { skin: '#f0c8a4', hair: '#2f8f86', outfit: '#2c7f77', accent: '#8ff5e6', metal: '#c6d4d8', head: 'goggles', weapon: 'flask', cape: null },
    stats: { hp: 760, atk: 620, def: 48, spd: 54, mp: 100 },
    passive: { id: 'concoct', name: '調合の心得', desc: 'アイテムの効果+50%、使用時に自分のMP+15' },
    basic: basic({ id: 'al_atk', name: '投擲', element: 'blunt', power: 58, anim: 'ranged', desc: 'フラスコを投げつける。' }),
    skills: [
      skill({ id: 'al_bomb', name: 'フレイムボム', mp: 18, element: 'fire', power: 126, anim: 'ranged', fx: 'fire', effects: [eff.dot('burn', 0.02, 3, 'target', 0.7)], desc: '火。70%で火傷。' }),
      skill({ id: 'al_acid', name: '酸の霧', mp: 16, element: 'none', power: 42, anim: 'ranged', fx: 'acid', effects: [eff.stat('defDown', 0.3, 3)], desc: 'ボスのDEF-30%(3T)。全員の火力が跳ね上がる。' }),
      skill({ id: 'al_elixir', name: 'エリクサー弾', mp: 14, kind: 'heal', target: 'ally', element: 'none', anim: 'support', fx: 'heal', effects: [eff.heal(84), eff.stat('atkUp', 0.2, 3)], desc: '味方1人を回復＋ATK+20%(3T)。' }),
    ],
    ult: skill({ id: 'al_ult', name: '禁忌錬成・賢者の劫火', mp: 0, ult: true, element: 'fire', power: 335, anim: 'ultCast', effects: [eff.stat('defDown', 0.3, 3), eff.stat('atkDown', 0.2, 3), eff.heal(60, 'allAllies')], desc: '火の大爆発＋強力な弱体＋味方全体を少し回復。' }),
  },

  {
    id: 'jester', name: '道化師', role: '運・ブレイク', tagline: '博打だが噛み合うと爆発する',
    color: 0xff6f9c, accent: '#ff6f9c',
    art: { skin: '#f8d2b0', hair: '#ff5f8f', outfit: '#7a3fb0', accent: '#ffe14a', metal: '#ffd0e2', head: 'jester', weapon: 'baton', cape: '#4f2578' },
    stats: { hp: 820, atk: 600, def: 46, spd: 76, mp: 90 },
    passive: { id: 'whimsy', name: '気まぐれ', desc: '行動ごとに20%で効果2倍、10%で効果半減' },
    basic: basic({ id: 'js_atk', name: 'ジャグリング', element: 'blunt', power: 24, hits: 2, anim: 'ranged', desc: '打×2。何が飛んでくるか分からない。' }),
    skills: [
      skill({ id: 'js_trick', name: 'トリックショット', mp: 16, element: 'random', power: 112, anim: 'ranged', fx: 'arcane', desc: '属性ランダム。弱点を引けば大ダメージ。' }),
      skill({ id: 'js_chaos', name: '混沌の笑い', mp: 18, element: 'dark', power: 72, breakRate: 2.2, special: 'randomDebuff2', desc: '闇。ランダムな弱体を2つ付与＋高いブレイク値。' }),
      skill({ id: 'js_wild', name: 'ワイルドカード', mp: 20, kind: 'special', target: 'none', element: 'none', anim: 'support', fx: 'arcane', special: 'wildcard', desc: '全体回復／全体強化／特大ダメージ／ゲージ大回復のどれかが起きる。' }),
    ],
    ult: skill({ id: 'js_ult', name: '大博打・運命のルーレット', mp: 0, ult: true, element: 'random', power: 320, breakRate: 3.0, anim: 'ultCast', special: 'roulette', desc: '威力が大きく振れる一撃。当たれば戦況が変わる。' }),
  },
];

export const JOB_BY_ID = Object.fromEntries(JOBS.map((j) => [j.id, j]));

/* ============================================================
 * 道具（パーティ共有・戦闘中のみ）
 * ========================================================== */

export const ITEMS = [
  { id: 'herb', name: '薬草', count: 4, target: 'ally', fx: 'heal', desc: '味方1人のHPを340回復', effects: [{ type: 'healFlat', value: 340 }] },
  { id: 'dew', name: '女神の雫', count: 2, target: 'allAllies', fx: 'heal', desc: '味方全体のHPを230回復', effects: [{ type: 'healFlat', value: 230, to: 'allAllies' }] },
  { id: 'nut', name: '魔法の実', count: 2, target: 'ally', fx: 'buff', desc: '味方1人のMPを55回復', effects: [{ type: 'mp', value: 55 }] },
  { id: 'seed', name: '力の種', count: 1, target: 'ally', fx: 'buff', desc: '味方1人のATK+35%(3T)', effects: [{ type: 'status', status: 'atkUp', mul: 0.35, turns: 3, to: 'target' }] },
  { id: 'feather', name: '復活の羽', count: 2, target: 'allyDead', fx: 'holy', desc: '戦闘不能の味方をHP50%で復活', effects: [{ type: 'revive', ratio: 0.5 }] },
  { id: 'flash', name: '閃光弾', count: 1, target: 'boss', fx: 'light', desc: 'ボスのATK-30%(2T)', effects: [{ type: 'status', status: 'atkDown', mul: 0.3, turns: 2, to: 'target' }] },
];

/* ============================================================
 * ボス：厄災竜ヴァルガロス
 * ========================================================== */

export const BOSS = {
  id: 'valgaros',
  name: '厄災竜ヴァルガロス',
  shortName: 'VALGAROS',
  base: { hp: 42000, atk: 770, def: 62, spd: 52 },

  /** フェーズ境界（HP割合）と強化内容 */
  phases: [
    { id: 1, name: 'PHASE 1', label: '静かな威圧', at: 1.0, atkMul: 1.0, defMul: 1.0, spdMul: 1.0, extraActions: 0, tint: 0x7a5cff },
    { id: 2, name: 'PHASE 2', label: '憤怒', at: 0.70, atkMul: 1.18, defMul: 1.0, spdMul: 1.1, extraActions: 0, tint: 0xff6a3c },
    { id: 3, name: 'PHASE 3', label: '暴走', at: 0.40, atkMul: 1.3, defMul: 1.05, spdMul: 1.2, extraActions: 1, tint: 0xff2f5e },
    { id: 4, name: 'FINAL PHASE', label: '終焉', at: 0.15, atkMul: 1.5, defMul: 1.1, spdMul: 1.35, extraActions: 1, tint: 0xffe14a, breakResist: 0.7 },
  ],

  /** 行動表。phase はその行動が解禁されるフェーズ。 */
  actions: [
    { id: 'claw', name: '爪撃', phase: 1, target: 'one', element: 'slash', power: 64, weight: 30, desc: '単体攻撃' },
    { id: 'tail', name: '尾薙ぎ', phase: 1, target: 'one', element: 'blunt', power: 56, weight: 22,
      effects: [{ type: 'status', status: 'defDown', mul: 0.15, turns: 2 }], desc: '単体＋防御ダウン' },
    { id: 'breath', name: '業火のブレス', phase: 1, target: 'all', element: 'fire', power: 46, weight: 18,
      effects: [{ type: 'status', status: 'burn', ratio: 0.02, turns: 2, chance: 0.5 }], desc: '全体＋火傷' },
    { id: 'intimidate', name: '威圧の咆哮', phase: 1, target: 'all', element: 'none', power: 0, weight: 10,
      effects: [{ type: 'status', status: 'atkDown', mul: 0.18, turns: 2 }], desc: '全体ATKダウン' },

    { id: 'twinclaw', name: '双爪連撃', phase: 2, target: 'one', element: 'slash', power: 42, hits: 2, weight: 26, desc: '単体×2' },
    { id: 'curse_eye', name: '呪詛の眼', phase: 2, target: 'one', element: 'dark', power: 34, weight: 18,
      effects: [{ type: 'status', status: 'mark', mul: 0.3, turns: 3 }, { type: 'status', status: 'spdDown', mul: 0.25, turns: 3 }], desc: '単体＋弱体' },
    { id: 'wingstorm', name: '双翼の嵐', phase: 2, target: 'all', element: 'wind', power: 52, weight: 16, desc: '全体攻撃' },

    { id: 'fangstorm', name: '竜牙嵐', phase: 3, target: 'all', element: 'pierce', power: 60, weight: 22,
      effects: [{ type: 'status', status: 'defDown', mul: 0.2, turns: 2 }], desc: '全体＋防御ダウン' },
    { id: 'devour', name: '生命喰らい', phase: 3, target: 'one', element: 'dark', power: 92, drain: 0.4, weight: 22, desc: '単体大＋吸収' },
    { id: 'purge', name: '厄災の波動', phase: 3, target: 'all', element: 'dark', power: 40, weight: 12,
      selfCleanse: true, effects: [{ type: 'dispelAlly' }], desc: '味方の強化を打ち消す' },
  ],

  /** 予兆つき大技（チャージ → 次ラウンドに発動） */
  charges: [
    { id: 'doom_roar', name: '滅びの咆哮', phase: 2, target: 'all', element: 'dark', power: 130,
      warn: '全体に特大ダメージ！ 防御・回復・バリアで備えろ！', weight: 30 },
    { id: 'cataclysm', name: '天地崩壊', phase: 3, target: 'all', element: 'fire', power: 152, selfCleanse: true,
      warn: '全体に壊滅的ダメージ！ ブレイクできれば阻止できる！', weight: 34 },
    { id: 'execution', name: '断罪の顎', phase: 3, target: 'lowest', element: 'slash', power: 260,
      warn: '最もHPの低い味方を喰らう！ 回復かバリアで守れ！', weight: 22 },
    { id: 'end_flame', name: '終焉の炎', phase: 4, target: 'all', element: 'fire', power: 178,
      warn: '全滅級の炎！ 全力で耐えろ！', weight: 40 },
  ],

  /** 戦闘ごとに 1 つ抽選される特性 */
  traits: [
    { id: 'steel', name: '鋼の鱗', desc: '防御力が非常に高い。弱体で削ろう。', defMul: 1.32 },
    { id: 'gale', name: '疾風の翼', desc: '素早く、たまに先制で追撃してくる。', spdMul: 1.4, preempt: 0.22 },
    { id: 'curse', name: '呪術の眼', desc: '状態異常を付けてくる確率が高い。', statusMul: 2.0 },
    { id: 'regen', name: '不死の再生', desc: '毎ラウンド最大HPの1.2%を回復する。', regen: 0.012 },
    { id: 'wrath', name: '憤怒の血', desc: 'HPが減るほど攻撃力が上がる。', wrath: 0.45 },
    { id: 'nullmagic', name: '魔喰らい', desc: '魔法ダメージを30%軽減。物理で殴れ。', magicCut: 0.3, physUp: 0.1 },
    { id: 'hardcore', name: '硬芯', desc: 'ブレイクしにくいが、ブレイク時の報酬が大きい。', breakResist: 1.45, breakBonus: 0.35 },
  ],

  /** 戦場ルール（毎戦ランダム、なしもあり） */
  rules: [
    { id: 'none', name: '静穏の戦場', desc: '特別な効果はない。' },
    { id: 'mana', name: '豊穣のマナ', desc: 'MP回復量が2倍。' , mpMul: 2 },
    { id: 'spirit', name: '闘気の渦', desc: '必殺技ゲージの上昇が2倍。', lbMul: 2 },
    { id: 'silence', name: '静寂の呪い', desc: '道具が使えない。', noItems: true },
    { id: 'blade', name: '刃の嵐', desc: '全員(ボス含む)ATK+15% / DEF-15%。', bladeStorm: true },
    { id: 'fragile', name: '罅割れた鱗', desc: 'ブレイクに必要な値が25%少ない。', breakMul: 0.75 },
  ],
};

/** 難易度 */
export const DIFFICULTIES = [
  { id: 'normal', name: 'NORMAL', desc: '標準。初見はここから。', hpMul: 1.0, atkMul: 1.0, scoreMul: 1.0 },
  { id: 'hard', name: 'HARD', desc: 'HP+30% / 攻撃+18%。勝利で解放。', hpMul: 1.3, atkMul: 1.18, scoreMul: 1.6, locked: true },
  { id: 'nightmare', name: 'NIGHTMARE', desc: 'HP+65% / 攻撃+38% / 常時2回行動。', hpMul: 1.65, atkMul: 1.38, extraAction: true, scoreMul: 2.4, locked: true },
];

/** 名前の初期候補（プレイヤーが自由に上書きできる） */
export const DEFAULT_NAMES = ['アレン', 'ミラ', 'ゴウ', 'リコ', 'セラ', 'カイ', 'ノア', 'ユキ'];

/** ランク判定 */
export function rankOf(score) {
  if (score >= 13000) return 'S';
  if (score >= 10500) return 'A';
  if (score >= 8000) return 'B';
  if (score >= 5500) return 'C';
  return 'D';
}
