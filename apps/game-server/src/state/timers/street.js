import { advancePendingStreet } from '@2nkpoker/poker-engine';
import { broadcastTable } from '../../ws/handlers/table.sit.js';
import { equityShares } from '../equity.js';
import { broadcastActionRequest } from './action.js';
import { defer } from './defer.js';
import { broadcastResult } from './result.js';
import {
  STREET_DELAY_MS,
  clearActionTimer,
  clearStreetTimer,
  streetTimers,
} from './store.js';

/**
 * 本街结束后延迟推进下一条街（1 秒动画时间）：
 * 期间 board 不变、没有 action_request；到点后再广播新街 + 公共牌。
 * @param {import('socket.io').Namespace} nsp
 * @param {any} t
 */
export function scheduleStreetAdvance(nsp, t) {
  clearStreetTimer(t.tableId);
  const handId = t.handState?.handId;
  const timer = setTimeout(() => {
    streetTimers.delete(t.tableId);
    t.actor.run(() => {
      if (!t.handState || t.handState.handId !== handId || !t.handState.pendingStreetAdvance) return;
      const { state } = advancePendingStreet(t.handState);
      t.handState = state;
      t.version += 1;

      if (t.handState.settled) {
        clearActionTimer(t.tableId);
        broadcastResult(nsp, t, handId);
        return;
      }
      broadcastTable(nsp, t);
      // 跑马（只跑 1 次）时每条街更新一次胜率，前端实时显示
      let equities = null;
      if (t.runoutReveal && t.runoutReveal.handId === handId) {
        try {
          const shares = equityShares({
            board: t.handState.board,
            seats: t.runoutReveal.seats.map((s) => ({ seat: s.seat, holeCards: s.holeCards })),
            samples: 8000,
          });
          equities = t.runoutReveal.seats.map((s) => ({
            seat: s.seat,
            equity: shares.get(s.seat) ?? 0,
          }));
          t.runoutReveal.equities = equities;
        } catch {
          equities = null;
        }
      }
      // 给前端的显式动画事件（没有监听也不影响）
      nsp.to(`table:${t.tableId}`).emit('game:street', {
        handId,
        street: t.handState.street,
        board: [...t.handState.board],
        ...(equities ? { equities } : {}),
      });
      // 跑马时引擎每次只发一条街：还有下一条就继续按节奏推进
      if (t.handState.pendingStreetAdvance) {
        scheduleStreetAdvance(nsp, t);
        return;
      }
      broadcastActionRequest(nsp, t);
    });
  }, STREET_DELAY_MS);
  streetTimers.set(t.tableId, timer);
}

// 行动超时那条路径要回到街道推进，注册给 defer（见 defer.js 的说明）
defer.scheduleStreetAdvance = scheduleStreetAdvance;
