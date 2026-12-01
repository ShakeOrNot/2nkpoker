/**
 * 传输层：建连、重连、socket 事件 → 状态。
 */

import { errorText } from './core/constants.js';
import { TOKEN_REFRESH_MARGIN_MS } from './core/config.js';
import { GameSocket, isAuthError } from './net/socket.js';
import { createMockSocket } from './net/mock-socket.js';
import { RemoteProtocolSocket } from './net/remote-protocol.js';
import { actionText } from './store-core.js';

/** @param {any} Base */
export function socketMixin(Base) {
  return class StoreSocket extends Base {
    /**
     * 当前是否要使用"远端另一种协议"的适配层。
     * 只在显式 ?proto=remote 时启用：不能再按 IP 猜，
     * 否则把项目部署到 43.135.53.83 后，同源访问会被误判成远端协议，表现为
     * "能登录但连不上服务器"。
     * @returns {boolean}
     */
    usesRemoteAdapter() {
      if (this.state.offline) return false;
      return this.state.proto === 'remote';
    }

    /* ------------------------------------------------------------------ *
     * 传输层
     * ------------------------------------------------------------------ */

    /**
     * 建立一个传输连接（真 socket 或离线 mock）
     * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
     */
    async ensureSocket() {
      const session = this.state.session;
      if (!session) return { ok: false, code: 'AUTH_FAILED' };
      if (this.socket && this.state.connection === 'online') return { ok: true };
      if (this.socket && this.state.connection === 'connecting') return { ok: false, code: 'NETWORK', message: '正在连接…' };

      // access token 快过期了就先续期，否则握手会被拒
      if (
        session.refreshToken &&
        session.expiresAt &&
        session.expiresAt - Date.now() < TOKEN_REFRESH_MARGIN_MS
      ) {
        const ok = await this.refreshAccessToken();
        if (!ok) return { ok: false, code: 'AUTH_EXPIRED', message: '登录已过期，请重新登录' };
      }
      const active = this.state.session ?? session;

      this.patch({ connection: 'connecting' });

      /** @type {any} */
      let transport;
      if (this.state.offline) {
        transport = createMockSocket({
          tableId: this.state.room.tableId || 'practice',
          userId: session.userId,
          nickname: session.nickname,
          smallBlind: 10,
          bigBlind: 20,
          ante: 5,
          maxSeats: 6,
          buyIn: 2000,
        });
        // 关键：离线传输也要注册回调，否则连不上状态层（曾因此导致点了没反应）
        transport.setHandlers?.(this.buildHandlers());
        await new Promise((resolve) => setTimeout(resolve, 120));
        this.socket = transport;
        this.patch({ connection: 'online' });
        this.log('离线练习模式：已连接本地对手引擎');
        return { ok: true };
      }

      // 远端服务器用的是另一套协议 → 走协议适配层（详见 net/remote-protocol.js）
      if (this.usesRemoteAdapter()) {
        transport = new RemoteProtocolSocket({
          baseUrl: this.state.serverConfig.wsBase,
          roomId: this.state.room.tableId || 'main',
          playerName: session.nickname || session.userId || '玩家',
          maxSeats: 6,
          onLog: (line) => this.log(line, 'info'),
        });
        transport.setHandlers(this.buildHandlers());
        this.socket = transport;
        const remoteRes = await transport.connect({ wsBase: this.state.serverConfig.wsBase });
        if (!remoteRes.ok) {
          this.patch({ connection: 'offline' });
          return { ok: false, code: remoteRes.code, message: remoteRes.message ?? errorText(remoteRes.code) };
        }
        this.patch({ connection: 'online' });
        this.log(`已连接远端服务器（协议适配模式）：${this.state.serverConfig.wsBase}`);
        return { ok: true };
      }

      transport = new GameSocket({});
      this.socket = transport;
      transport.setHandlers(this.buildHandlers());

      let res = await transport.connect({
        wsBase: this.state.serverConfig.wsBase,
        token: active.token,
      });

      // 握手被拒（AUTH_FAILED 多半是 access 刚好过期，或服务端重启后计时偏差）：
      // 先自动续期一次再重连，别直接把用户踢回登录页。
      if (!res.ok && isAuthError(String(res.code)) && this.state.session?.refreshToken) {
        const refreshed = await this.refreshAccessToken();
        if (refreshed) {
          res = await transport.connect({
            wsBase: this.state.serverConfig.wsBase,
            token: this.state.session?.token ?? '',
          });
        }
      }

      if (!res.ok) {
        this.patch({ connection: 'idle' });
        if (isAuthError(String(res.code))) {
          // 保留当前页面，用顶部横幅提示；用户点「重新登录」才回登录页
          this.patch({ authExpired: true });
          return { ok: false, code: 'AUTH_EXPIRED', message: '登录已失效，请点顶部「重新登录」' };
        }
        return { ok: false, code: res.code, message: errorText(res.code) };
      }
      this.patch({ connection: 'online' });
      return { ok: true };
    }

    /**
     * 服务端事件 → store
     * @returns {any}
     */
    buildHandlers() {
      return {
        onChatMessage: message => this.chat.receive(message),
        onConnect: () => {
          this.patch({ connection: 'online' });
          this.log('已连接牌局服务');
          // socket.io 重连会换一个新的 socket.id，而服务端的房间成员是按 socket 算的：
          // 不重新 table:join 的话，页面看着"已连接"却再也收不到任何快照。
          const tableId = this.state.room.tableId;
          if (tableId && (this.state.phase === 'waiting' || this.state.phase === 'table')) {
            void this.rejoinRoom(tableId);
          }
        },
        onDisconnect: (reason) => {
          this.patch({ connection: 'offline' });
          this.log(`连接断开（${reason}），正在自动重连…`, 'warn');
        },
        onConnectError: (err) => {
          this.patch({ connection: 'offline' });
          this.log(`连接失败：${errorText(err.code)}`, 'error');
        },
        onSnapshot: (snapshot) => this.applySnapshot(snapshot),
        onHandStart: (payload) => {
          this.log(`新一手开始：${payload.handId}`);
          this.patchRoom({ lastResult: null, notice: '', runoutBoards: null, runoutReveal: null, shownCards: {} });
        },
        onActionRequest: (payload) => this.applyActionRequest(payload),
        onActionApplied: (payload) => {
          const verb = actionText(payload.action);
          this.log(`座位 ${payload.seat} ${verb}${payload.timeout ? '（超时自动）' : ''}`);
        },
        onResult: (payload) => {
          this.patchRoom({ runoutBoards: null, runout: null, runoutReveal: null });
          this.applyResult(payload);
        },
        onStreet: (payload) => {
          if (!payload?.equities) return;
          const current = this.state.room.runoutReveal;
          if (!current || current.handId !== payload.handId) return;
          this.patchRoom({ runoutReveal: { ...current, equities: payload.equities } });
        },
        onRunoutReveal: (payload) => {
          this.patchRoom({ runoutReveal: payload });
          this.log(`跑马亮牌：${payload.seats?.length ?? 0} 人，胜率已显示`, 'info');
        },
        onShowCards: (payload) => {
          const shown = { ...(this.state.room.shownCards ?? {}) };
          shown[payload.seat] = payload.cards;
          this.patchRoom({ shownCards: shown });
          if (payload.nickname) this.log(`${payload.nickname} 秀牌：${payload.cards.join(' ')}`, 'info');
        },
        onRunoutOffer: (payload) => {
          this.patchRoom({ runout: { ...payload, proposals: [] } });
          this.log(`跑马：最多可跑 ${payload.maxRuns} 次，等待所有人选择`, 'info');
        },
        onRunoutState: (payload) => {
          const current = this.state.room.runout;
          this.patchRoom({ runout: { ...(current ?? {}), ...payload } });
        },
        onRunoutAgreed: (payload) => {
          this.patchRoom({
            runout: null,
            runoutBoards: payload.runs > 1 ? { handId: payload.handId, runs: payload.runs, boards: [] } : null,
          });
          this.log(`跑马次数已确定：${payload.runs} 次${payload.timeout ? '（超时默认 1 次）' : ''}`, 'info');
        },
        onRunoutBoard: (payload) => {
          const current = this.state.room.runoutBoards;
          const boards = current?.handId === payload.handId ? [...current.boards] : [];
          const winners = current?.handId === payload.handId ? [...(current.winners ?? [])] : [];
          boards[payload.index] = payload.board;
          winners[payload.index] = payload.winners ?? [];
          this.patchRoom({
            runoutBoards: {
              handId: payload.handId,
              runs: payload.runs,
              boards,
              winners,
              baseLength: Number(payload.baseLength ?? current?.baseLength ?? 0),
            },
          });
        },
        onTableClosed: (payload) => this.handleTableClosed(payload),
        onTableKicked: (payload) => this.handleTableKicked(payload),
        onServerError: (payload) => {
          this.log(`服务端错误：${errorText(payload?.code, payload?.message)}`, 'error');
        },
      };
    }

    closeSocket() {
      this.socket?.close?.();
      this.socket = null;
      if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      this.pendingRequest = null;
    }

    /**
     * 重连后重新订阅房间，并主动拉一次快照补上断线期间漏掉的广播。
     * @param {string} tableId
     */
    async rejoinRoom(tableId) {
      if (this.state.offline || this.rejoining) return;
      if (!this.socket || typeof this.socket.request !== 'function') return;
      if (this.socket.connected === false) return;

      this.rejoining = true;
      try {
        const res = await this.socket.request('table:join', { tableId });
        if (!res?.ok) return;
        // 服务端可能已经把座位弄丢了（超过宽限期），ack 里会告诉我们有没有恢复
        if (res.restored) this.log(`已恢复座位 ${res.seat}`);
        const state = await this.socket.request('table:request_state', { tableId });
        if (state?.ok && state.snapshot) this.applySnapshot(state.snapshot);
        await this.chat.load();
      } catch {
        /* 重连期间的失败不打扰用户：下一次 onConnect 还会再试 */
      } finally {
        this.rejoining = false;
      }
    }
  };
}
