/**
 * 远端协议适配：协议常量与简单映射。
 */

/** 他们的 phase → 我们的 street */
export const PHASE_TO_STREET = {
  preflop: 'PREFLOP',
  flop: 'FLOP',
  turn: 'TURN',
  river: 'RIVER',
  showdown: 'SETTLED',
};

/** 我们的动作类型 → 他们的 action */
export const ACTION_TO_REMOTE = {
  fold: 'fold',
  check: 'check',
  call: 'call',
  bet: 'raise',    // 他们只有 raise；无人下注时的 raise 等价于我们的 bet
  raise: 'raise',
};

/**
 * @param {string} type
 * @returns {string}
 */
export function remoteActionOf(type) {
  return ACTION_TO_REMOTE[type] ?? '';
}

/**
 * @param {{ roomId: string }} socket
 * @returns {string}
 */
export function remoteHandId(socket) {
  return `remote_${socket.roomId}`;
}
