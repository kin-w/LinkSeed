(function () {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const LS = {
    imported: 'ed2k.imported.v1',
    torrentOpts: 'ed2k.torrentOpts.v1',
    lastJob: 'ed2k.lastTorrentJob',
    theme: 'ed2k.theme',
    browseDir: 'ed2k.browseDir.v1'
  };

  const CHUNK_SIZE = 4 * 1024 * 1024;
  const MAX_PARALLEL_UPLOADS = 2;
  const TAB_KEYS = ['ed2k', 'make', 'parse', 'edit'];
  const TAB_LABELS = { ed2k: 'ED2K 链接', make: '制作种子', parse: '解析种子', edit: '编辑种子' };

  const storedImported = loadJSON(LS.imported, []);
  let storedLastJob = '';
  try { storedLastJob = localStorage.getItem(LS.lastJob) || ''; } catch (err) { }
  const state = {
    files: [],
    jobs: [],
    rev: -1,
    selected: new Set(),
    anchorId: null,
    tab: 'ed2k',
    collapsed: new Set(),
    torrentCollapsed: new Set(),
    displayOrder: [],
    treeOrderSig: '',
    imported: Array.isArray(storedImported) ? storedImported : [],
    torrentSelected: new Set(),
    torrentTouched: false,
    torrentJobId: storedLastJob,
    torrentImport: null,
    torrentImports: [],
    torrentImportFile: null,
    parseSelected: new Set(),
    localUploads: new Map(),
    uploading: new Set(),
    lastJobStatus: '',
    lastImportedSig: '',
    pickerSig: '',
    historySig: { ed2k: '', make: '' },
    historyBusy: false,
    torrentImportSig: '',
    lastParseFileSig: '',
    editorTorrents: [],
    editorSelected: new Set(),
    editorTab: 'summary',
    editorTreeSelected: null,
    editorTreeExpanded: new Set(['[]']),
    editorTreeRows: [],
    editorRawDirty: false,
    editorRawKey: '',
    editorEntryKey: '',
    torrentJobSig: '',
    trackerLoading: false,
    integrations: { qb_servers: [], offline115: {} },
    offlineNotified: false,
    showLocalButtons: false,
    enabledTabs: TAB_KEYS.slice(),
    txtNameTemplate: '{name}',
    torrentNameAuto: '',
    oneClick: { qbIds: [], push115: true, cid: '0', savepath: '', skipChecking: true, start: true },
    publish: { running: false, finished: false, percent: 0, steps: {}, failures: [] }
  };

  const rowEls = new Map();
  const folderEls = new Map();
  const uploadQueue = [];
  let activeUploads = 0;
  const uploadBatch = {
    gen: 0,
    items: new Map(),
    activeKeys: new Set(),
    createdIds: new Set(),
    currentKey: '',
    active: false,
    paused: false,
    cancelled: false,
    hideTimer: null
  };
  const uploadAborters = new Set();
  let pollTimer = null;
  let pollFailures = 0;
  let refreshInFlight = null;
  let lastFocus = null;


  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value === null || value === undefined ? fallback : value;
    } catch (err) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {

    }
  }

  function esc(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[ch]);
  }

  function icon(name) {
    return '<svg class="icon" aria-hidden="true"><use href="#i-' + name + '"/></svg>';
  }

  function modalCloseButton() {
    return '<button class="icon-btn" type="button" data-act="close" aria-label="关闭" title="关闭">' + icon('x') + '</button>';
  }

  function setToggleButton(button, label, iconName) {
    if (!button) return;
    const labelEl = button.querySelector('span');
    if (labelEl) labelEl.textContent = label;
    const use = button.querySelector('use');
    if (use) use.setAttribute('href', '#i-' + iconName);
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
    let value = n / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return value.toFixed(digits) + ' ' + units[index];
  }

  function fmtPiece(bytes) {
    if (!bytes) return '自动';
    if (bytes >= 1048576) return (bytes / 1048576) + ' MiB';
    return Math.round(bytes / 1024) + ' KiB';
  }


  function metaChips(parts) {
    return (Array.isArray(parts) ? parts : [parts])
      .filter(part => part !== null && part !== undefined && part !== '')
      .map(part => '<span class="meta-chip">' + esc(part) + '</span>')
      .join('');
  }


  function addModeText(file) {
    const folder = (file && file.add_mode) === 'folder';
    return ((file && file.source) === 'server' ? '服务器' : '本地') + (folder ? '文件夹' : '文件');
  }

  function setSelectionLabel(html) {
    const el = $('#selectionLabel');
    if (!el) return;
    el.innerHTML = html;
    el.classList.toggle('meta-chips', !!el.querySelector('.meta-chip'));
    requestAnimationFrame(syncSelectionBarCompact);
  }

  function syncSelectionBarCompact() {
    const bar = $('#selectionBar');
    if (!bar || !bar.classList.contains('show')) return;
    const actions = Array.from(bar.querySelectorAll('.selection-actions')).find(el => !el.hidden);
    if (!actions) return;
    bar.classList.remove('is-compact');
    if (bar.scrollWidth > bar.clientWidth + 1 || actions.scrollWidth > actions.clientWidth + 1) {
      bar.classList.add('is-compact');
    }
  }

  function stamp() {
    const date = new Date();
    const pad = value => String(value).padStart(2, '0');
    return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
      '-' + pad(date.getHours()) + pad(date.getMinutes());
  }

  const TXT_TEMPLATE_DEFAULT = '{name}';
  const TXT_SEQ_KEY = 'ed2k.txtSeq.v1';
  const TXT_TEMPLATE_TOKENS = [
    { token: '{name}', label: '名称', title: '完整文件名 / 文件夹名，如 示例文件.mp4' },
    { token: '{date}', label: '日期', title: '年月日，如 20261205' },
    { token: '{time}', label: '时间', title: '时分秒，如 143005' },
    { token: '{datetime}', label: '日期时间', title: '年月日时分秒，如 20261205143005' },
    { token: '{year}', label: '年', title: '四位年份，如 2026' },
    { token: '{month}', label: '月', title: '两位月份，如 12' },
    { token: '{day}', label: '日', title: '两位日期，如 05' },
    { token: '{hour}', label: '时', title: '两位小时，如 14' },
    { token: '{minute}', label: '分', title: '两位分钟，如 30' },
    { token: '{second}', label: '秒', title: '两位秒数，如 05' },
    { token: '{seq}', label: '序号', title: '递增序号，每次导出 +1' }
  ];

  function safeFileBase(name) {
    let base = String(name || '').replace(/[/\\:*?"<>|\r\n]+/g, '_').replace(/^\.+/, '').trim();
    if (!base) base = 'ed2k';
    return base.slice(0, 120);
  }

  function txtDateParts() {
    const date = new Date();
    const pad = value => String(value).padStart(2, '0');
    const year = String(date.getFullYear());
    const month = pad(date.getMonth() + 1);
    const day = pad(date.getDate());
    const hour = pad(date.getHours());
    const minute = pad(date.getMinutes());
    const second = pad(date.getSeconds());
    return {
      year: year, month: month, day: day, hour: hour, minute: minute, second: second,
      ymd: year + month + day, hms: hour + minute + second
    };
  }

  function nextTxtSeq() {
    let next = 1;
    try {
      next = (parseInt(localStorage.getItem(TXT_SEQ_KEY), 10) || 0) + 1;
      localStorage.setItem(TXT_SEQ_KEY, String(next));
    } catch (err) {
      next = Date.now();
    }
    return next;
  }

  function peekTxtSeq() {
    try {
      return (parseInt(localStorage.getItem(TXT_SEQ_KEY), 10) || 0) + 1;
    } catch (err) {
      return 1;
    }
  }

  // 用给定模板与序号值渲染文件名（不做递增）
  function formatTxtName(template, baseName, seqValue) {
    const base = safeFileBase(baseName);
    const parts = txtDateParts();
    let text = String(template || TXT_TEMPLATE_DEFAULT);
    if (/\{seq\}/i.test(text)) {
      text = text.replace(/\{seq\}/gi, String(seqValue));
    }
    let name = text
      .replace(/\{name\}/gi, base)
      .replace(/\{datetime\}/gi, parts.ymd + parts.hms)
      .replace(/\{date\}/gi, parts.ymd)
      .replace(/\{time\}/gi, parts.hms)
      .replace(/\{year\}/gi, parts.year)
      .replace(/\{month\}/gi, parts.month)
      .replace(/\{day\}/gi, parts.day)
      .replace(/\{hour\}/gi, parts.hour)
      .replace(/\{minute\}/gi, parts.minute)
      .replace(/\{second\}/gi, parts.second);
    name = safeFileBase(name);
    if (!/\.txt$/i.test(name)) name += '.txt';
    return name;
  }

  // 按用户自定义模板生成 TXT 文件名
  function txtExportName(baseName) {
    const template = String(state.txtNameTemplate || TXT_TEMPLATE_DEFAULT);
    const seq = /\{seq\}/i.test(template) ? nextTxtSeq() : peekTxtSeq();
    return formatTxtName(template, baseName, seq);
  }

  // 设置里的实时预览，不消耗递增序号
  function txtTemplatePreview(template, baseName) {
    return formatTxtName(template, baseName || '示例文件.mp4', peekTxtSeq());
  }

  function txtTokenInfo(key) {
    return TXT_TEMPLATE_TOKENS.find(item => item.token === '{' + key + '}') || null;
  }

  function createTplChip(key) {
    const info = txtTokenInfo(key);
    const chip = document.createElement('span');
    chip.className = 'tpl-chip';
    chip.setAttribute('contenteditable', 'false');
    chip.setAttribute('data-tpl-token', key);
    chip.innerHTML =
      '<span class="tpl-chip-label">' + esc(info ? info.label : key) + '</span>' +
      '<button class="tpl-chip-remove" type="button" data-tpl-remove="1" aria-label="移除">' + icon('x') + '</button>';
    return chip;
  }

  // 把模板字符串填充为「标签 + 文本」的编辑器内容
  function seedTplEditor(editor, template) {
    editor.innerHTML = '';
    const text = String(template || '');
    const re = /\{([a-z]+)\}/gi;
    let last = 0;
    let match;
    while ((match = re.exec(text))) {
      if (match.index > last) editor.appendChild(document.createTextNode(text.slice(last, match.index)));
      const key = match[1].toLowerCase();
      if (txtTokenInfo(key)) editor.appendChild(createTplChip(key));
      else editor.appendChild(document.createTextNode(match[0]));
      last = re.lastIndex;
    }
    if (last < text.length) editor.appendChild(document.createTextNode(text.slice(last)));
  }

  // 把编辑器内容还原为模板字符串
  function serializeTplEditor(editor) {
    let out = '';
    (function walk(node) {
      node.childNodes.forEach(child => {
        if (child.nodeType === 3) {
          out += child.textContent;
        } else if (child.nodeType === 1) {
          const key = child.getAttribute ? child.getAttribute('data-tpl-token') : '';
          if (key) out += '{' + key + '}';
          else if (child.tagName === 'BR') out += ' ';
          else if (child.classList && child.classList.contains('tpl-chip')) return;
          else walk(child);
        }
      });
    })(editor);
    return out.replace(/\u00a0/g, ' ');
  }

  function insertTplChip(editor, key) {
    if (!editor) return;
    const chip = createTplChip(key);
    const sel = window.getSelection();
    let range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !editor.contains(range.commonAncestorContainer)) {
      editor.appendChild(chip);
    } else {
      range.deleteContents();
      range.insertNode(chip);
    }
    const after = document.createRange();
    after.setStartAfter(chip);
    after.collapse(true);
    if (sel) {
      sel.removeAllRanges();
      sel.addRange(after);
    }
    editor.focus();
  }

  // 从文件列表推断导出文件名：单文件用完整文件名，同一顶层文件夹用文件夹名
  function exportBaseName(files) {
    const list = (files || []).filter(Boolean);
    if (!list.length) return '';
    const paths = list.map(fileRelPath).filter(Boolean);
    if (!paths.length) return '';
    if (list.length === 1) {
      const parts = paths[0].split('/').filter(Boolean);
      return parts.length ? parts[parts.length - 1] : '';
    }
    const roots = paths.map(item => item.split('/').filter(Boolean)[0] || '');
    const first = roots[0];
    if (first && paths.some(item => item.indexOf('/') >= 0) && roots.every(root => root === first)) {
      return first;
    }
    return '';
  }

  async function api(path, options) {
    options = options || {};
    const opts = { method: options.method || 'GET', headers: Object.assign({}, options.headers) };
    const body = options.body;
    if (body instanceof Blob || body instanceof ArrayBuffer || body instanceof Uint8Array) {
      opts.body = body;
      if (!opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/octet-stream';
    } else if (body !== undefined && body !== null) {
      opts.body = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(path, opts);
    const contentType = response.headers.get('content-type') || '';
    let data = null;
    if (contentType.indexOf('application/json') >= 0) {
      try { data = await response.json(); } catch (err) { data = null; }
    } else {
      try { data = await response.text(); } catch (err) { data = null; }
    }
    if (response.status === 401 && data && data.auth_required) {
      if (location.pathname !== '/login') location.href = '/login';
      const authError = new Error('未登录');
      authError.status = 401;
      throw authError;
    }
    if (!response.ok) {
      const error = new Error((data && data.error) || ('请求失败 (' + response.status + ')'));
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function toast(message, type) {
    type = type || 'ok';
    const root = $('#toastRoot');
    const iconName = type === 'error' ? 'x' : type === 'warn' ? 'alert' : type === 'info' ? 'cloud' : 'check';
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = '<span class="toast-icon">' + icon(iconName) + '</span><span>' + esc(message) + '</span>';
    root.appendChild(el);
    while (root.children.length > 4) root.firstElementChild.remove();
    setTimeout(() => {
      el.classList.add('is-out');
      setTimeout(() => el.remove(), 280);
    }, 3200);
  }

  async function copyText(text, successMessage) {
    if (!text) {
      toast('暂无可复制的内容', 'warn');
      return false;
    }
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch (err) {
      ok = false;
    }
    if (!ok) {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '0';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        area.setSelectionRange(0, area.value.length);
        ok = document.execCommand('copy');
        area.remove();
      } catch (err) {
        ok = false;
      }
    }
    if (ok) toast(successMessage || '已复制到剪贴板', 'ok');
    else toast('复制失败，请手动选择链接复制', 'error');
    return ok;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function downloadText(text, filename) {
    downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), filename);
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }


  const THEME_MODES = ['system', 'light', 'dark'];
  const THEME_LABEL = { system: '跟随系统', light: '浅色', dark: '深色' };
  const THEME_ICON = { system: 'auto', light: 'sun', dark: 'moon' };

  function themeMode() {
    const mode = document.documentElement.dataset.themeMode;
    if (THEME_MODES.indexOf(mode) >= 0) return mode;
    try {
      const stored = localStorage.getItem(LS.theme);
      if (THEME_MODES.indexOf(stored) >= 0) return stored;
    } catch (err) { }
    return 'system';
  }

  function applyTheme(mode, persist) {
    if (THEME_MODES.indexOf(mode) < 0) mode = 'system';
    const dark = mode === 'dark' ||
      (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themeMode = mode;
    if (persist) {
      try { localStorage.setItem(LS.theme, mode); } catch (err) { }
      savePrefs({ theme: mode });
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#000000' : '#f5f5f7');
    const button = $('#themeBtn');
    if (button) {
      const label = '主题：' + THEME_LABEL[mode];
      button.innerHTML = icon(THEME_ICON[mode]);
      button.title = label + '（点击切换）';
      button.setAttribute('aria-label', label);
    }
  }

  function cycleTheme() {
    const index = THEME_MODES.indexOf(themeMode());
    const next = THEME_MODES[(index < 0 ? 0 : index + 1) % THEME_MODES.length];
    applyTheme(next, true);
    toast('主题已切换为' + THEME_LABEL[next], 'info');
  }

  function findFile(id) {
    return state.files.find(file => file.id === id) || null;
  }


  function moduleOf(file) {
    return (file && file.module) || 'ed2k';
  }

  function moduleFiles(module) {
    return state.files.filter(file => moduleOf(file) === module);
  }

  function currentModule() {
    if (state.tab === 'make') return 'make';
    if (state.tab === 'parse') return 'parse';
    return 'ed2k';
  }

  function getFileLink(id) {
    const file = findFile(id);
    return file && file.ed2k && file.ed2k.status === 'done' ? file.ed2k.link : '';
  }

  const EXT_GROUPS = [
    { cls: 'kind-video', icon: 'film', exts: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'ts', 'm2ts', 'webm', 'rmvb', 'rm', 'mpg', 'mpeg', 'm4v', '3gp', 'vob'] },
    { cls: 'kind-audio', icon: 'music', exts: ['mp3', 'flac', 'wav', 'aac', 'ape', 'ogg', 'm4a', 'wma', 'opus', 'dsd', 'dff', 'aiff'] },
    { cls: 'kind-image', icon: 'image', exts: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff', 'svg', 'heic', 'avif', 'raw'] },
    { cls: 'kind-archive', icon: 'archive', exts: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'torrent', 'cab'] },
    { cls: 'kind-code', icon: 'code', exts: ['js', 'ts', 'py', 'go', 'rs', 'c', 'cpp', 'h', 'java', 'json', 'xml', 'html', 'css', 'sh', 'yml', 'yaml', 'md', 'txt', 'log', 'srt', 'ass', 'vtt'] },
    { cls: 'kind-doc', icon: 'doc', exts: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'mobi', 'azw3', 'chm'] }
  ];

  function fileKind(name) {
    const dot = String(name || '').lastIndexOf('.');
    const ext = dot >= 0 ? String(name).slice(dot + 1).toLowerCase() : '';
    for (const group of EXT_GROUPS) {
      if (group.exts.indexOf(ext) >= 0) return group;
    }
    return { cls: 'kind-file', icon: 'file' };
  }


  async function refresh() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const query = state.rev >= 0 ? '?rev=' + encodeURIComponent(String(state.rev)) : '';
          const data = await api('/api/state' + query);
          applyState(data);
          pollFailures = 0;
          state.offlineNotified = false;
          return true;
        } catch (err) {
          if (err.status === 401) return false;
          // 生成期间服务端偶尔短暂繁忙，先重试一次再判定连接中断
          if (attempt === 0) {
            await sleepMs(350);
            continue;
          }
          pollFailures += 1;
          if (pollFailures >= 3 && !state.offlineNotified) {
            state.offlineNotified = true;
            toast('连接暂时中断，正在重试…', 'warn');
          }
          return false;
        }
      }
      return false;
    })();
    try {
      return await refreshInFlight;
    } finally {
      refreshInFlight = null;
    }
  }

  function applyState(data) {
    if (data && data.unchanged) {
      state.jobs = Array.isArray(data.jobs) ? data.jobs : state.jobs;
      renderSharedProgressPanels();
      if (state.tab === 'make') renderTorrentJob();
      notifyJobStatus();
      return;
    }
    const files = Array.isArray(data.files) ? data.files : [];
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    state.files = files;
    state.jobs = jobs;
    state.rev = data.rev;

    const ids = new Set(files.map(file => file.id));
    for (const id of Array.from(state.selected)) {
      if (!ids.has(id)) state.selected.delete(id);
    }
    for (const id of Array.from(state.torrentSelected)) {
      if (!ids.has(id)) state.torrentSelected.delete(id);
    }
    state.files.forEach(file => {
      if (file.complete) state.localUploads.delete(file.id);
    });

    renderAll();
    notifyJobStatus();
  }

  function notifyJobStatus() {
    if (!state.torrentJobId) return;
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job) return;
    if (state.lastJobStatus && job.status !== state.lastJobStatus) {
      if (job.status === 'done') toast('BT 种子已生成', 'ok');
      else if (job.status === 'error') toast('种子生成失败：' + (job.error || ''), 'error');
    }
    state.lastJobStatus = job.status;
  }

  function schedulePoll(delay) {
    clearTimeout(pollTimer);
    const active = state.localUploads.size > 0 ||
      state.files.some(file => file.ed2k && (file.ed2k.status === 'queued' || file.ed2k.status === 'running')) ||
      state.jobs.some(job => job.status === 'queued' || job.status === 'running');
    let wait = typeof delay === 'number' ? delay : (active ? 800 : 3000);
    if (document.hidden) wait = Math.max(wait, 30000);
    if (pollFailures) wait = Math.min(30000, wait * Math.pow(2, Math.min(pollFailures, 4)));
    pollTimer = setTimeout(async () => {
      await refresh();
      schedulePoll();
    }, wait);
  }


  function renderAll() {
    renderStats();
    renderFileList();
    renderImported();
    renderHistoryCard('ed2k', { card: 'historyCard', list: 'historyList', count: 'historyCount' });
    renderHistoryCard('make', { card: 'makeHistoryCard', list: 'makeHistoryList', count: 'makeHistoryCount' });
    updateSelectionUI();
    if (state.tab === 'make') {
      renderTorrentPicker();
      renderTorrentJob();
    } else if (state.tab === 'parse') {
      renderTorrentImport();
    }
  }

  function renderStats() {
    const files = moduleFiles('ed2k');
    const complete = files.filter(file => file.complete).length;
    const done = files.filter(file => file.ed2k && file.ed2k.status === 'done').length;
    const hashing = files.filter(file => file.ed2k && (file.ed2k.status === 'running' || file.ed2k.status === 'queued')).length;
    const total = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);

    $('#statFiles').textContent = String(files.length);
    $('#statFilesSub').textContent = files.length ? complete + ' 个已上传' : '等待添加';
    $('#statSize').textContent = fmtSize(total);
    $('#statSizeSub').textContent = hashing ? hashing + ' 个正在计算' : '支持大文件分片续传';
    $('#statLinks').textContent = String(done);
    $('#statLinksSub').textContent = hashing
      ? '后台异步计算中'
      : (files.length && done === files.length ? '全部完成' : '后台异步计算');
    $('#fileCount').textContent = files.length + ' 个文件';

    renderSharedProgressPanels();
  }

  // 统计与进度共用的文件集合：合并 ED2K / 制作种子两个模块，按指纹去重并取最靠前的状态
  function sharedEd2kFiles() {
    const rank = { done: 6, running: 5, queued: 4, paused: 3, error: 2, idle: 1 };
    const map = new Map();
    state.files.forEach(file => {
      if (!file.complete) return;
      const mod = moduleOf(file);
      if (mod !== 'ed2k' && mod !== 'make') return;
      const key = file.fingerprint || (file.name + '|' + file.size);
      const prev = map.get(key);
      if (!prev || (rank[ed2kStatusOf(file)] || 0) > (rank[ed2kStatusOf(prev)] || 0)) {
        map.set(key, file);
      }
    });
    return Array.from(map.values());
  }

  function ed2kProgressModel(files) {
    const list = files || [];
    const completeFiles = list.filter(file => file.complete);
    const totalBytes = completeFiles.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    let progressedBytes = 0;
    let hashingCount = 0;
    let pausedCount = 0;
    let errorCount = 0;
    completeFiles.forEach(file => {
      const ed2k = file.ed2k || {};
      const size = Number(file.size) || 0;
      if (ed2k.status === 'done') {
        progressedBytes += size;
      } else if (ed2k.status === 'error') {
        progressedBytes += size;
        errorCount += 1;
      } else if (ed2k.status === 'running' || ed2k.status === 'queued') {
        progressedBytes += size * Math.min(100, Math.max(0, Number(ed2k.progress) || 0)) / 100;
        hashingCount += 1;
      } else if (ed2k.status === 'paused') {
        pausedCount += 1;
      }
    });
    const percent = totalBytes ? Math.min(100, Math.round(progressedBytes / totalBytes * 100)) : 0;
    const finished = completeFiles.filter(file => file.ed2k && file.ed2k.status === 'done').length;
    return {
      percent: percent,
      finished: finished,
      total: completeFiles.length,
      hashingCount: hashingCount,
      pausedCount: pausedCount,
      errorCount: errorCount,
      uploading: list.length - completeFiles.length,
      allDone: !!completeFiles.length && finished === completeFiles.length && !errorCount
    };
  }

  function ed2kDetailText(model) {
    const parts = ['已生成 ' + model.finished + ' / ' + model.total + ' 个文件'];
    if (model.hashingCount) parts.push(model.hashingCount + ' 个计算中');
    if (model.pausedCount) parts.push(model.pausedCount + ' 个已暂停');
    if (model.errorCount) parts.push(model.errorCount + ' 个失败');
    if (model.uploading) parts.push(model.uploading + ' 个上传中');
    return parts.join(' · ');
  }

  function currentTorrentJob() {
    return state.jobs.find(item => item.id === state.torrentJobId) || null;
  }

  // 两个功能页共用的进行中任务视图（ED2K 哈希 / 内嵌哈希 / 种子生成）
  function computeSharedActivity() {
    if (ed2kPhase) {
      const files = ed2kPhase.ids.map(id => findFile(id)).filter(Boolean);
      const percent = Math.round(files.reduce((sum, file) => {
        return sum + (Number(file.ed2k && file.ed2k.progress) || 0);
      }, 0) / Math.max(files.length, 1));
      let paused = 0;
      let active = 0;
      files.forEach(file => {
        const status = ed2kStatusOf(file);
        if (status === 'paused') paused += 1;
        else if (status === 'queued' || status === 'running') active += 1;
      });
      const isPaused = ed2kPhase.paused || (!active && paused > 0);
      return {
        kind: 'ed2k',
        mode: isPaused ? 'paused' : 'active',
        percent: percent,
        text: (isPaused ? 'ED2K 已暂停 ' : '正在计算 ED2K ') + percent + '%',
        detail: '内嵌 ED2K 需先完成哈希 · ' + files.length + ' 个文件'
      };
    }
    const job = currentTorrentJob();
    if (job && (job.status === 'queued' || job.status === 'running')) {
      const percent = Math.max(0, Math.min(100, Number(job.progress) || 0));
      return {
        kind: 'torrent',
        mode: 'active',
        percent: percent,
        text: (job.status === 'queued' ? '等待生成 ' : '正在生成种子 ') + percent.toFixed(0) + '%',
        detail: job.message || '读取文件并计算 SHA-1 分块'
      };
    }
    if (job && job.status === 'paused') {
      const percent = Math.max(0, Math.min(100, Number(job.progress) || 0));
      return {
        kind: 'torrent',
        mode: 'paused',
        percent: percent,
        text: percent > 0 ? '已暂停生成 ' + percent.toFixed(0) + '%' : '已暂停生成',
        detail: '继续后将重新计算分块哈希'
      };
    }
    const model = ed2kProgressModel(sharedEd2kFiles());
    if (model.hashingCount || model.pausedCount) {
      return {
        kind: 'ed2k',
        mode: model.hashingCount ? 'active' : 'paused',
        percent: model.percent,
        text: model.hashingCount
          ? '计算 ED2K ' + model.percent + '%'
          : '已暂停计算 ' + model.percent + '%',
        detail: ed2kDetailText(model)
      };
    }
    return null;
  }

  function renderProgressPanel(panel, ids, view) {
    if (!panel) return;
    if (!view) {
      panel.hidden = true;
      panel.dataset.actionsMode = '';
      return;
    }
    panel.hidden = false;
    const text = $('#' + ids.text);
    const detail = $('#' + ids.detail);
    const bar = $('#' + ids.bar);
    if (text) text.textContent = view.text;
    if (detail) detail.textContent = view.detail;
    if (bar) bar.style.width = Math.round(view.percent) + '%';
    panel.classList.toggle('is-done', view.mode === 'done');

    const actions = $('#' + ids.actions);
    if (!actions) return;
    const isPhase = view.kind === 'ed2k' && !!ed2kPhase;
    const modeKey = view.kind + ':' + view.mode + (view.kind === 'ed2k' ? (isPhase ? ':phase' : ':hash') : '');
    if (panel.dataset.actionsMode === modeKey) return;
    panel.dataset.actionsMode = modeKey;
    let html = '';
    if (view.mode === 'active') {
      html = '<button class="icon-btn small" data-progress-act="pause" type="button" title="暂停">' + icon('pause') + '</button>' +
        '<button class="icon-btn small danger" data-progress-act="stop" type="button" title="停止">' + icon('x') + '</button>';
    } else if (view.mode === 'paused') {
      html = '<button class="icon-btn small" data-progress-act="resume" type="button" title="继续">' + icon('play') + '</button>' +
        '<button class="icon-btn small danger" data-progress-act="stop" type="button" title="停止">' + icon('x') + '</button>';
    }
    actions.innerHTML = html;
    if (!html) return;
    const handlers = view.kind === 'torrent'
      ? { pause: pauseTorrentJob, resume: resumeTorrentJob, stop: stopTorrentJob }
      : (isPhase
        ? { pause: pauseEd2kPhase, resume: resumeEd2kPhase, stop: stopEd2kPhase }
        : { pause: pauseEd2kHashing, resume: resumeEd2kHashing, stop: stopAllEd2kHashing });
    actions.querySelectorAll('[data-progress-act]').forEach(btn => {
      const act = btn.getAttribute('data-progress-act');
      if (handlers[act]) btn.addEventListener('click', handlers[act]);
    });
  }

  function renderSharedProgressPanels() {
    const activity = computeSharedActivity();

    const ed2kPanel = $('#ed2kProgress');
    if (ed2kPanel) {
      let view = activity;
      if (!view && moduleFiles('ed2k').length) {
        const model = ed2kProgressModel(sharedEd2kFiles());
        view = {
          kind: 'ed2k',
          mode: model.allDone ? 'done' : 'idle',
          percent: model.allDone ? 100 : model.percent,
          text: model.allDone ? '全部完成 100%' : '整体进度 ' + model.percent + '%',
          detail: ed2kDetailText(model)
        };
      }
      renderProgressPanel(ed2kPanel, {
        text: 'ed2kProgressText', detail: 'ed2kProgressDetail',
        bar: 'ed2kProgressBar', actions: 'ed2kProgressActions'
      }, view);
    }

    const torrentPanel = $('#torrentProgress');
    if (torrentPanel) {
      let view = activity;
      if (!view) {
        const job = currentTorrentJob();
        if (job && job.status === 'done') {
          const result = job.result || {};
          view = {
            kind: 'torrent',
            mode: 'done',
            percent: 100,
            text: '已完成 100%',
            detail: [
              result.file_count ? result.file_count + ' 个文件' : '',
              result.total_size ? fmtSize(result.total_size) : ''
            ].filter(Boolean).join(' · ') || '种子已生成'
          };
        }
      }
      renderProgressPanel(torrentPanel, {
        text: 'torrentProgressText', detail: 'torrentProgressDetail',
        bar: 'torrentProgressBar', actions: 'torrentProgressActions'
      }, view);
    }
  }

  function fileRelPath(file) {
    return String(file.rel_path || file.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function buildTree(files) {
    const root = { path: '', name: '', depth: 0, folders: [], folderMap: new Map(), files: [] };
    (files || []).forEach(file => {
      const parts = fileRelPath(file).split('/').filter(Boolean);
      const fileName = parts.pop() || file.name;
      let node = root;
      parts.forEach(part => {
        let child = node.folderMap.get(part);
        if (!child) {
          child = {
            path: node.path ? node.path + '/' + part : part,
            name: part,
            depth: node.depth + 1,
            folders: [],
            folderMap: new Map(),
            files: []
          };
          node.folderMap.set(part, child);
          node.folders.push(child);
        }
        node = child;
      });
      node.files.push(file);
      if (!file.name) file.name = fileName;
    });
    return root;
  }

  function flattenTree(root, collapsed) {
    const entries = [];
    function walk(node, depth) {
      node.folders.forEach(folder => {
        entries.push({ type: 'folder', folder: folder, depth: depth });
        if (!collapsed.has(folder.path)) walk(folder, depth + 1);
      });
      node.files.forEach(file => entries.push({ type: 'file', file: file, depth: depth }));
    }
    walk(root, 0);
    return entries;
  }

  function filesUnderFolder(path, files) {
    const prefix = String(path).replace(/\/+$/, '') + '/';
    return (files || moduleFiles('ed2k')).filter(file => fileRelPath(file).startsWith(prefix));
  }

  function createFolderRow(folder) {
    const row = document.createElement('div');
    row.className = 'file-row folder-row';
    row.dataset.folder = folder.path;
    row.innerHTML =
      '<button class="tree-toggle" type="button" data-act="toggle" title="展开 / 收起" aria-label="展开或收起">' + icon('chevron') + '</button>' +
      '<label class="checkbox" title="选中文件夹内全部文件">' +
        '<input type="checkbox">' +
        '<span class="box">' + icon('check') + '</span>' +
      '</label>' +
      '<div class="folder-icon">' + icon('folder') + '</div>' +
      '<div class="file-body">' +
        '<div class="file-title"><span class="file-name"></span><span class="badge neutral"></span></div>' +
        '<div class="file-meta meta-chips"></div>' +
      '</div>' +
      '<div class="file-actions">' +
        '<button class="icon-btn" type="button" data-act="copy-folder" title="复制文件夹内全部链接" aria-label="复制文件夹链接">' + icon('copy') + '</button>' +
        '<button class="icon-btn" type="button" data-act="export-folder" title="导出文件夹内全部链接" aria-label="导出文件夹链接">' + icon('download') + '</button>' +
      '</div>';
    return row;
  }

  function updateFolderRow(row, folder, depth) {
    const files = filesUnderFolder(folder.path);
    const total = files.length;
    const selectedCount = files.filter(file => state.selected.has(file.id)).length;
    const all = total > 0 && selectedCount === total;
    const partial = selectedCount > 0 && !all;
    const expanded = !state.collapsed.has(folder.path);
    const size = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    const done = files.filter(file => file.ed2k && file.ed2k.status === 'done' && file.ed2k.link).length;

    row.style.setProperty('--depth', String(Math.min(8, depth || 0)));
    row.classList.toggle('is-expanded', expanded);
    row.classList.toggle('is-selected', all);
    row.classList.toggle('is-partial', partial);

    const label = row.querySelector('.checkbox');
    label.classList.toggle('is-checked', all);
    label.classList.toggle('is-partial', partial);
    const checkbox = row.querySelector('input[type="checkbox"]');
    checkbox.checked = all;
    checkbox.indeterminate = partial;

    row.querySelector('.file-name').textContent = folder.name;
    row.querySelector('.file-name').title = folder.path;
    const badge = row.querySelector('.badge');
    badge.textContent = total + ' 个文件';
    badge.className = 'badge ' + (all ? 'success' : 'neutral');
    row.querySelector('.file-meta').innerHTML = metaChips([
      fmtSize(size),
      '已选 ' + selectedCount + '/' + total,
      done ? '可导出 ' + done : ''
    ]);

    row.querySelectorAll('[data-act="copy-folder"],[data-act="export-folder"]').forEach(button => {
      button.disabled = done === 0;
      button.classList.toggle('is-disabled', done === 0);
    });
  }

  function createFileRow(file) {
    const kind = fileKind(file.name);
    const row = document.createElement('div');
    row.className = 'file-row';
    row.dataset.id = file.id;
    row.innerHTML =
      '<label class="checkbox" title="选择文件">' +
        '<input type="checkbox">' +
        '<span class="box">' + icon('check') + '</span>' +
      '</label>' +
      '<div class="file-icon ' + kind.cls + '">' + icon(kind.icon) + '</div>' +
      '<div class="file-body">' +
        '<div class="file-title"><span class="file-name"></span><span class="badge neutral"></span></div>' +
        '<div class="file-meta-line">' +
          '<div class="file-meta meta-chips"></div>' +
          '<button class="link-chip" type="button" data-act="copy" title="复制链接" hidden><code></code><span class="chip-action">复制</span></button>' +
        '</div>' +
        '<div class="bar" hidden><span></span></div>' +
      '</div>' +
      '<div class="file-actions">' +
        '<button class="icon-btn" type="button" data-act="copy" title="复制链接" aria-label="复制链接">' + icon('copy') + '</button>' +
        '<button class="icon-btn" type="button" data-act="retry" title="重试上传" aria-label="重试上传" hidden>' + icon('refresh') + '</button>' +
        '<button class="icon-btn danger" type="button" data-act="delete" title="删除文件" aria-label="删除文件">' + icon('trash') + '</button>' +
      '</div>';
    return row;
  }

  function updateFileRow(row, file, depth) {
    const selected = state.selected.has(file.id);
    row.classList.toggle('is-selected', selected);
    row.style.setProperty('--depth', String(Math.min(8, depth || 0)));
    const label = row.querySelector('.checkbox');
    const checkbox = row.querySelector('input[type="checkbox"]');
    checkbox.checked = selected;
    checkbox.indeterminate = false;
    label.classList.toggle('is-checked', selected);
    label.classList.toggle('is-partial', false);

    const nameEl = row.querySelector('.file-name');
    nameEl.textContent = file.name;
    nameEl.title = file.rel_path || file.name;

    const local = state.localUploads.get(file.id);
    const ed2k = file.ed2k || { status: 'idle' };
    let badgeText = '';
    let badgeClass = 'neutral';
    let detail = [];
    let progress = null;
    let failed = false;

    if (!file.complete) {
      if (local && local.error) {
        badgeText = '上传失败';
        badgeClass = 'danger';
        detail = ['网络中断，点击右侧重试可续传'];
        failed = true;
      } else if (local) {
        const percent = local.total ? Math.min(100, Math.round(local.sent / local.total * 100)) : 0;
        badgeText = '上传中';
        badgeClass = 'info';
        detail = [fmtSize(local.sent) + ' / ' + fmtSize(local.total)];
        progress = percent;
      } else if (file.uploaded > 0) {
        badgeText = '待续传';
        badgeClass = 'warn';
        detail = ['已上传 ' + fmtSize(file.uploaded), '共 ' + fmtSize(file.size), '重新添加可续传'];
        progress = Math.round(file.uploaded / file.size * 100);
      } else {
        badgeText = '等待上传';
        badgeClass = 'neutral';
        detail = [fmtSize(file.size)];
        progress = 0;
      }
    } else if (ed2k.status === 'running') {
      badgeText = '计算中';
      badgeClass = 'info';
      detail = ['计算进度 ' + Math.round(ed2k.progress || 0) + '%'];
      progress = ed2k.progress || 0;
    } else if (ed2k.status === 'queued') {
      badgeText = '排队中';
      badgeClass = 'neutral';
      detail = ['等待哈希计算'];
    } else if (ed2k.status === 'paused') {
      badgeText = '已暂停';
      badgeClass = 'neutral';
      detail = ['哈希计算已暂停，可继续'];
    } else if (ed2k.status === 'done') {
      badgeText = '已生成';
      badgeClass = 'success';
      detail = [fmtSize(file.size)];
    } else if (ed2k.status === 'error') {
      badgeText = '计算失败';
      badgeClass = 'danger';
      detail = [ed2k.error || '哈希计算失败'];
      failed = true;
    } else {
      badgeText = '准备计算';
      badgeClass = 'neutral';
      detail = [fmtSize(file.size)];
    }

    const badge = row.querySelector('.badge');
    badge.textContent = badgeText;
    badge.className = 'badge ' + badgeClass;
    if (file.source === 'server' && file.complete) {
      nameEl.title = file.path || file.rel_path || file.name;
    }
    detail.unshift(addModeText(file));
    row.querySelector('.file-meta').innerHTML = metaChips(detail);
    row.classList.toggle('is-failed', failed);

    const bar = row.querySelector('.bar');
    const fill = bar.firstElementChild;
    if (progress === null) {
      bar.hidden = true;
    } else {
      bar.hidden = false;
      bar.classList.toggle('is-error', failed);
      fill.style.width = Math.max(0, Math.min(100, progress)) + '%';
    }

    const link = file.complete && ed2k.status === 'done' ? ed2k.link : '';
    const chip = row.querySelector('.link-chip');
    chip.hidden = !link;
    if (link) {
      chip.querySelector('code').textContent = link;
      chip.title = link;
    }
    row.querySelectorAll('[data-act="copy"]').forEach(button => {
      button.disabled = !link;
      button.classList.toggle('is-disabled', !link);
    });
    row.querySelector('[data-act="retry"]').hidden = !(local && local.error);
  }

  function renderFileList() {
    const list = $('#fileList');
    const tree = buildTree(moduleFiles('ed2k'));
    const entries = flattenTree(tree, state.collapsed);
    const seen = new Set();
    const folderSeen = new Set();
    const orderKeys = [];
    const displayOrder = [];

    entries.forEach(entry => {
      if (entry.type === 'folder') {
        const key = 'f:' + entry.folder.path;
        folderSeen.add(key);
        let row = folderEls.get(key);
        if (!row) {
          row = createFolderRow(entry.folder);
          folderEls.set(key, row);
        }
        updateFolderRow(row, entry.folder, entry.depth);
        orderKeys.push(key);
      } else {
        const file = entry.file;
        seen.add(file.id);
        displayOrder.push(file.id);
        let row = rowEls.get(file.id);
        if (!row) {
          row = createFileRow(file);
          rowEls.set(file.id, row);
        }
        updateFileRow(row, file, entry.depth);
        orderKeys.push('file:' + file.id);
      }
    });

    for (const [key, row] of Array.from(folderEls.entries())) {
      if (!folderSeen.has(key)) {
        row.remove();
        folderEls.delete(key);
      }
    }
    for (const [id, row] of Array.from(rowEls.entries())) {
      if (!seen.has(id)) {
        row.remove();
        rowEls.delete(id);
      }
    }

    state.displayOrder = displayOrder;

    const orderSig = orderKeys.join('|');
    if (orderSig !== state.treeOrderSig) {
      state.treeOrderSig = orderSig;
      const fragment = document.createDocumentFragment();
      entries.forEach(entry => {
        if (entry.type === 'folder') {
          const row = folderEls.get('f:' + entry.folder.path);
          if (row) fragment.appendChild(row);
        } else {
          const row = rowEls.get(entry.file.id);
          if (row) fragment.appendChild(row);
        }
      });
      list.appendChild(fragment);
    }

    $('#filesCard').hidden = false;
    list.hidden = false;
  }

  const MODULE_LABELS = { ed2k: 'ED2K 链接', make: '制作种子', parse: '解析种子', edit: '编辑种子' };

  function historyGroups(module) {
    const keyOf = file => (file.fingerprint || (file.name + '|' + file.size));
    const present = new Set();
    state.files.forEach(file => {
      if (file.complete && moduleOf(file) === module) present.add(keyOf(file));
    });
    const groups = new Map();
    state.files.forEach(file => {
      if (!file.complete || moduleOf(file) === module) return;
      if (present.has(keyOf(file))) return;
      const rel = String(file.rel_path || file.name || '');
      const seg = rel.indexOf('/') >= 0 ? rel.split('/')[0] : '';
      const key = seg ? 'dir:' + seg : 'file:' + file.id;
      let group = groups.get(key);
      if (!group) {
        group = {
          key: key,
          kind: seg ? 'folder' : 'file',
          name: seg || file.name,
          size: 0,
          files: [],
          created: 0,
          module: moduleOf(file)
        };
        groups.set(key, group);
      }
      group.size += Number(file.size) || 0;
      group.files.push(file.id);
      group.created = Math.max(group.created, Number(file.created) || 0);
    });
    return Array.from(groups.values()).sort((a, b) => b.created - a.created);
  }

  function renderHistoryCard(module, ids) {
    const card = $('#' + ids.card);
    const list = $('#' + ids.list);
    const count = $('#' + ids.count);
    if (!card || !list) return;
    const groups = historyGroups(module);
    card.hidden = groups.length === 0;
    if (count) count.textContent = String(groups.reduce((sum, group) => sum + group.files.length, 0));
    const sig = groups.map(group => group.key + ':' + group.files.length).join(',');
    if (state.historySig[module] === sig) return;
    state.historySig[module] = sig;
    list.innerHTML = groups.map(group => {
      const kind = group.kind === 'folder' ? { icon: 'folder' } : fileKind(group.name);
      const meta = group.kind === 'folder'
        ? metaChips([group.files.length + ' 个文件', fmtSize(group.size), '来自 ' + (MODULE_LABELS[group.module] || group.module)])
        : metaChips([fmtSize(group.size), '来自 ' + (MODULE_LABELS[group.module] || group.module)]);
      return '<div class="history-row">' +
        '<span class="history-icon ' + (group.kind === 'folder' ? 'is-folder' : (kind.cls || '')) + '">' + icon(kind.icon) + '</span>' +
        '<div class="history-body">' +
          '<div class="history-name" title="' + esc(group.name) + '">' + esc(group.name) + '</div>' +
          '<div class="history-meta meta-chips">' + meta + '</div>' +
        '</div>' +
        '<button class="mini-btn" type="button" data-history-add="' + group.files.join(',') + '" title="加入当前列表，不会重复上传">' +
          (group.kind === 'folder' ? '整组加入' : '加入') + '</button>' +
      '</div>';
    }).join('');
  }

  async function promoteHistory(ids, module) {
    if (!ids.length || state.historyBusy) return;
    state.historyBusy = true;
    try {
      const result = await api('/api/history/promote', {
        method: 'POST',
        body: { ids: ids, module: module }
      });
      const created = Number(result.created) || 0;
      const skipped = Number(result.skipped) || 0;
      toast(created
        ? '已加入 ' + created + ' 个文件' + (skipped ? '，' + skipped + ' 个已在列表' : '')
        : '这些文件已在当前列表', created ? 'ok' : 'info');
      if (created && module === 'make') {
        moduleFiles('make').forEach(file => {
          if (file.complete) state.torrentSelected.add(file.id);
        });
      }
      await refresh();
    } catch (err) {
      toast('加入失败：' + err.message, 'error');
    } finally {
      state.historyBusy = false;
    }
  }

  function renderImported() {
    const links = state.imported;
    $('#importedCard').hidden = links.length === 0;
    $('#importedCount').textContent = String(links.length);
    const signature = links.map(item => item.link).join('|');
    if (signature === state.lastImportedSig) return;
    state.lastImportedSig = signature;

    $('#importedList').innerHTML = links.map((item, index) =>
      '<div class="file-row imported-row">' +
        '<div class="imported-icon">' + icon('link') + '</div>' +
        '<div class="file-body">' +
          '<div class="file-title"><span class="file-name">' + esc(item.name) + '</span></div>' +
          '<div class="file-meta-line">' +
            '<div class="file-meta meta-chips">' + metaChips(['导入的链接', fmtSize(item.size)]) + '</div>' +
            '<button class="link-chip" type="button" data-import-copy="' + index + '" title="复制链接"><code>' + esc(item.link) + '</code><span class="chip-action">复制</span></button>' +
          '</div>' +
        '</div>' +
        '<div class="file-actions imported-actions">' +
          '<button class="icon-btn" type="button" data-import-copy="' + index + '" title="复制链接" aria-label="复制链接">' + icon('copy') + '</button>' +
          '<button class="icon-btn danger" type="button" data-import-remove="' + index + '" title="移除" aria-label="移除">' + icon('trash') + '</button>' +
        '</div>' +
      '</div>'
    ).join('');
  }

  function updateSelectionUI() {
    const ed2kFiles = moduleFiles('ed2k');
    const total = ed2kFiles.length;
    const selected = state.selected.size;
    const selectAll = $('#selectAll');
    selectAll.checked = total > 0 && selected === total;
    selectAll.indeterminate = selected > 0 && selected < total;
    selectAll.disabled = total === 0;
    const selectLabel = selectAll.closest('.checkbox');
    if (selectLabel) {
      selectLabel.classList.toggle('is-checked', selectAll.checked);
      selectLabel.classList.toggle('is-partial', selectAll.indeterminate);
    }

    const selectedReady = ed2kFiles.filter(file => state.selected.has(file.id) && file.ed2k && file.ed2k.status === 'done').length;

    updateSelectionBar();

    const doneAll = ed2kFiles.filter(file => file.ed2k && file.ed2k.status === 'done').length;
    const canAll = doneAll > 0 || state.imported.length > 0;
    $('#copyAllBtn').disabled = !canAll;
    $('#exportAllBtn').disabled = !canAll;
    const pushTarget = selected > 0 ? selectedReady : doneAll;
    $('#push115LinksBtn').disabled = pushTarget === 0;
    $('#deleteSelectedBtn').disabled = ed2kFiles.length === 0;
    $('#rehashBtn').disabled = !ed2kFiles.some(file => file.complete);

    const hasImported = state.imported.length > 0;
    ['copyImportedBtn', 'exportImportedBtn', 'clearImportedBtn'].forEach(id => {
      const el = $('#' + id);
      if (el) el.disabled = !hasImported;
    });
  }

  function updateSelectionBar() {
    const bar = $('#selectionBar');
    const tab = state.tab;
    $('#ed2kSelectionActions').hidden = tab !== 'ed2k';
    $('#makeSelectionActions').hidden = tab !== 'make';
    $('#editSelectionActions').hidden = tab !== 'edit';
    $('#parseSelectionActions').hidden = tab !== 'parse';

    if (tab === 'ed2k') {
      updateEd2kQbButtons();
      const count = state.selected.size;
      const total = moduleFiles('ed2k').length;
      const done = moduleFiles('ed2k').filter(file => file.ed2k && file.ed2k.status === 'done').length;
      setSelectionLabel(count
        ? metaChips(['已选 ' + count + ' 项'])
        : (total ? metaChips([total + ' 个文件', '已生成 ' + done + ' 条']) : '暂无文件'));
      bar.classList.toggle('show', total > 0 || state.imported.length > 0);
      return;
    }
    if (tab === 'make') {
      const complete = moduleFiles('make').filter(file => file.complete);
      const count = state.torrentSelected.size;
      const hasResult = !!currentTorrentResult();
      updateTorrentResultActions();
      setSelectionLabel(hasResult
        ? metaChips(['种子已生成', count ? '已选 ' + count + ' 项' : ''])
        : (count ? metaChips(['已选 ' + count + ' 项'])
          : (complete.length ? metaChips([complete.length + ' 个文件']) : '选择文件或文件夹开始')));
      bar.classList.add('show');
      const anySelected = complete.some(file => state.torrentSelected.has(file.id));
      setToggleButton($('#torrentSelectAll'), anySelected ? '取消' : '全选', anySelected ? 'square' : 'check-square');
      $('#torrentSelectAll').disabled = complete.length === 0;
      $('#torrentRemoveBtn').disabled = moduleFiles('make').length === 0;
      updateTorrentButtons();
      return;
    }
    if (tab === 'edit') {
      const count = state.editorSelected.size;
      const total = state.editorTorrents.length;
      setSelectionLabel(total
        ? metaChips(['已载入 ' + total + ' 个种子', count ? '已选 ' + count + ' 项' : ''])
        : '尚未载入种子');
      setToggleButton($('#editSelectAll'), count > 0 ? '取消' : '全选', count > 0 ? 'square' : 'check-square');
      $('#editSelectAll').disabled = total === 0;
      $('#editSelectNone').disabled = count === 0;
      $('#editRemoveBtn').disabled = total === 0;
      bar.classList.toggle('show', total > 0);
      return;
    }

    const available = parsePushableItems();
    const picked = available.filter(item => state.parseSelected.has(item.key));
    setSelectionLabel(metaChips([
      '已选 ' + picked.length + ' 项',
      available.length ? '可离线 ' + available.length + ' 条' : ''
    ]));
    bar.classList.toggle('show', picked.length > 0);
    ['parseBarCopy', 'parseBarExport', 'parseBarPush115'].forEach(id => {
      const button = $('#' + id);
      if (button) button.disabled = picked.length === 0;
    });
  }

  function updateEd2kQbButtons() {
    const holder = $('#ed2kBarQb');
    if (!holder) return;
    const servers = (state.integrations && state.integrations.qb_servers) || [];
    const sig = servers.map(server => server.id + ':' + server.name).join('|');
    if (holder.dataset.sig === sig) return;
    holder.dataset.sig = sig;
    holder.innerHTML = servers.map(server =>
      '<button class="btn btn-secondary btn-sm" type="button" data-qb-push="' + esc(server.id) + '" title="创建种子并推送到 ' + esc(server.name) + '">' +
        icon('server') + '推送 ' + esc(server.name) + '</button>'
    ).join('');
  }


  function setSelected(id, value, moveAnchor) {
    if (value) state.selected.add(id);
    else state.selected.delete(id);
    if (moveAnchor !== false) state.anchorId = id;
    renderFileList();
    updateSelectionUI();
  }

  function rangeSelect(id, value) {
    const order = state.displayOrder.length
      ? state.displayOrder
      : moduleFiles('ed2k').map(file => file.id);
    const end = order.indexOf(id);
    if (end < 0) return;
    let start = state.anchorId ? order.indexOf(state.anchorId) : end;
    if (start < 0) start = end;
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    for (let index = from; index <= to; index += 1) {
      const fileId = order[index];
      if (value) state.selected.add(fileId);
      else state.selected.delete(fileId);
    }
    renderFileList();
    updateSelectionUI();
  }

  function toggleFolderSelected(path, value) {
    filesUnderFolder(path).forEach(file => {
      if (value) state.selected.add(file.id);
      else state.selected.delete(file.id);
    });
    state.anchorId = null;
    renderFileList();
    updateSelectionUI();
  }

  function selectAllFiles() {
    moduleFiles('ed2k').forEach(file => state.selected.add(file.id));
    state.anchorId = null;
    renderFileList();
    updateSelectionUI();
  }

  function clearSelection() {
    state.selected.clear();
    state.anchorId = null;
    renderFileList();
    updateSelectionUI();
  }


  function collectLinks(options) {
    options = options || {};
    const seen = new Set();
    const links = [];
    const files = options.files
      ? options.files
      : options.selectedOnly
        ? moduleFiles('ed2k').filter(file => state.selected.has(file.id))
        : moduleFiles('ed2k');
    for (const file of files) {
      const link = file.ed2k && file.ed2k.link;
      if (file.ed2k && file.ed2k.status === 'done' && link && !seen.has(link)) {
        seen.add(link);
        links.push(link);
      }
    }
    if (options.includeImported) {
      for (const item of state.imported) {
        if (item.link && !seen.has(item.link)) {
          seen.add(item.link);
          links.push(item.link);
        }
      }
    }
    return links;
  }

  async function copyAllLinks() {
    const links = collectLinks({ includeImported: true });
    if (!links.length) {
      toast('暂无可复制的链接', 'warn');
      return;
    }
    await copyText(links.join('\r\n'), '已复制 ' + links.length + ' 条链接');
  }

  function exportAllLinks() {
    const links = collectLinks({ includeImported: true });
    if (!links.length) {
      toast('暂无可导出的链接', 'warn');
      return;
    }
    const doneFiles = moduleFiles('ed2k').filter(file => file.ed2k && file.ed2k.status === 'done' && file.ed2k.link);
    const base = exportBaseName(doneFiles) || 'ed2k-links';
    downloadText(links.join('\r\n') + '\r\n', txtExportName(base));
    toast('已导出 ' + links.length + ' 条链接', 'ok');
  }

  async function copyFolderLinks(path) {
    const links = collectLinks({ files: filesUnderFolder(path) });
    if (!links.length) {
      toast('该文件夹内还没有生成链接', 'warn');
      return;
    }
    await copyText(links.join('\r\n'), '已复制 ' + links.length + ' 条链接');
  }

  function exportFolderLinks(path) {
    const links = collectLinks({ files: filesUnderFolder(path) });
    if (!links.length) {
      toast('该文件夹内还没有生成链接', 'warn');
      return;
    }
    const parts = String(path).split('/').filter(Boolean);
    const base = parts.length ? parts[parts.length - 1] : 'folder';
    downloadText(links.join('\r\n') + '\r\n', txtExportName(base));
    toast('已导出 ' + links.length + ' 条链接', 'ok');
  }

  function copyImported() {
    const links = state.imported.map(item => item.link).filter(Boolean);
    if (!links.length) {
      toast('暂无导入的链接', 'warn');
      return;
    }
    copyText(links.join('\r\n'), '已复制 ' + links.length + ' 条导入链接');
  }

  function exportImported() {
    const links = state.imported.map(item => item.link).filter(Boolean);
    if (!links.length) {
      toast('暂无导入的链接', 'warn');
      return;
    }
    downloadText(links.join('\r\n') + '\r\n', 'ed2k-imported-' + stamp() + '.txt');
    toast('已导出 ' + links.length + ' 条导入链接', 'ok');
  }

  function clearImported() {
    state.imported = [];
    saveJSON(LS.imported, []);
    savePrefs({ imported: [] });
    state.lastImportedSig = '';
    renderImported();
    updateSelectionUI();
    toast('已清空导入的链接', 'ok');
  }

  function addImported(links) {
    const map = new Map(state.imported.map(item => [item.link, item]));
    let added = 0;
    links.forEach(item => {
      if (!item.link || map.has(item.link)) return;
      map.set(item.link, { name: item.name, size: item.size, hash: item.hash, link: item.link });
      added += 1;
    });
    state.imported = Array.from(map.values());
    saveJSON(LS.imported, state.imported);
    savePrefs({ imported: state.imported });
    state.lastImportedSig = '';
    renderImported();
    updateSelectionUI();
    toast(added ? '已导入 ' + added + ' 条链接' : '这些链接已经在列表中', added ? 'ok' : 'info');
  }


  async function deleteFiles(ids) {
    const unique = Array.from(new Set(ids)).filter(Boolean);
    if (!unique.length) return;
    try {
      const result = await api('/api/files', { method: 'DELETE', body: { ids: unique } });
      unique.forEach(id => {
        state.selected.delete(id);
        state.torrentSelected.delete(id);
        state.localUploads.delete(id);
      });
      state.anchorId = null;
      await refresh();
      toast('已删除 ' + (result && result.deleted ? result.deleted : unique.length) + ' 个文件', 'ok');
      schedulePoll(300);
    } catch (err) {
      toast('删除失败：' + err.message, 'error');
    }
  }

  async function rehashFiles() {
    const ids = state.selected.size
      ? Array.from(state.selected)
      : moduleFiles('ed2k').filter(file => file.complete).map(file => file.id);
    if (!ids.length) {
      toast('没有可计算的已上传文件', 'warn');
      return;
    }
    try {
      const result = await api('/api/ed2k/hash', { method: 'POST', body: { ids } });
      toast(result.queued ? '已开始计算 ' + result.queued + ' 个文件' : '没有需要计算的文件', result.queued ? 'info' : 'warn');
      schedulePoll(300);
      await refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  }


  async function pauseEd2kHashing() {
    const wasComputing = !!ed2kPhase;
    if (ed2kPhase) {
      ed2kPhase.cancelled = true;
      ed2kPhase = null;
      renderTorrentJob();
      updateTorrentButtons();
    }
    try {
      const result = await api('/api/ed2k/pause', { method: 'POST', body: {} });
      toast(wasComputing ? '已暂停计算，本次生成已取消' : (result.paused ? '已暂停 ' + result.paused + ' 个文件' : '没有正在计算的文件'), (result.paused || wasComputing) ? 'info' : 'warn');
      schedulePoll(200);
      await refresh();
    } catch (err) {
      toast('暂停失败：' + err.message, 'error');
    }
  }

  async function resumeEd2kHashing() {
    try {
      const result = await api('/api/ed2k/resume', { method: 'POST', body: {} });
      toast(result.queued ? '已继续计算 ' + result.queued + ' 个文件' : '没有已暂停的文件', result.queued ? 'info' : 'warn');
      schedulePoll(200);
      await refresh();
    } catch (err) {
      toast('继续失败：' + err.message, 'error');
    }
  }

  async function stopAllEd2kHashing() {
    if (ed2kPhase) {
      ed2kPhase.cancelled = true;
      ed2kPhase = null;
      renderTorrentJob();
      updateTorrentButtons();
    }
    try {
      const result = await api('/api/ed2k/cancel', { method: 'POST', body: {} });
      toast(result.cancelled ? '已停止计算 ' + result.cancelled + ' 个文件' : '没有正在计算的文件', result.cancelled ? 'info' : 'warn');
      schedulePoll(200);
      await refresh();
    } catch (err) {
      toast('停止失败：' + err.message, 'error');
    }
  }

  function resetUploadBatch() {
    uploadBatch.gen += 1;
    uploadBatch.items.clear();
    uploadBatch.activeKeys.clear();
    uploadBatch.createdIds.clear();
    uploadBatch.currentKey = '';
    uploadBatch.active = true;
    uploadBatch.paused = false;
    uploadBatch.cancelled = false;
    if (uploadBatch.hideTimer) {
      clearTimeout(uploadBatch.hideTimer);
      uploadBatch.hideTimer = null;
    }
  }

  function updateUploadItem(key, patch) {
    const item = uploadBatch.items.get(key);
    if (!item) return;
    Object.assign(item, patch);
    renderUploadProgress();
  }

  function renderUploadProgress() {
    const panel = $('#uploadPanel');
    if (!panel) return;
    const items = Array.from(uploadBatch.items.values());
    if (!items.length) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const total = items.length;
    const processed = items.filter(item =>
      item.status === 'done' || item.status === 'failed' || item.status === 'skipped').length;
    const totalBytes = items.reduce((sum, item) => sum + (item.size || 0), 0);
    const sentBytes = items.reduce((sum, item) => {
      if (item.status === 'done') return sum + (item.size || 0);
      return sum + Math.min(item.sent || 0, item.size || 0);
    }, 0);
    let percent = totalBytes > 0
      ? (sentBytes / totalBytes) * 100
      : (total ? (processed / total) * 100 : 0);
    if (!uploadBatch.cancelled && !uploadBatch.active) percent = 100;
    percent = Math.max(0, Math.min(100, percent));

    $('#uploadTitle').textContent = uploadBatch.cancelled
      ? '已取消添加'
      : uploadBatch.paused
        ? '已暂停'
        : uploadBatch.active ? '正在添加文件' : '添加完成';
    $('#uploadCount').textContent = '已处理 ' + processed + ' / ' + total + ' 项';
    $('#uploadPercent').textContent = Math.round(percent) + '%';
    $('#uploadOverallBar').style.width = percent + '%';

    const current = uploadBatch.items.get(uploadBatch.currentKey) ||
      items.find(item => item.status === 'uploading') || null;
    if (current) {
      const currentPercent = current.size > 0
        ? Math.min(100, ((current.status === 'done' ? current.size : current.sent || 0) / current.size) * 100)
        : 0;
      $('#uploadCurrentName').textContent = current.name;
      $('#uploadCurrentPct').textContent =
        fmtSize(current.status === 'done' ? current.size : current.sent || 0) + ' / ' + fmtSize(current.size) +
        ' · ' + Math.round(currentPercent) + '%';
      const showFileBar = current.status === 'uploading' && current.size >= CHUNK_SIZE;
      $('#uploadFileTrack').hidden = !showFileBar;
      if (showFileBar) $('#uploadFileBar').style.width = currentPercent + '%';
    } else {
      $('#uploadCurrentName').textContent = uploadBatch.active ? '等待队列中的文件…' : '全部处理完成';
      $('#uploadCurrentPct').textContent = '';
      $('#uploadFileTrack').hidden = true;
    }

    $('#uploadPauseBtn').textContent = uploadBatch.paused ? '继续' : '暂停';
    $('#uploadPauseBtn').disabled = !uploadBatch.active;
    $('#uploadCancelBtn').disabled = !uploadBatch.active;
  }

  function waitWhilePaused() {
    return new Promise(resolve => {
      const check = () => {
        if (!uploadBatch.paused || uploadBatch.cancelled) resolve();
        else setTimeout(check, 150);
      };
      check();
    });
  }

  function uploadCancelledError() {
    const error = new Error('已取消上传');
    error.cancelled = true;
    return error;
  }

  function cancelUploads() {
    if (!uploadBatch.active) return;
    uploadBatch.cancelled = true;
    uploadBatch.paused = false;
    uploadQueue.splice(0).forEach(job => {
      state.uploading.delete(job.key);
      const item = uploadBatch.items.get(job.key);
      if (item && item.status === 'queued') item.status = 'skipped';
    });
    uploadAborters.forEach(controller => controller.abort());
    uploadAborters.clear();
    renderUploadProgress();
    if (activeUploads === 0 && !uploadQueue.length) finishUploadBatch();
  }

  function toggleUploadPause() {
    if (!uploadBatch.active) return;
    uploadBatch.paused = !uploadBatch.paused;
    renderUploadProgress();
    if (!uploadBatch.paused) pumpUploads();
  }

  function finishUploadBatch() {
    if (!uploadBatch.active || uploadBatch.cancelled) {
      if (uploadBatch.active && uploadBatch.cancelled && activeUploads === 0 && !uploadQueue.length) {
        uploadBatch.active = false;
        renderUploadProgress();
        const ids = Array.from(uploadBatch.createdIds);
        uploadBatch.createdIds.clear();
        if (ids.length) {
          ids.forEach(id => state.localUploads.delete(id));
          api('/api/files', { method: 'DELETE', body: { ids: ids } })
            .then(() => refresh())
            .catch(() => {});
        }
        toast('已取消文件添加', 'warn');
        scheduleUploadPanelHide(900);
      }
      return;
    }
    if (activeUploads > 0 || uploadQueue.length) return;
    uploadBatch.active = false;
    renderUploadProgress();
    const items = Array.from(uploadBatch.items.values());
    const failed = items.filter(item => item.status === 'failed').length;
    const skipped = items.filter(item => item.status === 'skipped').length;
    const done = items.filter(item => item.status === 'done').length;
    if (failed) toast('添加完成：成功 ' + done + ' 个，失败 ' + failed + ' 个', 'warn');
    else if (skipped) toast('添加完成：新增 ' + done + ' 个，跳过 ' + skipped + ' 个', 'info');
    else toast('已添加 ' + done + ' 个文件', 'ok');
    scheduleUploadPanelHide(1800);
  }

  function scheduleUploadPanelHide(delay) {
    if (uploadBatch.hideTimer) clearTimeout(uploadBatch.hideTimer);
    const gen = uploadBatch.gen;
    uploadBatch.hideTimer = setTimeout(() => {
      uploadBatch.hideTimer = null;
      if (uploadBatch.gen === gen && !uploadBatch.active) $('#uploadPanel').hidden = true;
    }, delay);
  }

  function addItems(items, module) {
    module = module || currentModule();
    const accepted = [];
    for (const item of items) {
      const file = item.file;
      if (!file) continue;
      if (!file.size) {
        toast('已跳过空文件：' + file.name, 'warn');
        continue;
      }
      const relPath = String(item.relPath || file.name).replace(/\\/g, '/');
      const key = module + '|' + relPath + '|' + file.size + '|' + (file.lastModified || 0);
      if (state.uploading.has(key)) continue;
      state.uploading.add(key);
      accepted.push({ file: file, relPath: relPath, key: key, module: module });
    }
    if (!accepted.length) return;
    if (!uploadBatch.active || uploadBatch.cancelled) resetUploadBatch();
    accepted.forEach(job => {
      uploadQueue.push(job);
      uploadBatch.items.set(job.key, {
        name: job.file.name,
        size: job.file.size,
        sent: 0,
        status: 'queued'
      });
    });
    if (!uploadBatch.currentKey) uploadBatch.currentKey = accepted[0].key;
    renderUploadProgress();
    pumpUploads();
    toast(accepted.length === 1
      ? '正在上传 ' + accepted[0].file.name
      : '已加入 ' + accepted.length + ' 个文件', 'info');
  }

  function pumpUploads() {
    while (!uploadBatch.cancelled && !uploadBatch.paused && activeUploads < MAX_PARALLEL_UPLOADS && uploadQueue.length) {
      const job = uploadQueue.shift();
      const gen = uploadBatch.gen;
      activeUploads += 1;
      uploadBatch.activeKeys.add(job.key);
      uploadBatch.currentKey = job.key;
      runUpload(job, gen).finally(() => {
        activeUploads -= 1;
        uploadBatch.activeKeys.delete(job.key);
        if (uploadBatch.currentKey === job.key) {
          const next = Array.from(uploadBatch.activeKeys).pop();
          if (next) {
            uploadBatch.currentKey = next;
          } else {
            const queued = Array.from(uploadBatch.items.entries())
              .find(entry => entry[1].status === 'queued');
            uploadBatch.currentKey = queued ? queued[0] : '';
          }
        }
        pumpUploads();
        finishUploadBatch();
      });
    }
    if (!uploadQueue.length && activeUploads === 0) finishUploadBatch();
  }

  async function runUpload(job, gen) {
    const file = job.file;
    const stale = () => gen !== uploadBatch.gen;
    try {
      await waitWhilePaused();
      if (stale() || uploadBatch.cancelled) throw uploadCancelledError();

      const init = await api('/api/uploads/init', {
        method: 'POST',
        body: {
          name: file.name,
          rel_path: job.relPath,
          size: file.size,
          mtime: file.lastModified || 0,
          module: job.module || 'ed2k'
        }
      });
      if (stale()) return;
      const id = init.id;
      if (uploadBatch.cancelled) {
        uploadBatch.createdIds.add(id);
        throw uploadCancelledError();
      }
      if (init.complete) {
        state.uploading.delete(job.key);
        updateUploadItem(job.key, { status: 'skipped', sent: file.size });
        toast('已存在：' + file.name + '，已跳过', 'info');
        await refresh();
        return;
      }

      const local = {
        sent: Number(init.offset) || 0,
        total: file.size,
        file: file,
        relPath: job.relPath,
        key: job.key,
        module: job.module || 'ed2k',
        error: false
      };
      state.localUploads.set(id, local);
      uploadBatch.createdIds.add(id);
      updateUploadItem(job.key, { sent: local.sent, status: 'uploading' });
      await refresh();

      let offset = local.sent;
      while (offset < file.size) {
        await waitWhilePaused();
        if (stale()) throw uploadCancelledError();
        if (uploadBatch.cancelled) throw uploadCancelledError();

        const end = Math.min(offset + CHUNK_SIZE, file.size);
        const controller = new AbortController();
        uploadAborters.add(controller);
        let response;
        try {
          response = await fetch('/api/uploads/' + id + '/chunk?offset=' + offset, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: file.slice(offset, end),
            signal: controller.signal
          });
        } finally {
          uploadAborters.delete(controller);
        }
        if (stale()) throw uploadCancelledError();
        if (response.status === 409) {
          let data = null;
          try { data = await response.json(); } catch (err) { data = null; }
          if (data && typeof data.offset === 'number' && data.offset !== offset) {
            offset = data.offset;
            local.sent = offset;
            updateUploadItem(job.key, { sent: offset });
            if (state.tab === 'ed2k') renderFileList();
            continue;
          }
          throw new Error((data && data.error) || '上传状态冲突');
        }
        if (!response.ok) {
          let message = '上传失败';
          try {
            const data = await response.json();
            if (data && data.error) message = data.error;
          } catch (err) { }
          throw new Error(message);
        }
        offset = end;
        local.sent = offset;
        updateUploadItem(job.key, { sent: offset });
        if (state.tab === 'ed2k') renderFileList();
      }

      if (stale()) return;
      await api('/api/uploads/' + id + '/complete', { method: 'POST', body: {} });
      state.localUploads.delete(id);
      uploadBatch.createdIds.delete(id);
      state.uploading.delete(job.key);
      updateUploadItem(job.key, { status: 'done', sent: file.size });
      if ((job.module || 'ed2k') === 'make') state.torrentTouched = false;
      refresh().then(() => schedulePoll(400)).catch(() => {});
    } catch (err) {
      state.uploading.delete(job.key);
      if (stale()) return;
      const cancelled = err && (err.cancelled || uploadBatch.cancelled || err.name === 'AbortError');
      if (cancelled) {
        updateUploadItem(job.key, { status: 'skipped' });
        return;
      }
      let errorLocalId = null;
      for (const [id, record] of state.localUploads.entries()) {
        if (record.key === job.key) {
          errorLocalId = id;
          break;
        }
      }
      if (errorLocalId) {
        const record = state.localUploads.get(errorLocalId);
        record.error = true;
        record.file = file;
        record.relPath = job.relPath;
        record.key = job.key;
        record.total = file.size;
      }
      updateUploadItem(job.key, { status: 'failed' });
      toast('上传失败：' + err.message, 'error');
      renderFileList();
    }
  }

  function retryUpload(id) {
    const record = state.localUploads.get(id);
    if (!record || !record.file) {
      toast('请重新添加该文件以续传', 'warn');
      return;
    }
    if (state.uploading.has(record.key)) return;
    record.error = false;
    state.uploading.add(record.key);
    state.localUploads.set(id, record);
    if (!uploadBatch.active || uploadBatch.cancelled) resetUploadBatch();
    uploadBatch.items.set(record.key, {
      name: record.file.name,
      size: record.file.size,
      sent: Number(record.sent) || 0,
      status: 'queued'
    });
    if (!uploadBatch.currentKey) uploadBatch.currentKey = record.key;
    uploadQueue.push({ file: record.file, relPath: record.relPath, key: record.key, module: record.module || 'ed2k' });
    renderUploadProgress();
    renderFileList();
    pumpUploads();
  }


  function syncTorrentSelection() {
    if (state.torrentTouched) return;
    const ids = moduleFiles('make').filter(file => file.complete).map(file => file.id);
    const same = ids.length === state.torrentSelected.size &&
      ids.every(id => state.torrentSelected.has(id));
    if (!same) state.torrentSelected = new Set(ids);
  }

  function selectedCompleteFiles() {
    return Array.from(state.torrentSelected)
      .map(id => findFile(id))
      .filter(file => file && file.complete);
  }

  let ed2kPhase = null;

  function ed2kStatusOf(file) {
    return file && file.ed2k ? file.ed2k.status : 'idle';
  }

  function sleepMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function computeEd2kForSelection(ids, onProgress) {
    const toggle = $('#torrentEmbedEd2k');
    if (!toggle || !toggle.checked) {
      if (onProgress) onProgress(100);
      return true;
    }
    const missing = ids.filter(id => {
      const file = findFile(id);
      if (!file) return false;
      const status = ed2kStatusOf(file);
      return status !== 'done' && status !== 'error';
    });
    if (!missing.length) {
      if (onProgress) onProgress(100);
      return true;
    }
    ed2kPhase = { ids: missing, cancelled: false, paused: false };
    renderTorrentJob();
    updateTorrentButtons();
    try {
      await api('/api/ed2k/hash', { method: 'POST', body: { ids: missing } });
    } catch (err) {
      ed2kPhase = null;
      renderTorrentJob();
      updateTorrentButtons();
      toast('启动 ED2K 计算失败：' + err.message, 'error');
      return false;
    }
    const started = Date.now();
    try {
      while (Date.now() - started < 3600000) {
        await sleepMs(450);
        if (!ed2kPhase || ed2kPhase.cancelled) return false;
        if (ed2kPhase.paused) continue;
        await refresh();
        renderTorrentJob();
        updateTorrentButtons();
        if (onProgress) {
          const files = missing.map(id => findFile(id)).filter(Boolean);
          onProgress(files.reduce((sum, file) => {
            return sum + (Number(file.ed2k && file.ed2k.progress) || 0);
          }, 0) / Math.max(files.length, 1));
        }
        const active = missing.some(id => {
          const status = ed2kStatusOf(findFile(id));
          return status === 'queued' || status === 'running';
        });
        if (!active) break;
      }
    } finally {
      ed2kPhase = null;
      renderTorrentJob();
      updateTorrentButtons();
    }
    if (onProgress) onProgress(100);
    const failed = missing.filter(id => ed2kStatusOf(findFile(id)) === 'error');
    if (failed.length) {
      toast('有 ' + failed.length + ' 个文件 ED2K 计算失败，将跳过内嵌', 'warn');
    }
    return true;
  }

  async function stopEd2kPhase() {
    if (!ed2kPhase) return;
    const ids = ed2kPhase.ids.slice();
    ed2kPhase.cancelled = true;
    ed2kPhase = null;
    try {
      await api('/api/ed2k/cancel', { method: 'POST', body: { ids } });
    } catch (err) {
      // 忽略停止请求失败，界面已结束等待
    }
    renderTorrentJob();
    updateTorrentButtons();
    toast('已停止计算 ED2K', 'info');
  }

  async function pauseEd2kPhase() {
    if (!ed2kPhase) return;
    ed2kPhase.paused = true;
    try {
      await api('/api/ed2k/pause', { method: 'POST', body: {} });
      toast('已暂停计算 ED2K', 'info');
    } catch (err) {
      ed2kPhase.paused = false;
      toast('暂停失败：' + err.message, 'error');
    }
    renderTorrentJob();
    updateTorrentButtons();
  }

  async function resumeEd2kPhase() {
    if (!ed2kPhase) return;
    ed2kPhase.paused = false;
    try {
      await api('/api/ed2k/resume', { method: 'POST', body: {} });
      toast('已继续计算 ED2K', 'info');
    } catch (err) {
      toast('继续失败：' + err.message, 'error');
    }
    renderTorrentJob();
    updateTorrentButtons();
  }

  async function pauseTorrentJob() {
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job) return;
    try {
      await api('/api/torrent/pause', { method: 'POST', body: { job_id: job.id } });
      toast('已暂停生成种子', 'info');
      // 乐观更新为暂停，界面立即切换；随后由轮询确认后台已停止
      if (job.status === 'running' || job.status === 'queued') job.status = 'paused';
      schedulePoll(300);
      renderTorrentJob();
      await refresh();
      renderTorrentJob();
    } catch (err) {
      toast('暂停失败：' + err.message, 'error');
    }
  }

  async function resumeTorrentJob() {
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job) return;
    try {
      let result = await api('/api/torrent/resume', { method: 'POST', body: { job_id: job.id } });
      // 暂停可能尚未生效（任务仍在运行），稍等后重试，避免“继续”点击无效
      for (let i = 0; i < 8 && result && result.resumed === false && result.status === 'running'; i++) {
        await sleepMs(200);
        result = await api('/api/torrent/resume', { method: 'POST', body: { job_id: job.id } });
      }
      if (result && result.resumed === false && result.status === 'paused') {
        toast('任务尚未暂停完成，请稍后再继续', 'warn');
        await refresh();
        renderTorrentJob();
        return;
      }
      toast('已继续生成种子', 'info');
      schedulePoll(300);
      await refresh();
      renderTorrentJob();
    } catch (err) {
      toast('继续失败：' + err.message, 'error');
    }
  }

  async function stopTorrentJob() {
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job) return;
    try {
      await api('/api/torrent/stop', { method: 'POST', body: { job_id: job.id } });
      toast('已停止生成种子', 'info');
      await refresh();
      renderTorrentJob();
    } catch (err) {
      toast('停止失败：' + err.message, 'error');
    }
  }

  function updateTorrentButtons() {
    const button = $('#generateTorrentBtn');
    if (!button) return;
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    const jobBusy = !!job && (job.status === 'queued' || job.status === 'running' || job.status === 'paused');
    const embed = $('#torrentEmbedEd2k') && $('#torrentEmbedEd2k').checked;
    const selected = selectedCompleteFiles();
    const pending = embed
      ? selected.filter(file => {
          const status = ed2kStatusOf(file);
          return status !== 'done' && status !== 'error';
        })
      : [];
    const computing = !!ed2kPhase || pending.some(file => {
      const status = ed2kStatusOf(file);
      return status === 'queued' || status === 'running';
    });
    button.disabled = selected.length === 0 || jobBusy || computing;
    const publish = $('#oneClickPublishBtn');
    if (publish) publish.disabled = button.disabled && !state.publish.running;
    button.innerHTML = icon('magnet') + ' 生成 .torrent';
    button.title = jobBusy
      ? '种子正在生成，请稍候'
      : (computing ? '所选文件的 ED2K 计算完成后即可生成种子' : '用所选文件生成 .torrent');
  }

  function currentTorrentResult() {
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    return job && job.status === 'done' && job.result ? job.result : null;
  }

  function updateTorrentResultActions() {
    const result = currentTorrentResult();
    ['makeBarDownload', 'makeBarPush115', 'makeBarMagnet'].forEach(id => {
      const el = $('#' + id);
      if (el) el.hidden = !result;
    });
    const qb = $('#makeBarQb');
    if (qb) {
      qb.innerHTML = result
        ? (state.integrations.qb_servers || []).map(server =>
            '<button class="btn btn-secondary btn-sm" type="button" data-push="qb" data-server="' + esc(server.id) + '" title="推送到 ' + esc(server.name) + '">' +
            icon('server') + ' ' + esc(server.name) + '</button>').join('')
        : '';
    }
    if (!result) return;
    const download = $('#makeBarDownload');
    if (download) {
      download.href = result.download || '#';
      download.setAttribute('download', result.file_name || '');
    }
    const magnet = $('#makeBarMagnet');
    if (magnet) magnet.dataset.copyMagnet = magnetForTorrent(result);
  }

  function toggleTorrentFolder(path) {
    if (state.torrentCollapsed.has(path)) state.torrentCollapsed.delete(path);
    else state.torrentCollapsed.add(path);
    state.pickerSig = '';
    renderTorrentPicker();
  }

  function toggleTorrentFolderSelected(path) {
    const files = filesUnderFolder(path, moduleFiles('make').filter(file => file.complete));
    if (!files.length) return;
    const all = files.every(file => state.torrentSelected.has(file.id));
    files.forEach(file => {
      if (all) state.torrentSelected.delete(file.id);
      else state.torrentSelected.add(file.id);
    });
    state.torrentTouched = true;
    state.pickerSig = '';
    renderTorrentPicker();
  }

  function folderNameFromSelection() {
    const files = selectedCompleteFiles();
    if (!files.length) return '';
    let top = '';
    for (const file of files) {
      const parts = fileRelPath(file).split('/').filter(Boolean);
      if (parts.length < 2) return '';
      if (!top) top = parts[0];
      else if (top !== parts[0]) return '';
    }
    return top;
  }

  function defaultTorrentName() {
    const files = selectedCompleteFiles();
    if (!files.length) return '';
    if (files.length === 1) return files[0].name || '';
    return folderNameFromSelection();
  }

  function syncTorrentNameFromSelection() {
    const input = $('#torrentName');
    if (!input) return;
    const current = input.value.trim();
    if (state.torrentNameAuto && current !== state.torrentNameAuto) {
      state.torrentNameAuto = '';
    }
    const detected = folderNameFromSelection();
    if (detected && (!current || current === state.torrentNameAuto)) {
      input.value = detected;
      state.torrentNameAuto = detected;
    } else if (!detected && state.torrentNameAuto && current === state.torrentNameAuto) {
      input.value = '';
      state.torrentNameAuto = '';
    }
  }

  function renderTorrentPicker() {
    syncTorrentSelection();
    const complete = moduleFiles('make').filter(file => file.complete);
    const tree = buildTree(complete);
    const entries = flattenTree(tree, state.torrentCollapsed);
    const signature = entries.map(entry => entry.type === 'folder'
      ? 'f:' + entry.folder.path + '@' + entry.depth
      : 'i:' + entry.file.id + '@' + entry.depth
    ).join('|') + '#' + Array.from(state.torrentSelected).sort().join(',');
    const picker = $('#torrentPicker');

    if (signature !== state.pickerSig) {
      state.pickerSig = signature;
      if (!complete.length) {
        picker.innerHTML = '<div class="picker-empty">还没有可用文件，点击右上角「添加文件」或「文件夹」开始</div>';
      } else {
        picker.innerHTML = entries.map(entry => {
          const indent = 12 + Math.min(8, entry.depth) * 16;
          if (entry.type === 'folder') {
            const files = filesUnderFolder(entry.folder.path, complete);
            const selected = files.filter(file => state.torrentSelected.has(file.id)).length;
            const all = files.length > 0 && selected === files.length;
            const partial = selected > 0 && !all;
            const expanded = !state.torrentCollapsed.has(entry.folder.path);
            return '<div class="picker-row folder-row" data-folder="' + esc(entry.folder.path) + '" style="padding-left:' + indent + 'px">' +
              '<button class="tree-toggle' + (expanded ? ' is-expanded' : '') + '" type="button" data-act="toggle-folder" title="展开 / 收起" aria-label="展开或收起">' + icon('chevron') + '</button>' +
              '<label class="checkbox' + (all ? ' is-checked' : '') + (partial ? ' is-partial' : '') + '" title="选中该文件夹内全部文件">' +
                '<input type="checkbox" data-folder-pick="' + esc(entry.folder.path) + '"' + (all ? ' checked' : '') + '>' +
                '<span class="box">' + icon('check') + '</span>' +
              '</label>' +
              '<span class="folder-icon">' + icon('folder') + '</span>' +
              '<span class="picker-body"><strong>' + esc(entry.folder.name) + '</strong><small class="meta-chips">' + metaChips([files.length + ' 个文件', '已选 ' + selected]) + '</small></span>' +
            '</div>';
          }
          const file = entry.file;
          const selected = state.torrentSelected.has(file.id);
          const kind = fileKind(file.name);
          return '<div class="picker-row' + (selected ? ' is-selected' : '') + '" data-id="' + file.id + '" style="padding-left:' + indent + 'px">' +
            '<label class="checkbox' + (selected ? ' is-checked' : '') + '" title="选择该文件加入种子"><input type="checkbox" data-pick="' + file.id + '"' + (selected ? ' checked' : '') + '>' +
            '<span class="box">' + icon('check') + '</span></label>' +
            '<span class="file-icon ' + kind.cls + '">' + icon(kind.icon) + '</span>' +
            '<span class="picker-body"><strong>' + esc(fileRelPath(file)) + '</strong>' +
            '<small>' + fmtSize(file.size) + '</small></span>' +
          '</div>';
        }).join('');
      }
    }

    $('#torrentSelectedCount').textContent = state.torrentSelected.size + ' 已选';
    syncTorrentNameFromSelection();
    updateTorrentButtons();
    updateSelectionUI();
    scheduleEstimate();
  }

  let estimateTimer = null;
  let estimateSeq = 0;
  let estimateKey = '';


  function pieceSizeValue() {
    const input = $('#torrentPiece');
    if (!input) return 0;
    const text = String(input.value || '').trim();
    if (!text || text === '0') return 0;
    const bytes = Number(text);
    if (!Number.isFinite(bytes) || bytes < 16384 || bytes > 134217728) return NaN;
    return bytes;
  }

  function pieceSizeLabel(bytes) {
    if (!bytes) return '自动（推荐）';
    if (bytes >= 1073741824) return (bytes / 1073741824) + ' GiB';
    if (bytes >= 1048576) return (bytes / 1048576) + ' MiB';
    return (bytes / 1024) + ' KiB';
  }


  function setPieceSize(bytes) {
    const wrap = $('#torrentPieceMenu');
    const input = $('#torrentPiece');
    if (!wrap || !input) return;
    const valid = Number(bytes) > 0 ? Number(bytes) : 0;
    input.value = String(valid);
    wrap.dataset.value = String(valid);
    const label = $('#torrentPieceLabel', wrap);
    if (label) label.textContent = pieceSizeLabel(valid);
    const pop = $('#torrentPiecePop') || wrap;
    $$('.select-option', pop).forEach(option => {
      const on = Number(option.dataset.value) === valid;
      option.classList.toggle('is-active', on);
      option.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }


  function legacyPieceBytes(text) {
    const match = String(text || '').trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(kib|kb|k|mib|mb|m|b)?$/i);
    if (!match) return NaN;
    const amount = Number(match[1]);
    const unit = (match[2] || '').toLowerCase();
    if (!unit || unit === 'b') return Math.round(amount);
    if (unit === 'kib' || unit === 'kb' || unit === 'k') return Math.round(amount * 1024);
    return Math.round(amount * 1024 * 1024);
  }

  function estimateSignature() {
    return [
      Array.from(state.torrentSelected).sort().map(id => {
        const file = findFile(id);
        const link = file && file.ed2k && file.ed2k.status === 'done' ? file.ed2k.link : '';
        return id + ':' + link.length;
      }).join(','),
      $('#torrentName').value,
      $('#torrentTrackers').value,
      $('#torrentPiece').value,
      $('#torrentPrivate').checked,
      $('#torrentEmbedEd2k').checked,
      $('#torrentComment').value
    ].join('|');
  }

  function scheduleEstimate() {
    const signature = estimateSignature();
    if (signature === estimateKey) return;
    estimateKey = signature;
    clearTimeout(estimateTimer);
    estimateTimer = setTimeout(updateTorrentEstimate, 300);
  }

  async function updateTorrentEstimate() {
    const line = $('#torrentEstimate');
    if (!line) return;
    const ids = Array.from(state.torrentSelected);
    if (!ids.length) {
      estimateSeq += 1;
      line.textContent = '预计 —';
      return;
    }
    const seq = ++estimateSeq;
    const piece = pieceSizeValue();
    if (Number.isNaN(piece)) {
      line.textContent = '分块大小无效';
      line.title = '请选择 16 KiB 到 128 MiB 的固定档位';
      return;
    }
    try {
      const data = await api('/api/torrent/estimate', {
        method: 'POST',
        body: {
          ids: ids,
          name: $('#torrentName').value.trim(),
          trackers: trackerEntries(),
          piece_size: piece,
          private: $('#torrentPrivate').checked,
          embed_ed2k: $('#torrentEmbedEd2k').checked,
          comment: $('#torrentComment').value.trim()
        }
      });
      if (seq !== estimateSeq) return;
      const bytes = Number(data.size) || 0;
      line.classList.add('meta-chips');
      line.innerHTML = metaChips(['预计 ' + fmtSize(bytes), bytes.toLocaleString('en-US') + ' B', data.piece_count + ' 块']);
      line.title = '预计 .torrent 大小：' + bytes.toLocaleString('en-US') +
        ' 字节（按当前文件、分块大小、Tracker、私有与内嵌选项精确计算）';
    } catch (err) {
      if (seq !== estimateSeq) return;
      line.textContent = '预计 —';
    }
  }

  function torrentTreeHtml(files, rootName) {
    const list = (Array.isArray(files) ? files : []).slice(0, 500);
    if (!list.length) return '';
    const single = list.length === 1 && String(list[0].path || '').indexOf('/') < 0 &&
      (!rootName || list[0].path === rootName);
    const root = { dirs: new Map(), files: [] };
    list.forEach(item => {
      const parts = String(item.path || '').split('/').filter(Boolean);
      const name = parts.pop() || String(item.path || '');
      let node = root;
      parts.forEach(part => {
        if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
        node = node.dirs.get(part);
      });
      node.files.push({ name: name, size: item.size });
    });
    const row = (name, size, depth, folder) =>
      '<div class="tree-row" style="padding-left:' + (depth * 14) + 'px">' +
        '<span class="tree-icon">' + icon(folder ? 'folder' : fileKind(name).icon) + '</span>' +
        '<span class="tree-name">' + esc(name) + '</span>' +
        (size ? '<span class="tree-size">' + fmtSize(size) + '</span>' : '') +
      '</div>';
    let body = '';
    if (single) {
      body = row(list[0].path, list[0].size, 0, false);
    } else {
      body = row(rootName || '种子根目录', 0, 0, true);
      const walk = (node, depth) => {
        let html = '';
        node.dirs.forEach((child, name) => {
          html += row(name, 0, depth, true) + walk(child, depth + 1);
        });
        node.files
          .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))
          .forEach(file => { html += row(file.name, file.size, depth, false); });
        return html;
      };
      body += walk(root, 1);
    }
    return '<details class="torrent-tree">' +
      '<summary>' + icon('folder') + ' 目录结构<span>' + list.length + ' 个文件</span></summary>' +
      '<div class="torrent-tree-body">' + body + '</div>' +
    '</details>';
  }

  function magnetName(name) {
    return Array.from(String(name || '')).map(ch => {
      const code = ch.codePointAt(0);
      if (code >= 128) return ch;
      return /[A-Za-z0-9\-._~]/.test(ch) ? ch : '%' + code.toString(16).toUpperCase().padStart(2, '0');
    }).join('');
  }

  function magnetForTorrent(result) {
    let magnet = 'magnet:?xt=urn:btih:' + (result.info_hash || '') +
      '&dn=' + magnetName(result.name || '');
    (result.trackers || []).slice(0, 30).forEach(tracker => {
      magnet += '&tr=' + encodeURIComponent(tracker);
    });
    return magnet;
  }

  function renderTorrentProgress() {
    renderSharedProgressPanels();
  }

  function renderTorrentJob() {
    const panel = $('#torrentJob');
    if (!panel) return;

    renderTorrentProgress();

    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job) {
      if (state.torrentJobId && state.rev >= 0) {
        state.torrentJobId = '';
        state.torrentJobSig = '';
        localStorage.removeItem(LS.lastJob);
        savePrefs({ last_torrent_job: '' });
      }
      panel.hidden = true;
      panel.innerHTML = '';
      updateTorrentButtons();
      return;
    }

    const signature = job.status + '|' + job.progress + '|' + (job.error || '') +
      '|' + (job.result ? job.result.info_hash : '');
    if (signature === state.torrentJobSig) {
      updateTorrentButtons();
      return;
    }
    state.torrentJobSig = signature;

    if (job.status === 'queued' || job.status === 'running' || job.status === 'paused') {
      panel.hidden = true;
      panel.innerHTML = '';
    } else if (job.status === 'done' && job.result) {
      panel.hidden = false;
      const result = job.result;
      const trackerText = result.trackers && result.trackers.length
        ? result.trackers.length + ' 个'
        : '未设置';
      panel.innerHTML =
        '<div class="torrent-result">' +
          '<div class="result-top">' +
            '<div class="result-head">' +
              '<span class="file-icon kind-video">' + icon('magnet') + '</span>' +
              '<div><strong>' + esc(result.file_name) + '</strong>' +
              '<span class="meta-chips">' + metaChips([result.file_count + ' 个文件', fmtSize(result.total_size)]) + '</span></div>' +
            '</div>' +
            '<div class="meta-row">' +
              '<div class="meta-item"><span class="meta-label">Info Hash</span><span class="meta-value" title="' + esc(result.info_hash) + '"><code>' + esc(result.info_hash) + '</code></span></div>' +
              '<div class="meta-item"><span class="meta-label">种子大小</span><span class="meta-value">' + fmtSize(result.size || 0) + '</span></div>' +
              '<div class="meta-item"><span class="meta-label">分块</span><span class="meta-value meta-chips">' + metaChips([fmtPiece(result.piece_length), result.piece_count + ' 块']) + '</span></div>' +
              '<div class="meta-item"><span class="meta-label">类型</span><span class="meta-value">' + (result.private ? '私有种子' : '公开种子') + '</span></div>' +
              '<div class="meta-item"><span class="meta-label">内嵌 ED2K</span><span class="meta-value">' + (result.embedded_count ? result.embedded_count + ' 条' : '未写入') + '</span></div>' +
              '<div class="meta-item"><span class="meta-label">Tracker</span><span class="meta-value">' + trackerText + '</span></div>' +
            '</div>' +
          '</div>' +
          torrentTreeHtml(result.files, result.name) +
        '</div>';
    } else if (job.status === 'cancelled') {
      panel.hidden = false;
      panel.innerHTML =
        '<div class="job-head"><strong>已停止生成</strong></div>' +
        '<p class="job-msg">已停止当前种子生成，可重新点击「生成 .torrent」。</p>';
    } else {
      panel.hidden = false;
      panel.innerHTML =
        '<div class="job-head"><strong>生成失败</strong></div>' +
        '<div class="job-error">' + esc(job.error || '未知错误') + '</div>';
    }

    updateTorrentButtons();
  }

  function currentImports() {
    if (state.torrentImports && state.torrentImports.length) return state.torrentImports;
    if (state.torrentImport) return [{ info: state.torrentImport, blob: state.torrentImportFile }];
    return [];
  }

  function buildParseItems() {
    const items = [];
    currentImports().forEach((entry, torrentIndex) => {
      const info = entry.info;
      const embedded = Array.isArray(info.embedded_links) ? info.embedded_links : [];
      const used = new Set();
      const prefix = torrentIndex + ':';
      (info.matched_files || []).slice(0, 200).forEach((match, index) => {
        const live = match.file_id ? findFile(match.file_id) : null;
        const base = String(match.path || '').split('/').pop();
        let embeddedIndex = -1;
        for (let i = 0; i < embedded.length; i += 1) {
          if (used.has(i) || !embedded[i].link) continue;
          const sameName = (embedded[i].name || '') === base || (embedded[i].name || '') === (match.path || '');
          const sameSize = !embedded[i].size || !match.size || Number(embedded[i].size) === Number(match.size);
          if (sameName && sameSize) {
            embeddedIndex = i;
            used.add(i);
            break;
          }
        }
        const liveLink = live && live.ed2k && live.ed2k.status === 'done' ? live.ed2k.link : '';
        const embeddedLink = embeddedIndex >= 0 ? embedded[embeddedIndex].link : '';
        items.push({
          key: prefix + 'm' + index,
          name: match.path || base,
          path: match.path || '',
          size: match.size,
          link: liveLink || embeddedLink,
          matched: !!match.file_id,
          embedded: embeddedIndex >= 0,
          live: !!liveLink,
          status: live && live.ed2k ? live.ed2k.status : ''
        });
      });
      embedded.forEach((embed, index) => {
        if (used.has(index) || !embed.link) return;
        items.push({
          key: prefix + 'e' + index,
          name: embed.name || 'ED2K',
          path: embed.name || '',
          size: embed.size,
          link: embed.link,
          matched: false,
          embedded: true,
          live: false,
          status: ''
        });
      });
    });
    return items;
  }

  function parsePushableItems() {
    return buildParseItems()
      .filter(item => item.link)
      .map(item => ({ key: item.key, url: item.link, path: item.path, label: item.name }));
  }

  function parseSelectedLinks() {
    return parsePushableItems()
      .filter(item => state.parseSelected.has(item.key))
      .map(item => item.url)
      .filter(Boolean);
  }

  function updateParsePushUI() {
    updateSelectionUI();
  }

  function renderTorrentImport(force) {
    const container = $('#torrentImportResult');
    if (!container) return;
    const imports = currentImports();
    if (!imports.length) {
      container.innerHTML = '';
      state.torrentImportSig = '';
      return;
    }

    const signature = imports.map(entry => {
      const info = entry.info;
      return info.info_hash + '|' + info.matched_files.map(item => {
        const file = item.file_id ? findFile(item.file_id) : null;
        return (item.file_id || '') + ':' + (file && file.ed2k ? file.ed2k.status : 'gone') + ':' + (file && file.ed2k ? file.ed2k.link : '');
      }).join(',');
    }).join('||') + '#' + librarySig();
    if (!force && signature === state.torrentImportSig) return;
    state.torrentImportSig = signature;


    const openTrees = Array.from(container.querySelectorAll('details.torrent-tree')).map(node => node.open);
    const pageScroll = window.scrollY || window.pageYOffset || 0;
    const prevList = $('.parse-list', container);
    const listScroll = prevList ? prevList.scrollTop : 0;

    const single = imports.length === 1;
    const totalFiles = imports.reduce((sum, entry) => sum + (entry.info.file_count || 0), 0);
    const countPill = $('#parseCountPill');
    if (countPill) {
      countPill.textContent = single
        ? totalFiles + ' 个文件'
        : imports.length + ' 个种子 · ' + totalFiles + ' 个文件';
    }

    const items = buildParseItems();
    const rows = items.map(item => {
      const picked = item.link && state.parseSelected.has(item.key);
      const kind = fileKind(item.name);
      let caption = fmtSize(item.size);
      if (item.live) caption += ' · 已匹配，可直接推送';
      else if (item.embedded && item.matched) caption += ' · 内嵌 ED2K';
      else if (item.embedded) caption += ' · 仅内嵌链接';
      else if (item.matched && (item.status === 'running' || item.status === 'queued')) caption += ' · 计算中';
      else if (item.matched && item.status === 'error') caption += ' · 计算失败';
      else if (item.matched) caption += ' · 待计算';
      else caption += ' · 未找到同大小文件';
      return '<div class="picker-row' + (picked ? ' is-selected' : '') + '" data-parse-key="' + item.key + '">' +
        (item.link
          ? '<label class="checkbox' + (picked ? ' is-checked' : '') + '" title="选择该链接用于复制或推送"><input type="checkbox" class="parse-check" data-pick="' + item.key + '"' + (picked ? ' checked' : '') + '><span class="box">' + icon('check') + '</span></label>'
          : '<span class="parse-check-spacer"></span>') +
        '<span class="file-icon ' + kind.cls + '">' + icon(kind.icon) + '</span>' +
        '<span class="picker-body"><strong>' + esc(item.name) + '</strong><small>' + esc(caption) + '</small>' +
          (item.link ? '<code class="picker-link" title="' + esc(item.link) + '">' + esc(item.link) + '</code>' : '') +
        '</span>' +
        (item.link
          ? '<button class="mini-copy" type="button" data-parse-copy="' + item.key + '" title="复制链接" aria-label="复制链接">' + icon('copy') + '</button>'
          : '') +
      '</div>';
    }).join('');

    const qbButtons = single
      ? ((state.integrations && state.integrations.qb_servers) || []).map(server =>
          '<button class="btn btn-secondary btn-sm" type="button" data-action="push-qb" data-server="' + esc(server.id) + '" title="把种子推送到 ' + esc(server.name) + '">' +
            icon('server') + ' 推送 ' + esc(server.name) + '</button>'
        ).join('')
      : '';
    const hashButton = '<button class="btn btn-secondary btn-sm" type="button" data-action="hash" title="按路径与大小匹配种子内文件并计算 ED2K 链接">' + icon('refresh') + ' 计算匹配文件</button>';

    let totalMatched = 0;
    let totalEmbedded = 0;
    const cards = imports.map((entry, torrentIndex) => {
      const info = entry.info;
      const embedded = Array.isArray(info.embedded_links) ? info.embedded_links : [];
      const matchedCount = (info.matched_files || []).filter(item => item.file_id).length;
      const trackerCount = (info.trackers || []).length;
      const magnet = magnetForTorrent(info);
      totalMatched += matchedCount;
      totalEmbedded += embedded.length;
      return '<div class="torrent-result parse-result">' +
        '<div class="result-top">' +
          '<div class="result-head">' +
            '<span class="file-icon kind-video">' + icon('magnet') + '</span>' +
            '<div><strong>' + esc(info.name) + '</strong>' +
            '<span class="meta-chips">' + metaChips([info.file_count + ' 个文件', fmtSize(info.total_size)]) + '</span></div>' +
          '</div>' +
          '<div class="meta-row">' +
            '<div class="meta-item"><span class="meta-label">Info Hash</span><span class="meta-value" title="' + esc(info.info_hash) + '"><code>' + esc(info.info_hash) + '</code></span></div>' +
            '<div class="meta-item"><span class="meta-label">种子大小</span><span class="meta-value">' + fmtSize(info.torrent_size || 0) + '</span></div>' +
            '<div class="meta-item"><span class="meta-label">分块</span><span class="meta-value meta-chips">' + metaChips([fmtPiece(info.piece_length), info.piece_count + ' 块']) + '</span></div>' +
            '<div class="meta-item"><span class="meta-label">已匹配</span><span class="meta-value">' + matchedCount + ' / ' + info.file_count + '</span></div>' +
            '<div class="meta-item"><span class="meta-label">内嵌 ED2K</span><span class="meta-value">' + (embedded.length ? embedded.length + ' 条' : '无') + '</span></div>' +
            '<div class="meta-item"><span class="meta-label">Tracker</span><span class="meta-value">' + (trackerCount ? trackerCount + ' 个' : '未设置') + '</span></div>' +
          '</div>' +
        '</div>' +
        '<button class="link-chip magnet-chip" type="button" data-action="magnet" data-magnet="' + torrentIndex + '" title="复制磁力链"><code>' + esc(magnet) + '</code><span class="chip-action">复制磁力链</span></button>' +
        torrentTreeHtml(info.files, info.name) +
        (single ? '<div class="import-actions">' + qbButtons + hashButton + '</div>' : '') +
      '</div>';
    }).join('');

    const pushable = parsePushableItems();
    const pickHead = pushable.length
      ? '<div class="picker-head">' +
          '<span class="picker-hint">' + icon('cloud') + ' 可离线 ' + pushable.length + ' 条</span>' +
          '<span class="picker-actions">' +
            '<button class="mini-btn" type="button" data-action="parse-all" title="选中所有可推送的链接">全选可推送</button>' +
            '<button class="mini-btn" type="button" data-action="parse-none" title="清空当前选择">清空</button>' +
          '</span>' +
        '</div>'
      : '';
    container.innerHTML = cards +
      '<div class="picker parse-picker">' +
        pickHead +
        '<div class="picker-list parse-list">' +
          (rows || '<div class="picker-empty">种子里没有可显示的文件</div>') +
        '</div>' +
      '</div>' +
      (single ? '' : '<div class="import-actions">' + hashButton + '</div>') +
      '<p class="hint">已匹配 ' + totalMatched + ' / ' + totalFiles + ' 个文件。' +
        (totalEmbedded ? '种子里带有 ' + totalEmbedded + ' 条内嵌 ED2K 链接，已合并显示在列表中。' : '') +
        '未匹配的文件需要先添加对应文件并计算，才能得到 ED2K 链接。</p>';


    Array.from(container.querySelectorAll('details.torrent-tree')).forEach((node, index) => {
      if (openTrees[index]) node.open = true;
    });
    const nextList = $('.parse-list', container);
    if (nextList && listScroll) nextList.scrollTop = listScroll;
    if (pageScroll) window.scrollTo(0, pageScroll);
    ensureParseEd2k();
    maybeRematchParse();
  }

  let reparsing = false;
  let rematchTimer = null;

  function librarySig() {
    const files = moduleFiles('parse');
    return files.length + ':' + files.filter(file => file.complete).length;
  }


  function maybeRematchParse() {
    const imports = currentImports();
    if (!imports.length) return;
    const sig = librarySig();
    if (state.lastParseFileSig === sig) return;
    state.lastParseFileSig = sig;
    if (!imports.some(entry => entry.blob)) return;
    clearTimeout(rematchTimer);
    rematchTimer = setTimeout(runRematchParse, 900);
  }

  async function runRematchParse() {
    if (reparsing) return;
    const imports = currentImports();
    if (!imports.length) return;
    reparsing = true;
    try {
      const next = [];
      for (const entry of imports) {
        if (!entry.blob) {
          next.push(entry);
          continue;
        }
        try {
          const response = await fetch('/api/torrent/parse', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-bittorrent' },
            body: await entry.blob.arrayBuffer()
          });
          if (response.ok) next.push({ info: await response.json(), blob: entry.blob });
          else next.push(entry);
        } catch (err) {
          next.push(entry);
        }
      }
      state.torrentImports = next;
      if (next.length) {
        state.torrentImport = next[next.length - 1].info;
        state.torrentImportFile = next[next.length - 1].blob;
      }
      state.torrentImportSig = '';
      renderTorrentImport(true);
    } finally {
      reparsing = false;
    }
  }

  let parseHashSig = '';


  function editorSelectedEntries() {
    return state.editorTorrents.filter(entry => state.editorSelected.has(entry.key));
  }

  async function loadEditorFiles(files) {
    const list = Array.from(files || []).filter(file => /\.torrent$/i.test(file.name));
    if (!list.length) {
      toast('请选择 .torrent 文件', 'warn');
      return;
    }
    const added = [];
    for (const file of list) {
      try {
        const buffer = await file.arrayBuffer();
        const response = await fetch('/api/torrent/parse?tree=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-bittorrent' },
          body: buffer
        });
        let info = null;
        try { info = await response.json(); } catch (err) { info = null; }
        if (!response.ok) throw new Error((info && info.error) || '解析失败');
        added.push({
          key: info.info_hash + ':' + Date.now() + ':' + Math.random().toString(16).slice(2),
          name: info.name,
          blob: file,
          info: info
        });
      } catch (err) {
        toast('无法载入 ' + file.name + '：' + err.message, 'error');
      }
    }
    if (!added.length) return;
    added.forEach(entry => {
      state.editorTorrents.push(entry);
      state.editorSelected.add(entry.key);
    });
    state.editorTreeSelected = null;
    state.editorTreeExpanded = new Set(['[]']);
    state.editorRawDirty = false;
    switchTab('edit');
    renderEditor();
    toast('已载入 ' + added.length + ' 个种子', 'ok');
  }

  function updateEditTrackerCount() {
    const pill = $('#editTrackerCount');
    if (!pill) return;
    const trackers = $('#editTrackers').value.split(/[\r\n,]+/).filter(item => item.trim());
    pill.textContent = trackers.length ? trackers.length + ' 个' : '未设置';
  }

  function editorEntry() {
    const selected = editorSelectedEntries();
    return selected.length === 1 ? selected[0] : null;
  }

  function treePathKey(path) {
    return JSON.stringify(path || []);
  }

  function treeNodeType(node) {
    if (Array.isArray(node)) return 'list';
    if (node && typeof node === 'object') {
      if (Object.keys(node).length === 1 && Object.prototype.hasOwnProperty.call(node, '$b64')) return 'binary';
      return 'dict';
    }
    if (typeof node === 'number') return 'int';
    return 'string';
  }

  function treeNodeAt(entry, path) {
    let node = entry && entry.info ? entry.info.tree : null;
    for (const key of path || []) {
      if (node === null || node === undefined) return undefined;
      node = node[key];
    }
    return node;
  }

  function editTabsDisabled(batch) {
    $$('.edit-tab').forEach(button => {
      button.disabled = batch && button.dataset.editTab !== 'summary';
    });
  }

  function applyEditorTab() {
    if (state.editorTab !== 'summary' && editorSelectedEntries().length > 1) state.editorTab = 'summary';
    $$('.edit-tab').forEach(button => {
      const active = button.dataset.editTab === state.editorTab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('.edit-panel').forEach(panel => {
      panel.hidden = panel.dataset.editPanel !== state.editorTab;
    });
    if (state.editorTab === 'files') renderEditorFiles();
    else if (state.editorTab === 'tree') renderEditorTree();
    else if (state.editorTab === 'raw') renderEditorRaw();
  }

  function renderEditorMeta(entry) {
    const info = entry && entry.info ? entry.info : {};
    $('#editPieceLength').textContent = fmtPiece(info.piece_length);
    $('#editPieceCount').textContent = info.piece_count ? String(info.piece_count) : '—';
    $('#editTotalSize').textContent = fmtSize(info.total_size || 0);
    $('#editFileCount').textContent = (info.file_count || 0) + ' 个';
    $('#editInfoHash').textContent = info.info_hash || '—';
    $('#editCreatedBy').textContent = info.created_by || '—';
  }

  function renderEditorFiles() {
    const entry = editorEntry();
    const body = $('#editFilesBody');
    if (!body) return;
    if (!entry) {
      body.innerHTML = '';
      return;
    }
    const files = Array.isArray(entry.info.files) ? entry.info.files : [];
    const pieceLength = Number(entry.info.piece_length) || 0;
    let offset = 0;
    body.innerHTML = files.map((file, index) => {
      const size = Number(file.size) || 0;
      let pieces = 1;
      if (pieceLength > 0 && size > 0) {
        pieces = Math.floor((offset + size - 1) / pieceLength) - Math.floor(offset / pieceLength) + 1;
      }
      offset += size;
      return '<tr>' +
        '<td class="idx">' + (index + 1) + '</td>' +
        '<td><input class="path-input" data-edit-path="' + index + '" value="' + esc(file.path || '') + '" title="可修改文件路径；修改会改变 Info Hash"></td>' +
        '<td class="size">' + fmtSize(size) + '</td>' +
        '<td class="pieces">' + pieces + '</td>' +
      '</tr>';
    }).join('') || '<tr><td colspan="4">种子里没有文件</td></tr>';
    $('#editPieceLengthInput').value = fmtPiece(entry.info.piece_length);
    $('#editTotalSizeInput').value = fmtSize(entry.info.total_size || 0);
    $('#editRootName').value = entry.info.name || '';
  }

  function flattenEditorTree(node, key, path, depth, parentType, out) {
    const type = treeNodeType(node);
    out.push({ path: path, key: key, depth: depth, type: type, parentType: parentType });
    if ((type === 'dict' || type === 'list') && state.editorTreeExpanded.has(treePathKey(path))) {
      if (type === 'dict') {
        Object.keys(node).forEach(child => flattenEditorTree(node[child], child, path.concat(child), depth + 1, 'dict', out));
      } else {
        node.forEach((child, index) => flattenEditorTree(child, index, path.concat(index), depth + 1, 'list', out));
      }
    }
    return out;
  }

  const TREE_TYPE_LABEL = { dict: '字典', list: '列表', int: '整数', string: '字符串', binary: '二进制' };

  function renderEditorTree() {
    const container = $('#editTree');
    const entry = editorEntry();
    if (!container) return;
    if (!entry || !entry.info || !entry.info.tree) {
      container.innerHTML = '<div class="picker-empty">暂无树形数据</div>';
      state.editorTreeRows = [];
      return;
    }
    const rows = flattenEditorTree(entry.info.tree, 'root', [], 0, null, []);
    state.editorTreeRows = rows;
    const selectedKey = state.editorTreeSelected ? treePathKey(state.editorTreeSelected) : '';
    container.innerHTML = rows.map((row, index) => {
      const node = treeNodeAt(entry, row.path);
      const expanded = state.editorTreeExpanded.has(treePathKey(row.path));
      const toggle = (row.type === 'dict' || row.type === 'list')
        ? '<button class="tree-toggle' + (expanded ? ' is-expanded' : '') + '" type="button" data-tree-toggle="' + index + '" title="展开 / 收起">' + icon('chevron') + '</button>'
        : '<span class="tree-toggle" style="visibility:hidden"></span>';
      let keyEl;
      if (!row.path.length) {
        keyEl = '<span class="edit-tree-key root">root</span>';
      } else if (row.parentType === 'dict') {
        keyEl = '<input class="edit-tree-key" data-tree-key="' + index + '" value="' + esc(row.key) + '" title="可修改键名">';
      } else {
        keyEl = '<span class="edit-tree-key">' + esc(String(row.key)) + '</span>';
      }
      let valueEl;
      if (row.type === 'dict' || row.type === 'list') {
        const count = row.type === 'dict' ? Object.keys(node).length : node.length;
        valueEl = '<span class="edit-tree-value binary">' + count + ' 项</span>';
      } else if (row.type === 'binary') {
        const raw = node && typeof node === 'object' ? String(node.$b64 || '') : '';
        const bytes = Math.floor(raw.length * 3 / 4);
        valueEl = '<span class="edit-tree-value binary">[二进制 ' + bytes + ' 字节]</span>';
      } else {
        valueEl = '<input class="edit-tree-value" data-tree-value="' + index + '" value="' + esc(String(node === undefined ? '' : node)) + '" title="可修改值">';
      }
      const remove = row.path.length
        ? '<button class="edit-tree-del" type="button" data-tree-del="' + index + '" title="删除该节点">' + icon('trash') + '</button>'
        : '';
      return '<div class="edit-tree-row' + (selectedKey === treePathKey(row.path) ? ' is-selected' : '') + '" data-tree-row="' + index + '" style="padding-left:' + (10 + row.depth * 18) + 'px">' +
        toggle + keyEl +
        '<span class="edit-tree-type">' + TREE_TYPE_LABEL[row.type] + '</span>' + valueEl + remove +
      '</div>';
    }).join('') || '<div class="picker-empty">树中没有内容</div>';
  }

  function updateRawGutter() {
    const textarea = $('#editRawText');
    const gutter = $('#editRawGutter');
    if (!textarea || !gutter) return;
    const lines = textarea.value.split('\n').length;
    let text = '';
    for (let i = 1; i <= lines; i += 1) text += i + '\n';
    gutter.textContent = text;
  }

  function renderEditorRaw() {
    const entry = editorEntry();
    const textarea = $('#editRawText');
    if (!textarea) return;
    const key = entry ? entry.key : '';
    if (state.editorRawKey !== key) {
      state.editorRawKey = key;
      state.editorRawDirty = false;
      textarea.value = entry && entry.info.tree ? JSON.stringify(entry.info.tree, null, 2) : '';
    }
    updateRawGutter();
  }

  function commitRawIfNeeded() {
    if (!state.editorRawDirty) return true;
    const entry = editorEntry();
    if (!entry) return true;
    let parsed;
    try {
      parsed = JSON.parse($('#editRawText').value);
    } catch (err) {
      toast('原始数据不是有效的 JSON：' + err.message, 'error');
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      toast('原始数据的根节点必须是字典', 'error');
      return false;
    }
    entry.info.tree = parsed;
    state.editorRawDirty = false;
    return true;
  }

  function switchEditorTab(tab) {
    if (tab !== 'raw' && state.editorTab === 'raw' && state.editorRawDirty && !commitRawIfNeeded()) return;
    if (tab === 'raw') {
      state.editorRawKey = '';
      state.editorRawDirty = false;
    }
    state.editorTab = tab;
    applyEditorTab();
  }

  function syncEditorForm() {
    const card = $('#editFormCard');
    const selected = editorSelectedEntries();
    card.hidden = selected.length === 0;
    if (!selected.length) return;
    const batch = selected.length > 1;
    ['#editName', '#editComment', '#editSource', '#editPrivate'].forEach(selector => {
      $(selector).disabled = batch;
    });
    editTabsDisabled(batch);
    if (batch) state.editorTab = 'summary';
    $('#editModePill').textContent = batch ? '批量修改 ' + selected.length + ' 个种子' : '单个种子';
    $('#editTrackers').placeholder = batch
      ? '批量编辑：每行一个 Tracker，将覆盖所选 ' + selected.length + ' 个种子的 Tracker'
      : '每行一个 Tracker';
    if (batch) {
      $('#editName').value = '';
      $('#editComment').value = '';
      $('#editSource').value = '';
      $('#editPrivate').checked = false;
      $('#editTrackers').value = '';
      $('#editHashText').textContent = '将批量修改 ' + selected.length + ' 个种子的 Tracker（不影响 Info Hash）';
      $('#editHashWarning').hidden = true;
      $('#editTrackerHint').textContent = '每行一个；会覆盖所选种子的全部 Tracker';
    } else {
      const entry = selected[0];
      if (state.editorEntryKey !== entry.key) {
        state.editorEntryKey = entry.key;
        state.editorTreeSelected = null;
        state.editorTreeExpanded = new Set(['[]']);
      }
      $('#editName').value = entry.info.name || '';
      $('#editComment').value = entry.info.comment || '';
      $('#editSource').value = entry.info.source || '';
      $('#editPrivate').checked = !!entry.info.private;
      $('#editTrackers').value = (entry.info.trackers || []).join('\n');
      $('#editHashText').textContent = 'Info Hash：' + (entry.info.info_hash || '—');
      $('#editHashWarning').hidden = false;
      $('#editTrackerHint').textContent = '每行一个 Tracker';
      renderEditorMeta(entry);
    }
    applyEditorTab();
    updateEditTrackerCount();
  }

  function renderEditor() {
    const listEl = $('#editList');
    const countPill = $('#editCountPill');
    if (!listEl) return;
    const entries = state.editorTorrents;
    if (countPill) countPill.textContent = entries.length + ' 个';
    const hint = $('#editListHint');
    if (hint) {
      hint.textContent = entries.length
        ? '勾选需要编辑的种子；选中 1 个可完整编辑，多个仅批量改 Tracker'
        : '尚未载入种子，点击「选择种子」载入 .torrent 文件';
    }
    listEl.innerHTML = entries.map(entry => {
      const picked = state.editorSelected.has(entry.key);
      const kind = fileKind(entry.name);
      const trackerCount = (entry.info.trackers || []).length;
      return '<div class="picker-row' + (picked ? ' is-selected' : '') + '" data-edit-key="' + esc(entry.key) + '">' +
        '<label class="checkbox' + (picked ? ' is-checked' : '') + '" title="选择该种子进行编辑"><input type="checkbox" data-edit-pick="' + esc(entry.key) + '"' + (picked ? ' checked' : '') + '><span class="box">' + icon('check') + '</span></label>' +
        '<span class="file-icon ' + kind.cls + '">' + icon(kind.icon) + '</span>' +
        '<span class="picker-body"><strong>' + esc(entry.name) + '</strong>' +
          '<small class="meta-chips">' + metaChips([
            entry.info.file_count + ' 个文件',
            fmtSize(entry.info.total_size),
            trackerCount ? trackerCount + ' 个 Tracker' : '无 Tracker'
          ]) + '</small>' +
          '<code class="picker-link" title="Info Hash：' + esc(entry.info.info_hash) + '">' + esc(entry.info.info_hash) + '</code>' +
        '</span>' +
        '<button class="mini-copy" type="button" data-edit-remove="' + esc(entry.key) + '" title="移除该种子" aria-label="移除该种子">' + icon('trash') + '</button>' +
      '</div>';
    }).join('') || '<div class="picker-empty">尚未载入种子</div>';
    syncEditorForm();
    updateSelectionBar();
  }

  async function saveEditedTorrents() {
    const selected = editorSelectedEntries();
    if (!selected.length) {
      toast('请先勾选要编辑的种子', 'warn');
      return;
    }
    const batch = selected.length > 1;
    const text = $('#editTrackers').value;
    const trackers = text.split(/[\r\n,]+/).map(item => item.trim()).filter(Boolean);
    const button = $('#editSaveBtn');
    button.disabled = true;
    button.textContent = '正在保存…';
    try {
      const items = [];
      for (const entry of selected) {
        items.push({ name: entry.name, data: await blobToBase64(entry.blob) });
      }
      const payload = { items: items, trackers: trackers };
      if (batch) {
        payload.batch = true;
      } else {
        if (!commitRawIfNeeded()) {
          button.disabled = false;
          button.innerHTML = icon('download') + ' 保存并下载';
          return;
        }
        const entry = selected[0];
        if (state.editorTab === 'tree' || state.editorTab === 'raw') {
          payload.tree = entry.info.tree;
        } else {
          payload.name = $('#editName').value.trim();
          payload.comment = $('#editComment').value.trim();
          payload.source = $('#editSource').value.trim();
          payload.private = $('#editPrivate').checked;
          const files = Array.isArray(entry.info.files) ? entry.info.files : [];
          const hasFileList = !!(entry.info.tree && entry.info.tree.info && Array.isArray(entry.info.tree.info.files));
          if (hasFileList) payload.files = files.map(item => item.path || '');
        }
      }
      const response = await fetch('/api/torrent/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!response.ok) {
        let data = null;
        try { data = await response.json(); } catch (err) { data = null; }
        throw new Error((data && data.error) || '保存失败');
      }
      const blob = await response.blob();
      if (batch) {
        downloadBlob(blob, 'edited-torrents.zip');
        toast('已导出 ' + selected.length + ' 个编辑后的种子（ZIP）', 'ok');
      } else {
        const entry = selected[0];
        const buffer = await blob.arrayBuffer();
        let refreshed = null;
        try {
          const parseResponse = await fetch('/api/torrent/parse?tree=1', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-bittorrent' },
            body: buffer
          });
          if (parseResponse.ok) refreshed = await parseResponse.json();
        } catch (err) { refreshed = null; }
        const filename = ((refreshed && refreshed.name) || payload.name || entry.name || 'torrent')
          .replace(/[\\/:*?"<>|]/g, '_') + '.torrent';
        downloadBlob(new Blob([buffer], { type: 'application/x-bittorrent' }), filename);
        entry.blob = new Blob([buffer], { type: 'application/x-bittorrent' });
        if (refreshed) {
          entry.info = refreshed;
          entry.name = refreshed.name || entry.name;
        }
        state.editorRawKey = '';
        state.editorEntryKey = entry.key;
        renderEditor();
        toast('已保存并下载编辑后的种子', 'ok');
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
      button.innerHTML = icon('download') + ' 保存并下载';
    }
  }


  function ensureParseEd2k() {
    const imports = currentImports();
    if (!imports.length) return;
    const ids = [];
    imports.forEach(entry => {
      (entry.info.matched_files || []).forEach(item => {
        if (!item.file_id || ids.indexOf(item.file_id) >= 0) return;
        const file = findFile(item.file_id);
        if (!file || !file.complete) return;
        const status = file.ed2k && file.ed2k.status;
        if (status === 'done' || status === 'queued' || status === 'running' || status === 'error') return;
        ids.push(item.file_id);
      });
    });
    if (!ids.length) return;
    const sig = imports.map(entry => entry.info.info_hash).join('|') + ':' + ids.join(',');
    if (sig === parseHashSig) return;
    parseHashSig = sig;
    api('/api/ed2k/hash', { method: 'POST', body: { ids: ids } })
      .then(() => schedulePoll(300))
      .catch(() => { parseHashSig = ''; });
  }

  async function hashMatchedFiles() {
    const ids = [];
    const seen = new Set();
    currentImports().forEach(entry => {
      (entry.info.matched_files || []).forEach(item => {
        if (!item.file_id || seen.has(item.file_id)) return;
        const file = findFile(item.file_id);
        if (!file || !file.complete) return;
        if (file.ed2k && ['done', 'running', 'queued', 'paused'].indexOf(file.ed2k.status) >= 0) return;
        seen.add(item.file_id);
        ids.push(item.file_id);
      });
    });
    if (!ids.length) {
      toast('没有需要计算的匹配文件', 'warn');
      return;
    }
    try {
      await api('/api/ed2k/hash', { method: 'POST', body: { ids: ids } });
      toast('已开始计算 ' + ids.length + ' 个匹配文件', 'info');
      schedulePoll(300);
      await refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function parseTorrentFile(file, silent) {
    if (!file) return false;
    if (!/\.torrent$/i.test(file.name)) {
      if (!silent) toast('请选择 .torrent 文件', 'warn');
      return false;
    }
    if (file.size > 64 * 1024 * 1024) {
      if (!silent) toast('种子文件过大', 'error');
      return false;
    }
    if (!silent) toast('正在解析种子…', 'info');
    try {
      const buffer = await file.arrayBuffer();
      const response = await fetch('/api/torrent/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-bittorrent' },
        body: buffer
      });
      let data = null;
      try { data = await response.json(); } catch (err) { data = null; }
      if (!response.ok) throw new Error((data && data.error) || '种子解析失败');
      if (!Array.isArray(state.torrentImports)) state.torrentImports = [];
      state.torrentImports.push({ info: data, blob: file });
      state.torrentImport = data;
      state.torrentImportFile = file;
      state.parseSelected = new Set();
      state.torrentImportSig = '';
      state.lastParseFileSig = librarySig();
      switchTab('parse');
      renderTorrentImport(true);
      if (!silent) toast('已解析：' + data.name + '（' + data.file_count + ' 个文件）', 'ok');
      return true;
    } catch (err) {
      if (!silent) toast('解析失败：' + err.message, 'error');
      return false;
    }
  }

  async function parseTorrentFiles(files) {
    const list = Array.from(files || []).filter(file => /\.torrent$/i.test(file.name));
    if (!list.length) {
      toast('请选择 .torrent 文件', 'warn');
      return;
    }
    state.torrentImports = [];
    state.torrentImport = null;
    state.torrentImportFile = null;
    state.parseSelected = new Set();
    state.torrentImportSig = '';
    toast('正在解析 ' + list.length + ' 个种子…', 'info');
    for (const file of list) await parseTorrentFile(file, true);
    const count = state.torrentImports.length;
    if (!count) {
      toast('种子解析失败', 'error');
      return;
    }
    switchTab('parse');
    renderTorrentImport(true);
    toast('已解析 ' + count + ' 个种子', 'ok');
  }

  function findReusableTorrent(ids, piece, isPrivate) {
    const job = state.jobs.find(item => item.id === state.torrentJobId);
    if (!job || job.status !== 'done' || !job.result) return null;
    const result = job.result;
    const source = Array.isArray(job.source_ids) && job.source_ids.length
      ? job.source_ids
      : (Array.isArray(result.source_ids) ? result.source_ids : []);
    if (source.length !== ids.length) return null;
    const set = new Set(source);
    if (!ids.every(id => set.has(id))) return null;
    if (Number(result.piece_size_option || 0) !== Number(piece || 0)) return null;
    if (!!result.private !== !!isPrivate) return null;
    return job;
  }

  async function refreshReusableTorrent(job, payload) {
    const result = await api('/api/torrent/refresh', {
      method: 'POST',
      body: {
        job_id: job.id,
        trackers: payload.trackers,
        name: payload.name,
        comment: payload.comment,
        embed_ed2k: payload.embed_ed2k
      }
    });
    state.torrentJobId = job.id;
    state.torrentJobSig = '';
    localStorage.setItem(LS.lastJob, job.id);
    savePrefs({ last_torrent_job: job.id });
    await refresh();
    renderTorrentJob();
    return result;
  }

  async function generateTorrent() {
    const ids = Array.from(state.torrentSelected).filter(id => {
      const file = findFile(id);
      return file && file.complete;
    });
    if (!ids.length) {
      toast('请选择至少一个已上传完成的文件', 'warn');
      return;
    }
    saveTorrentOptions();
    const piece = pieceSizeValue();
    if (Number.isNaN(piece)) {
      toast('分块大小无效，请重新选择固定档位', 'warn');
      return;
    }
    const trackersText = $('#torrentTrackers').value.trim();
    const trackers = trackersText ? trackersText.split(/[\r\n,]+/).map(item => item.trim()).filter(Boolean) : [];
    const embed = $('#torrentEmbedEd2k').checked;
    const name = $('#torrentName').value.trim();
    const comment = $('#torrentComment').value.trim();

    const ready = await computeEd2kForSelection(ids);
    if (!ready) return;

    const reusable = findReusableTorrent(ids, piece, $('#torrentPrivate').checked);
    if (reusable) {
      try {
        await refreshReusableTorrent(reusable, { trackers, name, comment, embed_ed2k: embed });
        toast('配置未变，已仅更新 Tracker' + (embed ? ' 与内嵌 ED2K' : ''), 'ok');
      } catch (err) {
        toast('更新种子失败：' + err.message, 'error');
      }
      return;
    }

    try {
      const result = await api('/api/torrent/create', {
        method: 'POST',
        body: {
          ids: ids,
          name: name,
          trackers: trackers,
          piece_size: piece,
          private: $('#torrentPrivate').checked,
          embed_ed2k: embed,
          comment: comment
        }
      });
      state.torrentJobId = result.job_id;
      state.lastJobStatus = '';
      state.torrentJobSig = '';
      localStorage.setItem(LS.lastJob, result.job_id);
      savePrefs({ last_torrent_job: result.job_id });
      await refresh();
      renderTorrentJob();
      schedulePoll(300);
      toast('已开始生成种子', 'info');
    } catch (err) {
      toast('生成失败：' + err.message, 'error');
    }
  }

  const PUBLISH_PROGRESS = {
    start: 0, ed2kDone: 10, createStart: 10, createDone: 55,
    qbStart: 58, qbDone: 80, seedDone: 85, offlineStart: 88, done: 100
  };

  function updatePublishStep(root, key, status, text) {
    state.publish.steps[key] = { status: status, text: text || '' };
    const item = root && root.querySelector('[data-step="' + key + '"]');
    if (!item) return;
    item.dataset.status = status;
    const label = item.querySelector('.publish-step-text');
    if (label && text) label.textContent = text;
  }

  function setPublishProgress(root, percent) {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    state.publish.percent = value;
    const button = root && root.querySelector('#oneClickConfirm');
    if (!button) return;
    button.style.setProperty('--publish-progress', value + '%');
    const sub = button.querySelector('small');
    if (sub && state.publish.running) sub.textContent = value + '%';
  }

  function resetPublishState() {
    state.publish.running = true;
    state.publish.finished = false;
    state.publish.percent = 0;
    state.publish.failures = [];
    state.publish.steps = {
      create: { status: 'pending', text: '生成种子' },
      qb: { status: 'pending', text: '推送 qBittorrent' },
      seed: { status: 'pending', text: '应用做种设置' },
      115: { status: 'pending', text: '推送 115 离线' }
    };
  }

  function clearPublishState() {
    state.publish.running = false;
    state.publish.finished = false;
    state.publish.percent = 0;
    state.publish.failures = [];
    state.publish.steps = {};
  }

  // 把发布进度回填到当前打开的一键发布弹窗（关闭后重新打开也能看到进度）
  function renderPublishState(root) {
    const publish = state.publish;
    const hasSteps = Object.keys(publish.steps).length > 0;
    Object.keys(publish.steps).forEach(key => {
      const item = root.querySelector('[data-step="' + key + '"]');
      if (!item) return;
      const step = publish.steps[key];
      item.dataset.status = step.status;
      const label = item.querySelector('.publish-step-text');
      if (label && step.text) label.textContent = step.text;
    });
    if (!hasSteps) return;
    setPublishProgress(root, publish.percent);
    const flow = $('#publishFlow', root);
    const button = $('#oneClickConfirm', root);
    if (!button) return;
    const title = button.querySelector('strong');
    const sub = button.querySelector('small');
    if (publish.running) {
      if (flow) flow.classList.add('is-busy');
      button.disabled = true;
      button.classList.remove('is-done');
      if (title) title.textContent = '发布中…';
      if (sub) sub.textContent = publish.percent + '%';
    } else if (publish.finished) {
      if (flow) flow.classList.remove('is-busy');
      button.disabled = false;
      button.classList.add('is-done');
      if (title) title.textContent = '完成';
      if (sub) sub.textContent = '点击关闭';
    } else {
      if (flow) flow.classList.remove('is-busy');
      button.disabled = false;
      button.classList.remove('is-done');
      if (title) title.textContent = '开始';
      if (sub) sub.textContent = '一键发布';
    }
  }

  function openOneClickPublish() {
    const selected = selectedCompleteFiles();
    if (!selected.length) {
      toast('请选择至少一个已上传完成的文件', 'warn');
      return;
    }
    if (state.publish.finished && !state.publish.running) clearPublishState();
    const embed = $('#torrentEmbedEd2k') && $('#torrentEmbedEd2k').checked;
    const servers = (state.integrations && state.integrations.qb_servers) || [];
    const offline = (state.integrations && state.integrations.offline115) || {};
    const defaultName = $('#torrentName').value.trim() || defaultTorrentName();
    const total = selected.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    const savedIds = Array.isArray(state.oneClick.qbIds) ? state.oneClick.qbIds : [];
    const validIds = savedIds.filter(id => servers.some(item => item.id === id));
    const has115Cookie = !!offline.has_cookie;
    const push115 = has115Cookie && state.oneClick.push115 !== false;
    const cidValue = String(state.oneClick.cid || '0').trim() || '0';
    const cidLabel = cidValue === '0' ? '根目录（0）' : 'CID ' + cidValue;
    const needs115Setup = !has115Cookie || !!offline.cookie_locked;
    const pathName = String(state.oneClick.savepath || '').split(/[\\/]/).filter(Boolean).pop();
    const pathLabel = pathName || '自动路径';
    const optLabel = (state.oneClick.skipChecking ? '跳过校验' : '校验') + ' · ' + (state.oneClick.start ? '开始' : '暂停');

    openModal(
      '<div class="settings-head">' +
        '<div class="settings-heading">' +
          '<span class="settings-kicker">LINKSEED · 链种工坊</span>' +
          '<h2>一键发布</h2>' +
        '</div>' +
        '<button class="icon-btn settings-close" type="button" data-act="close" aria-label="关闭" title="关闭">' + icon('x') + '</button>' +
      '</div>' +
      '<div class="settings-body">' +
      '<div class="publish-flow" id="publishFlow">' +
        '<div class="flow-card is-static">' + icon('magnet') +
          '<strong>选中的种子</strong>' +
          '<small class="flow-name" title="' + esc(defaultName) + '">' + esc(defaultName || '自动命名') + '</small>' +
          '<small>' + selected.length + ' 个 · ' + fmtSize(total) + '</small>' +
        '</div>' +
        '<span class="flow-arrow">→</span>' +
        (servers.length
          ? '<button class="flow-card" id="oneClickQbCard" type="button" aria-haspopup="listbox" aria-expanded="false">' +
              icon('server') + '<strong>qBittorrent</strong>' +
              '<small id="oneClickQbLabel">不推送</small><small class="flow-sub">点击选择</small>' +
            '</button>'
          : '<div class="flow-card">' + icon('server') +
              '<strong>qBittorrent</strong><small>未配置</small>' +
              '<button class="flow-manage" type="button" id="oneClickQbSetup">设置</button>' +
            '</div>') +
        '<span class="flow-arrow">→</span>' +
        '<button class="flow-card" id="oneClickQbOptionsCard" type="button">' + icon('settings') +
          '<strong>做种设置</strong>' +
          '<small id="oneClickQbPathValue" title="' + esc(state.oneClick.savepath) + '">' + esc(pathLabel) + '</small>' +
          '<small id="oneClickQbOptsValue">' + esc(optLabel) + '</small>' +
        '</button>' +
        '<span class="flow-arrow">→</span>' +
        '<div class="flow-card' + (push115 ? '' : ' is-off') + (has115Cookie ? '' : ' is-disabled') + '" id="oneClick115Card" role="button" tabindex="0">' + icon('cloud') +
          '<strong>115 离线</strong>' +
          '<small id="oneClick115Value">' + (has115Cookie ? (push115 ? '已开启' : '已关闭') + ' · ' + esc(cidLabel) : '未配置 Cookie') + '</small>' +
          '<span class="switch-wrap flow-switch"><input type="checkbox" id="oneClickPush115" class="switch"' + (push115 ? ' checked' : '') + (has115Cookie ? '' : ' disabled') + '><span class="switch-track"></span></span>' +
          (needs115Setup ? '<button class="flow-manage" type="button" id="oneClick115Manage">管理</button>' : '') +
        '</div>' +
        '<span class="flow-arrow">→</span>' +
        '<button class="flow-card flow-start" id="oneClickConfirm" type="button">' +
          '<span class="publish-wave" aria-hidden="true"></span>' +
          icon('up') +
          '<strong>开始</strong><small>一键发布</small>' +
        '</button>' +
      '</div>' +
      '<ol class="publish-steps">' +
        '<li data-step="create" data-status="pending"><span class="publish-step-text">生成种子</span></li>' +
        '<li data-step="qb" data-status="pending"><span class="publish-step-text">推送 qBittorrent</span></li>' +
        '<li data-step="seed" data-status="pending"><span class="publish-step-text">应用做种设置</span></li>' +
        '<li data-step="115" data-status="pending"><span class="publish-step-text">推送 115 离线</span></li>' +
      '</ol>' +
      '</div>',
      root => {
        const pushToggle = $('#oneClickPush115', root);
        const pushValue = $('#oneClick115Value', root);
        const card115 = $('#oneClick115Card', root);
        const flow = $('#publishFlow', root);
        const button = $('#oneClickConfirm', root);
        const startTitle = button ? button.querySelector('strong') : null;
        const startSub = button ? button.querySelector('small') : null;

        let popPush = null;
        let oneClickAutoPath = '';
        let oneClickAutoServerId = '';
        let autoPathSeq = 0;
        const sync115 = () => {
          const cid = String(state.oneClick.cid || '0').trim() || '0';
          const label = cid === '0' ? '根目录（0）' : 'CID ' + cid;
          if (!has115Cookie) pushToggle.checked = false;
          pushToggle.disabled = !has115Cookie;
          if (pushValue) {
            pushValue.textContent = has115Cookie
              ? (pushToggle.checked ? '已开启' : '已关闭') + ' · ' + label
              : '未配置 Cookie';
            pushValue.title = has115Cookie
              ? '115 保存目录：' + label + '（0 为根目录）'
              : '请先在「推送服务」中设置 115 Cookie';
          }
          if (card115) {
            card115.classList.toggle('is-off', !pushToggle.checked);
            card115.classList.toggle('is-disabled', !has115Cookie);
          }
          if (popPush) {
            popPush.disabled = !has115Cookie;
            if (popPush.checked !== pushToggle.checked) popPush.checked = pushToggle.checked;
          }
        };
        const persist115 = () => {
          if (!has115Cookie) return;
          state.oneClick.push115 = pushToggle.checked;
          savePrefs({ oneclick_push115: pushToggle.checked });
        };
        pushToggle.addEventListener('change', () => { sync115(); persist115(); });
        sync115();

        if (card115) {
          const pop = document.createElement('div');
          pop.className = 'select-pop qb-multi-pop qb-options-pop qb-cid-pop';
          pop.innerHTML =
            '<label class="switch-field"><span>推送 115 离线</span>' +
              '<span class="switch-wrap"><input type="checkbox" id="oneClickCidPush" class="switch"' + (pushToggle.checked ? ' checked' : '') + (has115Cookie ? '' : ' disabled') + '><span class="switch-track"></span></span></label>' +
            '<label class="field"><span>保存目录 CID</span>' +
              '<input type="text" id="oneClickCid" value="' + esc(String(state.oneClick.cid || '0').trim() || '0') + '" placeholder="0（根目录）" autocomplete="off" inputmode="numeric"></label>' +
            '<p class="field-hint">' + (has115Cookie ? 'CID 默认为 0，即根目录' : '请先在「推送服务」设置 115 Cookie') + '</p>';
          document.body.appendChild(pop);
          pop.hidden = true;
          popPush = $('#oneClickCidPush', pop);
          const cidInput = $('#oneClickCid', pop);
          const position = () => {
            const rect = card115.getBoundingClientRect();
            const width = Math.max(Math.round(rect.width), 272);
            const left = Math.min(Math.round(rect.left), window.innerWidth - width - 12);
            pop.style.left = Math.max(12, left) + 'px';
            pop.style.width = width + 'px';
            pop.style.top = Math.round(rect.bottom + 6) + 'px';
            pop.style.bottom = 'auto';
          };
          const closePop = () => {
            if (pop.hidden) return;
            pop.hidden = true;
            card115.classList.remove('is-open');
          };
          const openPop = () => {
            position();
            pop.hidden = false;
            card115.classList.add('is-open');
            cidInput.value = String(state.oneClick.cid || '0').trim() || '0';
          };
          card115.addEventListener('click', event => {
            if (event.target.closest('input, button')) return;
            if (!has115Cookie) {
              openServices(() => openOneClickPublish());
              return;
            }
            if (pop.hidden) openPop();
            else closePop();
          });
          card115.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            if (!has115Cookie) {
              openServices(() => openOneClickPublish());
              return;
            }
            if (pop.hidden) openPop();
            else closePop();
          });
          pop.addEventListener('click', event => event.stopPropagation());
          popPush.addEventListener('change', () => {
            pushToggle.checked = popPush.checked;
            sync115();
            persist115();
          });
          cidInput.addEventListener('input', () => {
            state.oneClick.cid = cidInput.value.trim() || '0';
            sync115();
            savePrefs({ oneclick_cid: state.oneClick.cid });
          });
          document.addEventListener('click', event => {
            if (card115.contains(event.target) || pop.contains(event.target)) return;
            closePop();
          });
          window.addEventListener('resize', position);
          document.addEventListener('scroll', () => { if (!pop.hidden) position(); }, true);
        }

        const qbLabel = $('#oneClickQbLabel', root);
        const qbCard = $('#oneClickQbCard', root);
        let selectedQbId = validIds[0] || '';

        const qbPicked = () => servers.find(server => server.id === selectedQbId) || null;
        const syncQbLabel = () => {
          if (!qbLabel) return;
          const picked = qbPicked();
          qbLabel.textContent = picked ? picked.name : '不推送';
          qbLabel.title = picked ? picked.name : '';
        };
        syncQbLabel();

        if (qbCard && qbLabel) {
          const pop = document.createElement('div');
          pop.className = 'select-pop qb-multi-pop';
          pop.innerHTML =
            '<button class="select-option' + (selectedQbId ? '' : ' is-active') + '" type="button" data-qb-id="" title="不推送 qBittorrent">' +
              icon('x') + '<span class="qb-option-name">不推送</span>' +
              '<svg class="icon qb-check" aria-hidden="true"><use href="#i-check"/></svg>' +
            '</button>' +
            servers.map(server =>
              '<button class="select-option' + (selectedQbId === server.id ? ' is-active' : '') + '" type="button" data-qb-id="' + esc(server.id) + '" title="' + esc(server.name) + '">' +
                icon('server') + '<span class="qb-option-name">' + esc(server.name) + '</span>' +
                '<svg class="icon qb-check" aria-hidden="true"><use href="#i-check"/></svg>' +
              '</button>').join('');
          document.body.appendChild(pop);
          pop.hidden = true;
          const position = () => {
            const rect = qbCard.getBoundingClientRect();
            const gap = 6;
            const below = window.innerHeight - rect.bottom - gap - 12;
            const above = rect.top - gap - 12;
            const openUp = below < 160 && above > below;
            const width = Math.max(Math.round(rect.width), 180);
            const left = Math.min(Math.round(rect.left), window.innerWidth - width - 12);
            pop.style.left = Math.max(12, left) + 'px';
            pop.style.width = width + 'px';
            pop.style.maxHeight = Math.round(Math.max(120, Math.min(264, openUp ? above : below))) + 'px';
            if (openUp) {
              pop.style.top = 'auto';
              pop.style.bottom = Math.round(window.innerHeight - rect.top + gap) + 'px';
            } else {
              pop.style.bottom = 'auto';
              pop.style.top = Math.round(rect.bottom + gap) + 'px';
            }
          };
          const closePop = () => {
            if (pop.hidden) return;
            pop.hidden = true;
            qbCard.classList.remove('is-open');
            qbCard.setAttribute('aria-expanded', 'false');
          };
          const openPop = () => {
            position();
            pop.hidden = false;
            qbCard.classList.add('is-open');
            qbCard.setAttribute('aria-expanded', 'true');
          };
          qbCard.addEventListener('click', () => {
            if (pop.hidden) openPop();
            else closePop();
          });
          pop.addEventListener('click', event => {
            const option = event.target.closest('[data-qb-id]');
            if (!option) return;
            selectedQbId = option.dataset.qbId || '';
            [...pop.querySelectorAll('[data-qb-id]')].forEach(item => {
              item.classList.toggle('is-active', (item.dataset.qbId || '') === selectedQbId);
            });
            state.oneClick.qbIds = selectedQbId ? [selectedQbId] : [];
            savePrefs({ oneclick_qb_ids: state.oneClick.qbIds });
            syncQbLabel();
            refreshAutoPath();
            closePop();
          });
          document.addEventListener('click', event => {
            if (qbCard.contains(event.target) || pop.contains(event.target)) return;
            closePop();
          });
          window.addEventListener('resize', position);
          document.addEventListener('scroll', () => { if (!pop.hidden) position(); }, true);
        }

        const optCard = $('#oneClickQbOptionsCard', root);
        const pathValue = $('#oneClickQbPathValue', root);
        const optsValue = $('#oneClickQbOptsValue', root);
        const resolvedSavePath = () => String(state.oneClick.savepath || '').trim() ||
          (oneClickAutoServerId === selectedQbId ? oneClickAutoPath : '');
        const syncQbOptions = () => {
          const path = resolvedSavePath();
          if (pathValue) {
            pathValue.textContent = path || '自动路径';
            pathValue.title = path || '';
          }
          if (optsValue) {
            optsValue.textContent = (state.oneClick.skipChecking ? '跳过校验' : '校验') + ' · ' + (state.oneClick.start ? '开始' : '暂停');
          }
        };
        function refreshAutoPath() {
          if (String(state.oneClick.savepath || '').trim() || !selectedQbId || !selected.length) {
            oneClickAutoPath = '';
            oneClickAutoServerId = '';
            syncQbOptions();
            return;
          }
          const seq = ++autoPathSeq;
          api('/api/qb/prepare', {
            method: 'POST',
            body: { ids: selected.map(file => file.id), server_id: selectedQbId }
          }).then(prep => {
            if (seq !== autoPathSeq) return;
            const path = String(prep.savepath || '').trim();
            if (!path) return;
            oneClickAutoPath = path;
            oneClickAutoServerId = selectedQbId;
            syncQbOptions();
            const input = $('#oneClickQbPath');
            if (input && !input.value.trim()) input.placeholder = path;
          }).catch(() => { });
        }
        const persistQbOptions = () => savePrefs({
          oneclick_qb_savepath: state.oneClick.savepath,
          oneclick_qb_skip_checking: state.oneClick.skipChecking,
          oneclick_qb_start: state.oneClick.start
        });
        syncQbOptions();
        refreshAutoPath();

        if (optCard) {
          const pop = document.createElement('div');
          pop.className = 'select-pop qb-multi-pop qb-options-pop';
          pop.innerHTML =
            '<label class="field"><span>做种路径</span>' +
              '<input type="text" id="oneClickQbPath" value="' + esc(state.oneClick.savepath) + '" placeholder="留空自动获取当前种子路径" autocomplete="off"></label>' +
            '<label class="switch-field"><span>跳过校验</span>' +
              '<span class="switch-wrap"><input type="checkbox" id="oneClickQbSkip" class="switch"' + (state.oneClick.skipChecking ? ' checked' : '') + '><span class="switch-track"></span></span></label>' +
            '<label class="switch-field"><span>开始做种</span>' +
              '<span class="switch-wrap"><input type="checkbox" id="oneClickQbStart" class="switch"' + (state.oneClick.start ? ' checked' : '') + '><span class="switch-track"></span></span></label>';
          document.body.appendChild(pop);
          pop.hidden = true;
          const position = () => {
            const rect = optCard.getBoundingClientRect();
            const width = Math.max(Math.round(rect.width), 272);
            const left = Math.min(Math.round(rect.left), window.innerWidth - width - 12);
            pop.style.left = Math.max(12, left) + 'px';
            pop.style.width = width + 'px';
            pop.style.top = Math.round(rect.bottom + 6) + 'px';
            pop.style.bottom = 'auto';
          };
          const closePop = () => {
            if (pop.hidden) return;
            pop.hidden = true;
            optCard.classList.remove('is-open');
          };
          const openPop = () => {
            position();
            pop.hidden = false;
            optCard.classList.add('is-open');
          };
          optCard.addEventListener('click', () => {
            if (pop.hidden) openPop();
            else closePop();
          });
          pop.addEventListener('click', event => event.stopPropagation());
          $('#oneClickQbPath', pop).addEventListener('input', event => {
            state.oneClick.savepath = event.target.value.trim();
            syncQbOptions();
            persistQbOptions();
          });
          $('#oneClickQbSkip', pop).addEventListener('change', event => {
            state.oneClick.skipChecking = event.target.checked;
            syncQbOptions();
            persistQbOptions();
          });
          $('#oneClickQbStart', pop).addEventListener('change', event => {
            state.oneClick.start = event.target.checked;
            syncQbOptions();
            persistQbOptions();
          });
          document.addEventListener('click', event => {
            if (optCard.contains(event.target) || pop.contains(event.target)) return;
            closePop();
          });
          window.addEventListener('resize', position);
          document.addEventListener('scroll', () => { if (!pop.hidden) position(); }, true);
        }

        const setupButton = $('#oneClickQbSetup', root);
        if (setupButton) setupButton.addEventListener('click', () => openServices(() => openOneClickPublish()));
        const manage115 = $('#oneClick115Manage', root);
        if (manage115) manage115.addEventListener('click', event => {
          event.stopPropagation();
          if (has115Cookie) {
            state.oneClick.push115 = pushToggle.checked;
            savePrefs({ oneclick_push115: pushToggle.checked });
          }
          openServices(() => openOneClickPublish());
        });

        let job = null;
        let pushDone = false;
        let finished = false;
        let lastQbFailures = [];
        const qbPushed = new Set();

        renderPublishState(root);

        button.addEventListener('click', async () => {
          if (state.publish.running) return;
          if (finished || state.publish.finished) {
            closeModal();
            return;
          }
          const name = $('#torrentName').value.trim() || defaultTorrentName();
          const piece = pieceSizeValue();
          if (Number.isNaN(piece)) {
            toast('分块大小无效，请重新选择固定档位', 'warn');
            return;
          }
          if (pushToggle.checked) {
            if (!offline.has_cookie) {
              toast('还没有配置 115 Cookie，请先在「推送服务」中设置', 'warn');
              openServices(() => openOneClickPublish());
              return;
            }
            if (offline.cookie_locked) {
              toast('115 Cookie 已锁定，请先在「推送服务」中输入密码解锁一次', 'warn');
              openServices(() => openOneClickPublish());
              return;
            }
          }
          const pickedQb = qbPicked();
          const targets = pickedQb ? [pickedQb] : [];
          const saveCid = String(state.oneClick.cid || '0').trim() || '0';
          state.oneClick.qbIds = selectedQbId ? [selectedQbId] : [];
          if (has115Cookie) state.oneClick.push115 = pushToggle.checked;
          state.oneClick.cid = saveCid;
          savePrefs({
            oneclick_qb_ids: state.oneClick.qbIds,
            oneclick_qb_savepath: state.oneClick.savepath,
            oneclick_qb_skip_checking: state.oneClick.skipChecking,
            oneclick_qb_start: state.oneClick.start,
            oneclick_push115: state.oneClick.push115,
            oneclick_cid: saveCid
          });

          resetPublishState();
          updatePublishStep(root, 'create', 'running', '正在计算 ED2K 0%');
          button.disabled = true;
          if (flow) flow.classList.add('is-busy');
          if (startTitle) startTitle.textContent = '发布中…';
          setPublishProgress(root, PUBLISH_PROGRESS.start);
          try {
            const ed2kReady = await computeEd2kForSelection(selected.map(file => file.id), pct => {
              setPublishProgress(root, PUBLISH_PROGRESS.start +
                pct * (PUBLISH_PROGRESS.ed2kDone - PUBLISH_PROGRESS.start) / 100);
              updatePublishStep(root, 'create', 'running', '正在计算 ED2K ' + Math.round(pct) + '%');
            });
            if (!ed2kReady) {
              toast('已停止计算 ED2K', 'info');
              clearPublishState();
              updatePublishStep(root, 'create', 'pending', '生成种子');
              setPublishProgress(root, 0);
              button.disabled = false;
              if (flow) flow.classList.remove('is-busy');
              if (startTitle) startTitle.textContent = '开始';
              if (startSub) startSub.textContent = '一键发布';
              return;
            }
            setPublishProgress(root, PUBLISH_PROGRESS.ed2kDone);
            const trackersText = $('#torrentTrackers').value.trim();
            const trackerList = trackersText
              ? trackersText.split(/[\r\n,]+/).map(item => item.trim()).filter(Boolean)
              : [];
            if (!job) {
              const reusable = findReusableTorrent(
                selected.map(file => file.id),
                piece,
                $('#torrentPrivate').checked
              );
              if (reusable) {
                updatePublishStep(root, 'create', 'running', '配置一致，更新 Tracker 中…');
                await refreshReusableTorrent(reusable, {
                  trackers: trackerList,
                  name: name,
                  comment: $('#torrentComment').value.trim(),
                  embed_ed2k: embed
                });
                job = reusable;
                updatePublishStep(root, 'create', 'done', '配置未变，已更新 Tracker / 内嵌 ED2K');
                setPublishProgress(root, PUBLISH_PROGRESS.createDone);
              } else {
                updatePublishStep(root, 'create', 'running', '生成种子中…');
                setPublishProgress(root, PUBLISH_PROGRESS.createStart);
                const created = await api('/api/torrent/create', {
                  method: 'POST',
                  body: {
                    ids: selected.map(file => file.id),
                    name: name,
                    trackers: trackerList,
                    piece_size: piece,
                    private: $('#torrentPrivate').checked,
                    embed_ed2k: embed,
                    comment: $('#torrentComment').value.trim()
                  }
                });
                state.torrentJobId = created.job_id;
                state.lastJobStatus = '';
                state.torrentJobSig = '';
                localStorage.setItem(LS.lastJob, created.job_id);
                savePrefs({ last_torrent_job: created.job_id });
                job = await waitTorrentJob(created.job_id, 600000, pct => {
                  setPublishProgress(root, PUBLISH_PROGRESS.createStart +
                    pct * (PUBLISH_PROGRESS.createDone - PUBLISH_PROGRESS.createStart) / 100);
                  updatePublishStep(root, 'create', 'running', '正在生成种子 ' + Math.round(pct) + '%');
                });
                setPublishProgress(root, PUBLISH_PROGRESS.createDone);
                const resolvedName = (job.result && job.result.name) || name;
                $('#torrentName').value = resolvedName;
                state.torrentNameAuto = '';
                updatePublishStep(root, 'create', 'done', '种子已生成：' + ((job.result && job.result.file_name) || resolvedName));
                await refresh();
                renderTorrentJob();
              }
            }
            if (targets.length) {
              const failures = [];
              for (let i = 0; i < targets.length; i++) {
                const server = targets[i];
                if (qbPushed.has(server.id)) continue;
                updatePublishStep(root, 'qb', 'running', '推送 qB (' + (i + 1) + '/' + targets.length + ')：' + server.name + '…');
                setPublishProgress(root, PUBLISH_PROGRESS.qbStart +
                  (i / targets.length) * (PUBLISH_PROGRESS.qbDone - PUBLISH_PROGRESS.qbStart));
                try {
                  let savepath = String(state.oneClick.savepath || '').trim();
                  if (!savepath && oneClickAutoServerId === server.id) savepath = oneClickAutoPath;
                  if (!savepath) {
                    const prep = await api('/api/qb/prepare', {
                      method: 'POST',
                      body: { job_id: job.id, server_id: server.id }
                    });
                    savepath = String(prep.savepath || '').trim();
                    if (!savepath) {
                      throw new Error('做种路径不能为空' + (prep.mapping_error ? '：' + prep.mapping_error : '，请手动填写'));
                    }
                  }
                  await api('/api/qb/push', {
                    method: 'POST',
                    body: {
                      job_id: job.id,
                      server_id: server.id,
                      savepath: savepath,
                      skip_checking: state.oneClick.skipChecking,
                      paused: !state.oneClick.start
                    }
                  });
                  qbPushed.add(server.id);
                } catch (err) {
                  failures.push(server.name + '：' + err.message);
                }
              }
              lastQbFailures = failures;
              if (failures.length) {
                updatePublishStep(root, 'qb', 'error', 'qB 成功 ' + qbPushed.size + '，失败 ' + failures.length);
              } else {
                updatePublishStep(root, 'qb', 'done', '已推送到 ' + qbPushed.size + ' 个 qBittorrent');
              }
            } else {
              updatePublishStep(root, 'qb', 'skip', '已跳过 qBittorrent');
              lastQbFailures = [];
            }
            setPublishProgress(root, PUBLISH_PROGRESS.qbDone);
            if (!targets.length) {
              updatePublishStep(root, 'seed', 'skip', '已跳过做种设置');
            } else if (lastQbFailures.length >= targets.length) {
              updatePublishStep(root, 'seed', 'error', '做种设置未应用');
            } else {
              updatePublishStep(root, 'seed', 'done', '做种设置已应用');
            }
            setPublishProgress(root, PUBLISH_PROGRESS.seedDone);
            if (pushToggle.checked && !pushDone) {
              updatePublishStep(root, '115', 'running', '正在提交 115 离线…');
              setPublishProgress(root, PUBLISH_PROGRESS.offlineStart);
              const result = await api('/api/115/push', {
                method: 'POST',
                body: { job_id: job.id, save_cid: saveCid }
              });
              pushDone = true;
              updatePublishStep(root, '115', 'done',
                '115 已提交：成功 ' + (result.submitted || 0) + '，重复 ' + (result.duplicate || 0) + '，失败 ' + (result.failed || 0));
              setPublishProgress(root, PUBLISH_PROGRESS.done);
            } else if (!pushToggle.checked) {
              updatePublishStep(root, '115', 'skip', '已跳过 115 离线');
              setPublishProgress(root, PUBLISH_PROGRESS.done);
            } else {
              updatePublishStep(root, '115', 'done', '115 已提交');
              setPublishProgress(root, PUBLISH_PROGRESS.done);
            }
            state.publish.running = false;
            state.publish.finished = true;
            state.publish.failures = lastQbFailures.slice();
            renderPublishState(root);
            finished = true;
            button.disabled = false;
            button.classList.add('is-done');
            if (flow) flow.classList.remove('is-busy');
            if (startTitle) startTitle.textContent = '完成';
            if (startSub) startSub.textContent = '点击关闭';
            if (lastQbFailures.length) {
              toast('发布完成，' + lastQbFailures.length + ' 个 qB 推送失败：' + lastQbFailures[0], 'warn');
            } else {
              toast('一键发布完成', 'ok');
            }
            await refresh();
            renderTorrentJob();
          } catch (err) {
            state.publish.running = false;
            state.publish.finished = false;
            Object.keys(state.publish.steps).forEach(key => {
              const step = state.publish.steps[key];
              if (step.status !== 'running') return;
              step.status = 'error';
              step.text = String(step.text || '').replace(/…$/, '') + '失败';
            });
            renderPublishState(root);
            toast('发布失败：' + err.message, 'error');
            button.disabled = false;
            button.classList.remove('is-done');
            if (flow) flow.classList.remove('is-busy');
            if (startTitle) startTitle.textContent = job ? '继续' : '重试';
            if (startSub) startSub.textContent = '点击' + (job ? '继续' : '重试');
          }
        });
      },
      'settings-modal'
    );
  }

  function pieceOptionBytes(value) {
    if (value === null || value === undefined || value === '') return 0;
    const text = String(value);
    return /^[0-9]+$/.test(text) ? Number(text) : legacyPieceBytes(text);
  }


  function applyTorrentOptions(options) {
    if (!options) {
      setPieceSize(0);
      $('#torrentEmbedEd2k').checked = true;
      return;
    }
    if (typeof options.trackers === 'string') $('#torrentTrackers').value = options.trackers;
    const bytes = pieceOptionBytes(options.piece);
    setPieceSize(Number.isFinite(bytes) && bytes <= 134217728 ? bytes : 0);
    $('#torrentPrivate').checked = !!options.private;
    const embed = options.embed_ed2k !== undefined ? options.embed_ed2k : options.embedEd2k;
    $('#torrentEmbedEd2k').checked = embed !== false;
  }

  function torrentOptionsPayload() {
    return {
      trackers: $('#torrentTrackers').value,
      piece: Number($('#torrentPiece').value) || 0,
      private: $('#torrentPrivate').checked,
      embed_ed2k: $('#torrentEmbedEd2k').checked
    };
  }

  function localTorrentOptions() {
    const value = torrentOptionsPayload();
    return {
      trackers: value.trackers,
      piece: String(value.piece),
      private: value.private,
      embedEd2k: value.embed_ed2k
    };
  }

  let torrentOptionsTimer = null;
  function syncTorrentOptions() {
    api('/api/torrent/options', { method: 'POST', body: { options: torrentOptionsPayload() } })
      .catch(() => { });
  }

  async function loadTorrentOptions() {

    const local = loadJSON(LS.torrentOpts, null);
    applyTorrentOptions(local);
    updateTrackerSummary();
    try {
      const data = await api('/api/torrent/options');
      if (!data || !data.options) return;
      applyTorrentOptions(data.options);
      updateTrackerSummary();
      if (data.stored) {
        saveJSON(LS.torrentOpts, localTorrentOptions());
      } else if (local) {

        syncTorrentOptions();
      }
    } catch (err) {

    }
  }

  function saveTorrentOptions() {
    saveJSON(LS.torrentOpts, localTorrentOptions());
    updateTrackerSummary();
    clearTimeout(torrentOptionsTimer);
    torrentOptionsTimer = setTimeout(syncTorrentOptions, 400);
  }


  const LOCAL_BUTTON_IDS = [
    'addFilesBtn', 'addFolderBtn',
    'makeAddFilesBtn', 'makeAddFolderBtn',
    'parseAddFilesBtn', 'parseAddFolderBtn'
  ];

  function applyLocalButtonsPref() {
    LOCAL_BUTTON_IDS.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.hidden = !state.showLocalButtons;
    });
  }

  let prefsPatch = {};
  let prefsTimer = null;

  function savePrefs(patch) {
    Object.assign(prefsPatch, patch);
    clearTimeout(prefsTimer);
    prefsTimer = setTimeout(() => {
      const body = { prefs: prefsPatch };
      prefsPatch = {};
      api('/api/prefs', { method: 'POST', body }).catch(() => { });
    }, 400);
  }

  async function loadPrefs() {
    let data = null;
    try {
      data = await api('/api/prefs');
    } catch (err) {
      return;
    }
    if (!data || !data.prefs) {
      applyLocalButtonsPref();
      applyEnabledTabs();
      return;
    }
    const prefs = data.prefs;
    if (typeof prefs.show_local_buttons === 'boolean') {
      state.showLocalButtons = prefs.show_local_buttons;
    }
    if (Array.isArray(prefs.enabled_tabs) && prefs.enabled_tabs.length) {
      const enabled = TAB_KEYS.filter(key => prefs.enabled_tabs.indexOf(key) >= 0);
      state.enabledTabs = enabled.length ? enabled : TAB_KEYS.slice();
    }
    if (Array.isArray(prefs.oneclick_qb_ids)) {
      state.oneClick.qbIds = prefs.oneclick_qb_ids;
    }
    if (typeof prefs.oneclick_qb_savepath === 'string') {
      state.oneClick.savepath = prefs.oneclick_qb_savepath;
    }
    if (typeof prefs.oneclick_qb_skip_checking === 'boolean') {
      state.oneClick.skipChecking = prefs.oneclick_qb_skip_checking;
    }
    if (typeof prefs.oneclick_qb_start === 'boolean') {
      state.oneClick.start = prefs.oneclick_qb_start;
    }
    if (typeof prefs.oneclick_push115 === 'boolean') {
      state.oneClick.push115 = prefs.oneclick_push115;
    }
    if (typeof prefs.oneclick_cid === 'string') {
      state.oneClick.cid = prefs.oneclick_cid || '0';
    }
    if (typeof prefs.txt_name_template === 'string' && prefs.txt_name_template.trim()) {
      state.txtNameTemplate = prefs.txt_name_template.trim();
    } else if (typeof prefs.txt_name_rule === 'string') {
      // 兼容旧版固定规则
      const legacy = prefs.txt_name_rule;
      state.txtNameTemplate = legacy === 'name_time' ? '{name}-{datetime}'
        : legacy === 'time_name' ? '{datetime}-{name}' : TXT_TEMPLATE_DEFAULT;
    }
    applyLocalButtonsPref();
    applyEnabledTabs();
    if (data.stored) {
      applyTheme(prefs.theme || 'system', true);
      if (typeof prefs.browse_dir === 'string') saveJSON(LS.browseDir, prefs.browse_dir);
      const jobId = prefs.last_torrent_job || '';
      if (jobId !== state.torrentJobId) {
        state.torrentJobId = jobId;
        state.torrentJobSig = '';
        try {
          if (jobId) localStorage.setItem(LS.lastJob, jobId);
          else localStorage.removeItem(LS.lastJob);
        } catch (err) { }
        refresh().catch(() => { });
      }
      if (Array.isArray(prefs.imported)) {
        state.imported = prefs.imported.map(item => ({
          name: item.name, size: item.size, hash: item.hash, link: item.link
        }));
        saveJSON(LS.imported, state.imported);
        state.lastImportedSig = '';
        renderImported();
        updateSelectionUI();
      }
      return;
    }

    savePrefs({
      theme: themeMode(),
      browse_dir: loadJSON(LS.browseDir, ''),
      last_torrent_job: state.torrentJobId || '',
      imported: state.imported,
      show_local_buttons: state.showLocalButtons,
      enabled_tabs: state.enabledTabs,
      txt_name_template: state.txtNameTemplate,
      oneclick_qb_ids: state.oneClick.qbIds,
      oneclick_qb_savepath: state.oneClick.savepath,
      oneclick_qb_skip_checking: state.oneClick.skipChecking,
      oneclick_qb_start: state.oneClick.start,
      oneclick_push115: state.oneClick.push115,
      oneclick_cid: state.oneClick.cid
    });
  }

  function trackerEntries() {
    return $('#torrentTrackers').value
      .split(/[\r\n,]+/)
      .map(item => item.trim())
      .filter(Boolean);
  }

  function updateTrackerSummary() {
    const badge = $('#trackerCount');
    if (!badge) return;
    const count = trackerEntries().length;
    badge.textContent = count ? count + ' 个' : '未设置';
  }

  async function fetchPublicTrackers(options) {
    options = options || {};
    if (state.trackerLoading) return;
    state.trackerLoading = true;
    const button = options.button || $('#fetchTrackersBtn');
    const status = options.status || $('#trackerStatus');
    const textarea = options.textarea || $('#torrentTrackers');
    if (button) {
      button.disabled = true;
      button.textContent = '获取中…';
    }
    if (status) status.textContent = '正在获取公共 Tracker 列表…';
    try {
      const data = await api('/api/trackers' + (options.force ? '?refresh=1' : ''));
      const incoming = Array.isArray(data.trackers) ? data.trackers : [];
      if (!incoming.length) throw new Error('列表为空');
      const current = textarea.value
        .split(/[\r\n,]+/)
        .map(item => item.trim())
        .filter(Boolean);
      const seen = new Set(current);
      const merged = current.slice();
      incoming.forEach(tracker => {
        if (!seen.has(tracker)) {
          seen.add(tracker);
          merged.push(tracker);
        }
      });
      if (typeof options.onMerged === 'function') {
        options.onMerged(merged);
      } else {
        textarea.value = merged.join('\n');
        saveTorrentOptions();
        scheduleEstimate();
      }
      const added = merged.length - current.length;
      const when = data.updated
        ? new Date(data.updated * 1000).toLocaleString('zh-CN', { hour12: false })
        : '';
      if (status) {
        status.textContent = '公共 Tracker ' + incoming.length + ' 个' +
          (data.stale ? '（缓存，更新失败）' : '') +
          (when ? ' · 更新于 ' + when : '') +
          (added ? ' · 新增 ' + added : ' · 已是最新');
      }
      if (!options.silent) {
        toast(added ? '已填入 ' + added + ' 个公共 Tracker' : '公共 Tracker 已是最新', added ? 'ok' : 'info');
        if (data.warning) toast(data.warning, 'warn');
      }
    } catch (err) {
      if (status) status.textContent = '获取公共 Tracker 失败：' + err.message;
      if (!options.silent) toast('获取公共 Tracker 失败：' + err.message, 'error');
    } finally {
      state.trackerLoading = false;
      if (button) {
        button.disabled = false;
        button.textContent = options.buttonLabel || '获取公共 Tracker';
      }
    }
  }


  function openTrackerConfig() {
    openModal(
      '<div class="settings-head">' +
        '<div class="settings-heading">' +
          '<span class="settings-kicker">LINKSEED · 链种工坊</span>' +
          '<h2>Tracker 服务器</h2>' +
        '</div>' +
        '<button class="icon-btn settings-close" type="button" data-act="close" aria-label="关闭" title="关闭">' + icon('x') + '</button>' +
      '</div>' +
      '<div class="settings-body">' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3>Tracker 列表</h3></div>' +
            '<span class="settings-actions">' +
              '<button class="mini-btn" type="button" id="trackerConfigFetch" title="手动从 https://trackerslist.com/all.txt 获取公共 Tracker">获取公共 Tracker</button>' +
              '<button class="mini-btn" type="button" id="trackerConfigClear" title="清空 Tracker 列表（点击保存后生效）">清空</button>' +
            '</span>' +
          '</div>' +
          '<label class="field"><span>每行一个 Tracker</span>' +
            '<textarea id="trackerConfigText" rows="8" spellcheck="false" placeholder="udp://tracker.example.com:80/announce" title="支持 udp:// 与 http(s):// 地址，每行一个">' + esc($('#torrentTrackers').value) + '</textarea></label>' +
          '<p class="field-hint" id="trackerConfigStatus">不会自动获取公共 Tracker，点击上方按钮才联网获取。</p>' +
        '</section>' +
      '</div>' +
      '<div class="settings-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="trackerConfigSave" title="保存 Tracker 列表">保存</button>' +
      '</div>',
      root => {
        const textarea = $('#trackerConfigText', root);
        const status = $('#trackerConfigStatus', root);
        const fetchBtn = $('#trackerConfigFetch', root);
        const clearBtn = $('#trackerConfigClear', root);
        const saveBtn = $('#trackerConfigSave', root);
        if (clearBtn) {
          clearBtn.addEventListener('click', () => {
            textarea.value = '';
            if (status) status.textContent = '已清空，点击保存后生效。';
            textarea.focus();
          });
        }
        if (fetchBtn) {
          fetchBtn.addEventListener('click', () => {
            fetchPublicTrackers({
              force: true,
              textarea: textarea,
              status: status,
              button: fetchBtn,
              buttonLabel: '获取公共 Tracker',
              onMerged: merged => { textarea.value = merged.join('\n'); }
            });
          });
        }
        if (saveBtn) {
          saveBtn.addEventListener('click', () => {
            $('#torrentTrackers').value = textarea.value;
            saveTorrentOptions();
            updateTrackerSummary();
            scheduleEstimate();
            closeModal();
            toast('Tracker 服务器已保存', 'ok');
          });
        }
      },
      'settings-modal'
    );
  }

  function applyEnabledTabs() {
    const enabled = TAB_KEYS.filter(key => state.enabledTabs.indexOf(key) >= 0);
    if (!enabled.length) enabled.push('ed2k');
    state.enabledTabs = enabled;
    $$('.seg-btn[data-tab]').forEach(button => {
      button.hidden = enabled.indexOf(button.dataset.tab) < 0;
    });
    if (enabled.indexOf(state.tab) < 0) switchTab(enabled[0]);
  }

  function switchTab(tab) {
    state.tab = tab;
    $$('.seg-btn').forEach(button => {
      const active = button.dataset.tab === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('#view-ed2k').hidden = tab !== 'ed2k';
    $('#view-make').hidden = tab !== 'make';
    $('#view-parse').hidden = tab !== 'parse';
    $('#view-edit').hidden = tab !== 'edit';
    if (tab === 'make') {
      state.pickerSig = '';
      renderTorrentPicker();
      renderTorrentJob();
    } else if (tab === 'parse') {
      renderTorrentImport(true);
    } else if (tab === 'edit') {
      renderEditor(true);
    }
    updateSelectionUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function modalOpen() {
    return $('#modalRoot').children.length > 0;
  }

  function closeModal() {
    document.querySelectorAll('.qb-multi-pop').forEach(el => el.remove());
    const root = $('#modalRoot');
    if (!root.children.length) return;
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (err) { }
    }
    lastFocus = null;
  }

  function openModal(html, onReady, className) {
    closeModal();
    lastFocus = document.activeElement;
    const root = $('#modalRoot');
    const wrapped = !className || className.split(/\s+/).indexOf('settings-modal') === -1;
    root.innerHTML = '<div class="modal-backdrop"><div class="modal' +
      (className ? ' ' + className : '') +
      '" role="dialog" aria-modal="true">' +
      (wrapped ? '<div class="modal-scroll">' + html + '</div>' : html) +
      '</div></div>';
    const backdrop = root.firstElementChild;
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => backdrop.classList.add('is-open'));
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop || event.target.closest('[data-act="close"]')) closeModal();
    });
    setTimeout(() => {
      const target = root.querySelector('textarea') || root.querySelector('input') || root.querySelector('button');
      if (target) target.focus();
    }, 80);
    if (onReady) onReady(root);
  }

  async function loadIntegrations() {
    try {
      const data = await api('/api/integrations');
      state.integrations = {
        qb_servers: Array.isArray(data.qb_servers) ? data.qb_servers : [],
        offline115: data.offline115 || {}
      };
    } catch (err) {
      state.integrations = { qb_servers: [], offline115: {} };
    }
    state.torrentJobSig = '';
    state.torrentImportSig = '';
    renderTorrentJob();
    renderTorrentImport();
    updateSelectionUI();
  }

  function cookieStatusText(offline) {
    if (offline.cookie_locked) return '已加密保存（输入一次密码解锁后会自动用于推送）';
    if (offline.cookie_encrypted) return '已加密保存（可自动推送，查看需密码，' + offline.cookie_length + ' 字符）';
    if (offline.has_cookie) return '未加密（' + offline.cookie_length + ' 字符），建议设置加密密码';
    return '未设置';
  }

  const QB_LEGACY_NAME = /^qB(?: \d+)?$/;

  function qbHostLabel(url) {
    try {
      const parsed = new URL(String(url || '').trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return parsed.host || '';
    } catch (err) {
      return '';
    }
  }

  function qbAutoName(servers, index) {
    const host = qbHostLabel(servers[index] && servers[index].url);
    const base = host ? 'qBittorrent @ ' + host : 'qBittorrent';
    const taken = new Set();
    servers.forEach((server, i) => {
      if (i === index) return;
      const name = String(server.name || '').trim();
      if (name) taken.add(name);
    });
    if (!taken.has(base)) return base;
    let serial = 2;
    while (taken.has(base + ' ' + serial)) serial += 1;
    return base + ' ' + serial;
  }

  function isAutoQbName(name) {
    return /^qBittorrent(?: @ [^\s]+(?: \d+)?)?$/.test(String(name || '').trim());
  }

  function migrateQbServerNames(servers) {
    servers.forEach((server, index) => {
      const name = String(server.name || '').trim();
      if (!name || QB_LEGACY_NAME.test(name)) {
        server.name = qbAutoName(servers, index);
        server._autoName = true;
      } else {
        server.name = name;
        server._autoName = isAutoQbName(name);
      }
    });
  }

  function qbServerRowHtml(server, index) {
    const passwordHint = server.has_password ? '已设置，留空保持不变' : '未设置';
    return '<div class="qb-server">' +
      '<div class="qb-server-head">' +
        '<input class="qb-server-name" type="text" data-server-index="' + index + '" data-key="name" value="' + esc(server.name || '') + '" placeholder="服务器名称，如 qBittorrent @ 192.168.1.10:8080" maxlength="64" autocomplete="off" title="名称显示在推送上；留空则按地址自动生成">' +
        '<button class="mini-btn" type="button" data-test-server="' + index + '" title="测试与 qBittorrent 的连接">测试</button>' +
        '<button class="mini-btn danger" type="button" data-remove-server="' + index + '" title="删除该服务器">删除</button>' +
      '</div>' +
      '<label class="field"><span>qBittorrent 地址</span>' +
        '<input type="text" data-server-index="' + index + '" data-key="url" value="' + esc(server.url || '') + '" placeholder="http://192.168.1.10:8080" autocomplete="off" title="qBittorrent WebUI 地址，例如 http://192.168.1.10:8080"></label>' +
      '<div class="form-row">' +
        '<label class="field"><span>用户名</span>' +
          '<input type="text" data-server-index="' + index + '" data-key="username" value="' + esc(server.username || '') + '" autocomplete="off" title="qBittorrent 登录用户名"></label>' +
        '<label class="field"><span>密码</span>' +
          '<input type="password" data-server-index="' + index + '" data-key="password" value="' + esc(server.password || '') + '" placeholder="' + passwordHint + '" autocomplete="new-password" title="' + passwordHint + '；输入新密码可替换"></label>' +
      '</div>' +
      '<label class="field"><span>qBittorrent 保存路径（qB 所在机器）</span>' +
        '<input type="text" data-server-index="' + index + '" data-key="remote_prefix" value="' + esc(server.remote_prefix || '') + '" autocomplete="off" title="qB 所在机器上的保存路径"></label>' +
      '<details class="advanced-mapping">' +
        '<summary title="仅当能直接读取 NAS 源文件时填写，按子目录换算保存路径">高级：本工具路径前缀（可选）</summary>' +
        '<label class="field"><span>本工具路径前缀（NAS/容器内）</span>' +
          '<input type="text" data-server-index="' + index + '" data-key="local_prefix" value="' + esc(server.local_prefix || '') + '" placeholder="例如 /downloads" autocomplete="off" title="仅当能直接读取 NAS 源文件时填写，按子目录换算保存路径；留空则用上面的 qB 路径"></label>' +
      '</details>' +
    '</div>';
  }

  async function openServices(onSaved) {
    let data;
    try {
      data = await api('/api/integrations');
    } catch (err) {
      toast('读取推送服务失败：' + err.message, 'error');
      return;
    }
    const offline = data.offline115 || {};
    const servers = (Array.isArray(data.qb_servers) ? data.qb_servers : []).map(server => ({
      id: server.id || '',
      name: server.name || '',
      url: server.url || '',
      username: server.username || '',
      has_password: !!server.has_password,
      password: '',
      local_prefix: server.local_prefix || '',
      remote_prefix: server.remote_prefix || ''
    }));
    migrateQbServerNames(servers);

    openModal(
      '<div class="settings-head">' +
        '<div class="settings-heading">' +
          '<span class="settings-kicker">LINKSEED · 链种工坊</span>' +
          '<h2 title="qBittorrent 做种服务器与 115 离线推送目标">推送服务</h2>' +
        '</div>' +
        '<button class="icon-btn settings-close" type="button" data-act="close" aria-label="关闭" title="关闭推送服务">' + icon('x') + '</button>' +
      '</div>' +
      '<div class="settings-body">' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3 title="可添加多台，按名称区分；保存路径填 qB 所在机器的路径">qBittorrent 做种服务器</h3></div>' +
            '<button class="mini-btn" type="button" id="cfgAddServer" title="添加一台 qBittorrent 服务器">添加服务器</button>' +
          '</div>' +
          '<div class="qb-server-list" id="cfgServerList"></div>' +
        '</section>' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3 title="用于 115 离线推送；Cookie 会自动用于推送，查看时需输入加密密码">115 离线</h3></div>' +
            '<span class="settings-actions">' +
              (offline.has_cookie ? '<button class="mini-btn" type="button" id="cfg115RevealBtn" title="输入加密密码后查看已保存的 Cookie">查看 Cookie</button>' : '') +
              (offline.cookie_locked ? '<button class="mini-btn" type="button" id="cfg115UnlockBtn" title="输入加密密码解锁一次，之后自动用于推送">解锁</button>' : '') +
            '</span>' +
          '</div>' +
          '<label class="field"><span>Cookie</span>' +
            '<textarea id="cfg115Cookie" rows="3" title="' + esc(cookieStatusText(offline)) + '；已保存的 Cookie 不会在这里显示，粘贴新 Cookie 可替换" placeholder="' +
              (offline.has_cookie ? '已加密保存，不会在这里显示；粘贴新 Cookie 可替换' : 'UID=...; CID=...; SEID=...; KID=...') +
            '" spellcheck="false"></textarea></label>' +
          '<label class="field"><span>加密密码</span>' +
            '<input type="password" id="cfg115Pass" placeholder="' +
              (offline.cookie_locked ? '输入加密密码解锁' : '设置加密密码（至少 8 位）') +
            '" autocomplete="new-password" title="' +
              (offline.cookie_encrypted ? '输入密码可更换加密密码（查看 Cookie 需验证）' : '至少 8 位') +
              ((offline.has_cookie && !offline.cookie_encrypted) ? '；当前 Cookie 未加密，建议填写密码后保存' : '') +
            '"></label>' +
          '<div class="cookie-reveal" id="cfg115Reveal" hidden>' +
            '<label class="field"><span>已保存的 Cookie</span>' +
              '<textarea id="cfg115RevealValue" rows="3" readonly spellcheck="false" title="仅本次显示，请勿泄露"></textarea></label>' +
            '<button class="mini-btn" type="button" id="cfg115RevealCopy" title="复制已显示的 Cookie">复制 Cookie</button>' +
          '</div>' +
          '<label class="field"><span>离线保存目录 CID</span>' +
            '<input type="text" id="cfg115Cid" value="' + esc(offline.save_cid || '') + '" placeholder="可选，例如 0" autocomplete="off" title="可选，留空使用默认云下载目录"></label>' +
        '</section>' +
      '</div>' +
      '<div class="settings-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="saveIntegrationsBtn" title="保存推送服务并立即生效">保存</button>' +
      '</div>',
      root => {
        const list = $('#cfgServerList', root);
        const MAX_SERVERS = 10;

        function renderServers() {
          if (!servers.length) {
            list.innerHTML = '<p class="qb-server-empty">还没有 qBittorrent 服务器，点击「添加服务器」开始配置。</p>';
            return;
          }
          list.innerHTML = servers.map((server, index) => qbServerRowHtml(server, index)).join('');
        }

        function collectServers() {
          Array.from(list.querySelectorAll('[data-server-index]')).forEach(input => {
            const index = Number(input.dataset.serverIndex);
            if (servers[index]) servers[index][input.dataset.key] = input.value;
          });
        }

        renderServers();

        list.addEventListener('click', async event => {
          const testButton = event.target.closest('[data-test-server]');
          if (testButton) {
            collectServers();
            const index = Number(testButton.dataset.testServer);
            const server = servers[index];
            if (!server) return;
            testButton.disabled = true;
            testButton.textContent = '测试中…';
            try {
              const result = await api('/api/qb/test', {
                method: 'POST',
                body: {
                  server_id: server.id || '',
                  server: {
                    url: server.url,
                    username: server.username,
                    password: server.password,
                    local_prefix: server.local_prefix,
                    remote_prefix: server.remote_prefix
                  }
                }
              });
              const defaultPath = String(result.save_path || '').trim();
              if (defaultPath && !String(server.remote_prefix || '').trim()) {
                server.remote_prefix = defaultPath;
                const input = list.querySelector('input[data-server-index="' + index + '"][data-key="remote_prefix"]');
                if (input) input.value = defaultPath;
              }
              toast((result.message || '连接成功') +
                (defaultPath ? '；qB 默认保存路径：' + defaultPath : ''), 'ok');
            } catch (err) {
              toast('连接失败：' + err.message, 'error');
            } finally {
              testButton.disabled = false;
              testButton.textContent = '测试';
            }
            return;
          }
          const removeButton = event.target.closest('[data-remove-server]');
          if (removeButton) {
            collectServers();
            servers.splice(Number(removeButton.dataset.removeServer), 1);
            renderServers();
          }
        });

        $('#cfgAddServer', root).addEventListener('click', () => {
          collectServers();
          if (servers.length >= MAX_SERVERS) {
            toast('最多添加 ' + MAX_SERVERS + ' 台 qBittorrent 服务器', 'warn');
            return;
          }
          servers.push({
            id: '', name: '', url: '', username: '',
            has_password: false, password: '', local_prefix: '', remote_prefix: '',
            _autoName: true
          });
          servers[servers.length - 1].name = qbAutoName(servers, servers.length - 1);
          renderServers();
          const inputs = list.querySelectorAll('[data-server-index][data-key="name"]');
          const last = inputs[inputs.length - 1];
          if (last) { last.focus(); last.select(); }
        });

        list.addEventListener('input', event => {
          const input = event.target.closest('[data-server-index][data-key="name"]');
          if (!input) return;
          const server = servers[Number(input.dataset.serverIndex)];
          if (server) server._autoName = false;
        });

        list.addEventListener('change', event => {
          const input = event.target.closest('[data-server-index][data-key="url"]');
          if (!input) return;
          collectServers();
          const index = Number(input.dataset.serverIndex);
          const server = servers[index];
          if (!server || !server._autoName) return;
          const name = qbAutoName(servers, index);
          server.name = name;
          const nameInput = list.querySelector('[data-server-index="' + index + '"][data-key="name"]');
          if (nameInput) nameInput.value = name;
        });

        const revealButton = $('#cfg115RevealBtn', root);
        if (revealButton) {
          const revealBox = $('#cfg115Reveal', root);
          const revealValue = $('#cfg115RevealValue', root);
          const revealCopy = $('#cfg115RevealCopy', root);
          revealButton.addEventListener('click', async () => {
            const password = $('#cfg115Pass', root).value;
            if (!password) {
              toast('请先输入加密密码，再查看 Cookie', 'warn');
              return;
            }
            revealButton.disabled = true;
            revealButton.textContent = '验证中…';
            try {
              const data = await api('/api/integrations/reveal', {
                method: 'POST',
                body: { password: password }
              });
              revealValue.value = data.cookie || '';
              revealBox.hidden = false;
              revealCopy.disabled = !revealValue.value;
              revealBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
              toast('已显示已保存的 Cookie', 'ok');
            } catch (err) {
              toast('查看失败：' + err.message, 'error');
            } finally {
              revealButton.disabled = false;
              revealButton.textContent = '查看 Cookie';
            }
          });
          revealCopy.addEventListener('click', () => copyText(revealValue.value, '已复制 Cookie'));
        }

        const unlockButton = $('#cfg115UnlockBtn', root);
        if (unlockButton) {
          unlockButton.addEventListener('click', async () => {
            const password = $('#cfg115Pass', root).value;
            if (!password) {
              toast('请输入加密密码', 'warn');
              return;
            }
            unlockButton.disabled = true;
            unlockButton.textContent = '解锁中…';
            try {
              await api('/api/integrations/unlock', { method: 'POST', body: { password: password } });
              toast('115 Cookie 已解锁，之后会自动用于推送', 'ok');
              closeModal();
              await loadIntegrations();
              openServices(onSaved);
            } catch (err) {
              toast('解锁失败：' + err.message, 'error');
              unlockButton.disabled = false;
              unlockButton.textContent = '解锁';
            }
          });
        }

        const button = $('#saveIntegrationsBtn', root);
        button.addEventListener('click', async () => {
          collectServers();
          servers.forEach((server, index) => {
            if (!server.name.trim()) server.name = qbAutoName(servers, index);
          });
          button.disabled = true;
          button.textContent = '保存中…';
          try {
            await api('/api/integrations', {
              method: 'POST',
              body: {
                qb_servers: servers.map(server => ({
                  id: server.id || '',
                  name: server.name.trim(),
                  url: server.url.trim(),
                  username: server.username.trim(),
                  password: server.password,
                  local_prefix: server.local_prefix.trim(),
                  remote_prefix: server.remote_prefix.trim()
                })),
                offline115: {
                  cookie: $('#cfg115Cookie', root).value.trim(),
                  cookie_password: $('#cfg115Pass', root).value,
                  save_cid: $('#cfg115Cid', root).value.trim()
                }
              }
            });
            toast('推送服务已保存', 'ok');
            closeModal();
            await loadIntegrations();
            if (typeof onSaved === 'function') onSaved();
          } catch (err) {
            toast('保存失败：' + err.message, 'error');
            button.disabled = false;
            button.textContent = '保存';
          }
        });
      },
      'settings-modal'
    );
  }

  async function openSettings() {
    openModal(
      '<div class="settings-head">' +
        '<div class="settings-heading">' +
          '<span class="settings-kicker">LINKSEED · 链种工坊</span>' +
          '<h2 title="界面显示设置">设置</h2>' +
        '</div>' +
        '<button class="icon-btn settings-close" type="button" data-act="close" aria-label="关闭" title="关闭设置">' + icon('x') + '</button>' +
      '</div>' +
      '<div class="settings-body">' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3>功能页签</h3></div>' +
          '</div>' +
          TAB_KEYS.map(key =>
            '<label class="switch-field" title="显示或隐藏顶部「' + TAB_LABELS[key] + '」页签；至少保留一个">' +
              '<span class="switch-label"><span>' + TAB_LABELS[key] + '</span><small>顶部导航显示</small></span>' +
              '<span class="switch-wrap"><input type="checkbox" class="switch" data-tab-switch="' + key + '"' +
                (state.enabledTabs.indexOf(key) >= 0 ? ' checked' : '') + '><span class="switch-track"></span></span>' +
            '</label>'
          ).join('') +
        '</section>' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3>界面</h3></div>' +
          '</div>' +
          '<label class="switch-field" title="关闭后隐藏各页面的「添加文件」「文件夹」本机按钮">' +
            '<span class="switch-label"><span>本机按钮</span><small>隐藏添加文件 / 文件夹</small></span>' +
            '<span class="switch-wrap"><input type="checkbox" id="cfgLocalButtons" class="switch"' + (state.showLocalButtons ? ' checked' : '') + '><span class="switch-track"></span></span>' +
          '</label>' +
        '</section>' +
        '<section class="settings-section">' +
          '<div class="settings-title">' +
            '<div class="settings-title-text"><h3>导出 TXT</h3></div>' +
          '</div>' +
          '<div class="field" title="TXT 文件名模板，留空使用 {name}">' +
            '<span>命名模板</span>' +
            '<div class="tpl-editor" id="cfgTxtNameEditor" contenteditable="true" spellcheck="false" data-placeholder="默认 {name}"></div>' +
          '</div>' +
          '<div class="token-chips" id="txtTokenChips">' +
            TXT_TEMPLATE_TOKENS.map(item =>
              '<button class="mini-btn" type="button" data-token="' + esc(item.token) + '" title="' + esc(item.title) + '">' + esc(item.label) + '</button>'
            ).join('') +
          '</div>' +
          '<div class="txt-preview" id="txtFilePreview">' +
            '<span class="txt-preview-label">文件</span>' +
            '<span class="txt-preview-value">' + esc(txtTemplatePreview(state.txtNameTemplate, '示例文件.mp4')) + '</span>' +
          '</div>' +
          '<div class="txt-preview" id="txtFolderPreview">' +
            '<span class="txt-preview-label">文件夹</span>' +
            '<span class="txt-preview-value">' + esc(txtTemplatePreview(state.txtNameTemplate, '示例文件夹')) + '</span>' +
          '</div>' +
        '</section>' +
      '</div>' +
      '<div class="settings-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="saveSettingsBtn" title="保存界面设置">保存设置</button>' +
      '</div>',
      root => {
        $('#saveSettingsBtn', root).addEventListener('click', () => {
          const enabled = TAB_KEYS.filter(key => {
            const input = root.querySelector('[data-tab-switch="' + key + '"]');
            return input && input.checked;
          });
          if (!enabled.length) {
            toast('至少保留一个功能页签', 'warn');
            return;
          }
          state.enabledTabs = enabled;
          state.showLocalButtons = $('#cfgLocalButtons', root).checked;
          const templateEditor = $('#cfgTxtNameEditor', root);
          const templateValue = templateEditor ? serializeTplEditor(templateEditor).trim() : '';
          state.txtNameTemplate = templateValue || TXT_TEMPLATE_DEFAULT;
          applyLocalButtonsPref();
          applyEnabledTabs();
          savePrefs({ show_local_buttons: state.showLocalButtons, enabled_tabs: enabled, txt_name_template: state.txtNameTemplate });
          toast('设置已保存', 'ok');
          closeModal();
        });
        const templateEditor = $('#cfgTxtNameEditor', root);
        const filePreviewEl = $('#txtFilePreview .txt-preview-value', root);
        const folderPreviewEl = $('#txtFolderPreview .txt-preview-value', root);
        const readTemplate = () => (templateEditor ? serializeTplEditor(templateEditor) : '');
        const updatePreview = () => {
          const template = readTemplate();
          if (filePreviewEl) filePreviewEl.textContent = txtTemplatePreview(template, '示例文件.mp4');
          if (folderPreviewEl) folderPreviewEl.textContent = txtTemplatePreview(template, '示例文件夹');
        };
        if (templateEditor) {
          seedTplEditor(templateEditor, state.txtNameTemplate);
          templateEditor.addEventListener('input', () => {
            state.txtNameTemplate = readTemplate();
            updatePreview();
          });
          templateEditor.addEventListener('keydown', event => {
            if (event.key === 'Enter') event.preventDefault();
          });
          templateEditor.addEventListener('paste', event => {
            event.preventDefault();
            const text = (event.clipboardData || window.clipboardData).getData('text') || '';
            document.execCommand('insertText', false, text);
          });
          templateEditor.addEventListener('click', event => {
            const btn = event.target.closest ? event.target.closest('[data-tpl-remove]') : null;
            if (!btn) return;
            event.preventDefault();
            const chip = btn.closest('.tpl-chip');
            if (chip) chip.remove();
            state.txtNameTemplate = readTemplate();
            updatePreview();
          });
        }
        root.querySelectorAll('#txtTokenChips [data-token]').forEach(btn => {
          btn.addEventListener('mousedown', event => event.preventDefault());
          btn.addEventListener('click', () => {
            const key = (btn.getAttribute('data-token') || '').replace(/[{}]/g, '');
            if (!key) return;
            insertTplChip(templateEditor, key);
            state.txtNameTemplate = readTemplate();
            updatePreview();
          });
        });
      },
      'settings-modal'
    );
  }

  async function openQbPush(job, server) {
    server = server || null;
    if (!server) {
      toast('请先在「推送服务」中添加 qBittorrent 服务器', 'warn');
      openServices();
      return;
    }
    let prep;
    try {
      prep = await api('/api/qb/prepare', {
        method: 'POST',
        body: { job_id: job.id, server_id: server.id }
      });
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    const serverName = prep.server_name || server.name;
    openModal(
      '<div class="modal-head"><h2>推送 ' + esc(serverName) + '</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">把种子加入「' + esc(serverName) + '」，保存路径与生成种子时的源文件目录保持一致。</p>' +
      '<div class="push-form">' +
        (prep.mapping_error
          ? '<p class="push-note warn-note">路径映射未生效：' + esc(prep.mapping_error) +
            '<br>请手动填写 qB 所在机器上的保存路径，例如 D:\\Documents\\Downloads。</p>'
          : '') +
        '<label class="field" title="qB 所在机器上的做种保存路径"><span>做种保存路径<em>' + prep.file_count + ' 个源文件</em></span>' +
          '<input type="text" id="qbSavePath" value="' + esc(prep.savepath) + '" placeholder="例如 D:\\Documents\\Downloads" autocomplete="off" title="qB 所在机器上的做种保存路径"></label>' +
        (prep.remembered
          ? '<p class="push-note">已记忆该 qBittorrent 上次使用的保存路径，成功后会自动更新。</p>'
          : prep.qb_default
            ? '<p class="push-note">已读取该 qBittorrent 的默认下载目录：' + esc(prep.qb_default) + '</p>'
            : '') +
        '<p class="push-note">本工具路径：' + esc(prep.local_savepath) + '</p>' +
        '<label class="switch-field" title="文件已在本机计算过，跳过校验可加快加入速度">' +
          '<span>跳过校验</span>' +
          '<span class="switch-wrap"><input type="checkbox" id="qbSkipChecking" class="switch" checked><span class="switch-track"></span></span>' +
        '</label>' +
        '<label class="switch-field" title="开启后任务以暂停状态加入，需在 qB 中手动开始">' +
          '<span>加入后暂停</span>' +
          '<span class="switch-wrap"><input type="checkbox" id="qbPaused" class="switch"><span class="switch-track"></span></span>' +
        '</label>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="qbPushConfirm" title="提交种子到该 qBittorrent 服务器">推送到 ' + esc(serverName) + '</button>' +
      '</div>',
      root => {
        const button = $('#qbPushConfirm', root);
        button.addEventListener('click', async () => {
          const savepath = $('#qbSavePath', root).value.trim();
          if (!savepath) {
            toast('请填写做种保存路径', 'warn');
            return;
          }
          button.disabled = true;
          button.textContent = '推送中…';
          try {
            const result = await api('/api/qb/push', {
              method: 'POST',
              body: {
                job_id: job.id,
                server_id: server.id,
                savepath: savepath,
                skip_checking: $('#qbSkipChecking', root).checked,
                paused: $('#qbPaused', root).checked
              }
            });
            toast(result.message || '已推送到 ' + serverName, 'ok');
            closeModal();
          } catch (err) {
            toast('推送失败：' + err.message, 'error');
            button.disabled = false;
            button.textContent = '推送到 ' + serverName;
          }
        });
      }
    );
  }

  async function waitTorrentJob(jobId, timeoutMs, onProgress) {
    const deadline = Date.now() + (Number(timeoutMs) || 60000);
    while (Date.now() < deadline) {
      await refresh();
      const job = state.jobs.find(item => item.id === jobId);
      if (job && onProgress && (job.status === 'running' || job.status === 'queued')) {
        onProgress(Math.max(0, Math.min(100, Number(job.progress) || 0)));
      }
      if (job && job.status === 'done') return job;
      if (job && job.status === 'cancelled') throw new Error('已停止生成种子');
      if (job && job.status === 'error') throw new Error(job.error || '生成种子失败');
      await new Promise(resolve => setTimeout(resolve, 700));
    }
    throw new Error('生成种子超时，请稍后重试');
  }

  async function pushEd2kToQb(serverId) {
    const servers = (state.integrations && state.integrations.qb_servers) || [];
    const server = servers.find(item => item.id === serverId);
    if (!server) {
      toast('qBittorrent 服务器不存在，请重新打开「推送服务」保存后再试', 'warn');
      return;
    }
    const pool = state.selected.size
      ? moduleFiles('ed2k').filter(file => state.selected.has(file.id))
      : moduleFiles('ed2k');
    const ids = pool.filter(file => file.complete).map(file => file.id);
    if (!ids.length) {
      toast('没有可推送的完整文件', 'warn');
      return;
    }
    toast('正在获取公共 Tracker…', 'info');
    let trackers = [];
    try {
      const trackerData = await api('/api/trackers');
      trackers = Array.isArray(trackerData.trackers) ? trackerData.trackers.slice(0, 30) : [];
    } catch (err) {

    }
    toast('正在生成种子并准备推送…', 'info');
    const firstFile = pool.find(file => file.complete);
    const defaultName = firstFile ? firstFile.name.replace(/\.[^.]+$/, '') : '';
    try {
      const created = await api('/api/torrent/create', {
        method: 'POST',
        body: {
          ids: ids,
          name: defaultName,
          trackers: trackers,
          piece_size: 0,
          private: false,
          embed_ed2k: true,
          comment: ''
        }
      });
      const job = await waitTorrentJob(created.job_id);
      await refresh();
      openQbPush(job, server);
    } catch (err) {
      toast('推送失败：' + err.message, 'error');
    }
  }

  function openParseQbPush(server) {
    if (!state.torrentImportFile) {
      toast('请先重新上传种子文件，再推送到 qBittorrent', 'warn');
      return;
    }
    const info = state.torrentImport || {};
    const fileName = state.torrentImportFile.name || 'upload.torrent';
    openModal(
      '<div class="modal-head"><h2>推送 ' + esc(server.name) + '</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">直接把当前种子提交到 ' + esc(server.url || server.name) +
        '，不会上传媒体文件。请确认 qB 所在机器已存在种子对应的文件。</p>' +
      '<div class="push-form">' +
        '<label class="field" title="qB 所在机器上已存在种子文件时填写保存路径"><span>qB 保存路径<em>' + (info.file_count || 0) + ' 个文件</em></span>' +
          '<input type="text" id="parseQbSavePath" value="' + esc(server.remote_prefix || '') +
            '" placeholder="例如 D:\\Documents\\Downloads" autocomplete="off" title="留空时使用 qB 的默认保存路径"></label>' +
        '<label class="switch-field" title="文件已完整存在时更快；不确定请不要开启">' +
          '<span>跳过校验</span>' +
          '<span class="switch-wrap"><input type="checkbox" id="parseQbSkip" class="switch"><span class="switch-track"></span></span>' +
        '</label>' +
        '<label class="switch-field" title="开启后任务以暂停状态加入，需在 qB 中手动开始">' +
          '<span>添加后暂停</span>' +
          '<span class="switch-wrap"><input type="checkbox" id="parseQbPaused" class="switch"><span class="switch-track"></span></span>' +
        '</label>' +
        '<p class="push-note">保存路径留空时使用 qB 的默认保存路径。</p>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="parseQbConfirm" title="把当前种子推送到该 qBittorrent 服务器">推送种子</button>' +
      '</div>',
      root => {
        const button = $('#parseQbConfirm', root);
        button.addEventListener('click', async () => {
          button.disabled = true;
          button.textContent = '推送中…';
          try {
            const params = new URLSearchParams({
              server_id: server.id,
              savepath: $('#parseQbSavePath', root).value.trim(),
              filename: fileName,
              skip_checking: $('#parseQbSkip', root).checked ? '1' : '0',
              paused: $('#parseQbPaused', root).checked ? '1' : '0'
            });
            const buffer = await state.torrentImportFile.arrayBuffer();
            const result = await api('/api/qb/push-torrent?' + params.toString(), {
              method: 'POST',
              body: buffer,
              headers: { 'Content-Type': 'application/x-bittorrent' }
            });
            toast(result.message || ('已推送到 ' + server.name), 'ok');
            closeModal();
          } catch (err) {
            toast('推送失败：' + err.message, 'error');
            button.disabled = false;
            button.textContent = '推送种子';
          }
        });
      }
    );
  }

  async function open115ParsePush(items) {
    if (!items.length) {
      toast('没有可推送的 ED2K 链接', 'warn');
      return;
    }
    if (items.length > 50) {
      toast('一次最多推送 50 条，请勾选要推送的文件', 'warn');
      return;
    }
    let online = {};
    try {
      online = (await api('/api/integrations')).offline115 || {};
    } catch (err) {
      online = {};
    }
    const preview = items.slice(0, 6).map(item =>
      '<li><span>' + esc(item.label || 'ED2K') + '</span><code>' + esc(item.url.slice(0, 72)) + '…</code></li>'
    ).join('');
    openModal(
      '<div class="modal-head"><h2>推送 115 离线</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">将提交 ' + items.length + ' 条 ED2K 链接。开启「保持目录结构」会按种子路径在 115 逐级建文件夹。</p>' +
      '<div class="push-form">' +
        '<ul class="push-link-list">' + preview +
          (items.length > 6 ? '<li class="push-more">等共 ' + items.length + ' 条</li>' : '') +
        '</ul>' +
        '<label class="field" title="可选，留空使用默认云下载目录"><span>保存目录 CID</span>' +
          '<input type="text" id="push115BatchCid" value="' + esc(online.save_cid || '') + '" placeholder="例如 0" autocomplete="off" title="可选，留空使用默认云下载目录"></label>' +
        '<label class="switch-field" title="按种子内路径自动创建 115 文件夹，失败时回退到所选目录">' +
          '<span>保持目录结构</span>' +
          '<span class="switch-wrap"><input type="checkbox" id="push115KeepTree" class="switch" checked><span class="switch-track"></span></span>' +
        '</label>' +
        (!online.has_cookie
          ? '<p class="push-note">尚未设置 115 Cookie，请先在「推送服务」中粘贴。</p>'
          : online.cookie_locked
            ? '<p class="push-note warn-note">115 Cookie 已加密锁定，请在「推送服务」中输入密码解锁一次。</p>'
            : '') +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="push115BatchConfirm" title="提交所选链接到 115 离线">推送 ' + items.length + ' 条</button>' +
      '</div>',
      root => {
        const button = $('#push115BatchConfirm', root);
        button.addEventListener('click', async () => {
          button.disabled = true;
          button.textContent = '提交中…';
          try {
            const data = await api('/api/115/push-items', {
              method: 'POST',
              body: {
                items: items.map(item => ({ url: item.url, path: item.path || '' })),
                save_cid: $('#push115BatchCid', root).value.trim(),
                keep_structure: $('#push115KeepTree', root).checked
              }
            });
            const parts = [];
            if (data.submitted) parts.push('已提交 ' + data.submitted + ' 条');
            if (data.duplicate) parts.push(data.duplicate + ' 条已存在');
            if (data.failed) parts.push(data.failed + ' 条失败');
            if (data.folders_created) parts.push('新建目录 ' + data.folders_created + ' 个');
            toast(parts.join('，') || '没有提交任何链接', data.failed ? 'warn' : 'ok');
            if (data.folder_failed) {
              toast(data.folder_failed + ' 个目录创建失败，已回退到所选目录', 'warn');
            }
            if (data.failed && data.error) toast(data.error, 'error');
            closeModal();
          } catch (err) {
            toast('推送失败：' + err.message, 'error');
            button.disabled = false;
            button.textContent = '推送 ' + items.length + ' 条';
          }
        });
      }
    );
  }

  async function push115Links() {
    const pool = state.selected.size
      ? moduleFiles('ed2k').filter(file => state.selected.has(file.id))
      : moduleFiles('ed2k');
    const ids = pool.filter(file => file.complete).map(file => file.id);
    if (!ids.length) {
      toast('没有可推送的完整文件', 'warn');
      return;
    }
    toast('正在获取公共 Tracker…', 'info');
    let trackers = [];
    try {
      const trackerData = await api('/api/trackers');
      trackers = Array.isArray(trackerData.trackers) ? trackerData.trackers.slice(0, 30) : [];
    } catch (err) {

    }
    toast('正在生成种子并准备推送 115 离线…', 'info');
    const firstFile = pool.find(file => file.complete);
    const defaultName = firstFile ? firstFile.name.replace(/\.[^.]+$/, '') : '';
    try {
      const created = await api('/api/torrent/create', {
        method: 'POST',
        body: {
          ids: ids,
          name: defaultName,
          trackers: trackers,
          piece_size: 0,
          private: false,
          embed_ed2k: true,
          comment: ''
        }
      });
      const job = await waitTorrentJob(created.job_id);
      await refresh();
      open115Push(job);
    } catch (err) {
      toast('推送失败：' + err.message, 'error');
    }
  }

  async function open115Push(job) {
    const result = job.result || {};
    let online = {};
    try {
      const data = await api('/api/integrations');
      online = data.offline115 || {};
    } catch (err) {
      online = {};
    }
    const trackers = (result.trackers || []).slice(0, 30);
    let magnet = 'magnet:?xt=urn:btih:' + (result.info_hash || '') +
      '&dn=' + magnetName(result.name || '');
    trackers.forEach(tracker => { magnet += '&tr=' + encodeURIComponent(tracker); });
    openModal(
      '<div class="modal-head"><h2>推送 115 离线</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">通过 115 离线接口提交磁力链。云端需已有相同文件，否则会一直等待或失败。</p>' +
      '<div class="push-form">' +
        '<label class="field"><span>磁力链</span>' +
          '<textarea class="push-magnet" id="push115Magnet" rows="4" readonly spellcheck="false" title="要推送到 115 离线的磁力链">' + esc(magnet) + '</textarea></label>' +
        '<label class="field" title="可选，留空使用默认云下载目录"><span>保存目录 CID</span>' +
          '<input type="text" id="push115Cid" value="' + esc(online.save_cid || '') + '" placeholder="例如 0" autocomplete="off" title="可选，留空使用默认云下载目录"></label>' +
        (!online.has_cookie
          ? '<p class="push-note">尚未设置 115 Cookie，请先在「推送服务」中粘贴。</p>'
          : online.cookie_locked
            ? '<p class="push-note warn-note">115 Cookie 已加密锁定，请在「推送服务」中输入密码解锁一次。</p>'
            : '') +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-primary" type="button" id="push115Confirm" title="把磁力链提交到 115 离线">推送到 115</button>' +
      '</div>',
      root => {
        const button = $('#push115Confirm', root);
        button.addEventListener('click', async () => {
          button.disabled = true;
          button.textContent = '提交中…';
          try {
            const data = await api('/api/115/push', {
              method: 'POST',
              body: { job_id: job.id, save_cid: $('#push115Cid', root).value.trim() }
            });
            toast(data.message || '已提交 115 离线任务', 'ok');
            closeModal();
          } catch (err) {
            toast('推送失败：' + err.message, 'error');
            button.disabled = false;
            button.textContent = '推送到 115';
          }
        });
      }
    );
  }

  function historyItemHtml(item, index) {
    const isEd2k = item.type === 'ed2k';
    const title = item.torrent_name || item.name || (isEd2k ? 'ED2K 链接' : '未命名种子');
    const sub = isEd2k
      ? ['ED2K 链接', '1 个文件', fmtSize(item.total_size || 0),
        item.created ? new Date(item.created * 1000).toLocaleString() : '']
      : [
        item.torrent_name && item.name && item.torrent_name !== item.name ? '种子名 ' + item.name : '',
        item.dir ? '目录 ' + item.dir : '',
        (item.file_count || 0) + ' 个文件',
        fmtSize(item.total_size || 0),
        item.created ? new Date(item.created * 1000).toLocaleString() : ''
      ];
    const subText = sub.filter(Boolean).join(' · ');
    return '<div class="history-item' + (index % 2 ? ' is-alt' : '') + (item.available ? '' : ' is-missing') + '" data-history-id="' + esc(item.id) + '">' +
      '<label class="history-pick" title="勾选后可批量操作"><input type="checkbox" class="history-check" data-history-check="' + esc(item.id) + '" aria-label="选择 ' + esc(title) + '"></label>' +
      '<div class="history-item-main">' +
        '<div class="history-item-name" title="' + esc(title) + '">' + esc(title) + '</div>' +
        '<div class="history-item-sub meta-chips" title="' + esc(subText) + '">' + metaChips(sub) + '</div>' +
      '</div>' +
      '<button class="history-info-btn" type="button" data-history-info="' + esc(item.id) + '" title="查看详情" aria-label="查看详情">!</button>' +
    '</div>' +
    '<div class="history-detail" data-history-detail="' + esc(item.id) + '" hidden></div>';
  }


  function historyDetailHtml(item) {
    const isEd2k = item.type === 'ed2k';
    const links = (item.ed2k_links || []).filter(Boolean);
    const primary = isEd2k
      ? links[0] || ''
      : (item.info_hash || '');
    const primaryLabel = isEd2k ? 'ED2K 链接' : 'Info Hash';
    const timeText = item.created ? new Date(item.created * 1000).toLocaleString() : '—';
    const meta = isEd2k
      ? [
        ['类型', 'ED2K 链接'],
        ['文件大小', fmtSize(item.total_size || 0)]
      ]
      : [
        ['种子大小', fmtSize(item.torrent_size || 0)],
        ['分块', fmtPiece(item.piece_length || 0)],
        ['块数', (item.piece_count || 0) + ' 块'],
        ['类型', item.private ? '私有种子' : '公开种子'],
        ['Tracker', (item.trackers || []).length + ' 个'],
        ['内嵌 ED2K', (item.embedded_count || 0) + ' 条'],
        ['文件数', (item.file_count || 0) + ' 个'],
        ['总大小', fmtSize(item.total_size || 0)]
      ];
    return '<div class="history-detail-rows">' +
        '<div class="history-detail-primary">' +
          '<span class="history-detail-label">' + primaryLabel + '</span>' +
          '<code class="history-detail-code" title="' + esc(primary || '—') + '">' + esc(primary || '—') + '</code>' +
          '<span class="history-detail-time" title="生成时间"><b>时间</b>' + esc(timeText) + '</span>' +
        '</div>' +
        '<div class="history-detail-meta">' +
          meta.map(([label, value]) =>
            '<span class="history-detail-chip"><b>' + esc(label) + '</b>' + value + '</span>'
          ).join('') +
        '</div>' +
      '</div>' +
      (!isEd2k && links.length
        ? '<div class="history-links"><span class="history-links-title">内嵌 ED2K（' + links.length + ' 条）</span>' +
            links.slice(0, 50).map(link => '<code class="history-link" title="' + esc(link) + '">' + esc(link) + '</code>').join('') +
          '</div>'
        : '') +
      (item.available
        ? ''
        : '<p class="push-note warn-note">服务器上的种子文件已丢失，推送与下载不可用。</p>');
  }

  async function openTorrentHistory(defaultTab) {
    let items = [];
    try {
      const data = await api('/api/history');
      items = Array.isArray(data.items) ? data.items : [];
    } catch (err) {
      toast('加载历史失败：' + err.message, 'error');
      return;
    }
    if (!items.length) {
      toast('还没有生成过种子或 ED2K 链接', 'info');
      return;
    }
    const cache = new Map(items.map(item => [item.id, item]));
    const selected = new Set();
    let activeTab = defaultTab === 'ed2k' ? 'ed2k' : 'torrent';
    const qbServers = (state.integrations && state.integrations.qb_servers) || [];
    let pendingRemove = false;
    const tabButton = (key, label) =>
      '<button class="seg-btn' + (activeTab === key ? ' is-active' : '') + '" type="button" role="tab"' +
        ' data-history-tab="' + key + '" aria-selected="' + (activeTab === key) + '">' + label +
        '<span class="history-tab-count">' + items.filter(item => item.type === key).length + '</span></button>';
    openModal(
      '<div class="modal-head history-modal-head"><h2>历史记录</h2>' +
        '<div class="segmented history-tabs" id="historyTabs" role="tablist">' +
          tabButton('torrent', '种子') + tabButton('ed2k', 'ED2K') +
        '</div>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">勾选后可推送、复制、导出或移除。</p>' +
      '<div class="history-modal-list" id="historyModalList"></div>' +
      '<div class="history-qb-pick" id="historyQbPick" hidden></div>' +
      '<div class="modal-foot history-modal-foot">' +
        '<button class="btn btn-secondary btn-sm" type="button" id="historyPush115Btn" title="把所选记录推送到 115 离线">' + icon('cloud') + '推送115离线</button>' +
        '<button class="btn btn-secondary btn-sm" type="button" id="historyCopyBtn" title="复制所选记录的链接：种子复制磁力链，ED2K 记录复制 ED2K 链接">' + icon('copy') + '复制</button>' +
        (qbServers.length
          ? '<button class="btn btn-secondary btn-sm" type="button" id="historyPushQbBtn" title="把所选记录对应的种子推送到 qBittorrent 下载">' + icon('server') + '推送qb下载</button>'
          : '') +
        '<button class="btn btn-secondary btn-sm" type="button" id="historySelectAllBtn" title="全选或取消全选">' + icon('square') + '<span>全选</span></button>' +
        '<button class="btn btn-danger-ghost btn-sm" type="button" id="historyRemoveBtn" title="删除历史记录并清理对应的种子文件、磁力链与 ED2K 数据">' + icon('trash') + '<span>移除</span></button>' +
        '<button class="btn btn-secondary btn-sm" type="button" id="historyExportBtn" title="导出所选记录（未选择时导出全部）为 TXT">' + icon('download') + '导出TXT</button>' +
      '</div>',
      root => {
        const list = $('#historyModalList', root);
        const visibleItems = () => items.filter(item => item.type === activeTab);
        const renderList = () => {
          const entries = visibleItems();
          list.innerHTML = entries.length
            ? entries.map(historyItemHtml).join('')
            : '<div class="picker-empty">暂无' + (activeTab === 'ed2k' ? ' ED2K' : '种子') + '记录</div>';
        };
        renderList();
        const pick = (entries) => entries.filter(Boolean);
        const chosen = () => {
          const ids = selected.size ? Array.from(selected) : visibleItems().map(item => item.id);
          return pick(ids.map(id => cache.get(id)));
        };
        const resetRemove = () => {
          pendingRemove = false;
          const button = $('#historyRemoveBtn', root);
          if (button) button.querySelector('span').textContent = '移除';
        };

        $('#historyTabs', root).addEventListener('click', event => {
          const btn = event.target.closest('[data-history-tab]');
          if (!btn) return;
          const tab = btn.getAttribute('data-history-tab');
          if (tab === activeTab) return;
          activeTab = tab;
          selected.clear();
          resetRemove();
          root.querySelectorAll('[data-history-tab]').forEach(item => {
            const on = item.getAttribute('data-history-tab') === activeTab;
            item.classList.toggle('is-active', on);
            item.setAttribute('aria-selected', String(on));
          });
          setToggleButton($('#historySelectAllBtn', root), '全选', 'square');
          renderList();
        });

        list.addEventListener('click', event => {
          const button = event.target.closest('[data-history-info]');
          if (!button) return;
          const id = button.dataset.historyInfo;
          const panel = list.querySelector('[data-history-detail="' + id + '"]');
          if (!panel) return;
          if (panel.hidden) {
            if (!panel.innerHTML) panel.innerHTML = historyDetailHtml(cache.get(id) || {});
            panel.hidden = false;
            button.classList.add('is-open');
          } else {
            panel.hidden = true;
            button.classList.remove('is-open');
          }
        });

        list.addEventListener('change', event => {
          const box = event.target.closest('[data-history-check]');
          if (!box) return;
          if (box.checked) selected.add(box.dataset.historyCheck);
          else selected.delete(box.dataset.historyCheck);
          const boxes = Array.from(list.querySelectorAll('[data-history-check]'));
          const allChecked = boxes.length > 0 && boxes.every(item => item.checked);
          setToggleButton($('#historySelectAllBtn', root), allChecked ? '取消' : '全选', allChecked ? 'check-square' : 'square');
          resetRemove();
        });

        $('#historySelectAllBtn', root).addEventListener('click', () => {
          const boxes = Array.from(list.querySelectorAll('[data-history-check]'));
          const allChecked = boxes.length > 0 && boxes.every(box => box.checked);
          boxes.forEach(box => {
            box.checked = !allChecked;
            if (allChecked) selected.delete(box.dataset.historyCheck);
            else selected.add(box.dataset.historyCheck);
          });
          setToggleButton($('#historySelectAllBtn', root), allChecked ? '全选' : '取消', allChecked ? 'square' : 'check-square');
          resetRemove();
        });

        $('#historyExportBtn', root).addEventListener('click', () => {
          const entries = chosen();
          if (!entries.length) return;
          const lines = [];
          entries.forEach(item => {
            lines.push('# ' + (item.torrent_name || item.name || '未命名种子'));
            if (item.dir) lines.push('目录: ' + item.dir);
            if (item.info_hash) lines.push('Info Hash: ' + item.info_hash);
            if (item.magnet) lines.push('磁力链: ' + item.magnet);
            (item.ed2k_links || []).forEach(link => lines.push('ED2K: ' + link));
            lines.push('');
          });
          downloadText(lines.join('\r\n'), (activeTab === 'ed2k' ? 'ed2k' : 'torrent') + '-history-' + stamp() + '.txt');
          toast('已导出 ' + entries.length + ' 条历史记录', 'ok');
        });

        $('#historyRemoveBtn', root).addEventListener('click', async () => {
          const entries = chosen();
          if (!entries.length) {
            toast('请先勾选要移除的记录', 'warn');
            return;
          }
          if (!pendingRemove) {
            pendingRemove = true;
            const button = $('#historyRemoveBtn', root);
            button.querySelector('span').textContent = '确认移除 ' + entries.length + ' 条';
            toast('再次点击「确认移除」将删除记录、种子文件及关联的磁力链与 ED2K 数据', 'warn');
            return;
          }
          const button = $('#historyRemoveBtn', root);
          button.disabled = true;
          try {
            const result = await api('/api/history/delete', {
              method: 'POST',
              body: { ids: entries.map(item => item.id) }
            });
            entries.forEach(item => {
              cache.delete(item.id);
              selected.delete(item.id);
              const row = list.querySelector('[data-history-id="' + item.id + '"]');
              const detail = list.querySelector('[data-history-detail="' + item.id + '"]');
              if (row) row.remove();
              if (detail) detail.remove();
            });

            if (entries.some(item => item.id === state.torrentJobId)) {
              state.torrentJobId = '';
              state.torrentJobSig = '';
              state.lastJobStatus = '';
              localStorage.removeItem(LS.lastJob);
              savePrefs({ last_torrent_job: '' });
              renderTorrentJob();
            }
            toast('已移除 ' + (result.removed || entries.length) + ' 条历史记录', 'ok');
            resetRemove();
            if (!list.querySelector('[data-history-id]')) {
              closeModal();
              toast('历史记录已清空', 'info');
            }
          } catch (err) {
            toast('移除失败：' + err.message, 'error');
            button.disabled = false;
            resetRemove();
          }
        });

        const pushTarget = (needTorrent) => {
          const entries = chosen();
          if (entries.length !== 1) {
            toast('请勾选 1 条记录后再推送', 'warn');
            return null;
          }
          const item = entries[0];
          if (needTorrent && item.type === 'ed2k') {
            toast('ED2K 链接记录不支持推送到 qBittorrent，请选择种子记录', 'warn');
            return null;
          }
          if (!item.available) {
            toast('该记录对应的种子文件已丢失，无法推送', 'warn');
            return null;
          }
          return item;
        };

        $('#historyPush115Btn', root).addEventListener('click', () => {
          const item = pushTarget(false);
          if (!item) return;
          if (item.type === 'ed2k') {
            const link = (item.ed2k_links || [])[0] || '';
            if (!link) {
              toast('该记录缺少 ED2K 链接', 'warn');
              return;
            }
            open115ParsePush([{ label: item.name || 'ED2K', url: link }]);
            return;
          }
          open115Push({ id: item.id, result: {
            info_hash: item.info_hash,
            name: item.dir || item.name,
            trackers: item.trackers || []
          } });
        });

        const copyTargets = () => {
          const picked = chosen();
          if (picked.length) return picked;
          const opened = Array.from(list.querySelectorAll('[data-history-info].is-open'))
            .map(button => cache.get(button.dataset.historyInfo))
            .filter(Boolean);
          return opened.length === 1 ? opened : [];
        };

        $('#historyCopyBtn', root).addEventListener('click', () => {
          const items = copyTargets();
          if (!items.length) {
            toast('请先勾选要复制的记录', 'warn');
            return;
          }
          const magnets = [];
          const ed2kLinks = [];
          items.forEach(item => {
            if (item.type === 'ed2k') {
              (item.ed2k_links || []).filter(Boolean).forEach(link => ed2kLinks.push(link));
            } else if (item.magnet) {
              magnets.push(item.magnet);
            }
          });
          const lines = magnets.concat(ed2kLinks);
          if (!lines.length) {
            toast('所选记录没有可复制的磁力链或 ED2K 链接', 'warn');
            return;
          }
          const detail = [];
          if (magnets.length) detail.push(magnets.length + ' 条磁力链');
          if (ed2kLinks.length) detail.push(ed2kLinks.length + ' 条 ED2K');
          copyText(lines.join('\n'), '已复制 ' + detail.join('、'));
        });

        const qbBtn = $('#historyPushQbBtn', root);
        if (qbBtn) qbBtn.addEventListener('click', () => {
          const item = pushTarget(true);
          if (!item) return;
          const servers = qbServers;
          if (!servers.length) {
            toast('请先在「推送服务」中添加 qBittorrent 服务器', 'warn');
            openServices();
            return;
          }
          if (servers.length === 1) {
            openQbPush({ id: item.id, result: { file_name: item.torrent_name } }, servers[0]);
            return;
          }
          const holder = $('#historyQbPick', root);
          holder.hidden = false;
          holder.innerHTML = '<span class="history-qb-hint">选择 qBittorrent：</span>' +
            servers.map(server =>
              '<button class="btn btn-secondary btn-sm" type="button" data-history-qb="' + esc(server.id) + '">' + esc(server.name) + '</button>'
            ).join('');
          holder.onclick = event => {
            const button = event.target.closest('[data-history-qb]');
            if (!button) return;
            const server = servers.find(entry => entry.id === button.dataset.historyQb);
            if (server) openQbPush({ id: item.id, result: { file_name: item.torrent_name } }, server);
          };
        });
      },
      'history-modal'
    );
  }

  function openHelp() {
    openModal(
      '<div class="modal-head"><h2>快捷键与说明</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">在文件列表中可以使用键盘快速操作。</p>' +
      '<div class="kbd-list">' +
        '<div class="kbd-row"><span>全选 / 取消全选</span><span><kbd>Ctrl</kbd> + <kbd>A</kbd></span></div>' +
        '<div class="kbd-row"><span>删除选中文件</span><span><kbd>Delete</kbd></span></div>' +
        '<div class="kbd-row"><span>复制选中的链接（未选中时复制全部）</span><span><kbd>Ctrl</kbd> + <kbd>C</kbd></span></div>' +
        '<div class="kbd-row"><span>连续多选</span><span><kbd>Shift</kbd> + 点击</span></div>' +
        '<div class="kbd-row"><span>取消选择 / 关闭弹窗</span><span><kbd>Esc</kbd></span></div>' +
      '</div>' +
      '<div class="help-note">ED2K 分块为 9500 KiB，由文件内容决定。BT 种子只含 SHA-1 分块信息，需匹配已添加文件才能生成 ED2K 链接。</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" type="button" data-act="close" title="关闭提示">知道了</button></div>'
    );
  }

  function openLinkImport() {
    openModal(
      '<div class="modal-head"><h2>导入 ED2K 链接</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">粘贴含 ed2k:// 的任意文本，自动提取、去重并规范化。</p>' +
      '<textarea id="linkImportText" class="import-textarea" rows="7" spellcheck="false" title="粘贴 ED2K 链接或磁力链，支持多行" ' +
        'placeholder="ed2k://|file|example.mkv|734003200|0123456789ABCDEF0123456789ABCDEF|/"></textarea>' +
      '<div class="modal-preview" id="linkPreview" hidden></div>' +
      '<div class="modal-foot">' +
        '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
        '<button class="btn btn-secondary" type="button" id="parseLinksBtn" title="解析文本框中的链接">解析链接</button>' +
        '<button class="btn btn-primary" type="button" id="saveLinksBtn" disabled title="把识别到的链接加入列表">导入到列表</button>' +
      '</div>',
      root => {
        const textarea = root.querySelector('#linkImportText');
        const preview = root.querySelector('#linkPreview');
        const saveButton = root.querySelector('#saveLinksBtn');
        let parsed = [];

        root.querySelector('#parseLinksBtn').addEventListener('click', async () => {
          try {
            const result = await api('/api/ed2k/parse', { method: 'POST', body: { text: textarea.value } });
            parsed = Array.isArray(result.links) ? result.links : [];
            saveButton.disabled = parsed.length === 0;
            preview.hidden = false;
            if (!parsed.length) {
              preview.innerHTML = '<div class="preview-head">未识别到有效的 ED2K 链接</div>';
              return;
            }
            preview.innerHTML = '<div class="preview-head">识别到 ' + parsed.length + ' 条链接' +
              (parsed.length > 6 ? '（仅预览前 6 条）' : '') + '</div>' +
              parsed.slice(0, 6).map(item =>
                '<div class="preview-row"><span class="mini-name">' + esc(item.name) + '</span>' +
                '<span class="preview-size">' + fmtSize(item.size) + '</span></div>'
              ).join('');
          } catch (err) {
            toast(err.message, 'error');
          }
        });

        saveButton.addEventListener('click', () => {
          if (!parsed.length) return;
          addImported(parsed);
          closeModal();
          if (state.tab !== 'ed2k') switchTab('ed2k');
        });
      }
    );
  }


  function openServerBrowse(options) {
    const torrentMode = !!(options && options.mode === 'torrents');
    const module = options && options.module ? options.module : 'ed2k';
    const onPick = options && typeof options.onPick === 'function' ? options.onPick : null;
    const title = onPick ? '从服务器载入种子' : (torrentMode ? '从服务器批量解析种子' : '从服务器目录添加');
    openModal(
      '<div class="modal-head"><h2>' + title + '</h2>' +
        modalCloseButton() + '</div>' +
      '<p class="modal-desc">' + (onPick
        ? '选择服务器上的 .torrent 文件载入编辑器。可浏览：<code id="browseRootsText"></code>'
        : torrentMode
          ? '选择服务器上的 .torrent 文件，批量解析并匹配 ED2K。可浏览：<code id="browseRootsText"></code>'
          : '直接选择服务器上的文件或文件夹，按原文件算 ED2K，无需上传。勾选文件夹会加入整个目录。可浏览：<code id="browseRootsText"></code>') +
      '</p>' +
      '<div class="browse-bar">' +
        '<button class="mini-btn" id="browseUp" type="button" title="返回上一级目录">' + icon('up') + '上一级</button>' +
        '<div class="browse-path" id="browsePath"></div>' +
        '<button class="mini-btn" id="browseSelectAll" type="button" title="选中当前目录下的全部文件">全选当前</button>' +
      '</div>' +
      '<div class="browse-list" id="browseList"></div>' +
      '<div class="modal-foot browse-foot">' +
        '<span class="browse-summary" id="browseSummary">未选择文件</span>' +
        '<span class="browse-foot-actions">' +
          '<button class="btn btn-ghost" type="button" data-act="close" title="取消并关闭">取消</button>' +
          '<button class="btn btn-secondary" id="browseAddFolder" type="button" title="添加当前所在文件夹">添加当前文件夹</button>' +
          '<button class="btn btn-primary" id="browseAddSelected" type="button" disabled title="添加勾选的文件">添加选中</button>' +
        '</span>' +
      '</div>',
      root => {
        const listEl = root.querySelector('#browseList');
        const pathEl = root.querySelector('#browsePath');
        const upBtn = root.querySelector('#browseUp');
        const summaryEl = root.querySelector('#browseSummary');
        const addSelectedBtn = root.querySelector('#browseAddSelected');
        const addFolderBtn = root.querySelector('#browseAddFolder');
        const selectAllBtn = root.querySelector('#browseSelectAll');
        const rootsText = root.querySelector('#browseRootsText');
        if (torrentMode) {
          addFolderBtn.hidden = true;
          addSelectedBtn.textContent = onPick ? '载入选中' : '解析选中';
          addSelectedBtn.title = onPick ? '把勾选的 .torrent 载入编辑器' : '解析勾选的 .torrent 文件';
          selectAllBtn.title = '选中当前目录下的全部 .torrent 文件';
        }
        const selected = new Map();
        let current = null;
        let busy = false;

        function visibleFiles() {
          if (!current) return [];
          return torrentMode
            ? current.files.filter(file => /\.torrent$/i.test(file.name))
            : current.files;
        }

        function updateSummary() {
          let total = 0;
          let folders = 0;
          selected.forEach(item => {
            total += item.size || 0;
            if (item.folder) folders += 1;
          });
          summaryEl.textContent = selected.size
            ? (torrentMode ? '已选 ' + selected.size + ' 个种子' :
                '已选 ' + selected.size + ' 项' +
                (folders ? '（含 ' + folders + ' 个文件夹）' : '') +
                (total ? ' · ' + fmtSize(total) : ''))
            : (torrentMode ? '未选择种子文件' : '未选择文件或文件夹');
          addSelectedBtn.disabled = busy || selected.size === 0;
          addFolderBtn.disabled = busy || !current;
          selectAllBtn.disabled = busy || !current ||
            (visibleFiles().length === 0 && !torrentMode && current.dirs.length === 0);
        }

        function render() {
          pathEl.textContent = current.path;
          pathEl.title = current.path;
          if (rootsText) rootsText.textContent = current.roots.join('  ·  ');
          upBtn.disabled = busy || !current.parent;
          const files = visibleFiles();
          if (!current.dirs.length && !files.length) {
            listEl.innerHTML = '<div class="browse-empty">' +
              (torrentMode ? '此目录没有 .torrent 文件' : '此目录没有可读取的文件') + '</div>';
            return;
          }
          const dirRows = current.dirs.map(dir => {
            const active = selected.has(dir.path);
            return '<div class="browse-row is-dir' + (active ? ' is-selected' : '') + '" data-dir="' + esc(dir.path) + '" role="button" tabindex="0" title="点击进入该文件夹，勾选左侧可整目录添加">' +
              (torrentMode ? '<span class="browse-check is-hidden"></span>'
                : '<span class="browse-check" data-dir-check="' + esc(dir.path) + '" role="checkbox" aria-checked="' + (active ? 'true' : 'false') + '" title="选中整个文件夹">' + icon('check') + '</span>') +
              '<span class="browse-icon">' + icon('folder') + '</span>' +
              '<span class="browse-name">' + esc(dir.name) + '</span>' +
              '<span class="browse-arrow">›</span>' +
            '</div>';
          }).join('');
          const fileRows = files.map(file => {
            const active = selected.has(file.path);
            return '<div class="browse-row is-file' + (active ? ' is-selected' : '') + '" data-file="' + esc(file.path) + '" role="button" tabindex="0" title="点击勾选该文件">' +
              '<span class="browse-check">' + icon('check') + '</span>' +
              '<span class="browse-icon">' + icon(torrentMode ? 'magnet' : 'file') + '</span>' +
              '<span class="browse-name">' + esc(file.name) + '</span>' +
              '<span class="browse-size">' + fmtSize(file.size) + '</span>' +
            '</div>';
          }).join('');
          listEl.innerHTML = dirRows + fileRows;
        }

        async function load(path) {
          busy = true;
          updateSummary();
          listEl.innerHTML = '<div class="browse-empty">正在读取…</div>';
          try {
            const data = await api('/api/browse' + (path ? '?path=' + encodeURIComponent(path) : ''));
            current = data;
            saveJSON(LS.browseDir, data.path || '');
            savePrefs({ browse_dir: data.path || '' });
            render();
          } catch (err) {
            if (path) {
              busy = false;
              updateSummary();
              return load('');
            }
            listEl.innerHTML = '<div class="browse-empty">' + esc(err.message) + '</div>';
          } finally {
            busy = false;
            updateSummary();
            if (current) upBtn.disabled = !current.parent;
          }
        }

        async function parsePaths(paths) {
          busy = true;
          updateSummary();
          addSelectedBtn.textContent = '正在解析…';
          const files = [];
          for (const path of paths) {
            try {
              const res = await fetch('/api/torrent/raw?path=' + encodeURIComponent(path));
              if (!res.ok) continue;
              const buffer = await res.arrayBuffer();
              const name = String(path).split(/[\\/]/).pop() || 'torrent.torrent';
              files.push(new File([buffer], name, { type: 'application/x-bittorrent' }));
            } catch (err) {

            }
          }
          busy = false;
          addSelectedBtn.textContent = onPick ? '载入选中' : '解析选中';
          updateSummary();
          if (!files.length) {
            toast('没有可解析的 .torrent 文件', 'warn');
            return;
          }
          closeModal();
          if (onPick) {
            await onPick(files);
            return;
          }
          await parseTorrentFiles(files);
        }

        async function addPaths(paths, label) {
          if (!paths.length || busy) return;
          if (torrentMode) {
            await parsePaths(paths);
            return;
          }
          busy = true;
          updateSummary();
          addSelectedBtn.textContent = '正在添加…';
          try {
            const result = await api('/api/add-path', { method: 'POST', body: { paths: paths, module: module } });
            const added = Number(result.added) || 0;
            const skipped = Number(result.skipped) || 0;
            if (result.truncated) {
              toast('文件数量过多，仅添加了前 ' + added + ' 个文件', 'warn');
            } else if (added > 0) {
              toast(label + '：已添加 ' + added + ' 个文件' + (skipped ? '，跳过 ' + skipped + ' 个' : ''), 'ok');
            } else {
              toast(skipped ? '这些文件已在列表中或无法读取' : '没有可添加的文件', 'warn');
            }
            if (added > 0) {
              closeModal();
              await refresh();
            }
          } catch (err) {
            toast(err.message, 'error');
          } finally {
            busy = false;
            addSelectedBtn.textContent = '添加选中';
            updateSummary();
          }
        }

        listEl.addEventListener('click', event => {
          const dirRow = event.target.closest('[data-dir]');
          if (dirRow) {
            if (event.target.closest('.browse-check')) {
              event.preventDefault();
              const path = dirRow.getAttribute('data-dir');
              if (selected.has(path)) selected.delete(path);
              else selected.set(path, { size: 0, folder: true });
              const active = selected.has(path);
              dirRow.classList.toggle('is-selected', active);
              const check = dirRow.querySelector('.browse-check');
              if (check) check.setAttribute('aria-checked', active ? 'true' : 'false');
              updateSummary();
              return;
            }
            load(dirRow.getAttribute('data-dir'));
            return;
          }
          const fileRow = event.target.closest('[data-file]');
          if (!fileRow) return;
          const path = fileRow.getAttribute('data-file');
          if (selected.has(path)) {
            selected.delete(path);
          } else {
            const file = current.files.find(item => item.path === path);
            selected.set(path, { size: file ? file.size : 0, folder: false });
          }
          fileRow.classList.toggle('is-selected', selected.has(path));
          updateSummary();
        });

        listEl.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          const dirRow = event.target.closest('[data-dir]');
          if (dirRow) {
            event.preventDefault();
            load(dirRow.getAttribute('data-dir'));
            return;
          }
          const fileRow = event.target.closest('[data-file]');
          if (!fileRow) return;
          event.preventDefault();
          fileRow.click();
        });

        upBtn.addEventListener('click', () => {
          if (current && current.parent) load(current.parent);
        });

        selectAllBtn.addEventListener('click', () => {
          if (!current) return;
          const files = visibleFiles();
          const allSelected = files.length > 0 && files.every(file => selected.has(file.path));
          files.forEach(file => {
            if (allSelected) selected.delete(file.path);
            else selected.set(file.path, { size: file.size, folder: false });
          });
          if (!torrentMode) {
            current.dirs.forEach(dir => {
              if (allSelected) selected.delete(dir.path);
              else selected.set(dir.path, { size: 0, folder: true });
            });
          }
          render();
          updateSummary();
        });

        addSelectedBtn.addEventListener('click', () => {
          addPaths(Array.from(selected.keys()), '添加选中');
        });

        addFolderBtn.addEventListener('click', () => {
          if (current) addPaths([current.path], '添加文件夹');
        });

        const lastDir = loadJSON(LS.browseDir, '');
        load(typeof lastDir === 'string' ? lastDir : '');
        updateSummary();
      }
    );
  }

  async function logout() {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (err) {

    }
    location.href = '/login';
  }


  function initMarquee() {
    const list = $('#fileList');
    let start = null;
    let box = null;
    let base = null;

    list.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' || event.button !== 0) return;
      if (event.target.closest('button, input, label, a, code')) return;
      start = { x: event.clientX, y: event.clientY };
      base = (event.ctrlKey || event.metaKey || event.shiftKey)
        ? new Set(state.selected)
        : new Set();
    });

    list.addEventListener('pointermove', event => {
      if (!start) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (!box && Math.hypot(dx, dy) < 6) return;
      if (!box) {
        box = document.createElement('div');
        box.className = 'marquee-box';
        document.body.appendChild(box);
        list.classList.add('is-marquee');
        try { list.setPointerCapture(event.pointerId); } catch (err) { }
      }
      const left = Math.min(start.x, event.clientX);
      const top = Math.min(start.y, event.clientY);
      const width = Math.abs(dx);
      const height = Math.abs(dy);
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = width + 'px';
      box.style.height = height + 'px';

      const right = left + width;
      const bottom = top + height;
      const next = new Set(base);
      list.querySelectorAll('.file-row[data-id]').forEach(row => {
        const rect = row.getBoundingClientRect();
        if (rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top) {
          next.add(row.dataset.id);
        }
      });
      const changed = next.size !== state.selected.size ||
        Array.from(next).some(id => !state.selected.has(id));
      if (changed) {
        state.selected = next;
        renderFileList();
        updateSelectionUI();
      }
    });

    function finish(event) {
      if (!start) return;
      start = null;
      base = null;
      if (box) {
        box.remove();
        box = null;
      }
      list.classList.remove('is-marquee');
      try { list.releasePointerCapture(event.pointerId); } catch (err) { }
    }

    list.addEventListener('pointerup', finish);
    list.addEventListener('pointercancel', finish);
  }


  function initKeyboard() {
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (modalOpen()) {
          closeModal();
          event.preventDefault();
        } else if (state.selected.size) {
          clearSelection();
        }
        return;
      }
      if (modalOpen()) return;

      const active = document.activeElement;
      const controlType = active && active.tagName === 'INPUT' ? String(active.type || '').toLowerCase() : '';
      const typing = !!active && (
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable ||
        (active.tagName === 'INPUT' && ['checkbox', 'radio', 'button', 'submit', 'file'].indexOf(controlType) < 0)
      );
      if (typing) return;

      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        selectAllFiles();
        return;
      }
      if (mod && event.key.toLowerCase() === 'c') {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.toString()) return;
        const links = state.selected.size
          ? collectLinks({ selectedOnly: true })
          : collectLinks({ includeImported: true });
        if (links.length) {
          event.preventDefault();
          copyText(links.join('\r\n'), '已复制 ' + links.length + ' 条链接');
        }
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && state.selected.size) {
        event.preventDefault();
        deleteFiles(Array.from(state.selected));
      }
    });
  }


  function bindEvents() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) schedulePoll(0);
    });
    $$('.seg-btn').forEach(button => {
      button.addEventListener('click', () => {
        if (state.enabledTabs.indexOf(button.dataset.tab) >= 0) switchTab(button.dataset.tab);
      });
    });

    $('#helpBtn').addEventListener('click', openHelp);
    $('#servicesBtn').addEventListener('click', openServices);
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#push115LinksBtn').addEventListener('click', push115Links);
    $('#oneClickPublishBtn').addEventListener('click', openOneClickPublish);
    $('#themeBtn').addEventListener('click', cycleTheme);
    $('#importLinkBtn').addEventListener('click', openLinkImport);
    $('#browseServerBtn').addEventListener('click', openServerBrowse);
    $('#logoutBtn').addEventListener('click', logout);

    const fileInput = $('#fileInput');
    const folderInput = $('#folderInput');

    $('#addFilesBtn').addEventListener('click', () => fileInput.click());
    $('#addFolderBtn').addEventListener('click', () => folderInput.click());

    [['#historyList', 'ed2k'], ['#makeHistoryList', 'make']].forEach(([selector, module]) => {
      const list = $(selector);
      if (!list) return;
      list.addEventListener('click', event => {
        const button = event.target.closest('[data-history-add]');
        if (!button) return;
        const ids = String(button.dataset.historyAdd || '').split(',').filter(Boolean);
        promoteHistory(ids, module);
      });
    });
    $('#historyAddAllBtn').addEventListener('click', () => {
      const ids = [];
      historyGroups('ed2k').forEach(group => ids.push.apply(ids, group.files));
      promoteHistory(ids, 'ed2k');
    });
    $('#makeHistoryAddAllBtn').addEventListener('click', () => {
      const ids = [];
      historyGroups('make').forEach(group => ids.push.apply(ids, group.files));
      promoteHistory(ids, 'make');
    });
    $('#makeAddFilesBtn').addEventListener('click', () => {
      state.torrentTouched = false;
      fileInput.click();
    });
    $('#makeAddFolderBtn').addEventListener('click', () => {
      state.torrentTouched = false;
      folderInput.click();
    });

    fileInput.addEventListener('change', event => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (!files.length) return;
      if (state.tab === 'parse') {
        const torrents = files.filter(file => /\.torrent$/i.test(file.name));
        const others = files.filter(file => !/\.torrent$/i.test(file.name));
        if (torrents.length) {
          if (others.length) {
            addItems(others.map(file => ({ file: file, relPath: file.name })), 'parse');
          }
          parseTorrentFiles(torrents);
          return;
        }
      }
      addItems(files.map(file => ({ file: file, relPath: file.name })));
    });

    folderInput.addEventListener('change', event => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (files.length) {
        addItems(files.map(file => ({
          file: file,
          relPath: file.webkitRelativePath || file.name
        })));
      }
    });

    $('#parseFolderInput').addEventListener('change', event => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (!files.length) return;
      const torrents = files.filter(file => /\.torrent$/i.test(file.name));
      if (torrents.length) {
        parseTorrentFiles(torrents);
      } else {
        toast('该文件夹内未找到 .torrent 文件', 'info');
      }
    });

    $('#parseFileInput').addEventListener('change', event => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (!files.length) return;
      const torrents = files.filter(file => /\.torrent$/i.test(file.name));
      if (torrents.length) parseTorrentFiles(torrents);
      if (torrents.length !== files.length) toast('只支持 .torrent 种子文件', 'warn');
    });

    $('#selectAll').addEventListener('click', event => {
      event.preventDefault();
      const all = moduleFiles('ed2k');
      const allSelected = all.length > 0 && state.selected.size === all.length;
      if (allSelected) state.selected.clear();
      else all.forEach(file => state.selected.add(file.id));
      state.anchorId = null;
      renderFileList();
      updateSelectionUI();
    });

    $('#uploadPauseBtn').addEventListener('click', toggleUploadPause);
    $('#uploadCancelBtn').addEventListener('click', cancelUploads);

    $('#copyAllBtn').addEventListener('click', copyAllLinks);
    $('#exportAllBtn').addEventListener('click', exportAllLinks);
    $('#rehashBtn').addEventListener('click', rehashFiles);
    $('#deleteSelectedBtn').addEventListener('click', () => {
      const ids = state.selected.size
        ? Array.from(state.selected)
        : moduleFiles('ed2k').map(file => file.id);
      if (!ids.length) {
        toast('列表已经是空的', 'warn');
        return;
      }
      deleteFiles(ids);
    });
    $('#ed2kSelectionActions').addEventListener('click', event => {
      const setup = event.target.closest('[data-qb-setup]');
      if (setup) {
        openServices();
        return;
      }
      const push = event.target.closest('[data-qb-push]');
      if (push) pushEd2kToQb(push.dataset.qbPush);
    });

    $('#copyImportedBtn').addEventListener('click', copyImported);
    $('#exportImportedBtn').addEventListener('click', exportImported);
    $('#clearImportedBtn').addEventListener('click', clearImported);

    $('#importedList').addEventListener('click', event => {
      const copyButton = event.target.closest('[data-import-copy]');
      if (copyButton) {
        const item = state.imported[Number(copyButton.dataset.importCopy)];
        if (item) copyText(item.link);
        return;
      }
      const removeButton = event.target.closest('[data-import-remove]');
      if (removeButton) {
        const index = Number(removeButton.dataset.importRemove);
        if (index >= 0 && index < state.imported.length) {
          state.imported.splice(index, 1);
          saveJSON(LS.imported, state.imported);
          savePrefs({ imported: state.imported });
          state.lastImportedSig = '';
          renderImported();
          updateSelectionUI();
          toast('已移除该链接', 'ok');
        }
      }
    });

    $('#fileList').addEventListener('click', event => {
      const folderRow = event.target.closest('.folder-row');
      if (folderRow) {
        const path = folderRow.dataset.folder;
        if (!path) return;
        const actionEl = event.target.closest('[data-act]');
        if (actionEl) {
          const action = actionEl.dataset.act;
          if (action === 'toggle') {
            event.preventDefault();
            if (state.collapsed.has(path)) state.collapsed.delete(path);
            else state.collapsed.add(path);
            renderFileList();
            return;
          }
          if (action === 'copy-folder') {
            event.preventDefault();
            copyFolderLinks(path);
            return;
          }
          if (action === 'export-folder') {
            event.preventDefault();
            exportFolderLinks(path);
            return;
          }
        }
        if (event.target.closest('.checkbox') || event.target.closest('input[type="checkbox"]')) {
          event.preventDefault();
          const files = filesUnderFolder(path);
          const all = files.length > 0 && files.every(file => state.selected.has(file.id));
          toggleFolderSelected(path, !all);
          return;
        }
        if (!event.target.closest('button, a')) {
          if (state.collapsed.has(path)) state.collapsed.delete(path);
          else state.collapsed.add(path);
          renderFileList();
        }
        return;
      }

      const row = event.target.closest('.file-row');
      if (!row) return;
      const id = row.dataset.id;
      if (!id) return;
      const actionEl = event.target.closest('[data-act]');
      if (actionEl) {
        const action = actionEl.dataset.act;
        if (action === 'copy') {
          const file = findFile(id);
          if (file && file.ed2k && file.ed2k.link) copyText(file.ed2k.link);
          return;
        }
        if (action === 'delete') {
          deleteFiles([id]);
          return;
        }
        if (action === 'retry') {
          retryUpload(id);
          return;
        }
      }
      const checkbox = event.target.closest('input[type="checkbox"]');
      if (checkbox) {
        event.preventDefault();
        const next = !state.selected.has(id);
        if (event.shiftKey) rangeSelect(id, next);
        else setSelected(id, next);
        return;
      }
      if (!event.target.closest('button, a, label, input')) {
        if (event.shiftKey) rangeSelect(id, true);
        else setSelected(id, !state.selected.has(id));
      }
    });

    $('#makeBrowseBtn').addEventListener('click', () => openServerBrowse({ module: 'make' }));
    $('#makeHistoryBtn').addEventListener('click', () => openTorrentHistory('torrent'));
    $('#ed2kHistoryBtn').addEventListener('click', () => openTorrentHistory('ed2k'));
    $('#parseBrowseBtn').addEventListener('click', () => openServerBrowse({ mode: 'torrents' }));
    $('#parseAddFolderBtn').addEventListener('click', () => $('#parseFolderInput').click());
    $('#parseAddFilesBtn').addEventListener('click', () => $('#parseFileInput').click());

    $('#editPickBtn').addEventListener('click', () => $('#editInput').click());
    $('#editBrowseBtn').addEventListener('click', () => openServerBrowse({
      mode: 'torrents',
      onPick: files => loadEditorFiles(files)
    }));
    $('#editInput').addEventListener('change', event => {
      const files = Array.from(event.target.files || []);
      event.target.value = '';
      if (files.length) loadEditorFiles(files);
    });
    $('#editSelectAll').addEventListener('click', () => {
      if (state.editorSelected.size) state.editorSelected.clear();
      else state.editorTorrents.forEach(entry => state.editorSelected.add(entry.key));
      renderEditor();
    });
    $('#editSelectNone').addEventListener('click', () => {
      state.editorSelected.clear();
      renderEditor();
    });
    $('#editRemoveBtn').addEventListener('click', () => {
      if (!state.editorTorrents.length) {
        toast('列表已经是空的', 'warn');
        return;
      }
      if (state.editorSelected.size) {
        const removed = state.editorSelected.size;
        state.editorTorrents = state.editorTorrents.filter(entry => !state.editorSelected.has(entry.key));
        state.editorSelected.clear();
        toast('已移除 ' + removed + ' 个种子', 'ok');
      } else {
        state.editorTorrents = [];
        state.editorSelected.clear();
        toast('已清空已载入列表', 'ok');
      }
      state.editorEntryKey = '';
      state.editorTreeSelected = null;
      state.editorRawKey = '';
      state.editorTab = 'summary';
      renderEditor();
    });
    $$('.edit-tab').forEach(button => {
      button.addEventListener('click', () => {
        if (button.disabled) return;
        switchEditorTab(button.dataset.editTab);
      });
    });
    $('#editFilesBody').addEventListener('change', event => {
      const input = event.target.closest('[data-edit-path]');
      if (!input) return;
      const entry = editorEntry();
      if (!entry) return;
      const index = Number(input.dataset.editPath);
      const files = Array.isArray(entry.info.files) ? entry.info.files : [];
      if (!files[index]) return;
      const value = input.value.trim().replace(/\\/g, '/');
      if (!value) {
        input.value = files[index].path || '';
        toast('文件路径不能为空', 'warn');
        return;
      }
      files[index].path = value;
      toast('文件路径已修改，点击保存后生效', 'info');
    });
    $('#editRootName').addEventListener('input', () => {
      const entry = editorEntry();
      if (!entry) return;
      entry.info.name = $('#editRootName').value;
      $('#editName').value = entry.info.name;
    });
    $('#editRawText').addEventListener('input', () => {
      state.editorRawDirty = true;
      updateRawGutter();
    });
    $('#editRawText').addEventListener('scroll', () => {
      const textarea = $('#editRawText');
      const gutter = $('#editRawGutter');
      if (textarea && gutter) gutter.scrollTop = textarea.scrollTop;
    });
    $('#editTreeAdd').addEventListener('click', () => {
      const entry = editorEntry();
      if (!entry) return;
      const path = state.editorTreeSelected || [];
      const node = treeNodeAt(entry, path);
      if (Array.isArray(node)) {
        node.push('');
        state.editorTreeExpanded.add(treePathKey(path));
        renderEditorTree();
        return;
      }
      if (node && typeof node === 'object' && treeNodeType(node) === 'dict') {
        const key = String((window.prompt('新键名称') || '')).trim();
        if (!key) return;
        if (Object.prototype.hasOwnProperty.call(node, key)) {
          toast('该键名已存在', 'warn');
          return;
        }
        node[key] = '';
        state.editorTreeExpanded.add(treePathKey(path));
        renderEditorTree();
        return;
      }
      toast('请先选中一个字典或列表节点', 'warn');
    });
    $('#editTreeDelete').addEventListener('click', () => {
      const entry = editorEntry();
      const path = state.editorTreeSelected;
      if (!entry || !path || !path.length) {
        toast('请先选中要删除的节点（根节点不可删除）', 'warn');
        return;
      }
      const parent = treeNodeAt(entry, path.slice(0, -1));
      const key = path[path.length - 1];
      if (Array.isArray(parent)) parent.splice(key, 1);
      else if (parent && typeof parent === 'object') delete parent[key];
      state.editorTreeSelected = null;
      renderEditorTree();
    });
    $('#editTree').addEventListener('click', event => {
      const entry = editorEntry();
      if (!entry) return;
      const del = event.target.closest('[data-tree-del]');
      if (del) {
        const row = state.editorTreeRows[Number(del.dataset.treeDel)];
        if (!row || !row.path.length) return;
        const parent = treeNodeAt(entry, row.path.slice(0, -1));
        const key = row.path[row.path.length - 1];
        if (Array.isArray(parent)) parent.splice(key, 1);
        else if (parent && typeof parent === 'object') delete parent[key];
        state.editorTreeSelected = null;
        renderEditorTree();
        return;
      }
      const toggle = event.target.closest('[data-tree-toggle]');
      if (toggle) {
        const row = state.editorTreeRows[Number(toggle.dataset.treeToggle)];
        if (!row) return;
        const key = treePathKey(row.path);
        if (state.editorTreeExpanded.has(key)) state.editorTreeExpanded.delete(key);
        else state.editorTreeExpanded.add(key);
        renderEditorTree();
        return;
      }
      if (event.target.closest('input, button')) return;
      const rowEl = event.target.closest('[data-tree-row]');
      if (!rowEl) return;
      const row = state.editorTreeRows[Number(rowEl.dataset.treeRow)];
      if (!row) return;
      state.editorTreeSelected = row.path;
      renderEditorTree();
    });
    $('#editTree').addEventListener('change', event => {
      const entry = editorEntry();
      if (!entry) return;
      const keyInput = event.target.closest('[data-tree-key]');
      if (keyInput) {
        const row = state.editorTreeRows[Number(keyInput.dataset.treeKey)];
        if (!row) return;
        const newKey = keyInput.value.trim();
        const parent = treeNodeAt(entry, row.path.slice(0, -1));
        if (!newKey || !parent || Array.isArray(parent)) {
          keyInput.value = row.key;
          return;
        }
        if (Object.prototype.hasOwnProperty.call(parent, newKey)) {
          toast('该键名已存在', 'warn');
          keyInput.value = row.key;
          return;
        }
        const entries = Object.keys(parent).map(key => [key, parent[key]]);
        Object.keys(parent).forEach(key => delete parent[key]);
        entries.forEach(pair => {
          parent[pair[0] === String(row.key) ? newKey : pair[0]] = pair[1];
        });
        const nextPath = row.path.slice(0, -1).concat(newKey);
        const oldPrefix = treePathKey(row.path);
        const remapped = new Set();
        state.editorTreeExpanded.forEach(saved => {
          const parts = JSON.parse(saved);
          if (parts.length >= row.path.length && treePathKey(parts.slice(0, row.path.length)) === oldPrefix) {
            remapped.add(treePathKey(nextPath.concat(parts.slice(row.path.length))));
          } else {
            remapped.add(saved);
          }
        });
        state.editorTreeExpanded = remapped;
        state.editorTreeSelected = nextPath;
        renderEditorTree();
        return;
      }
      const valueInput = event.target.closest('[data-tree-value]');
      if (!valueInput) return;
      const row = state.editorTreeRows[Number(valueInput.dataset.treeValue)];
      if (!row) return;
      const parent = treeNodeAt(entry, row.path.slice(0, -1));
      const key = row.path[row.path.length - 1];
      if (!parent) return;
      if (row.type === 'int') {
        const number = Number(valueInput.value);
        if (!Number.isInteger(number)) {
          toast('整数格式无效', 'warn');
          valueInput.value = String(parent[key]);
          return;
        }
        parent[key] = number;
      } else {
        parent[key] = valueInput.value;
      }
      renderEditorTree();
    });
    $('#editTrackers').addEventListener('input', updateEditTrackerCount);
    $('#editSaveBtn').addEventListener('click', saveEditedTorrents);
    $('#editList').addEventListener('click', event => {
      const removeBtn = event.target.closest('[data-edit-remove]');
      if (removeBtn) {
        const key = removeBtn.dataset.editRemove;
        const index = state.editorTorrents.findIndex(entry => entry.key === key);
        if (index >= 0) state.editorTorrents.splice(index, 1);
        state.editorSelected.delete(key);
        renderEditor();
        return;
      }
      const row = event.target.closest('[data-edit-key]');
      if (!row) return;
      const key = row.dataset.editKey;
      if (state.editorSelected.has(key)) state.editorSelected.delete(key);
      else state.editorSelected.add(key);
      renderEditor();
    });

    $('#torrentPicker').addEventListener('click', event => {
      const folderRow = event.target.closest('.picker-row[data-folder]');
      if (folderRow) {
        const path = folderRow.dataset.folder;
        if (event.target.closest('[data-act="toggle-folder"]')) {
          event.preventDefault();
          toggleTorrentFolder(path);
          return;
        }
        if (event.target.closest('.checkbox') || event.target.closest('input')) {
          event.preventDefault();
          toggleTorrentFolderSelected(path);
          return;
        }
        toggleTorrentFolder(path);
        return;
      }
      if (event.target.closest('.checkbox') || event.target.closest('input')) return;
      const row = event.target.closest('.picker-row');
      if (!row) return;
      const id = row.dataset.id;
      if (!id) return;
      state.torrentTouched = true;
      if (state.torrentSelected.has(id)) state.torrentSelected.delete(id);
      else state.torrentSelected.add(id);
      state.pickerSig = '';
      renderTorrentPicker();
    });

    $('#torrentPicker').addEventListener('change', event => {
      const folderCheckbox = event.target.closest('input[data-folder-pick]');
      if (folderCheckbox) {
        toggleTorrentFolderSelected(folderCheckbox.dataset.folderPick);
        return;
      }
      const checkbox = event.target.closest('input[data-pick]');
      if (!checkbox) return;
      state.torrentTouched = true;
      const id = checkbox.dataset.pick;
      if (checkbox.checked) state.torrentSelected.add(id);
      else state.torrentSelected.delete(id);
      state.pickerSig = '';
      renderTorrentPicker();
    });

    $('#torrentSelectAll').addEventListener('click', () => {
      state.torrentTouched = true;
      const complete = moduleFiles('make').filter(file => file.complete);
      const anySelected = complete.some(file => state.torrentSelected.has(file.id));
      if (anySelected) state.torrentSelected.clear();
      else complete.forEach(file => state.torrentSelected.add(file.id));
      state.pickerSig = '';
      renderTorrentPicker();
    });

    $('#torrentRemoveBtn').addEventListener('click', async () => {
      const list = moduleFiles('make');
      if (!list.length) {
        toast('列表已经是空的', 'warn');
        return;
      }
      const ids = state.torrentSelected.size
        ? Array.from(state.torrentSelected)
        : list.map(file => file.id);
      await deleteFiles(ids);
      state.torrentTouched = false;
      state.pickerSig = '';
      renderTorrentPicker();
    });

    $('#generateTorrentBtn').addEventListener('click', generateTorrent);
    $('#fetchTrackersBtn').addEventListener('click', () => openTrackerConfig());

    $('#parseBarCopy').addEventListener('click', () => {
      const links = parseSelectedLinks();
      if (!links.length) {
        toast('请先选择要复制的链接', 'warn');
        return;
      }
      copyText(links.join('\r\n'), '已复制 ' + links.length + ' 条链接');
    });
    $('#parseBarExport').addEventListener('click', () => {
      const links = parseSelectedLinks();
      if (!links.length) return;
      downloadText(links.join('\r\n') + '\r\n', 'ed2k-from-torrent-' + stamp() + '.txt');
      toast('已导出 ' + links.length + ' 条链接', 'ok');
    });
    $('#parseBarPush115').addEventListener('click', () => {
      const available = parsePushableItems();
      const picked = available.filter(item => state.parseSelected.has(item.key));
      open115ParsePush(picked.length ? picked : available);
    });

    ['#torrentTrackers', '#torrentPiece', '#torrentPrivate', '#torrentEmbedEd2k'].forEach(selector => {
      $(selector).addEventListener('change', saveTorrentOptions);
      $(selector).addEventListener('change', scheduleEstimate);
    });
    $('#torrentTrackers').addEventListener('input', saveTorrentOptions);
    ['#torrentTrackers', '#torrentName', '#torrentComment'].forEach(selector => {
      $(selector).addEventListener('input', scheduleEstimate);
    });
    $('#torrentName').addEventListener('input', event => {
      if (state.torrentNameAuto && event.target.value.trim() !== state.torrentNameAuto) {
        state.torrentNameAuto = '';
      }
    });


    (function initPieceSelect() {
      const wrap = $('#torrentPieceMenu');
      if (!wrap) return;
      const trigger = $('#torrentPieceBtn', wrap);
      const pop = $('#torrentPiecePop', wrap);

      document.body.appendChild(pop);
      const position = () => {
        const rect = trigger.getBoundingClientRect();
        const gap = 6;
        const below = window.innerHeight - rect.bottom - gap - 12;
        const above = rect.top - gap - 12;
        const openUp = below < 160 && above > below;
        const height = Math.max(120, Math.min(264, openUp ? above : below));
        pop.style.left = Math.round(rect.left) + 'px';
        pop.style.width = Math.round(rect.width) + 'px';
        pop.style.maxHeight = Math.round(height) + 'px';
        if (openUp) {
          pop.style.top = 'auto';
          pop.style.bottom = Math.round(window.innerHeight - rect.top + gap) + 'px';
        } else {
          pop.style.bottom = 'auto';
          pop.style.top = Math.round(rect.bottom + gap) + 'px';
        }
      };
      const close = () => {
        if (pop.hidden) return;
        pop.hidden = true;
        wrap.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
      };
      const open = () => {
        position();
        pop.hidden = false;
        wrap.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        const active = $('.select-option.is-active', pop) || $('.select-option', pop);
        if (active) active.scrollIntoView({ block: 'nearest' });
      };
      trigger.addEventListener('click', () => {
        if (pop.hidden) open();
        else close();
      });
      pop.addEventListener('click', event => {
        const option = event.target.closest('.select-option');
        if (!option) return;
        setPieceSize(Number(option.dataset.value));
        $('#torrentPiece').dispatchEvent(new Event('change', { bubbles: true }));
        close();
        trigger.focus();
      });
      document.addEventListener('click', event => {
        if (wrap.contains(event.target) || pop.contains(event.target)) return;
        close();
      });
      window.addEventListener('resize', () => { if (!pop.hidden) position(); });
      window.addEventListener('scroll', () => { if (!pop.hidden) position(); }, true);
      wrap.addEventListener('keydown', handlePieceKey);
      pop.addEventListener('keydown', handlePieceKey);
      function handlePieceKey(event) {
        if (event.key === 'Escape') {
          close();
          trigger.focus();
          return;
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (pop.hidden) {
          open();
          return;
        }
        const options = $$('.select-option', pop);
        const current = options.indexOf(document.activeElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = current < 0 ? (step > 0 ? 0 : options.length - 1) : current + step;
        if (options[next]) options[next].focus();
      }
    })();
    $('#torrentPrivate').addEventListener('change', () => {
      if (!$('#torrentPrivate').checked) maybeAutoLoadTrackers();
    });
    $('#torrentEmbedEd2k').addEventListener('change', () => {
      updateTorrentButtons();
    });

    $('#torrentImportResult').addEventListener('click', event => {
      const parseCopy = event.target.closest('[data-parse-copy]');
      if (parseCopy) {
        const item = buildParseItems().find(entry => entry.key === parseCopy.dataset.parseCopy);
        if (item && item.link) copyText(item.link);
        return;
      }
      const parseRow = event.target.closest('.picker-row[data-parse-key]');
      if (parseRow && !event.target.closest('button, label, input')) {
        const key = parseRow.dataset.parseKey;
        const item = buildParseItems().find(entry => entry.key === key);
        if (!item || !item.link) return;
        const picked = !state.parseSelected.has(key);
        if (picked) state.parseSelected.add(key);
        else state.parseSelected.delete(key);
        parseRow.classList.toggle('is-selected', picked);
        const label = parseRow.querySelector('.checkbox');
        if (label) label.classList.toggle('is-checked', picked);
        const box = parseRow.querySelector('.parse-check');
        if (box) box.checked = picked;
        updateParsePushUI();
        return;
      }
      const copyButton = event.target.closest('[data-copy-idx]');
      if (copyButton) {
        const index = Number(copyButton.dataset.copyIdx);
        const item = state.torrentImport && state.torrentImport.matched_files[index];
        if (item) {
          const link = getFileLink(item.file_id);
          if (link) copyText(link);
          else toast('该文件尚未生成链接', 'warn');
        }
        return;
      }
      const embeddedButton = event.target.closest('[data-embedded-idx]');
      if (embeddedButton) {
        const index = Number(embeddedButton.dataset.embeddedIdx);
        const items = state.torrentImport && state.torrentImport.embedded_links;
        const item = Array.isArray(items) ? items[index] : null;
        if (item && item.link) copyText(item.link);
        return;
      }
      const actionButton = event.target.closest('[data-action]');
      if (!actionButton) return;
      const action = actionButton.dataset.action;
      if (action === 'hash') {
        hashMatchedFiles();
        return;
      }
      if (action === 'push-qb') {
        const server = ((state.integrations && state.integrations.qb_servers) || [])
          .find(item => item.id === actionButton.dataset.server);
        if (!server) {
          toast('该 qBittorrent 服务器已不存在，请重新打开「推送服务」保存后再试', 'warn');
          return;
        }
        openParseQbPush(server);
        return;
      }
      if (action === 'parse-all' || action === 'parse-none') {
        state.parseSelected = action === 'parse-all'
          ? new Set(parsePushableItems().map(item => item.key))
          : new Set();
        renderTorrentImport(true);
        updateSelectionUI();
        return;
      }
      if (action === 'magnet') {
        const index = Number(actionButton.dataset.magnet || 0);
        const entry = currentImports()[index];
        if (entry) copyText(magnetForTorrent(entry.info), '已复制磁力链');
        return;
      }
    });

    $('#torrentImportResult').addEventListener('change', event => {
      const box = event.target.closest('.parse-check');
      if (!box) return;
      if (box.checked) state.parseSelected.add(box.dataset.pick);
      else state.parseSelected.delete(box.dataset.pick);
      const row = box.closest('.picker-row');
      if (row) {
        row.classList.toggle('is-selected', box.checked);
        const label = row.querySelector('.checkbox');
        if (label) label.classList.toggle('is-checked', box.checked);
      }
      updateParsePushUI();
    });

    document.addEventListener('click', event => {
      const pushButton = event.target.closest('[data-push]');
      if (pushButton) {
        const job = state.jobs.find(item => item.id === state.torrentJobId);
        if (!job) return;
        if (pushButton.dataset.push === 'qb') {
          const serverId = pushButton.dataset.server || '';
          const server = (state.integrations.qb_servers || []).find(item => item.id === serverId) || null;
          openQbPush(job, server);
        } else {
          open115Push(job);
        }
        return;
      }
      const magnetButton = event.target.closest('[data-copy-magnet]');
      if (magnetButton) {
        copyText(magnetButton.dataset.copyMagnet, '已复制磁力链');
      }
    });
  }


  function init() {
    try { $('#folderInput').webkitdirectory = true; } catch (err) { }
    applyTheme(themeMode(), false);
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSchemeChange = () => {
      if (themeMode() === 'system') applyTheme('system', false);
    };
    if (media.addEventListener) media.addEventListener('change', onSchemeChange);
    else if (media.addListener) media.addListener(onSchemeChange);
    loadTorrentOptions();
    loadPrefs();
    bindEvents();
    initMarquee();
    initKeyboard();
    renderAll();
    window.addEventListener('resize', () => requestAnimationFrame(syncSelectionBarCompact));
    loadIntegrations();
    api('/api/auth').then(data => {
      if (data && data.required && data.authed) {
        const button = $('#logoutBtn');
        if (button) button.hidden = false;
      }
    }).catch(() => { });
    refresh().then(() => schedulePoll());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
