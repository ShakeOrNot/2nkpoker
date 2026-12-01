/**
 * 结算展示：结算横幅与结算浮层的生命周期。
 *
 * 以 mixin 形式挂到 TableView。
 */

import { node, tag, button } from './base.js';
import { chips } from '../core/format.js';
import { cardEl, cardRow } from './cards.js';
import { settlement } from '../core/logic.js';
import { RESULT_HOLD_MS } from '../core/constants.js';
import { PAYOUT_REVEAL_MS } from './payout-effects.js';

/** @param {any} Base */
export function resultMixin(Base) {
  return class TableResult extends Base {
    dismissResult() {
      clearTimeout(this.resultTimer);
      clearTimeout(this.resultRevealTimer);
      this.resultRevealTimer = null;
      this.payoutEffects.clear();
      this.resultTimer = null;
      this.resultDismissedFor = this.resultShownFor;
      this.resultOverlay.classList.remove('visible');
      if (document.activeElement === this.resultCloseBtn) this.resultPreviousFocus?.focus?.();
      this.resultOverlay.replaceChildren();
    }

    /** 结算横幅：只在牌桌上方显示输赢，不挡牌桌 */
    renderResultBanner(state) {
      const last = state.room.lastResult;
      const el = this.resultBannerEl;
      if (!last?.result) {
        el.classList.remove('visible');
        return;
      }
      const age = last.at ? Date.now() - last.at : 0;
      if (age > RESULT_HOLD_MS) {
        el.classList.remove('visible');
        return;
      }
      const row = last.seats?.find((s) => s.userId === state.session?.userId);
      if (!row) {
        el.classList.remove('visible');
        return;
      }
      const won = Number(last.result.payouts?.[row.seat] ?? 0);
      const net = won - Number(row.totalCommitted ?? 0);
      el.className = `result-banner visible ${net > 0 ? 'win' : net < 0 ? 'lose' : 'tie'}`;
      el.textContent =
        net > 0 ? `你赢了 +${chips(net)}` : net < 0 ? `你输了 −${chips(Math.abs(net))}` : '本手打平';
    }

    renderResult(state, hand) {
      const last = state.room.lastResult;
      const hasResult = Boolean(last?.result) || Boolean(hand?.settled && hand?.result);
      if (!hasResult) {
        this.dismissResult();
        return;
      }
      const currentResult = hand?.settled && hand.result ? hand : last;
      const handId = currentResult?.handId ?? '';
      const resultKey = `${state.room.tableId}:${handId}`;
      // 下一手一到就让出操作区；重绘与重复事件不重建浮层、不延长计时。
      if (hand && !hand.settled && hand.handId !== handId) {
        this.dismissResult();
        this.resultDismissedFor = resultKey;
        return;
      }
      const age = last?.handId === handId && last.at ? Math.max(0, Date.now() - last.at) : 0;
      if (age >= RESULT_HOLD_MS) {
        this.dismissResult();
        this.resultDismissedFor = resultKey;
        return;
      }
      // 同一手牌只展示一次；想调试可临时打开 views.table._dbg
      if (this.resultDismissedFor === resultKey || this.resultShownFor === resultKey) {
        if (this._dbg) console.log('[table] 结算浮层已收起过，跳过', handId);
        return;
      }

      const lastSeatRows = Array.isArray(last?.seats) && last.seats.length ? last.seats : null;
      const pseudoHand = hand?.result
        ? hand
        : {
            ...(this.store.state.room.snapshot?.hand ?? {}),
            seats: lastSeatRows ?? this.store.state.room.snapshot?.hand?.seats ?? [],
            result: last?.result ?? null,
            board: last?.board ?? [],
          };
      let summary = settlement(pseudoHand);

      // 兜底：某些后端（协议适配模式）的结算里可能没有 hand.seats，
      // settlement() 就会返回空行。用最后一次快照的座位补上，别让浮层悄悄消失。
      if (!summary.rows.length) {
        const seats = pseudoHand?.seats ?? [];
        const payouts = pseudoHand?.result?.payouts ?? {};
        const rows = seats.map((s) => {
          const won = Number(payouts[s.seat] ?? 0);
          const committed = s.totalCommitted ?? 0;
          return {
            seat: s.seat,
            userId: s.userId,
            nickname: s.nickname || `座位 ${s.seat}`,
            won,
            committed,
            net: won - committed,
            folded: Boolean(s.folded),
            allIn: Boolean(s.allIn),
            isWinner: won > 0,
            refundOnly: won > 0 && won <= committed,
            holeCards: pseudoHand?.result?.revealed?.[s.seat] ?? [],
          };
        });
        rows.sort((a, b) => b.won - a.won || b.net - a.net);
        const pots = pseudoHand?.result?.pots ?? [];
        summary = {
          rows,
          totalPaid: pots.reduce((sum, p) => sum + (p.amount ?? 0), 0),
          winnerSeats: rows.filter((r) => r.won > 0 && !r.refundOnly).map((r) => r.seat),
          deadMoney: 0,
        };
      }

      if (!summary.rows.length) {
        // 兜底也拼不出行时不显示浮层（正常流程不会走到这里）
        this.resultOverlay.classList.remove('visible');
        return;
      }
      if (this._dbg) console.log('[table] 显示结算浮层，行数 =', summary.rows.length);

      const mine = summary.rows.find((r) => state.session?.userId
        ? r.userId === state.session.userId
        : r.seat === this.store.mySeat());
      const mySeat = mine?.seat;
      const headline = mine
        ? mine.net > 0
          ? `你赢了 ${chips(mine.net)}`
          : mine.net < 0
            ? `你输了 ${chips(Math.abs(mine.net))}`
            : '本手打平'
        : '本手结算';

      this.dismissResult();
      this.resultShownFor = resultKey;
      const outcome = !mine ? 'spectator' : mine.net > 0 ? 'win' : mine.net < 0 ? 'lose' : 'tie';
      const card = node(`result-card result-${outcome}`);
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-label', headline);
      const emblem = node('result-emblem', outcome === 'win' ? '♛' : outcome === 'lose' ? '♠' : '◇');
      if (outcome === 'tie') {
        emblem.textContent = '';
        emblem.appendChild(tag('span', 'result-duel-card', '♠'));
        emblem.appendChild(tag('span', 'result-duel-card', '♦'));
      }
      emblem.setAttribute('aria-hidden', 'true');
      card.appendChild(emblem);
      card.appendChild(tag('div', 'result-eyebrow', outcome === 'win' ? 'WINNER · 赢家时刻' : outcome === 'lose' ? '本手惜败' : outcome === 'tie' ? 'WELL PLAYED · 好局相逢' : '本手结算'));

      const boards = pseudoHand?.result?.boards;
      if (Array.isArray(boards) && boards.length > 1) {
        card.appendChild(tag('div', 'result-runs', `跑马 ${boards.length} 次`));
        const wrap = node('result-boards');
        boards.forEach((board, index) => {
          const row = node('result-board-row');
          row.appendChild(tag('span', 'result-board-no', `${index + 1}`));
          for (const c of board) row.appendChild(cardEl(c, { size: 'sm' }));
          wrap.appendChild(row);
        });
        card.appendChild(wrap);
      }
      if (outcome === 'tie' || outcome === 'lose') {
        if (outcome === 'tie') {
          card.appendChild(tag('div', 'result-morale-title', '棋逢对手'));
          card.appendChild(tag('div', 'result-morale-copy', '这一手不分高下，精彩留在牌桌上。'));
        }
        const glints = node('result-morale-glints');
        glints.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 8; i++) {
          const glint = tag('span', '', '✧');
          glint.style.setProperty('--glint-index', String(i));
          glints.appendChild(glint);
        }
        card.appendChild(glints);
      }
      if (outcome === 'win') {
        const sparks = node('result-sparks');
        sparks.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 24; i++) {
          const angle = (i / 24) * Math.PI * 2;
          const radius = 110 + (i % 4) * 32;
          const spark = tag('span', i % 3 === 0 ? 'result-spark result-flying-chip' : 'result-spark', i % 3 === 0 ? '♠' : '✦');
          spark.style.setProperty('--spark-dx', `${Math.cos(angle) * radius}px`);
          spark.style.setProperty('--spark-dy', `${Math.sin(angle) * radius}px`);
          spark.style.setProperty('--spark-rotation', `${i * 43}deg`);
          spark.style.setProperty('--spark-delay', `${160 + (i % 6) * 75}ms`);
          sparks.appendChild(spark);
        }
        card.appendChild(sparks);
      }
      const title = tag('h2', `result-headline ${mine && mine.net > 0 ? 'win' : mine && mine.net < 0 ? 'lose' : ''}`, headline);
      if (outcome === 'win') {
        title.textContent = '';
        title.setAttribute('aria-label', headline);
        const winLabel = tag('span', 'result-win-label', '你赢了！');
        const winAmount = tag('span', 'result-win-amount', `+${chips(mine.net)}`);
        winAmount.setAttribute('aria-hidden', 'true');
        title.appendChild(winLabel);
        title.appendChild(winAmount);
        title.appendChild(tag('span', 'result-win-caption', '本手净赢筹码'));
      }
      card.appendChild(title);
      if (outcome === 'lose') card.appendChild(tag('div', 'result-morale-copy', '稳住，下一手见。'));

      const pots = pseudoHand?.result?.pots ?? [];
      if (pots.length) {
        card.appendChild(tag('div', 'result-pots', pots.map((p, i) => `${pots.length > 1 ? `池${i + 1} ` : '底池 '}${chips(p.amount)}`).join('　')));
      }

      const board = pseudoHand?.board ?? [];
      if (board.length) {
        const row = node('result-board');
        row.appendChild(tag('span', 'result-board-label', '公共牌'));
        row.appendChild(cardRow(board, { size: 'md' }));
        card.appendChild(row);
      }

      const list = node('result-list');
      for (const row of summary.rows) {
        const line = node(`result-line ${row.seat === mySeat ? 'me' : ''} ${row.net > 0 ? 'win' : row.net < 0 ? 'lose' : ''}`);
        line.appendChild(tag('span', 'result-name', `${row.nickname}${row.seat === mySeat ? '（你）' : ''}`));

        const cards = node('result-cards');
        if (row.holeCards?.length) {
          cards.appendChild(cardRow(row.holeCards, { size: 'sm' }));
        } else if (row.folded) {
          cards.appendChild(tag('span', 'result-folded', '已弃牌'));
        } else {
          cards.appendChild(tag('span', 'result-folded', '未亮牌'));
        }
        line.appendChild(cards);

        const amount = node('result-amount');
        if (row.net > 0) amount.textContent = `+${chips(row.net)}`;
        else if (row.net < 0) amount.textContent = `−${chips(Math.abs(row.net))}`;
        else amount.textContent = '±0';
        line.appendChild(amount);
        list.appendChild(line);
      }
      card.appendChild(list);

      this.resultCloseBtn = button({ label: outcome === 'tie' ? '好局继续 · 回到牌桌' : outcome === 'lose' ? '回到牌桌' : '继续牌局', className: 'btn-ghost btn-block result-close', onClick: () => this.dismissResult() });
      card.appendChild(this.resultCloseBtn);
      card.appendChild(tag('div', 'result-note', '自动收起 · 下一手开始立即继续'));

      if (summary.deadMoney > 0) {
        card.appendChild(tag('div', 'result-note', `有 ${chips(summary.deadMoney)} 无人认领（孤池），按规则留在桌上`));
      }

      this.resultOverlay.replaceChildren(card);
      const reveal = () => {
        this.resultRevealTimer = null;
        this.payoutEffects.clear();
        this.resultOverlay.classList.add('visible');
        this.resultPreviousFocus = document.activeElement;
        this.resultCloseBtn.focus?.({ preventScroll: true });
      };
      // 先派彩、再出现结算卡；不推迟服务端状态，也不延长总展示时间。
      if (age < 500 && this.payoutEffects.play(pseudoHand, this.potEl, this.seatNodes, this.stageEl)) {
        this.resultRevealTimer = setTimeout(reveal, PAYOUT_REVEAL_MS);
      } else reveal();

      // 自动收起
      this.resultTimer = setTimeout(() => this.dismissResult(), RESULT_HOLD_MS - age);
      this.resultOverlay.onkeydown = (ev) => {
        if (ev.key === 'Escape') this.dismissResult();
        if (ev.key === 'Tab') { ev.preventDefault(); this.resultCloseBtn.focus?.(); }
      };

      // 点一下也可以立即收起
      this.resultOverlay.onclick = (ev) => {
        if (ev.target === this.resultOverlay) this.dismissResult();
      };
    }
  };
}
