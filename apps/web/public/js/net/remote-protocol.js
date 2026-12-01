/**
 * 协议适配层：把"另一种后端协议"翻译成我们前端认识的协议。
 *
 * 背景：43.135.53.83:3000 上的后端不是我们仓库里的 game-server，它用的是另一套
 * Socket.IO 协议（无鉴权、无 table:* / game:* 事件），实测到的协议如下：
 *
 *   客户端 → 服务端
 *     joinRoom    { roomId, playerName }
 *     playerReady { roomId }
 *     playerAction{ roomId, action, amount }      action: check | call | fold | raise
 *
 *   服务端 → 客户端
 *     playerList     [ { id, name, chips, seat, status, currentBet, hasActed, ready } ]
 *     myHand         [ '2♠', 'J♥' ]               只有本人拿到
 *     joinSuccess    { seat, name }
 *     joinFailed     '错误文案'
 *     gameState      { players, pot, currentTurn, currentBet, phase, communityCards,
 *                      started, dealerSeat, smallBlind, bigBlind, lastRaiseAmount }
 *     showdownResult { winners: [ { name, seat, amount } ], share }
 *     errorMsg       '错误文案'
 *
 * 本文件把这套协议双向翻译成我们前端的 table:join / table:sit / table:ready /
 * game:action 与 table:snapshot / game:action_request / game:result，
 * 于是 store.js 与所有视图一行都不用改。
 *
 * 具体翻译拆在 remote-protocol-actions.js / remote-protocol-events.js /
 * remote-protocol-snapshot.js，本文件只保留 socket 外壳与公开方法。
 */

import { loadSocketIoClient } from './socket.js';
import {
  requestRemote,
  joinRoomRemote,
  setReadyRemote,
  sendActionRemote,
} from './remote-protocol-actions.js';
import {
  userIdOfPlayer,
  boardOf,
  trackCommittedFor,
  legalActionsFor,
  publishSnapshotFor,
} from './remote-protocol-snapshot.js';
import {
  handlePlayerListFor,
  handleJoinSuccessFor,
  handleJoinFailedFor,
  handleMyHandFor,
  handleGameStateFor,
  handleShowdownFor,
} from './remote-protocol-events.js';
import { remoteHandId } from './remote-protocol-shared.js';

/**
 * @typedef {Object} RemoteAdapterOptions
 * @property {string} baseUrl      例如 http://43.135.53.83:3000
 * @property {string} roomId       房间号（他们的 roomId 可以是任意字符串）
 * @property {string} playerName   玩家名（他们没有账号体系）
 * @property {number} [maxSeats]   仅用于界面展示
 * @property {(ev: any) => void} [onLog] 调试日志
 */

export class RemoteProtocolSocket {
  /**
   * @param {RemoteAdapterOptions} options
   */
  constructor(options) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '');
    this.roomId = String(options.roomId ?? 'main');
    this.playerName = String(options.playerName ?? '玩家');
    this.maxSeats = options.maxSeats ?? 6;
    this.onLog = options.onLog ?? (() => {});

    /** @type {any} */
    this.handlers = {};
    /** @type {any} */
    this.socket = null;
    this.connected = false;

    /** 最近一次 gameState */
    this.gameState = null;
    /** 我的座位号 */
    this.mySeat = null;
    /** 我的底牌（我们的写法） */
    this.myHand = [];
    /** 上一手结算（用于 game:result） */
    this.lastResult = null;
    /** 房间配置（盲注来自对局状态） */
    this.config = { smallBlind: 10, bigBlind: 20, maxSeats: this.maxSeats };
    /** 是否已准备 */
    this.ready = false;
    /** 本手每个座位的累计投入（远端不提供，靠筹码变化推算，用于结算展示） */
    this.committed = {};
    /** 上一手的摊牌结果 */
    this.lastShownHandId = null;
  }

  /* ------------------------------------------------------------------ *
   * 与 GameSocket 一致的外壳
   * ------------------------------------------------------------------ */

  /**
   * @param {Record<string, Function>} handlers
   */
  setHandlers(handlers) {
    this.handlers = { ...this.handlers, ...handlers };
  }

  /**
   * @param {string} name
   * @param {any} payload
   */
  notify(name, payload) {
    const fn = this.handlers?.[name];
    if (typeof fn === 'function') {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[remote] handler ${name} 出错`, err);
      }
    }
  }

  /**
   * 建立连接（socket.io 客户端由 socket.js 懒加载，这里复用全局 io）
   * @param {{ wsBase?: string, token?: string }} [options]
   * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
   */
  async connect(options = {}) {
    let ioLib = globalThis.io;
    if (typeof ioLib !== 'function') {
      try {
        ioLib = await loadSocketIoClient();
      } catch (err) {
        return { ok: false, code: 'NETWORK', message: String(err?.message ?? 'socket.io 客户端加载失败') };
      }
    }
    if (typeof ioLib !== 'function') {
      return { ok: false, code: 'NETWORK', message: 'socket.io 客户端未加载（请检查网络或改用离线练习）' };
    }
    const url = options.wsBase ? String(options.wsBase).replace(/\/+$/, '') : this.baseUrl;
    this.onLog(`连接远端 ${url}（房间 ${this.roomId}）`);

    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      // 远端没有命名空间，也无需鉴权
      const socket = ioLib(url, {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: 10,
        reconnectionDelay: 800,
        timeout: 8000,
      });
      this.socket = socket;

      socket.on('connect', () => {
        this.connected = true;
        this.notify('onConnect', { userId: socket.id ?? '' });
        done({ ok: true });
      });
      socket.on('connect_error', (err) => {
        this.connected = false;
        const message = String(err?.message ?? '连接失败');
        this.onLog(`连接失败：${message}`);
        this.notify('onConnectError', { code: 'NETWORK', message });
        done({ ok: false, code: 'NETWORK', message });
      });
      socket.on('disconnect', (reason) => {
        this.connected = false;
        this.notify('onDisconnect', String(reason));
      });

      /* 远端事件 → 我们的状态与事件 */
      socket.on('playerList', (list) => this.handlePlayerList(list));
      socket.on('joinSuccess', (payload) => this.handleJoinSuccess(payload));
      socket.on('joinFailed', (message) => this.handleJoinFailed(message));
      socket.on('myHand', (cards) => this.handleMyHand(cards));
      socket.on('gameState', (state) => this.handleGameState(state));
      socket.on('showdownResult', (result) => this.handleShowdown(result));
      socket.on('errorMsg', (message) => this.notify('onServerError', { code: 'INVALID_ACTION', message: String(message) }));
    });
  }

  /**
   * @param {string} event
   * @param {any} payload
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<{ ok: boolean, code?: string, message?: string, [k: string]: any }>}
   */
  async request(event, payload, options = {}) {
    return requestRemote(this, event, payload, options);
  }

  close() {
    try {
      this.socket?.removeAllListeners?.();
      this.socket?.disconnect?.();
    } catch {
      /* 忽略 */
    }
    this.socket = null;
    this.connected = false;
  }

  disconnect() {
    this.close();
  }

  /* ------------------------------------------------------------------ *
   * 我们的请求 → 远端事件
   * ------------------------------------------------------------------ */

  /**
   * 加入房间（= 入座）。等 joinSuccess / joinFailed 回来再 resolve。
   * 重复调用是幂等的：已经在座就直接返回，避免远端报"名字被占用"。
   * @returns {Promise<{ ok: boolean, code?: string, message?: string, seat?: number }>}
   */
  joinRoom() {
    return joinRoomRemote(this);
  }

  /**
   * @param {boolean} ready
   * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
   */
  setReady(ready) {
    return setReadyRemote(this, ready);
  }

  /**
   * @param {{ type: string, amount?: number }} action
   * @param {any} payload
   * @returns {Promise<{ ok: boolean, code?: string, message?: string }>}
   */
  sendAction(action, payload) {
    return sendActionRemote(this, action, payload);
  }

  /* ------------------------------------------------------------------ *
   * 远端事件 → 我们的状态
   * ------------------------------------------------------------------ */

  /** 强制全下：筹码不够跟注时，他们的 raise 需要显式金额 */
  allInAmount() {
    const me = this.me();
    return (me?.currentBet ?? 0) + (me?.chips ?? 0);
  }

  /**
   * @returns {any}
   */
  me() {
    return this.gameState?.players?.find((p) => p.seat === this.mySeat) ?? null;
  }

  /**
   * @param {any} p
   * @returns {string}
   */
  userIdOf(p) {
    return userIdOfPlayer(p);
  }

  /**
   * @param {any[]} list
   */
  handlePlayerList(list) {
    handlePlayerListFor(this, list);
  }

  /**
   * @param {{ seat: number, name: string }} payload
   */
  handleJoinSuccess(payload) {
    handleJoinSuccessFor(this, payload);
  }

  /**
   * @param {string} message
   */
  handleJoinFailed(message) {
    handleJoinFailedFor(this, message);
  }

  /**
   * @param {string[]} cards
   */
  handleMyHand(cards) {
    handleMyHandFor(this, cards);
  }

  /**
   * @param {any} state
   */
  handleGameState(state) {
    handleGameStateFor(this, state);
  }

  /**
   * @param {{ winners?: Array<{name:string,seat:number,amount:number,cards?:string[]}>, share?: number }} payload
   */
  handleShowdown(payload) {
    handleShowdownFor(this, payload);
  }

  /* ------------------------------------------------------------------ *
   * 组装我们格式的快照
   * ------------------------------------------------------------------ */

  /**
   * @returns {string}
   */
  handId() {
    return remoteHandId(this);
  }

  /**
   * @returns {string[]} 我们的牌面写法
   */
  board() {
    return boardOf(this);
  }

  /**
   * @param {any} prev
   * @param {any} state
   */
  trackCommitted(prev, state) {
    trackCommittedFor(this, prev, state);
  }

  /**
   * @returns {string[]}
   */
  legalActions() {
    return legalActionsFor(this);
  }

  /**
   * 生成我们格式的 TableSnapshot 并推给 store
   */
  publishSnapshot() {
    publishSnapshotFor(this);
  }
}

/**
 * 兼容旧调用：不再按地址自动判断远端协议，统一由 store 的 ?proto=remote 显式开启。
 * @returns {boolean}
 */
export function needsRemoteAdapter() {
  return false;
}
