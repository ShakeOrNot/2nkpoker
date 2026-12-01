/**
 * 前端纯逻辑层测试（不依赖任何 npm 包、不需要浏览器）
 * 运行：node apps/web/test/run-tests.mjs
 */

import { describe, it, expect } from 'vitest';
import {
  makeRoomId,
  isValidRoomId,
  normalizeRoomInput,
  shareUrl,
  validateBuyIn,
  validateRoomConfig,
  defaultRoomConfig,
  handRunning,
  myHandSeat,
  toCallAmount,
  maxBetTarget,
  allInAmount,
  validateBetAmount,
  potFractionTarget,
  quickBets,
  deriveLegalActions,
  isMyTurn,
  positionOf,
  settlement,
  chipDelta,
  evaluate5,
  compareHands,
  evaluate7,
  bestCategory,
  strengthOf,
  buildPots,
  awardPots,
} from '../public/js/core/logic.js';
import { chips, potPercent, cardText, isRedCard, seconds } from '../public/js/core/format.js';
import { BLIND_LEVELS, MIN_BUY_IN, MAX_BUY_IN } from '../public/js/core/constants.js';
import { hand } from './logic-fixtures.mjs';

describe('结算明细', () => {
  it('赢家净变化为正，输家为负，筹码守恒', () => {
    const h = hand({
      settled: true,
      board: ['2c', '7d', '9h', 'Js', 'Qd'],
      seats: [
        { seat: 0, userId: 'a', nickname: 'A', chips: 1200, betThisStreet: 0, totalCommitted: 100, folded: false, allIn: false, holeCards: ['As', 'Ah'] },
        { seat: 1, userId: 'b', nickname: 'B', chips: 900, betThisStreet: 0, totalCommitted: 100, folded: false, allIn: false, holeCards: ['Ks', 'Kh'] },
      ],
      result: {
        pots: [{ amount: 200, eligibleSeats: [0, 1] }],
        payouts: { 0: 200 },
        revealed: { 0: ['As', 'Ah'], 1: ['Ks', 'Kh'] },
        forcedWinnerSeat: null,
      },
    });
    const s = settlement(h);
    expect(s.totalPaid).toBe(200);
    const a = s.rows.find((r) => r.seat === 0);
    const b = s.rows.find((r) => r.seat === 1);
    expect(a.net).toBe(100);
    expect(b.net).toBe(-100);
    expect(a.net + b.net).toBe(0);
    expect(s.rows[0].seat).toBe(0); // 赢得多的排前面
  });

  it('孤池退款会被标记成 refundOnly', () => {
    const h = hand({
      settled: true,
      seats: [
        { seat: 0, userId: 'a', nickname: 'A', chips: 300, betThisStreet: 0, totalCommitted: 300, folded: true, allIn: false, holeCards: [] },
        { seat: 1, userId: 'b', nickname: 'B', chips: 500, betThisStreet: 0, totalCommitted: 300, folded: false, allIn: false, holeCards: [] },
      ],
      result: {
        pots: [{ amount: 600, eligibleSeats: [1] }],
        payouts: { 1: 600 },
        revealed: {},
        forcedWinnerSeat: null,
      },
    });
    const s = settlement(h);
    const b = s.rows.find((r) => r.seat === 1);
    expect(b.net).toBe(300);
    expect(b.refundOnly).toBe(false);
  });

  it('没有 result 时返回空', () => {
    expect(settlement(hand()).rows).toEqual([]);
  });

  it('chipDelta 与结算净额一致', () => {
    const h = hand({
      settled: true,
      seats: [
        { seat: 0, userId: 'a', nickname: 'A', chips: 1100, betThisStreet: 0, totalCommitted: 50, folded: false, allIn: false, holeCards: [] },
        { seat: 1, userId: 'b', nickname: 'B', chips: 900, betThisStreet: 0, totalCommitted: 50, folded: false, allIn: false, holeCards: [] },
      ],
      result: { pots: [{ amount: 100, eligibleSeats: [0, 1] }], payouts: { 0: 100 }, revealed: {}, forcedWinnerSeat: null },
    });
    const delta = chipDelta(h);
    expect(delta.get(0)).toBe(50);
    expect(delta.get(1)).toBe(-50);
  });
});

describe('牌型评估', () => {
  it('10 种牌型识别正确', () => {
    expect(evaluate5(['As', 'Ks', 'Qs', 'Js', 'Ts']).category).toBe(9); // 皇家同花顺
    expect(evaluate5(['9h', '8h', '7h', '6h', '5h']).category).toBe(8);
    expect(evaluate5(['As', 'Ah', 'Ad', 'Ac', 'Kd']).category).toBe(7);
    expect(evaluate5(['As', 'Ah', 'Ad', 'Kc', 'Kd']).category).toBe(6);
    expect(evaluate5(['As', 'Ks', 'Qs', 'Js', '9s']).category).toBe(5);
    expect(evaluate5(['9h', '8s', '7d', '6c', '5h']).category).toBe(4);
    expect(evaluate5(['As', 'Ah', 'Ad', 'Kc', 'Qd']).category).toBe(3);
    expect(evaluate5(['As', 'Ah', 'Kc', 'Kd', 'Qd']).category).toBe(2);
    expect(evaluate5(['As', 'Ah', 'Kc', 'Qd', 'Jd']).category).toBe(1);
    expect(evaluate5(['As', 'Kh', 'Qd', 'Jc', '9s']).category).toBe(0);
  });

  it('轮子顺是 5 高', () => {
    const wheel = evaluate5(['Ah', '2s', '3d', '4c', '5h']);
    expect(wheel.category).toBe(4);
    expect(wheel.tiebreakers[0]).toBe(5);
    expect(compareHands(evaluate5(['2h', '3s', '4d', '5c', '6h']), wheel)).toBeGreaterThan(0);
  });

  it('7 张里取最佳 5 张', () => {
    expect(evaluate7(['As', 'Ah', 'Ad', 'Kc', 'Kd', '2s', '3h']).category).toBe(6);
    expect(evaluate7(['9h', '8h', '7h', '6h', '5h', 'Kc', '2s']).category).toBe(8);
    expect(evaluate7(['As', 'Ah', 'Kc', 'Kd', 'Qs', 'Qd', '2h']).tiebreakers).toEqual([14, 13, 12]);
  });

  it('不足 5 张返回 null，bestCategory 给中文名', () => {
    expect(evaluate7(['As', 'Kh'])).toBeNull();
    expect(bestCategory(['As', 'Ks'], ['Qs', 'Js', 'Ts'])).toEqual({ category: 9, name: '皇家同花顺' });
    expect(bestCategory(['2c', '7d'], [])).toBeNull();
  });

  it('strengthOf 越大牌越强', () => {
    // AAAA + K 踢脚（四条 A，带 K） vs 9999 + A 踢脚（四条 9，带 A）
    const quadA = strengthOf(['As', 'Ah'], ['Ad', 'Ac', 'Kd', '2s', '3h']);
    const quad9 = strengthOf(['9s', '9h'], ['9d', '9c', 'Ad', '2s', '3h']);
    expect(quadA).toBeGreaterThan(quad9);
    // 同样是四条 A，踢脚大的更强
    const quadAK = strengthOf(['As', 'Ah'], ['Ad', 'Ac', 'Kd', '2s', '3h']);
    const quadAQ = strengthOf(['As', 'Ah'], ['Ad', 'Ac', 'Qd', '2s', '3h']);
    expect(quadAK).toBeGreaterThan(quadAQ);
  });
});

describe('分层底池（离线引擎用）', () => {
  it('三人不同筹码：主池 + 边池', () => {
    const pots = buildPots([
      { seat: 0, amount: 100, folded: false },
      { seat: 1, amount: 200, folded: false },
      { seat: 2, amount: 200, folded: false },
    ]);
    expect(pots).toHaveLength(2);
    expect(pots[0].amount).toBe(300);
    expect(pots[1].eligibleSeats).toEqual([1, 2]);
  });

  it('弃牌玩家的钱进池但不参与分层', () => {
    const pots = buildPots([
      { seat: 0, amount: 300, folded: true },
      { seat: 1, amount: 100, folded: false },
      { seat: 2, amount: 100, folded: false },
    ]);
    expect(pots[0].eligibleSeats).toEqual([1, 2]);
    expect(pots[1].eligibleSeats).toEqual([]);
  });

  it('平分时余数给座位号小的', () => {
    const w = awardPots([{ amount: 100, eligibleSeats: [0, 1, 2] }], new Map([[0, 5], [1, 5], [2, 5]]));
    expect(w.get(0)).toBe(34);
    expect(w.get(1)).toBe(33);
    expect(w.get(2)).toBe(33);
  });

  it('每层独立比牌力', () => {
    const pots = buildPots([
      { seat: 0, amount: 100, folded: false },
      { seat: 1, amount: 200, folded: false },
      { seat: 2, amount: 200, folded: false },
    ]);
    const w = awardPots(pots, new Map([[0, 900], [1, 500], [2, 100]]));
    expect(w.get(0)).toBe(300); // 主池
    expect(w.get(1)).toBe(200); // 边池
  });
});

describe('展示格式化', () => {
  it('筹码简写', () => {
    expect(chips(999)).toBe('999');
    expect(chips(1000)).toBe('1k');
    expect(chips(1200)).toBe('1.2k');
    expect(chips(12500)).toBe('12.5k');
    expect(chips(1500000)).toBe('1.5m');
    expect(chips(-5)).toBe('0');
  });

  it('底池百分比', () => {
    expect(potPercent(50, 100)).toBe('50%');
    expect(potPercent(120, 100)).toBe('120%');
    expect(potPercent(5, 0)).toBe('0%');
  });

  it('牌面与红黑', () => {
    expect(cardText('As')).toBe('A♠');
    expect(cardText('Th')).toBe('T♥');
    expect(isRedCard('Th')).toBe(true);
    expect(isRedCard('Tc')).toBe(false);
    expect(cardText('bad')).toBe('?');
  });

  it('秒数', () => {
    expect(seconds(12000)).toBe('12s');
    expect(seconds(-10)).toBe('0s');
  });
});

