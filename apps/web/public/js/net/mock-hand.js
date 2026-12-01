/**
 * 离线牌局引擎：本地一手牌。
 *
 * 规则与服务端 state-machine.js 保持一致。
 */

import {
  buildPots,
  awardPots,
  strengthOf,
  validateBetAmount,
  toCallAmount,
  maxBetTarget,
} from '../core/logic.js';
import { newDeck } from './mock-deck.js';
import { botStrengthOf, decideBotAction } from './mock-bot.js';

const STREETS = ['PREFLOP', 'FLOP', 'TURN', 'RIVER'];

/**
 * 本地一手牌：规则与服务端 state-machine.js 保持一致
 */
export class LocalHand {
  /**
   * @param {{ handId: string, buttonSeat: number, smallBlind: number, bigBlind: number, players: Array<any> }} input
   */
  constructor(input) {
    this.handId = input.handId;
    this.smallBlind = input.smallBlind;
    this.bigBlind = input.bigBlind;
    this.buttonSeat = input.buttonSeat;
    this.ante = input.ante ?? 0;
    this.deck = newDeck();
    this.board = [];
    this.street = 'PREFLOP';
    this.settled = false;
    this.result = null;
    this.version = 1;
    this.currentBet = input.bigBlind;
    this.minRaise = input.bigBlind;
    this.actionLog = [];

    const sorted = [...input.players].sort((a, b) => a.seat - b.seat);
    this.seats = sorted.map((p) => ({
      seat: p.seat,
      userId: p.userId,
      nickname: p.nickname,
      chips: p.chips,
      holeCards: [],
      betThisStreet: 0,
      totalCommitted: 0,
      folded: false,
      allIn: false,
      hasActedThisStreet: false,
    }));
    this.n = this.seats.length;

    /* 座位号 ↔ 下标分离：this.seats 是按座位号排序的参局者数组，
       内部环形计算（盲注/发牌/行动顺序）一律用下标，
       对外（currentTurnSeat/lastAggressor）一律用座位号。
       之前的实现拿座位号当数组下标，座位不连续时（如 0/2/5）
       盲注扣错人、行动顺序错乱、轮到的人亮错灯。 */
    this.idxOfSeat = (seat) => {
      const idx = this.seats.findIndex((s) => s.seat === seat);
      return idx >= 0 ? idx : 0;
    };
    this.seatOfIdx = (idx) => (idx == null ? null : this.seats[idx].seat);

    const buttonIdx = this.idxOfSeat(this.buttonSeat);
    const sbIdx = this.n === 2 ? buttonIdx : this.nextSeat(buttonIdx);
    const bbIdx = this.nextSeat(sbIdx);
    this.postBlind(sbIdx, this.smallBlind);
    this.postBlind(bbIdx, this.bigBlind);
    if (this.ante > 0) this.postAnte(this.ante);

    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < this.n; i++) {
        const idx = (sbIdx + i) % this.n;
        this.seats[idx].holeCards.push(this.deck.shift());
      }
    }
    this.lastAggressor = this.seats[bbIdx].seat;
    // 翻前第一个行动者：BB 的下一位（heads-up 即按钮位/SB）
    this.currentTurnSeat = this.seatOfIdx(this.firstAbleFrom((bbIdx + 1) % this.n));
  }

  /**
   * @param {number} seat
   */
  postBlind(seat, amount) {
    const s = this.seats[seat];
    const pay = Math.min(amount, s.chips);
    s.chips -= pay;
    s.betThisStreet += pay;
    s.totalCommitted += pay;
    if (s.chips === 0) s.allIn = true;
  }

  /** 前注：每个人都要交，但不算本街下注 */
  postAnte(amount) {
    for (const s of this.seats) {
      const pay = Math.min(amount, s.chips);
      s.chips -= pay;
      s.totalCommitted += pay;
      if (s.chips === 0) s.allIn = true;
    }
  }

  /**
   * @param {number} from
   * @returns {number}
   */
  nextSeat(from) {
    return (from + 1) % this.n;
  }

  /**
   * 从 from 下标起，找到第一个还能行动的参局者下标
   * @param {number} from
   * @returns {number|null}
   */
  firstAbleFrom(from) {
    for (let i = 0; i < this.n; i++) {
      const idx = (from + i) % this.n;
      const s = this.seats[idx];
      if (!s.folded && !s.allIn && s.chips > 0) return idx;
    }
    return null;
  }

  /**
   * 从 from 下标的下一位起找下一个要行动的人（下标）
   * @param {number} from
   * @returns {number|null}
   */
  nextToActIdx(from) {
    for (let i = 1; i <= this.n; i++) {
      const idx = (from + i) % this.n;
      const s = this.seats[idx];
      if (s.folded || s.allIn || s.chips <= 0) continue;
      if (!s.hasActedThisStreet || s.betThisStreet < this.currentBet) return idx;
    }
    return null;
  }

  /**
   * @returns {number}
   */
  potTotal() {
    return this.seats.reduce((sum, s) => sum + s.totalCommitted, 0);
  }

  /**
   * 对外快照（隐藏别人手牌）
   * @param {number|null} forSeat
   */
  snapshot(forSeat) {
    return {
      handId: this.handId,
      street: this.street,
      board: [...this.board],
      buttonSeat: this.buttonSeat,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.ante,
      seats: this.seats.map((s) => ({
        seat: s.seat,
        userId: s.userId,
        nickname: s.nickname,
        chips: s.chips,
        betThisStreet: s.betThisStreet,
        totalCommitted: s.totalCommitted,
        folded: s.folded,
        allIn: s.allIn,
        sittingOut: false,
        holeCards: s.seat === forSeat ? [...s.holeCards] : [],
      })),
      currentTurnSeat: this.currentTurnSeat,
      currentBet: this.currentBet,
      minRaise: this.minRaise,
      pot: this.potTotal(),
      version: this.version,
      settled: this.settled,
      result: this.result,
    };
  }

  /**
   * 执行动作（seat 为真实座位号；内部按下标定位）
   * @param {number} seat
   * @param {{type: string, amount?: number}} action
   * @returns {{ ok: boolean, code?: string, events: any[] }}
   */
  act(seat, action) {
    if (this.settled) return { ok: false, code: 'HAND_NOT_ACTIVE', events: [] };
    if (this.currentTurnSeat !== seat) return { ok: false, code: 'NOT_YOUR_TURN', events: [] };
    const idx = this.idxOfSeat(seat);
    const me = this.seats[idx];
    if (!me || me.folded || me.allIn) return { ok: false, code: 'INVALID_ACTION', events: [] };

    const toCall = toCallAmount(this.snapshot(null), seat);
    const maxTarget = maxBetTarget(this.snapshot(null), seat);
    let pay = 0;
    let isRaise = false;

    switch (action.type) {
      case 'fold':
        me.folded = true;
        break;
      case 'check':
        if (toCall !== 0) return { ok: false, code: 'INVALID_ACTION', events: [] };
        break;
      case 'call':
        if (toCall === 0) return { ok: false, code: 'INVALID_ACTION', events: [] };
        pay = Math.min(toCall, me.chips);
        break;
      case 'bet':
      case 'raise': {
        const check = validateBetAmount(this.snapshot(null), seat, action.amount ?? 0);
        if (!check.ok) return { ok: false, code: check.code ?? 'INVALID_ACTION', events: [] };
        pay = check.clamped - me.betThisStreet;
        isRaise = true;
        break;
      }
      case 'all_in':
        pay = me.chips;
        isRaise = me.betThisStreet + pay > this.currentBet;
        break;
      default:
        return { ok: false, code: 'INVALID_ACTION', events: [] };
    }

    if (pay > me.chips) return { ok: false, code: 'INSUFFICIENT_CHIPS', events: [] };
    me.chips -= pay;
    me.betThisStreet += pay;
    me.totalCommitted += pay;
    me.hasActedThisStreet = true;
    if (me.chips === 0) me.allIn = true;
    void maxTarget;

    if (me.betThisStreet > this.currentBet) {
      const raiseSize = me.betThisStreet - this.currentBet;
      if (raiseSize >= this.minRaise) {
        this.minRaise = raiseSize;
        for (const s of this.seats) if (s.seat !== seat) s.hasActedThisStreet = false;
      }
      this.currentBet = me.betThisStreet;
      this.lastAggressor = seat;
    }
    this.version += 1;
    this.actionLog.push({ seat, action, pay });

    const events = [{ type: 'action', seat, action, pay, isRaise, handId: this.handId }];

    const alive = this.seats.filter((s) => !s.folded);
    if (alive.length === 1) {
      this.settle(alive[0].seat);
      events.push({ type: 'settled' });
      return { ok: true, events };
    }

    const nextIdx = this.nextToActIdx(idx);
    if (nextIdx == null) {
      const advanced = this.advanceStreet();
      events.push(...advanced);
    } else {
      this.currentTurnSeat = this.seatOfIdx(nextIdx);
      events.push({ type: 'turn', seat: this.currentTurnSeat });
    }
    return { ok: true, events };
  }

  /**
   * @returns {any[]} 事件
   */
  advanceStreet() {
    for (const s of this.seats) {
      s.betThisStreet = 0;
      s.hasActedThisStreet = false;
    }
    this.currentBet = 0;
    this.minRaise = this.bigBlind;

    const idx = STREETS.indexOf(this.street);
    if (idx < 0 || idx >= STREETS.length - 1) {
      this.settle(null);
      return [{ type: 'settled' }];
    }
    const next = STREETS[idx + 1];
    this.street = next;
    const draw = next === 'FLOP' ? 3 : 1;
    for (let i = 0; i < draw; i++) this.board.push(this.deck.shift());
    this.version += 1;

    const ableToBet = this.seats.filter((s) => !s.folded && !s.allIn && s.chips > 0).length;
    if (ableToBet < 2) {
      // 都 all-in 了：直接发完剩余公共牌
      return [{ type: 'street', street: next, board: [...this.board] }, ...this.advanceStreet()];
    }

    const buttonIdx = this.idxOfSeat(this.buttonSeat);
    const start = this.street === 'PREFLOP' ? buttonIdx : this.nextSeat(buttonIdx);
    this.currentTurnSeat = this.seatOfIdx(this.firstAbleFrom(start));
    return [{ type: 'street', street: next, board: [...this.board] }];
  }

  /**
   * @param {number|null} forcedWinnerSeat
   */
  settle(forcedWinnerSeat) {
    this.settled = true;
    this.street = 'SETTLED';
    this.currentTurnSeat = null;
    this.version += 1;

    const pots = buildPots(
      this.seats.map((s) => ({ seat: s.seat, amount: s.totalCommitted, folded: s.folded })),
    );

    /** @type {Map<number, number>} */
    const payouts = new Map();
    const add = (seat, amount) => {
      if (amount > 0) payouts.set(seat, (payouts.get(seat) ?? 0) + amount);
    };

    if (forcedWinnerSeat != null) {
      for (const pot of pots) add(forcedWinnerSeat, pot.amount);
    } else {
      const strength = new Map();
      for (const s of this.seats) {
        if (s.folded) continue;
        strength.set(s.seat, strengthOf(s.holeCards, this.board));
      }
      for (const [seat, amount] of awardPots(pots, strength)) add(seat, amount);
    }

    for (const [seat, amount] of payouts) {
      const s = this.seats.find((x) => x.seat === seat);
      if (s) s.chips += amount;
    }

    const revealed = {};
    if (forcedWinnerSeat == null) {
      for (const s of this.seats) if (!s.folded) revealed[s.seat] = [...s.holeCards];
    }

    this.result = {
      pots,
      payouts: Object.fromEntries(payouts),
      revealed,
      forcedWinnerSeat,
    };
  }

  /**
   * 机器人决策（策略见 mock-bot.js）
   * @param {number} seat
   * @returns {{type: string, amount?: number}}
   */
  botAction(seat) {
    return decideBotAction(this, seat);
  }

  /**
   * 机器人对当前手牌的实力评分（0.05~0.99，越高越强）
   * @param {any} me 本座位的手牌数据
   * @returns {number}
   */
  botStrength(me) {
    return botStrengthOf(me.holeCards, this.board);
  }
}
