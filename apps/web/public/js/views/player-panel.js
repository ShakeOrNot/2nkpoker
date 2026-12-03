import { button, node, setText, tag } from './base.js';
import { ago, chips, percent } from '../core/format.js';
import { HandReplay } from './hand-replay.js';

/** 后端 category 是英文枚举，历史列表里显示中文 */
const CATEGORY_TEXT = {
  HIGH_CARD: '高牌',
  ONE_PAIR: '一对',
  TWO_PAIR: '两对',
  THREE_OF_A_KIND: '三条',
  STRAIGHT: '顺子',
  FLUSH: '同花',
  FULL_HOUSE: '葫芦',
  FOUR_OF_A_KIND: '四条',
  STRAIGHT_FLUSH: '同花顺',
  ROYAL_FLUSH: '皇家同花顺',
};

/**
 * 玩家面板：战绩概览 / 成就 / LuckyHands / 手牌历史，各模块可折叠。
 * 大厅「我的战绩」和牌桌点玩家名共用这一个弹窗；手牌历史只在看自己时出现。
 */
export class PlayerPanel {
  /** @param {any} store */
  constructor(store) {
    this.store = store;
    this.requestId = 0;
    this.build();
    document.body.appendChild(this.overlay);
  }

  build() {
    this.overlay = node('modal-overlay player-panel-overlay');
    const card = node('modal-card player-panel');
    card.appendChild(tag('h3', 'modal-title', '玩家面板'));
    this.title = card.querySelector('.modal-title');
    this.hint = tag('p', 'modal-hint', '加载中…');
    card.appendChild(this.hint);
    this.sections = node('pp-sections');
    card.appendChild(this.sections);

    const actions = node('modal-actions');
    actions.appendChild(
      button({ label: '刷新', className: 'btn-ghost', onClick: () => void this.reload() }),
    );
    actions.appendChild(
      button({ label: '关闭', className: 'btn-primary', onClick: () => this.close() }),
    );
    card.appendChild(actions);

    this.overlay.appendChild(card);
    this.overlay.addEventListener('click', (ev) => {
      if (ev.target === this.overlay) this.close();
    });
    this.userId = '';
    this.nickname = '';
    this.isSelf = false;
    this.handsRequestId = 0;
    this.hands = [];
    this.handsTotal = 0;
    this.handsLoaded = false;
    this.handsLoading = false;
  }

  /**
   * @param {string} userId
   * @param {string} [nickname]
   */
  async open(userId, nickname = '') {
    if (!userId) return;
    this.userId = userId;
    this.nickname = nickname;
    // 手牌历史接口只能拿自己的数据
    const selfId = String(this.store.state?.session?.userId ?? '');
    this.isSelf = Boolean(selfId) && selfId === String(userId);
    this.handsRequestId += 1;
    this.hands = [];
    this.handsTotal = 0;
    this.handsLoaded = false;
    this.handsLoading = false;
    this.overlay.classList.add('visible');
    setText(this.title, nickname || '玩家面板');
    setText(this.hint, '加载中…');
    this.sections.replaceChildren();
    await this.load();
  }

  close() {
    this.requestId += 1;
    this.overlay.classList.remove('visible');
  }

  reload() {
    if (this.userId) void this.load();
  }

  async load() {
    const rid = ++this.requestId;
    const res = await this.store.playerStats(this.userId);
    if (rid !== this.requestId) return;
    if (!res.ok) {
      setText(this.hint, res.message || '加载战绩失败');
      return;
    }
    this.render(res.user ?? { nickname: this.nickname }, res.stats);
  }

  /**
   * @param {{ nickname?: string }} user
   * @param {any} stats
   */
  render(user, stats) {
    setText(this.title, user?.nickname || this.nickname || '玩家面板');
    if (!stats || !stats.hands) {
      setText(this.hint, '还没有打过牌');
      this.sections.replaceChildren();
      return;
    }
    const net = Number(stats.net ?? 0);
    const profit = Number(stats.profit ?? 0);
    const last = stats.lastPlayedAt ? ` · 最近 ${ago(Number(stats.lastPlayedAt))}` : '';
    setText(
      this.hint,
      `共 ${stats.hands} 手 · 净 ${net >= 0 ? '+' : ''}${net} · 累计盈利 +${profit}${last}`,
    );

    const sections = [
      this.section('战绩', true, this.overview(stats)),
      this.section('成就', false, this.achievements(stats.achievements)),
      this.section('LuckyHands / UnluckyHands', false, this.luck(stats.luck)),
    ];
    if (this.isSelf) sections.push(this.historySection());
    this.sections.replaceChildren(...sections);
  }

  /** 第四个折叠模块：展开时才拉第一页手牌 */
  historySection() {
    const box = this.section('手牌历史', false, this.historyBody());
    let autoLoaded = false;
    box.addEventListener('toggle', () => {
      if (box.open && !autoLoaded) {
        autoLoaded = true;
        void this.loadHands();
      }
    });
    return box;
  }

  historyBody() {
    this.historyWrap = node('hh-wrap');
    this.historyHint = tag('p', 'hh-hint', '展开后加载手牌历史…');
    this.historyList = node('hh-list');
    this.historyMore = button({
      label: '加载更多',
      className: 'btn-ghost hh-more',
      onClick: () => void this.loadHands(),
    });
    this.historyWrap.appendChild(this.historyHint);
    this.historyWrap.appendChild(this.historyList);
    this.paintHands();
    return this.historyWrap;
  }

  /** 拉第一页 / 下一页，每页 20 条 */
  async loadHands() {
    if (!this.isSelf || this.handsLoading) return;
    if (this.handsLoaded && this.hands.length >= this.handsTotal) return;
    const rid = ++this.handsRequestId;
    this.handsLoading = true;
    setText(this.historyHint, '加载中…');
    this.historyMore.setAttribute('disabled', 'disabled');

    const res = await this.store.myHands({ limit: 20, offset: this.hands.length });
    if (rid !== this.handsRequestId) return;
    this.handsLoading = false;
    this.historyMore.removeAttribute('disabled');
    if (!res.ok) {
      setText(this.historyHint, res.message || '加载手牌历史失败');
      return;
    }

    const incoming = Array.isArray(res.hands) ? res.hands : [];
    this.hands = [...this.hands, ...incoming];
    this.handsTotal = Number(res.total ?? this.hands.length);
    // 接口数据异常时别让「加载更多」一直空转
    if (!incoming.length) this.handsTotal = this.hands.length;
    this.handsLoaded = true;
    this.paintHands();
  }

  paintHands() {
    if (!this.historyList) return;
    this.historyList.replaceChildren();
    if (!this.handsLoaded) {
      setText(this.historyHint, '展开后加载手牌历史…');
      return;
    }
    if (!this.hands.length) {
      setText(this.historyHint, '还没有手牌记录');
      return;
    }
    setText(this.historyHint, `共 ${this.handsTotal} 手`);
    for (const hand of this.hands) this.historyList.appendChild(this.historyRow(hand));
    if (this.hands.length < this.handsTotal) this.historyWrap.appendChild(this.historyMore);
    else this.historyMore.remove();
  }

  /** @param {any} hand */
  historyRow(hand) {
    const canReplay = Boolean(hand.hasReplay);
    const row = node(`hh-row${canReplay ? '' : ' hh-no-replay'}`);
    row.appendChild(tag('span', 'hh-time', ago(Number(hand.playedAt ?? 0))));
    const cards = String(hand.holeCards ?? '').replace(/(.{2})/g, '$1 ').trim();
    row.appendChild(tag('span', 'hh-cards', cards || '—'));
    const category = hand.category;
    row.appendChild(
      tag('span', 'hh-category', CATEGORY_TEXT[category] ?? category ?? '—'),
    );

    const net = Number(hand.net ?? 0);
    const sign = net > 0 ? '+' : net < 0 ? '−' : '';
    const cls = net > 0 ? 'win' : net < 0 ? 'lose' : 'flat';
    row.appendChild(tag('span', `hh-net ${cls}`, `${sign}${chips(Math.abs(net))}`));

    if (canReplay) {
      row.title = '点击查看牌谱';
      row.addEventListener('click', () => {
        new HandReplay(this.store).open(hand.handId);
      });
    } else {
      row.appendChild(tag('span', 'hh-no-replay-tag', '无牌谱'));
    }
    return row;
  }

  /**
   * @param {string} title
   * @param {boolean} open
   * @param {HTMLElement} body
   */
  section(title, open, body) {
    const box = document.createElement('details');
    box.className = 'pp-section';
    box.open = open;
    box.appendChild(tag('summary', 'pp-summary', title));
    const content = node('pp-body');
    content.appendChild(body);
    box.appendChild(content);
    return box;
  }

  /** @param {any} stats */
  overview(stats) {
    const grid = node('stats-grid');
    const items = [
      ['入池率', percent(stats.vpipRate, stats.hands), `${stats.vpipHands ?? 0} 手主动入池`],
      ['胜率', percent(stats.winRate, stats.hands), `${stats.wins ?? 0} 手净赢`],
      ['摊牌率', percent(stats.showdownRate, stats.hands), `${stats.showdowns ?? 0} 手亮牌`],
      [
        '摊牌胜率',
        percent(stats.showdownWinRate, stats.showdowns),
        `${stats.showdownWins ?? 0}/${stats.showdowns ?? 0} 亮牌局`,
      ],
    ];
    for (const [label, value, sub] of items) {
      const cell = node('stats-item');
      cell.appendChild(tag('div', 'stats-label', label));
      cell.appendChild(tag('div', 'stats-value', value));
      cell.appendChild(tag('div', 'stats-sub', sub));
      grid.appendChild(cell);
    }
    return grid;
  }

  /** @param {any} achievements */
  achievements(achievements) {
    const list = node('achievements');
    if (!achievements) return list;
    for (const item of achievements.series ?? []) list.appendChild(this.achievementRow(item, item.unit));
    list.appendChild(tag('div', 'ach-subtitle', '牌型收集（摊牌亮出的最终牌型）'));
    for (const item of achievements.handTypes ?? []) list.appendChild(this.achievementRow(item, '次'));
    return list;
  }

  /** @param {any} item @param {string} unit */
  achievementRow(item, unit) {
    const row = node('ach-row');
    row.title = item.desc || item.name;
    row.appendChild(tag('span', 'ach-name', item.name));
    row.appendChild(
      tag('span', `ach-level${item.level ? ' ach-unlocked' : ''}`, item.levelName || '未解锁'),
    );
    const progress =
      item.next == null ? '已满级' : `${item.value ?? 0} / ${item.next} ${unit}`.trim();
    row.appendChild(tag('span', 'ach-progress', progress));
    return row;
  }

  /** @param {any} luck */
  luck(luck) {
    const wrap = node('luck-lists');
    if (!luck) return wrap;
    wrap.appendChild(this.luckBlock('LuckyHands', luck.lucky));
    wrap.appendChild(this.luckBlock('UnluckyHands', luck.unlucky));
    return wrap;
  }

  /** @param {string} title @param {any[]} [items] */
  luckBlock(title, items) {
    const block = node('luck-block');
    block.appendChild(tag('div', 'luck-title', title));
    if (!items?.length) {
      block.appendChild(tag('div', 'luck-empty', '样本不足，继续打牌'));
      return block;
    }
    for (const item of items) {
      const row = node('luck-row');
      row.appendChild(tag('span', 'luck-kind', item.title));
      const cards = String(item.holeCards ?? '').replace(/(.{2})/g, '$1 ').trim();
      row.appendChild(tag('span', 'luck-hand', `${item.handClass ?? ''}${cards ? ` ${cards}` : ''}`));
      row.appendChild(tag('span', 'luck-detail', this.luckDetail(item)));
      block.appendChild(row);
    }
    return block;
  }

  /** @param {any} item */
  luckDetail(item) {
    if (item.kind === 'runout') {
      const d = Number(item.deviation ?? 0);
      return `实际 ${item.actual} / 期望 ${item.expected}（Δ ${d >= 0 ? '+' : ''}${d}）`;
    }
    const z = Number(item.z ?? 0).toFixed(2);
    if (item.kind === 'winrate') {
      return `实际 ${percent(item.actual, 1)} / 期望 ${percent(item.expected, 1)} · z ${z}（n=${item.n}）`;
    }
    return `实均 ${Number(item.actual).toFixed(2)} / 期望 ${Number(item.expected).toFixed(2)} · z ${z}（n=${item.n}）`;
  }
}
