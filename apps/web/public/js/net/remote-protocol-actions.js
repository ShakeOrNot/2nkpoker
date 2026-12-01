/**
 * 远端协议适配：我们的请求 → 远端事件。
 */

import { ACTION_TO_REMOTE, remoteActionOf } from './remote-protocol-shared.js';

/**
 * @param {any} socket
 * @param {string} event
 * @param {any} payload
 * @param {{ timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, code?: string, message?: string, [k: string]: any }>}
 */
export async function requestRemote(socket, event, payload, options = {}) {
  void options;
  if (!socket.socket || !socket.connected) return { ok: false, code: 'NOT_CONNECTED', message: '还没连上服务器' };

  switch (event) {
    case 'table:join': {
      if (payload?.tableId) socket.roomId = String(payload.tableId);
      return socket.joinRoom();
    }
    case 'table:sit': {
      // 他们的"加入房间"就等于入座；已在座时幂等返回
      if (socket.mySeat != null) return { ok: true, seat: socket.mySeat - 1 };
      return socket.joinRoom();
    }
    case 'table:stand':
      return { ok: false, code: 'INVALID_ACTION', message: '这个服务器不支持离座' };
    case 'table:ready': {
      return socket.setReady(Boolean(payload?.ready));
    }
    case 'game:action': {
      return socket.sendAction(payload?.action, payload);
    }
    default:
      return { ok: false, code: 'INVALID_PAYLOAD', message: `远端协议不支持 ${event}` };
  }
}

/**
 * 加入房间（= 入座）。等 joinSuccess / joinFailed 回来再 resolve。
 * 重复调用是幂等的：已经在座就直接返回，避免远端报"名字被占用"。
 * @param {any} socket
 * @returns {Promise<{ ok: boolean, code?: string, message?: string, seat?: number }>}
 */
export function joinRoomRemote(socket) {
  if (socket.mySeat != null) {
    // 已经在座：不重复请求，直接按当前状态推一份快照
    socket.publishSnapshot();
    return Promise.resolve({ ok: true, seat: socket.mySeat - 1, restored: true });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.pendingJoin = null;
      resolve({ ok: false, code: 'NETWORK', message: '加入房间超时' });
    }, 8000);
    socket.pendingJoin = (result) => {
      clearTimeout(timer);
      socket.pendingJoin = null;
      resolve(result);
    };
    socket.onLog(`emit joinRoom { roomId: ${socket.roomId}, playerName: ${socket.playerName} }`);
    socket.socket.emit('joinRoom', { roomId: socket.roomId, playerName: socket.playerName });
  });
}

/**
 * @param {any} socket
 * @param {boolean} ready
 * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
 */
export function setReadyRemote(socket, ready) {
  if (socket.mySeat == null) return Promise.resolve({ ok: false, code: 'NOT_SEATED', message: '还没入座' });
  if (ready === socket.ready) return Promise.resolve({ ok: true });
  socket.ready = ready;
  // 他们的 playerReady 相当于"切换准备"，没有取消准备的接口
  socket.onLog(`emit playerReady { roomId: ${socket.roomId} }`);
  socket.socket.emit('playerReady', { roomId: socket.roomId });
  return Promise.resolve({ ok: true });
}

/**
 * @param {any} socket
 * @param {{ type: string, amount?: number }} action
 * @param {any} payload
 * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
 */
export function sendActionRemote(socket, action, payload) {
  void payload;
  const type = String(action?.type ?? '');
  if (!ACTION_TO_REMOTE[type] && type !== 'all_in') {
    return Promise.resolve({ ok: false, code: 'INVALID_ACTION', message: `远端不支持 ${type}` });
  }
  const state = socket.gameState;
  if (!state?.started) return Promise.resolve({ ok: false, code: 'HAND_NOT_ACTIVE', message: '当前没有进行中的牌局' });
  if (state.currentTurn !== socket.mySeat) return Promise.resolve({ ok: false, code: 'NOT_YOUR_TURN', message: '还没轮到你' });

  const me = socket.me();
  if (!me) return Promise.resolve({ ok: false, code: 'NOT_SEATED', message: '你不在座位上' });

  const maxTarget = (me.currentBet ?? 0) + (me.chips ?? 0);
  const toCall = Math.max(0, (state.currentBet ?? 0) - (me.currentBet ?? 0));

  /** 远端只认 amount = "本街下注到的总额" */
  let amount;
  if (type === 'all_in') {
    // 他们只有 raise，全下就等于"加注到自己的全部筹码"；如果不够跟注也照样推出去
    amount = maxTarget;
  } else if (type === 'bet' || type === 'raise') {
    amount = Math.floor(Number(action?.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      return Promise.resolve({ ok: false, code: 'INVALID_ACTION', message: '下注金额不合法' });
    }
    if (amount > maxTarget) {
      return Promise.resolve({ ok: false, code: 'INSUFFICIENT_CHIPS', message: `最多只能下到 ${maxTarget}` });
    }
    const minRaiseTo = (state.currentBet ?? 0) + (state.lastRaiseAmount ?? state.bigBlind ?? 20);
    if (amount < minRaiseTo && amount !== maxTarget) {
      return Promise.resolve({ ok: false, code: 'INVALID_ACTION', message: `加注至少要到 ${minRaiseTo}（或直接全下 ${maxTarget}）` });
    }
  }

  /** 远端只有 raise；bet / raise / all_in 统一发 raise，并带上"本街下注到多少" */
  const isAggressive = type === 'bet' || type === 'raise' || type === 'all_in';
  const remoteAction = isAggressive ? 'raise' : remoteActionOf(type);

  const outgoing = { roomId: socket.roomId, action: remoteAction };
  if (isAggressive) outgoing.amount = amount;
  socket.onLog(`emit playerAction ${JSON.stringify(outgoing)}`);
  socket.socket.emit('playerAction', outgoing);
  void toCall;
  return Promise.resolve({ ok: true });
}
