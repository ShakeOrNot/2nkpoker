/**
 * 登录 / 会话 / 续期 / 口令：以 mixin 形式挂到 Store 上。
 */

import { errorText } from './core/constants.js';
import { avatarId } from './core/avatars.js';
import {
  readStore,
  writeStore,
  clearStore,
  roomFromQuery,
  STORAGE_KEYS,
  TOKEN_TTL_MS,
  TOKEN_REFRESH_MARGIN_MS,
} from './core/config.js';
import { toast } from './core/dom.js';
import * as api from './net/api.js';

/** @param {any} Base */
export function authMixin(Base) {
  return class StoreAuth extends Base {
    /**
     * 登录（昵称即登录名 + 口令）；成功后存 session 并自动续期
     * @param {string} nickname
     * @param {string} [password]
     * @param {string} [manualToken] 生产环境可直接粘贴 JWT（跳过口令）
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async login(nickname, password = '', manualToken = '') {
      const name = String(nickname ?? '').trim();
      if (!name) return { ok: false, code: 'NEED_USERNAME' };
      this.patch({ busy: true });

      let session;
      if (manualToken) {
        session = { token: manualToken.trim(), userId: name, nickname: name, expiresAt: 0, refreshToken: '', user: null };
      } else if (this.state.offline) {
        session = {
          token: 'offline',
          userId: `local_${name}`,
          nickname: name,
          expiresAt: Date.now() + TOKEN_TTL_MS,
          refreshToken: '',
          user: { id: `local_${name}`, nickname: name, role: 'user' },
        };
      } else if (this.usesRemoteAdapter()) {
        // 适配模式下后端不做鉴权：只用昵称做身份，不需要 token
        session = { token: '', userId: name, nickname: name, expiresAt: 0, refreshToken: '', user: null };
        this.log('目标服务器不需要登录，直接用昵称进入（协议适配模式）');
      } else {
        const res = await api.login(name, password);
        if (!res.ok) {
          this.patch({ busy: false });
          return { ok: false, code: res.code, message: this.reportError(res.message ?? errorText(res.code, '登录失败'), { code: res.code, log: false }) };
        }
        session = {
          token: res.token ?? '',
          refreshToken: res.refreshToken ?? '',
          userId: res.userId ?? name,
          nickname: res.nickname ?? name,
          expiresAt: res.expiresAt ?? Date.now() + TOKEN_TTL_MS,
          user: res.user ?? null,
        };
      }

      this.installSession(session);
      this.patch({ busy: false });
      const room = this.state.room.tableId || roomFromQuery();
      if (room) await this.joinRoom(room);
      return { ok: true };
    }

    /**
     * 注册账号（成功后直接进入大厅）
     * @param {string} nickname
     * @param {string} password
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async register(nickname, password) {
      const name = String(nickname ?? '').trim();
      if (!name) return { ok: false, code: 'NEED_USERNAME' };
      if (this.state.offline) return { ok: false, code: 'OFFLINE_NO_ACCOUNT', message: '离线练习不需要注册' };
      this.patch({ busy: true });
      const res = await api.register(name, password);
      if (!res.ok) {
        this.patch({ busy: false });
        return { ok: false, code: res.code, message: this.reportError(res.message ?? errorText(res.code, '注册失败'), { code: res.code, log: false }) };
      }
      this.installSession({
        token: res.token ?? '',
        refreshToken: res.refreshToken ?? '',
        userId: res.userId ?? name,
        nickname: res.nickname ?? name,
        expiresAt: res.expiresAt ?? Date.now() + TOKEN_TTL_MS,
        user: res.user ?? null,
      });
      this.patch({ busy: false });
      this.log(`注册成功，欢迎 ${name}`);
      return { ok: true };
    }

    /**
     * 落库 + 切大厅 + 排续期（登录/注册成功后用）
     * @param {{ token: string, refreshToken?: string, userId: string, nickname: string, expiresAt: number }} session
     */
    installSession(session) {
      if (this.state.offline) session.user = { ...session.user, avatarId: avatarId(readStore(`2nk.avatar.${session.userId}`)) };
      writeStore(STORAGE_KEYS.session, session);
      this.patch({ session, phase: 'lobby', busy: false, authExpired: false });
      this.log(`已登录：${session.nickname}`);
      this.scheduleTokenRefresh();
    }

    /**
     * 只更新会话、不动当前页面（续期/改口令后用，避免把人从牌桌上踢回大厅）
     * @param {any} session
     */
    applySession(session) {
      writeStore(STORAGE_KEYS.session, session);
      this.patch({ session, authExpired: false });
      this.socket?.updateAuth?.(session.token);
      this.scheduleTokenRefresh();
    }

    async updateAvatar(value) {
      const session = this.state.session;
      if (!session) return { ok: false, message: '请先登录' };
      const id = avatarId(value);
      if (this.state.offline) {
        writeStore(`2nk.avatar.${session.userId}`, id);
        this.applySession({ ...session, user: { ...session.user, avatarId: id } });
        return { ok: true };
      }
      const res = await api.updateAvatar(session.token, id);
      if (res.ok && this.state.session?.userId === session.userId) {
        this.applySession({ ...this.state.session, user: res.user });
      }
      return res;
    }

    /** 到期前 60 秒自动续期（只有带 refreshToken 的会话需要） */
    scheduleTokenRefresh() {
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      const session = this.state.session;
      if (!session?.refreshToken) return;
      const delay = Math.max(5000, Number(session.expiresAt ?? 0) - Date.now() - TOKEN_REFRESH_MARGIN_MS);
      this.refreshTimer = setTimeout(() => void this.refreshAccessToken(), delay);
    }

    /**
     * 用刷新令牌换新的 access token。
     * 刷新失败**不再直接把页面切回登录**：只置 authExpired，让顶部横幅提示，
     * 当前牌桌/等待室还在，用户点"重新登录"再回登录页（否则打一半被踢走）。
     * @returns {Promise<boolean>}
     */
    async refreshAccessToken() {
      const session = this.state.session;
      if (!session?.refreshToken) return false;
      const res = await api.refresh(session.refreshToken);
      if (!res.ok) {
        this.patch({ authExpired: true });
        this.log('登录已过期，请点顶部「重新登录」');
        return false;
      }
      const next = {
        ...session,
        token: res.token,
        refreshToken: res.refreshToken || session.refreshToken,
        expiresAt: res.expiresAt,
        nickname: res.nickname || session.nickname,
        userId: res.userId || session.userId,
        user: res.user ?? session.user ?? null,
      };
      this.applySession(next);
      return true;
    }

    /** 顶部横幅上的"重新登录"：清掉本地会话回登录页 */
    reLogin() {
      this.logout('');
      this.patch({ authExpired: false });
    }

    /**
     * 改口令：成功后服务端会发一对新令牌，这里直接换上（不用重新登录）
     * @param {string} oldPassword
     * @param {string} newPassword
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async changePassword(oldPassword, newPassword) {
      const session = this.state.session;
      if (!session?.token) return { ok: false, code: 'AUTH_FAILED' };
      const res = await api.changePassword(session.token, oldPassword, newPassword);
      if (!res.ok) {
        return {
          ok: false,
          code: res.code,
          message: this.reportError(res.message ?? errorText(res.code, '改口令失败'), { code: res.code, log: false }),
        };
      }
      this.applySession({
        ...session,
        token: res.token,
        refreshToken: res.refreshToken || session.refreshToken,
        expiresAt: res.expiresAt,
        nickname: res.nickname || session.nickname,
        userId: res.userId || session.userId,
        user: res.user ?? session.user ?? null,
      });
      this.log('口令已修改');
      return { ok: true };
    }

    /**
     * @param {string} [message]
     */
    logout(message = '') {
      const refreshToken = this.state.session?.refreshToken;
      if (refreshToken) void api.logout(refreshToken);
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      clearStore(STORAGE_KEYS.session);
      this.closeSocket();
      this.patch({
        session: null,
        phase: 'login',
        connection: 'idle',
        lastHoleCards: [],
        authExpired: false,
      });
      this.patchRoom({ tableId: '', snapshot: null, actionRequest: null, lastResult: null, log: [], notice: '' });
      if (message) toast(message, 'info');
    }
  };
}
