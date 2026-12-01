/**
 * logic 测试共享夹具（不依赖任何 npm 包、不需要浏览器）。
 * 被同目录的 logic-*.test.mjs 引用；本身不是测试文件，run-tests.mjs 不会收集。
 */

/**
 * 造一份 hand 快照
 * @param {any} over
 */
export function hand(over = {}) {
  const seats = over.seats ?? [
    { seat: 0, userId: 'a', nickname: 'A', chips: 1000, betThisStreet: 0, totalCommitted: 0, folded: false, allIn: false, holeCards: [] },
    { seat: 1, userId: 'b', nickname: 'B', chips: 1000, betThisStreet: 0, totalCommitted: 0, folded: false, allIn: false, holeCards: [] },
    { seat: 2, userId: 'c', nickname: 'C', chips: 1000, betThisStreet: 0, totalCommitted: 0, folded: false, allIn: false, holeCards: [] },
  ];
  return {
    handId: 'h1',
    street: 'PREFLOP',
    board: [],
    buttonSeat: 0,
    smallBlind: 10,
    bigBlind: 20,
    seats,
    currentTurnSeat: 0,
    currentBet: over.currentBet ?? 0,
    minRaise: 20,
    pot: over.pot ?? 100,
    version: 3,
    settled: over.settled ?? false,
    result: over.result ?? null,
    ...over,
  };
}
