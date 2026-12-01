/**
 * 快照 / 行动请求 / 结算：服务端状态到 UI 状态的收敛。
 */

import { toast } from './core/dom.js';
import {
  handRunning,
  isMyTurn,
  toCallAmount,
  quickBets,
  deriveLegalActions,
  maxBetTarget,
  settlement,
} from './core/logic.js';

/** @param {any} Base */
export function snapshotMixin(Base) {
  return class StoreSnapshot extends Base {
    /**
     * 管理员解散了当前牌局：清掉房间状态回大厅
     * @param {any} payload
     */
    handleTableClosed(payload) {
      const tableId = String(payload?.tableId ?? '');
      this.patchRoom({
        tableId: '',
        snapshot: null,
        actionRequest: null,
        lastResult: null,
        queued: false,
        pendingLeave: false,
      });
      this.patch({ phase: 'lobby' });
      this.log(`牌局 ${tableId} 已被管理员解散`);
    }

    /**
     * 被管理员移出牌桌
     * @param {any} payload
     */
    handleTableKicked(payload) {
      const tableId = String(payload?.tableId ?? '');
      this.patchRoom({ tableId: '', snapshot: null, actionRequest: null, lastResult: null, queued: false, pendingLeave: false });
      this.patch({ phase: 'lobby' });
      this.log(`你已被管理员移出牌局 ${tableId}`);
      toast('你已被管理员移出牌局', 'info');
    }
    /* ------------------------------------------------------------------ *
     * 服务端事件 → 状态
     * ------------------------------------------------------------------ */

    /**
     * @param {any} snapshot
     */
    applySnapshot(snapshot) {
      if (!snapshot) return;
      const prevSeat = this.mySeat();
      const hand = snapshot.hand;
      const request = this.state.room.actionRequest;
      if (!hand || hand.settled || hand.pendingStreetAdvance || (request &&
          (request.handId !== hand.handId || hand.currentTurnSeat !== prevSeat ||
           (Number.isFinite(request.version) && Number.isFinite(hand.version) && request.version < hand.version)))) {
        this.clearActionRequest();
      }
      const me = hand?.seats?.find((s) => s.seat === prevSeat);

      if (me?.holeCards?.length) this.state.lastHoleCards = [...me.holeCards];

      // 阶段推进：只在 waiting 或 table 之间自动切换，lobby 保持不变
      /** @type {Phase} */  
      let phase = this.state.phase;
      if (this.state.phase === 'waiting' || this.state.phase === 'table') {
        const seated = snapshot.seats.some((s) => s.userId === this.state.session?.userId);
        if (seated && handRunning(hand)) phase = 'table';
        else if (seated || this.state.phase === 'waiting') phase = this.state.phase === 'table' && !seated ? 'waiting' : phase;
      }

      // 已经结算过的手牌 → 记住结算数据（连座位一起），等 user 看完再走
      let lastResult = this.state.room.lastResult;
      if (hand?.settled && hand.result && lastResult?.handId !== hand.handId) {
        lastResult = {
          handId: hand.handId,
          result: hand.result,
          board: [...(hand.board ?? [])],
          seats: (hand.seats ?? []).map((s) => ({ ...s })),
          at: Date.now(),
        };
        this.showResultOverlay(hand);
      }

      const tableId = snapshot.tableId ?? this.state.room.tableId;
      const nowSeated = snapshot.seats?.some((s) => s.userId === this.state.session?.userId);
      const wasPendingLeave = Boolean(this.state.room.pendingLeave);
      this.state.room = {
        ...this.state.room,
        tableId,
        snapshot,
        lastResult,
        // 一旦真的坐上座位，"排队中"状态就结束了
        queued: nowSeated ? false : this.state.room.queued,
        // 离桌请求：座位清掉之前一直挂着
        pendingLeave: nowSeated ? wasPendingLeave : false,
        actionRequest: hand?.settled ? null : this.state.room.actionRequest,
      };
      this.state.phase = phase;
      this.onChange();

      // 手牌进行中点的"离桌"已完成（座位没了 + 本手结束）→ 自动退房回大厅
      if (wasPendingLeave && !nowSeated && !handRunning(snapshot.hand)) {
        void this.leaveRoom();
      }
    }

    /**
     * @param {any} payload
     */
    clearActionRequest() {
      clearTimeout(this.deadlineTimer); this.deadlineTimer = null;
      this.pendingRequest = null; this.state.room.actionRequest = null;
    }

      applyActionRequest(payload) {
      /* 契约是"只发给当前行动者"；为稳妥再校验一次座位，
         别人的请求绝不能当成我的（否则操作会被服务端拒绝） */
      const mySeat = this.mySeat();
      if (payload?.seat != null && mySeat != null && payload.seat !== mySeat) return;
      const hand = this.state.room.snapshot?.hand;
      if (!hand || hand.settled || hand.pendingStreetAdvance || payload?.handId !== hand.handId ||
          hand.currentTurnSeat !== mySeat || (Number.isFinite(payload?.version) && payload.version < hand.version)) return;

      // 如果当前不在牌桌界面（在大厅或等待室），直接立刻代打
      if (this.state.phase !== 'table') {
        this.log('挂机中（不在牌桌），自动为你过牌/弃牌', 'warn');
        this.autoAction(payload);
        return;
      }

      this.pendingRequest = payload;
      this.patchRoom({ actionRequest: payload });
      if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
    
      const ms = Math.max(0, (payload?.deadline ?? 0) - Date.now());
    
      // 倒计时结束：玩家在牌桌发呆，前端主动代打，不等待后端超时
      this.deadlineTimer = setTimeout(() => {
        if (this.state.room.actionRequest !== payload) return;
        this.patchRoom({ actionRequest: null });
        this.log('操作超时，自动为你过牌/弃牌', 'warn');
        this.autoAction(payload);
      }, ms + 200); // 延迟 200ms 保证后端也认可这个时间点

      if (payload?.seat != null) this.log('轮到你了');
    }

    // 新增一个自动代打方法
    async autoAction(req) {
      const hand = this.state.room.snapshot?.hand;
      if (!hand || hand.handId !== req.handId) return;
      if (hand.settled || hand.pendingStreetAdvance || hand.currentTurnSeat !== req.seat ||
          (Number.isFinite(req.version) && req.version !== hand.version)) return;
      const me = hand.seats.find(s => s.seat === req.seat);
      if (!me) return;
    
      const toCall = Math.max(0, (hand.currentBet ?? 0) - (me.betThisStreet ?? 0));
      const action = toCall === 0 ? { type: 'check' } : { type: 'fold' };
      await this.act(action);
    }

    /**
     * @param {any} payload
     */
    applyResult(payload) {
      const handId = payload?.handId ?? '';
      const prev = this.state.room.lastResult;
      const hand = this.state.room.snapshot?.hand;
      // 服务端紧接着会清空 handState 并推一份 hand=null 的快照，
      // 所以结算明细需要的座位（昵称/投入/弃牌）必须在这里固定下来，
      // 否则浮层会因为"没有 seats"而画不出来（联机模式少结算框的原因）。
      const seats =
        (Array.isArray(payload?.seats) && payload.seats.length ? payload.seats : null) ??
        (prev?.handId === handId ? prev.seats : null) ??
        (hand?.seats ?? []);
      const lastResult = {
        handId,
        result: payload?.result ?? null,
        board: [...(payload?.board ?? [])],
        seats: seats.map((s) => ({ ...s })),
        at: Date.now(),
      };
      this.pendingRequest = null;
      this.patchRoom({ lastResult, actionRequest: null });
      this.showResultOverlay(hand ?? { seats, result: payload?.result, board: payload?.board });
    }

    /**
     * 结算浮层展示逻辑放在视图层，这里只标记"有一手待展示的结果"
     * @param {any} hand
     */
    showResultOverlay(hand) {
      const summary = settlement(hand);
      if (!summary.rows.length) return;
      const winners = summary.rows.filter((r) => r.net > 0).map((r) => r.nickname);
      this.log(`本手结束，${winners.length ? `${winners.join('、')} 赢得筹码` : '筹码已结算'}`, 'result');
    }

    /**
     * @returns {number|null}
     */
    mySeat() {
      const seats = this.state.room.snapshot?.seats ?? [];
      const userId = this.state.session?.userId;
      const found = seats.find((s) => s.userId && s.userId === userId);
      return found ? found.seat : null;
    }
    /* ------------------------------------------------------------------ *
     * 供视图调用的派生数据
     * ------------------------------------------------------------------ */

    /**
     * 当前可用的动作与快捷金额
     * @returns {{ legal: string[], quicks: any[], request: any, needToCall: number, canBet: boolean }}
     */
    actionContext() {
      const hand = this.state.room.snapshot?.hand;
      const seat = this.mySeat();
      const candidate = this.state.room.actionRequest;
      const request = candidate && hand && !hand.settled && !hand.pendingStreetAdvance &&
        candidate.handId === hand.handId && hand.currentTurnSeat === seat &&
        (!Number.isFinite(candidate.version) || candidate.version >= hand.version) ? candidate : null;
      const legal = request?.legalActions?.length ? request.legalActions : deriveLegalActions(hand, seat);
      const myTurn = !hand?.pendingStreetAdvance && isMyTurn(hand, seat);
      return {
        legal: myTurn ? legal : [],
        quicks: myTurn && hand ? quickBets(hand, seat) : [],
        request,
        needToCall: hand ? toCallAmount(hand, seat) : 0,
        maxTarget: hand ? maxBetTarget(hand, seat) : 0,
        isMyTurn: myTurn,
      };
    }
  };
}
