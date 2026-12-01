/**
 * auth 路由测试的共享夹具：
 * 每个用例一个干净的内存库 + 一个挂了 auth/管理 路由的 Fastify。
 */
import './env.js';
import Fastify from 'fastify';
import { initDb } from '../../src/users/db.js';
import { registerAuthRoutes } from '../../src/routes/auth.route.js';
import { registerAdminTableRoutes } from '../../src/routes/admin.tables.route.js';
import { resetRateLimit } from '../../src/auth/ratelimit.js';

export const PASSWORD = 'poker-2026';

export async function makeApp() {
  initDb(':memory:');
  resetRateLimit();
  const app = Fastify({ logger: false });
  registerAuthRoutes(app);
  registerAdminTableRoutes(app);
  await app.ready();
  return app;
}

export function post(app, url, payload, token) {
  return app.inject({
    method: 'POST',
    url,
    payload: payload ?? {},
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

export function get(app, url, token) {
  return app.inject({
    method: 'GET',
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

export function patch(app, url, payload, token) {
  return app.inject({
    method: 'PATCH',
    url,
    payload: payload ?? {},
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}
