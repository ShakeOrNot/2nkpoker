/**
 * 离线牌局引擎：机器人策略。
 *
 * 翻前按起手牌力评分，翻后按 7 张评估的牌型 + 同花/顺子听牌加成，
 * 结合底池赔率决定弃/跟/加；加注量随底池定量。
 */

import { strengthOf, toCallAmount, maxBetTarget } from '../core/logic.js';
import { RANK_VALUE } from './mock-deck.js';

/**
 * 机器人对当前手牌的实力评分（0.05~0.99，越高越强）
 * @param {string[]} holeCards 本座位的手牌
 * @param {string[]} board 公共牌
 * @returns {number}
 */
export function botStrengthOf(holeCards, board) {
  const hole = holeCards ?? [];
  const boardCards = board ?? [];

  if (!boardCards.length) {
    /* 翻前：高对 > 大张 > 对子 > 同花连张，弱牌压分 */
    const ranks = hole.map((c) => RANK_VALUE[c[0]] ?? 2).sort((a, b) => b - a);
    const high = ranks[0] ?? 2;
    const low = ranks[1] ?? 2;
    const suited = hole[0]?.[1] === hole[1]?.[1];
    let s = 0.25 + ((high - 2) / 12) * 0.45;
    if (high === low) s += 0.22 + ((high - 2) / 12) * 0.18;
    else if (suited) s += 0.06;
    if (high - low <= 2) s += 0.06;
    if (high >= 13) s += 0.05;
    if (high <= 9 && low <= 7 && high !== low) s -= 0.08;
    return Math.max(0.08, Math.min(0.97, s));
  }

  /* 翻后：7 张评估的牌型类别映射 */
  const strength = strengthOf(hole, boardCards);
  const cat = Math.floor(strength / 100 ** 5) || 0;
  let s;
  if (cat >= 8) s = 0.99;
  else if (cat === 7) s = 0.98;
  else if (cat === 6) s = 0.95;
  else if (cat === 5) s = 0.89;
  else if (cat === 4) s = 0.85;
  else if (cat === 3) s = 0.86;
  else if (cat === 2) s = 0.76;
  else if (cat === 1) s = 0.48 + ((Math.floor(strength / 100 ** 4) % 100) / 14) * 0.22;
  else s = 0.18 + ((Math.floor(strength / 100 ** 4) % 100) / 14) * 0.25;

  /* 同花听牌 / 顺子听牌小加成 */
  const all = [...hole, ...boardCards];
  const suits = {};
  for (const c of all) suits[c[1]] = (suits[c[1]] ?? 0) + 1;
  if (Object.values(suits).some((n) => n >= 4)) s += 0.08;
  const rs = [...new Set(all.map((c) => RANK_VALUE[c[0]] ?? 0))].sort((a, b) => a - b);
  for (let i = 0; i < rs.length; i++) {
    let run = 1;
    while (i + run < rs.length && rs[i + run] - rs[i] === run) run++;
    if (run >= 4) { s += 0.06; break; }
  }
  return Math.max(0.05, Math.min(0.99, s));
}

/**
 * 机器人决策（移植自成熟单机版的 AI）
 * @param {{ snapshot: Function, seats: Array<any>, board: string[] }} hand
 * @param {number} seat
 * @returns {{type: string, amount?: number}}
 */
export function decideBotAction(hand, seat) {
  const snap = hand.snapshot(null);
  const me = hand.seats.find((s) => s.seat === seat);
  const toCall = toCallAmount(snap, seat);
  const maxTarget = maxBetTarget(snap, seat);
  const canRaise = maxTarget > (snap.currentBet ?? 0);
  const s = botStrengthOf(me.holeCards, hand.board) + (Math.random() * 0.12 - 0.06);
  const pot = snap.pot ?? 0;
  const bb = snap.bigBlind ?? 20;

  /** @param {number} fraction */
  const raiseTo = (fraction) => {
    const currentBet = snap.currentBet ?? 0;
    const myBet = me.betThisStreet ?? 0;
    const minTarget = currentBet > 0 ? currentBet + (snap.minRaise ?? bb) : bb;
    let to = currentBet > 0
      ? Math.round(currentBet + fraction * (pot + 2 * Math.max(0, currentBet - myBet)))
      : Math.max(Math.round(fraction * pot), bb);
    to = Math.max(to, minTarget);
    return Math.min(to, maxTarget);
  };

  if (toCall === 0) {
    const verb = (snap.currentBet ?? 0) > 0 ? 'raise' : 'bet';
    if (canRaise && s > 0.82) return { type: verb, amount: raiseTo(0.6) };
    if (canRaise && s > 0.46 && Math.random() < 0.22) return { type: verb, amount: raiseTo(0.45) };
    return { type: 'check' };
  }

  const potOdds = toCall / (pot + toCall);
  let callThresh = potOdds + 0.06;
  if (toCall >= (me.chips ?? 0) * 0.5) callThresh += 0.18;

  if (canRaise && s > 0.9) return { type: 'raise', amount: raiseTo(0.7) };
  if (s > callThresh) return { type: 'call' };
  if (canRaise && (hand.board?.length ?? 0) >= 3 && Math.random() < 0.05 && toCall <= (me.chips ?? 0) * 0.25) {
    return { type: 'raise', amount: raiseTo(0.5) };
  }
  return { type: 'fold' };
}
