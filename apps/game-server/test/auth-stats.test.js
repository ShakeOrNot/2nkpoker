import { describe, it, expect } from 'vitest';
import { setRole } from '../src/users/userStore.js';
import { recordHandStats } from '../src/users/statsStore.js';
import { get, makeApp, post, PASSWORD } from './helpers/auth-app.js';

describe('战绩接口', () => {
  it('GET /auth/me/stats：返回自己的历史战绩', async () => {
    const app = await makeApp();
    const reg = (await post(app, '/auth/register', { nickname: 'stat_me', password: PASSWORD })).json();
    recordHandStats([
      { handId: 's1', userId: reg.user.id, tableId: 't', at: 1, vpip: 1, showdown: 1, won: 1, showdownWon: 1, net: 40 },
      { handId: 's2', userId: reg.user.id, tableId: 't', at: 2, vpip: 0, showdown: 0, won: 0, showdownWon: 0, net: -20 },
    ]);
    const res = await get(app, '/auth/me/stats', reg.accessToken);
    expect(res.statusCode).toBe(200);
    const stats = res.json().stats;
    expect(stats.hands).toBe(2);
    expect(stats.vpipHands).toBe(1);
    expect(stats.wins).toBe(1);
    expect(stats.showdowns).toBe(1);
    expect(stats.showdownWins).toBe(1);
    expect(stats.net).toBe(20);
    expect(stats.profit).toBe(40); // 只算赢的 40，不扣 -20
    // 成就：三条线 + 牌型收集
    expect(stats.achievements.series.length).toBe(3);
    expect(stats.achievements.handTypes.length).toBe(10);
    const hands = stats.achievements.series.find((x) => x.key === 'hands');
    expect(hands.level).toBe(1);
    expect(stats.categories && typeof stats.categories === 'object').toBe(true);
  });

  it('GET /auth/players/:id/stats：登录玩家能看别人面板；未登录 401', async () => {
    const app = await makeApp();
    const viewer = (await post(app, '/auth/register', { nickname: 'panel_viewer', password: PASSWORD })).json();
    const target = (await post(app, '/auth/register', { nickname: 'panel_target', password: PASSWORD })).json();
    recordHandStats([
      { handId: 'p1', userId: target.user.id, tableId: 't', at: 1, vpip: 1, showdown: 1, won: 1, showdownWon: 1, net: 30 },
    ]);

    const res = await get(app, `/auth/players/${target.user.id}/stats`, viewer.accessToken);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.user.nickname).toBe('panel_target');
    expect(body.stats.hands).toBe(1);
    expect(body.stats.achievements.series.length).toBe(3);

    const anon = await get(app, `/auth/players/${target.user.id}/stats`);
    expect(anon.statusCode).toBe(401);

    const missing = await get(app, '/auth/players/nobody/stats', viewer.accessToken);
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('USER_NOT_FOUND');
  });

  it('GET /auth/admin/stats：管理员能看到所有人；普通账号 403', async () => {
    const app = await makeApp();
    const boss = (await post(app, '/auth/register', { nickname: 'stat_boss', password: PASSWORD })).json();
    setRole(boss.user.id, 'admin');
    const plain = (await post(app, '/auth/register', { nickname: 'stat_plain', password: PASSWORD })).json();
    recordHandStats([
      { handId: 's3', userId: plain.user.id, tableId: 't', at: 1, vpip: 1, showdown: 1, won: 0, showdownWon: 0, net: -5 },
    ]);

    const denied = await get(app, '/auth/admin/stats', plain.accessToken);
    expect(denied.statusCode).toBe(403);

    const res = await get(app, '/auth/admin/stats?limit=10', boss.accessToken);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.total >= 2).toBe(true);
    const row = body.stats.find((s) => s.nickname === 'stat_plain');
    expect(Boolean(row)).toBe(true);
    expect(row.hands).toBe(1);
    expect(row.vpipRate).toBe(1);

    // 搜索
    const found = (await get(app, '/auth/admin/stats?q=stat_plain', boss.accessToken)).json();
    expect(found.stats.length).toBe(1);
    expect(found.stats[0].nickname).toBe('stat_plain');
  });
});
