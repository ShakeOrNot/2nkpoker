/**
 * 状态层入口：把传输层（真 socket 或离线 mock）的事件收敛成一份 UI 可直接渲染的状态。
 *
 * 视图只做两件事：订阅 onChange(state) → 渲染；调用 action 方法 → 改状态。
 *
 * 按职责拆到同目录的模块，对外 API 保持不变：
 *   - store-core.js     state / 订阅 / 日志 / 启动 / 服务器配置
 *   - store-auth.js     登录、会话、续期、口令
 *   - store-admin.js    管理面板与战绩
 *   - store-socket.js   传输层连接与 socket 事件
 *   - store-snapshot.js 快照 / 行动请求 / 结算
 *   - store-room.js     牌局动作
 */

import { StoreCore } from './store-core.js';
import { authMixin } from './store-auth.js';
import { adminMixin } from './store-admin.js';
import { socketMixin } from './store-socket.js';
import { snapshotMixin } from './store-snapshot.js';
import { roomMixin } from './store-room.js';

export { actionText } from './store-core.js';
export { gameNamespaceUrl } from './core/config.js';
export { clock } from './core/format.js';

export class Store extends adminMixin(roomMixin(snapshotMixin(socketMixin(authMixin(StoreCore))))) {}
