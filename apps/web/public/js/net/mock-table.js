/**
 * 离线牌局引擎：一张本地牌桌。
 */

import { MAX_SEATS } from '../core/constants.js';
import { shuffle } from './mock-deck.js';
import { LocalHand } from './mock-hand.js';

const BOT_NAMES = ['阿豪', '小美', '老张', 'Kiki', '大熊', '阿杰', 'Nana', '老王', '豆豆'];

/**
 * 一张离线牌桌
 */
export class LocalTable {
  /**
   * @param {{ tableId: string, smallBlind?: number, bigBlind?: number, maxSeats?: number, buyIn?: number }} cfg
   */
  constructor(cfg) {
    this.tableId = cfg.tableId;
    this.smallBlind = cfg.smallBlind ?? 10;
    this.bigBlind = cfg.bigBlind ?? 20;
    this.maxSeats = Math.min(MAX_SEATS, cfg.maxSeats ?? 6);
    this.ante = cfg.ante ?? 5;
    this.buyIn = cfg.buyIn ?? 2000;
    this.version = 0;
    this.buttonSeat = Math.floor(Math.random() * this.maxSeats);
    /** @type {Map<number, any>} */
    this.seats = new Map();
    /** @type {LocalHand|null} */
    this.hand = null;
    this.botTimer = null;
  }

  /**
   * 补机器人：保证"真人 + 机器人"不少于 minPlayers，同时永远留一个空位给真人
   * @param {number} minPlayers
   */
  fillBots(minPlayers = 2) {
    const target = Math.min(Math.max(minPlayers, 2), this.maxSeats);
    const occupied = this.seats.size;
    if (occupied >= target) return;
    const names = shuffle(BOT_NAMES);
    let i = 0;
    for (let seat = 0; seat < this.maxSeats && this.seats.size < target; seat++) {
      if (this.seats.has(seat)) continue;
      this.seats.set(seat, {
        seat,
        userId: `bot_${seat}`,
        nickname: names[i++ % names.length],
        chips: this.buyIn,
        ready: true,
        connected: true,
        isBot: true,
      });
    }
  }

  snapshotFor(forSeat) {
    const seats = [];
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats.get(i);
      seats.push(
        s
          ? { seat: s.seat, userId: s.userId, nickname: s.nickname, chips: s.chips, ready: s.ready, connected: s.connected, leaving: Boolean(s.leaving) }
          : { seat: i, userId: null, nickname: '', chips: 0, ready: false, connected: false, leaving: false },
      );
    }
    return {
      tableId: this.tableId,
      version: this.version,
      smallBlind: this.smallBlind,
      bigBlind: this.bigBlind,
      ante: this.ante,
      buttonSeat: this.buttonSeat,
      maxSeats: this.maxSeats,
      seats,
      hand: this.hand ? this.hand.snapshot(forSeat) : null,
    };
  }
}
