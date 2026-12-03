import { describe, it, expect } from 'vitest';
import { LoginView } from '../public/js/views/login.js';

/**
 * 登录页离线开关相关回归：
 * 离线练习开着时，口令框不能被禁用（2026-12-04 主人遇到的「口令框没了/输不进去」），
 * 且填了口令点登录要自动切回正常登录，不用先去高级设置关开关。
 */

/** @param {{ offline?: boolean }} [opts] */
function makeStore(opts = {}) {
  const calls = [];
  const store = {
    state: {
      offline: Boolean(opts.offline),
      serverConfig: { apiBase: 'http://127.0.0.1:3001', wsBase: 'ws://127.0.0.1:3001' },
      serverStatus: 'unknown',
      busy: false,
      session: null,
    },
    calls,
    setOffline(on) {
      calls.push(['setOffline', Boolean(on)]);
      this.state.offline = Boolean(on);
    },
    async login(nickname, password) {
      calls.push(['login', nickname, password]);
      return { ok: true };
    },
    async register(nickname, password) {
      calls.push(['register', nickname, password]);
      return { ok: true };
    },
    reportError(message) {
      calls.push(['reportError', message]);
    },
    async pingServer() {},
  };
  return store;
}

function renderView(store) {
  const view = new LoginView(store);
  view.render(store.state);
  return view;
}

describe('登录页：离线模式下口令框', () => {
  it('离线开关开着时口令框仍然可以输入', () => {
    const store = makeStore({ offline: true });
    const view = renderView(store);
    expect(view.passwordInput.disabled).toBe(false);
    expect(view.confirmInput.disabled).toBe(false);
    view.passwordInput.value = 'ZhaoGuanZeng';
    expect(view.passwordInput.value).toBe('ZhaoGuanZeng');
  });

  it('离线开关开着时手动 JWT 输入框仍然禁用（不走两套登录）', () => {
    const store = makeStore({ offline: true });
    const view = renderView(store);
    expect(view.tokenInput.disabled).toBe(true);
  });

  it('离线模式填了口令点登录：先关离线开关，再用口令正常登录', async () => {
    const store = makeStore({ offline: true });
    const view = renderView(store);
    view.input.value = 'zgz@2nkpoker.com';
    view.passwordInput.value = 'ZhaoGuanZeng';

    await view.submit();

    const names = store.calls.map((c) => c[0]);
    expect(names).toContain('setOffline');
    expect(store.calls.find((c) => c[0] === 'setOffline')[1]).toBe(false);
    expect(names).toContain('login');
    expect(store.calls.find((c) => c[0] === 'login')[1]).toBe('zgz@2nkpoker.com');
  });

  it('离线模式没填口令：不切回正常登录，保持离线练习登录', async () => {
    const store = makeStore({ offline: true });
    const view = renderView(store);
    view.input.value = '练习玩家';

    await view.submit();

    expect(store.calls.some((c) => c[0] === 'setOffline')).toBe(false);
    expect(store.state.offline).toBe(true);
  });
});
