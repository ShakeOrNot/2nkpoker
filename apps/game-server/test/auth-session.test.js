import { describe, it, expect } from 'vitest';
import { get, makeApp, post, PASSWORD } from './helpers/auth-app.js';

describe('刷新 / 登出', () => {
  it('刷新会换新令牌，旧刷新令牌再用会被判定失效', async () => {
    const app = await makeApp();
    const reg = (await post(app, '/auth/register', { nickname: 'erin', password: PASSWORD })).json();

    const first = await post(app, '/auth/refresh', { refreshToken: reg.refreshToken });
    expect(first.statusCode).toBe(200);
    const rotated = first.json();
    expect(rotated.refreshToken !== reg.refreshToken).toBe(true);

    // 旧令牌重放：不仅失败，还会撤销该账号全部刷新令牌
    const replay = await post(app, '/auth/refresh', { refreshToken: reg.refreshToken });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().code).toBe('AUTH_REFRESH_INVALID');

    const after = await post(app, '/auth/refresh', { refreshToken: rotated.refreshToken });
    expect(after.statusCode).toBe(401);
  });

  it('登出后刷新令牌失效', async () => {
    const app = await makeApp();
    const reg = (await post(app, '/auth/register', { nickname: 'frank', password: PASSWORD })).json();
    const out = await post(app, '/auth/logout', { refreshToken: reg.refreshToken });
    expect(out.statusCode).toBe(200);
    const again = await post(app, '/auth/refresh', { refreshToken: reg.refreshToken });
    expect(again.statusCode).toBe(401);
  });
});

describe('改口令', () => {
  it('旧口令错被拒；成功后旧 access 失效、旧口令登不上、新口令可用', async () => {
    const app = await makeApp();
    const reg = (await post(app, '/auth/register', { nickname: 'grace', password: PASSWORD })).json();

    const wrong = await post(app, '/auth/change-password', { oldPassword: 'nope-nope', newPassword: 'new-poker-9' }, reg.accessToken);
    expect(wrong.statusCode).toBe(401);

    const changed = await post(app, '/auth/change-password', { oldPassword: PASSWORD, newPassword: 'new-poker-9' }, reg.accessToken);
    expect(changed.statusCode).toBe(200);
    const fresh = changed.json();
    expect(fresh.accessToken !== reg.accessToken).toBe(true);

    // 旧 access 的 tv 已过期
    const oldMe = await get(app, '/auth/me', reg.accessToken);
    expect(oldMe.statusCode).toBe(401);
    expect(oldMe.json().code).toBe('AUTH_CREDENTIALS_CHANGED');

    // 新 access 正常
    const me = await get(app, '/auth/me', fresh.accessToken);
    expect(me.statusCode).toBe(200);

    // 旧口令登不上，新口令可以
    const oldLogin = await post(app, '/auth/login', { nickname: 'grace', password: PASSWORD });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await post(app, '/auth/login', { nickname: 'grace', password: 'new-poker-9' });
    expect(newLogin.statusCode).toBe(200);
  });
});

describe('鉴权失败', () => {
  it('没有 token / 乱写 token 都是 401', async () => {
    const app = await makeApp();
    expect((await get(app, '/auth/me')).statusCode).toBe(401);
    expect((await get(app, '/auth/me', 'not-a-jwt')).statusCode).toBe(401);
  });
});
