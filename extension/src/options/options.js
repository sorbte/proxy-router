/**
 * Options 页面（复古桌面单页四视图）：
 * 全局模式 / 多代理账户 / 站点绑定 / 自动模式清单 / 高级选项。
 * 所有写操作都通过消息交给 service worker，保证状态只有一个权威来源。
 */
import { PROTOCOLS } from '../lib/constants.js';
import { BACKUP_MAX_BYTES, parseBackup } from '../lib/backup.js';
import { normalizeRule, normalizeWhitelist, validateProxy } from '../lib/pac.js';
import {
  describeAccount,
  describeProxy,
  escapeHtml,
  levelOfControlText,
  modeById,
  schemeLabel,
} from '../lib/format.js';
import { defaultAccountOf, findAccount, STORAGE_KEY, STATE_VERSION } from '../lib/state.js';
import { RELEASES_PAGE, compareVersions } from '../lib/update.js';
import { attachOverlayScrollbar } from '../shared/scrollbar.js';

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
  rulesList: $('rulesList'),
  rulesEmpty: $('rulesEmpty'),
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
  bypassLocal: $('bypassLocal'),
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
/** 已选择并预检通过的备份：{ fileName, text, meta, warnings } */
let pendingBackup = null;
let toastTimer = null;
const overlayScrollbars = [];

/** 悬浮滚动条：主内容区、三个长列表与 PAC 预览共用同一套滚动条样式。 */
function bindOverlayScrollbars() {
  const content = document.querySelector('.content');
  const split = document.querySelector('.window__body--split');
  if (content && split) overlayScrollbars.push(attachOverlayScrollbar(content, split));

  for (const id of ['accountList', 'bindingList', 'rulesList']) {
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
        reject(new Error('扩展后台没有响应'));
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

function confirmAction({ title, message, confirmLabel = '删除', onConfirm }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-backdrop';
  backdrop.innerHTML = `
    <div class="window dialog" role="dialog" aria-modal="true">
      <div class="titlebar"><span class="titlebar__title"></span></div>
      <div class="dialog__body">
        <p class="dialog__text"></p>
        <div class="dialog__actions">
          <button type="button" class="btn" data-confirm-cancel>取消</button>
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

  els.modeOptions.forEach((btn) => {
    btn.setAttribute('aria-checked', String(btn.dataset.mode === state.mode));
  });
  // 没有代理账户时，「自动 / 代理」没有意义：禁用对应模式卡，避免切换到无可用链路的状态。
  const hasAccounts = (state.accounts || []).length > 0;
  els.modeOptions.forEach((btn) => {
    const needsAccount = btn.dataset.mode !== 'direct';
    btn.disabled = !hasAccounts && needsAccount;
    if (btn.disabled) btn.title = '请先添加代理账户';
    else btn.removeAttribute('title');
  });

  let error = '';
  if (state.lastError && state.lastError.message) error = state.lastError.message;
  else if (level !== 'controlled_by_this_extension' && level !== 'unknown') {
    error = `代理设置未被本扩展接管（${levelOfControlText(level)}），可能被其他代理扩展或系统策略覆盖。`;
  }
  showError(els.statusError, els.statusErrorText, error);
  if (els.configError) {
    els.configErrorText.textContent = error;
    els.configError.hidden = !error;
  }

  const counts = {
    accounts: (state.accounts || []).length,
    bindings: (state.bindings || []).length,
    rules: (state.whitelist || []).length,
  };
  if (els.statusSummary) {
    els.statusSummary.textContent = `默认账户：${
      defaultAccount ? defaultAccount.name : '未设置'
    } · 账户 ${counts.accounts} · 绑定 ${counts.bindings} · 清单 ${counts.rules}`;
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
    radioLabel.title = '设为默认账户';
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
      badge.textContent = '默认';
      title.append(badge);
    }
    const schemeChip = document.createElement('span');
    schemeChip.className = 'chip';
    schemeChip.textContent = schemeLabel(account.scheme);
    title.append(schemeChip);
    const meta = document.createElement('div');
    meta.className = 'list-meta';
    meta.textContent = `${account.host}:${account.port}` + (account.username ? ` · 认证用户：${account.username}` : '');
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'list-actions';
    actions.append(
      makeButton('编辑', 'btn btn--sm', () => beginEditAccount(account)),
      makeButton('删除', 'btn btn--sm btn--danger', () => deleteAccount(account)),
    );

    row.append(radioLabel, main, actions);
    els.accountList.append(row);
  }
}

function accountOptionsHtml() {
  const accounts = state.accounts || [];
  const options = ['<option value="default">走默认</option>'];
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
    chip.textContent = binding.action === 'direct' ? '直连' : '代理';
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
      meta.textContent = `使用账户：${account ? describeAccount(account) : '默认账户（未找到）'}`;
    } else {
      meta.textContent = '匹配的站点直接连接，不使用代理';
    }
    main.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'list-actions';
    actions.append(makeButton('删除', 'btn btn--sm btn--danger', () => deleteBinding(binding)));

    row.append(main, actions);
    els.bindingList.append(row);
  }
}

/* ---------------- 自动模式清单 ---------------- */

function isValidRuleText(value) {
  if (!value || /\s/.test(value)) return false;
  if (value === '*') return true;
  return (
    /^[a-z0-9*:][a-z0-9*.:-]*$/i.test(value) &&
    (value.includes('.') || value.includes('*') || value.includes(':'))
  );
}

function ruleType(rule) {
  if (rule === '*') return '全部域名';
  if (rule.startsWith('*.')) return '仅子域';
  if (rule.includes('*')) return '通配符';
  return '根域及子域';
}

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
      if (!raw || raw.startsWith('#')) return;
      const rule = normalizeRule(raw);
      if (!rule) {
        invalid += 1;
        if (invalidItems.length < 3) invalidItems.push(raw);
        return;
      }
      if (rule === 'rule' || rule === 'type') return;
      if (!isValidRuleText(rule)) {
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

function visibleRules() {
  const rules = state && Array.isArray(state.whitelist) ? state.whitelist : [];
  return normalizeWhitelist(rules.join('\n'));
}

function setRulesFeedback(detail) {
  const hasDetail = Boolean(detail);
  if (hasDetail) hideToast();
  if (els.rulesFeedback) els.rulesFeedback.hidden = !hasDetail;
  if (els.rulesError) els.rulesError.hidden = !hasDetail;
  if (els.rulesErrorText) els.rulesErrorText.textContent = hasDetail ? detail : '';
}

function renderRules() {
  if (!els.rulesList) return;
  const rules = visibleRules();
  els.ruleCount.textContent = String(rules.length);
  els.rulesList.textContent = '';
  if (els.rulesEmpty) els.rulesEmpty.hidden = rules.length > 0;
  els.rulesList.hidden = rules.length === 0;
  if (els.exportRulesBtn) els.exportRulesBtn.disabled = rules.length === 0;
  rules.forEach((rule, index) => {
    const row = document.createElement('div');
    row.className = 'rule-row';
    row.dataset.rule = rule;
    const num = document.createElement('span');
    num.className = 'rule-row__index';
    num.textContent = String(index + 1).padStart(2, '0');
    const value = document.createElement('span');
    value.className = 'rule-row__value';
    value.textContent = rule;
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = ruleType(rule);
    const meta = document.createElement('span');
    meta.className = 'rule-row__meta';
    meta.textContent = rule.includes('*') ? '通配匹配整个 host' : '命中后走默认账户';
    const actions = document.createElement('div');
    actions.className = 'rule-row__actions';
    actions.append(makeButton('删除', 'btn btn--sm btn--danger', () => deleteRule(rule)));
    row.append(num, value, chip, meta, actions);
    els.rulesList.append(row);
  });
  updateRulesHint();
}

function updateRulesHint() {
  if (!els.rulesHint) return;
  const text = els.batchRules.value || '';
  if (!text.trim()) {
    els.rulesHint.textContent = '将添加 0 条；跳过 0 条重复。';
    return;
  }
  const result = parseRuleInput(text, visibleRules());
  const invalidText = result.invalid
    ? `，${result.invalid} 条无法识别${result.invalidItems.length ? `（${result.invalidItems.join('、')}）` : ''}`
    : '';
  els.rulesHint.textContent = `将添加 ${result.accepted.length} 条；跳过 ${result.duplicates} 条重复${invalidText}。`;
}

async function persistRules(rules) {
  const res = await send({ type: 'SET_WHITELIST', whitelist: rules });
  if (res && res.state) state = res.state;
  if (!res.ok) throw new Error(res.error || '保存清单失败');
  await refresh();
}

async function addRulesFromText(text, verb = '添加') {
  const existing = visibleRules();
  const result = parseRuleInput(text, existing);
  if (!result.accepted.length) {
    const detail = result.invalid
      ? `无法识别 ${result.invalid} 条规则：支持 example.com、*.example.com、*keyword*，且不能包含空格。`
      : `输入的 ${result.duplicates} 条规则均已在清单中，没有重复添加。`;
    setRulesFeedback(detail);
    return false;
  }
  try {
    await persistRules([...existing, ...result.accepted]);
  } catch (err) {
    setRulesFeedback(err.message);
    return false;
  }
  setRulesFeedback('');
  const skipped = result.duplicates + result.invalid;
  toast(`已${verb} ${result.accepted.length} 条规则${skipped ? `，跳过 ${skipped} 条重复 / 无效` : ''}`);
  return true;
}

async function addBatchRules() {
  const text = els.batchRules.value || '';
  if (!text.trim()) {
    setRulesFeedback('请输入规则，可用逗号或换行分隔多条。');
    els.batchRules.focus();
    return;
  }
  const ok = await addRulesFromText(text, '添加');
  if (ok) {
    els.batchRules.value = '';
    updateRulesHint();
  }
  els.batchRules.focus();
}

async function importRulesFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const ok = await addRulesFromText(text, '导入');
    if (!ok) {
      setRulesFeedback(`文件「${file.name}」中没有可新增的有效规则。`);
    }
  } catch (err) {
    setRulesFeedback(`读取文件失败：${err.message}`);
  } finally {
    if (els.ruleFileInput) els.ruleFileInput.value = '';
  }
}

function exportRules() {
  const rules = visibleRules();
  if (!rules.length) {
    toast('清单为空，没有可导出的规则', true);
    return;
  }
  const content = `${rules.join('\n')}\n`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'proxy-router-auto-rules.txt';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${rules.length} 条规则到 proxy-router-auto-rules.txt`);
}

function deleteRule(rule) {
  confirmAction({
    title: '删除规则',
    message: `确定从自动模式清单删除「${rule}」吗？删除后该站点将按全局模式处理。`,
    onConfirm: async () => {
      try {
        await persistRules(visibleRules().filter((item) => item !== rule));
        setRulesFeedback('');
        toast(`已删除规则「${rule}」`);
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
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
  if (!Number.isFinite(value) || value <= 0) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知';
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
  return `${size} 字节`;
}

/** 备份来源版本与当前版本的关系（仅用于展示，真正的拦截在 backup.js / 后台）。 */
function describeSourceVersion(version, current) {
  if (!version) return current ? `未记录（当前 v${current}）` : '未记录';
  if (!current) return `v${version}`;
  const compared = compareVersions(version, current);
  if (compared === 0) return `v${version} · 与当前一致`;
  if (compared > 0) return `v${version} · 高于当前 v${current}（新增设置会被忽略）`;
  return `v${version} · 低于当前 v${current}（自动迁移）`;
}

function describeDataVersion(version, current) {
  if (!version) return '未记录';
  if (!current || version === current) return `v${version} · 与当前一致`;
  if (version > current) return `v${version} · 高于当前 v${current}`;
  return `v${version} · 低于当前 v${current}（自动迁移）`;
}

function describeChecksum(meta) {
  if (meta.checksumOk === true) return '通过（SHA-256）';
  if (meta.checksumOk === false) return '不一致（文件可能被修改或损坏）';
  return '未记录（无法校验完整性）';
}

function renderBackup() {
  if (!state) return;
  const accounts = state.accounts || [];
  if (els.backupAccountCount) els.backupAccountCount.textContent = String(accounts.length);
  if (els.backupBindingCount) els.backupBindingCount.textContent = String((state.bindings || []).length);
  if (els.backupRuleCount) els.backupRuleCount.textContent = String((state.whitelist || []).length);
  updateBackupExportHint();
}

function updateBackupExportHint() {
  if (!els.backupExportHint || !state) return;
  const accounts = state.accounts || [];
  const authCount = accounts.filter((account) => account.username).length;
  const include = els.backupIncludeCredentials ? els.backupIncludeCredentials.checked : true;
  const head =
    `将导出「${modeById(state.mode).label}」模式、账户 ${accounts.length} 个（含凭据 ${authCount} 个）、` +
    `站点绑定 ${(state.bindings || []).length} 条、清单 ${(state.whitelist || []).length} 条。`;
  els.backupExportHint.textContent =
    head + (include ? '用户名与密码会以明文写入文件。' : '不包含用户名与密码；需要认证的代理在导入后要重新填写凭据。');
}

async function exportBackup() {
  const includeCredentials = els.backupIncludeCredentials
    ? els.backupIncludeCredentials.checked
    : true;
  try {
    const res = await send({ type: 'EXPORT_BACKUP', includeCredentials });
    if (!res || !res.ok) {
      toast((res && res.error) || '导出备份失败', true);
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
    toast(`已导出备份 ${res.filename}`);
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
    item.textContent = warning.message;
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
    els.backupFactContent.textContent =
      `账户 ${counts.accounts}（含凭据 ${counts.authAccounts}） · ` +
      `站点绑定 ${counts.bindings} · 清单 ${counts.rules}`;
  }
  if (els.backupFactResult) {
    els.backupFactResult.textContent =
      `${modeById(meta.mode).label}模式 · 默认账户 ${meta.defaultAccountName || '未设置'}`;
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
      `文件「${file.name}」有 ${formatFileSize(file.size)}，超过备份文件上限（8 MB），可能不是配置备份。`,
    );
    return;
  }

  let text = '';
  try {
    text = await file.text();
  } catch (err) {
    showBackupError(`读取文件失败：${err && err.message ? err.message : String(err)}`);
    return;
  }

  // 预检只用于展示：真正的版本校验在后台导入时再执行一次，避免 UI 校验被绕过。
  const parsed = await parseBackup(text, { currentExtensionVersion: currentVersion() });
  if (!parsed.ok) {
    showBackupError(parsed.error);
    return;
  }
  pendingBackup = { fileName: file.name, text, meta: parsed.meta, warnings: parsed.warnings };
  renderBackupPreview(pendingBackup);
}

function importBackup() {
  if (!pendingBackup) {
    showBackupError('请先选择要导入的备份文件。');
    return;
  }
  const { fileName, text, meta } = pendingBackup;
  const counts = meta.counts;
  confirmAction({
    title: '导入配置备份',
    message:
      `将用「${fileName}」覆盖本机当前配置：${modeById(meta.mode).label}模式、` +
      `账户 ${counts.accounts} 个（含凭据 ${counts.authAccounts} 个）、站点绑定 ${counts.bindings} 条、` +
      `清单 ${counts.rules} 条。覆盖前的配置会保存为快照，导入后可一键撤销。`,
    confirmLabel: '覆盖导入',
    onConfirm: async () => {
      try {
        const res = await send({ type: 'IMPORT_BACKUP', text });
        if (!res || !res.ok) {
          const message = (res && res.error) || '导入失败';
          showBackupError(message);
          toast(message, true);
          return;
        }
        if (res.state) state = res.state;
        editingAccountId = null;
        resetAccountForm();
        resetBackupSelection();
        if (els.backupFileName) els.backupFileName.textContent = '尚未选择文件';
        await refresh();
        await refreshSnapshot();
        if (res.applied === false) {
          toast(`配置已导入，但代理设置未生效：${res.error || '未知原因'}`, true);
          return;
        }
        const applied = res.counts || counts;
        toast(
          `已导入配置：账户 ${applied.accounts} · 绑定 ${applied.bindings} · 清单 ${applied.rules}`,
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
          ? `上一次导入前的快照无法读取：${res.problem}`
          : '还没有导入记录。导入配置前会自动保存一份当前配置快照。';
      }
      if (els.restoreSnapshotBtn) els.restoreSnapshotBtn.disabled = true;
      return;
    }
    const counts = snapshot.counts || { accounts: 0, authAccounts: 0, bindings: 0, rules: 0 };
    if (els.snapshotInfo) {
      els.snapshotInfo.textContent =
        `${formatDateTime(snapshot.createdAt)} · ${modeById(snapshot.mode).label}模式 · ` +
        `账户 ${counts.accounts}（含凭据 ${counts.authAccounts}） · 站点绑定 ${counts.bindings} · 清单 ${counts.rules}`;
    }
    if (els.restoreSnapshotBtn) els.restoreSnapshotBtn.disabled = false;
  } catch {
    /* 快照只是辅助信息，读取失败不打断其它操作 */
  }
}

function restoreSnapshot() {
  confirmAction({
    title: '撤销导入',
    message: '将用「上一次导入前」的快照覆盖当前配置。快照只能使用一次，撤销后会清除。',
    confirmLabel: '撤销导入',
    onConfirm: async () => {
      try {
        const res = await send({ type: 'RESTORE_BACKUP_SNAPSHOT' });
        if (!res || !res.ok) {
          toast((res && res.error) || '撤销导入失败', true);
          return;
        }
        if (res.state) state = res.state;
        editingAccountId = null;
        resetAccountForm();
        await refresh();
        await refreshSnapshot();
        const ok = res.applied !== false;
        toast(
          ok ? '已撤销导入，恢复为导入前的配置' : `已恢复配置，但代理设置未生效：${res.error || '未知原因'}`,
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
    els.pacPreview.textContent = `PAC 生成失败：${diagnostics.pacError}`;
  } else {
    els.pacPreview.textContent = '当前使用「直连」或「代理」且没有站点绑定，不需要 PAC 脚本。新增站点绑定后会自动切换到 PAC。';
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
  if (els.bypassLocal) els.bypassLocal.checked = state.auto.bypassLocal !== false;
  renderPac();
  if (els.bindingAccount) els.bindingAccount.disabled = els.bindingAction.value !== 'proxy';
  updateOverlayScrollbars();
}

/* ---------------- 数据操作 ---------------- */

async function refresh() {
  try {
    const res = await send({ type: 'GET_STATE' });
    if (!res.ok) {
      toast(res.error || '读取状态失败', true);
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
      toast(res.error || '应用代理设置失败', true);
      return;
    }
    toast(`已切换为「${modeById(mode).label}」模式`);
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
      toast(res.error || '设置默认账户失败', true);
      return;
    }
    const account = findAccount(state, accountId);
    toast(`默认账户已设为「${account ? account.name : '账户'}」`);
  } catch (err) {
    toast(err.message, true);
  }
}

function resetAccountForm() {
  editingAccountId = null;
  els.accountEditorTitle.textContent = '添加账户';
  els.saveAccountBtn.textContent = '添加账户';
  els.cancelEditBtn.hidden = true;
  els.accountName.value = '';
  els.accountScheme.value = 'http';
  els.accountHost.value = '';
  els.accountPort.value = String(PROTOCOLS.find((p) => p.id === 'http').defaultPort);
  els.accountUsername.value = '';
  els.accountPassword.value = '';
  showError(els.accountError, els.accountErrorText, '');
}

function beginEditAccount(account) {
  editingAccountId = account.id;
  els.accountEditorTitle.textContent = `编辑账户：${account.name}`;
  els.saveAccountBtn.textContent = '保存修改';
  els.cancelEditBtn.hidden = false;
  els.accountName.value = account.name;
  els.accountScheme.value = account.scheme;
  els.accountHost.value = account.host;
  els.accountPort.value = String(account.port);
  els.accountUsername.value = account.username || '';
  els.accountPassword.value = account.password || '';
  showError(els.accountError, els.accountErrorText, '');
  els.accountName.focus();
}

async function saveAccount() {
  const scheme = els.accountScheme.value;
  const port = Number(String(els.accountPort.value).trim());
  const candidate = { scheme, host: els.accountHost.value.trim(), port };
  const checked = validateProxy(candidate);
  if (!checked.ok) {
    hideToast();
    showError(els.accountError, els.accountErrorText, checked.error);
    return;
  }
  const username = els.accountUsername.value.trim();
  const account = {
    ...(editingAccountId ? { id: editingAccountId } : {}),
    name: els.accountName.value.trim(),
    ...candidate,
  };
  if (username) {
    account.username = username;
    account.password = els.accountPassword.value;
  } else {
    account.username = '';
    account.password = '';
  }
  try {
    const editing = Boolean(editingAccountId);
    const res = await send({ type: 'SET_ACCOUNT', account });
    if (res && res.state) state = res.state;
    if (!res.ok) {
      hideToast();
      showError(els.accountError, els.accountErrorText, res.error || '保存账户失败');
      return;
    }
    resetAccountForm();
    await refresh();
    toast(editing ? `已保存账户「${account.name || '账户'}」` : `已添加账户「${account.name || '账户'}」`);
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
    message = `确定删除「${account.name}」吗？它是唯一的代理账户，删除后所有流量将改为直连。`;
  } else if (isDefault) {
    message = `确定删除「${account.name}」吗？它当前是默认账户，删除后会自动把列表中的第一个账户设为默认账户。`;
  } else {
    message = `确定删除「${account.name}」吗？使用它的站点绑定会回退到默认账户。`;
  }
  confirmAction({
    title: '删除代理账户',
    message,
    onConfirm: async () => {
      try {
        const res = await send({ type: 'DELETE_ACCOUNT', accountId: account.id });
        if (res && res.state) state = res.state;
        if (!res.ok) {
          toast(res.error || '删除账户失败', true);
          return;
        }
        if (editingAccountId === account.id) resetAccountForm();
        await refresh();
        toast(`已删除账户「${account.name}」`);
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
    showError(els.bindingError, els.bindingErrorText, '请输入域名规则');
    return;
  }
  const action = els.bindingAction.value;
  const accountId = action === 'proxy' ? els.bindingAccount.value || 'default' : 'default';
  try {
    const res = await send({ type: 'SET_BINDING', pattern, action, accountId });
    if (res && res.state) state = res.state;
    if (!res.ok) {
      hideToast();
      showError(els.bindingError, els.bindingErrorText, res.error || '添加绑定失败');
      return;
    }
    els.bindingPattern.value = '';
    await refresh();
    toast(`已保存站点绑定 ${pattern}`);
  } catch (err) {
    hideToast();
    showError(els.bindingError, els.bindingErrorText, err.message);
  }
}

function deleteBinding(binding) {
  confirmAction({
    title: '删除站点绑定',
    message: `确定删除「${binding.pattern}」的绑定吗？删除后这个站点会重新按全局模式处理。`,
    onConfirm: async () => {
      try {
        const res = await send({ type: 'DELETE_BINDING', pattern: binding.pattern });
        if (res && res.state) state = res.state;
        if (!res.ok) {
          toast(res.error || '删除绑定失败', true);
          return;
        }
        await refresh();
        toast(`已删除绑定 ${binding.pattern}`);
      } catch (err) {
        toast(err.message, true);
      }
    },
  });
}

async function saveAutoOptions() {
  try {
    const res = await send({ type: 'SET_AUTO_OPTIONS', auto: { bypassLocal: els.bypassLocal.checked } });
    state = res.state;
    await refresh();
    toast(res.ok ? '自动模式选项已保存' : res.error || '保存失败', !res.ok);
  } catch (err) {
    toast(err.message, true);
  }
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
      toast(res.error || '恢复默认设置失败', true);
      return;
    }
    toast('已恢复默认设置');
  } catch (err) {
    toast(err.message, true);
  }
}

async function checkForUpdate() {
  toast('正在检查更新…');
  try {
    const res = await send({ type: 'CHECK_UPDATE' });
    if (!res || !res.ok) {
      toast((res && res.error) || '检查更新失败', true);
      return;
    }

    if (res.hasUpdate) {
      els.updateOkIcon.hidden = true;
      els.updateMessage.textContent = `发现新版本 v${res.latest}${res.releaseName ? `（${res.releaseName}）` : ''}`;
      els.updateNotes.textContent = String(res.notes || '').slice(0, 4000);
      els.updateNotesWrap.hidden = !res.notes;
      els.updateHint.hidden = false;
      els.updateReleaseBtn.dataset.url = res.releaseUrl || RELEASES_PAGE;
      els.updateReleaseBtn.hidden = false;
    } else {
      els.updateOkIcon.hidden = false;
      els.updateMessage.textContent = `已是最新版本 v${res.current}`;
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
    toast('表单已清空');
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
  els.modeOptions.forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  });
  els.saveAccountBtn.addEventListener('click', saveAccount);
  els.cancelEditBtn.addEventListener('click', () => {
    resetAccountForm();
    renderAccounts();
  });
  els.accountScheme.addEventListener('change', () => {
    const protocol = PROTOCOLS.find((p) => p.id === els.accountScheme.value);
    if (protocol && !els.accountPort.value.trim()) els.accountPort.value = String(protocol.defaultPort);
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

  els.bypassLocal.addEventListener('change', saveAutoOptions);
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
