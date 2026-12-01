/**
 * 牌桌定时器集合 + 超时/停顿参数。
 * 所有流程模块共用同一份 Map：拆文件后也不会出现两套定时器、两套清理。
 */

const ACTION_TIMEOUT_MS = Number(process.env.ACTION_TIMEOUT_MS ?? 30000);
/** 一条街结束到下一条街发牌之间的停顿（给前端做翻牌动画） */
const STREET_DELAY_MS = Number(process.env.STREET_DELAY_MS ?? 1200);
// 一手结束后停多久再开下一手：留给前端放结算动画/浮层。
// 以前这里是立刻开下一手，浮层刚出现就被 hand:start 冲掉了。
const SETTLE_HOLD_MS = Number(process.env.SETTLE_HOLD_MS ?? 5000);
/** 秀牌后额外留给牌桌展示的时间 */
const SHOW_HOLD_EXTRA_MS = 3000;
const RUNOUT_TIMEOUT_MS = Number(process.env.RUNOUT_TIMEOUT_MS ?? 30000);
const RUNOUT_BOARD_MS = Number(process.env.RUNOUT_BOARD_MS ?? 3000);

export {
  ACTION_TIMEOUT_MS,
  STREET_DELAY_MS,
  SETTLE_HOLD_MS,
  SHOW_HOLD_EXTRA_MS,
  RUNOUT_TIMEOUT_MS,
  RUNOUT_BOARD_MS,
};

/** @type {Map<string, NodeJS.Timeout>} */
export const timers = new Map();
/** 结算后"等一会儿再开下一手"的定时器，每桌一个，防重复 */
/** @type {Map<string, NodeJS.Timeout>} */
export const nextHandTimers = new Map();
/** 街道推进延迟定时器（翻牌/转牌/河牌前的 1 秒） */
/** @type {Map<string, NodeJS.Timeout>} */
export const streetTimers = new Map();
/** 跑马协商定时器（15 秒没人达成一致就按 1 次发） */
/** @type {Map<string, NodeJS.Timeout>} */
export const runoutTimers = new Map();
/** 跑马多 board 逐个亮牌的定时器 */
/** @type {Map<string, NodeJS.Timeout>} */
export const revealTimers = new Map();

/** 取消跑马协商/亮牌定时器 */
export function clearRunoutTimer(tableId) {
  for (const map of [runoutTimers, revealTimers]) {
    const timer = map.get(tableId);
    if (timer) clearTimeout(timer);
    map.delete(tableId);
  }
}

export function clearActionTimer(tableId) {
  const t = timers.get(tableId);
  if (t) clearTimeout(t);
  timers.delete(tableId);
}

/** 取消"下一手"的排队定时器（离桌/断线清理时用） */
export function clearNextHandTimer(tableId) {
  const entry = nextHandTimers.get(tableId);
  if (entry) clearTimeout(entry.timer ?? entry);
  nextHandTimers.delete(tableId);
}

/** 取消街道推进定时器（解散/清桌时用） */
export function clearStreetTimer(tableId) {
  const t = streetTimers.get(tableId);
  if (t) clearTimeout(t);
  streetTimers.delete(tableId);
}
