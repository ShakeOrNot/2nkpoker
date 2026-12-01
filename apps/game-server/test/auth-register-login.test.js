import { describe, it, expect } from 'vitest';
import { get, makeApp, patch, post, PASSWORD } from './helpers/auth-app.js';

describe('头像资料', () => {
  it('鉴权、白名单、持久化与玩家隔离', async () => {
    const app = await makeApp();
    try {
      const a = (await post(app, '/auth/register', { nickname: '头像甲', password: PASSWORD })).json();
      const b = (await post(app, '/auth/register', { nickname: '头像乙', password: PASSWORD })).json();
      expect((await patch(app, '/auth/me/avatar', { avatarId: 'fox' })).statusCode).toBe(401);
      expect((await patch(app, '/auth/me/avatar', { avatarId: '../bad' }, a.accessToken)).statusCode).toBe(400);
      const saved = await patch(app, '/auth/me/avatar', { avatarId: 'fox' }, a.accessToken);
      expect(saved.statusCode).toBe(200);
      expect(saved.json().user.avatarId).toBe('fox');
      expect((await get(app, '/auth/me', a.accessToken)).json().user.avatarId).toBe('fox');
      expect((await get(app, '/auth/me', b.accessToken)).json().user.avatarId).toBe('lion');
      const relogin = (await post(app, '/auth/login', { nickname: '头像甲', password: PASSWORD })).json();
      expect(relogin.user.avatarId).toBe('fox');
    } finally { await app.close(); }
  });
});

describe('注册', () => {
  it('注册成功直接返回会话；昵称就是登录名', async () => {
    const app = await makeApp();
    const res = await post(app, '/auth/register', { nickname: '阿豪', password: PASSWORD });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.accessToken.length > 20).toBe(true);
    expect(body.refreshToken.length > 20).toBe(true);
    expect(body.user.nickname).toBe('阿豪');
    expect(body.user.password_hash).toBeUndefined();
    // 会话可用
    const me = await get(app, '/auth/me', body.accessToken);
    expect(me.statusCode).toBe(200);
    expect(me.json().user.nickname).toBe('阿豪');
  });

  it('昵称重复（大小写不敏感）被拒', async () => {
    const app = await makeApp();
    await post(app, '/auth/register', { nickname: 'Alice', password: PASSWORD });
    const dup = await post(app, '/auth/register', { nickname: 'alice', password: PASSWORD });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('AUTH_USER_EXISTS');
  });

  it('弱口令 / 非法昵称被拒', async () => {
    const app = await makeApp();
    const weak = await post(app, '/auth/register', { nickname: 'bob', password: '123' });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().code).toBe('AUTH_WEAK_PASSWORD');

    const bad = await post(app, '/auth/register', { nickname: 'a b', password: PASSWORD });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('AUTH_INVALID_NICKNAME');
  });
});

describe('登录', () => {
  it('口令正确能拿到会话；错误口令统一文案', async () => {
    const app = await makeApp();
    await post(app, '/auth/register', { nickname: 'carol', password: PASSWORD });

    const ok = await post(app, '/auth/login', { nickname: 'CAROL', password: PASSWORD });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user.nickname).toBe('carol'); // 昵称大小写不敏感

    const bad = await post(app, '/auth/login', { nickname: 'carol', password: 'wrong-pass' });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().code).toBe('AUTH_INVALID_CREDENTIALS');

    const ghost = await post(app, '/auth/login', { nickname: 'nobody', password: PASSWORD });
    expect(ghost.statusCode).toBe(401);
    expect(ghost.json().code).toBe('AUTH_INVALID_CREDENTIALS');
  });

  it('连续失败 5 次后锁定', async () => {
    const app = await makeApp();
    await post(app, '/auth/register', { nickname: 'dave', password: PASSWORD });
    // 前 4 次还只是普通失败
    for (let i = 0; i < 4; i++) {
      const r = await post(app, '/auth/login', { nickname: 'dave', password: `wrong-${i}` });
      expect(r.statusCode).toBe(401);
    }
    // 第 5 次失败就地触发锁定，直接 429
    const fifth = await post(app, '/auth/login', { nickname: 'dave', password: 'wrong-final' });
    expect(fifth.statusCode).toBe(429);
    expect(fifth.json().code).toBe('AUTH_LOCKED');

    // 锁定期间即使口令正确也不放行
    const locked = await post(app, '/auth/login', { nickname: 'dave', password: PASSWORD });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().code).toBe('AUTH_LOCKED');
  });
});
