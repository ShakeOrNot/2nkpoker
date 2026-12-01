import { maybeStartHand } from '../handOrchestrator.js';
import { broadcastTable } from '../../ws/handlers/table.sit.js';
import { defer } from './defer.js';
import { nextHandTimers, clearNextHandTimer, SHOW_HOLD_EXTRA_MS } from './store.js';

/** 安排下一手在 dueAt 开始 */
export function armNextHand(nsp, t, dueAt) {
  clearNextHandTimer(t.tableId);
  const delay = Math.max(0, dueAt - Date.now());
  const timer = setTimeout(() => {
    nextHandTimers.delete(t.tableId);
    t.actor.run(() => {
      if (!maybeStartHand(t)) return;
      broadcastTable(nsp, t);
      defer.broadcastHandStart(nsp, t);
      defer.broadcastActionRequest(nsp, t);
    });
  }, delay);
  nextHandTimers.set(t.tableId, { timer, dueAt });
}

/**
 * 检测到秀牌后，把下一手至少推迟到"现在 + ms"（默认 3 秒），
 * 让所有人看清楚秀出的牌。
 */
export function delayNextHand(nsp, t, ms = SHOW_HOLD_EXTRA_MS) {
  const entry = nextHandTimers.get(t.tableId);
  if (!entry) return;
  armNextHand(nsp, t, entry.dueAt + ms);
}
