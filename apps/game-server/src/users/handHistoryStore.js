import { getDb } from './db.js';

/** 正常发牌节奏下每街结束时的公共牌张数 */
const BOARD_LEN = { PREFLOP: 0, FLOP: 3, TURN: 4, RIVER: 5 };
const STREET_ORDER = ['PREFLOP', 'FLOP', 'TURN', 'RIVER'];

/** JSON 解析失败时回退到兜底值，避免老数据里的坏 JSON 打挂接口 */
function parseJson(text, fallback) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * 按 actionLog.street 分组，算每街投入与累计投入，并给出该街结束时的公共牌切片。
 * all-in 一次性发满 5 张时，最后一条有动作的街按实际 board 长度切片。
 * 盲注/ante 不是动作，翻牌前要单独补上，否则底池会从 0 开始。
 * @param {Array<any>} actions
 * @param {string[]} board
 * @param {number} [blindBase] 翻牌前开局的盲注 + ante 总额
 */
function buildStreets(actions, board, blindBase = 0) {
  const seen = STREET_ORDER.filter((s) => actions.some((a) => a.street === s));
  if (!seen.length) seen.push('PREFLOP');
  /** @type {Record<string, any>} */
  const out = {};
  let cumPayout = 0;
  seen.forEach((street, i) => {
    let pot = actions.reduce(
      (n, a) => (a.street === street ? n + Number(a.pay ?? 0) : n),
      0,
    );
    if (street === 'PREFLOP') pot += Number(blindBase) || 0;
    cumPayout += pot;
    // 最后一条街可能是 all-in 跑马：board 已发满，按实际长度存。
    const len = i === seen.length - 1 ? board.length : Math.min(BOARD_LEN[street] ?? 0, board.length);
    out[street] = { board: board.slice(0, len), pot, cumPayout };
  });
  return out;
}

/**
 * 结算时把一手完整快照写入 hand_history（一手一行，主键幂等）。
 * 必须在 cleanupAfterHand 清空 t.handState 之前调用。
 * @param {any} t
 * @returns {number} 实际写入行数
 */
export function recordHandHistory(t) {
  const hand = t?.handState;
  if (!hand?.settled || !hand.result) return 0;
  const handId = String(hand.handId ?? '');
  if (!handId) return 0;

  const board = Array.isArray(hand.board) ? [...hand.board] : [];
  // actionLog 里 action 是 {type, amount}；amount 是请求额，pay 才是实际投入，回放用 pay。
  const actions = (Array.isArray(hand.actionLog) ? hand.actionLog : []).map((a) => ({
    street: a.street ?? 'PREFLOP',
    seat: a.seat,
    type: a.action?.type ?? a.action ?? '',
    amount: Number(a.pay ?? 0),
    isRaise: Boolean(a.isRaise),
  }));

  /** @type {Record<string, string[]>} */
  const holeCards = {};
  for (const s of hand.seats ?? []) {
    holeCards[String(s.seat)] = Array.isArray(s.holeCards) ? [...s.holeCards] : [];
  }
  const players = (hand.seats ?? []).map((s) => ({
    seat: s.seat,
    userId: s.userId ?? null,
    nickname: s.nickname ?? '',
    committed: Number(s.totalCommitted ?? 0),
    folded: Boolean(s.folded),
    allIn: Boolean(s.allIn),
  }));

  const result = hand.result ?? {};
  // 盲注和 ante 不在 actionLog 里，翻牌前底池要补上（每人都交 ante，只有两家交盲注）
  const blindBase =
    Number(hand.ante ?? 0) * (hand.seats?.length ?? 0) +
    Number(hand.smallBlind ?? 0) +
    Number(hand.bigBlind ?? 0);
  // recordHandResult 会把 t.handStats 置空；此时退到当前时间，与 player_hands.at 只差结算计算耗时。
  const playedAt = Number(t.handStats?.at ?? Date.now());

  const db = getDb();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO hand_history
       (hand_id, table_id, played_at, board, hole_cards, actions, streets, payouts, pots,
        revealed, players, runs, boards, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const tx = db.prepare('BEGIN');
  let written = 0;
  try {
    tx.run();
    const res = stmt.run(
      handId,
      String(t.tableId ?? ''),
      playedAt,
      JSON.stringify(board),
      JSON.stringify(holeCards),
      JSON.stringify(actions),
      JSON.stringify(buildStreets(actions, board, blindBase)),
      JSON.stringify(result.payouts ?? {}),
      JSON.stringify(result.pots ?? []),
      JSON.stringify(result.revealed ?? {}),
      JSON.stringify(players),
      result.runs ?? null,
      result.boards ? JSON.stringify(result.boards) : null,
      Date.now(),
    );
    written = Number(res.changes ?? 0);
    db.prepare('COMMIT').run();
  } catch (err) {
    try {
      db.prepare('ROLLBACK').run();
    } catch {
      /* 忽略 */
    }
    throw err;
  }
  return written;
}

/**
 * 我的手牌历史：从 player_hands 出发分页，LEFT JOIN 标记有无牌谱。
 * @param {string} userId
 * @param {{ limit?: number, offset?: number }} [options]
 */
export function listHandsForUser(userId, options = {}) {
  const id = String(userId ?? '');
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 20));
  const offset = Math.max(0, Number(options.offset) || 0);
  const db = getDb();
  const total = Number(
    db.prepare('SELECT COUNT(*) AS n FROM player_hands WHERE user_id = ?').get(id)?.n ?? 0,
  );
  const rows = db.prepare(
    `SELECT p.hand_id AS hand_id, p.table_id AS table_id, p.played_at AS played_at,
            p.net AS net, p.won AS won, p.category AS category, p.hole_cards AS hole_cards,
            CASE WHEN h.board IS NOT NULL AND h.board <> '' AND h.board <> '[]'
                 THEN 1 ELSE 0 END AS has_replay
     FROM player_hands p
     LEFT JOIN hand_history h ON h.hand_id = p.hand_id
     WHERE p.user_id = ?
     ORDER BY p.played_at DESC, p.hand_id DESC
     LIMIT ? OFFSET ?`,
  ).all(id, limit, offset);
  return {
    hands: rows.map((r) => ({
      handId: r.hand_id,
      tableId: r.table_id,
      playedAt: r.played_at,
      net: Number(r.net ?? 0),
      won: Number(r.won ?? 0),
      category: r.category ?? null,
      holeCards: r.hole_cards ?? null,
      hasReplay: Boolean(r.has_replay),
    })),
    total,
  };
}

/**
 * 手牌详情：先确认归属再读牌谱，读不到（老数据）返回 replayAvailable:false。
 * 底牌只保留查看者本人与已摊牌座位，其余一律置空——脱敏必须在服务端完成。
 * @param {string} handId
 * @param {string} userId
 */
export function handHistoryForUser(handId, userId) {
  const id = String(handId ?? '');
  const uid = String(userId ?? '');
  const db = getDb();
  // 先验证这手牌属于该用户：即便猜到 handId 也拿不到别人的牌谱。
  const owned = db.prepare(
    'SELECT 1 FROM player_hands WHERE hand_id = ? AND user_id = ?',
  ).get(id, uid);
  if (!owned) return null;

  const row = db.prepare('SELECT * FROM hand_history WHERE hand_id = ?').get(id);
  if (!row) return { replayAvailable: false };

  const players = parseJson(row.players, []);
  const revealed = parseJson(row.revealed, {});
  const allHole = parseJson(row.hole_cards, {});
  /** @type {Record<string, string[]>} */
  const holeCards = {};
  for (const [seat, cards] of Object.entries(allHole)) {
    const player = players.find((p) => String(p.seat) === String(seat));
    const isSelf = Boolean(player && String(player.userId) === uid);
    const isRevealed = Boolean(revealed[seat]);
    holeCards[seat] = (isSelf || isRevealed) && Array.isArray(cards) ? [...cards] : [];
  }

  return {
    replayAvailable: true,
    hand: {
      handId: row.hand_id,
      tableId: row.table_id,
      playedAt: row.played_at,
      board: parseJson(row.board, []),
      holeCards,
      actions: parseJson(row.actions, []),
      streets: parseJson(row.streets, {}),
      payouts: parseJson(row.payouts, {}),
      pots: parseJson(row.pots, []),
      revealed,
      players,
      runs: row.runs ?? null,
      boards: parseJson(row.boards, null),
    },
  };
}
