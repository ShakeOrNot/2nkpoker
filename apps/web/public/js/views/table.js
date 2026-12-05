/**
 * 牌桌视图：公共牌、底池、6 个座位、我的手牌、操作栏。
 *
 * 布局策略：
 *   - 用 CSS 媒体查询按方向切换"竖屏纵向排列"和"横屏椭圆桌"
 *   - 用 JS 计算座位顺序（把自己转到最下方）和椭圆角度（传进 CSS 变量）
 *
 * 主类只保留构造 / 挂载 / 主渲染；细项拆到同目录的 mixin：
 *   - table-layout.js  DOM 骨架
 *   - table-seats.js   座位与日志
 *   - table-modals.js  弹窗与邀请
 *   - table-runout.js  跑马与秀牌
 *   - table-result.js  结算横幅与浮层
 */

import { View, node, setText } from './base.js';
import { toast } from '../core/dom.js';
import { chips } from '../core/format.js';
import { RESULT_HOLD_MS, BUY_IN_BB } from '../core/constants.js';
import { bestCategory, chipDelta, positionOf, tablePositionOf } from '../core/logic.js';
import { dealtCardEl } from './cards.js';
import { streetText } from './waiting.js';
import { PayoutEffects } from './payout-effects.js';
import { TableMotion, deckVisualState } from './table-motion.js';
import { BetEffects } from './bet-effects.js';
import { playerAvatar } from '../core/avatars.js';
import { PlayerPanel } from './player-panel.js';
import { layoutMixin } from './table-layout.js';
import { seatMixin } from './table-seats.js';
import { modalMixin } from './table-modals.js';
import { runoutMixin } from './table-runout.js';
import { resultMixin } from './table-result.js';

export class TableView extends resultMixin(runoutMixin(modalMixin(seatMixin(layoutMixin(View))))) {
  /**
   * @param {import('../store.js').Store} store
   */
  constructor(store) {
    super(store);
    this.root.classList.add('view-table');
    /** @type {Map<number, HTMLElement>} */
    this.seatNodes = new Map();
    this.logOpen = false;
    this.resultDismissedFor = '';
    this.resultShownFor = '';
    this.payoutEffects = new PayoutEffects(this.root);
    this.motion = new TableMotion();
    this.betEffects = new BetEffects(this.root);
    this.wagerNodes = new Map();
    this.playerPanel = new PlayerPanel(this.store);
    this.build();
  }

  unmount() {
    super.unmount();
    this.dismissResult();
    this.motion.disconnect();
    this.betEffects.disconnect();
  }

  mount(container) {
    super.mount(container);
    this.motion.connect();
    this.betEffects.connect(this.stageEl);
  }

  /** 退出：离线模式顺手关掉离线开关，避免下次登录还是离线 */
  doExit() {
    if (this.store.state.offline) this.store.exitOffline();
    else this.store.logout();
  }

  async sitNow() {
    const snap = this.store.state.room.snapshot;
    const buyIn = Number(snap?.bigBlind ?? 20) * BUY_IN_BB;
    const res = await this.store.sit(null, buyIn);
    if (!res.ok) {
      toast(res.message || '入座失败（牌局进行中需要等本手结束）', 'error');
      return;
    }
    // 旁观条点进来的语义就是"下一手我要打"：坐下后直接准备，
    // 否则 ready=false 会一直等不到开局（输光后重新入座的 bug）。
    if (!res.queued) {
      const ready = await this.store.setReady(true);
      if (ready?.ok) toast('已入座，等待下一手开始', 'info');
    }
  }

  /**
   * @param {{ type: string, amount?: number }} action
   */
  async sendAction(action) {
    const res = await this.store.act(action);
    if (!res.ok) {
      if (res.code === 'STATE_OUTDATED') toast('牌局状态已更新，已用最新版本重试', 'info');
      else toast(res.message || '操作失败', 'error');
    }
  }

  /**
   * @param {any} state
   */
  render(state) {
    const snap = state.room.snapshot;
    const liveHand = snap?.hand ?? null;
    const last = state.room.lastResult;
    // 服务端结算后马上发 hand=null；短暂保留本手桌面供派彩演出，下一手永远优先。
    const hand = liveHand ?? (last?.result && Date.now() - last.at < RESULT_HOLD_MS
      ? { ...last, settled: true, street: 'SETTLED', pot: (last.result.pots ?? []).reduce((n, p) => n + p.amount, 0) }
      : null);
    const seats = snap?.seats ?? [];
    const maxSeats = snap?.maxSeats ?? 6;
    const mySeat = this.store.mySeat();
    const me = seats.find((s) => s.seat === mySeat);
    const myHandSeat = hand?.seats?.find((s) => s.seat === mySeat) ?? null;
    const ctx = this.store.actionContext();
    const handKey = `${state.room.tableId}:${hand?.handId ?? ''}`;
    if (this.handMotionKey !== handKey) this.motion.clear();
    this.handMotionKey = handKey;
    const deck = deckVisualState(hand);
    this.deckEl.style.setProperty('--deck-thickness', `${deck.thickness}px`);
    this.pendingDeal = [];
    this.allowDeal = Boolean(hand && !hand.settled && hand.street === 'PREFLOP');

    setText(this.roomIdEl, `房号 ${state.room.tableId || '----'}`);
    setText(this.connEl, state.connection === 'online' ? '已连接' : state.connection === 'connecting' ? '连接中…' : '已断开');
    setText(this.exitBtn, state.offline ? '退出离线' : '退出');

    /* 底池与阶段 */
    setText(this.potEl, hand ? chips(hand.pot ?? 0) : '0');
    setText(this.streetEl, hand ? streetText(hand.street) : '等待开局');

    /* 座位：始终环绕椭圆桌（竖屏也围在桌边，不再单独列在下方） */
    const order = this.seatOrder(maxSeats, mySeat);
    const portrait = this.isPortraitLayout(state.layout);
    this.stageEl.classList.toggle('is-portrait', portrait);
    const seatsWrap = this.seatsOval;
    const occupied = seats.filter((s) => s.userId).length;
    const delta = hand?.result ? chipDelta(hand) : new Map();

    const visibleOrder = order;

    // 按顺序写 DOM（保证 MVP 在最后 → 视觉上在最下方）
    const seatsKey = visibleOrder.join(',');
    const reorder = this.seatsKey !== seatsKey;
    const frag = reorder ? document.createDocumentFragment() : null;
    if (reorder) { this.motion.clear(); this.betEffects.reset(); }
    const betTargets = new Map();
    const runoutWinnerRows = state.room.runoutBoards?.winners ?? [];
    const latestRunWinners = new Set(
      runoutWinnerRows.length ? runoutWinnerRows[runoutWinnerRows.length - 1] ?? [] : [],
    );
    visibleOrder.forEach((seat, index) => {
      const el = this.seatNode(seat);
      const pos = this.ovalPosition(index, visibleOrder.length);
      el.style.setProperty('--seat-x', `${pos.x.toFixed(2)}%`);
      el.style.setProperty('--seat-y', `${pos.y.toFixed(2)}%`);
      el.style.setProperty('--seat-rot', `${(pos.angle * 180) / Math.PI + 90}deg`);
      el.style.setProperty('--seat-index', String(index));
      this.paintSeat(el, {
        avatar: playerAvatar(state, seats.find(s => s.seat === seat)),
        seat,
        seatInfo: seats.find((s) => s.seat === seat),
        handSeat: hand?.seats?.find((s) => s.seat === seat),
        isTurn: hand?.currentTurnSeat === seat && !hand?.settled,
        isMe: seat === mySeat,
        isButton: hand?.buttonSeat === seat || (!hand && snap?.buttonSeat === seat),
        isWinner: (delta.get(seat) ?? 0) > 0,
        position: hand ? positionOf(hand, seat) : tablePositionOf(snap, seat),
        delta: delta.get(seat) ?? 0,
        settled: Boolean(hand?.settled),
        shownCards: state.room.shownCards?.[seat] ?? null,
        equity: state.room.runoutReveal?.equities?.find((x) => x.seat === seat)?.equity ?? null,
        runWinner: latestRunWinners.has(seat),
        // 摊牌亮牌：result.revealed 是服务端给全体看的底牌（只含没弃牌的座位），
        // 不读它的话座位上的牌永远停在牌背，赢家等于没秀牌（2026-12-05 修）。
        // 跑马逐板亮牌优先，结算后的 revealed 兜底。
        revealedCards:
          state.room.runoutReveal?.seats?.find((s) => s.seat === seat)?.holeCards ??
          hand?.result?.revealed?.[seat] ??
          null,
      });
      let wager = this.wagerNodes.get(seat);
      if (!wager) {
        wager = node('wager-marker');
        wager.setAttribute('role', 'group');
        this.wagerNodes.set(seat, wager);
        this.wagerSpots.appendChild(wager);
      }
      const amount = hand?.seats?.find(s => s.seat === seat)?.betThisStreet ?? 0;
      // 下注标记拉近桌心一点，远离座位卡和凸出来的头像（原来 0.75 会被头像压住）
      wager.style.left = `${50 + (pos.x - 50) * 0.64}%`;
      wager.style.top = `${50 + (pos.y - 50) * 0.64}%`;
      wager.classList.toggle('visible', amount > 0 && !hand?.settled);
      wager.setAttribute('aria-label', `${seats.find(s => s.seat === seat)?.nickname ?? '玩家'} 本街下注 ${amount}`);
      setText(wager, chips(amount));
      betTargets.set(seat, wager);
      if (frag) frag.appendChild(el);
    });
    if (frag) seatsWrap.replaceChildren(frag);
    this.seatsKey = seatsKey;
    for (const [seat, wager] of this.wagerNodes) {
      if (!visibleOrder.includes(seat)) wager.classList.remove('visible');
    }

    /* 底部：旁观条 / 我的牌 */
    const seated = Boolean(me);
    this.spectateBar.classList.toggle('visible', !seated);
    this.myZoneEl.classList.toggle('hidden', !seated);

    /* 我的手牌 */
    const holeCards = myHandSeat?.holeCards ?? (state.lastHoleCards ?? []);
    const holeKey = `${handKey}:${holeCards.join(',')}`;
    if (this.holeKey !== holeKey) {
      this.holeKey = holeKey;
      this.myHoleEl.replaceChildren();
      if (holeCards.length) {
        for (const c of holeCards) {
          const el = dealtCardEl(c, { size: 'lg' });
          this.myHoleEl.appendChild(el);
          if (this.allowDeal) this.pendingDeal.push(el);
        }
      }
    }

    const category = holeCards.length ? bestCategory(holeCards, hand?.board ?? []) : null;
    const shownMine = state.room.shownCards?.[mySeat] ?? [];
    [...this.myHoleEl.children].forEach((wrap, index) => {
      const cardNode = wrap.querySelector('.card') ?? wrap;
      cardNode.classList.toggle('card-shown', shownMine.includes(holeCards[index]));
    });
    const myPos = positionOf(hand, mySeat) || tablePositionOf(snap, mySeat);
    setText(this.myNameEl, me ? `${me.nickname}${myPos ? ` · ${myPos}` : ''}` : '未入座');
    const pendingBuyIn = Number(me?.pendingBuyIn ?? 0);
    const pendingText = pendingBuyIn > 0 ? `（+${chips(pendingBuyIn)} 结算后补码）` : '';
    setText(
      this.myChipsEl,
      `${myHandSeat ? `筹码 ${chips(myHandSeat.chips)}` : me ? `筹码 ${chips(me.chips)}` : ''}${pendingText}`,
    );
    setText(
      this.myHandEl,
      category ? `牌型：${category.name}` : myHandSeat?.folded ? '已弃牌' : '',
    );

    /* 操作栏 */
    this.controls.render(state, ctx);

    /* 日志 */
    this.renderLog(state);

    // 布局更新完成后再测量牌堆和目标牌位，旋屏也能保持正确出牌路径。
    this.boardView.update(handKey, hand?.board ?? [], Boolean(hand?.settled), this.deckTopEl);
    this.pendingDeal.forEach((el, i) => el.classList.contains('board-card')
      ? this.motion.reveal(el, this.deckTopEl, i, 65)
      : this.motion.deal(el, this.deckTopEl, i));
    const turnKey = hand && !hand.settled ? `${handKey}:${hand.currentTurnSeat}` : '';
    if (turnKey !== this.turnMotionKey) {
      this.turnMotionKey = turnKey;
      const target = this.seatNodes.get(hand?.currentTurnSeat);
      this.motion.play(target, [
        { boxShadow: '0 0 0 0 rgba(246,196,83,.9)' },
        { boxShadow: '0 0 0 10px rgba(246,196,83,0)' },
      ], { duration: 650 });
    }

    if (state.connection === 'online') {
      this.betEffects.update(state.room.tableId, liveHand, this.seatNodes, betTargets, this.potEl);
    } else this.betEffects.reset();

    /* 结算浮层 */
    this.renderResult(state, hand);
    this.renderRunout(state);
    this.renderRunoutBoards(state);
    this.renderResultBanner(state);
  }
}
