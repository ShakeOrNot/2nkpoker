# 协议与接口约定

> 本文件以**当前代码**为准，不是目标设计。改协议时请同步改这里。
> 源码位置：`apps/game-server/src`、`packages/poker-engine/src`、`apps/web/public/js/net`。

## 1. 进程与端口

| 服务 | 默认端口 | 入口 | 作用 |
| :--- | :--- | :--- | :--- |
| game-server | 3001 | `apps/game-server/src/server.js` | Fastify HTTP + Socket.IO `/game` 命名空间 |
| web（开发服务器） | 8080 | `apps/web/dev-server.mjs` | 静态站 + 反向代理 |

一条命令同时起两个进程：`node start.mjs`（或双击 `启动.cmd`）。端口来自仓库根 `.env` 的 `PORT` / `WEB_PORT`，可用 `--game-port` / `--port` 覆盖。

`apps/web/dev-server.mjs` 会把 `/api/*`、`/socket.io/*`、`/tables*`、`/auth/*`、`/dev/*`、`/health`、`/ready` 代理到后端，所以浏览器里前后端同源，不需要 CORS。

> 上公网时后端一般放在 Nginx/Caddy 后面，此时要在 `.env` 里设 `TRUST_PROXY=1`（或 `loopback`），否则 Fastify 只看到代理的 IP：登录限流会把所有用户算成同一个 IP，审计日志里的 IP 也没意义。

## 2. 鉴权

### 2.1 账号口令

- **昵称即登录名**：注册时昵称唯一（ASCII 大小写不敏感），2~20 个字符，只能用字母/数字/`_`/`-`/`.`/`@`/中文（支持 `zgz@2nkpoker.com` 这种邮箱式登录名）
- 口令用 `scrypt`（N=2^15, r=8, p=1，随机 16B salt）哈希后存 SQLite，**不存明文**
- 用户库：`var/2nkpoker.db`（`AUTH_DB_PATH` 可改，`var/` 已被 gitignore）
- 口令策略：≥8 位、≤72 位、不能纯数字、不能和昵称相同
- 失败限制：同账号 5 次失败锁 5 分钟；同 IP 5 分钟内最多 20 次失败（内存实现，单进程）
- 账号被禁用时登录返回 `AUTH_DISABLED`

### 2.2 令牌

- access token：JWT HS256，**15 分钟**，payload `{ sub, nickname, role, tv, iss, aud, exp }`
  - `sub` = 用户 id（uuid）；`tv` = 账号 token_version（改密/重置后 +1，旧令牌立即失效）
- refresh token：32 字节随机串，DB 只存 sha256，**7 天**；每次刷新轮换，**旧令牌用过再来直接撤销该账号全部刷新令牌**（盗用检测）
- 传输：Socket.IO 握手用 `handshake.auth.token`（access token）；HTTP 鉴权接口用 `Authorization: Bearer <access>`
- 校验：`auth/jwt.js`（签名/签发方/受众/过期）；`/auth/me` 与 `/auth/refresh` 额外校验 `tv` 与禁用状态
- 改密/管理员重置：`token_version + 1` + 撤销全部刷新令牌 → 其它设备需重新登录
- 开发环境：`POST /dev/token` 仍可用（`NODE_ENV=production` 或 `ALLOW_DEV_TOKEN=0` 时关闭），签"无名令牌"给脚本/联调用
- 校验失败：连接被拒绝，客户端收到 `connect_error.message === "AUTH_FAILED"`

### 2.3 管理员接口

管理员身份只存在数据库 `users.role` 里，没有"注册即管理员"的入口；提权用运维脚本
`node apps/game-server/scripts/reset-password.mjs --make-admin <昵称>`（降回普通账号用 `--make-user`）。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/auth/admin/users?q=&limit=&offset=` | 账号列表：昵称模糊搜索（`q` ≤40 字符）、`limit` 1~200（默认 50）、`offset` ≥0 → `{ ok, total, users }` |
| PATCH | `/auth/admin/users/:id` | `{ role?: 'user'|'admin', disabled?: boolean }`（至少一项）→ `{ ok, user }` |
| POST | `/auth/admin/reset-password` | `{ nickname, newPassword }` → `{ ok: true }` |
| GET | `/auth/admin/audit?limit=` | 审计日志（`limit` 1~200，默认 50，按时间倒序）→ `{ ok, entries }` |
| GET | `/auth/admin/tables` | 所有牌桌 + 座位详情 → `{ ok, tables: [{ tableId, smallBlind, bigBlind, maxSeats, createdAt, hasHand, seats: [{ seat, userId, nickname, chips, ready, connected, leaving }] }] }` |
| POST | `/auth/admin/tables/:tableId/close` | 强制解散牌局：通知房间 `table:closed` → 清掉桌子 → `{ ok, tableId }` |
| POST | `/auth/admin/tables/:tableId/kick` | `{ userId }` 踢人：清座位 → 通知本人 `table:kicked` → `{ ok, tableId, seat }`；手牌进行中返回 409 `HAND_IN_PROGRESS` |
| GET | `/auth/admin/stats?q=&limit=&offset=` | 全站战绩（每个账号一行）→ `{ ok, total, stats: [{ userId, nickname, role, hands, vpipHands, wins, showdowns, showdownWins, net, lastPlayedAt, vpipRate, winRate, showdownRate, showdownWinRate }] }` |

规则：

- 这些接口都要 `Authorization: Bearer <access>` 且 `role=admin`，否则 403 `FORBIDDEN`（并写一条 `admin-denied` 审计）
- 不能修改自己（400 `CANNOT_MODIFY_SELF`，改自己请走 `/auth/change-password`）
- 不能把最后一个启用的管理员降权/禁用（400 `LAST_ADMIN`）
- 改角色 / 禁用 / 重置口令都会 `token_version + 1` 并撤销该账号全部 refresh token，目标需要重新登录
- 被禁用账号的旧 access 调 `/auth/me` 返回 403 `AUTH_DISABLED`
- 牌桌管理：解散会清除计时器并删桌；踢人要求当前没有进行中的手牌（避免牌局卡死），目标不在桌上返回 404 `USER_NOT_IN_TABLE`
- 审计条目字段：`{ at: number（毫秒）, action, nickname, ip, ok: boolean }`；`action` 目前有 `register` `login` `login-failed` `refresh` `logout` `change-password` `admin-reset` `admin-update` `admin-denied` `admin-close-table` `admin-kick`
- 前端入口：每个玩家在大厅右上角「我的战绩」里看自己的数据；管理员在「管理 → 统计」里看全站
- 管理面板（仅 `user.role === 'admin'` 可见，视图 `views/admin.js`）分「账号 / 牌桌 / 统计 / 审计日志」四个页签

**战绩口径**（`player_hands` 表，每手每参与者一行，结算时写入）：

| 指标 | 定义 |
| :--- | :--- |
| `hands` | 参与的手牌数 |
| `vpipRate` 入池率 | 翻牌前**主动投钱**（call/bet/raise/all_in）的手数 / 总手数；盲注、过牌、弃牌不算 |
| `winRate` 胜率 | 本手净赢筹码 > 0 的手数 / 总手数 |
| `showdownRate` 摊牌率 | 本手有亮牌（`result.revealed` 里有该座位）的手数 / 总手数 |
| `showdownWinRate` 摊牌胜率 | 亮牌且净赢的手数 / 亮牌手数 |
| `net` | 累计净筹码（payouts − totalCommitted，含亏损） |
| `profit` | 累计盈利：只累加净赢的手（`net > 0` 的部分），不扣亏损；成就「筹码巨鳄」用它 |

`/auth/me/stats` 额外返回：

- `categories`：摊牌亮出的最终牌型计数（`ROYAL_FLUSH` / `STRAIGHT_FLUSH` / … / `HIGH_CARD`，未摊牌不计）
- `achievements`：`{ series, handTypes }`，每条含 `name`、`value`、`level`(0~6)、`levelName`(`I`~`VI`)、`next`、`levels`
  - series：牌海行者（手数）、常胜将军（胜场）、筹码巨鳄（累计净赢），阈值 1/10/100/1k/10k/100k（盈利 1k/5k/20k/100k/500k/2M）
  - handTypes：10 种牌型，每种按 1/10/100/1k/10k/100k 计等级
- `luck`：`{ lucky, unlucky, runoutCount, minSample }`，三项指标各取一个最大/最小：
  - **跑马收益偏移**（`allin=1` 且摊牌）：`Δ = 实际净收益 − 期望净收益`；期望 = all-in 那一刻的 equity × 总池 − 投入（equity 用剩余公共牌枚举/模拟）
  - **起手牌胜率偏差**：按 169 类聚合，期望按该手**实际入局人数**取 169hands 的 vs (N-1) 个对手数据（2~8 人）；`Z = (实际胜率 − 期望胜率) / sqrt(p(1-p)/n)`；`n ≥ 10`
  - **牌力质量偏差**：权重 `w_i = 1 − log10(P(最终牌型 ≥ i))`（高牌=1、皇家≈5.49）；`Z = (样本均值 − μ_h) / (σ_h/√n)`，μ/σ 由 169 类模拟得到；`n ≥ 10`
  - 数据源：169 类翻前 equity 来自 [169hands.com](https://169hands.com/169hands-equity.csv)（vs 1 对手精确枚举，vs 2~8 对手蒙特卡洛）；`hand-odds.json` 由 `scripts/build-hand-odds.mjs` 生成
  - 限制：期望收益按总池平分估算（未拆边池）；历史手牌没有底牌，只有上线后的手牌进入这几项统计

### 2.4 手牌历史与回放（`hand_history` 表）

一手一行，结算时在 `recordHandResult()` 之后写入，通过 `hand_id` 与 `player_hands` 关联。列表从 `player_hands` 出发（只含本人参与的手），详情再校验归属。

| 字段 | 说明 |
| :--- | :--- |
| `board` | 公共牌，JSON 数组；翻前就收手时可能是 `[]` |
| `hole_cards` | 全量底牌 `{ "<seat>": ["As","Kd"] }`，**服务端脱敏后下发** |
| `actions` | `[{ street: 'PREFLOP'\|'FLOP'\|'TURN'\|'RIVER', seat, type, amount, isRaise }]` |
| `streets` | `{ PREFLOP: { board, pot, cumPayout }, ... }` 逐街快照 |
| `payouts` / `pots` | 派彩与底池结构 |
| `revealed` | 摊牌亮牌的座位 |
| `players` | `[{ seat, userId, nickname, committed, folded, allIn }]` |
| `runs` / `boards` | 多 board 跑马次数与各板公共牌（首版回放展示第一块） |

脱敏规则：详情接口只返回**查看者本人**和 `revealed` 里有值的座位的底牌，其余一律 `[]`，前端画牌背。弃牌者的底牌永远不下发。

## 3. HTTP 接口

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET | `/health` | `{ ok: true, service: 'game-server' }` |
| GET | `/ready` | `{ ok: true }` |
| POST | `/auth/register` | `{ nickname, password }` → 会话（见下） |
| POST | `/auth/login` | `{ nickname, password }` → 会话 |
| POST | `/auth/refresh` | `{ refreshToken }` → 新的一对令牌（旧 refresh 作废） |
| POST | `/auth/logout` | `{ refreshToken }` → `{ ok: true }` |
| GET | `/auth/me` | `Authorization: Bearer <access>` → `{ ok, user }` |
| GET | `/auth/me/stats` | `Authorization: Bearer <access>` → `{ ok, stats }`（自己的历史战绩，见 2.3） |
| GET | `/auth/me/hands?limit=&offset=` | `Authorization: Bearer <access>` → `{ ok, total, hands: [{ handId, tableId, playedAt, net, won, category, holeCards, hasReplay }] }`（自己的手牌历史，倒序，`limit` 1~200 默认 20） |
| GET | `/auth/hands/:handId` | `Authorization: Bearer <access>` → `{ ok, replayAvailable, hand }`；不是参与者 404 `NOT_FOUND`；升级前的老手牌 `replayAvailable:false`（见 2.4） |
| POST | `/auth/change-password` | `{ oldPassword, newPassword }`（需 Bearer）→ 新会话 |
| POST | `/auth/admin/reset-password` | `{ nickname, newPassword }`（需 Bearer + `role=admin`）→ `{ ok: true }` |
| GET | `/auth/admin/users` | 管理员账号列表，见 2.3 |
| PATCH | `/auth/admin/users/:id` | 管理员改角色/禁用，见 2.3 |
| GET | `/auth/admin/audit` | 审计日志，见 2.3 |
| GET | `/auth/admin/tables` | 管理员牌桌列表（含座位），见 2.3 |
| POST | `/auth/admin/tables/:tableId/close` | 管理员解散牌局，见 2.3 |
| POST | `/auth/admin/tables/:tableId/kick` | 管理员踢人，见 2.3 |
| GET | `/auth/admin/stats` | 全站战绩（含入池率/胜率/摊牌率/摊牌胜率），见 2.3 |
| GET | `/tables` | `{ tables: TableSummary[] }`，新建的在前；空桌不列出（`POST /tables` 显式创建过的除外） |
| GET | `/tables/:tableId` | `{ ok: true, table: TableSummary }`；不存在时 404 + `{ ok: false, code: 'TABLE_NOT_FOUND' }` |
| POST | `/tables` | 创建/取回牌局，见下 |
| POST | `/dev/token` | 仅开发环境：`{ userId?, nickname? }` → `{ ok, token, userId, nickname }` |

会话响应（register/login/refresh/change-password 成功时）：

```ts
{
  ok: true,
  accessToken: string,      // JWT，15 分钟
  refreshToken: string,     // 7 天，轮换使用
  expiresAt: number,        // access 过期时间（毫秒）
  user: { id: string, nickname: string, role: 'user'|'admin', createdAt: number, lastLoginAt: number|null }
}
```

失败统一 `{ ok: false, code, message?, retryAfterMs? }`，HTTP 状态：400 参数/弱口令、401 凭据错误/令牌失效、403 禁用、409 昵称已存在、429 锁定/限流。

`POST /tables` 请求体：

```json
{ "tableId": "abc123", "maxSeats": 6, "smallBlind": 10, "bigBlind": 20 }
```

- `tableId`：2~32 位 `[A-Za-z0-9_-]`，必填
- `maxSeats`：2~6（默认 6）
- 盲注：正整数（默认 10 / 20）
- 已存在时**直接返回现有牌局，不更新配置**；参数非法返回 400 + `INVALID_PAYLOAD`

```ts
type TableSummary = {
  tableId: string;
  players: number;      // 已入座人数
  maxSeats: number;
  hasHand: boolean;     // 是否有进行中的手牌
  smallBlind: number;
  bigBlind: number;
  ante: number;
  createdAt: number;    // 毫秒时间戳
};
```


---

继续阅读：[WebSocket 与错误码](protocol-ws.md) · [规则、动画与已知限制](protocol-rules.md)
