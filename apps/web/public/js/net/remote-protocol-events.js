/**
 * 远端协议适配：远端事件 → 我们的状态与事件。
 */

import { cardsFromSymbols } from '../core/logic.js';

/**
 * @param {any} socket
 * @param {any[]} list
 */
export function handlePlayerListFor(socket, list) {
  if (!Array.isArray(list)) return;
  socket.onLog(`playerList：${list.length} 人`);
  // 没有 gameState 时也要能渲染出座位
  if (!socket.gameState) {
    socket.gameState = {
      players: list,
      pot: 0,
      currentTurn: null,
      currentBet: 0,
      phase: 'preflop',
      communityCards: [],
      started: false,
      dealerSeat: null,
      smallBlind: socket.config.smallBlind,
      bigBlind: socket.config.bigBlind,
    };
  } else {
    socket.gameState.players = list;
  }
  socket.publishSnapshot();
}

/**
 * @param {any} socket
 * @param {{ seat: number, name: string }} payload
 */
export function handleJoinSuccessFor(socket, payload) {
  socket.mySeat = payload?.seat ?? null;
  socket.playerName = payload?.name ?? socket.playerName;
  socket.onLog(`joinSuccess：座位 ${socket.mySeat}`);
  if (socket.pendingJoin) socket.pendingJoin({ ok: true, seat: socket.mySeat ?? undefined });
  socket.publishSnapshot();
}

/**
 * 加入房间失败。
 * 远端只用 joinFailed 一个事件回各种原因（房间满 / 昵称被占用 / 房间已开局），
 * 所以这里保留原文案，只按关键字区分错误码，避免把"昵称重复"显示成"牌局已满"。
 * @param {any} socket
 * @param {string} message
 */
export function handleJoinFailedFor(socket, message) {
  const text = String(message ?? '加入房间失败');
  socket.onLog(`joinFailed：${text}`);

  let code = 'JOIN_FAILED';
  let hint = text;
  if (/名字|昵称|占用|重名|已被使用/.test(text)) {
    code = 'NAME_TAKEN';
    hint = `${text}（换一个昵称：两端不要用同一个名字）`;
  } else if (/满|坐满|人满|full/i.test(text)) {
    code = 'TABLE_FULL';
    hint = `${text}（这个房间座位用完了，换个房号）`;
  } else if (/开始|进行中|已开局/.test(text)) {
    code = 'ALREADY_STARTED';
    hint = `${text}（这局已经在打了，等这手结束或换个房号）`;
  }

  const result = { ok: false, code, message: hint, rawMessage: text };
  if (socket.pendingJoin) socket.pendingJoin(result);
  socket.notify('onServerError', { code, message: hint, rawMessage: text });
}

/**
 * @param {any} socket
 * @param {string[]} cards
 */
export function handleMyHandFor(socket, cards) {
  socket.myHand = cardsFromSymbols(cards);
  socket.onLog(`myHand：${socket.myHand.join(' ')}`);
  socket.publishSnapshot();
}

/**
 * @param {any} socket
 * @param {any} state
 */
export function handleGameStateFor(socket, state) {
  if (!state) return;
  const prev = socket.gameState;
  socket.gameState = state;
  if (state.smallBlind) socket.config.smallBlind = state.smallBlind;
  if (state.bigBlind) socket.config.bigBlind = state.bigBlind;

  // 同步我的座位（他们也会在 gameState 里带）
  const mine = state.players?.find((p) => p.name === socket.playerName);
  if (mine && socket.mySeat == null) socket.mySeat = mine.seat;

  // 本手累计投入（远端不提供，靠筹码变化推算）
  socket.trackCommitted(prev, state);

  socket.publishSnapshot();

  // 阶段变化 → 日志里提示一下
  if (prev?.phase !== state.phase) socket.onLog(`阶段：${prev?.phase ?? '-'} → ${state.phase}`);

  // 轮到我了 → 发我们的 game:action_request
  const myTurn = state.started && state.currentTurn != null && state.currentTurn === socket.mySeat;
  if (myTurn) {
    socket.notify('onActionRequest', {
      handId: socket.handId(),
      seat: socket.mySeat,
      legalActions: socket.legalActions(),
      deadline: Date.now() + 30000,
      version: 1,
    });
  }

  // 一手结束（他们用 phase=showdown + started=false 表示）
  if (state.phase === 'showdown' && prev?.phase !== 'showdown' && socket.lastResult) {
    socket.notify('onResult', {
      handId: socket.handId(),
      result: socket.lastResult,
      board: socket.board(),
    });
  }
}

/**
 * @param {any} socket
 * @param {{ winners?: Array<{name:string,seat:number,amount:number,cards?:string[]}>, share?: number }} payload
 */
export function handleShowdownFor(socket, payload) {
  const winners = Array.isArray(payload?.winners) ? payload.winners : [];
  socket.onLog(`showdownResult：${winners.map((w) => `${w.name} +${w.amount}`).join('、')}`);
  const payouts = {};
  for (const w of winners) {
    if (typeof w?.seat === 'number') payouts[w.seat] = (payouts[w.seat] ?? 0) + (Number(w.amount) || 0);
  }
  const total = winners.reduce((sum, w) => sum + (Number(w.amount) || 0), 0);

  // 远端不在 showdownResult 里带牌面：只能亮出自己的底牌；
  // 若远端以后补上（winners[].cards），这里会自动用上。
  const revealed = {};
  for (const w of winners) {
    const cards = cardsFromSymbols(w?.cards ?? []);
    if (cards.length && typeof w.seat === 'number') revealed[w.seat] = cards;
  }
  if (Object.keys(revealed).length === 0 && socket.mySeat != null && socket.myHand.length) {
    revealed[socket.mySeat] = [...socket.myHand];
  }

  socket.lastResult = {
    pots: total > 0
      ? [{ amount: total, eligibleSeats: winners.map((w) => w.seat).filter((s) => typeof s === 'number') }]
      : [],
    payouts,
    revealed,
    forcedWinnerSeat: winners.length === 1 ? winners[0].seat : null,
  };
  // 摊牌后立刻推一次结果（桌面上的 ± 变化要马上显示）
  socket.notify('onResult', {
    handId: socket.handId(),
    result: socket.lastResult,
    board: socket.board(),
  });
}
