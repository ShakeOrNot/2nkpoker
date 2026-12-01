import { playAction, maybeStartHand } from '../handOrchestrator.js';
import { broadcastTable } from '../../ws/handlers/table.sit.js';
import { defer } from './defer.js';
import { broadcastResult } from './result.js';
import { computeLegalActions, findSocketByUserId } from './seats.js';
import { ACTION_TIMEOUT_MS, timers, clearActionTimer } from './store.js';

/** 广播"这手牌开始" */
export function broadcastHandStart(nsp, t) {
  if (!t.handState) return;
  nsp.to(`table:${t.tableId}`).emit('hand:start', {
    handId: t.handState.handId,
    buttonSeat: t.handState.buttonSeat,
    smallBlind: t.handState.smallBlind,
    bigBlind: t.handState.bigBlind,
  });
}

/** 广播"该谁行动"+ 启动超时计时器 */
export function broadcastActionRequest(nsp, t) {
  clearActionTimer(t.tableId);
  if (!t.handState || t.handState.settled) return;
  const turnSeat = t.handState.currentTurnSeat;
  if (turnSeat == null) return;

  const handId = t.handState.handId;
  const s = t.seats.get(turnSeat);

  // 只给当前行动者发 action_request
  if (s) {
    const socketId = findSocketByUserId(nsp, t.tableId, s.userId);
    if (socketId) {
      const sock = nsp.sockets.get(socketId);
      if (sock) {
        sock.emit('game:action_request', {
          handId,
          seat: turnSeat,
          legalActions: computeLegalActions(t, turnSeat),
          deadline: Date.now() + ACTION_TIMEOUT_MS,
          version: t.handState.version,
        });
      }
    }
  }

  // 启动超时
   const player = t.seats.get(turnSeat);
   // 掉线的、或已经点了"本手结束后离桌"的：别让整桌等他 30 秒，100ms 后直接代打
   const delay = (player && (!player.connected || player.leaving)) ? 100 : ACTION_TIMEOUT_MS;
   const timer = setTimeout(() => {
    timers.delete(t.tableId);
    t.actor.run(() => {
      console.log('[TIMER] 超时回调触发, tableId=', t.tableId, 'handId=', handId, 'handState=', t.handState ? t.handState.handId : 'null');
      // 没有进行中的手牌：可能是上一手结束、下一手没开起来
      if (!t.handState) {
        if (maybeStartHand(t)) {
          broadcastTable(nsp, t);
          broadcastHandStart(nsp, t);
          broadcastActionRequest(nsp, t);
        }
        return;
      }
      // hand 已经换了（比如开了新的一手）：旧计时器作废
      if (t.handState.handId !== handId) return;
      if (t.handState.currentTurnSeat !== turnSeat) return;

      const hs = t.handState.seats.find((x) => x.seat === turnSeat);
      if (!hs) return;
      const toCall = t.handState.currentBet - hs.betThisStreet;
      const action = toCall === 0 ? { type: 'check' } : { type: 'fold' };

      const result = playAction(t, turnSeat, action, t.handState.version, { deferStreet: true });
      if (!result.ok) return;

      nsp.to(`table:${t.tableId}`).emit('game:action_applied', {
        seat: turnSeat,
        action,
        handId,
        timeout: true,
      });
      broadcastTable(nsp, t);

      if (t.handState.settled) {
        broadcastResult(nsp, t, handId);
      } else if (t.handState.pendingStreetAdvance) {
        // 跑马且牌没发完：先问双方跑几次；否则按 1 秒推进
        if (!defer.maybeOfferRunout(nsp, t)) defer.scheduleStreetAdvance(nsp, t);
      } else {
        broadcastActionRequest(nsp, t);
      }
    });
  }, delay);
  timers.set(t.tableId, timer);
}

// 下一手排队那套定时器要回调这里，注册给 defer（见 defer.js 的说明）
defer.broadcastHandStart = broadcastHandStart;
defer.broadcastActionRequest = broadcastActionRequest;
