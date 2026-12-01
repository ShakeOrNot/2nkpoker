/**
 * 牌桌骨架：顶栏、舞台、牌堆、座位层、手牌区、操作栏、弹窗容器。
 *
 * 以 mixin 形式挂到 TableView；只负责建立 DOM 与引用，不做状态渲染。
 */

import { button, labelled, node, tag } from './base.js';
import { MAX_BUY_IN_UNITS } from '../core/constants.js';
import { cardEl } from './cards.js';
import { ControlsView } from './controls.js';
import { BoardView } from './table-motion.js';

/** @param {any} Base */
export function layoutMixin(Base) {
  return class TableLayout extends Base {
    build() {
      /* 顶栏 */
      const header = node('app-header table-header');
      this.leaveBtn = button({
        label: '返回大厅',
        className: 'btn-ghost btn-sm',
        onClick: () => {
          // 主动离桌 = 自动离座 + 退出房间（手牌进行中则本手结束后自动离桌）
          void (async () => {
            const res = await this.store.leaveTable();
            if (!res.ok) toast(res.message || '离桌失败', 'error');
            else if (res.pending) toast('本手结束后自动离桌，可先在大厅等待', 'info');
          })();
        },
      });
      header.appendChild(this.leaveBtn);

      const info = node('table-info');
      this.roomIdEl = tag('div', 'table-room', '----');
      this.connEl = tag('div', 'table-conn', '');
      info.appendChild(this.roomIdEl);
      info.appendChild(this.connEl);
      header.appendChild(info);

      const headerActions = node('header-actions');
      this.inviteBtn = button({
        label: '邀请',
        className: 'btn-ghost btn-sm',
        onClick: () => this.copyInvite(),
      });
      this.logBtn = button({
        label: '日志',
        className: 'btn-ghost btn-sm',
        onClick: () => {
          this.logOpen = !this.logOpen;
          this.logPanel.classList.toggle('open', this.logOpen);
        },
      });
      this.netsBtn = button({
        label: '盈亏',
        className: 'btn-ghost btn-sm',
        onClick: () => void this.openTableNets(),
      });
      headerActions.appendChild(this.inviteBtn);
      headerActions.appendChild(this.logBtn);
      headerActions.appendChild(this.netsBtn);
      this.exitBtn = button({
        label: '退出',
        className: 'btn-ghost btn-sm',
        onClick: () => this.doExit(),
      });
      headerActions.appendChild(this.exitBtn);
      header.appendChild(headerActions);
      this.root.appendChild(header);

      /* 主区域：舞台中央是一张纯 CSS 画的椭圆牌桌（木边 + 呢绒面），
         座位环绕在桌沿；竖屏时桌子缩小、座位改成桌下方的列表 */
      const main = node('table-main');

      const stage = node('table-stage');
      this.stageEl = stage;

      const oval = node('table-oval');
      const center = node('table-center');
      const potRow = node('pot-pill');
      this.potEl = node('pot-value', '0');
      potRow.appendChild(tag('span', 'pot-label', '底池'));
      potRow.appendChild(this.potEl);
      this.streetEl = tag('span', 'street-tag', '');
      potRow.appendChild(this.streetEl);
      const dealerRow = node('table-dealer-row');
      this.deckEl = node('table-deck');
      this.deckEl.setAttribute('role', 'img');
      this.deckEl.setAttribute('aria-label', '发牌牌堆');
      for (let i = 0; i < 8; i++) {
        const edge = node('deck-layer');
        edge.style.setProperty('--deck-level', String(i));
        this.deckEl.appendChild(edge);
      }
      this.deckTopEl = cardEl('', { hidden: true, size: 'sm' });
      this.deckTopEl.style.setProperty('--deck-level', '8');
      this.deckEl.appendChild(this.deckTopEl);
      dealerRow.appendChild(this.deckEl);
      dealerRow.appendChild(potRow);
      center.appendChild(dealerRow);

      this.boardWrap = node('board-wrap');
      this.boardView = new BoardView(this.motion);
      this.boardWrap.appendChild(this.boardView.root);
      center.appendChild(this.boardWrap);
      oval.appendChild(center);
      this.wagerSpots = node('wager-spots');
      oval.appendChild(this.wagerSpots);

      /* 座位层：横屏铺在椭圆上（--seat-x/y 定位），竖屏是桌下的列表 */
      this.seatsOval = node('seats seats-oval');
      oval.appendChild(this.seatsOval);
      stage.appendChild(oval);

      main.appendChild(stage);

      /* 日志面板 */
      this.logPanel = node('log-panel');
      this.logPanel.appendChild(tag('div', 'log-title', '牌局日志'));
      this.logList = node('log-list');
      this.logPanel.appendChild(this.logList);
      main.appendChild(this.logPanel);

      this.root.appendChild(main);

      /* 我的区域 */
      const mine = node('my-zone');
      const myCards = node('my-cards');
      this.myHoleEl = node('card-row');
      this.myHoleEl.addEventListener('click', (ev) => {
        const wrap = ev.target.closest?.('.board-card') ?? ev.target.closest?.('.card');
        const cardNode = ev.target.closest?.('.card') ?? wrap?.querySelector?.('.card');
        if (!wrap && !cardNode) return;
        // dealtCardEl 外面包了一层 .board-card，索引要按外层算
        const holder = wrap ?? cardNode;
        const index = [...this.myHoleEl.children].indexOf(holder);
        const card = this.myHoleCards()[index];
        if (card) void this.showOneCard(card);
      });
      myCards.appendChild(this.myHoleEl);
      const myInfo = node('my-info');
      this.myNameEl = tag('div', 'my-name', '');
      this.myChipsEl = tag('div', 'my-chips', '');
      this.myHandEl = tag('div', 'my-hand', '');
      myInfo.appendChild(this.myNameEl);
      myInfo.appendChild(this.myChipsEl);
      myInfo.appendChild(this.myHandEl);
      myCards.appendChild(myInfo);
      mine.appendChild(myCards);
      this.myZoneEl = mine;
      this.root.appendChild(mine);

      /* 操作栏 */
      this.controls = new ControlsView(this.store, {
        onAction: (action) => void this.sendAction(action),
        onRebuy: () => this.openRebuy(),
      });
      this.root.appendChild(this.controls.root);

      /* 旁观入座条 */
      this.spectateBar = node('spectate-bar');
      this.spectateBar.appendChild(tag('span', '', '你正在旁观这张牌桌'));
      this.sitNowBtn = button({
        label: '入座并等待下一手',
        className: 'btn-primary btn-sm',
        onClick: () => void this.sitNow(),
      });
      this.spectateBar.appendChild(this.sitNowBtn);
      this.root.appendChild(this.spectateBar);

      /* 结算浮层 */
      this.resultOverlay = node('result-overlay');
      this.root.appendChild(this.resultOverlay);

      /* 买入（补码）弹窗：手牌中提交 → 本手结算后生效 */
      this.rebuyOverlay = node('modal-overlay');
      const rebuyCard = node('modal-card');
      rebuyCard.appendChild(tag('h3', 'modal-title', '买入（补码）'));
      this.rebuyHint = tag('p', 'modal-hint', '');
      rebuyCard.appendChild(this.rebuyHint);
      this.rebuyInput = tag('input', 'input');
      this.rebuyInput.type = 'number';
      this.rebuyInput.min = '1';
      this.rebuyInput.max = String(MAX_BUY_IN_UNITS);
      this.rebuyInput.step = '1';
      this.rebuyInput.value = '1';
      rebuyCard.appendChild(labelled('买入个数（1 个 = 100BB）', this.rebuyInput));
      const rebuyActions = node('modal-actions');
      rebuyActions.appendChild(button({ label: '取消', className: 'btn-ghost', onClick: () => this.closeRebuy() }));
      this.rebuySubmit = button({ label: '确认买入', className: 'btn-primary', onClick: () => void this.submitRebuy() });
      rebuyActions.appendChild(this.rebuySubmit);
      rebuyCard.appendChild(rebuyActions);
      this.rebuyOverlay.appendChild(rebuyCard);
      this.rebuyOverlay.addEventListener('click', (ev) => {
        if (ev.target === this.rebuyOverlay) this.closeRebuy();
      });
      this.root.appendChild(this.rebuyOverlay);

      /* 本桌净盈利弹窗 */
      this.netsOverlay = node('modal-overlay');
      const netsCard = node('modal-card');
      netsCard.appendChild(tag('h3', 'modal-title', '本桌净盈利'));
      this.netsHint = tag('p', 'modal-hint', '只统计在座玩家；按本桌历史牌局累计');
      netsCard.appendChild(this.netsHint);
      this.netsList = node('nets-list');
      netsCard.appendChild(this.netsList);
      const netsActions = node('modal-actions');
      netsActions.appendChild(button({ label: '关闭', className: 'btn-ghost', onClick: () => this.closeTableNets() }));
      netsCard.appendChild(netsActions);
      this.netsOverlay.appendChild(netsCard);
      this.netsOverlay.addEventListener('click', (ev) => {
        if (ev.target === this.netsOverlay) this.closeTableNets();
      });
      this.root.appendChild(this.netsOverlay);

      /* 结算结果横幅：不挡牌桌，不遮秀牌 */
      this.resultBannerEl = node('result-banner');
      this.root.appendChild(this.resultBannerEl);

      /* 跑马协商：牌没发完时，所有 all-in 玩家选同一个次数 */
      this.runoutPanel = node('runout-panel');
      this.runoutPanel.appendChild(tag('div', 'runout-title', '跑马次数'));
      this.runoutHint = tag('p', 'runout-hint', '');
      this.runoutPanel.appendChild(this.runoutHint);
      const runoutRow = node('runout-controls');
      this.runoutInput = tag('input', 'input runout-input');
      this.runoutInput.type = 'number';
      this.runoutInput.min = '1';
      this.runoutInput.step = '1';
      this.runoutInput.value = '1';
      runoutRow.appendChild(this.runoutInput);
      this.runoutSubmit = button({
        label: '提议',
        className: 'btn-primary btn-sm',
        onClick: () => void this.submitRunout(),
      });
      runoutRow.appendChild(this.runoutSubmit);
      this.runoutPanel.appendChild(runoutRow);
      this.runoutProposals = node('runout-proposals');
      this.runoutPanel.appendChild(this.runoutProposals);
      this.root.appendChild(this.runoutPanel);

      /* 多 board 逐个亮牌：直接打在主牌桌上，用一行小字标轮次/赢家 */
      this.runoutBoardsCount = 0;
      this.runoutDealTimer = null;
      this.runoutDealKey = '';
      this.runoutStatusEl = node('runout-status');
      this.root.appendChild(this.runoutStatusEl);
    }
  };
}
