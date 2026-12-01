/**
 * 管理面板：审计日志、牌桌、统计的列表渲染。
 */

import { button, node, setDisabled, tag } from './base.js';
import { ago, clock, percent } from '../core/format.js';

/**
 * @param {any} view
 */
export function renderAuditList(view) {
  view.auditList.textContent = '';
  if (!view.auditEntries.length) {
    view.auditList.appendChild(tag('p', 'admin-empty', '还没有审计记录'));
    return;
  }
  for (const entry of view.auditEntries) {
    const row = node('admin-row');
    const info = node('admin-cell');
    const failed = entry.ok === false ? '（失败）' : '';
    info.appendChild(tag('div', 'admin-name', `${entry.action}${failed} · ${entry.nickname ?? '—'}`));
    const when = Number(entry.at ?? 0) || Date.now();
    info.appendChild(tag('div', 'admin-sub', `${clock(when)} · ${ago(when)} · ${entry.ip || '—'}`));
    row.appendChild(info);
    view.auditList.appendChild(row);
  }
}

/**
 * @param {any} view
 */
export function renderTableList(view) {
  view.tableList.textContent = '';
  if (!view.tables.length) {
    view.tableList.appendChild(tag('p', 'admin-empty', '当前没有牌桌'));
    return;
  }
  for (const table of view.tables) view.tableCard(table);
}

/**
 * @param {any} view
 * @param {any} table
 */
export function tableCardFor(view, table) {
  const card = node('admin-table');

  const head = node('admin-row');
  const info = node('admin-cell');
  info.appendChild(tag('div', 'admin-name', `#${table.tableId}`));
  const stateText = table.hasHand ? '牌局进行中' : '空闲';
  info.appendChild(
    tag(
      'div',
      'admin-sub',
      `盲注 ${table.smallBlind}/${table.bigBlind} · ${table.seats.length}/${table.maxSeats} 人 · ${stateText}`,
    ),
  );
  head.appendChild(info);

  const ops = node('admin-actions');
  ops.appendChild(
    button({
      label: '解散牌局',
      className: 'btn-ghost btn-sm admin-close-table',
      onClick: () => void view.closeTable(table),
    }),
  );
  head.appendChild(ops);
  card.appendChild(head);

  for (const seat of table.seats) {
    const line = node('admin-seat');
    const who = node('admin-cell');
    who.appendChild(tag('div', 'admin-sub', `座位 ${seat.seat} · ${seat.nickname}${seat.leaving ? '（离桌中）' : ''}`));
    who.appendChild(tag('div', 'admin-hint', `筹码 ${seat.chips} · ${seat.connected ? '在线' : '掉线'}${seat.ready ? ' · 已准备' : ''}`));
    line.appendChild(who);

    const seatOps = node('admin-actions');
    const kick = button({
      label: '踢出',
      className: 'btn-ghost btn-sm admin-kick',
      onClick: () => void view.kickUser(table, seat),
    });
    if (table.hasHand) {
      setDisabled(kick, true);
      kick.title = '手牌进行中不能踢人（可以先解散牌局）';
    }
    seatOps.appendChild(kick);
    line.appendChild(seatOps);
    card.appendChild(line);
  }

  view.tableList.appendChild(card);
}

/**
 * @param {any} view
 */
export function renderStatsList(view) {
  view.statsList.textContent = '';
  if (!view.stats.length) {
    view.statsList.appendChild(tag('p', 'admin-empty', '还没有人打过牌'));
    return;
  }
  for (const stats of view.stats) view.statsRow(stats);
}

/**
 * @param {any} view
 * @param {any} stats
 */
export function statsRowFor(view, stats) {
  const row = node('admin-row');

  const info = node('admin-cell');
  info.appendChild(tag('div', 'admin-name', String(stats.nickname ?? '')));
  const net = Number(stats.net ?? 0);
  const last = stats.lastPlayedAt ? ` · 最近 ${ago(Number(stats.lastPlayedAt))}` : '';
  info.appendChild(
    tag('div', 'admin-sub', `${stats.hands} 手 · 净 ${net >= 0 ? '+' : ''}${net}${last}`),
  );
  row.appendChild(info);

  const metrics = node('admin-metrics');
  metrics.appendChild(tag('span', 'admin-metric', `入池 ${percent(stats.vpipRate, stats.hands)}`));
  metrics.appendChild(tag('span', 'admin-metric', `胜率 ${percent(stats.winRate, stats.hands)}`));
  metrics.appendChild(tag('span', 'admin-metric', `摊牌 ${percent(stats.showdownRate, stats.hands)}`));
  metrics.appendChild(tag('span', 'admin-metric', `摊牌胜 ${percent(stats.showdownWinRate, stats.showdowns)}`));
  row.appendChild(metrics);

  view.statsList.appendChild(row);
}
