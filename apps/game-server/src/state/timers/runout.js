import {
  buildPots,
  evaluate7,
  handValueToStrength as handStrength,
} from '@2nkpoker/poker-engine';
import { equityShares } from '../equity.js';
import { defer } from './defer.js';
import { broadcastResult } from './result.js';
import {
  RUNOUT_BOARD_MS,
  RUNOUT_TIMEOUT_MS,
  clearRunoutTimer,
  revealTimers,
  runoutTimers,
} from './store.js';

/**
 * 按"这次跑第几个 board"给底池分层发钱：
 * 每层池子分成 runs 份，余数给前几个 board，保证 N 个 board 加起来刚好是一个底池。
 */
function awardRun(pots, strength, runIndex, runs) {
  const winnings = new Map();
  const add = (seat, amount) => {
    if (amount > 0) winnings.set(seat, (winnings.get(seat) ?? 0) + amount);
  };

  for (const pot of pots) {
    const amount = Math.floor(pot.amount / runs) + (runIndex < pot.amount % runs ? 1 : 0);
    if (amount <= 0) continue;
    if (!pot.eligibleSeats.length) {
      const seats = [...new Set(pot.contributorSeats ?? [])].sort((a, b) => a - b);
      if (!seats.length) continue;
      const share = Math.floor(amount / seats.length);
      const rem = amount - share * seats.length;
      for (const seat of seats) add(seat, share);
      add(seats[0], rem);
      continue;
    }
    let best = -Infinity;
    for (const seat of pot.eligibleSeats) best = Math.max(best, strength.get(seat) ?? -Infinity);
    const winners = pot.eligibleSeats
      .filter((seat) => (strength.get(seat) ?? -Infinity) === best)
      .sort((a, b) => a - b);
    const share = Math.floor(amount / winners.length);
    const rem = amount - share * winners.length;
    for (const seat of winners) add(seat, share);
    add(winners[0], rem);
  }
  return winnings;
}

/**
 * 本手进入跑马且牌还没发完时，先停下来问双方跑几次。
 * @returns {boolean} true = 已进入协商（调用方不要再 scheduleStreetAdvance）
 */
export function maybeOfferRunout(nsp, t) {
  const hand = t.handState;
  if (!hand || hand.settled || hand.board.length >= 5) return false;
  if (t.runout && t.runout.handId === hand.handId) return true;

  const live = hand.seats.filter((s) => !s.folded);
  if (live.length < 2) return false;
  // 只有"没人还能继续下注"才是跑马；普通一条街打完不能弹协商
  const canAct = hand.seats.filter((s) => !s.folded && !s.allIn && s.chips > 0).length;
  if (canAct >= 2) return false;
  const need = 5 - hand.board.length;
  const maxRuns = Math.floor(hand.deck.length / need);
  if (maxRuns < 2) return false;

  const seats = live.map((s) => s.seat);
  t.runout = {
    handId: hand.handId,
    seats,
    maxRuns,
    deadline: Date.now() + RUNOUT_TIMEOUT_MS,
    proposals: new Map(),
    timer: null,
  };

  nsp.to(`table:${t.tableId}`).emit('game:runout_offer', {
    handId: hand.handId,
    board: [...hand.board],
    seats,
    maxRuns,
    deadline: t.runout.deadline,
  });

  t.runout.timer = setTimeout(() => {
    runoutTimers.delete(t.tableId);
    t.actor.run(() => {
      const r = t.runout;
      if (!r || r.handId !== hand.handId) return;
      t.runout = null;
      nsp.to(`table:${t.tableId}`).emit('game:runout_agreed', {
        handId: hand.handId,
        runs: 1,
        timeout: true,
      });
      publishRunoutReveal(nsp, t, 1);
      // 只跑 1 次：回到正常逐街发牌动画
      defer.scheduleStreetAdvance(nsp, t);
    });
  }, RUNOUT_TIMEOUT_MS);
  runoutTimers.set(t.tableId, t.runout.timer);
  return true;
}

/**
 * 玩家提议跑几次；所有参与 all-in 的人都选同一个数才执行。
 * @returns {{ ok: boolean, code?: string, message?: string }}
 */
export function handleRunoutPropose(nsp, t, seat, handId, runs) {
  const r = t.runout;
  if (!r || r.handId !== handId) return { ok: false, code: 'NO_RUNOUT', message: '当前没有跑马协商' };
  if (!r.seats.includes(seat)) return { ok: false, code: 'NOT_IN_HAND', message: '你不在本手里' };
  const n = Number(runs);
  if (!Number.isInteger(n) || n < 1 || n > r.maxRuns) {
    return { ok: false, code: 'INVALID_RUNS', message: `只能跑 1~${r.maxRuns} 次` };
  }

  r.proposals.set(seat, n);
  nsp.to(`table:${t.tableId}`).emit('game:runout_state', {
    handId: r.handId,
    maxRuns: r.maxRuns,
    deadline: r.deadline,
    proposals: [...r.proposals.entries()].map(([s, v]) => ({ seat: s, runs: v })),
  });

  const values = [...r.proposals.values()];
  if (r.proposals.size === r.seats.length && values.every((v) => v === values[0])) {
    clearRunoutTimer(t.tableId);
    const agreed = values[0];
    t.runout = null;
    nsp.to(`table:${t.tableId}`).emit('game:runout_agreed', { handId: r.handId, runs: agreed });
    publishRunoutReveal(nsp, t, agreed);
    if (agreed === 1) {
      // 跑 1 次：走正常的逐街发牌 + 1 秒延迟动画
      defer.scheduleStreetAdvance(nsp, t);
    } else {
      settleRunout(nsp, t, agreed);
    }
  }
  return { ok: true };
}

/**
 * 次数确定后公开所有 all-in 玩家的底牌，并广播当前胜率。
 */
function publishRunoutReveal(nsp, t, runs) {
  const hand = t.handState;
  if (!hand) return;
  const live = hand.seats.filter((s) => !s.folded);
  const seats = live.map((s) => ({
    seat: s.seat,
    userId: s.userId,
    nickname: s.nickname,
    holeCards: [...s.holeCards],
  }));
  /** @type {Array<{ seat: number, equity: number }>} */
  let equities = [];
  try {
    const shares = equityShares({
      board: hand.board,
      seats: seats.map((s) => ({ seat: s.seat, holeCards: s.holeCards })),
      samples: 8000,
    });
    equities = seats.map((s) => ({ seat: s.seat, equity: shares.get(s.seat) ?? 0 }));
  } catch {
    equities = [];
  }
  t.runoutReveal = { handId: hand.handId, runs, seats, equities };
  nsp.to(`table:${t.tableId}`).emit('game:runout_reveal', {
    handId: hand.handId,
    runs,
    seats,
    equities,
  });
}

/**
 * 按商定的次数一次性发完 N 个 board 并结算（各 board 各自分池，边池完整处理）。
 */
function settleRunout(nsp, t, runs) {
  const hand = t.handState;
  if (!hand || hand.settled) return;
  const base = [...hand.board];
  const need = 5 - base.length;
  const deck = [...hand.deck];
  const live = hand.seats.filter((s) => !s.folded);
  const pots = buildPots(
    hand.seats.map((s) => ({ seat: s.seat, amount: s.totalCommitted, folded: s.folded })),
  );

  /** @type {Map<number, number>} */
  const payouts = new Map();
  const boards = [];
  /** @type {number[][]} */
  const boardWinners = [];
  for (let runIndex = 0; runIndex < runs; runIndex++) {
    const cards = deck.splice(0, need);
    if (cards.length < need) break;
    const board = [...base, ...cards];
    boards.push(board);
    const strength = new Map(
      live.map((s) => [s.seat, handStrength(evaluate7([...s.holeCards, ...board]))]),
    );
    let best = -Infinity;
    for (const seat of strength.values()) best = Math.max(best, seat);
    boardWinners.push(
      [...strength.entries()].filter(([, v]) => v === best).map(([seat]) => seat),
    );
    const w = awardRun(pots, strength, runIndex, runs);
    for (const [seat, amount] of w) payouts.set(seat, (payouts.get(seat) ?? 0) + amount);
  }

  if (!boards.length) return;

  hand.settled = true;
  hand.street = 'SETTLED';
  hand.currentTurnSeat = null;
  hand.board = boards[0];
  hand.version += 1;
  hand.result = {
    pots,
    payouts: Object.fromEntries(payouts),
    revealed: Object.fromEntries(live.map((s) => [s.seat, [...s.holeCards]])),
    forcedWinnerSeat: null,
    boards,
    runs: boards.length,
  };
  for (const [seat, amount] of payouts) {
    const seatState = hand.seats.find((s) => s.seat === seat);
    if (seatState) seatState.chips += amount;
  }
  for (const hs of hand.seats) {
    const seatState = t.seats.get(hs.seat);
    if (seatState) seatState.chips = hs.chips;
  }

  revealRunoutBoards(nsp, t, hand.handId, boards, boardWinners, base.length);
}

/**
 * 多 board 逐个亮牌：每 RUNOUT_BOARD_MS 发一个 game:runout_board，
 * 全部亮完后再广播 game:result（前端因此能逐张看牌）。
 */
function revealRunoutBoards(nsp, t, handId, boards, boardWinners = [], baseLength = 0) {
  let index = 0;
  const step = () => {
    if (!t.handState || t.handState.handId !== handId) return;
    if (index < boards.length) {
      nsp.to(`table:${t.tableId}`).emit('game:runout_board', {
        handId,
        index,
        runs: boards.length,
        board: boards[index],
        winners: boardWinners[index] ?? [],
        baseLength,
      });
      index += 1;
      const timer = setTimeout(step, RUNOUT_BOARD_MS);
      revealTimers.set(t.tableId, timer);
      return;
    }
    const timer = setTimeout(() => {
      revealTimers.delete(t.tableId);
      if (t.handState && t.handState.handId === handId) broadcastResult(nsp, t, handId);
    }, RUNOUT_BOARD_MS);
    revealTimers.set(t.tableId, timer);
  };
  step();
}

// 行动超时那条路径要先问跑几次，注册给 defer（见 defer.js 的说明）
defer.maybeOfferRunout = maybeOfferRunout;
