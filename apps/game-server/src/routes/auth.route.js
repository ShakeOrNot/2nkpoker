import { z } from 'zod';
import { updateAvatar } from '../users/userStore.js';
import { findUserTable } from '../state/tableManager.js';
import { getGameNamespace } from '../ws/game.namespace.js';
import { broadcastTable } from '../ws/handlers/table.sit.js';
import {
  findByNickname,
  findById,
  isValidNickname,
  createUser,
  touchLogin,
  updatePassword,
  toPublicUser,
  listUsers,
  countUsers,
  countAdmins,
  setRole,
  setDisabled,
  bumpTokenVersion,
} from '../users/userStore.js';
import { listUserStats, statsForUser } from '../users/statsStore.js';
import { handHistoryForUser, listHandsForUser } from '../users/handHistoryStore.js';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../auth/password.js';
import { ACCESS_TTL_MS, signAccessToken } from '../auth/jwt.js';
import { clientIp, requireAdmin, requireUser } from '../auth/adminGuard.js';
import {
  consumeRefreshToken,
  createRefreshToken,
  revokeAllForUser,
  revokeRefreshToken,
} from '../auth/session.js';
import {
  checkLoginAllowed,
  clearLoginFailures,
  recordLoginFailure,
} from '../auth/ratelimit.js';
import { writeAudit, listAudit } from '../auth/audit.js';

/**
 * 用于"用户不存在"时的等时校验，避免通过响应时间枚举账号。
 * 生成方式：hashPassword('dummy-password-for-timing')；参数与线上一致。
 */
const DUMMY_HASH =
  'scrypt$32768$8$1$a8PQl48FQRWh2tMnc9rssw==$I3IdaRuMbhOSuGQwEQ0h5/bF7fJdYcl0SJa3xwdqIA6CD9NoweGvNbAM9hUnBtgmOp0ZKUvFJgX60K9lIucjmg==';

const CredentialsSchema = z.object({
  nickname: z.string().min(1).max(40),
  password: z.string().min(1).max(200),
});

const RefreshSchema = z.object({
  refreshToken: z.string().min(10).max(500),
});

const ChangePasswordSchema = z.object({
  oldPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

const AdminResetSchema = z.object({
  nickname: z.string().min(1).max(40),
  newPassword: z.string().min(1).max(200),
});

const AdminUsersQuerySchema = z.object({
  q: z.string().max(40).optional().default(''),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** 手牌历史分页参数（不信任前端传值，仿 AdminUsersQuerySchema） */
const HandsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const AdminUserPatchSchema = z
  .object({
    role: z.enum(['user', 'admin']).optional(),
    disabled: z.boolean().optional(),
  })
  .refine((v) => v.role !== undefined || v.disabled !== undefined, { message: '要指定 role 或 disabled' });

/**
 * @param {any} user 数据库行
 */
function issueSession(user) {
  const accessToken = signAccessToken({
    id: user.id,
    nickname: user.nickname,
    role: user.role,
    tokenVersion: user.token_version,
  });
  const refresh = createRefreshToken(user.id);
  return {
    ok: true,
    accessToken,
    refreshToken: refresh.token,
    expiresAt: Date.now() + ACCESS_TTL_MS,
    user: toPublicUser(user),
  };
}

/**
 * 管理员看到的账号字段（比公开字段多 disabled / tokenVersion）
 * @param {any} row
 */
function toAdminUser(row) {
  return { ...toPublicUser(row), disabled: Boolean(row.disabled), tokenVersion: row.token_version };
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAuthRoutes(app) {
  app.patch('/auth/me/avatar', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;
    const parsed = z.object({ avatarId: z.enum(['lion', 'fox', 'cat', 'owl', 'panda', 'robot']) }).strict().safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, code: 'INVALID_PAYLOAD', message: '请选择内置头像' });
    const updated = updateAvatar(user.id, parsed.data.avatarId);
    const table = findUserTable(user.id);
    if (table) {
      const seat = table.seats.get(table.userToSeat.get(user.id));
      if (seat) seat.avatarId = parsed.data.avatarId;
      table.version++;
      const nsp = getGameNamespace();
      if (nsp) broadcastTable(nsp, table);
    }
    return { ok: true, user: toPublicUser(updated) };
  });
  /* ---------------- 注册 ---------------- */
  app.post('/auth/register', async (req, reply) => {
    const parsed = CredentialsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '昵称和口令都要填' };
    }
    const nickname = String(parsed.data.nickname).trim();
    const password = String(parsed.data.password);

    if (!isValidNickname(nickname)) {
      reply.code(400);
      return { ok: false, code: 'AUTH_INVALID_NICKNAME', message: '昵称需 2~20 个字符，只能用字母/数字/下划线/中划线/点/@/中文' };
    }
    const policy = checkPasswordPolicy(password, nickname);
    if (!policy.ok) {
      reply.code(400);
      return { ok: false, code: 'AUTH_WEAK_PASSWORD', message: policy.reason };
    }
    if (findByNickname(nickname)) {
      reply.code(409);
      writeAudit({ action: 'register', nickname, ip: clientIp(req), ua: req.headers['user-agent'], ok: false });
      return { ok: false, code: 'AUTH_USER_EXISTS', message: '这个昵称已经被注册了' };
    }

    const passwordHash = await hashPassword(password);
    let user;
    try {
      user = createUser({ nickname, passwordHash });
    } catch {
      // 并发注册撞唯一约束
      reply.code(409);
      return { ok: false, code: 'AUTH_USER_EXISTS', message: '这个昵称已经被注册了' };
    }
    touchLogin(user.id);
    writeAudit({ action: 'register', userId: user.id, nickname, ip: clientIp(req), ua: req.headers['user-agent'], ok: true });
    reply.code(201);
    return issueSession({ ...user, last_login_at: Date.now() });
  });

  /* ---------------- 登录 ---------------- */
  app.post('/auth/login', async (req, reply) => {
    const parsed = CredentialsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '昵称和口令都要填' };
    }
    const nickname = String(parsed.data.nickname).trim();
    const password = String(parsed.data.password);
    const ip = clientIp(req);

    const gate = checkLoginAllowed({ nickname, ip });
    if (!gate.ok) {
      reply.code(429);
      return {
        ok: false,
        code: gate.code,
        message: gate.code === 'AUTH_LOCKED' ? '失败次数过多，账号已临时锁定' : '尝试太频繁，稍后再试',
        retryAfterMs: gate.retryAfterMs,
      };
    }

    const user = findByNickname(nickname);
    // 账号不存在也跑一次 scrypt，避免用响应时间枚举昵称
    const passwordOk = await verifyPassword(password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !passwordOk) {
      const failure = recordLoginFailure({ nickname, ip });
      writeAudit({ action: 'login', nickname, ip, ua: req.headers['user-agent'], ok: false });
      if (failure.locked) {
        reply.code(429);
        return {
          ok: false,
          code: 'AUTH_LOCKED',
          message: '失败次数过多，账号已临时锁定',
          retryAfterMs: failure.retryAfterMs,
        };
      }
      reply.code(401);
      return { ok: false, code: 'AUTH_INVALID_CREDENTIALS', message: '昵称或口令不对' };
    }

    if (user.disabled) {
      writeAudit({ action: 'login', userId: user.id, nickname, ip, ua: req.headers['user-agent'], ok: false });
      reply.code(403);
      return { ok: false, code: 'AUTH_DISABLED', message: '账号已被禁用' };
    }

    clearLoginFailures(nickname);
    touchLogin(user.id);
    writeAudit({ action: 'login', userId: user.id, nickname, ip, ua: req.headers['user-agent'], ok: true });
    return issueSession({ ...user, last_login_at: Date.now() });
  });

  /* ---------------- 刷新 ---------------- */
  app.post('/auth/refresh', async (req, reply) => {
    const parsed = RefreshSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '缺少 refreshToken' };
    }
    const result = consumeRefreshToken(parsed.data.refreshToken);
    if (!result.ok) {
      reply.code(401);
      writeAudit({ action: 'refresh', ip: clientIp(req), ua: req.headers['user-agent'], ok: false });
      return { ok: false, code: result.reason, message: '登录已失效，请重新登录' };
    }
    const user = findById(result.userId);
    if (!user || user.disabled) {
      revokeAllForUser(result.userId);
      reply.code(401);
      return { ok: false, code: 'AUTH_REFRESH_INVALID', message: '登录已失效，请重新登录' };
    }
    const accessToken = signAccessToken({
      id: user.id,
      nickname: user.nickname,
      role: user.role,
      tokenVersion: user.token_version,
    });
    return {
      ok: true,
      accessToken,
      refreshToken: result.refreshToken,
      expiresAt: Date.now() + ACCESS_TTL_MS,
      user: toPublicUser(user),
    };
  });

  /* ---------------- 登出 ---------------- */
  app.post('/auth/logout', async (req) => {
    const token = String(req.body?.refreshToken ?? '');
    if (token) revokeRefreshToken(token);
    return { ok: true };
  });

  /* ---------------- 当前用户 ---------------- */
  app.get('/auth/me', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;
    return { ok: true, user: toPublicUser(user) };
  });

  /* ---------------- 改口令 ---------------- */
  app.post('/auth/change-password', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;

    const parsed = ChangePasswordSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '旧口令和新口令都要填' };
    }
    const { oldPassword, newPassword } = parsed.data;

    if (!(await verifyPassword(oldPassword, user.password_hash))) {
      writeAudit({ action: 'change-password', userId: user.id, nickname: user.nickname, ip: clientIp(req), ua: req.headers['user-agent'], ok: false });
      reply.code(401);
      return { ok: false, code: 'AUTH_INVALID_CREDENTIALS', message: '旧口令不对' };
    }
    const policy = checkPasswordPolicy(newPassword, user.nickname);
    if (!policy.ok) {
      reply.code(400);
      return { ok: false, code: 'AUTH_WEAK_PASSWORD', message: policy.reason };
    }
    if (newPassword === oldPassword) {
      reply.code(400);
      return { ok: false, code: 'AUTH_WEAK_PASSWORD', message: '新口令不能和旧口令相同' };
    }

    const newHash = await hashPassword(newPassword);
    updatePassword(user.id, newHash); // 同时 token_version + 1
    revokeAllForUser(user.id); // 其它设备的刷新令牌全部作废
    writeAudit({ action: 'change-password', userId: user.id, nickname: user.nickname, ip: clientIp(req), ua: req.headers['user-agent'], ok: true });

    const fresh = findById(user.id);
    return issueSession(fresh);
  });

  /* ---------------- 管理员重置口令（忘记口令时用；也可以走 CLI） ---------------- */
  app.post('/auth/admin/reset-password', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return reply;

    const parsed = AdminResetSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '要指定昵称和新口令' };
    }
    const nickname = String(parsed.data.nickname).trim();
    const target = findByNickname(nickname);
    if (!target) {
      reply.code(404);
      return { ok: false, code: 'USER_NOT_FOUND', message: '没有这个账号' };
    }
    const policy = checkPasswordPolicy(parsed.data.newPassword, target.nickname);
    if (!policy.ok) {
      reply.code(400);
      return { ok: false, code: 'AUTH_WEAK_PASSWORD', message: policy.reason };
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    updatePassword(target.id, newHash); // token_version + 1
    revokeAllForUser(target.id); // 目标账号所有设备立即失效
    writeAudit({
      action: 'admin-reset',
      userId: admin.id,
      nickname: target.nickname,
      ip: clientIp(req),
      ua: req.headers['user-agent'],
      ok: true,
    });
    return { ok: true };
  });

  /* ---------------- 管理员：账号列表（支持搜索/分页） ---------------- */
  app.get('/auth/admin/users', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return reply;

    const parsed = AdminUsersQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '查询参数不合法' };
    }
    const { q, limit, offset } = parsed.data;
    return {
      ok: true,
      total: countUsers(q),
      users: listUsers({ q, limit, offset }).map(toAdminUser),
    };
  });

  /* ---------------- 管理员：禁用/启用、提权/降权 ---------------- */
  app.patch('/auth/admin/users/:id', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return reply;

    const parsed = AdminUserPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '要指定 role 或 disabled' };
    }
    const target = findById(String(req.params?.id ?? ''));
    if (!target) {
      reply.code(404);
      return { ok: false, code: 'USER_NOT_FOUND', message: '没有这个账号' };
    }
    if (target.id === admin.id) {
      // 防止管理员把自己锁在门外：改自己走「改口令」，降权/禁用走另一个管理员或 CLI
      reply.code(400);
      return { ok: false, code: 'CANNOT_MODIFY_SELF', message: '不能修改自己的账号' };
    }
    const patch = parsed.data;
    const nextRole = patch.role ?? target.role;
    // 防御性检查：正常情况下操作者自己也是管理员，countAdmins() 不会为 0；
    // 这里兜住"最后一个管理员被降权"的极端情况（例如直接改库/未来加新调用方）。
    if (nextRole !== target.role && target.role === 'admin' && !target.disabled && countAdmins() <= 1) {
      reply.code(400);
      return { ok: false, code: 'LAST_ADMIN', message: '至少要保留一个管理员' };
    }

    if (patch.role !== undefined && patch.role !== target.role) {
      setRole(target.id, patch.role);
      bumpTokenVersion(target.id); // 角色变更后旧令牌立即失效
      revokeAllForUser(target.id);
    }
    if (patch.disabled !== undefined && Boolean(patch.disabled) !== Boolean(target.disabled)) {
      setDisabled(target.id, patch.disabled);
      if (patch.disabled) {
        bumpTokenVersion(target.id);
        revokeAllForUser(target.id);
      }
    }

    const fresh = findById(target.id);
    writeAudit({
      action: 'admin-update',
      userId: admin.id,
      nickname: target.nickname,
      ip: clientIp(req),
      ua: req.headers['user-agent'],
      ok: true,
    });
    return { ok: true, user: toAdminUser(fresh) };
  });

  /* ---------------- 管理员：审计日志 ---------------- */
  app.get('/auth/admin/audit', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return reply;

    const limit = Math.max(1, Math.min(200, Number(req.query?.limit) || 50));
    return {
      ok: true,
      entries: listAudit(limit).map((row) => ({
        at: row.at,
        action: row.action,
        nickname: row.nickname,
        ip: row.ip,
        ok: Boolean(row.ok),
      })),
    };
  });

  /* ---------------- 我的战绩 ---------------- */
  app.get('/auth/me/stats', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;
    return { ok: true, stats: statsForUser(user.id) };
  });

  /* ---------------- 我的手牌历史（分页） ---------------- */
  app.get('/auth/me/hands', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;
    const parsed = HandsQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '查询参数不合法' };
    }
    const { limit, offset } = parsed.data;
    const { hands, total } = listHandsForUser(user.id, { limit, offset });
    return { ok: true, total, hands };
  });

  /* ---------------- 手牌详情/牌谱 ---------------- */
  app.get('/auth/hands/:handId', async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return reply;
    const detail = handHistoryForUser(req.params.handId, user.id);
    if (!detail) {
      reply.code(404);
      return { ok: false, code: 'NOT_FOUND', message: '没有这手牌' };
    }
    return { ok: true, ...detail };
  });

  /* ---------------- 任意玩家的战绩（牌桌点头像/昵称看面板） ---------------- */
  app.get('/auth/players/:id/stats', async (req, reply) => {
    const viewer = requireUser(req, reply);
    if (!viewer) return reply;
    const target = findById(req.params.id);
    if (!target) {
      reply.code(404);
      return { ok: false, code: 'USER_NOT_FOUND', message: '玩家不存在' };
    }
    return {
      ok: true,
      user: { id: target.id, nickname: target.nickname, role: target.role },
      stats: statsForUser(target.id),
    };
  });

  /* ---------------- 管理员：全站战绩 ---------------- */
  app.get('/auth/admin/stats', async (req, reply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return reply;

    const parsed = AdminUsersQuerySchema.safeParse(req.query ?? {});
    if (!parsed.success) {
      reply.code(400);
      return { ok: false, code: 'INVALID_PAYLOAD', message: '查询参数不合法' };
    }
    const { q, limit, offset } = parsed.data;
    return {
      ok: true,
      total: countUsers(q),
      stats: listUserStats({ q, limit, offset }),
    };
  });
}
