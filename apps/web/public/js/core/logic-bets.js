/**
 * 纯逻辑层：所有"算一算"的事情都放这里，不碰 DOM、不碰网络，方便直接单测。
 *
 * 关键语义（与 docs/protocol.md 一致）：
 *   - bet / raise 的 amount 是"本街下注到的目标总额"，不是增量
 *   - 所有金额都是整数
 *   - raise 的目标必须 ≥ currentBet + minRaise
 */

import { MAX_SEATS, BUY_IN_BB, MAX_BUY_IN_UNITS, BLIND_LEVELS } from './constants.js';


/** 位置顺序（按人数压缩），与 poker-engine/positions.js 一致 */
const POSITION_TABLE = {
  2: ['BTN', 'BB'],
  3: ['BTN', 'SB', 'BB'],
  4: ['BTN', 'SB', 'BB', 'UTG'],
  5: ['BTN', 'SB', 'BB', 'UTG', 'CO'],
  6: ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'],
};

/**
 * 按**桌子快照**算每个座位的位次名（不需要有进行中的手牌，等候室也能用）
 * 按钮位可能停在空座位上（还没开过手）→ 顺延到其后第一个有人坐的座位
 * @param {any} snapshot TableSnapshot
 * @returns {Map<number, string>} seat -> BTN/SB/BB/UTG/HJ/CO
 */
export function tablePositions(snapshot) {
  /** @type {Map<number, string>} */
  const map = new Map();
  const seats = (snapshot?.seats ?? [])
    .filter((s) => s.userId)
    .map((s) => s.seat)
    .sort((a, b) => a - b);
  const n = seats.length;
  const table = POSITION_TABLE[n];
  if (!table) return map;

  let btnIdx = seats.indexOf(snapshot.buttonSeat);
  if (btnIdx < 0) {
    const nextSeat = seats.find((s) => s > snapshot.buttonSeat);
    btnIdx = seats.indexOf(nextSeat ?? seats[0]);
  }
  seats.forEach((seat, i) => {
    map.set(seat, table[(((i - btnIdx) % n) + n) % n]);
  });
  return map;
}

/**
 * 某个座位的位次名（空座位返回空串）
 * @param {any} snapshot
 * @param {number|null} seat
 * @returns {string}
 */
export function tablePositionOf(snapshot, seat) {
  if (seat == null) return '';
  return tablePositions(snapshot).get(seat) ?? '';
}

/** 快捷按钮上的金额简写（与 core/format.js 的 chips() 同规则，此处自持以便纯逻辑单测） */
function shortChips(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '0';
  if (v < 1000) return String(Math.floor(v));
  if (v < 1_000_000) {
    const k = v / 1000;
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  const m = v / 1_000_000;
  return m >= 100 ? `${Math.round(m)}m` : `${m.toFixed(1).replace(/\.0$/, '')}m`;
}

/* ------------------------------------------------------------------ *
 * 桌子 / 房间
 * ------------------------------------------------------------------ */

const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * 生成牌局 ID：易读、无歧义字符（去掉 i l o 0 1）
 * @param {number} [len]
 * @returns {string}
 */
export function makeRoomId(len = 6) {
  let out = '';
  const buf = new Uint32Array(len);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 0xffffffff);
  }
  for (let i = 0; i < len; i++) out += ID_ALPHABET[buf[i] % ID_ALPHABET.length];
  return out;
}

export const ROOM_ID_RE = /^[A-Za-z0-9_-]{2,32}$/;

/**
 * @param {string} raw
 * @returns {boolean}
 */
export function isValidRoomId(raw) {
  return ROOM_ID_RE.test(String(raw ?? '').trim());
}

/**
 * 把用户输入规范化成 tableId（支持直接粘贴整条分享链接）
 * @param {string} raw
 * @returns {string}
 */
export function normalizeRoomInput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const fromQuery = /[?&]table=([A-Za-z0-9_-]+)/.exec(text);
  if (fromQuery) return fromQuery[1];
  const fromHash = /#\/?table\/([A-Za-z0-9_-]+)/.exec(text);
  if (fromHash) return fromHash[1];
  return text;
}

/**
 * 生成分享链接
 * @param {string} baseUrl
 * @param {string} tableId
 * @returns {string}
 */
export function shareUrl(baseUrl, tableId) {
  const base = String(baseUrl || '').split('#')[0].split('?')[0];
  return `${base}?table=${encodeURIComponent(tableId)}`;
}

/**
 * 校验买入：必须是 1~50 个买入单位（1 个买入 = 100BB）
 * @param {number} buyIn
 * @param {number} [bigBlind]
 * @returns {{ ok: boolean, code?: string, message?: string }}
 */
export function validateBuyIn(buyIn, bigBlind = 20) {
  const v = Math.floor(Number(buyIn));
  const unit = Math.max(1, Number(bigBlind) || 20) * BUY_IN_BB;
  if (!Number.isFinite(v) || v < unit || v > unit * MAX_BUY_IN_UNITS || v % unit !== 0) {
    return {
      ok: false,
      code: 'INVALID_BUY_IN',
      message: `买入必须是整数个买入单位（1 个买入 = ${unit} 筹码 = 100BB），最多 ${MAX_BUY_IN_UNITS} 个`,
    };
  }
  return { ok: true };
}

/**
 * 校验自建牌局配置
 * @param {{ maxSeats?: number, smallBlind?: number, bigBlind?: number, buyIn?: number, ante?: number }} cfg
 * @returns {{ ok: boolean, code?: string, message?: string }}
 */
export function validateRoomConfig(cfg) {
  const seats = Number(cfg?.maxSeats ?? 6);
  if (!Number.isInteger(seats) || seats < 2 || seats > MAX_SEATS) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '座位数只能是 2~6' };
  }
  const sb = Number(cfg?.smallBlind ?? 10);
  const bb = Number(cfg?.bigBlind ?? 20);
  if (!(sb > 0) || !(bb > sb)) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '盲注设置不合法' };
  }
  const ante = Number(cfg?.ante ?? 5);
  if (!Number.isInteger(ante) || ante < 0 || ante > 1000) {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '前注（ante）不合法' };
  }
  return validateBuyIn(cfg?.buyIn ?? bb * BUY_IN_BB, bb);
}

/**
 * 默认自建牌局配置：1 个买入 = 100BB，默认带 1 个买入
 * @param {number} [blindIndex]
 * @returns {{ maxSeats: number, smallBlind: number, bigBlind: number, ante: number, buyIn: number }}
 */
export function defaultRoomConfig(blindIndex = 0) {
  const level = BLIND_LEVELS[blindIndex] ?? BLIND_LEVELS[0];
  return {
    maxSeats: MAX_SEATS,
    smallBlind: level.smallBlind,
    bigBlind: level.bigBlind,
    ante: 5,
    buyIn: level.bigBlind * BUY_IN_BB,
  };
}

/* ------------------------------------------------------------------ *
 * 牌局状态
 * ------------------------------------------------------------------ */

/**
 * 手牌是否进行中
 * @param {any} hand
 * @returns {boolean}
 */
export function handRunning(hand) {
  return Boolean(hand) && !hand.settled;
}

/**
 * 正在参与本手牌（未弃牌）的座位
 * @param {any} hand
 * @returns {any[]}
 */
export function liveSeats(hand) {
  if (!hand?.seats) return [];
  return hand.seats.filter((s) => !s.folded);
}

/**
 * 我的座位对象
 * @param {any} hand
 * @param {number|null} seat
 * @returns {any|null}
 */
export function myHandSeat(hand, seat) {
  if (!hand?.seats || seat == null) return null;
  return hand.seats.find((s) => s.seat === seat) ?? null;
}

/**
 * 我需要跟注多少（已扣掉本街已下注）
 * @param {any} hand
 * @param {number|null} seat
 * @returns {number}
 */
export function toCallAmount(hand, seat) {
  const me = myHandSeat(hand, seat);
  if (!me) return 0;
  return Math.max(0, (hand.currentBet ?? 0) - (me.betThisStreet ?? 0));
}

/**
 * 我本街最多能下注到多少（= 我本街已下注 + 剩余筹码）
 * @param {any} hand
 * @param {number|null} seat
 * @returns {number}
 */
export function maxBetTarget(hand, seat) {
  const me = myHandSeat(hand, seat);
  if (!me) return 0;
  return (me.betThisStreet ?? 0) + (me.chips ?? 0);
}

/**
 * 全下金额（= 自己剩余筹码，天然不会超过筹码量）
 * @param {any} hand
 * @param {number|null} seat
 * @returns {number}
 */
export function allInAmount(hand, seat) {
  const me = myHandSeat(hand, seat);
  return me?.chips ?? 0;
}

/**
 * 下注目标是否合法
 * @param {any} hand
 * @param {number|null} seat
 * @param {number} target 本街下注到的总额
 * @returns {{ ok: boolean, code?: string, reason?: string, clamped: number }}
 */
export function validateBetAmount(hand, seat, target) {
  const me = myHandSeat(hand, seat);
  const max = maxBetTarget(hand, seat);
  if (!me) return { ok: false, code: 'NOT_SEATED', clamped: 0 };

  const t = Math.floor(Number(target));
  if (!Number.isFinite(t) || t < 0) {
    return { ok: false, code: 'BAD_AMOUNT', reason: '金额必须是正整数', clamped: 0 };
  }
  if (t > max) {
    return {
      ok: false,
      code: 'INSUFFICIENT_CHIPS',
      reason: `最多只能下到 ${max}（你的全部筹码）`,
      clamped: max,
    };
  }

  const isRaise = (hand.currentBet ?? 0) > 0;
  if (isRaise) {
    const minTarget = (hand.currentBet ?? 0) + (hand.minRaise ?? hand.bigBlind ?? 0);
    if (t < minTarget && t !== max) {
      return {
        ok: false,
        code: 'INVALID_ACTION',
        reason: `加注至少要到 ${minTarget}（或直接全下 ${max}）`,
        clamped: Math.min(minTarget, max),
      };
    }
  } else if (t < (hand.bigBlind ?? 1) && t !== max) {
    return {
      ok: false,
      code: 'INVALID_ACTION',
      reason: `下注不能小于大盲 ${hand.bigBlind}`,
      clamped: Math.min(hand.bigBlind ?? 0, max),
    };
  }
  return { ok: true, clamped: t };
}

/**
 * 按底池比例算出下注/加注目标（语义与 poker-engine/betSizing.js 一致）
 * @param {{ pot: number, fraction: number, currentBet: number, myBetThisStreet: number, chips: number, minRaise: number, bigBlind: number }} input
 * @returns {number} 本街下注到的目标额（已按筹码截断）
 */
export function potFractionTarget(input) {
  const pot = Math.max(0, Number(input.pot) || 0);
  const fraction = Number(input.fraction) || 0;
  const currentBet = Number(input.currentBet) || 0;
  const myBet = Number(input.myBetThisStreet) || 0;
  const chips = Number(input.chips) || 0;
  const minRaise = Number(input.minRaise) || 0;
  const bigBlind = Number(input.bigBlind) || 0;
  const toCall = Math.max(0, currentBet - myBet);

  let target;
  if (currentBet === 0) {
    target = Math.round(fraction * pot);
    if (target < bigBlind) target = bigBlind;
  } else {
    target = Math.round(currentBet + fraction * (pot + 2 * toCall));
    const minTarget = currentBet + minRaise;
    if (target < minTarget) target = minTarget;
  }
  const max = myBet + chips;
  return Math.min(target, max);
}

/**
 * 快捷下注比例（按底池的倍数）。
 * 顺序 = 界面上按钮的左右顺序：由小到大。
 * amount 的语义是"本街下注到的总额"，与 poker-engine/betSizing.js 的算法一致。
 */
const PRESETS = [
  { key: 'third', label: '1/3 池', fraction: 1 / 3 },
  { key: 'half', label: '半池', fraction: 0.5 },
  { key: 'twoThirds', label: '2/3 池', fraction: 2 / 3 },
  { key: 'full', label: '满池', fraction: 1 },
  { key: 'onePointTwo', label: '1.2 池', fraction: 1.2 },
];

/**
 * 生成快捷下注按钮：
 *   跟注 / 1/3 池 / 半池 / 2/3 池 / 满池 / 1.2 池 / 最小下注(加注) / 全下
 * 低于最小下注额或与自己筹码上限重复的项会被自动跳过（避免出现无效按钮）。
 * @param {any} hand
 * @param {number|null} seat
 * @returns {Array<{ key: string, label: string, amount: number, kind: 'call'|'preset'|'min'|'allin', fraction?: number }>}
 */
export function quickBets(hand, seat) {
  const me = myHandSeat(hand, seat);
  if (!me) return [];

  const out = [];
  const toCall = toCallAmount(hand, seat);
  const max = maxBetTarget(hand, seat);
  const isRaise = (hand.currentBet ?? 0) > 0;
  const minTarget = isRaise
    ? (hand.currentBet ?? 0) + (hand.minRaise ?? hand.bigBlind ?? 0)
    : (hand.bigBlind ?? 0);
  const base = {
    pot: hand.pot ?? 0,
    currentBet: hand.currentBet ?? 0,
    myBetThisStreet: me.betThisStreet ?? 0,
    chips: me.chips ?? 0,
    minRaise: hand.minRaise ?? hand.bigBlind ?? 0,
    bigBlind: hand.bigBlind ?? 0,
  };

  if (toCall > 0) {
    out.push({ key: 'call', label: `跟注 ${shortChips(toCall)}`, amount: 0, kind: 'call' });
  }

  for (const p of PRESETS) {
    const amount = potFractionTarget({ ...base, fraction: p.fraction });
    if (amount <= toCall) continue;   // 不足以加注
    if (amount >= max) continue;      // 与全下重复
    if (amount < minTarget) continue; // 不足最小加注
    out.push({
      key: p.key,
      label: `${p.label} ${shortChips(amount)}`,
      amount,
      kind: 'preset',
      fraction: p.fraction,
    });
  }

  const minAmount = Math.min(minTarget, max);
  if (minAmount > toCall && minAmount < max && !out.some((x) => x.amount === minAmount)) {
    out.push({
      key: 'min',
      label: `最小${isRaise ? '加注' : '下注'} ${shortChips(minAmount)}`,
      amount: minAmount,
      kind: 'min',
    });
  }

  if (max > 0) out.push({ key: 'allin', label: `全下 ${shortChips(max)}`, amount: max, kind: 'allin' });
  return out;
}

/**
 * 服务端没给 legalActions 时的兜底推导（与 poker-engine/actions.js 规则一致）
 * @param {any} hand
 * @param {number|null} seat
 * @returns {string[]}
 */
export function deriveLegalActions(hand, seat) {
  const me = myHandSeat(hand, seat);
  if (!me || me.folded || me.allIn) return [];
  if (hand.currentTurnSeat !== seat) return [];
  const toCall = toCallAmount(hand, seat);
  const out = ['fold'];
  if (toCall === 0) out.push('check');
  if (toCall > 0) out.push('call');
  if ((hand.currentBet ?? 0) === 0 && me.chips > 0) out.push('bet');
  if ((hand.currentBet ?? 0) > 0 && me.chips > toCall) out.push('raise');
  if (me.chips > 0) out.push('all_in');
  return out;
}

/**
 * 是否轮到我
 * @param {any} hand
 * @param {number|null} seat
 * @returns {boolean}
 */
export function isMyTurn(hand, seat) {
  return Boolean(hand) && !hand.settled && seat != null && hand.currentTurnSeat === seat;
}

/**
 * 我的位置名（BTN/SB/BB/UTG/HJ/CO）
 * @param {any} hand
 * @param {number|null} seat
 * @returns {string}
 */
export function positionOf(hand, seat) {
  if (!hand || seat == null || !hand.seats?.length) return '';
  const seats = [...hand.seats].map((s) => s.seat).sort((a, b) => a - b);
  const n = seats.length;
  const table = POSITION_TABLE[n];
  if (!table) return '';
  const idx = seats.indexOf(hand.buttonSeat);
  if (idx < 0) return '';
  const offset = ((seats.indexOf(seat) - idx) % n + n) % n;
  return table[offset] ?? '';
}

