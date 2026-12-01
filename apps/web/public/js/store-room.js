/**
 * 牌局动作：建房、加入、入座、买卖、行动、退房。
 */

import { errorText } from './core/constants.js';
import {
  makeRoomId,
  normalizeRoomInput,
  isValidRoomId,
  validateRoomConfig,
  validateBuyIn,
  handRunning,
} from './core/logic.js';
import { toast } from './core/dom.js';
import * as api from './net/api.js';
import { upsertRecord } from './net/roomStore.js';

/** @param {any} Base */
export function roomMixin(Base) {
  return class StoreRoom extends Base {
    /* ------------------------------------------------------------------ *
     * 牌局动作
     * ------------------------------------------------------------------ */

    /**
     * 创建牌局：本地生成房号 + 记住配置（后端 /tables 就绪后会自动上报）
     * @param {{ maxSeats: number, smallBlind: number, bigBlind: number, buyIn: number }} cfg
     * @returns {Promise<{ ok: boolean, tableId?: string, code?: string, message?: string }>}
     */
    async createRoom(cfg) {
      const check = validateRoomConfig(cfg);
      if (!check.ok) return check;

      const tableId = makeRoomId();
      this.patch({ busy: true });
      if (this.chat.tableId !== tableId) this.chat.reset(tableId);
      this.state.room.tableId = tableId;
      upsertRecord({ roomId: tableId, nickname: this.state.session?.nickname ?? '', isHost: true, ...cfg });

      // 后端支持的话就登记一下；不支持也不影响开局
      if (!this.state.offline) {
        const res = await api.createRoom({ tableId, ...cfg });
        if (!res.ok) this.log('牌局登记失败（后端 POST /tables 不可用？），先按本机牌局开局', 'warn');
      }

      const joined = await this.joinRoom(tableId, { asHost: true });
      this.patch({ busy: false });
      if (!joined.ok) return joined;
      return { ok: true, tableId };
    }

    /**
     * 加入牌局
     * @param {string} rawTableId
     * @param {{ asHost?: boolean }} [options]
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async joinRoom(rawTableId, options = {}) {
      const tableId = normalizeRoomInput(rawTableId);
      if (!isValidRoomId(tableId)) {
        return { ok: false, code: 'INVALID_PAYLOAD', message: '房号格式不对（2~32 位字母数字）' };
      }

      // 先进了另一张桌：先把旧房间退订，避免两张桌的快照互相覆盖
      const previous = this.state.room.tableId;
      if (previous && previous !== tableId && this.socket && this.state.connection === 'online') {
        try {
          await this.socket.request('table:leave', { tableId: previous });
        } catch {
          /* 旧房间退订失败不影响进新桌 */
        }
        this.patchRoom({ pendingLeave: false, queued: false });
      }

      this.patch({ busy: true });
      if (this.chat.tableId !== tableId) this.chat.reset(tableId);
      this.state.room.tableId = tableId;
      const conn = await this.ensureSocket();
      if (!conn.ok) {
        this.patch({ busy: false });
        this.reportError(`加入失败：${errorText(conn.code, conn.message)}`, { log: false });
        return conn;
      }

      let res;
      try {
        res = await this.socket.request('table:join', { tableId });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      }
      this.patch({ busy: false });
      if (!res?.ok) {
        const message = errorText(res?.code, '加入牌局失败');
        this.reportError(`加入失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }

      upsertRecord({
        roomId: tableId,
        nickname: this.state.session?.nickname ?? '',
        isHost: Boolean(options.asHost),
      });

      if (this.state.phase === 'lobby') this.patch({ phase: 'waiting' });
      void this.chat.load();
      this.log(res.restored ? `已回到牌局 ${tableId}（断线恢复座位）` : `已进入牌局 ${tableId}`);

      // 分享链接带过来的、或者上次就在座位的，自动补一个坐下请求
      if (this.autoSitWanted && this.mySeat() == null) {
        this.autoSitWanted = false;
        await this.sit(null, this.currentBuyIn());
      }
      return { ok: true };
    }

    /**
     * @returns {number}
     */
    currentBuyIn() {
      const snap = this.state.room.snapshot;
      return Number(snap?.bigBlind ?? 20) * 50;
    }

    /**
     * 入座
     * @param {number|null} seat
     * @param {number} buyIn
     * @returns {Promise<{ ok: boolean, code?: string, message?: string, seat?: number }>}
     */
    async sit(seat, buyIn) {
      const tableId = this.state.room.tableId;
      if (!tableId) return { ok: false, code: 'TABLE_NOT_FOUND' };

      // 已经在座 → 这次是换座：不重新买入，沿用当前筹码（可能已经低于最低买入）
      const mySeat = this.mySeat();
      const moving = mySeat != null;
      const me = moving ? this.state.room.snapshot?.seats?.find((s) => s.seat === mySeat) : null;
      const stake = moving ? Math.max(1, Number(me?.chips ?? 1)) : buyIn;
      if (!moving) {
        const bb = Number(this.state.room.snapshot?.bigBlind ?? 20);
        const check = validateBuyIn(buyIn, bb);
        if (!check.ok) return { ok: false, code: 'INVALID_BUY_IN', message: check.message ?? errorText('INVALID_BUY_IN') };
      }

      const conn = await this.ensureSocket();
      if (!conn.ok) {
        this.patch({ busy: false });
        const message = errorText(conn.code, conn.message);
        this.reportError(`入座失败：${message}`, { log: false });
        return { ok: false, code: conn.code, message };
      }

      this.patch({ busy: true });
      let res;
      try {
        res = await this.socket.request('table:sit', {
          tableId,
          seat: Number.isInteger(seat) ? seat : -1,
          buyIn: Math.floor(stake),
        });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      } finally {
        this.patch({ busy: false });
      }

        if (!res?.ok) {
        if (res?.queued) {
          this.patchRoom({ queued: true });
          toast('已加入排队，本手结束后自动入座', 'info');
          return { ok: true, queued: true }; // 告诉 UI 排队成功了
        }
        const message = errorText(res?.code, '入座失败');
        this.reportError(`入座失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }
      this.patchRoom({ queued: false });
      if (res.moved) {
        this.log(`已换到座位 ${res.seat}（筹码不变）`);
        return { ok: true, seat: res.seat, moved: true };
      }
      if (res.unchanged) return { ok: true, seat: res.seat };
      this.log(`已入座（座位 ${res.seat}），带入 ${stake}`);
      upsertRecord({ roomId: tableId, buyIn: Math.floor(stake), nickname: this.state.session?.nickname ?? '' });
      return { ok: true, seat: res.seat };
    }

    /**
     * 补码（买入）：units 个单位，1 个单位 = 100BB。
     * 手牌进行中提交 → 服务端记 pending，本手结算后补码（不会立刻生效）。
     * @param {number} [units]
     * @returns {Promise<{ ok: boolean, code?: string, message?: string, pending?: boolean, amount?: number, chips?: number }>}
     */
    async rebuy(units = 1) {
      const tableId = this.state.room.tableId;
      if (!tableId) return { ok: false, code: 'TABLE_NOT_FOUND' };
      if (this.mySeat() == null) return { ok: false, code: 'NOT_SEATED' };
      const n = Math.max(1, Math.floor(Number(units) || 1));
      const conn = await this.ensureSocket();
      if (!conn.ok) return conn;

      this.patch({ busy: true });
      let res;
      try {
        res = await this.socket.request('table:rebuy', { tableId, units: n });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      } finally {
        this.patch({ busy: false });
      }
      if (!res?.ok) {
        const message = errorText(res?.code, '补码失败');
        this.reportError(`补码失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }
      if (res.pending) {
        this.log(`已申请 ${n} 个买入（${res.amount}），本手结算后补码`);
        toast('已提交买入，本手结算后补码', 'info');
      } else {
        this.log(`已买入 ${n} 个（+${res.amount}），当前筹码 ${res.chips}`);
        toast(`买入成功，当前筹码 ${res.chips}`, 'info');
      }
      return res;
    }

    /**
     * 离座
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async stand() {
      const tableId = this.state.room.tableId;
      if (!tableId) return { ok: false, code: 'TABLE_NOT_FOUND' };
      const wasSeated = this.mySeat() != null;
      // 既没座位、也不在排队 → 本来就不用打扰服务端
      if (!wasSeated && !this.state.room.queued) return { ok: true };
      const conn = await this.ensureSocket();
      if (!conn.ok) return conn;

      this.patch({ busy: true });
      let res;
      try {
        res = await this.socket.request('table:stand', { tableId });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      } finally {
        this.patch({ busy: false });
      }
      if (!res?.ok) {
        const message = errorText(res?.code, '离座失败');
        this.reportError(`离座失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }
      // 手牌进行中：服务端只标记"本手结束后离桌"
      if (res.pending) {
        this.patchRoom({ pendingLeave: true, actionRequest: null, queued: false });
        this.log('本手结束后自动离桌');
        return { ok: true, pending: true };
      }
      this.log(wasSeated ? '已离座' : '已取消排队');
      this.patchRoom({ actionRequest: null, queued: false });
      return { ok: true };
    }

    /**
     * 主动离桌：自动离座 + 退出房间（"返回大厅"按钮走这里）。
     * 手牌进行中服务端只会标记"本手结束后离桌"，此时先回大厅等结算，
     * 结算后座位消失时由 applySnapshot 自动退房。
     * @returns {Promise<{ ok: boolean, code?: string, message?: string, pending?: boolean }>}
     */
    async leaveTable() {
      if (!this.state.room.tableId) return { ok: true };
      const inHand = handRunning(this.state.room.snapshot?.hand);

      if (this.mySeat() != null) {
        const res = await this.stand();
        if (!res.ok) return res;
        if (res.pending || inHand) {
          // 保持订阅挂机：轮到你会自动过牌/弃牌，结算后再退房
          this.patch({ phase: 'lobby' });
          return { ok: true, pending: true };
        }
      } else if (this.state.room.queued) {
        await this.stand(); // 只是取消排队
      }

      await this.leaveRoom();
      return { ok: true };
    }

    /**
     * 准备 / 取消准备
     * @param {boolean} ready
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async setReady(ready) {
      const tableId = this.state.room.tableId;
      if (!tableId) return { ok: false, code: 'TABLE_NOT_FOUND' };
      const conn = await this.ensureSocket();
      if (!conn.ok) {
        const message = errorText(conn.code, conn.message);
        this.reportError(`准备失败：${message}`, { log: false });
        return { ok: false, code: conn.code, message };
      }

      let res;
      try {
        res = await this.socket.request('table:ready', { tableId, ready: Boolean(ready) });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      }
      if (!res?.ok) {
        const message = errorText(res?.code, '准备失败');
        this.reportError(`准备失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }
      this.log(ready ? '已准备，等待开局' : '已取消准备');
      return { ok: true };
    }

    /**
     * 发动作
     * @param {{ type: string, amount?: number }|string} action
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    /**
     * 跑马协商：提议跑几次（所有 all-in 玩家选同一个数才执行）
     * @param {number} runs
     */
    async proposeRunout(runs) {
      const runout = this.state.room.runout;
      const tableId = this.state.room.tableId;
      if (!runout || !tableId) return { ok: false, code: 'NO_RUNOUT', message: '当前没有跑马协商' };
      const conn = await this.ensureSocket();
      if (!conn.ok) return conn;
      return this.socket.request('game:runout_propose', {
        tableId,
        handId: runout.handId,
        runs: Number(runs),
      });
    }

    /**
     * 秀牌：可传 1~2 张；手牌进行中会排队到结算时亮出
     * @param {string[]} [cards]
     */
    async showCards(cards) {
      const tableId = this.state.room.tableId;
      const hand = this.state.room.snapshot?.hand;
      const handId = hand && !hand.settled ? hand.handId : this.state.room.lastResult?.handId;
      if (!tableId || !handId) return { ok: false, code: 'NO_HAND', message: '没有可秀的牌' };
      const conn = await this.ensureSocket();
      if (!conn.ok) return conn;
      return this.socket.request('game:show_cards', { tableId, handId, cards });
    }

    async act(action) {    const req = this.pendingRequest;
      const hand = this.state.room.snapshot?.hand;
      if (!hand) return { ok: false, code: 'HAND_NOT_ACTIVE', message: errorText('HAND_NOT_ACTIVE') };
      const payload = typeof action === 'string' ? { type: action } : action;
      const tableId = this.state.room.tableId;

      const conn = await this.ensureSocket();
      if (!conn.ok) {
        const message = errorText(conn.code, conn.message);
        this.reportError(`操作失败：${message}`, { log: false });
        return { ok: false, code: conn.code, message };
      }

      // 用最新快照里的 hand.version，比 action_request 里的更可靠
      const expectedVersion = Number.isInteger(hand.version) ? hand.version : Number(req?.version ?? 0);
      let res;
      try {
        res = await this.socket.request('game:action', {
          tableId,
          handId: hand.handId,
          expectedVersion,
          action: payload,
        });
      } catch (err) {
        res = { ok: false, code: 'NETWORK', message: String(err?.message ?? err) };
      }

      if (!res?.ok) {
        const message = errorText(res?.code, '操作失败');
        this.reportError(`操作失败：${message}`, { log: false });
        return { ok: false, code: res?.code, message };
      }
      if (this.state.room.actionRequest === req) this.clearActionRequest();
      this.onChange();
      return { ok: true };
    }
    /**
     * 退出房间：退订服务端房间 + 清空本地牌局状态，并回到大厅。
     * （只离座不要调这个 —— 离座用 stand()，人还留在房间里）
     * @returns {Promise<void>}
     */
    async leaveRoom() {
    if (!this.state.room.tableId) return;
    // 通知后端退订
    if (this.socket && this.state.connection === 'online') {
      await this.socket.request('table:leave', { tableId: this.state.room.tableId });
    }
    // 清空前端本地状态
    this.patchRoom({ tableId: '', snapshot: null, actionRequest: null, lastResult: null, log: [], notice: '', queued: false, pendingLeave: false });
    // 房间都没了还停在 waiting/table 只会渲染出一个空壳界面（房号 ----、按钮全灰）
    if (this.state.phase === 'waiting' || this.state.phase === 'table') {
      this.patch({ phase: 'lobby' });
    }
    }
  };
}
