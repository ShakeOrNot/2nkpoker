-- 账密系统 v1（SQLite）
-- 昵称即登录名：nickname 唯一（ASCII 大小写不敏感），同时作为牌桌显示名。

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  nickname       TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'user',
  token_version  INTEGER NOT NULL DEFAULT 0,
  disabled       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  last_login_at  INTEGER
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  expires_at    INTEGER NOT NULL,
  revoked_at    INTEGER,
  created_at    INTEGER NOT NULL,
  rotated_from  TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_refresh_expires ON refresh_tokens(expires_at);

CREATE TABLE IF NOT EXISTS audit_log (
  at       INTEGER NOT NULL,
  action   TEXT NOT NULL,
  user_id  TEXT,
  nickname TEXT,
  ip       TEXT,
  ua       TEXT,
  ok       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 每手牌里每个参与者的战绩（一行一手一人）
-- vpip = 翻牌前主动投钱（跟注/下注/加注/全下，盲注不算）
-- showdown = 这手进了摊牌（有亮牌）；won = 净赢筹码 > 0
CREATE TABLE IF NOT EXISTS player_hands (
  hand_id       TEXT NOT NULL,
  user_id       TEXT NOT NULL,
  table_id      TEXT NOT NULL,
  played_at     INTEGER NOT NULL,
  vpip          INTEGER NOT NULL DEFAULT 0,
  showdown      INTEGER NOT NULL DEFAULT 0,
  won           INTEGER NOT NULL DEFAULT 0,
  showdown_won  INTEGER NOT NULL DEFAULT 0,
  net           INTEGER NOT NULL DEFAULT 0,
  -- 摊牌时的最终牌型（ROYAL_FLUSH/…/HIGH_CARD），没摊牌为 NULL
  category      TEXT,
  -- 起手牌与跑马统计（v2）
  hole_cards       TEXT,
  hand_class       TEXT,
  category_weight  REAL,
  allin            INTEGER NOT NULL DEFAULT 0,
  pot              INTEGER,
  invested         INTEGER,
  equity_allin     REAL,
  expected_net     INTEGER,
  player_count     INTEGER,
  equity_preflop   REAL,
  PRIMARY KEY (hand_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_player_hands_user ON player_hands(user_id);
CREATE INDEX IF NOT EXISTS idx_player_hands_at ON player_hands(played_at);

-- 一手牌的完整快照（一手一行，用 hand_id 与 player_hands 关联）
-- 只在服务端持有全量底牌；详情接口负责按座位脱敏后再下发。
-- 用 CREATE TABLE IF NOT EXISTS，老库每次启动 exec(schema.sql) 会自动补表。
CREATE TABLE IF NOT EXISTS hand_history (
  hand_id     TEXT PRIMARY KEY,
  table_id    TEXT NOT NULL,
  played_at   INTEGER NOT NULL,
  board       TEXT,   -- JSON 数组：最终公共牌
  hole_cards  TEXT,   -- JSON { "<seat>": ["As","Kd"] }：全量起手牌
  actions     TEXT,   -- JSON [{street,seat,type,amount,isRaise}]：逐街动作
  streets     TEXT,   -- JSON { PREFLOP:{board,pot,cumPayout}, ... }：每街切片
  payouts     TEXT,   -- JSON：result.payouts
  pots        TEXT,   -- JSON：result.pots
  revealed    TEXT,   -- JSON：result.revealed
  players     TEXT,   -- JSON [{seat,userId,nickname,committed,folded,allIn}]
  runs        INTEGER, -- 多 board 跑马次数
  boards      TEXT,   -- JSON：多 board 跑马的 result.boards
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hand_history_played_at ON hand_history(played_at);
