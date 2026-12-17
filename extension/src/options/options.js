/**
 * Options 页面（复古桌面单页四视图）：
 * 全局模式 / 多代理账户 / 站点绑定 / 自动模式清单 / 高级选项。
 * 所有写操作都通过消息交给 service worker，保证状态只有一个权威来源。
 */
import { PROTOCOLS } from '../lib/constants.js';
import { BACKUP_MAX_BYTES, parseBackup } from '../lib/backup.js';
import {
  AUTO_RULES_FILE_MAX_BYTES,
  formatAutoRulesFile,
  mergeAutoRules,
  parseAutoRulesFile,
} from '../lib/autoRules.js';
import {
  isValidRuleText,
  normalizeAutoRules,
  normalizeRule,
  parseIpv4Cidr,
  validateProxy,
} from '../lib/pac.js';
import {
  describeAutoCounts,
  describeAccount,
  describeProxy,
  describeUnmatched,
  escapeHtml,
  levelOfControlText,
  modeById,
  schemeLabel,
} from '../lib/format.js';
import { defaultAccountOf, findAccount, STORAGE_KEY, STATE_VERSION } from '../lib/state.js';
import { RELEASES_PAGE, compareVersions } from '../lib/update.js';
import {
  getLocalePreference,
  initI18n,
  localizeText,
  setLocalePreference,
  t,
} from '../shared/i18n.js';
import { attachOverlayScrollbar } from '../shared/scrollbar.js';

initI18n();

const $ = (id) => document.getElementById(id);

const els = {
  version: $('version'),
  versionFooter: $('versionFooter'),
  statusMode: $('statusMode'),
  statusSummary: $('statusSummary'),
  statusError: $('statusError'),
  statusErrorText: $('statusErrorText'),
  configError: $('configError'),
  configErrorText: $('configErrorText'),
  languageSelect: $('languageSelect'),
  modeOptions: Array.from(document.querySelectorAll('.mode-option')),

  accountCount: $('accountCount'),
  accountList: $('accountList'),
  accountEmpty: $('accountEmpty'),
  accountEditorTitle: $('accountEditorTitle'),
  cancelEditBtn: $('cancelEditBtn'),
  accountName: $('accountName'),
  accountScheme: $('accountScheme'),
  accountHost: $('accountHost'),
  accountPort: $('accountPort'),
  accountUsername: $('accountUsername'),
  accountPassword: $('accountPassword'),
  accountUsernameField: $('accountUsernameField'),
  accountPasswordField: $('accountPasswordField'),
  socks5Notice: $('socks5Notice'),
  socks5Actions: $('socks5Actions'),
  socks5SaveBtn: $('socks5SaveBtn'),
  socks5CancelBtn: $('socks5CancelBtn'),
  accountHint: $('accountHint'),
  saveAccountBtn: $('saveAccountBtn'),
  accountError: $('accountError'),
  accountErrorText: $('accountErrorText'),

  bindingCount: $('bindingCount'),
  bindingList: $('bindingList'),
  bindingEmpty: $('bindingEmpty'),
  bindingPattern: $('bindingPattern'),
  bindingAction: $('bindingAction'),
  bindingAccount: $('bindingAccount'),
  addBindingBtn: $('addBindingBtn'),
  bindingError: $('bindingError'),
  bindingErrorText: $('bindingErrorText'),

  ruleCount: $('ruleCount'),
  directRuleCount: $('directRuleCount'),
  proxyRuleCount: $('proxyRuleCount'),
  directRulesList: $('directRulesList'),
  proxyRulesList: $('proxyRulesList'),
  directRulesEmpty: $('directRulesEmpty'),
  proxyRulesEmpty: $('proxyRulesEmpty'),
  autoUnmatchedNote: $('autoUnmatchedNote'),
  autoUnmatchedBadge: $('autoUnmatchedBadge'),
  unmatchedButtons: Array.from(document.querySelectorAll('[data-auto-unmatched]')),
  targetButtons: Array.from(document.querySelectorAll('[data-auto-target]')),
  batchRules: $('batchRules'),
  addRulesBtn: $('addRulesBtn'),
  exportRulesBtn: $('exportRulesBtn'),
  ruleFileInput: $('ruleFileInput'),
  rulesHint: $('rulesHint'),
  rulesFeedback: $('rulesFeedback'),
  rulesError: $('rulesError'),
  rulesErrorText: $('rulesErrorText'),

  backupAccountCount: $('backupAccountCount'),
  backupBindingCount: $('backupBindingCount'),
  backupRuleCount: $('backupRuleCount'),
  backupIncludeCredentials: $('backupIncludeCredentials'),
  backupExportHint: $('backupExportHint'),
  exportBackupBtn: $('exportBackupBtn'),
  backupFileInput: $('backupFileInput'),
  chooseBackupBtn: $('chooseBackupBtn'),
  backupFileName: $('backupFileName'),
  backupPreview: $('backupPreview'),
  backupFactFile: $('backupFactFile'),
  backupFactVersion: $('backupFactVersion'),
  backupFactSchema: $('backupFactSchema'),
  backupFactTime: $('backupFactTime'),
  backupFactContent: $('backupFactContent'),
  backupFactResult: $('backupFactResult'),
  backupFactChecksum: $('backupFactChecksum'),
  backupWarnings: $('backupWarnings'),
  backupWarningList: $('backupWarningList'),
  backupFeedback: $('backupFeedback'),
  backupError: $('backupError'),
  backupErrorText: $('backupErrorText'),
  importBackupBtn: $('importBackupBtn'),
  snapshotInfo: $('snapshotInfo'),
  restoreSnapshotBtn: $('restoreSnapshotBtn'),

  currentMode: $('currentMode'),
  currentStatus: $('currentStatus'),
  currentProxy: $('currentProxy'),
  configStatusChip: $('configStatusChip'),
  autoGeneralSummary: $('autoGeneralSummary'),
  pacPreview: $('pacPreview'),
  resetBtn: $('resetBtn'),
  aboutVersion: $('aboutVersion'),
  updateMessage: $('updateMessage'),
  updateOkIcon: $('updateOkIcon'),
  updateNotesWrap: $('updateNotesWrap'),
  updateNotes: $('updateNotes'),
  updateHint: $('updateHint'),
  updateReleaseBtn: $('updateReleaseBtn'),
  toast: $('toast'),
};

let state = null;
let diagnostics = {};
let editingAccountId = null;
let accountFormScheme = 'http';
/** 已选择并预检通过的备份：{ fileName, text, meta, warnings } */
let pendingBackup = null;
let toastTimer = null;
const overlayScrollbars = [];

/** 悬浮滚动条：主内容区、三个长列表与 PAC 预览共用同一套滚动条样式。 */
function bindOverlayScrollbars() {
  const content = document.querySelector('.content');
  const split = document.querySelector('.window__body--split');
  if (content && split) overlayScrollbars.push(attachOverlayScrollbar(content, split));

  for (const id of ['accountList', 'bindingList', 'directRulesList', 'proxyRulesList']) {
    const list = document.getElementById(id);
    if (list && list.parentElement) {
      overlayScrollbars.push(attachOverlayScrollbar(list, list.parentElement));
    }
  }

  const pac = document.getElementById('pacPreview');
  if (pac && pac.parentElement) {
    overlayScrollbars.push(attachOverlayScrollbar(pac, pac.parentElement));
  }

  const notes = document.getElementById('updateNotes');
  if (notes && notes.parentElement) {
    overlayScrollbars.push(attachOverlayScrollbar(notes, notes.parentElement));
  }
}

function updateOverlayScrollbars() {
  overlayScrollbars.forEach((bar) => bar.update());
}

const VIEWS = ['accounts', 'sites', 'rules', 'general', 'backup'];

/* ---------------- 基础 ---------------- */

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      if (!response) {
        reject(new Error(t('扩展后台没有响应')));
        return;
      }
      resolve(response);
    });
  });
}

function clockTime() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function hideToast() {
  clearTimeout(toastTimer);
  if (els.toast) els.toast.hidden = true;
}

function toast(message, isError = false) {
  message = localizeText(message);
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('class', 'icon');
  icon.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', isError ? '#i-alert' : '#i-check');
  icon.appendChild(use);
  const text = document.createElement('span');
  text.textContent = `${message} · ${clockTime()}`;
  els.toast.replaceChildren(icon, text);
  els.toast.className = 'toast' + (isError ? ' toast--error' : '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3000);
}

function showError(el, textEl, message) {
  message = localizeText(message);
  if (textEl) textEl.textContent = message || '';
  el.hidden = !message;
}

/* ---------------- 视图与菜单 ---------------- */

function showView(name) {
  if (!VIEWS.includes(name)) name = 'accounts';
  document.querySelectorAll('.options-view').forEach((view) => {
    view.hidden = view.dataset.view !== name;
  });
  document.querySelectorAll('[data-view-link]').forEach((link) => {
    const active = link.dataset.viewLink === name;
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  if (name === 'rules') renderRules();
  if (name === 'backup') refreshSnapshot();
  updateOverlayScrollbars();
}

function bindViewLinks() {
  document.querySelectorAll('[data-view-link]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      showView(link.dataset.viewLink);
    });
  });
  document.querySelectorAll('[data-goto-view]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenus();
      showView(button.dataset.gotoView);
    });
  });
}

/* ---------------- 菜单 ---------------- */

const menuButtons = Array.from(document.querySelectorAll('[data-menu]'));

function panelFor(btn) {
  return document.querySelector(`[data-menu-panel="${btn.dataset.menu}"]`);
}

function closeMenus() {
  menuButtons.forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
    const panel = panelFor(btn);
    if (panel) panel.hidden = true;
  });
}

function openMenu(btn) {
  closeMenus();
  const panel = panelFor(btn);
  if (!panel) return;
  btn.setAttribute('aria-expanded', 'true');
  panel.hidden = false;
}

function bindMenus() {
  menuButtons.forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = btn.getAttribute('aria-expanded') === 'true';
      if (open) closeMenus();
      else openMenu(btn);
    });
    btn.addEventListener('mouseenter', () => {
      if (menuButtons.some((item) => item.getAttribute('aria-expanded') === 'true')) openMenu(btn);
    });
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.menubar')) closeMenus();
  });
}

/* ---------------- 对话框 ---------------- */

function openDialog(name) {
  const dialog = document.querySelector(`[data-dialog="${name}"]`);
  if (!dialog) return;
  closeMenus();
  dialog.hidden = false;
  const focusable = [...dialog.querySelectorAll('button')].find((btn) => !btn.hidden && !btn.disabled);
  if (focusable) focusable.focus();
}

function closeDialogs() {
  document.querySelectorAll('.dialog-backdrop').forEach((dialog) => {
    dialog.hidden = true;
  });
}

function bindDialogs() {
  document.querySelectorAll('[data-dialog-close]').forEach((btn) => btn.addEventListener('click', closeDialogs));
  document.querySelectorAll('.dialog-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeDialogs();
    });
  });
}

function confirmAction({ title, message, confirmLabel = t('删除'), onConfirm }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML = `
    <div class="window dialog" role="dialog" aria-modal="true">
      <div class="titlebar"><span class="titlebar__title"></span></div>
      <div class="dialog__body">
        <p class="dialog__text"></p>
        <div class="dialog__actions">
          <button type="button" class="btn" data-confirm-cancel>${t('取消')}</button>
          <button type="button" class="btn btn--danger" data-confirm-ok></button>
        </div>
      </div>
    </div>`;
  backdrop.querySelector('.titlebar__title').textContent = title;
  backdrop.querySelector('.dialog__text').textContent = message;
  backdrop.querySelector('[data-confirm-ok]').textContent = confirmLabel;
  const close = () => backdrop.remove();
  backdrop.querySelector('[data-confirm-cancel]').addEventListener('click', close);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.querySelector('[data-confirm-ok]').addEventListener('click', () => {
    close();
    onConfirm();
  });
  document.body.appendChild(backdrop);
  backdrop.querySelector('[data-confirm-cancel]').focus();
}

/* ---------------- 渲染 ---------------- */

function renderStatus() {
  if (!state) return;
  const defaultAccount = defaultAccountOf(state);
  const modeLabel = modeById(state.mode).label;
  const level = diagnostics.levelOfControl || 'unknown';
  if (els.currentMode) els.currentMode.textContent = modeLabel;
  if (els.currentProxy) els.currentProxy.textContent = defaultAccount ? describeAccount(defaultAccount) : '—';
  if (els.currentStatus) els.currentStatus.textContent = levelOfControlText(level);
  if (els.configStatusChip) {
    els.configStatusChip.textContent = levelOfControlText(level);
    els.configStatusChip.dataset.level = level;
  }
  if (els.statusMode) els.statusMode.textContent = modeLabel;
  if (els.autoGeneralSummary) {
    els.autoGeneralSummary.textContent = t(
      '当前自动模式：{counts} · 未匹配 {unmatched} · 站点绑定 {bindings}',
      {
        counts: describeAutoCounts(state.auto),
        unmatched: describeUnmatched(state.auto && state.auto.unmatched),
        bindings: (state.bindings || []).length,
      },
    );
  }

  els.modeOptions.forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.mode === state.mode));
  });
  // 没有代理账户时，「自动 / 代理」没有意义：禁用对应模式卡，避免切换到无可用链路的状态。
  const hasAccounts = (state.accounts || []).length > 0;
  els.modeOptions.forEach((btn) => {
    const needsAccount = btn.dataset.mode !== 'direct';
    btn.disabled = !hasAccounts && needsAccount;
    if (btn.disabled) btn.title = t('请先添加代理账户');
    else btn.removeAttribute('title');
  });

  let error = '';
  if (state.lastError && state.lastError.message) error = localizeText(state.lastError.message);
  else if (level !== 'controlled_by_this_extension' && level !== 'unknown') {
    error = t('代理设置未被本扩展接管（{level}），可能被其他代理扩展或系统策略覆盖。', {
      level: levelOfControlText(level),
    });
  }
  showError(els.statusError, els.statusErrorText, error);
  if (els.configError) {
    els.configErrorText.textContent = error;
    els.configError.hidden = !error;
  }

  const counts = {
    accounts: (state.accounts || []).length,
    bindings: (state.bindings || []).length,
  };
  if (els.statusSummary) {
    els.statusSummary.textContent = t(
      '默认账户：{account} · 账户 {accounts} · 绑定 {bindings} · {counts} · 未匹配：{unmatched}',
      {
        account: defaultAccount ? defaultAccount.name : t('未设置'),
        accounts: counts.accounts,
        bindings: counts.bindings,
        counts: describeAutoCounts(state.auto),
        unmatched: describeUnmatched(state.auto && state.auto.unmatched),
      },
    );
  }
}

function makeButton(label, className, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function renderAccounts() {
  const accounts = state.accounts || [];
  els.accountCount.textContent = String(accounts.length);
  els.accountList.textContent = '';
  if (els.accountEmpty) els.accountEmpty.hidden = accounts.length > 0;
  els.accountList.hidden = accounts.length === 0;
  if (!accounts.length) return;

  for (const account of accounts) {
    const row = document.createElement('div');
    row.className = 'list__row list__row--account account-item';
    row.dataset.accountId = account.id;
    const isDefault = account.id === state.defaultAccountId;

    const radioLabel = document.createElement('label');
    radioLabel.className = 'radio radio--dot';
    radioLabel.title = t('设为默认账户');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'defaultAccount';
    radio.checked = isDefault;
    radio.addEventListener('change', () => setDefaultAccount(account.id));
    const dot = document.createElement('span');
    dot.className = 'radio__dot';
    dot.setAttribute('aria-hidden', 'true');
    radioLabel.append(radio, dot);

    const main = document.createElement('div');
    main.className = 'list-main';
    const title = document.createElement('div');
    title.className = 'list-title';
    title.append(document.createTextNode(account.name));
    if (isDefault) {
      const badge = document.createElement('span');
      badge.className = 'badge-default';
      badge.textContent = t('默认');
      title.append(badge);
    }
    const schemeChip = document.createElement('span');
    schemeChip.className = 'chip';
    schemeChip.textContent = schemeLabel(account.scheme);
    title.append(schemeChip);
    const meta = document.createElement('div');
    meta.className = 'list-meta';
    if (account.scheme === 'socks5') {
      meta.textContent = t('{host}:{port} · 仅无认证（协议不支持用户名 / 密码）', {
        host: account.host,
        port: account.port,
      });
    } else {
      meta.textContent =
        `${account.host}:${account.port}` +
        (account.username ? ` · ${t('认证用户：{username}', { username: account.username })}` : '');
    }
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'list-actions';
    actions.append(
      makeButton(t('编辑'), 'btn btn--sm', () => beginEditAccount(account)),
      makeButton(t('删除'), 'btn btn--sm btn--danger', () => deleteAccount(account)),
    );

    row.append(radioLabel, main, actions);
    els.accountList.append(row);
  }
}

function accountOptionsHtml() {
  const accounts = state.accounts || [];
  const options = [`<option value="default">${t('走默认')}</option>`];
  for (const account of accounts) {
    options.push(
      `<option value="${escapeHtml(account.id)}">${escapeHtml(account.name)} · ${escapeHtml(describeProxy(account))}</option>`,
    );
  }
  return options.join('');
}

function renderBindingAccountSelect() {
  if (!els.bindingAccount) return;
  const current = els.bindingAccount.value || 'default';
  els.bindingAccount.innerHTML = accountOptionsHtml();
  if ([...els.bindingAccount.options].some((option) => option.value === current)) {
    els.bindingAccount.value = current;
  }
  els.bindingAccount.disabled = els.bindingAction.value !== 'proxy';
}

function renderBindings() {
  const bindings = state.bindings || [];
  els.bindingCount.textContent = String(bindings.length);
  els.bindingList.textContent = '';
  if (els.bindingEmpty) els.bindingEmpty.hidden = bindings.length > 0;
  els.bindingList.hidden = bindings.length === 0;
  if (!bindings.length) return;

  for (const binding of bindings) {
    const row = document.createElement('div');
    row.className = 'list__row list__row--account binding-item';
    row.dataset.pattern = binding.pattern;

    const main = document.createElement('div');
    main.className = 'list-main';
    const title = document.createElement('div');
    title.className = 'list-title';
    const pattern = document.createElement('span');
    pattern.className = 'list-title__pattern';
    pattern.textContent = binding.pattern;
    const chip = document.createElement('span');
    chip.className = `chip ${binding.action === 'proxy' ? 'chip--primary' : ''}`;
    chip.textContent = binding.action === 'direct' ? t('直连') : t('代理');
    title.append(pattern, chip);
    if (binding.action === 'proxy' && binding.accountId && binding.accountId !== 'default') {
      const account = findAccount(state, binding.accountId);
      if (account) {
        const accountChip = document.createElement('span');
        accountChip.className = 'chip';
        accountChip.textContent = account.name;
        title.append(accountChip);
      }
    }
    const meta = document.createElement('div');
    meta.className = 'list-meta';
    if (binding.action === 'proxy') {
      const account =
        binding.accountId && binding.accountId !== 'default'
          ? findAccount(state, binding.accountId)
          : defaultAccountOf(state);
      meta.textContent = t('使用账户：{account}', {
        account: account ? describeAccount(account) : t('默认账户（未找到）'),
      });
    } else {
      meta.textContent = t('匹配的站点直接连接，不使用代理');
    }
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'list-actions';
    actions.append(makeButton(t('删除'), 'btn btn--sm btn--danger', () => deleteBinding(binding)));

    row.append(main, actions);
    els.bindingList.append(row);
  }
}

/* ---------------- 自动模式清单 ---------------- */

/** 批量添加的目标清单；默认添到代理清单。 */
let ruleTarget = 'proxy';
/** 规则写操作串行锁：避免第一次保存尚未返回时第二次仍用旧 state 整表覆盖。 */
let rulesBusy = false;

function ruleTypeLabel(rule) {
  if (rule === '*') return t('全部域名');
  if (rule.includes('/')) return parseIpv4Cidr(rule) ? 'CIDR' : 'IPv4 CIDR';
  if (rule.includes(':')) return t('精确地址');
  if (rule.startsWith('*.')) return t('仅子域');
  if (rule.includes('*')) return t('通配符');
  return t('根域及子域');
}

function autoSnapshot() {
  return normalizeAutoRules(state && state.auto ? state.auto : {});
}

/** 规则写操作的前置检查：state 首次加载完成前、或已有保存进行中时拒绝新操作。 */
function canStartRulesMutation() {
  if (!state) {
    toast(t('设置尚未加载完成，请稍候再试'), true);
    return false;
  }
  if (rulesBusy) {
    toast(t('正在保存清单，请稍候…'), true);
    return false;
  }
  return true;
}

async function runRulesMutation(task) {
  if (!canStartRulesMutation()) return undefined;
  rulesBusy = true;
  try {
    return await task();
  } finally {
    rulesBusy = false;
  }
}

/**
 * 解析批量输入的一行/多行规则。existing 只传“目标清单”的现有规则；
 * 另一清单中已有的规则会按“移动”处理，不算重复。
 */
function parseRuleInput(text, existingRules) {
  const existing = new Set((existingRules || []).map((rule) => rule.toLowerCase()));
  const seen = new Set();
  const accepted = [];
  const invalidItems = [];
  let duplicates = 0;
  let invalid = 0;
  String(text)
    .split(/[\n,，;；]+/)
    .forEach((part) => {
      const raw = part.trim();
      if (!raw || raw.startsWith('#') || raw.startsWith('//')) return;
      const rule = normalizeRule(raw);
      if (!rule || !isValidRuleText(raw)) {
        invalid += 1;
        if (invalidItems.length < 3) invalidItems.push(raw);
        return;
      }
      if (existing.has(rule) || seen.has(rule)) {
        duplicates += 1;
        return;
      }
      seen.add(rule);
      accepted.push(rule);
    });
  return { accepted, duplicates, invalid, invalidItems };
}

function setRulesFeedback(detail) {
  detail = localizeText(detail);
  const hasDetail = Boolean(detail);
  if (hasDetail) hideToast();
  if (els.rulesFeedback) els.rulesFeedback.hidden = !hasDetail;
  if (els.rulesError) els.rulesError.hidden = !hasDetail;
  if (els.rulesErrorText) els.rulesErrorText.textContent = hasDetail ? detail : '';
}

function createAutoRuleRow(rule, action, index) {
  const row = document.createElement('div');
  row.className = 'auto-rule-row';
  row.dataset.rule = rule;
  row.dataset.action = action;
  const num = document.createElement('span');
  num.className = 'auto-rule-row__index';
  num.textContent = String(index + 1).padStart(2, '0');
  const value = document.createElement('span');
  value.className = 'auto-rule-row__value';
  value.textContent = rule;
  value.title = rule;
  const kind = document.createElement('span');
  kind.className = 'auto-kind';
  kind.textContent = ruleTypeLabel(rule);
  const actions = document.createElement('div');
  actions.className = 'auto-rule-row__actions';
  const other = action === 'direct' ? 'proxy' : 'direct';
  const move = makeButton(t(action === 'direct' ? '移到代理' : '移到直连'), 'auto-mini-btn', () =>
    moveRule(rule, action, other),
  );
  move.title = t('将 {rule} 移到{list}清单', {
    rule,
    list: other === 'direct' ? t('直连') : t('代理'),
  });
  const del = makeButton(t('删除'), 'auto-mini-btn auto-mini-btn--danger', () => deleteRule(rule, action));
  del.title = t('从清单删除');
  actions.append(move, del);
  row.append(num, value, kind, actions);
  return row;
}

function renderRuleList(container, emptyEl, rules, action) {
  if (!container) return;
  container.textContent = '';
  container.hidden = rules.length === 0;
  if (emptyEl) emptyEl.hidden = rules.length > 0;
  rules.forEach((rule, index) => container.append(createAutoRuleRow(rule, action, index)));
}

function renderRules() {
  if (!els.directRulesList || !els.proxyRulesList) return;
  const auto = autoSnapshot();
  if (els.ruleCount) els.ruleCount.textContent = describeAutoCounts(auto);
  if (els.directRuleCount) els.directRuleCount.textContent = String(auto.direct.length);
  if (els.proxyRuleCount) els.proxyRuleCount.textContent = String(auto.proxy.length);
  els.unmatchedButtons.forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.autoUnmatched === auto.unmatched));
  });
  els.targetButtons.forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.autoTarget === ruleTarget));
  });
  if (els.autoUnmatchedNote) {
    const account = defaultAccountOf(state);
    els.autoUnmatchedNote.textContent =
      auto.unmatched === 'proxy'
        ? t('未命中任何规则的域名走默认账户：{account}。', {
            account: account ? account.name : t('默认账户'),
          })
        : t('未命中任何规则的域名直接连接，不经过代理。');
  }
  if (els.autoUnmatchedBadge) {
    els.autoUnmatchedBadge.textContent =
      auto.unmatched === 'proxy'
        ? t('当前：未匹配 → 代理{account}', {
            account: defaultAccountOf(state) ? ' · ' + defaultAccountOf(state).name : '',
          })
        : t('当前：未匹配 → 直连');
  }
  renderRuleList(els.directRulesList, els.directRulesEmpty, auto.direct, 'direct');
  renderRuleList(els.proxyRulesList, els.proxyRulesEmpty, auto.proxy, 'proxy');
  updateRulesHint();
}

function updateRulesHint() {
  if (!els.rulesHint) return;
  const text = (els.batchRules && els.batchRules.value) || '';
  const auto = autoSnapshot();
  const targetLabel = ruleTarget === 'direct' ? t('直连') : t('代理');
  if (!text.trim()) {
    els.rulesHint.textContent = t(
      '将向「{target}」清单添加 0 条；同一规则只能在一个清单，已在另一清单时会移动。',
      { target: targetLabel },
    );
    return;
  }
  const other = ruleTarget === 'direct' ? 'proxy' : 'direct';
  const result = parseRuleInput(text, auto[ruleTarget]);
  const moveCount = result.accepted.filter((rule) => auto[other].includes(rule)).length;
  const addCount = result.accepted.length - moveCount;
  const moveText = moveCount
    ? t('，从{list}清单移动 {count} 条', {
        list: other === 'direct' ? t('直连') : t('代理'),
        count: moveCount,
      })
    : '';
  const invalidText = result.invalid
    ? t('，{count} 条无法识别{items}', {
        count: result.invalid,
        items: result.invalidItems.length ? t('（{items}）', { items: result.invalidItems.join(t('、')) }) : '',
      })
    : '';
  els.rulesHint.textContent = t(
    '将向「{target}」清单添加 {add} 条{moveText}；跳过 {duplicates} 条重复{invalidText}。',
    {
      target: targetLabel,
      add: addCount,
      moveText,
      duplicates: result.duplicates,
      invalidText,
    },
  );
}

async function persistRules(autoInput) {
  const auto = normalizeAutoRules(autoInput);
  let res;
  try {
    res = await send({
      type: 'SET_AUTO_RULES',
      auto: { direct: auto.direct, proxy: auto.proxy },
    });
  } catch (err) {
    await refresh().catch(() => {});
    throw err;
  }
  if (!res || !res.ok) {
    await refresh().catch(() => {});
    throw new Error(localizeText(res && res.error) || t('保存自动模式清单失败'));
  }
  if (res.state) state = res.state;
  await refresh();
}

async function addRulesFromText(text) {
  const auto = autoSnapshot();
  const target = ruleTarget;
  const other = target === 'direct' ? 'proxy' : 'direct';
  const result = parseRuleInput(text, auto[target]);
  if (!result.accepted.length) {
    const detail = result.invalid
      ? t('无法识别 {count} 条规则：支持域名、*.example.com、*keyword*、IPv4 CIDR 与精确 IPv6。', {
          count: result.invalid,
        })
      : t('输入的 {count} 条规则已在目标清单中，没有新增。', { count: result.duplicates });
    setRulesFeedback(detail);
    return false;
  }
  const moveCount = result.accepted.filter((rule) => auto[other].includes(rule)).length;
  const addCount = result.accepted.length - moveCount;
  const next = { unmatched: auto.unmatched, direct: [...auto.direct], proxy: [...auto.proxy] };
  const movedSet = new Set(result.accepted);
  next[other] = next[other].filter((rule) => !movedSet.has(rule));
  for (const rule of result.accepted) {
    if (!next[target].includes(rule)) next[target].push(rule);
  }
  try {
    await persistRules(next);
  } catch (err) {
    setRulesFeedback(err.message);
    return false;
  }
  setRulesFeedback('');
  const skipped = result.duplicates + result.invalid;
  toast(
    t('已添加 {count} 条到「{target}」清单{move}{skipped}', {
      count: addCount,
      target: target === 'direct' ? t('直连') : t('代理'),
      move: moveCount ? t('，移动 {count} 条', { count: moveCount }) : '',
      skipped: skipped ? t('，跳过 {count} 条重复 / 无效', { count: skipped }) : '',
    }),
  );
  return true;
}

async function addBatchRules() {
  const text = (els.batchRules && els.batchRules.value) || '';
  if (!text.trim()) {
    setRulesFeedback(t('请输入规则，可用逗号或换行分隔多条。'));
    els.batchRules.focus();
    return;
  }
  await runRulesMutation(async () => {
    const ok = await addRulesFromText(text);
    if (ok) {
      els.batchRules.value = '';
      updateRulesHint();
    }
  });
  els.batchRules.focus();
}

function setRuleTarget(target) {
  ruleTarget = target === 'direct' ? 'direct' : 'proxy';
  els.targetButtons.forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.autoTarget === ruleTarget));
  });
  updateRulesHint();
}

async function setUnmatched(unmatched) {
  if (!canStartRulesMutation()) return;
  const auto = autoSnapshot();
  if (auto.unmatched === unmatched) return;
  await runRulesMutation(async () => {
    try {
      const res = await send({ type: 'SET_AUTO_UNMATCHED', unmatched });
      if (!res || !res.ok) {
        toast(localizeText(res && res.error) || t('保存未匹配默认走向失败'), true);
        await refresh();
        return;
      }
      if (res.state) state = res.state;
      await refresh();
      toast(t('未匹配域名默认改为「{unmatched}」', { unmatched: describeUnmatched(unmatched) }));
    } catch (err) {
      toast(err.message, true);
      await refresh().catch(() => {});
    }
  });
}

async function moveRule(rule, fromAction, toAction) {
  if (!canStartRulesMutation()) return;
  await runRulesMutation(async () => {
    const auto = autoSnapshot();
    const source = fromAction === 'direct' ? 'direct' : 'proxy';
    const dest = toAction === 'direct' ? 'direct' : 'proxy';
    const next = { unmatched: auto.unmatched, direct: [...auto.direct], proxy: [...auto.proxy] };
    next[source] = next[source].filter((item) => item !== rule);
    if (!next[dest].includes(rule)) next[dest].push(rule);
    try {
      await persistRules(next);
      setRulesFeedback('');
      toast(
        t('已将 {rule} 移到{list}清单', {
          rule,
          list: dest === 'direct' ? t('直连') : t('代理'),
        }),
      );
    } catch (err) {
      setRulesFeedback(err.message);
    }
  });
}

function deleteRule(rule, action) {
  if (!canStartRulesMutation()) return;
  confirmAction({
    title: t('删除自动模式规则'),
    message: t('确定从「{list}」清单删除「{rule}」吗？删除后该域名会按其它命中规则或未匹配默认走向处理。', {
      list: action === 'direct' ? t('直连') : t('代理'),
      rule,
    }),
    onConfirm: async () => {
      await runRulesMutation(async () => {
        const auto = autoSnapshot();
        const next = { unmatched: auto.unmatched, direct: [...auto.direct], proxy: [...auto.proxy] };
        const list = action === 'direct' ? 'direct' : 'proxy';
        next[list] = next[list].filter((item) => item !== rule);
        try {
          await persistRules(next);
          setRulesFeedback('');
          toast(t('已删除规则「{rule}」', { rule }));
        } catch (err) {
          setRulesFeedback(err.message);
        }
      });
    },
  });
}

async function importRulesFile(file) {
  if (!file) return;
  if (!canStartRulesMutation()) {
    if (els.ruleFileInput) els.ruleFileInput.value = '';
    return;
  }
  await runRulesMutation(async () => {
    try {
      if (file.size > AUTO_RULES_FILE_MAX_BYTES) {
        setRulesFeedback(
          t('文件「{file}」无法导入：文件过大（超过 1 MB），请确认选择的是新版自动模式清单文本。', {
            file: file.name,
          }),
        );
        return;
      }
      const text = await file.text();
      const parsed = parseAutoRulesFile(text);
      if (!parsed.ok) {
        setRulesFeedback(t('文件「{file}」无法导入：{error}', { file: file.name, error: localizeText(parsed.error) }));
        return;
      }
      const merged = mergeAutoRules(state && state.auto, parsed.auto);
      try {
        await persistRules(merged.auto);
      } catch (err) {
        setRulesFeedback(err.message);
        return;
      }
      setRulesFeedback('');
      toast(
        t('已导入新版清单：新增 {added} 条{moved}{duplicates}', {
          added: merged.added,
          moved: merged.moved ? t('，移动 {count} 条', { count: merged.moved }) : '',
          duplicates: merged.duplicates ? t('，跳过重复 {count} 条', { count: merged.duplicates }) : '',
        }),
      );
    } catch (err) {
      setRulesFeedback(t('读取清单文件失败：{error}', { error: err.message }));
    } finally {
      if (els.ruleFileInput) els.ruleFileInput.value = '';
    }
  });
}

function exportRules() {
  if (!canStartRulesMutation()) return;
  const auto = autoSnapshot();
  const content = formatAutoRulesFile(auto);
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'proxy-router-auto-rules-v2.txt';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(
    t('已导出新版清单（直连 {direct} / 代理 {proxy}）', {
      direct: auto.direct.length,
      proxy: auto.proxy.length,
    }),
  );
}

/* ---------------- 备份与恢复 ---------------- */

/** 当前扩展版本（来自 manifest，与背景 / 备份信封里的一致）。 */
function currentVersion() {
  try {
    return String(chrome.runtime.getManifest().version || '');
  } catch {
    return '';
  }
}

function formatDateTime(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return t('未知');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('未知');
  const pad = (item) => String(item).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function formatFileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return t('{size} 字节', { size });
}

/** 备份来源版本与当前版本的关系（仅用于展示，真正的拦截在 backup.js / 后台）。 */
function describeSourceVersion(version, current) {
  if (!version) return current ? t('未记录（当前 v{version}）', { version: current }) : t('未记录');
  if (!current) return `v${version}`;
  const compared = compareVersions(version, current);
  if (compared === 0) return t('v{version} · 与当前一致', { version });
  if (compared > 0) {
    return t('v{version} · 高于当前 v{current}（新增设置会被忽略）', { version, current });
  }
  return t('v{version} · 低于当前 v{current}', { version, current });
}

function describeDataVersion(version, current) {
  if (!version) return t('未记录');
  if (!current || version === current) return t('v{version} · 与当前一致', { version });
  if (version > current) return t('v{version} · 高于当前 v{current}', { version, current });
  return t('v{version} · 低于当前 v{current}（不再兼容）', { version, current });
}

function describeChecksum(meta) {
  if (meta.checksumOk === true) return t('通过（SHA-256）');
  if (meta.checksumOk === false) return t('不一致（文件可能被修改或损坏）');
  return t('未记录（无法校验完整性）');
}

function renderBackup() {
  if (!state) return;
  const accounts = state.accounts || [];
  if (els.backupAccountCount) els.backupAccountCount.textContent = String(accounts.length);
  if (els.backupBindingCount) els.backupBindingCount.textContent = String((state.bindings || []).length);
  if (els.backupRuleCount) els.backupRuleCount.textContent = describeAutoCounts(state.auto);
  updateBackupExportHint();
}

function updateBackupExportHint() {
  if (!els.backupExportHint || !state) return;
  const accounts = state.accounts || [];
  const authCount = accounts.filter((account) => account.username).length;
  const include = els.backupIncludeCredentials ? els.backupIncludeCredentials.checked : true;
  const head = t(
    '将导出「{mode}」模式、账户 {accounts} 个（含凭据 {auth} 个）、站点绑定 {bindings} 条、自动模式清单（{counts}）。',
    {
      mode: modeById(state.mode).label,
      accounts: accounts.length,
      auth: authCount,
      bindings: (state.bindings || []).length,
      counts: describeAutoCounts(state.auto),
    },
  );
  els.backupExportHint.textContent =
    head +
    (include
      ? t('HTTP / HTTPS 账户的用户名与密码会以明文写入文件（SOCKS5 仅无认证，不含凭据）。')
      : t('不包含 HTTP / HTTPS 用户名与密码；需要认证的代理在导入后要重新填写凭据。'));
}

async function exportBackup() {
  const includeCredentials = els.backupIncludeCredentials
    ? els.backupIncludeCredentials.checked
    : true;
  try {
    const res = await send({ type: 'EXPORT_BACKUP', includeCredentials });
    if (!res || !res.ok) {
      toast(localizeText(res && res.error) || t('导出备份失败'), true);
      return;
    }
    const blob = new Blob([res.text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = res.filename || 'proxy-router-backup.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t('已导出备份 {filename}', { filename: res.filename }));
  } catch (err) {
    toast(err.message, true);
  }
}

function resetBackupSelection() {
  pendingBackup = null;
  if (els.backupPreview) els.backupPreview.hidden = true;
  if (els.backupWarnings) els.backupWarnings.hidden = true;
  if (els.backupWarningList) els.backupWarningList.textContent = '';
  if (els.backupFeedback) els.backupFeedback.hidden = true;
  showError(els.backupError, els.backupErrorText, '');
  if (els.importBackupBtn) els.importBackupBtn.disabled = true;
}

function showBackupError(message) {
  resetBackupSelection();
  if (els.backupFeedback) els.backupFeedback.hidden = false;
  showError(els.backupError, els.backupErrorText, message);
}

function renderBackupWarnings(warnings) {
  if (!els.backupWarnings || !els.backupWarningList) return;
  els.backupWarningList.textContent = '';
  for (const warning of warnings || []) {
    const item = document.createElement('li');
    item.textContent = localizeText(warning.message);
    els.backupWarningList.append(item);
  }
  els.backupWarnings.hidden = !(warnings && warnings.length);
}

function renderBackupPreview(pending) {
  if (!els.backupPreview) return;
  const { fileName, meta } = pending;
  const counts = meta.counts;
  const current = currentVersion();
  if (els.backupFactFile) els.backupFactFile.textContent = fileName;
  if (els.backupFactVersion) {
    els.backupFactVersion.textContent = describeSourceVersion(meta.extensionVersion, current);
  }
  if (els.backupFactSchema) {
    els.backupFactSchema.textContent = describeDataVersion(meta.stateVersion, STATE_VERSION);
  }
  if (els.backupFactTime) els.backupFactTime.textContent = formatDateTime(meta.createdAt);
  if (els.backupFactContent) {
    els.backupFactContent.textContent = t(
      '账户 {accounts}（含凭据 {auth}） · 站点绑定 {bindings} · 清单 直连 {direct} / 代理 {proxy}',
      {
        accounts: counts.accounts,
        auth: counts.authAccounts,
        bindings: counts.bindings,
        direct: counts.directRules || 0,
        proxy: counts.proxyRules || 0,
      },
    );
  }
  if (els.backupFactResult) {
    els.backupFactResult.textContent = t('{mode}模式 · 默认账户 {account}', {
      mode: modeById(meta.mode).label,
      account: meta.defaultAccountName || t('未设置'),
    });
  }
  if (els.backupFactChecksum) els.backupFactChecksum.textContent = describeChecksum(meta);
  els.backupPreview.hidden = false;
  renderBackupWarnings(pending.warnings);
  if (els.importBackupBtn) els.importBackupBtn.disabled = false;
}

function chooseBackupFile() {
  if (els.backupFileInput) els.backupFileInput.click();
}

async function loadBackupFile(file) {
  if (!file) return;
  if (els.backupFileName) els.backupFileName.textContent = file.name;
  resetBackupSelection();
  if (file.size > BACKUP_MAX_BYTES) {
    showBackupError(
      t('文件「{file}」有 {size}，超过备份文件上限（8 MB），可能不是配置备份。', {
        file: file.name,
        size: formatFileSize(file.size),
      }),
    );
    return;
  }

  let text = '';
  try {
    text = await file.text();
  } catch (err) {
    showBackupError(t('读取文件失败：{error}', { error: err && err.message ? err.message : String(err) }));
    return;
  }

  // 预检只用于展示：真正的版本校验在后台导入时再执行一次，避免 UI 校验被绕过。
  const parsed = await parseBackup(text, { currentExtensionVersion: currentVersion() });
  if (!parsed.ok) {
    showBackupError(localizeText(parsed.error));
    return;
  }
  pendingBackup = { fileName: file.name, text, meta: parsed.meta, warnings: parsed.warnings };
  renderBackupPreview(pendingBackup);
}

function importBackup() {
  if (!pendingBackup) {
    showBackupError(t('请先选择要导入的备份文件。'));
    return;
  }
  const { fileName, text, meta } = pendingBackup;
  const counts = meta.counts;
  confirmAction({
    title: t('导入配置备份'),
    message: t(
      '将用「{file}」覆盖本机当前配置：{mode}模式、账户 {accounts} 个（含凭据 {auth} 个）、站点绑定 {bindings} 条、清单 直连 {direct} / 代理 {proxy} 条。覆盖前的配置会保存为快照，导入后可一键撤销。',
      {
        file: fileName,
        mode: modeById(meta.mode).label,
        accounts: counts.accounts,
        auth: counts.authAccounts,
        bindings: counts.bindings,
        direct: counts.directRules || 0,
        proxy: counts.proxyRules || 0,
      },
    ),
    confirmLabel: t('覆盖导入'),
    onConfirm: async () => {
      try {
        const res = await send({ type: 'IMPORT_BACKUP', text });
        if (!res || !res.ok) {
          const message = localizeText(res && res.error) || t('导入失败');
          showBackupError(message);
          toast(message, true);
          return;
        }
        if (res.state) state = res.state;
        editingAccountId = null;
        resetAccountForm();
        resetBackupSelection();
        if (els.backupFileName) els.backupFileName.textContent = t('尚未选择文件');
        await refresh();
        await refreshSnapshot();
        if (res.applied === false) {
          toast(
            t('配置已导入，但代理设置未生效：{error}', {
              error: localizeText(res.error) || t('未知原因'),
            }),
            true,
          );
          return;
        }
        const applied = res.counts || counts;
        toast(
          t('已导入配置：账户 {accounts} · 绑定 {bindings} · 清单 直连 {direct} / 代理 {proxy}', {
            accounts: applied.accounts,
            bindings: applied.bindings,
            direct: applied.directRules || 0,
            proxy: applied.proxyRules || 0,
          }),
        );
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
}

async function refreshSnapshot() {
  try {
    const res = await send({ type: 'GET_BACKUP_SNAPSHOT' });
    if (!res || !res.ok) return;
    const snapshot = res.snapshot;
    if (!snapshot) {
      if (els.snapshotInfo) {
        els.snapshotInfo.textContent = res.problem
          ? t('上一次导入前的快照无法读取：{problem}', { problem: localizeText(res.problem) })
          : t('还没有导入记录。导入配置前会自动保存一份当前配置快照。');
      }
      if (els.restoreSnapshotBtn) els.restoreSnapshotBtn.disabled = true;
      return;
    }
    const counts = snapshot.counts || {
      accounts: 0,
      authAccounts: 0,
      bindings: 0,
      rules: 0,
      directRules: 0,
      proxyRules: 0,
    };
    if (els.snapshotInfo) {
      els.snapshotInfo.textContent = t(
        '{time} · {mode}模式 · 账户 {accounts}（含凭据 {auth}） · 站点绑定 {bindings} · 清单 直连 {direct} / 代理 {proxy}',
        {
          time: formatDateTime(snapshot.createdAt),
          mode: modeById(snapshot.mode).label,
          accounts: counts.accounts,
          auth: counts.authAccounts,
          bindings: counts.bindings,
          direct: counts.directRules || 0,
          proxy: counts.proxyRules || 0,
        },
      );
    }
    if (els.restoreSnapshotBtn) els.restoreSnapshotBtn.disabled = false;
  } catch {
    /* 快照只是辅助信息，读取失败不打断其它操作 */
  }
}

function restoreSnapshot() {
  confirmAction({
    title: t('撤销导入'),
    message: t('将用「上一次导入前」的快照覆盖当前配置。快照只能使用一次，撤销后会清除。'),
    confirmLabel: t('撤销导入'),
    onConfirm: async () => {
      try {
        const res = await send({ type: 'RESTORE_BACKUP_SNAPSHOT' });
        if (!res || !res.ok) {
          toast(localizeText(res && res.error) || t('撤销导入失败'), true);
          return;
        }
        if (res.state) state = res.state;
        editingAccountId = null;
        resetAccountForm();
        await refresh();
        await refreshSnapshot();
        const ok = res.applied !== false;
        toast(
          ok
            ? t('已撤销导入，恢复为导入前的配置')
            : t('已恢复配置，但代理设置未生效：{error}', {
                error: localizeText(res.error) || t('未知原因'),
              }),
          !ok,
        );
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
}

/* ---------------- 全局与高级 ---------------- */

function renderPac() {
  if (!els.pacPreview) return;
  if (diagnostics.pacScript) {
    els.pacPreview.textContent = diagnostics.pacScript;
  } else if (diagnostics.pacError) {
    els.pacPreview.textContent = t('PAC 生成失败：{error}', { error: diagnostics.pacError });
  } else {
    els.pacPreview.textContent = t(
      '当前使用「直连」或「代理」且没有站点绑定，不需要 PAC 脚本。新增站点绑定后会自动切换到 PAC。',
    );
  }
}

function render() {
  if (!state) return;
  renderStatus();
  renderAccounts();
  renderBindingAccountSelect();
  renderBindings();
  renderRules();
  renderBackup();
  renderPac();
  if (els.bindingAccount) els.bindingAccount.disabled = els.bindingAction.value !== 'proxy';
  updateOverlayScrollbars();
}

/* ---------------- 数据操作 ---------------- */

async function refresh() {
  try {
    const res = await send({ type: 'GET_STATE' });
    if (!res.ok) {
      toast(localizeText(res.error) || t('读取状态失败'), true);
      return;
    }
    state = res.state;
    diagnostics = res.diagnostics || {};
    render();
  } catch (err) {
    toast(err.message, true);
  }
}

async function setMode(mode) {
  try {
    const res = await send({ type: 'SET_MODE', mode });
    if (res.state) state = res.state;
    await refresh();
    if (!res.ok) {
      toast(localizeText(res.error) || t('应用代理设置失败'), true);
      return;
    }
    toast(t('已切换为「{mode}」模式', { mode: modeById(mode).label }));
  } catch (err) {
    toast(err.message, true);
  }
}

async function setDefaultAccount(accountId) {
  try {
    const res = await send({ type: 'SET_DEFAULT_ACCOUNT', accountId });
    if (res.state) state = res.state;
    await refresh();
    if (!res.ok) {
      toast(localizeText(res.error) || t('设置默认账户失败'), true);
      return;
    }
    const account = findAccount(state, accountId);
    toast(t('默认账户已设为「{account}」', { account: account ? account.name : t('账户') }));
  } catch (err) {
    toast(err.message, true);
  }
}

/**
 * 按当前协议显示/隐藏凭据输入区与 SOCKS5 限制说明。
 * Chromium 的 SOCKS5 客户端只支持无认证握手，界面不提供也不发送账密。
 */
function syncAccountEditorState() {
  const usesCredentials = els.accountScheme.value !== 'socks5';
  if (els.accountUsernameField) els.accountUsernameField.hidden = !usesCredentials;
  if (els.accountPasswordField) els.accountPasswordField.hidden = !usesCredentials;
  if (els.socks5Notice) els.socks5Notice.hidden = usesCredentials;
  if (els.socks5Actions) els.socks5Actions.hidden = usesCredentials;
  if (els.accountHint) {
    els.accountHint.hidden = !usesCredentials;
    els.accountHint.textContent = usesCredentials
      ? t('代理要求认证时才填写：HTTP / HTTPS 使用 Basic 认证；SOCKS5 不支持用户名 / 密码认证，仅能使用无认证代理。')
      : '';
  }
  const editing = Boolean(editingAccountId);
  if (els.saveAccountBtn) els.saveAccountBtn.textContent = editing ? t('保存修改') : t('添加账户');
  if (els.socks5SaveBtn) els.socks5SaveBtn.textContent = editing ? t('保存修改') : t('添加账户');
  if (els.cancelEditBtn) els.cancelEditBtn.hidden = !editing;
  if (els.socks5CancelBtn) els.socks5CancelBtn.hidden = !editing;
}

function resetAccountForm() {
  editingAccountId = null;
  els.accountEditorTitle.textContent = t('添加账户');
  els.accountName.value = '';
  els.accountScheme.value = 'http';
  accountFormScheme = 'http';
  els.accountHost.value = '';
  els.accountPort.value = String(PROTOCOLS.find((p) => p.id === 'http').defaultPort);
  els.accountUsername.value = '';
  els.accountPassword.value = '';
  showError(els.accountError, els.accountErrorText, '');
  syncAccountEditorState();
}

function beginEditAccount(account) {
  editingAccountId = account.id;
  els.accountEditorTitle.textContent = t('编辑账户：{name}', { name: account.name });
  els.accountName.value = account.name;
  els.accountScheme.value = account.scheme;
  accountFormScheme = account.scheme;
  els.accountHost.value = account.host;
  els.accountPort.value = String(account.port);
  els.accountUsername.value = account.username || '';
  els.accountPassword.value = account.password || '';
  showError(els.accountError, els.accountErrorText, '');
  syncAccountEditorState();
  els.accountName.focus();
}

async function saveAccount() {
  const scheme = els.accountScheme.value;
  const port = Number(String(els.accountPort.value).trim());
  const candidate = { scheme, host: els.accountHost.value.trim(), port };
  const checked = validateProxy(candidate);
  if (!checked.ok) {
    hideToast();
    showError(els.accountError, els.accountErrorText, localizeText(checked.error));
    return;
  }
  const usesCredentials = scheme !== 'socks5';
  const username = usesCredentials ? els.accountUsername.value.trim() : '';
  const account = {
    ...(editingAccountId ? { id: editingAccountId } : {}),
    name: els.accountName.value.trim(),
    ...candidate,
  };
  if (usesCredentials && username) {
    account.username = username;
    account.password = els.accountPassword.value;
  } else if (usesCredentials) {
    account.username = '';
    account.password = '';
  }
  try {
    const editing = Boolean(editingAccountId);
    const res = await send({ type: 'SET_ACCOUNT', account });
    if (!res || !res.ok) {
      hideToast();
      showError(
        els.accountError,
        els.accountErrorText,
        localizeText(res && res.error) || t('保存账户失败'),
      );
      await refresh().catch(() => {});
      return;
    }
    if (res.state) state = res.state;
    resetAccountForm();
    await refresh();
    const accountName = account.name || t('账户');
    toast(editing ? t('已保存账户「{name}」', { name: accountName }) : t('已添加账户「{name}」', { name: accountName }));
  } catch (err) {
    hideToast();
    showError(els.accountError, els.accountErrorText, err.message);
  }
}

function deleteAccount(account) {
  const isDefault = account.id === state.defaultAccountId;
  const isOnlyAccount = (state.accounts || []).length === 1;
  let message;
  if (isDefault && isOnlyAccount) {
    message = t('确定删除「{name}」吗？它是唯一的代理账户，删除后所有流量将改为直连。', { name: account.name });
  } else if (isDefault) {
    message = t('确定删除「{name}」吗？它当前是默认账户，删除后会自动把列表中的第一个账户设为默认账户。', {
      name: account.name,
    });
  } else {
    message = t('确定删除「{name}」吗？使用它的站点绑定会回退到默认账户。', { name: account.name });
  }
  confirmAction({
    title: t('删除代理账户'),
    message,
    onConfirm: async () => {
      try {
        const res = await send({ type: 'DELETE_ACCOUNT', accountId: account.id });
        if (!res || !res.ok) {
          toast(localizeText(res && res.error) || t('删除账户失败'), true);
          await refresh().catch(() => {});
          return;
        }
        if (res.state) state = res.state;
        if (editingAccountId === account.id) resetAccountForm();
        await refresh();
        toast(t('已删除账户「{name}」', { name: account.name }));
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
}

async function addBinding() {
  showError(els.bindingError, els.bindingErrorText, '');
  const pattern = els.bindingPattern.value.trim();
  if (!pattern) {
    hideToast();
    showError(els.bindingError, els.bindingErrorText, t('请输入域名规则'));
    return;
  }
  if (!isValidRuleText(pattern)) {
    hideToast();
    showError(
      els.bindingError,
      els.bindingErrorText,
      t('规则格式无法识别：支持域名、*.example.com、*keyword*、IPv4 CIDR 与精确 IPv6'),
    );
    return;
  }
  const action = els.bindingAction.value;
  const accountId = action === 'proxy' ? els.bindingAccount.value || 'default' : 'default';
  try {
    const res = await send({ type: 'SET_BINDING', pattern, action, accountId });
    if (!res || !res.ok) {
      hideToast();
      showError(
        els.bindingError,
        els.bindingErrorText,
        localizeText(res && res.error) || t('添加绑定失败'),
      );
      await refresh().catch(() => {});
      return;
    }
    if (res.state) state = res.state;
    els.bindingPattern.value = '';
    await refresh();
    toast(t('已保存站点绑定 {pattern}', { pattern: res.pattern || normalizeRule(pattern) }));
  } catch (err) {
    hideToast();
    showError(els.bindingError, els.bindingErrorText, err.message);
  }
}

function deleteBinding(binding) {
  confirmAction({
    title: t('删除站点绑定'),
    message: t('确定删除「{pattern}」的绑定吗？删除后这个站点会重新按全局模式处理。', {
      pattern: binding.pattern,
    }),
    onConfirm: async () => {
      try {
        const res = await send({ type: 'DELETE_BINDING', pattern: binding.pattern });
        if (!res || !res.ok) {
          toast(localizeText(res && res.error) || t('删除绑定失败'), true);
          await refresh().catch(() => {});
          return;
        }
        if (res.state) state = res.state;
        await refresh();
        toast(t('已删除绑定 {pattern}', { pattern: binding.pattern }));
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
}

function resetAll() {
  openDialog('reset');
}

async function confirmResetAll() {
  closeDialogs();
  try {
    const res = await send({ type: 'RESET_STATE' });
    if (res.state) state = res.state;
    resetAccountForm();
    await refresh();
    showView('accounts');
    if (!res.ok) {
      toast(localizeText(res.error) || t('恢复默认设置失败'), true);
      return;
    }
    toast(t('已恢复默认设置'));
  } catch (err) {
    toast(err.message, true);
  }
}

async function checkForUpdate() {
  toast(t('正在检查更新…'));
  try {
    const res = await send({ type: 'CHECK_UPDATE' });
    if (!res || !res.ok) {
      toast(localizeText(res && res.error) || t('检查更新失败'), true);
      return;
    }

    if (res.hasUpdate) {
      els.updateOkIcon.hidden = true;
      els.updateMessage.textContent = res.releaseName
        ? t('发现新版本 v{latest}（{name}）', { latest: res.latest, name: res.releaseName })
        : t('发现新版本 v{latest}', { latest: res.latest });
      els.updateNotes.textContent = String(res.notes || '').slice(0, 4000);
      els.updateNotesWrap.hidden = !res.notes;
      els.updateHint.hidden = false;
      els.updateReleaseBtn.dataset.url = res.releaseUrl || RELEASES_PAGE;
      els.updateReleaseBtn.hidden = false;
    } else {
      els.updateOkIcon.hidden = false;
      els.updateMessage.textContent = t('已是最新版本 v{version}', { version: res.current });
      els.updateNotesWrap.hidden = true;
      els.updateHint.hidden = true;
      els.updateReleaseBtn.hidden = true;
    }
    openDialog('update');
    updateOverlayScrollbars();
  } catch (err) {
    toast(err.message, true);
  }
}

function openReleasePage() {
  chrome.tabs.create({ url: els.updateReleaseBtn.dataset.url || RELEASES_PAGE });
}

function showPac() {
  showView('general');
  const details = document.querySelector('.pac-details');
  if (details) {
    details.open = true;
    details.scrollIntoView({ block: 'nearest' });
  }
}

/* ---------------- 事件 ---------------- */

const actions = {
  refresh: () => refresh(),
  'show-pac': showPac,
  reset: resetAll,
  'confirm-reset': confirmResetAll,
  'check-update': checkForUpdate,
  'new-account': () => {
    showView('accounts');
    els.accountName.focus();
    els.accountName.scrollIntoView({ block: 'center' });
  },
  'clear-account-form': () => {
    resetAccountForm();
    toast(t('表单已清空'));
  },
  'focus-binding': () => {
    els.bindingPattern.focus();
    els.bindingPattern.scrollIntoView({ block: 'center' });
  },
  'focus-rules': () => {
    els.batchRules.focus();
    els.batchRules.scrollIntoView({ block: 'center' });
  },
  'import-rules': () => {
    showView('rules');
    els.ruleFileInput.click();
  },
  'export-rules': exportRules,
  'export-backup': exportBackup,
  'import-backup': () => {
    showView('backup');
    chooseBackupFile();
  },
  'restore-snapshot': restoreSnapshot,
  help: () => openDialog('help'),
  about: () => openDialog('about'),
};

function bindEvents() {
  if (els.languageSelect) {
    els.languageSelect.value = getLocalePreference();
    els.languageSelect.addEventListener('change', () => {
      setLocalePreference(els.languageSelect.value);
      window.location.reload();
    });
  }
  els.modeOptions.forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  });
  els.saveAccountBtn.addEventListener('click', saveAccount);
  if (els.socks5SaveBtn) els.socks5SaveBtn.addEventListener('click', saveAccount);
  const cancelAccountEdit = () => {
    resetAccountForm();
    renderAccounts();
  };
  els.cancelEditBtn.addEventListener('click', cancelAccountEdit);
  if (els.socks5CancelBtn) els.socks5CancelBtn.addEventListener('click', cancelAccountEdit);
  els.accountScheme.addEventListener('change', () => {
    const protocol = PROTOCOLS.find((p) => p.id === els.accountScheme.value);
    const previousDefault = (PROTOCOLS.find((p) => p.id === accountFormScheme) || {}).defaultPort;
    const currentPort = els.accountPort.value.trim();
    if (protocol && (!currentPort || Number(currentPort) === previousDefault)) {
      els.accountPort.value = String(protocol.defaultPort);
    }
    accountFormScheme = els.accountScheme.value;
    syncAccountEditorState();
  });
  [els.accountName, els.accountHost, els.accountPort, els.accountUsername, els.accountPassword].forEach((input) => {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveAccount();
      }
    });
  });

  els.bindingAction.addEventListener('change', () => {
    els.bindingAccount.disabled = els.bindingAction.value !== 'proxy';
  });
  els.addBindingBtn.addEventListener('click', addBinding);
  els.bindingPattern.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') addBinding();
  });

  els.batchRules.addEventListener('input', updateRulesHint);
  els.batchRules.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addBatchRules();
    }
  });
  els.addRulesBtn.addEventListener('click', addBatchRules);
  els.unmatchedButtons.forEach((btn) => {
    btn.addEventListener('click', () => setUnmatched(btn.dataset.autoUnmatched));
  });
  els.targetButtons.forEach((btn) => {
    btn.addEventListener('click', () => setRuleTarget(btn.dataset.autoTarget));
  });
  els.ruleFileInput.addEventListener('change', () => {
    const file = els.ruleFileInput.files && els.ruleFileInput.files[0];
    importRulesFile(file);
  });

  if (els.exportBackupBtn) els.exportBackupBtn.addEventListener('click', exportBackup);
  if (els.chooseBackupBtn) els.chooseBackupBtn.addEventListener('click', chooseBackupFile);
  if (els.importBackupBtn) els.importBackupBtn.addEventListener('click', importBackup);
  if (els.restoreSnapshotBtn) els.restoreSnapshotBtn.addEventListener('click', restoreSnapshot);
  if (els.backupIncludeCredentials) {
    els.backupIncludeCredentials.addEventListener('change', updateBackupExportHint);
  }
  if (els.backupFileInput) {
    els.backupFileInput.addEventListener('change', async () => {
      const file = els.backupFileInput.files && els.backupFileInput.files[0];
      els.backupFileInput.value = '';
      await loadBackupFile(file);
    });
  }

  els.resetBtn.addEventListener('click', resetAll);
  els.updateReleaseBtn.addEventListener('click', openReleasePage);

  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (!(action in actions)) return;
    closeMenus();
    actions[action](target);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeMenus();
      closeDialogs();
    }
    if (event.key === 'F1') {
      event.preventDefault();
      openDialog('help');
    }
  });

  bindViewLinks();
  bindMenus();
  bindDialogs();
}

/* ---------------- 启动 ---------------- */

bindEvents();
bindOverlayScrollbars();
resetAccountForm();
showView((location.hash || '#accounts').slice(1));

try {
  const manifest = chrome.runtime.getManifest();
  els.version.textContent = `v${manifest.version}`;
  els.versionFooter.textContent = manifest.version;
  if (els.aboutVersion) {
    els.aboutVersion.textContent = `v${manifest.version} · Manifest V3 · Chrome / Edge 120+`;
  }
} catch {
  /* ignore */
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) refresh();
});

refresh();
refreshSnapshot();
