import { CATEGORY_NAMES } from './logic-common.js';

/* ------------------------------------------------------------------ *
 * 结算
 * ------------------------------------------------------------------ */

/**
 * 结算明细：谁赢、赢多少、净变化
 * @param {any} hand
 * @returns {{ rows: Array<any>, totalPaid: number, winnerSeats: number[], deadMoney: number }}
 */
export function settlement(hand) {
  const result = hand?.result;
  if (!result) return { rows: [], totalPaid: 0, winnerSeats: [], deadMoney: 0 };

  const payouts = result.payouts ?? {};
  const pots = result.pots ?? [];
  const totalPaid = pots.reduce((sum, p) => sum + (p.amount ?? 0), 0);

  const rows = (hand?.seats ?? []).map((s) => {
    const won = Number(payouts[s.seat] ?? 0);
    const committed = s.totalCommitted ?? 0;
    return {
      seat: s.seat,
      userId: s.userId,
      nickname: s.nickname || `座位 ${s.seat}`,
      won,
      committed,
      net: won - committed,
      folded: Boolean(s.folded),
      allIn: Boolean(s.allIn),
      isWinner: won > 0,
      /** 赢的钱不超过自己投入 → 只是把无人争的孤池退回来 */
      refundOnly: won > 0 && won <= committed,
      holeCards: result.revealed?.[s.seat] ?? [],
    };
  });

  rows.sort((a, b) => b.won - a.won || b.net - a.net);

  return {
    rows,
    totalPaid,
    winnerSeats: rows.filter((r) => r.won > 0 && !r.refundOnly).map((r) => r.seat),
    deadMoney: Math.max(0, totalPaid - rows.reduce((s, r) => s + r.won, 0)),
  };
}

/**
 * 一手牌里每个座位的净变化，用于在牌桌上直接显示 +/-
 * @param {any} hand 结算后的 hand（含 result）
 * @returns {Map<number, number>} seat -> 净变化
 */
export function chipDelta(hand) {
  /** @type {Map<number, number>} */
  const out = new Map();
  if (!hand?.result) return out;
  const payouts = hand.result.payouts ?? {};
  for (const s of hand.seats ?? []) {
    const committed = s.totalCommitted ?? 0;
    const won = Number(payouts[s.seat] ?? 0);
    const stackBefore = (s.chips ?? 0) - won + committed;
    out.set(s.seat, (s.chips ?? 0) - stackBefore);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 牌面格式互转（对接不同后端时用）
 * ------------------------------------------------------------------ */

/** 我们内部的写法是 rank + 字母花色：'As' / 'Td' / '2c' */

const SUIT_TO_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };

/** 符号花色 → 字母花色（同时接受本来就是字母的写法） */
const SYMBOL_TO_SUIT = {
  '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c',
  s: 's', h: 'h', d: 'd', c: 'c',
  S: 's', H: 'h', D: 'd', C: 'c',
};

/**
 * 我们的牌 → 符号写法：'As' → 'A♠'
 * @param {string} card
 * @returns {string}
 */
export function cardToSymbol(card) {
  if (typeof card !== 'string' || card.length < 2) return String(card ?? '');
  const rank = card.slice(0, -1).toUpperCase();
  const suit = SUIT_TO_SYMBOL[card.slice(-1).toLowerCase()];
  return suit ? `${rank}${suit}` : String(card);
}

/**
 * 符号写法 → 我们的牌：'A♠' → 'As'；本来就是 'As' 时原样返回
 * @param {string} card
 * @returns {string} 无法识别时返回空串
 */
export function cardFromSymbol(card) {
  if (typeof card !== 'string') return '';
  const text = card.trim();
  if (!text) return '';
  if (text.length === 2) {
    const mapped = SYMBOL_TO_SUIT[text[1]];
    if (mapped) return `${text[0].toUpperCase()}${mapped}`;
  }
  // 兼容 '10♠' / '10s'
  const m = /^(10|[2-9TJQKA])\s*(.)$/i.exec(text);
  if (m) {
    const rank = m[1].toUpperCase() === '10' ? 'T' : m[1].toUpperCase();
    const mapped = SYMBOL_TO_SUIT[m[2]];
    if (mapped) return `${rank}${mapped}`;
  }
  return '';
}

/**
 * 整段牌数组转换（无法识别的会被丢掉）
 * @param {string[]} cards
 * @returns {string[]}
 */
export function cardsFromSymbols(cards) {
  if (!Array.isArray(cards)) return [];
  return cards.map(cardFromSymbol).filter(Boolean);
}

/* ------------------------------------------------------------------ *
 * 牌型
 * ------------------------------------------------------------------ */

const RANK_VALUE = {
  '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  T: 10, J: 11, Q: 12, K: 13, A: 14,
};

/**
 * 枚举 n 选 5 的全部组合
 * @param {string[]} cards
 * @returns {string[][]}
 */
export function combinations5(cards) {
  const out = [];
  const n = cards.length;
  if (n < 5) return out;
  for (let a = 0; a < n - 4; a++)
    for (let b = a + 1; b < n - 3; b++)
      for (let c = b + 1; c < n - 2; c++)
        for (let d = c + 1; d < n - 1; d++)
          for (let e = d + 1; e < n; e++) out.push([cards[a], cards[b], cards[c], cards[d], cards[e]]);
  return out;
}

/**
 * 5 张牌的可比较值（与 poker-engine 的 evaluate5 规则一致）
 * @param {string[]} cards
 * @returns {{ category: number, tiebreakers: number[] }}
 */
export function evaluate5(cards) {
  const ranks = cards.map((c) => RANK_VALUE[c[0]] ?? 0).sort((a, b) => b - a);
  const isFlush = cards.every((c) => c[1] === cards[0][1]);
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  const grouped = [...counts.entries()]
    .map(([rank, count]) => ({ rank, count }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);
  const unique = [...new Set(ranks)].sort((a, b) => b - a);

  let straightHigh = 0;
  if (unique.length === 5) {
    if (unique[0] - unique[4] === 4) straightHigh = unique[0];
    else if (unique[0] === 14 && unique[1] === 5 && unique[2] === 4 && unique[3] === 3 && unique[4] === 2) {
      straightHigh = 5;
    }
  }

  if (isFlush && straightHigh === 14) return { category: 9, tiebreakers: [14] };
  if (isFlush && straightHigh) return { category: 8, tiebreakers: [straightHigh] };
  if (grouped[0].count === 4) return { category: 7, tiebreakers: [grouped[0].rank, grouped[1].rank] };
  if (grouped[0].count === 3 && grouped[1]?.count === 2) {
    return { category: 6, tiebreakers: [grouped[0].rank, grouped[1].rank] };
  }
  if (isFlush) return { category: 5, tiebreakers: ranks };
  if (straightHigh) return { category: 4, tiebreakers: [straightHigh] };
  if (grouped[0].count === 3) {
    return { category: 3, tiebreakers: [grouped[0].rank, ...grouped.slice(1).map((g) => g.rank)] };
  }
  if (grouped[0].count === 2 && grouped[1]?.count === 2) {
    const hi = Math.max(grouped[0].rank, grouped[1].rank);
    const lo = Math.min(grouped[0].rank, grouped[1].rank);
    return { category: 2, tiebreakers: [hi, lo, grouped[2].rank] };
  }
  if (grouped[0].count === 2) {
    return { category: 1, tiebreakers: [grouped[0].rank, ...grouped.slice(1).map((g) => g.rank)] };
  }
  return { category: 0, tiebreakers: ranks };
}

/**
 * 比较两手牌
 * @param {{category:number,tiebreakers:number[]}} a
 * @param {{category:number,tiebreakers:number[]}} b
 * @returns {number} a 更强大时返回正数
 */
export function compareHands(a, b) {
  if (a.category !== b.category) return a.category - b.category;
  const len = Math.max(a.tiebreakers.length, b.tiebreakers.length);
  for (let i = 0; i < len; i++) {
    const av = a.tiebreakers[i] ?? 0;
    const bv = b.tiebreakers[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/**
 * 5~7 张里取最佳 5 张
 * @param {string[]} cards
 * @returns {{ category: number, tiebreakers: number[], bestFive: string[] }|null}
 */
export function evaluate7(cards) {
  if (!Array.isArray(cards) || cards.length < 5) return null;
  if (cards.length === 5) return { ...evaluate5(cards), bestFive: [...cards] };
  let best = null;
  let bestFive = null;
  for (const combo of combinations5(cards)) {
    const v = evaluate5(combo);
    if (!best || compareHands(v, best) > 0) {
      best = v;
      bestFive = combo;
    }
  }
  return best ? { ...best, bestFive } : null;
}

/**
 * 牌力数值化，供分层底池比较（越大越强）
 * @param {string[]} hole
 * @param {string[]} board
 * @returns {number}
 */
export function strengthOf(hole, board) {
  const v = evaluate7([...(hole ?? []), ...(board ?? [])]);
  if (!v) return -1;
  let n = v.category;
  for (const t of v.tiebreakers) n = n * 100 + t;
  return n;
}

/**
 * 用自己手牌 + 公共牌算出当前最好牌型名（纯展示，判定以服务端为准）
 * @param {string[]} holeCards
 * @param {string[]} board
 * @returns {{ category: number, name: string }|null}
 */
export function bestCategory(holeCards, board) {
  const v = evaluate7([...(holeCards ?? []).filter(Boolean), ...(board ?? []).filter(Boolean)]);
  if (!v) return null;
  return { category: v.category, name: CATEGORY_NAMES[v.category] ?? '' };
}

/**
 * 从正好 5 张牌算出的牌型编号，否则 -1
 * @param {string[]} cards
 * @returns {number}
 */
export function evaluateFive(cards) {
  return cards.length === 5 ? evaluate5(cards).category : -1;
}

/**
 * 按每个座位的累计投入切层，生成主池与边池
 * @param {Array<{seat:number,amount:number,folded:boolean}>} contributions
 * @returns {Array<{amount:number, eligibleSeats:number[]}>}
 */
export function buildPots(contributions) {
  if (!contributions?.length) return [];
  const levels = [...new Set(contributions.map((c) => c.amount))]
    .filter((a) => a > 0)
    .sort((a, b) => a - b);
  const pots = [];
  let prev = 0;
  for (const level of levels) {
    const contributors = contributions.filter((c) => c.amount >= level);
    const amount = (level - prev) * contributors.length;
    const eligibleSeats = contributors
      .filter((c) => !c.folded)
      .map((c) => c.seat)
      .sort((a, b) => a - b);
    if (amount > 0) pots.push({ amount, eligibleSeats });
    prev = level;
  }
  return pots;
}

/**
 * 按牌力分配每一层底池（并列平分，余数给座位号最小者）
 * @param {Array<{amount:number, eligibleSeats:number[]}>} pots
 * @param {Map<number, number>} strengthBySeat
 * @returns {Map<number, number>} seat -> 赢得筹码
 */
export function awardPots(pots, strengthBySeat) {
  const winnings = new Map();
  const add = (seat, amount) => winnings.set(seat, (winnings.get(seat) ?? 0) + amount);
  for (const pot of pots) {
    if (!pot.eligibleSeats.length) continue;
    let best = -Infinity;
    for (const seat of pot.eligibleSeats) best = Math.max(best, strengthBySeat.get(seat) ?? -Infinity);
    const winners = pot.eligibleSeats
      .filter((seat) => (strengthBySeat.get(seat) ?? -Infinity) === best)
      .sort((a, b) => a - b);
    if (winners.length === 1) {
      add(winners[0], pot.amount);
      continue;
    }
    const share = Math.floor(pot.amount / winners.length);
    for (const seat of winners) add(seat, share);
    add(winners[0], pot.amount - share * winners.length);
  }
  return winnings;
}

