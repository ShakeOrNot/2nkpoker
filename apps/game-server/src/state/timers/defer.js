/**
 * 跨模块调用槽位。
 * 牌局流程天生互相回调：行动超时要结算、结算要排下一手、
 * 下一手要广播行动请求、街道推进又要回到行动/结算。
 * 直接互相 import 会成环，所以这里留几个槽位：
 * 各模块加载时把自己的函数挂上来，调用方只从 defer 取，实际调用都发生在运行时。
 * 新增跨模块调用请加到这里，别让文件之间互相 import。
 */
export const defer = {
  /** 广播"这手牌开始"（action.js 注册） */
  /** @type {((nsp: any, t: any) => void) | null} */
  broadcastHandStart: null,
  /** 广播"该谁行动"并启动超时（action.js 注册） */
  /** @type {((nsp: any, t: any) => void) | null} */
  broadcastActionRequest: null,
  /** 延迟推进下一条街（street.js 注册） */
  /** @type {((nsp: any, t: any) => void) | null} */
  scheduleStreetAdvance: null,
  /** all-in 跑马协商（runout.js 注册） */
  /** @type {((nsp: any, t: any) => boolean) | null} */
  maybeOfferRunout: null,
};
