/**
 * 管理面板（role=admin）：账号列表 / 禁用启用 / 提权降权 / 重置口令 / 审计日志。
 *
 * 注意：这里隐藏什么、禁用什么都只是体验优化，真正的权限在服务端
 * （每个 /auth/admin/* 接口都会再校验一次 role + 令牌版本）。
 *
 * 列表与弹窗的渲染在 admin-users.js / admin-password.js / admin-panels.js。
 */

import { View, button, labelled, node, tag } from './base.js';
import { toast } from '../core/dom.js';
import { PAGE_SIZE, renderUsersList, userRowFor } from './admin-users.js';
import {
  openResetDialog,
  closeResetDialog,
  generatePasswordFor,
  copyPasswordFor,
  submitResetFor,
} from './admin-password.js';
import {
  renderAuditList,
  renderTableList,
  tableCardFor,
  renderStatsList,
  statsRowFor,
} from './admin-panels.js';

const AUDIT_LIMIT = 50;

export class AdminView extends View {
  /**
   * @param {import('../store.js').Store} store
   */
  constructor(store) {
    super(store);
    this.root.classList.add('view-admin');
    this.tab = 'users'; // users | tables | audit
    this.q = '';
    this.offset = 0;
    this.users = [];
    this.total = 0;
    this.loading = false;
    this.tables = [];
    this.stats = [];
    this.auditEntries = [];
    /** @type {any} */
    this.resetTarget = null;
    this.build();
  }

  /**
   * 每次进入：回到账号列表第一页并拉一次最新数据
   * @param {HTMLElement} container
   */
  mount(container) {
    super.mount(container);
    this.tab = 'users';
    this.offset = 0;
    this.renderTabs();
    void this.refreshUsers();
  }

  build() {
    /* 顶栏 */
    const header = node('app-header');
    header.appendChild(tag('h2', 'admin-title', '管理面板'));
    const actions = node('header-actions');
    actions.appendChild(
      button({ label: '返回大厅', className: 'btn-ghost btn-sm', onClick: () => this.store.exitAdmin() }),
    );
    header.appendChild(actions);
    this.root.appendChild(header);

    /* 页签 */
    const tabs = node('admin-tabs');
    this.usersTab = button({ label: '账号', className: 'btn-ghost btn-sm', onClick: () => this.switchTab('users') });
    this.tablesTab = button({ label: '牌桌', className: 'btn-ghost btn-sm', onClick: () => this.switchTab('tables') });
    this.statsTab = button({ label: '统计', className: 'btn-ghost btn-sm', onClick: () => this.switchTab('stats') });
    this.auditTab = button({ label: '审计日志', className: 'btn-ghost btn-sm', onClick: () => this.switchTab('audit') });
    tabs.appendChild(this.usersTab);
    tabs.appendChild(this.tablesTab);
    tabs.appendChild(this.statsTab);
    tabs.appendChild(this.auditTab);
    this.root.appendChild(tabs);

    /* 账号面板 */
    this.usersPanel = node('admin-panel');
    const searchRow = node('admin-search');
    this.searchInput = tag('input', 'input');
    this.searchInput.placeholder = '按昵称搜索';
    this.searchInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') this.doSearch();
    });
    searchRow.appendChild(this.searchInput);
    searchRow.appendChild(button({ label: '搜索', className: 'btn-ghost btn-sm', onClick: () => this.doSearch() }));
    searchRow.appendChild(button({ label: '刷新', className: 'btn-ghost btn-sm', onClick: () => void this.refreshUsers() }));
    this.usersPanel.appendChild(searchRow);

    this.list = node('admin-list');
    this.usersPanel.appendChild(this.list);

    this.pager = node('admin-pager');
    this.prevBtn = button({ label: '上一页', className: 'btn-ghost btn-sm', onClick: () => this.page(-1) });
    this.pageLabel = node('admin-page-label');
    this.nextBtn = button({ label: '下一页', className: 'btn-ghost btn-sm', onClick: () => this.page(1) });
    this.pager.appendChild(this.prevBtn);
    this.pager.appendChild(this.pageLabel);
    this.pager.appendChild(this.nextBtn);
    this.usersPanel.appendChild(this.pager);
    this.root.appendChild(this.usersPanel);

    /* 审计面板 */
    this.auditPanel = node('admin-panel');
    const auditBar = node('admin-search');
    auditBar.appendChild(button({ label: '刷新日志', className: 'btn-ghost btn-sm', onClick: () => void this.refreshAudit() }));
    this.auditPanel.appendChild(auditBar);
    this.auditList = node('admin-list');
    this.auditPanel.appendChild(this.auditList);
    this.root.appendChild(this.auditPanel);

    /* 牌桌面板：所有桌子 + 座位，可解散/踢人 */
    this.tablesPanel = node('admin-panel');
    const tableBar = node('admin-search');
    tableBar.appendChild(
      button({ label: '刷新牌桌', className: 'btn-ghost btn-sm', onClick: () => void this.refreshTables() }),
    );
    tableBar.appendChild(tag('span', 'admin-hint', '解散会立刻踢掉所有人；手牌进行中不能单独踢人'));
    this.tablesPanel.appendChild(tableBar);
    this.tableList = node('admin-list');
    this.tablesPanel.appendChild(this.tableList);
    this.root.appendChild(this.tablesPanel);

    /* 统计面板：每个账号的历史战绩 */
    this.statsPanel = node('admin-panel');
    const statsBar = node('admin-search');
    statsBar.appendChild(
      button({ label: '刷新统计', className: 'btn-ghost btn-sm', onClick: () => void this.refreshStats() }),
    );
    statsBar.appendChild(
      tag('span', 'admin-hint', '入池率=翻前主动投钱；胜率=净赢手数；摊牌率=亮牌手数；摊牌胜率=亮牌且净赢'),
    );
    this.statsPanel.appendChild(statsBar);
    this.statsList = node('admin-list');
    this.statsPanel.appendChild(this.statsList);
    this.root.appendChild(this.statsPanel);

    /* 重置口令弹窗 */
    this.pwOverlay = node('modal-overlay');
    const card = node('modal-card');
    card.appendChild(tag('h3', 'modal-title', '重置口令'));
    this.pwWho = tag('p', 'modal-hint', '');
    card.appendChild(this.pwWho);
    this.pwInput = tag('input', 'input');
    this.pwInput.type = 'password';
    this.pwInput.autocomplete = 'new-password';
    this.pwInput.placeholder = '新口令（至少 8 位，不能是纯数字）';
    this.pwInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') void this.submitReset();
    });
    this.pwField = labelled('新口令', this.pwInput);
    card.appendChild(this.pwField);

    /* 随机生成 + 一次性展示 */
    this.pwTools = node('admin-pw-tools');
    this.pwRandomBtn = button({
      label: '随机生成',
      className: 'btn-ghost btn-sm',
      onClick: () => this.generatePassword(),
    });
    this.pwTools.appendChild(this.pwRandomBtn);
    this.pwTools.appendChild(tag('span', 'admin-hint', '重置后只显示这一次，请复制给玩家'));
    card.appendChild(this.pwTools);

    this.pwDone = node('admin-pw-done hidden');
    this.pwDoneText = tag('div', 'admin-pw-value', '');
    this.pwDone.appendChild(this.pwDoneText);
    const pwDoneRow = node('modal-actions');
    pwDoneRow.appendChild(
      button({ label: '复制口令', className: 'btn-ghost', onClick: () => void this.copyPassword() }),
    );
    pwDoneRow.appendChild(button({ label: '完成', className: 'btn-primary', onClick: () => this.closeReset() }));
    this.pwDone.appendChild(pwDoneRow);
    card.appendChild(this.pwDone);

    this.modalActions = node('modal-actions');
    this.modalActions.appendChild(
      button({ label: '取消', className: 'btn-ghost', onClick: () => this.closeReset() }),
    );
    this.pwSubmit = button({ label: '确认重置', className: 'btn-primary', onClick: () => void this.submitReset() });
    this.modalActions.appendChild(this.pwSubmit);
    card.appendChild(this.modalActions);
    this.pwOverlay.appendChild(card);
    this.pwOverlay.addEventListener('click', (ev) => {
      if (ev.target === this.pwOverlay) this.closeReset();
    });
    this.root.appendChild(this.pwOverlay);

    this.renderTabs();
  }

  /**
   * @param {any} state
   */
  render(state) {
    // 会话续期后角色可能被别的管理员改掉：自动退回大厅
    if (this.isActive && !state.session?.user || (this.isActive && state.session?.user?.role !== 'admin')) {
      if (this.isActive && !this.kicked) {
        this.kicked = true;
        toast('当前账号已不是管理员，返回大厅', 'info');
        setTimeout(() => this.store.exitAdmin(), 0);
      }
    }
  }

  /* ---------------- 页签 ---------------- */

  /** @param {'users'|'tables'|'stats'|'audit'} tab */
  switchTab(tab) {
    this.tab = tab;
    this.renderTabs();
    if (tab === 'audit') void this.refreshAudit();
    if (tab === 'tables') void this.refreshTables();
    if (tab === 'stats') void this.refreshStats();
  }

  renderTabs() {
    this.usersPanel.classList.toggle('hidden', this.tab !== 'users');
    this.tablesPanel.classList.toggle('hidden', this.tab !== 'tables');
    this.statsPanel.classList.toggle('hidden', this.tab !== 'stats');
    this.auditPanel.classList.toggle('hidden', this.tab !== 'audit');
    this.usersTab.classList.toggle('active', this.tab === 'users');
    this.tablesTab.classList.toggle('active', this.tab === 'tables');
    this.statsTab.classList.toggle('active', this.tab === 'stats');
    this.auditTab.classList.toggle('active', this.tab === 'audit');
  }

  /* ---------------- 账号列表 ---------------- */

  doSearch() {
    this.q = this.searchInput.value;
    this.offset = 0;
    void this.refreshUsers();
  }

  /** @param {-1|1} dir */
  page(dir) {
    const next = this.offset + dir * PAGE_SIZE;
    if (next < 0) return;
    if (dir > 0 && next >= this.total) return;
    this.offset = next;
    void this.refreshUsers();
  }

  async refreshUsers() {
    if (this.loading) return;
    this.loading = true;
    const res = await this.store.adminListUsers({ q: this.q, limit: PAGE_SIZE, offset: this.offset });
    this.loading = false;
    if (!res.ok) {
      this.list.textContent = '';
      toast(res.message ?? '加载账号失败', 'error');
      return;
    }
    this.users = res.users;
    this.total = res.total;
    // 最后一页被删空 / 改搜索条件后越界：退回到还能显示数据的位置
    if (!this.users.length && this.offset > 0) {
      this.offset = Math.max(0, this.offset - PAGE_SIZE);
      void this.refreshUsers();
      return;
    }
    this.renderUsers();
  }

  renderUsers() {
    renderUsersList(this);
  }

  /**
   * @param {any} user
   */
  userRow(user) {
    return userRowFor(this, user);
  }

  /**
   * @param {any} user
   * @param {{ role?: 'user'|'admin', disabled?: boolean }} patch
   */
  async updateUser(user, patch) {
    const text = patch.role
      ? patch.role === 'admin'
        ? `把「${user.nickname}」提为管理员？对方会被踢下线，需要用新身份重新登录。`
        : `把「${user.nickname}」降为玩家？对方会被踢下线。`
      : patch.disabled
        ? `禁用「${user.nickname}」？该账号所有登录会立即失效。`
        : `启用「${user.nickname}」？`;
    if (!this.confirm(text)) return;

    const res = await this.store.adminUpdateUser(user.id, patch);
    if (!res.ok) {
      toast(res.message ?? '操作失败', 'error');
      return;
    }
    toast('已保存', 'info');
    void this.refreshUsers();
  }

  /**
   * 高危操作二次确认（测试环境没有 window.confirm 时直接放行）
   * @param {string} text
   */
  confirm(text) {
    return typeof window?.confirm === 'function' ? window.confirm(text) : true;
  }

  /* ---------------- 重置口令 ---------------- */

  /** @param {any} user */
  openReset(user) {
    openResetDialog(this, user);
  }

  closeReset() {
    closeResetDialog(this);
  }

  /** 生成一个随机口令并填进去（改成明文显示，方便复制） */
  generatePassword() {
    generatePasswordFor(this);
  }

  /** 复制弹窗里展示的新口令 */
  async copyPassword() {
    await copyPasswordFor(this);
  }

  async submitReset() {
    await submitResetFor(this);
  }

  /* ---------------- 审计日志 ---------------- */

  async refreshAudit() {
    const res = await this.store.adminAudit(AUDIT_LIMIT);
    if (!res.ok) {
      this.auditList.textContent = '';
      toast(res.message ?? '加载审计日志失败', 'error');
      return;
    }
    this.auditEntries = res.entries;
    this.renderAudit();
  }

  renderAudit() {
    renderAuditList(this);
  }

  /* ---------------- 牌桌管理 ---------------- */

  async refreshTables() {
    const res = await this.store.adminTables();
    if (!res.ok) {
      this.tableList.textContent = '';
      toast(res.message ?? '加载牌桌失败', 'error');
      return;
    }
    this.tables = res.tables;
    this.renderTables();
  }

  renderTables() {
    renderTableList(this);
  }

  /** @param {any} table */
  tableCard(table) {
    tableCardFor(this, table);
  }

  /** @param {any} table */
  async closeTable(table) {
    if (!this.confirm(`解散牌局 #${table.tableId}？房间里所有人会被立刻移出。`)) return;
    const res = await this.store.adminCloseTable(table.tableId);
    if (!res.ok) {
      toast(res.message ?? '解散失败', 'error');
      return;
    }
    toast(`已解散牌局 #${table.tableId}`, 'info');
    void this.refreshTables();
  }

  /**
   * @param {any} table
   * @param {any} seat
   */
  async kickUser(table, seat) {
    if (!this.confirm(`把「${seat.nickname}」踢出牌局 #${table.tableId}？`)) return;
    const res = await this.store.adminKickUser(table.tableId, seat.userId);
    if (!res.ok) {
      toast(res.message ?? '踢人失败', 'error');
      return;
    }
    toast(`已踢出「${seat.nickname}」`, 'info');
    void this.refreshTables();
  }

  /* ---------------- 统计 ---------------- */

  async refreshStats() {
    const res = await this.store.adminStats({ limit: 200 });
    if (!res.ok) {
      this.statsList.textContent = '';
      toast(res.message ?? '加载统计失败', 'error');
      return;
    }
    this.stats = res.stats;
    this.renderStats();
  }

  renderStats() {
    renderStatsList(this);
  }

  /** @param {any} stats */
  statsRow(stats) {
    statsRowFor(this, stats);
  }
}
