/**
 * 管理面板：账号列表与口令生成。
 */

import { button, node, setDisabled, setText, tag } from './base.js';

export const PAGE_SIZE = 20;

/**
 * 生成 12 位随机口令：字母+数字，保证至少一个字母（口令策略不允许纯数字）
 * @returns {string}
 */
export function randomPassword() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  if (/^\d+$/.test(out)) out = alphabet[out.charCodeAt(0) % 52] + out.slice(1);
  return out;
}

/**
 * 渲染账号列表与分页状态
 * @param {any} view
 */
export function renderUsersList(view) {
  view.list.textContent = '';
  if (!view.users.length) {
    view.list.appendChild(tag('p', 'admin-empty', '没有匹配的账号'));
  }
  for (const user of view.users) view.list.appendChild(view.userRow(user));
  const from = view.users.length ? view.offset + 1 : 0;
  setText(view.pageLabel, `${from}-${view.offset + view.users.length} / ${view.total}`);
  setDisabled(view.prevBtn, view.offset === 0);
  setDisabled(view.nextBtn, view.offset + view.users.length >= view.total);
}

/**
 * @param {any} view
 * @param {any} user
 */
export function userRowFor(view, user) {
  const row = node('admin-row');

  const info = node('admin-cell');
  info.appendChild(tag('div', 'admin-name', String(user.nickname ?? '')));
  const roleText = user.role === 'admin' ? '管理员' : '玩家';
  const stateText = user.disabled ? '已禁用' : '正常';
  info.appendChild(tag('div', 'admin-sub', `${roleText} · ${stateText} · 令牌版本 ${user.tokenVersion ?? 0}`));
  row.appendChild(info);

  const ops = node('admin-actions');
  const isSelf = String(view.store.state.session?.user?.id ?? '') === String(user.id ?? '');
  if (isSelf) {
    ops.appendChild(tag('span', 'admin-hint', '当前账号'));
  } else {
    const nextRole = user.role === 'admin' ? 'user' : 'admin';
    ops.appendChild(
      button({
        label: nextRole === 'admin' ? '提为管理员' : '降为玩家',
        className: 'btn-ghost btn-sm',
        onClick: () => void view.updateUser(user, { role: nextRole }),
      }),
    );
    ops.appendChild(
      button({
        label: user.disabled ? '启用' : '禁用',
        className: 'btn-ghost btn-sm',
        onClick: () => void view.updateUser(user, { disabled: !user.disabled }),
      }),
    );
    ops.appendChild(
      button({ label: '重置口令', className: 'btn-ghost btn-sm admin-reset-btn', onClick: () => view.openReset(user) }),
    );
  }
  row.appendChild(ops);
  return row;
}
