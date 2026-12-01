/**
 * 跑马与秀牌：跑马协商面板、多 board 逐个亮牌、点牌秀牌。
 *
 * 以 mixin 形式挂到 TableView。
 */

import { tag, setText, setDisabled } from './base.js';
import { toast } from '../core/dom.js';

/** @param {any} Base */
export function runoutMixin(Base) {
  return class TableRunout extends Base {
    /** @param {any} state */
    renderRunout(state) {
      const runout = state.room.runout;
      const mySeat = this.store.mySeat();
      const show = Boolean(runout) && mySeat != null && Array.isArray(runout.seats) && runout.seats.includes(mySeat);
      this.runoutPanel.classList.toggle('visible', show);
      if (!show) return;

      const seconds = Math.max(0, Math.ceil(((runout.deadline ?? 0) - Date.now()) / 1000));
      setText(
        this.runoutHint,
        `牌还没发完，最多可跑 ${runout.maxRuns} 次；所有 all-in 玩家选同一个数才开始（剩 ${seconds} 秒）`,
      );
      this.runoutInput.max = String(runout.maxRuns);
      if (Number(this.runoutInput.value) > runout.maxRuns) {
        this.runoutInput.value = String(runout.maxRuns);
      }

      const seats = state.room.snapshot?.seats ?? [];
      this.runoutProposals.replaceChildren();
      for (const p of runout.proposals ?? []) {
        const seat = seats.find((s) => s.seat === p.seat);
        this.runoutProposals.appendChild(
          tag('div', 'runout-proposal', `${seat?.nickname ?? `座位 ${p.seat}`}：跑 ${p.runs} 次`),
        );
      }
    }

    async submitRunout() {
      const runs = Math.floor(Number(this.runoutInput.value) || 1);
      setDisabled(this.runoutSubmit, true);
      const res = await this.store.proposeRunout(runs);
      setDisabled(this.runoutSubmit, false);
      if (!res.ok) toast(res.message || '提议失败', 'error');
    }

    /** 点一张牌就秀这一张（进行中会等到结算） */
    async showOneCard(card) {
      const seat = this.store.mySeat();
      if (seat == null) return;
      const shown = this.store.state.room.shownCards?.[seat] ?? [];
      if (shown.includes(card)) return;
      const res = await this.store.showCards([card]);
      if (!res.ok) {
        toast(res.message || '秀牌失败', 'error');
        return;
      }
      const cards = res.cards ?? [...shown, card];
      this.store.patchRoom({
        shownCards: { ...(this.store.state.room.shownCards ?? {}), [seat]: cards },
      });
      toast(res.queued ? '结算时亮出这张牌' : '已亮出', 'info');
    }

    /** 自己的两张底牌（手牌中或刚结算） */
    myHoleCards() {
      const seat = this.store.mySeat();
      const hand = this.store.state.room.snapshot?.hand;
      const own = hand?.seats?.find((s) => s.seat === seat);
      if (own?.holeCards?.length) return own.holeCards;
      return this.store.state.lastHoleCards ?? [];
    }

    /** @param {any} state */
    renderRunoutBoards(state) {
      const info = state.room.runoutBoards;
      const boards = info?.boards ?? [];
      if (!boards.length) {
        if (this.runoutDealTimer) clearInterval(this.runoutDealTimer);
        this.runoutDealTimer = null;
        this.runoutDealKey = '';
        this.runoutStatusEl.classList.remove('visible');
        this.runoutStatusEl.textContent = '';
        this.runoutBoardsCount = 0;
        return;
      }
      const index = boards.length - 1;
      const winners = info.winners?.[index] ?? [];
      const seats = state.room.snapshot?.seats ?? [];
      const names = winners
        .map((seat) => seats.find((s) => s.seat === seat)?.nickname ?? `座位 ${seat}`)
        .join(' / ');
      this.runoutStatusEl.textContent = `第 ${index + 1}/${info.runs} 次${names ? ` · 赢家 ${names}` : ''}`;
      this.runoutStatusEl.classList.add('visible');

      const key = `runout:${info.handId}:${index}`;
      if (this.runoutDealKey === key && this.runoutBoardsCount === boards.length) return;
      this.runoutDealKey = key;
      this.runoutBoardsCount = boards.length;
      if (this.runoutDealTimer) clearInterval(this.runoutDealTimer);

      // 3 秒内匀速发完 5 张（约每 560ms 一张）；flop/turn 已发的牌不再重播
      const board = boards[index];
      const baseLength = Math.max(0, Number(info.baseLength ?? 0));
      let shown = Math.min(Math.max(1, baseLength), board.length);
      this.boardView.update(key, board.slice(0, shown), false, this.deckTopEl);
      if (shown >= Math.min(5, board.length)) return;
      this.runoutDealTimer = setInterval(() => {
        shown += 1;
        this.boardView.update(key, board.slice(0, shown), false, this.deckTopEl);
        if (shown >= Math.min(5, board.length)) {
          clearInterval(this.runoutDealTimer);
          this.runoutDealTimer = null;
        }
      }, 560);
    }
  };
}
