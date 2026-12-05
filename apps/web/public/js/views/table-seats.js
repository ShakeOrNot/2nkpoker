/**
 * 座位与日志渲染：座位顺序、椭圆坐标、单个座位 DOM、我的信息、牌局日志。
 *
 * 以 mixin 形式挂到 TableView。
 */

import { node, tag, setText } from './base.js';
import { toast } from '../core/dom.js';
import { chips } from '../core/format.js';
import { BUY_IN_BB } from '../core/constants.js';
import { cardEl, dealtCardEl } from './cards.js';
import { avatarEl, paintAvatar } from './avatar.js';

/** @param {any} Base */
export function seatMixin(Base) {
  return class TableSeats extends Base {
    /**
     * 座位显示顺序：把自己转到最下方
     * @param {number} maxSeats
     * @param {number|null} mySeat
     * @returns {number[]}
     */
    seatOrder(maxSeats, mySeat) {
      if (mySeat == null) return Array.from({ length: maxSeats }, (_, i) => i);
      const out = [];
      for (let i = 0; i < maxSeats; i++) out.push((mySeat + i) % maxSeats);
      return out;
    }

    /**
     * @param {number} index 从"我"开始的序号（0 = 我）
     * @param {number} maxSeats
     * @returns {{ x: number, y: number, angle: number }}
     */
    ovalPosition(index, maxSeats) {
      const total = Math.max(2, maxSeats);
      const angle = (index / total) * Math.PI * 2 + Math.PI / 2;
      const x = 50 + 44 * Math.cos(angle);
      const y = 50 + 38 * Math.sin(angle);
      return { x, y, angle };
    }

    /**
     * @param {string} layout
     * @returns {boolean}
     */
    isPortraitLayout(layout) {
      if (layout === 'portrait') return true;
      if (layout === 'landscape') return false;
      return window.matchMedia('(orientation: portrait)').matches;
    }

    /**
     * @param {number} seat
     * @returns {HTMLElement}
     */
    seatNode(seat) {
      let el = this.seatNodes.get(seat);
      if (el) return el;
      el = node('seat');
      el.appendChild(node('seat-top'));
      el.appendChild(avatarEl('lion', 'seat-avatar'));
      el.appendChild(node('seat-turn-marker', '行动中'));
      el.appendChild(node('seat-name'));
      el.appendChild(node('seat-chips'));
      el.appendChild(node('seat-bet'));
      el.appendChild(node('seat-cards'));
      el.appendChild(node('seat-equity'));
      el.appendChild(node('seat-tags'));
      el.appendChild(node('seat-delta'));
      el.addEventListener('click', () => {
        const snap = this.store.state.room.snapshot;
        const info = snap?.seats?.find((s) => s.seat === seat);
        // 点已入座的玩家：打开玩家面板（自己也可以看）
        if (info?.userId) {
          this.playerPanel.open(info.userId, info.nickname);
          return;
        }
        const hand = snap?.hand;
        const running = Boolean(hand && !hand.settled);
        const mySeat = this.store.mySeat();
        // 已入座的人：牌局进行中不能换座；旁观者点空位 = 排队/入座
        if (running && mySeat != null) return;
        void this.sitAt(seat);
      });
      this.seatNodes.set(seat, el);
      return el;
    }

    /**
     * @param {number} seat
     */
    async sitAt(seat) {
      const snap = this.store.state.room.snapshot;
      const buyIn = Number(snap?.bigBlind ?? 20) * BUY_IN_BB;
      const moving = this.store.mySeat() != null;
      const res = await this.store.sit(seat, buyIn);
      if (!res.ok) toast(res.message || (moving ? '换座失败' : '该座位入座失败'), 'error');
      else if (res.moved) toast(`已换到座位 ${Number(res.seat) + 1}`, 'success');
    }

    /**
     * @param {HTMLElement} el
     * @param {any} info
     */
    paintSeat(el, info) {
      const { seatInfo, handSeat, isTurn, isMe, isButton, isWinner, position, delta, settled } = info;
      const taken = Boolean(seatInfo?.userId);
      const avatar = el.querySelector('.seat-avatar');
      paintAvatar(avatar, info.avatar);
      el.classList.toggle('seat-run-winner', Boolean(info.runWinner));
      avatar.classList.toggle('hidden', !taken);

      el.classList.toggle('seat-empty', !taken);
      el.classList.toggle('seat-me', Boolean(isMe));
      el.classList.toggle('seat-turn', Boolean(isTurn));
      el.querySelector('.seat-turn-marker').classList.toggle('visible', Boolean(isTurn));
      el.classList.toggle('seat-folded', Boolean(handSeat?.folded));
      el.classList.toggle('seat-allin', Boolean(handSeat?.allIn));
      el.classList.toggle('seat-winner', Boolean(isWinner && settled));
      el.classList.toggle('seat-offline', Boolean(taken && !seatInfo.connected));

      const top = el.querySelector('.seat-top');
      setText(top, `${position || (isButton ? 'BTN' : '')}`.trim() || ' ');

      setText(el.querySelector('.seat-name'), taken ? seatInfo.nickname || '玩家' : '空位');

      const chipValue = handSeat ? handSeat.chips : seatInfo?.chips ?? 0;
      setText(el.querySelector('.seat-chips'), taken ? chips(chipValue) : '');

      const bet = handSeat?.betThisStreet ?? 0;
      const betEl = el.querySelector('.seat-bet');
      betEl.textContent = bet > 0 ? `下注 ${chips(bet)}` : '';
      betEl.classList.toggle('visible', bet > 0);

      const eq = info.equity;
      const eqEl = el.querySelector('.seat-equity');
      if (eqEl) {
        setText(eqEl, eq == null ? '' : `${Math.round(eq * 100)}%`);
        eqEl.classList.toggle('visible', eq != null && !handSeat?.folded);
      }
      const cardsEl = el.querySelector('.seat-cards');
      const cards = info.revealedCards?.length
        ? info.revealedCards
        : handSeat?.holeCards?.length
          ? handSeat.holeCards
          : info.shownCards?.length
            ? info.shownCards
            : [];
      const wasFolded = Boolean(handSeat?.folded);
      // 未亮牌但已入局 → 显示牌背
      const showBacks = Boolean(handSeat) && !wasFolded && cards.length === 0 && !settled;
      const cardsKey = `${this.handMotionKey}|${cards.join(',')}|${showBacks ? 'b' : ''}|${wasFolded ? 'f' : ''}`;
      if (cardsEl.datasetKey !== cardsKey) {
        cardsEl.datasetKey = cardsKey;
        // 从牌背翻到正面时给每张牌一个错开的翻牌动画；牌一直亮着时不重播。
        const wasBacks = cardsEl.dataset.backs === '1';
        cardsEl.replaceChildren();
        if (cards.length) {
          cards.forEach((c, i) => {
            const card = dealtCardEl(c, { size: 'sm', highlight: Boolean(isWinner && settled) });
            if (wasBacks) {
              card.classList.add('card-flip');
              card.style.setProperty('--flip-delay', `${i * 80}ms`);
            }
            cardsEl.appendChild(card);
          });
        } else if (showBacks) {
          cardsEl.appendChild(cardEl('', { hidden: true, size: 'sm' }));
          cardsEl.appendChild(cardEl('', { hidden: true, size: 'sm' }));
        }
        cardsEl.dataset.backs = showBacks ? '1' : '0';
        if (this.allowDeal) this.pendingDeal.push(...cardsEl.children);
      }
      for (const el of cardsEl.children) el.classList.toggle('card-hi', Boolean(isWinner && settled));

      const tags = el.querySelector('.seat-tags');
      tags.replaceChildren();
      if (isButton) tags.appendChild(tag('span', 'tag tag-btn', 'D'));
      if (handSeat?.allIn) tags.appendChild(tag('span', 'tag tag-allin', 'ALL IN'));
      if (!taken) tags.appendChild(tag('span', 'tag tag-sit', '点按入座'));

      const deltaEl = el.querySelector('.seat-delta');
      if (settled && delta) {
        deltaEl.textContent = `${delta > 0 ? '+' : '−'}${chips(Math.abs(delta))}`;
        deltaEl.className = `seat-delta visible ${delta > 0 ? 'delta-up' : 'delta-down'}`;
      } else {
        deltaEl.className = 'seat-delta';
        deltaEl.textContent = '';
      }
      void seatInfo;
    }

    /**
     * @param {any} state
     */
    renderLog(state) {
      const log = state.room.log ?? [];
      if (this.logCount === log.length) return;
      this.logCount = log.length;
      this.logList.replaceChildren();
      for (const line of log.slice(-60)) {
        const item = node(`log-line log-${line.kind ?? 'info'}`);
        item.appendChild(tag('span', 'log-time', new Date(line.at).toLocaleTimeString('zh-CN', { hour12: false })));
        item.appendChild(tag('span', 'log-text', line.text));
        this.logList.appendChild(item);
      }
      this.logList.scrollTop = this.logList.scrollHeight;
    }
  };
}
