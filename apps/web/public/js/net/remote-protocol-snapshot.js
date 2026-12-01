/**
 * 远端协议适配：远端状态 → 我们格式的快照与合法动作。
 */

import { cardsFromSymbols } from '../core/logic.js';
import { PHASE_TO_STREET, remoteHandId } from './remote-protocol-shared.js';

/**
 * 远端玩家的稳定标识。
 * 用昵称而不是 socket.id：他们的 id 每次连接都会变，而 store 与界面都靠这个
 * 字段认出"哪個座位是我"（远端本身也用昵称做唯一标识）。
 * @param {any} p
 * @returns {string}
 */
export function userIdOfPlayer(p) {
  return String(p?.name ?? p?.id ?? '');
}

/**
 * @param {any} socket
 * @returns {string[]} 我们的牌面写法
 */
export function boardOf(socket) {
  return cardsFromSymbols(socket.gameState?.communityCards ?? []);
}

/**
 * 本手累计投入：远端只给"本街已下注"，靠前后帧的筹码变化推算到整手
 * @param {any} socket
 * @param {any} prev
 * @param {any} state
 */
export function trackCommittedFor(socket, prev, state) {
  if (!state?.players) return;
  const newHand = prev && !prev.started && state.started;
  if (newHand) socket.committed = {};
  for (const p of state.players) {
    const before = prev?.players?.find((x) => x.seat === p.seat);
    const chips = Number(p.chips) || 0;
    if (!before) {
      // 新手入局：以当前筹码为本手起点
      if (!(p.seat in socket.committed)) socket.committed[p.seat] = 0;
      socket.chipsSeen = socket.chipsSeen ?? {};
      socket.chipsSeen[p.seat] = chips;
      continue;
    }
    const prevChips = Number(before.chips) || 0;
    socket.chipsSeen = socket.chipsSeen ?? {};
    if (!(p.seat in socket.committed)) socket.committed[p.seat] = 0;
    if (prevChips > chips) socket.committed[p.seat] += prevChips - chips;
    socket.chipsSeen[p.seat] = chips;
  }
}

/**
 * 远端状态 → 我们的 legalActions
 * @param {any} socket
 * @returns {string[]}
 */
export function legalActionsFor(socket) {
  const state = socket.gameState;
  const me = socket.me();
  if (!state?.started || !me) return [];
  if (state.currentTurn !== socket.mySeat) return [];
  if (me.status === 'folded' || me.status === 'allin') return [];

  const toCall = Math.max(0, (state.currentBet ?? 0) - (me.currentBet ?? 0));
  const out = ['fold'];
  if (toCall === 0) out.push('check');
  if (toCall > 0) out.push('call');
  // 他们的 raise 需要目标金额；筹码不足以加注时不给 raise，但仍可全下
  const maxTarget = (me.currentBet ?? 0) + (me.chips ?? 0);
  const minRaiseTo = (state.currentBet ?? 0) + (state.lastRaiseAmount ?? state.bigBlind ?? 20);
  if (state.currentBet === 0 && me.chips > 0) out.push('bet');
  if (state.currentBet > 0 && maxTarget > state.currentBet && maxTarget >= minRaiseTo) out.push('raise');
  if (me.chips > 0) out.push('all_in');
  return out;
}

/**
 * 生成我们格式的 TableSnapshot 并推给 store
 * @param {any} socket
 */
export function publishSnapshotFor(socket) {
  const state = socket.gameState;
  const players = Array.isArray(state?.players) ? state.players : [];
  const started = Boolean(state?.started);
  const street = started ? PHASE_TO_STREET[state?.phase] ?? 'PREFLOP' : 'WAITING';

  /** 座位表：他们的座位号是 1 起，我们转成 0 起 */
  const seats = [];
  for (let i = 0; i < socket.maxSeats; i++) {
    const p = players.find((x) => x.seat === i + 1);
    seats.push({
      seat: i,
      userId: p ? userIdOfPlayer(p) : null,
      nickname: p ? String(p.name) : '',
      chips: p ? Number(p.chips) || 0 : 0,
      ready: Boolean(p?.ready),
      connected: Boolean(p),
    });
  }

  const mySeatIndex = socket.mySeat != null ? socket.mySeat - 1 : null;
  const handSeats = players.map((p) => ({
    seat: p.seat - 1,
    userId: userIdOfPlayer(p),
    nickname: String(p.name),
    chips: Number(p.chips) || 0,
    betThisStreet: Number(p.currentBet) || 0,
    totalCommitted: socket.committed?.[p.seat] ?? 0,
    folded: p.status === 'folded',
    allIn: p.status === 'allin',
    sittingOut: p.status === 'waiting',
    holeCards: p.seat - 1 === mySeatIndex ? [...socket.myHand] : [],
  }));

  const hand = started || street !== 'WAITING'
    ? {
      handId: remoteHandId(socket),
      street,
      board: boardOf(socket),
      buttonSeat: (state.dealerSeat ?? 1) - 1,
      smallBlind: Number(state.smallBlind) || socket.config.smallBlind,
      bigBlind: Number(state.bigBlind) || socket.config.bigBlind,
      seats: handSeats,
      currentTurnSeat: state.currentTurn != null ? state.currentTurn - 1 : null,
      currentBet: Number(state.currentBet) || 0,
      minRaise: Number(state.lastRaiseAmount) || Number(state.bigBlind) || 20,
      pot: Number(state.pot) || 0,
      version: 1,
      settled: street === 'SETTLED',
      result: street === 'SETTLED' ? socket.lastResult : null,
    }
    : null;

  if (hand) socket.lastHand = hand;

  socket.notify('onSnapshot', {
    tableId: socket.roomId,
    version: 1,
    smallBlind: Number(state?.smallBlind) || socket.config.smallBlind,
    bigBlind: Number(state?.bigBlind) || socket.config.bigBlind,
    buttonSeat: (state?.dealerSeat ?? 1) - 1,
    maxSeats: socket.maxSeats,
    seats,
    // 结算帧用"保留的那一手 + 最新公共牌/结算数据"，否则浮层会缺最后一张牌
    hand: hand ?? (socket.lastHand
      ? {
        ...socket.lastHand,
        board: boardOf(socket),
        settled: true,
        currentTurnSeat: null,
        result: socket.lastResult ?? socket.lastHand.result ?? null,
      }
      : null),
  });
}
