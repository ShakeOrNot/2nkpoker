/**
 * 牌桌弹窗与邀请：买入（补码）弹窗、本桌净盈利弹窗、复制邀请链接。
 *
 * 以 mixin 形式挂到 TableView。
 */

import { node, tag, setText, setDisabled } from './base.js';
import { toast } from '../core/dom.js';
import { chips } from '../core/format.js';
import { BUY_IN_BB, MAX_BUY_IN_UNITS } from '../core/constants.js';
import { shareUrl, isValidRoomId } from '../core/logic.js';

/** @param {any} Base */
export function modalMixin(Base) {
  return class TableModals extends Base {
    async copyInvite() {
      const tableId = this.store.state.room.tableId;
      if (!isValidRoomId(tableId)) return;
      const { copyText } = await import('../core/dom.js');
      const ok = await copyText(shareUrl(window.location.href, tableId));
      toast(ok ? '邀请链接已复制' : '复制失败', ok ? 'success' : 'error');
    }

    /* ---------------- 买入（补码） ---------------- */

    openRebuy() {
      const snap = this.store.state.room.snapshot;
      const mySeat = this.store.mySeat();
      if (mySeat == null) {
        toast('先坐下才能买入', 'info');
        return;
      }
      const bb = Number(snap?.bigBlind ?? 20);
      const unit = bb * BUY_IN_BB;
      const me = snap?.seats?.find((s) => s.seat === mySeat);
      const pending = Number(me?.pendingBuyIn ?? 0);
      const pendingText = pending > 0 ? `；已有 ${pending} 筹码等待本手结算后补码` : '';
      setText(
        this.rebuyHint,
        `1 个买入 = ${unit} 筹码（100BB）；当前筹码 ${me?.chips ?? 0}；最多 ${MAX_BUY_IN_UNITS} 个买入${pendingText}。手牌进行中会延到本手结算后补码。`,
      );
      this.rebuyInput.value = '1';
      this.rebuyOverlay.classList.add('visible');
      this.rebuyInput.focus?.();
    }

    closeRebuy() {
      this.rebuyOverlay.classList.remove('visible');
    }

    async submitRebuy() {
      const units = Math.max(1, Math.floor(Number(this.rebuyInput.value) || 1));
      if (units > MAX_BUY_IN_UNITS) {
        toast(`最多 ${MAX_BUY_IN_UNITS} 个买入`, 'error');
        return;
      }
      setDisabled(this.rebuySubmit, true);
      const res = await this.store.rebuy(units);
      setDisabled(this.rebuySubmit, false);
      if (res.ok) this.closeRebuy();
    }

    async openTableNets() {
      this.netsOverlay.classList.add('visible');
      this.netsList.replaceChildren(tag('div', 'nets-empty', '加载中…'));
      const res = await this.store.tablePlayerNets();
      if (!res.ok) {
        this.netsList.replaceChildren(tag('div', 'nets-empty', res.message || '加载失败'));
        return;
      }
      if (!res.players.length) {
        this.netsList.replaceChildren(tag('div', 'nets-empty', '当前没有在座玩家'));
        return;
      }
      this.netsList.replaceChildren();
      for (const p of res.players) {
        const row = node('nets-row');
        row.appendChild(tag('span', 'nets-name', p.nickname || `座位 ${p.seat + 1}`));
        row.appendChild(tag('span', 'nets-hands', `${p.hands} 手`));
        const net = Number(p.net ?? 0);
        row.appendChild(
          tag(
            'span',
            `nets-value ${net > 0 ? 'win' : net < 0 ? 'lose' : ''}`,
            `${net > 0 ? '+' : net < 0 ? '−' : '±'}${chips(Math.abs(net))}`,
          ),
        );
        this.netsList.appendChild(row);
      }
    }

    closeTableNets() {
      this.netsOverlay.classList.remove('visible');
    }
  };
}
