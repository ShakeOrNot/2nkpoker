# 协议：规则、动画与已知限制

> 返回 [协议入口](protocol.md) · [WebSocket](protocol-ws.md)

## 6. 规则要点

- **金额一律整数**，`bet` / `raise` 的 `amount` 是"本街下注到的总额"，不是增量
- **版本号**：`game:action` 带上 `expectedVersion = hand.version`，不一致直接被拒（`STATE_OUTDATED`）
- **座位号不要求连续**：6 个固定座位里有人输光离座会留下空洞（例如只剩 0、2、4），引擎照常开局，按钮位顺时针顺延
- **座位号只发本人手牌**；服务端权威，客户端发的是意图不是结果
- **短 all-in**：加注幅度 < `minRaise` 时不重置别人的 `hasActedThisStreet`，但已下注不足的玩家仍需行动一次
- **超时**：`ACTION_TIMEOUT_MS`（默认 30s）到点自动 check/fold；掉线玩家、以及已经点了"本手结束后离桌"的玩家，在轮次上只等 100ms 就被代打
- **断线**：`RECONNECT_GRACE_MS`（默认 30s）内回来可以恢复；超时后不在局中就离座，在局中则保留座位到本手结束、`ready` 置 false 不再自动参与
- **连续开局**：一手结算后停 `SETTLE_HOLD_MS`（默认 5s，给前端放输赢横幅/秀牌）再尝试开下一手；期间有人离座/取消准备则自然不开；有人秀牌再额外延后 3s
- **盲注与前注**：固定 `10/20 ante 5`（前端只提供这一档）；ante 先于盲注缴纳、计入 `totalCommitted`/底池，但**不计入** `betThisStreet`；筹码不足 ante 时直接 all-in
- **买入**：1 个买入 = **100 个 BB**（默认 2000 筹码），每人每桌最多 **50 个买入**；买入金额必须是整数个买入单位。创建牌局不选买入，固定 1 个；等待室默认 1 个
- **补码（局内买入）**：`table:rebuy { tableId, units }`；两手之间立即生效；**手牌进行中**提交则记 `pendingBuyIn`，在该手结算后（`cleanupAfterHand`）补码，不能立刻改筹码
- **街道动画延迟**：本街结束到下一条街发牌之间停 `STREET_DELAY_MS`（默认 1200ms）；期间 `board` 不变、不发 `action_request`；延迟结束广播新快照并附带 `game:street` 事件
- **底池百分比**：前端在下注/跟注按钮上显示 `X%pot`（金额 ÷ 当前底池，四舍五入）
- **跑马多次**：所有人 all-in 且牌没发完时，服务端先发 `game:runout_offer` 协商；最多 `floor(剩余牌数 ÷ 还需公共牌数)` 次；所有 all-in 玩家提议同一个次数才执行，30 秒（`RUNOUT_TIMEOUT_MS`）没达成一致按 1 次。每个 board 独立按主池/边池结算，N 个 board 的派彩合计等于底池；统计仍算 1 手（牌型取第一个 board）；多 board 逐个亮牌，间隔 `RUNOUT_BOARD_MS`（默认 3000ms）；次数确定后公开所有 all-in 底牌并显示胜率（`runout_reveal`）；结算后 5 秒（`SHOW_CARDS_MS`）内本手参与者可主动秀牌；有人秀牌时下一手再延后 3 秒；手牌进行中点自己的牌可预约只秀一张或两张，结算时自动亮出

## 7. 动画时机（给前端/视觉）

| 事件 | 建议动画 |
| :--- | :--- |
| `hand:start` | 洗牌、发牌 |
| `table:snapshot` 里 `hand.handId` 首次出现 | 自己的两张手牌翻开 |
| `table:snapshot` 里 `board` 由 0→3 / 3→4 / 4→5 | 翻牌 / 转牌 / 河牌 |
| `game:action_applied` | 筹码飞向底池 |
| `game:result` | 亮牌、筹码飞向赢家、结算浮层 |

## 8. 引擎与共享库

`@2nkpoker/poker-engine`（纯函数，可单独测试）与 `@2nkpoker/shared`：

### 位置（`poker-engine/positions.js`）

- `Position`：BTN / SB / BB / UTG / HJ / CO
- `positionsFor(n)` → 位置名数组，n ∈ [2, 6]
- `positionOf(seat, buttonSeat, n)`
- `seatPositions(buttonSeat, n)` → Map<seat, position>
- `preflopOrder(buttonSeat, n, seatRing?)` → 座位号数组，翻前行动顺序
- `postflopOrder(buttonSeat, n, seatRing?)` → 座位号数组，翻后行动顺序
- `nextOccupiedSeat(seats, fromSeat)` → 顺时针下一个有人坐的座位（绕回最小座位）

> 座位号**不要求连续**。真实桌子是 6 个固定座位，有人输光离座/换座后座位号会留下空洞
> （例如只剩 0、2、4 三个人）。`startHand` 只要求座位号唯一，按钮位不在任何人身上时
> 会自动顺时针顺延；行动顺序类函数接受可选的 `seatRing`（有人坐的真实座位号数组），
> 不传时按连续的 `0..n-1` 计算，行为与旧版一致。

### 底池（`poker-engine/pot.js`）

- `buildPots(contributions)` → `Pot[]`，每层独立，**不合并**
  - `contributions`: `[{ seat, amount, folded }]`
  - `Pot`: `{ amount, eligibleSeats: number[], contributorSeats: number[] }`
  - `contributorSeats` 含**已弃牌**的出资者，用于孤池退款
- `totalPot(pots)`
- `awardPots(pots, handStrengthBySeat)`
  - 每层独立找 eligibleSeats 中牌力最高者
  - 多人并列 → 平分；余数给**座位号最小**的赢家
  - 某层 `eligibleSeats` 为空（没人有资格争）→ 按人头**退还给该层出资者**，不会凭空消失
  - 返回 `Map<seat, chips>`，只包含拿到筹码的座位（含退款）
  - 不变式：`sum(payouts) === totalPot(pots)`，随机对局测试里有断言

### 下注快捷（`poker-engine/betSizing.js`）

- `BetFraction`：`THIRD=1/3`、`HALF=0.5`、`TWO_THIRDS=2/3`、`FULL=1`、`ONE_POINT_TWO=1.2`
- `calcBetSize({ pot, fraction, currentBet, myBetThisStreet, chips, minRaise, bigBlind })`
  - 返回 `{ type: 'bet'|'raise', amount, capped, isAllIn, fraction }`
  - 无人下注 → `raise_to = round(fraction * pot)`，下限 bigBlind
  - 有人下注 → `raise_to = round(currentBet + fraction * (pot + 2 * toCall))`，下限 currentBet + minRaise

### 行动合法性（`poker-engine/actions.js`）

- `legalActions(state, seat)` → 类型数组
- `validateAction(state, seat, action)` → `{ pay, isRaise, isAllIn }` 或抛 `ActionError`
- `ActionError`：`NOT_YOUR_TURN` / `INVALID_ACTION` / `INSUFFICIENT_CHIPS` / `HAND_NOT_ACTIVE` / `SEAT_INVALID`

### 格式化（`shared/format.js`）

- `potPercent(amount, pot)` → `"50%"`、`"120%"`
- `formatChips(n)` → `"1.2k"`、`"1.5m"`
- `formatDuration(ms)` → `"30s"`、`"1m"`

### HandState 字段分工

| 字段 | 含义 | 何时重置 |
| :--- | :--- | :--- |
| `betThisStreet` | 本街已下注 | **换街时** 清零 |
| `totalCommitted` | 本手累计投入 | 从不重置，摊牌后用于 `buildPots` |
| `chips` | 剩余筹码 | 递减 |
| `hasActedThisStreet` | 本街是否已行动 | 换街或**合法加注**时重置 |

## 9. 已知限制（尚未实现，别照着写前端）

| 限制 | 影响 | 位置 |
| :--- | :--- | :--- |
| 没有 Redis 持久化 | 服务重启后牌局/筹码全部丢失（纯内存） | `state/tableManager.js` |
| 没有限流 | `RATE_LIMITED` 只是预留码 | — |
| 前端复制了一份引擎逻辑 | `apps/web/public/js/core/logic.js` 与 `poker-engine` 各自演进，存在漂移风险 | `core/logic.js` |

### 头像协议

PATCH /auth/me/avatar 需要 Bearer access token，请求 { "avatarId": "fox" }。仅接受 lion、fox、cat、owl、panda、robot；非法请求返回 400。成功返回 { ok: true, user }，其中 user.avatarId 随登录、续期与 /auth/me 返回。旧账号通过 SQLite 增量迁移获得默认 lion。座位公开快照增加 avatarId，保存头像时向已入座的房间广播更新，不修改手牌版本和筹码。

### 房间聊天协议

- chat:send 请求 { tableId, text, clientId }，text 去除首尾空白后为 1–280 字（JS UTF-16 长度），clientId 为 8–80 位字母数字、下划线或中划线。消息只接收这些字段；昵称、用户和头像由服务端生成。
- chat:message 广播 { id, clientId, tableId, userId, nickname, avatarId, text, at }；发送 ack 返回 { ok: true, message }。客户端按服务端 id 去重；未确认重试复用 clientId，服务端对最近80条中的重试返回原消息，不重复广播。
- chat:history 请求 { tableId }，返回 { ok: true, messages }。只有当前 Socket.IO 房间成员、有效且未禁用的账号可读写；密码版本变化后拒绝旧连接。每账号发送间隔至少800ms。
- 每房间内存保留最近80条，重连/刷新可重新拉取，服务器重启或房间销毁后清除。离开房间后失去读写权限；消息不跨房广播。
- 离线练习仅显示本机发送的消息，并在界面明确标记；远端适配协议暂不支持聊天。

### 表情包协议

- 内置表情ID：nice、bravo、allin、again、steady、gg。
- chat:send 除文字格式外，支持 { tableId, stickerId, clientId }，两种消息内容互斥；沿用账号限频和重试去重。自定义表情必须属于发送账号。
- chat:message / chat:history 的表情消息包含 text: "" 与 sticker: { id, name?, url }；客户端只根据白名单内置ID或UUID构建资源地址，不采用任意外链。
- GET /auth/me/stickers：Bearer登录账号自己的表情列表。POST /auth/me/stickers：{ name, dataUrl }，名称1–24字，PNG编码后≤256KiB，每账号最多12张，按账号和图片摘要去重。图片保存到SQLite，刷新和服务器重启后保留。
- 客户端接受PNG/JPEG/WebP原图≤5MiB、≤16777216像素，最长边缩到256，再转静态PNG上传；服务端独立检查PNG签名、块CRC、最大512×512、有界解压及扫描行结构，只保存必要块。拒绝SVG/HTML、GIF及任意外链。
- GET /auth/stickers/assets/:uuid 提供已校验PNG，资源ID不可预测，消息接收者可直接加载；响应带image/png与nosniff。资源加载失败时显示文字回退。
- 离线模式按账号保存在本机，并明确标记不能跨客户端发送；在线模式通过真实上传接口分享。

