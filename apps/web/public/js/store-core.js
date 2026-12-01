/**
 * 状态层核心：state、订阅、日志、启动、服务器配置。
 *
 * 对外仍然只从 ./store.js 导入 Store；本文件由 store.js 组装，视图不要直接依赖。
 */

import { errorText } from './core/constants.js';
import { RoomChat } from './core/room-chat.js';
import {
  readStore,
  writeStore,
  resolveServerConfig,
  resolveProto,
  roomFromQuery,
  STORAGE_KEYS,
  TOKEN_REFRESH_MARGIN_MS,
} from './core/config.js';
import { toast } from './core/dom.js';
import * as api from './net/api.js';

/** @typedef {'login'|'lobby'|'waiting'|'table'|'admin'} Phase */

const MAX_LOG_LINES = 120;

/**
 * localStorage 里的登录态
 * @returns {{ token: string, refreshToken: string, userId: string, nickname: string, expiresAt: number, user: any }|null}
 */
function loadSession() {
  const raw = readStore(STORAGE_KEYS.session);
  if (!raw?.token) return null;
  return {
    token: String(raw.token),
    refreshToken: String(raw.refreshToken ?? ''),
    userId: String(raw.userId ?? ''),
    nickname: String(raw.nickname ?? ''),
    expiresAt: Number(raw.expiresAt ?? 0),
    /** 登录用户信息（含 role），刷新页面后靠它判断是不是管理员 */
    user: raw.user && typeof raw.user === 'object' ? raw.user : null,
  };
}

export class StoreCore {
  constructor() {
    const serverConfig = resolveServerConfig();
    api.setServerConfig(serverConfig);

    const session = loadSession();

    this.state = {
      /** @type {Phase} */
      phase: 'login',
      /** @type {{ token: string, userId: string, nickname: string, expiresAt: number }|null} */
      session,
      serverConfig,
      /** 登录页上的网络状态：unknown | ok | fail */
      serverStatus: 'unknown',
      /** access token 续期失败：顶部横幅提示，但当前页面保持不动 */
      authExpired: false,
      offline: readStore(STORAGE_KEYS.offline) === '1',
      /** 协议模式：'auto' | 'local'（本仓库 game-server） | 'remote'（另一种协议的后端） */
      proto: resolveProto(),
      layout: readStore(STORAGE_KEYS.layout) ?? 'auto',
      /** 连接状态 */
      connection: 'idle', // idle | connecting | online | offline
      /** 当前牌局 */
      room: {
        tableId: '',
        /** @type {any} */
        snapshot: null,
        /** @type {any} */
        actionRequest: null,
        /** @type {{ handId: string, result: any, board: string[], at: number }|null} */
        lastResult: null,
        /** 跑马协商：{ handId, maxRuns, deadline, proposals } */
        /** @type {any} */
        runout: null,
        /** 跑马多 board 逐个亮牌：{ handId, boards: string[][] } */
        /** @type {any} */
        runoutBoards: null,
        /** 跑马亮牌 + 实时胜率 */
        /** @type {any} */
        runoutReveal: null,
        /** 结算后主动秀牌：seat -> cards */
        /** @type {Record<number, string[]>} */
        shownCards: {},
        /** @type {Array<{ at: number, text: string, kind?: string }>} */
        log: [],
        /** @type {string|null} */
        notice: '',
        /** 手牌进行中点了"排队等待下一手"：等本手结束会自动入座 */
        queued: false,
        /** 手牌进行中点了"离桌"：本手结束、座位清掉后自动退房回大厅 */
        pendingLeave: false,
      },
      /** 我的手牌历史，用于结算后仍显示上一手底牌 */
      lastHoleCards: [],
      /** 是否正在等待服务端响应 */
      busy: false,
    };

    /** @type {Set<(s: any) => void>} */
    this.listeners = new Set();
    this.chat = new RoomChat(this);
    this.socket = null;
    /** @type {any} */
    this.pendingRequest = null;
    this.deadlineTimer = null;
    this.autoSitWanted = false;
    /** 重连后重新订阅房间是否正在进行（防止重复 join） */
    this.rejoining = false;
    /** access token 自动续期定时器 */
    this.refreshTimer = null;
  }

  /* ------------------------------------------------------------------ *
   * 订阅
   * ------------------------------------------------------------------ */

  /**
   * @param {(s: any) => void} fn
   * @returns {() => void} 取消订阅
   */
  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  onChange() {
    for (const fn of this.listeners) {
      try {
        fn(this.state);
      } catch (err) {
        console.error('[store] listener error', err);
      }
    }
  }

  /**
   * 统一把失败"喊出来"：顶部错误条 + toast。
   * 目的：绝不再出现"点了没反应又没有提示"。
   * @param {string} message
   * @param {{ code?: string, log?: boolean }} [options]
   */
  reportError(message, options = {}) {
    const text = String(message ?? '').trim() || errorText(options.code);
    try {
      const banner = typeof document !== 'undefined' ? document.getElementById('error-banner') : null;
      if (banner) {
        banner.textContent = text;
        banner.classList.add('visible');
        clearTimeout(this.bannerTimer);
        this.bannerTimer = setTimeout(() => banner.classList.remove('visible'), 8000);
      }
    } catch {
      /* 无 DOM 时忽略 */
    }
    toast(text, 'error');
    if (options.log !== false) this.log(text, 'error');
    return text;
  }

  /**
   * 局部更新并通知
   * @param {Partial<any>} patch
   */
  patch(patch) {
    Object.assign(this.state, patch);
    this.onChange();
  }

  /**
   * 更新 room 子树
   * @param {Partial<any>} patch
   */
  patchRoom(patch) {
    if (patch.tableId !== undefined && patch.tableId !== this.state.room.tableId) this.chat.reset(patch.tableId);
    this.state.room = { ...this.state.room, ...patch };
    this.onChange();
  }

  /* ------------------------------------------------------------------ *
   * 日志
   * ------------------------------------------------------------------ */

  /**
   * 往牌桌日志里加一条
   * @param {string} text
   * @param {string} [kind]
   */
  log(text, kind = 'info') {
    const line = { at: Date.now(), text, kind };
    const log = [...this.state.room.log, line].slice(-MAX_LOG_LINES);
    this.patchRoom({ log });
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */

  async boot() {
    // 先探测服务器，登录页据此给出提示
    this.pingServer();

    const room = roomFromQuery();
    if (room && this.state.session) {
      this.log(`检测到分享链接，准备加入牌局 ${room}`);
      this.state.room.tableId = room;
    }

    if (this.state.session) {
      if (this.isTokenExpired()) {
        this.logout('登录已过期，请重新登录');
      } else {
        this.patch({ phase: 'lobby' });
      }
    }
    this.onChange();
  }

  async pingServer() {
    if (this.state.offline) {
      this.patch({ serverStatus: 'ok' });
      return;
    }
    const ok = await api.ping();
    this.patch({ serverStatus: ok ? 'ok' : 'fail' });
  }

  /**
   * @returns {boolean}
   */
  isTokenExpired() {
    const s = this.state.session;
    if (!s?.token) return true;
    if (!s.expiresAt) return false;
    return Date.now() > s.expiresAt - TOKEN_REFRESH_MARGIN_MS;
  }

  /* ------------------------------------------------------------------ *
   * 登录 / 登出
   * ------------------------------------------------------------------ */

  /**
   * 切换离线练习模式
   * @param {boolean} on
   */
  setOffline(on) {
    writeStore(STORAGE_KEYS.offline, on ? '1' : '0');
    this.patch({ offline: Boolean(on), serverStatus: on ? 'ok' : 'unknown' });
    if (!on) this.pingServer();
  }

  /**
   * 退出离线练习：关掉离线开关 + 清登录态，回到登录页（默认连真实后端）。
   * 只 logout 是不够的 —— 离线开关会留在 localStorage 里，下次登录还是离线。
   * @param {string} [message]
   */
  exitOffline(message = '已退出离线练习') {
    this.setOffline(false);
    this.logout(message);
  }

  /**
   * @param {string} layout
   */
  setLayout(layout) {
    writeStore(STORAGE_KEYS.layout, layout);
    this.patch({ layout });
  }

  /**
   * 手动设置服务器地址
   * @param {string} apiBase
   * @param {string} wsBase
   */
  setServer(apiBase, wsBase) {
    const norm = (u) => String(u ?? '').trim().replace(/\/+$/, '');
    const apiBaseNorm = norm(apiBase);
    const wsBaseNorm = norm(wsBase || apiBase);
    if (!apiBaseNorm) return;
    const cfg = { apiBase: apiBaseNorm, wsBase: wsBaseNorm || apiBaseNorm, source: 'manual' };
    writeStore(STORAGE_KEYS.server, cfg);
    api.setServerConfig(cfg);
    this.patch({ serverConfig: cfg, serverStatus: 'unknown' });
    this.pingServer();
  }
}

/**
 * 动作中文名
 * @param {{ type?: string }|string} action
 * @returns {string}
 */
export function actionText(action) {
  const type = typeof action === 'string' ? action : action?.type;
  return (
    {
      fold: '弃牌',
      check: '过牌',
      call: '跟注',
      bet: '下注',
      raise: '加注',
      all_in: '全下',
    }[String(type)] ?? String(type)
  );
  
}
