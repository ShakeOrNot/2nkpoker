/**
 * 管理面板与战绩查询：以 mixin 形式挂到 Store 上。
 */

import * as api from './net/api.js';

/** @param {any} Base */
export function adminMixin(Base) {
  return class StoreAdmin extends Base {
    /* ------------------------------------------------------------------ *
     * 管理面板（只有 role=admin 可用；服务端还有一道 requireAdmin）
     * ------------------------------------------------------------------ */

    /** 当前账号是不是管理员 */
    get isAdmin() {
      return this.state.session?.user?.role === 'admin';
    }

    /** 进管理面板（从大厅进）；不是管理员就提示并留在原地 */
    openAdmin() {
      if (!this.isAdmin) {
        this.reportError('只有管理员可以打开管理面板');
        return false;
      }
      this.patch({ phase: 'admin' });
      return true;
    }

    /** 退出管理面板回大厅 */
    exitAdmin() {
      this.patch({ phase: 'lobby' });
    }

    /**
     * 账号列表（服务端分页 + 搜索）
     * @param {{ q?: string, limit?: number, offset?: number }} [options]
     */
    async adminListUsers(options = {}) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以查看账号' };
      return api.adminUsers(token, options);
    }

    /**
     * 改角色 / 禁用启用
     * @param {string} id
     * @param {{ role?: 'user'|'admin', disabled?: boolean }} patch
     */
    async adminUpdateUser(id, patch) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以修改账号' };
      return api.adminUpdateUser(token, id, patch);
    }

    /**
     * 重置某个账号的口令（忘记口令时用）
     * @param {string} nickname
     * @param {string} newPassword
     */
    async adminResetPassword(nickname, newPassword) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以重置口令' };
      const res = await api.adminResetPassword(token, nickname, newPassword);
      if (res.ok) this.log(`已重置 ${nickname} 的口令`);
      return res;
    }

    /** 审计日志 @param {number} [limit] */
    async adminAudit(limit = 50) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以看审计日志' };
      return api.adminAudit(token, limit);
    }

    /** 所有牌桌（含座位） */
    async adminTables() {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以看牌桌', tables: [] };
      return api.adminTables(token);
    }

    /**
     * 强制解散牌局
     * @param {string} tableId
     */
    async adminCloseTable(tableId) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以解散牌局' };
      const res = await api.adminCloseTable(token, tableId);
      if (res.ok) this.log(`已解散牌局 ${tableId}`);
      return res;
    }

    /**
     * 把玩家踢出牌桌
     * @param {string} tableId
     * @param {string} userId
     */
    async adminKickUser(tableId, userId) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以踢人' };
      const res = await api.adminKickUser(token, tableId, userId);
      if (res.ok) this.log(`已把 ${userId} 踢出 ${tableId}`);
      return res;
    }

    /**
     * 全站战绩（管理员）
     * @param {{ q?: string, limit?: number, offset?: number }} [options]
     */
    async adminStats(options = {}) {
      const token = this.state.session?.token;
      if (!this.isAdmin || !token) return { ok: false, code: 'FORBIDDEN', message: '只有管理员可以看战绩', stats: [], total: 0 };
      return api.adminStats(token, options);
    }

    /** 我的战绩 */
    async myStats() {
      const token = this.state.session?.token;
      if (!token) return { ok: false, code: 'AUTH_FAILED', message: '请先登录' };
      return api.myStats(token);
    }

    /**
     * 任意玩家的战绩（点牌桌玩家名打开面板）
     * @param {string} userId
     */
    async playerStats(userId) {
      const token = this.state.session?.token;
      if (!token) return { ok: false, code: 'AUTH_FAILED', message: '请先登录' };
      return api.playerStats(token, userId);
    }

    /** 我的手牌历史 @param {{limit?:number, offset?:number}} [options] */
    async myHands(options = {}) {
      const token = this.state.session?.token;
      if (!token) return { ok: false, code: 'AUTH_FAILED', message: '请先登录' };
      return api.myHands(token, options);
    }

    /** 手牌详情/牌谱 @param {string} handId */
    async handDetail(handId) {
      const token = this.state.session?.token;
      if (!token) return { ok: false, code: 'AUTH_FAILED', message: '请先登录' };
      return api.handDetail(token, handId);
    }

    /** 本桌所有座位的净盈利 */
    async tablePlayerNets(tableId = this.state.room.tableId) {
      const token = this.state.session?.token;
      if (!token) return { ok: false, code: 'AUTH_FAILED', message: '请先登录' };
      if (!tableId) return { ok: false, code: 'NO_TABLE', message: '不在牌局里' };
      return api.tablePlayerNets(token, tableId);
    }
  };
}
