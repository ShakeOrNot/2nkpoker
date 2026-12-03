/**
 * 单手牌谱回放：静态切换四条街，不做发牌动画。
 * 由 PlayerPanel 点「有牌谱」的历史行时自己 new 出来。
 */

import { button, node, setText, tag } from './base.js';
import { cardEl } from './cards.js';
import { ago, chips } from '../core/format.js';

/** 街的顺序、中文名、该街结束时公共牌应有的张数 */
const STREETS = [
  { key: 'PREFLOP', label: '翻牌前', boardCount: 0 },
  { key: 'FLOP', label: '翻牌', boardCount: 3 },
  { key: 'TURN', label: '转牌', boardCount: 4 },
  { key: 'RIVER', label: '河牌', boardCount: 5 },
];

/** 行动类型 → 中文；全下不跟金额 */
const ACTION_TEXT = {
  fold: '弃牌',
  check: '过牌',
  call: '跟注',
  bet: '下注',
  raise: '加注',
  all_in: '全下',
};

export class HandReplay {
  /** @param {any} store */
  constructor(store) {
    this.store = store;
    this.timers = new Set();
    this.requestId = 0;
    this.handId = '';
    this.street = 'PREFLOP';
    this.hand = null;
    this.build();
    document.body.appendChild(this.overlay);
  }

  build() {
    this.overlay = node('modal-overlay hand-replay-overlay');
    const card = node('modal-card hand-replay');

    this.title = tag('h3', 'modal-title hand-replay-title', '牌谱');
    card.appendChild(this.title);
    this.hint = tag('p', 'modal-hint hand-replay-hint', '加载中…');
    card.appendChild(this.hint);
    this.body = node('hand-replay-body');
    card.appendChild(this.body);

    const actions = node('modal-actions');
    actions.appendChild(
      button({ label: '关闭', className: 'btn-primary', onClick: () => this.close() }),
    );
    card.appendChild(actions);

    this.overlay.appendChild(card);
    this.overlay.addEventListener('click', (ev) => {
      if (ev.target === this.overlay) this.close();
    });
  }

  /** 记录一次性定时器，关闭时统一清掉 */
  schedule(fn, ms = 0) {
    const id = setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  clearTimers() {
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  /** @param {string} handId */
  async open(handId) {
    if (!handId) return;
    const rid = ++this.requestId;
    this.handId = String(handId);
    this.street = 'PREFLOP';
    this.hand = null;
    this.overlay.classList.add('visible');
    setText(this.title, '牌谱');
    setText(this.hint, '');
    this.body.replaceChildren();

    // 请求很快返回时不闪「加载中」，慢请求才显示；返回后这个定时器要作废
    let hintTimer = 0;
    hintTimer = this.schedule(() => {
      if (rid === this.requestId && !this.hand) setText(this.hint, '加载中…');
    }, 150);

    const res = await this.store.handDetail(this.handId);
    if (hintTimer) clearTimeout(hintTimer);
    if (rid !== this.requestId) return;
    if (!res.ok) {
      setText(this.hint, res.message || '加载牌谱失败');
      return;
    }
    if (!res.replayAvailable || !res.hand) {
      this.body.replaceChildren();
      setText(this.hint, '这手没有牌谱（升级前的数据）');
      return;
    }

    this.hand = res.hand;
    setText(this.title, `牌谱 ${ago(Number(this.hand.playedAt ?? 0))}`);
    setText(this.hint, `牌桌 ${this.hand.tableId ?? '—'}`);
    this.render();
  }

  close() {
    this.requestId += 1;
    this.clearTimers();
    this.overlay.classList.remove('visible');
  }

  render() {
    this.body.replaceChildren(this.streetBar(), this.boardView(), this.playerView());
  }

  /** @param {string} key */
  switchStreet(key) {
    if (key === this.street) return;
    this.street = key;
    this.render();
  }

  streetBar() {
    const bar = node('hand-replay-streets');
    for (const s of STREETS) {
      const active = s.key === this.street;
      bar.appendChild(
        button({
          label: s.label,
          className: `hand-replay-street${active ? ' active' : ''}`,
          onClick: () => this.switchStreet(s.key),
        }),
      );
    }
    return bar;
  }

  boardView() {
    const wrap = node('hand-replay-board');
    const info = this.hand?.streets?.[this.street] ?? {};
    const current = STREETS.find((s) => s.key === this.street);
    const board = Array.isArray(info.board)
      ? info.board
      : (this.hand?.board ?? []).slice(0, current?.boardCount ?? 0);

    const cards = node('hand-replay-board-cards');
    if (board.length) {
      for (const c of board) cards.appendChild(cardEl(c, { size: 'sm' }));
    } else {
      cards.appendChild(tag('span', 'hand-replay-muted', '—'));
    }
    wrap.appendChild(cards);
    wrap.appendChild(tag('span', 'hand-replay-pot', `底池 ${chips(info.pot ?? 0)}`));
    return wrap;
  }

  playerView() {
    const wrap = node('hand-replay-players');
    const players = Array.isArray(this.hand?.players) ? this.hand.players : [];
    for (const player of players) wrap.appendChild(this.playerRow(player));
    if (!players.length) wrap.appendChild(tag('div', 'hand-replay-muted', '没有座位信息'));
    return wrap;
  }

  /** @param {any} player */
  playerRow(player) {
    const seat = String(player.seat ?? '');
    const row = node('hand-replay-player');
    row.appendChild(
      tag('span', 'hand-replay-name', player.nickname || `座位 ${player.seat ?? '—'}`),
    );

    const hole = this.hand.holeCards?.[seat] ?? [];
    const cards = node('hand-replay-cards');
    if (Array.isArray(hole) && hole.length) {
      for (const c of hole) cards.appendChild(cardEl(c, { size: 'sm' }));
    } else {
      // 非本人且没摊牌：服务端给了空数组，这里画两张牌背
      cards.appendChild(cardEl('', { hidden: true, size: 'sm' }));
      cards.appendChild(cardEl('', { hidden: true, size: 'sm' }));
    }
    row.appendChild(cards);

    const streetActions = (Array.isArray(this.hand.actions) ? this.hand.actions : []).filter(
      (a) => a.street === this.street && String(a.seat) === seat,
    );
    const actionText = streetActions.length
      ? streetActions.map((a) => this.actionText(a)).join('、')
      : '—';
    row.appendChild(tag('span', 'hand-replay-action', actionText));
    row.appendChild(this.netEl(player, seat));
    return row;
  }

  /** @param {{ type?: string, amount?: number }} a */
  actionText(a) {
    const base = ACTION_TEXT[a.type] ?? a.type ?? '';
    if (a.type === 'fold' || a.type === 'check' || a.type === 'all_in') return base;
    return `${base} ${chips(a.amount ?? 0)}`;
  }

  /**
   * 净输赢 = 派彩 − 投入
   * @param {any} player
   * @param {string} seat
   */
  netEl(player, seat) {
    const net = Number(this.hand.payouts?.[seat] ?? 0) - Number(player.committed ?? 0);
    const sign = net > 0 ? '+' : net < 0 ? '−' : '';
    const cls = net > 0 ? 'win' : net < 0 ? 'lose' : 'flat';
    return tag('span', `hand-replay-net ${cls}`, `${sign}${chips(Math.abs(net))}`);
  }
}
