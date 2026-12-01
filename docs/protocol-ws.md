# 协议：WebSocket 与错误码

> 返回 [协议入口](protocol.md)

## 4. WebSocket（命名空间 `/game`）

### 4.1 客户端 → 服务端

| 事件 | 载荷 | ack 成功时额外返回 |
| :--- | :--- | :--- |
| `table:join` | `{ tableId }` | `seat`、`restored`（断线重连恢复原座位时） |
| `table:leave` | `{ tableId }` | —（只退订房间，不站起） |
| `table:sit` | `{ tableId, seat, buyIn }` | `seat`（`seat: -1` 表示任意空位；`buyIn` 必须是 1~50 个买入单位） |
| `table:rebuy` | `{ tableId, units }` | `{ ok, pending, amount, chips, applyAt? }`：手牌中提交时 `pending: true`、`applyAt: 'hand_end'` |
| `table:stand` | `{ tableId }` | — |
| `table:ready` | `{ tableId, ready }` | — |
| `table:request_state` | `{ tableId }` | `snapshot`（同时也会主动推一次 `table:snapshot`） |
| `game:action` | `{ tableId, handId, expectedVersion, action }` | — |
| `game:runout_propose` | `{ tableId, handId, runs }` | `{ ok: true }`；所有 all-in 玩家提议相同次数后开跑 |
| `game:show_cards` | `{ tableId, handId, cards? }` | `{ ok: true, queued? }`；进行中预约结算时秀，或结算后 5 秒内立即秀；cards 可只传 1~2 张 |

`action` 是一个判别联合（`apps/game-server/src/ws/validate.js`）：

```ts
type Action =
  | { type: 'fold' }
  | { type: 'check' }
  | { type: 'call' }
  | { type: 'bet'; amount: number }    // 本街"下注到"多少，不是增量
  | { type: 'raise'; amount: number }  // 本街"加注到"多少，不是增量
  | { type: 'all_in' };
```

约定：

- 所有事件都有 ack：成功 `{ ok: true, ... }`，失败 `{ ok: false, code, message? }`
- `table:join` 只订阅房间，**不占座**；占座是 `table:sit`
- `table:sit` 对**已经在座的人**就是换座：不用先离座，筹码不变、`ready` 重置
  - 手牌进行中不允许换座（`HAND_IN_PROGRESS`）；目标座位有人返回 `SEAT_TAKEN`
- `table:stand` **只离座、不退出房间**：人还留在房间里当旁观者（仍收快照），可以立刻重新 `table:sit`
  - 真正退订房间是 `table:leave`（前端"返回大厅"= 离桌：先 stand 再 leave）
  - 手牌进行中调用不会立刻删座：服务端把座位标成 `leaving`（本手结束后清掉），
    轮到你的话当场弃牌，ack 返回 `{ ok: true, pending: true }`
  - `table:stand` 也可以取消排队
- 断线后 30 秒内（`RECONNECT_GRACE_MS`）用同一 JWT 重新 `table:join` 会恢复原座位
- 入座时如果这手牌还没结束，服务端返回 `{ ok: false, code: 'HAND_IN_PROGRESS', queued: true, seat: null }` 并把你放进等待队列：
  - 排队者**会**加入房间，能手牌期间观战（拿不到任何人的手牌）
  - 本手结束自动补位上桌（`ready: false`），随后正常 `table:ready` 参局
  - 断线会被自动移出队列

### 4.2 服务端 → 客户端

**服务端事件**（含跑马协商）：

| 事件 | 载荷 | 发给谁 |
| :--- | :--- | :--- |
| `table:snapshot` | `TableSnapshot` | 房间内每个 socket，按各自座位裁剪手牌 |
| `hand:start` | `{ handId, buttonSeat, smallBlind, bigBlind }` | 房间 |
| `game:action_request` | `{ handId, seat, legalActions, deadline, version }` | **只发给当前行动者** |
| `game:action_applied` | `{ seat, action, handId, timeout? }` | 房间 |
| `game:street` | `{ handId, street, board }` | 房间（街道延迟结束、新公共牌发出时） |
| `game:runout_offer` | `{ handId, board, seats, maxRuns, deadline }` | 房间（跑马且牌没发完时） |
| `game:runout_state` | `{ handId, maxRuns, deadline, proposals }` | 房间（有人改了提议） |
| `game:runout_agreed` | `{ handId, runs, timeout? }` | 房间（已达成/超时） |
| `game:runout_reveal` | `{ handId, runs, seats, equities }` | 房间（次数确定后公开 all-in 底牌 + 当前胜率） |
| `game:runout_board` | `{ handId, index, runs, board, winners }` | 房间（多 board 逐个亮牌，默认每 3000ms 一个） |
| `game:show_cards` | `{ handId, seat, nickname, cards }` | 房间（有人主动秀牌/预约的牌在结算时亮出） |
| `game:result` | `{ handId, result, board, seats }` | 房间；`result.boards` 为跑马时的多个 board |
| `table:closed` | `{ tableId, by }` | 房间（管理员解散牌局时）；前端收到后回大厅 |
| `table:kicked` | `{ tableId, by }` | **只发给被踢的人**；前端收到后回大厅 |

要点：

- 翻牌/转牌/河牌没有独立事件时，街和公共牌只存在于 `table:snapshot.hand`（`street` + `board`）；`game:street` 是给动画的显式通知（没有监听也不影响）
- 服务端不会主动 emit `error`；失败一律走 ack 的 `code`
- 手牌只发本人：`hand.seats[].holeCards` 非本人座位恒为 `[]`
- `legalActions` 取值：`fold` / `check` / `call` / `bet` / `raise` / `all_in`

### 4.3 数据模型

```ts
type TableSnapshot = {
  tableId: string;
  version: number;        // 桌子版本，单调递增
  smallBlind: number;
  bigBlind: number;
  ante: number;           // 每手前注
  buttonSeat: number;
  maxSeats: number;
  seats: {                // 长度固定 = maxSeats，空位 userId 为 null
    seat: number;
    userId: string | null;
    nickname: string;
    chips: number;
    ready: boolean;
    connected: boolean;
    leaving: boolean;     // 手牌中点了离桌：本手结束后自动清座
    buyInTotal: number | null;  // 累计买入（筹码）
    pendingBuyIn: number;       // 手牌中提交、结算后补码的金额（0 表示没有）
  }[];
  hand: HandSnapshot | null;   // 没有进行中的手牌时为 null
};

type HandSnapshot = {
  handId: string;
  street: 'PREFLOP' | 'FLOP' | 'TURN' | 'RIVER' | 'SETTLED';
  board: string[];        // 公共牌，如 ["As","Td","7c"]
  buttonSeat: number;
  smallBlind: number;
  bigBlind: number;
  ante: number;
  pendingStreetAdvance: boolean; // 本街已结束、正在等 1 秒动画后再发下一条街
  seats: {
    seat: number;         // 只包含参与本手的座位，座位号可能不连续
    userId: string | null;
    nickname: string;
    chips: number;
    betThisStreet: number;   // 本街已下注，换街清零
    totalCommitted: number;  // 本手累计投入，从不重置
    folded: boolean;
    allIn: boolean;
    sittingOut: boolean;
    holeCards: string[];     // 只有本人能看到，其他人为 []
  }[];
  currentTurnSeat: number | null;
  currentBet: number;
  minRaise: number;
  pot: number;               // 本手总底池（含未收进池的下注）
  version: number;           // 手牌版本，game:action 的 expectedVersion 校验它
  settled: boolean;
  result: HandResult | null;
};

type HandResult = {
  pots: { amount: number; eligibleSeats: number[]; contributorSeats: number[] }[];   // 每层独立，不合并
  payouts: Record<number, number>;    // 座位号 -> 赢得筹码，只有赢家出现
  revealed: Record<number, string[]>; // 摊牌时亮出的手牌
  forcedWinnerSeat: number | null;    // 只剩一人时的强制赢家
};
```

## 5. 错误码

服务端产生的码（ack 里的 `code`）：

| 码 | 场景 | 前端文案（`core/constants.js`） |
| :--- | :--- | :--- |
| `AUTH_FAILED` | 握手 token 缺失/非法/过期；HTTP 鉴权失败 | 登录已失效，请重新登录 |
| `AUTH_EXPIRED` | access token 过期 | 登录已过期，请重新登录 |
| `AUTH_INVALID_CREDENTIALS` | 昵称不存在 / 口令不对（统一文案，不暴露区别） | 昵称或口令不对 |
| `AUTH_USER_EXISTS` | 注册时昵称已被占用 | 这个昵称已经被注册了 |
| `AUTH_WEAK_PASSWORD` | 口令不满足策略 / 新旧口令相同 | 口令太弱：至少 8 位，不能纯数字，也不能和昵称相同 |
| `AUTH_INVALID_NICKNAME` | 昵称不符合规则 | 昵称需 2~20 个字符，只能用字母/数字/下划线/中划线/中文 |
| `AUTH_LOCKED` | 失败次数过多被临时锁定（429） | 失败次数过多，账号已临时锁定，稍后再试 |
| `AUTH_REFRESH_INVALID` | 刷新令牌无效/过期/被轮换作废 | 登录已失效，请重新登录 |
| `AUTH_CREDENTIALS_CHANGED` | 口令已变更，旧 access token 失效 | 口令已变更，请重新登录 |
| `AUTH_DISABLED` | 账号被管理员禁用 | 账号已被禁用，请联系管理员 |
| `FORBIDDEN` | 普通账号调用了管理员接口 | 你没有权限做这个操作 |
| `USER_NOT_FOUND` | 管理员操作的目标账号不存在 | 没有这个账号 |
| `USER_NOT_IN_TABLE` | 踢的人不在该牌桌 | 该玩家不在这张桌上 |
| `CANNOT_MODIFY_SELF` | 管理员对自己执行改角色/禁用 | 不能修改自己的账号（改自己请用「改口令」） |
| `LAST_ADMIN` | 会消灭最后一个启用管理员的降权/禁用 | 至少要保留一个管理员 |
| `RATE_LIMITED` | 同 IP 失败过于频繁（429） | 操作太快了，稍等一下 |
| `INVALID_PAYLOAD` | zod 校验失败（字段缺失/越界） | 请求格式不对，请刷新页面重试 |
| `TABLE_NOT_FOUND` | 牌局不存在 | 牌局不存在，可能已被解散 |
| `TABLE_FULL` | 没有空座位 | 牌局已坐满，换个牌局试试 |
| `ALREADY_SEATED` | 已经坐在这张桌子（普通入座路径才会出现；已入座时 `table:sit` 被当作换座） | 你已经在这张牌局里了 |
| `SEAT_TAKEN` | 换座的目标座位已经有人 | 该座位已被占用 |
| `SEAT_INVALID` | 换座的目标座位号越界 | 座位号非法 |
| `ALREADY_IN_OTHER_TABLE` | 已坐在别的桌子 | 你已经在另一张桌子上了 |
| `NOT_SEATED` | 没坐下就发动作/准备 | 你还没有入座 |
| `HAND_IN_PROGRESS` | 手牌进行中不能入座/换座/准备；`queued: true` 表示已排队 | 牌局进行中，暂时不能入座或离座 |
| `INVALID_BUY_IN` | 买入不是 1~50 个买入单位（1 个 = 100BB） | 买入必须是整数个买入单位（1 个买入 = 100BB），最多 50 个 |
| `BUY_IN_LIMIT` | 累计买入超过 50 个单位 | 最多 50 个买入 |
| `HAND_NOT_ACTIVE` | 没有进行中的手牌 | 当前没有进行中的牌局 |
| `STATE_OUTDATED` | `expectedVersion` 与服务端不一致 | 牌局状态已更新，请重试 |
| `NOT_YOUR_TURN` | 不是当前行动者（引擎抛出） | 还没轮到你行动 |
| `INVALID_ACTION` | 动作类型/金额不合法（引擎抛出） | 这个操作现在不允许 |
| `INSUFFICIENT_CHIPS` | 筹码不足（引擎抛出） | 筹码不足 |
| `NETWORK` / `NOT_CONNECTED` | 前端本地码：ack 超时 / 未连接 | 连不上服务器 / 还没有连上服务器 |

说明：

- `INTERNAL_ERROR` 目前**服务端不下发**（前端文案保留）
- 引擎的 `ActionError` 直接当作 `code` 透传，message 可能为空
- 登录失败限流/锁定的参数见环境变量 `AUTH_MAX_ATTEMPTS` / `AUTH_LOCK_MS` / `AUTH_IP_MAX_ATTEMPTS`


---

[规则、动画与已知限制](protocol-rules.md)
