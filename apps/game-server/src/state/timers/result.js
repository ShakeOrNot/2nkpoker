import { cleanupAfterHand } from '../handOrchestrator.js';
import { recordHandResult } from '../handStats.js';
import { recordHandHistory } from '../../users/handHistoryStore.js';
import { broadcastTable } from '../../ws/handlers/table.sit.js';
import { armNextHand } from './nextHand.js';
import { findSocketByUserId } from './seats.js';
import {
  SETTLE_HOLD_MS,
  SHOW_HOLD_EXTRA_MS,
  clearRunoutTimer,
  clearStreetTimer,
} from './store.js';

/** 广播结算 + 清理 + 尝试开下一手 */
export function broadcastResult(nsp, t, handId) {
  clearStreetTimer(t.tableId);
  clearRunoutTimer(t.tableId);
  t.runout = null;
  t.runoutReveal = null;
  // 结算明细需要的座位信息（昵称/投入/弃牌）必须随结果一起发出去：
  // 紧接着 cleanupAfterHand 会把 handState 清空，客户端手里就没有座位数据，
  // 结算浮层会因为"没有 seats"画不出来（这就是联机模式少结算框的原因）。
  // 注意：不含 holeCards，亮牌只走 result.revealed，避免泄露未亮牌的手牌。
  const publicSeats = t.handState.seats.map((s) => ({
    seat: s.seat,
    userId: s.userId,
    nickname: s.nickname,
    chips: s.chips,
    betThisStreet: s.betThisStreet,
    totalCommitted: s.totalCommitted,
    folded: s.folded,
    allIn: s.allIn,
  }));

  nsp.to(`table:${t.tableId}`).emit('game:result', {
    handId,
    result: t.handState.result,
    board: t.handState.board,
    seats: publicSeats,
  });

  // 结算后 5 秒内允许参与者主动秀牌（已 showdown 亮过的不重复）
  t.lastHand = {
    handId,
    at: Date.now(),
    seats: t.handState.seats.map((s) => ({
      seat: s.seat,
      userId: s.userId,
      nickname: s.nickname,
      holeCards: [...s.holeCards],
      folded: s.folded,
    })),
    revealed: t.handState.result.revealed ?? {},
    shown: new Set(),
    shownCards: new Map(),
    holdExtended: false,
  };

  // 手牌进行中排队要秀的牌：结算时自动亮出
  const queued = t.showQueue ?? new Map();
  t.showQueue = new Map();
  for (const [seat, item] of queued) {
    t.lastHand.shown.add(seat);
    t.lastHand.shownCards.set(seat, item.cards);
    nsp.to(`table:${t.tableId}`).emit('game:show_cards', {
      handId,
      seat,
      nickname: item.nickname,
      cards: item.cards,
    });
  }
  if (queued.size) t.lastHand.holdExtended = true;

  // 战绩入库（必须在 cleanupAfterHand 清空 handState 之前）
  try {
    recordHandResult(t);
    // 牌谱写失败最多丢一手回放，不能阻塞结算和开下一手。
    try {
      recordHandHistory(t);
    } catch (err) {
      console.error('[hand-history] record failed', err?.message ?? err);
    }
  } catch (err) {
    console.error('[stats] record failed', err?.message ?? err);
  }

  const seated = cleanupAfterHand(t);

  // 排队补位的人：把座位写回他们的 socket。
  // 不写的话他们拿不到自己的手牌、也点不了准备 —— 整桌会卡在一个永远不 ready 的幽灵座位上。
  for (const { userId, seat } of seated) {
    const sid = findSocketByUserId(nsp, t.tableId, userId);
    const sock = sid ? nsp.sockets.get(sid) : null;
    if (!sock) {
      // 人已经不在了（关页面/断线）：不留幽灵座位，让他下次重新排队
      t.seats.delete(seat);
      t.userToSeat.delete(userId);
      t.version += 1;
      continue;
    }
    sock.data.tableId = t.tableId;
    sock.data.seat = seat;
    sock.join(`table:${t.tableId}`);
  }

  broadcastTable(nsp, t);

  // 结算后停 SETTLE_HOLD_MS 再开下一手：让前端有时间播结算浮层/动画。
  // 期间有人离座/取消准备的话，maybeStartHand 会自然返回 false。
  // 如果本手有人预约秀牌，再多留 3 秒给大家看牌。
  armNextHand(
    nsp,
    t,
    Date.now() + SETTLE_HOLD_MS + (queued.size ? SHOW_HOLD_EXTRA_MS : 0),
  );
}
