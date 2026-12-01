/**
 * 管理面板：重置口令弹窗。
 */

import { setDisabled, setText } from './base.js';
import { copyText, toast } from '../core/dom.js';
import { randomPassword } from './admin-users.js';

/**
 * @param {any} view
 * @param {any} user
 */
export function openResetDialog(view, user) {
  view.resetTarget = user;
  setText(view.pwWho, `给「${user.nickname}」设置新口令（对方其它设备会立即失效）`);
  view.pwInput.value = '';
  view.pwInput.type = 'password';
  view.pwField.classList.remove('hidden');
  view.pwTools.classList.remove('hidden');
  view.pwDone.classList.add('hidden');
  view.modalActions.classList.remove('hidden');
  setDisabled(view.pwSubmit, false);
  setText(view.pwSubmit, '确认重置');
  view.pwOverlay.classList.add('visible');
  view.pwInput.focus?.();
}

/**
 * @param {any} view
 */
export function closeResetDialog(view) {
  view.pwOverlay.classList.remove('visible');
  view.resetTarget = null;
}

/**
 * 生成一个随机口令并填进去（改成明文显示，方便复制）
 * @param {any} view
 */
export function generatePasswordFor(view) {
  view.pwInput.value = randomPassword();
  view.pwInput.type = 'text';
  view.pwInput.focus?.();
  toast('已生成随机口令', 'info');
}

/**
 * 复制弹窗里展示的新口令
 * @param {any} view
 */
export async function copyPasswordFor(view) {
  const text = String(view.pwDoneText.textContent ?? '');
  if (!text) return;
  await copyText(text);
  toast('口令已复制', 'info');
}

/**
 * @param {any} view
 */
export async function submitResetFor(view) {
  const target = view.resetTarget;
  if (!target) return;
  const password = view.pwInput.value;
  if (password.length < 8) {
    toast('口令至少 8 位', 'error');
    return;
  }
  setDisabled(view.pwSubmit, true);
  const res = await view.store.adminResetPassword(target.nickname, password);
  setDisabled(view.pwSubmit, false);
  if (!res.ok) {
    toast(res.message ?? '重置失败', 'error');
    return;
  }
  // 只显示这一次：口令是单向哈希，关掉窗口就再也查不到了
  setText(view.pwWho, `「${target.nickname}」的口令已重置，复制给他后让对方自行修改：`);
  setText(view.pwDoneText, password);
  view.pwField.classList.add('hidden');
  view.pwTools.classList.add('hidden');
  view.modalActions.classList.add('hidden');
  view.pwDone.classList.remove('hidden');
  toast(`已重置「${target.nickname}」的口令`, 'info');
}
