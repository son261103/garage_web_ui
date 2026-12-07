/* Garage Console v2 — Frontend (tiếng Việt) */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

const TABS = [
  { id: 'dashboard', label: 'Tổng quan', sub: 'Trạng thái cluster & dung lượng', icon: 'layout-dashboard', group: 'Quản lý' },
  { id: 'buckets', label: 'Buckets', sub: 'Kho lưu trữ S3, hạn mức & quyền', icon: 'archive', group: 'Quản lý', countKey: 'buckets' },
  { id: 'keys', label: 'Khóa & quyền', sub: 'Access Key & phân quyền theo bucket', icon: 'key-round', group: 'Quản lý', countKey: 'keys' },
  { id: 'objects', label: 'File & ảnh', sub: 'Trình duyệt object S3', icon: 'folder-open', group: 'Quản lý' },
  { id: 'layout', label: 'Bố cục', sub: 'Phân bổ partition & node', icon: 'network', group: 'Hệ thống' },
  { id: 'install', label: 'Cài lên server', sub: 'Triển khai & vận hành Docker', icon: 'terminal', group: 'Hệ thống' },
];

const PERM_PRESETS = {
  rw: { read: true, write: true, owner: false, label: 'Đọc & Ghi' },
  full: { read: true, write: true, owner: true, label: 'Toàn quyền' },
  ro: { read: true, write: false, owner: false, label: 'Chỉ đọc' },
};

const state = {
  tab: 'dashboard',
  config: { s3PublicEndpoint: `http://${location.hostname}:3900`, region: 'garage' },
  status: null,
  buckets: [],
  keys: [],
  s3: null,
  objBucket: '',
  objPrefix: '',
  objView: localStorage.getItem('garage-ui-objview') || 'list',
  objSelected: new Set(),
  objReqSeq: 0,
  bdBucketId: null,
  bdTab: 'perms',
  editKeyId: null,
  confirmAction: null,
  lastToast: { msg: '', at: 0 },
};

/* ==========================================================================
   Theme
   ========================================================================== */
function syncThemeIcon() {
  const dark = document.documentElement.classList.contains('dark');
  const btn = $('#themeBtn');
  if (!btn) return;
  btn.innerHTML = `<i data-lucide="${dark ? 'sun' : 'moon'}"></i>`;
  btn.setAttribute('data-tip', dark ? 'Chuyển sang giao diện Sáng' : 'Chuyển sang giao diện Tối');
  refreshIcons();
}

function toggleTheme() {
  const dark = !document.documentElement.classList.contains('dark');
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('garage-ui-theme', dark ? 'dark' : 'light');
  syncThemeIcon();
}

/* ==========================================================================
   Helpers & Formatting
   ========================================================================== */
function refreshIcons() {
  if (window.lucide) {
    window.lucide.createIcons({ attrs: { 'stroke-width': 1.75 } });
  }
  enhanceSelects();
}

/* ==========================================================================
   Custom Select Engine (.cselect — Portal Popover, zero native OS popup)
   ========================================================================== */
let activeCSelect = null;

function closeCSelect() {
  if (!activeCSelect) return;
  const { wrap, menu, trigger } = activeCSelect;
  wrap.classList.remove('open');
  trigger.setAttribute('aria-expanded', 'false');
  if (menu && menu.isConnected) menu.remove();
  activeCSelect = null;
}

function openCSelect(wrap, sel, trigger) {
  if (activeCSelect && activeCSelect.wrap === wrap) {
    closeCSelect();
    return;
  }
  closeCSelect();

  const opts = Array.from(sel.options);
  if (!opts.length) return;

  const menu = document.createElement('div');
  menu.className = 'cselect-menu';
  menu.setAttribute('role', 'listbox');

  opts.forEach((opt) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cselect-opt' + (opt.value === sel.value ? ' selected' : '');
    btn.dataset.value = opt.value;
    btn.innerHTML = `<span class="cselect-opt-text">${esc(opt.textContent)}</span>${
      opt.value === sel.value
        ? '<svg class="cselect-opt-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
        : ''
    }`;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const changed = sel.value !== opt.value;
      sel.value = opt.value;
      syncCSelectLabel(wrap, sel);
      closeCSelect();
      if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    menu.appendChild(btn);
  });

  document.body.appendChild(menu);

  // Position menu via fixed coords so it NEVER clips inside modals/scroll containers
  const rect = trigger.getBoundingClientRect();
  const minW = Math.max(rect.width, 150);
  menu.style.minWidth = `${minW}px`;
  menu.style.maxWidth = `${Math.min(340, window.innerWidth - 20)}px`;

  const menuH = Math.min(260, menu.scrollHeight + 10);
  const spaceBelow = window.innerHeight - rect.bottom - 10;
  const openUp = spaceBelow < menuH && rect.top > spaceBelow;

  let left = rect.left;
  const menuW = Math.max(minW, menu.offsetWidth);
  if (left + menuW > window.innerWidth - 10) {
    left = Math.max(10, rect.right - menuW);
  }
  menu.style.left = `${left}px`;
  if (openUp) {
    menu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
    menu.style.top = 'auto';
  } else {
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.bottom = 'auto';
  }

  wrap.classList.add('open');
  trigger.setAttribute('aria-expanded', 'true');
  activeCSelect = { wrap, sel, menu, trigger };
}

function syncCSelectLabel(wrap, sel) {
  const lbl = wrap.querySelector('.cselect-label');
  if (!lbl) return;
  const selected = sel.options[sel.selectedIndex] || sel.options[0];
  lbl.textContent = selected ? selected.textContent : '—';
}

function enhanceSelects(root = document) {
  root.querySelectorAll('select.select').forEach((sel) => {
    let wrap = sel.parentElement;
    if (!wrap || !wrap.classList.contains('cselect')) {
      wrap = document.createElement('div');
      wrap.className = 'cselect' + (sel.classList.contains('select-sm') ? ' sm' : '');
      if (sel.style.minWidth) wrap.style.minWidth = sel.style.minWidth;
      if (sel.style.flex) wrap.style.flex = sel.style.flex;

      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);
      sel.classList.add('cselect-native');
      sel.tabIndex = -1;

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'cselect-trigger';
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.innerHTML = `<span class="cselect-label"></span><svg class="cselect-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`;
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        openCSelect(wrap, sel, trigger);
      });
      wrap.appendChild(trigger);
    }
    syncCSelectLabel(wrap, sel);
  });
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const val = n / Math.pow(1024, i);
  return (i === 0 ? Math.round(val) : val >= 100 ? val.toFixed(0) : val.toFixed(1)) + ' ' + units[i];
}

function fmtSIBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1000)));
  const val = n / Math.pow(1000, i);
  return (i === 0 ? Math.round(val) : val.toFixed(val % 1 === 0 ? 0 : 1)) + ' ' + units[i];
}

function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(s);
  if (isNaN(d)) return String(s);
  return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

function shortId(id, head = 8, tail = 6) {
  const s = String(id || '');
  if (s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function escJs(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function permShort(p) {
  if (!p) return '';
  return [p.read ? 'R' : '', p.write ? 'W' : '', p.owner ? 'O' : ''].filter(Boolean).join('/');
}

function permLabels(p) {
  if (!p) return [];
  const arr = [];
  if (p.read) arr.push('Đọc');
  if (p.write) arr.push('Ghi');
  if (p.owner) arr.push('Chủ');
  return arr;
}

/* ==========================================================================
   Toasts & API
   ========================================================================== */
function toast(msg, type = 'ok') {
  if (type === true) type = 'ok';
  if (type === false) type = 'err';
  const now = Date.now();
  if (state.lastToast.msg === msg && now - state.lastToast.at < 1800) return;
  state.lastToast = { msg, at: now };

  const icon = type === 'ok' ? 'circle-check' : type === 'warn' ? 'triangle-alert' : 'circle-alert';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `
    <i data-lucide="${icon}"></i>
    <span class="toast-msg">${esc(msg)}</span>
    <button class="toast-close" type="button" aria-label="Đóng thông báo"><i data-lucide="x"></i></button>
  `;
  el.querySelector('.toast-close').addEventListener('click', () => el.remove());
  $('#toasts').appendChild(el);
  refreshIcons();
  setTimeout(() => { if (el.isConnected) el.remove(); }, type === 'err' ? 6000 : 4200);
}

async function api(path, opts = {}) {
  const headers = opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
  const res = await fetch(path, { ...opts, headers: { ...headers, ...(opts.headers || {}) } });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { detail: text }; }
  if (!res.ok) throw new Error(data.detail || data.message || `Lỗi HTTP ${res.status}`);
  return data;
}

async function copyString(text, label = 'Đã sao chép.') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(label, 'ok');
  } catch {
    toast('Không sao chép tự động được, hãy chọn và sao chép thủ công.', 'warn');
  }
}

function copyInput(id, label = 'Đã sao chép.') {
  const el = document.getElementById(id);
  if (!el) return;
  copyString(el.value, label);
}

/* ==========================================================================
   Dialogs
   ========================================================================== */
function openDialog(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  refreshIcons();
  const focusable = el.querySelector('input:not([readonly]):not([type="checkbox"]), select');
  if (focusable) setTimeout(() => focusable.focus(), 40);
}

function closeDialog(id) {
  closeCSelect();
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

function closeAllDialogs() {
  closeCSelect();
  $$('.modal-backdrop').forEach((d) => d.classList.add('hidden'));
}

function askConfirm(title, text, onYes, btnLabel = 'Xác nhận xóa') {
  $('#confirmTitle').innerHTML = `<i data-lucide="triangle-alert" style="color:var(--danger)"></i> ${esc(title)}`;
  $('#confirmText').textContent = text;
  $('#confirmBtn').textContent = btnLabel;
  state.confirmAction = onYes;
  openDialog('confirmDialog');
}

/* ==========================================================================
   Navigation
   ========================================================================== */
function buildNav() {
  let html = '';
  let group = '';
  const counts = {
    buckets: state.buckets.length || state.status?.totals?.buckets,
    keys: state.keys.length || state.status?.totals?.keys,
  };
  TABS.forEach((t) => {
    if (t.group !== group) {
      group = t.group;
      html += `<div class="nav-group">${esc(group)}</div>`;
    }
    const cnt = t.countKey && counts[t.countKey] !== undefined ? `<span class="nav-count">${counts[t.countKey]}</span>` : '';
    html += `
      <button class="nav-item ${t.id === state.tab ? 'active' : ''}" type="button" onclick="switchTab('${t.id}')">
        <i data-lucide="${t.icon}"></i>
        <span>${esc(t.label)}</span>
        ${cnt}
      </button>`;
  });
  $('#nav').innerHTML = html;
  refreshIcons();
}

function closeSidebarMobile() {
  $('#sidebar').classList.remove('open');
  $('#scrim').classList.remove('show');
}

function switchTab(id, opts = {}) {
  const tab = TABS.find((t) => t.id === id);
  if (!tab) return;
  closeCSelect();
  state.tab = id;
  $('#crumbTitle').textContent = tab.label;
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${id}`).classList.add('active');
  closeSidebarMobile();
  $('#contentScroll').scrollTop = 0;
  buildNav();

  if (id === 'dashboard') loadDashboard();
  else if (id === 'buckets') loadBuckets();
  else if (id === 'keys') loadKeys();
  else if (id === 'objects') loadObjectsTab(opts.bucket);
  else if (id === 'layout') loadLayout();
}

/* ==========================================================================
   Cluster Chrome Sync (Sidebar mini-card, Footer, Install dynamic IDs)
   ========================================================================== */
function updateClusterChrome(data) {
  if (!data) return;
  state.status = data;
  const health = data.healthStatus || 'healthy';
  const badge = $('#healthBadge');
  if (badge) {
    badge.className = 'badge ' + (health === 'healthy' ? 'badge-ok' : health === 'degraded' ? 'badge-warn' : 'badge-bad');
    badge.innerHTML = `<span class="dot"></span> ${health === 'healthy' ? 'Khỏe mạnh' : health === 'degraded' ? 'Suy giảm' : 'Mất kết nối'}`;
  }
  const node = (data.nodes || [])[0];
  if ($('#sidebarVersion')) $('#sidebarVersion').textContent = data.garageVersion ? `Garage ${data.garageVersion}` : 'S3 Object Storage';
  if ($('#sidebarZone')) $('#sidebarZone').textContent = node?.zone || '—';
  if ($('#sidebarNode')) $('#sidebarNode').textContent = node ? shortId(node.id, 8, 4) : 'Chưa có node';

  const t = data.totals || {};
  const cap = t.capacity || 0;
  const used = t.bytes || 0;
  const pct = cap > 0 ? Math.min(100, (used / cap) * 100) : 0;
  if ($('#sidebarStorageBar')) $('#sidebarStorageBar').style.width = `${pct.toFixed(1)}%`;
  if ($('#sidebarStorageLabel')) $('#sidebarStorageLabel').textContent = cap ? `${fmtBytes(used)} / ${fmtSIBytes(cap)}` : 'Chưa gán layout';
  if ($('#sidebarStoragePct')) $('#sidebarStoragePct').textContent = `${pct.toFixed(0)}%`;

  if ($('#installNodeId') && node?.id) $('#installNodeId').textContent = node.id.slice(0, 8);
  if ($('#installZone') && node?.zone) $('#installZone').textContent = node.zone;
  if ($('#footerInfo')) $('#footerInfo').textContent = `Garage Console · ${data.garageVersion || 'Garage'} · ${location.hostname}`;
  if ($('#footerMeta')) $('#footerMeta').textContent = `Admin API ${data.apiVersion || 'v2'} · Layout v${data.layoutVersion ?? 0}`;
  buildNav();
}

async function loadConfig() {
  try {
    const cfg = await api('/api/config');
    state.config = cfg;
    const ep = cfg.s3PublicEndpoint || `http://${location.hostname}:3900`;
    if ($('#s3EndpointLabel')) $('#s3EndpointLabel').textContent = ep.replace(/^https?:\/\//, '');
  } catch { /* ignore */ }
}

/* ==========================================================================
   1. DASHBOARD
   ========================================================================== */
async function loadDashboard() {
  try {
    const data = await api('/api/status');
    updateClusterChrome(data);
    $('#globalAlert').innerHTML = '';

    const t = data.totals || {};
    const cap = t.capacity || 0;
    const used = t.bytes || 0;
    const pct = cap > 0 ? Math.min(100, (used / cap) * 100) : 0;

    $('#statCards').innerHTML = [
      { icon: 'archive', color: 'indigo', label: 'Buckets', val: t.buckets ?? 0, tab: 'buckets' },
      { icon: 'key-round', color: 'sky', label: 'Access Keys', val: t.keys ?? 0, tab: 'keys' },
      { icon: 'file-text', color: 'emerald', label: 'Tổng số file', val: (t.objects ?? 0).toLocaleString('vi-VN'), tab: 'objects' },
      { icon: 'hard-drive', color: 'amber', label: 'Đã lưu trữ', val: fmtBytes(used), tab: 'layout' },
    ].map((s) => `
      <div class="kpi-card" onclick="switchTab('${s.tab}')">
        <div class="kpi-icon ${s.color}"><i data-lucide="${s.icon}"></i></div>
        <div class="kpi-body">
          <div class="kpi-val">${s.val}</div>
          <div class="kpi-label">${s.label}</div>
        </div>
      </div>`).join('');

    const progWrap = $('#storageProgressWrap');
    progWrap.className = 'progress lg' + (pct >= 90 ? ' danger' : pct >= 75 ? ' warn' : '');
    $('#storageBar').style.width = `${pct.toFixed(1)}%`;
    $('#storageLabel').textContent = cap ? `${fmtBytes(used)} / ${fmtSIBytes(cap)} (${pct.toFixed(1)}%)` : 'Chưa gán layout';

    // Disk partition cards (from Garage v2.4.1 dataPartition / metadataPartition)
    const diskAvail = t.diskAvailable || 0;
    const diskTotal = t.diskTotal || 0;
    const diskUsed = Math.max(0, diskTotal - diskAvail);
    const diskPct = diskTotal > 0 ? Math.min(100, (diskUsed / diskTotal) * 100) : 0;
    const firstNode = (data.nodes || [])[0];
    const metaAvail = firstNode?.metaAvail || 0;
    const metaTotal = firstNode?.metaTotal || 0;
    $('#diskCards').innerHTML = `
      <div style="padding:11px 12px;border-radius:var(--r-md);background:var(--surface-2);border:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted)">
          <span>Phân vùng dữ liệu (Data)</span>
          <strong class="tabular" style="color:var(--text)">${diskTotal ? `${fmtBytes(diskAvail)} trống` : '—'}</strong>
        </div>
        <div class="progress" style="margin-top:7px"><i style="width:${diskPct.toFixed(1)}%"></i></div>
        <div style="font-size:11.5px;color:var(--muted);margin-top:5px">${diskTotal ? `Tổng ổ đĩa ${fmtBytes(diskTotal)} (${diskPct.toFixed(0)}% đã dùng trên host)` : 'Chưa có thông số phân vùng'}</div>
      </div>
      <div style="padding:11px 12px;border-radius:var(--r-md);background:var(--surface-2);border:1px solid var(--border)">
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted)">
          <span>Phân vùng Metadata</span>
          <strong class="tabular" style="color:var(--text)">${metaTotal ? `${fmtBytes(metaAvail)} trống` : '—'}</strong>
        </div>
        <div class="progress" style="margin-top:7px"><i style="width:${metaTotal ? Math.min(100, ((metaTotal - metaAvail) / metaTotal) * 100).toFixed(1) : 0}%"></i></div>
        <div style="font-size:11.5px;color:var(--muted);margin-top:5px">${metaTotal ? `Tổng phân vùng ${fmtBytes(metaTotal)}` : 'Dùng chung phân vùng lưu trữ'}</div>
      </div>`;

    // Nodes
    $('#nodeCards').innerHTML = (data.nodes || []).map((n) => `
      <div style="padding:12px;border-radius:var(--r-md);background:var(--surface-2);border:1px solid var(--border);display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <div class="kpi-icon indigo" style="width:36px;height:36px"><i data-lucide="server"></i></div>
        <div style="flex:1;min-width:160px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong class="mono" style="font-size:12.5px" title="${esc(n.id)}">${esc(shortId(n.id, 12, 8))}</strong>
            <span class="badge ${n.isUp ? 'badge-ok' : 'badge-bad'}"><span class="dot"></span> ${n.isUp ? 'Đang chạy' : 'Mất kết nối'}</span>
          </div>
          <div style="font-size:12px;color:var(--muted);margin-top:2px">
            Zone <strong>${esc(n.zone || '—')}</strong> · Host <code>${esc(n.hostname || '—')}</code> · ${esc(n.addr || '—')}
          </div>
        </div>
        <div style="text-align:right;font-size:12px">
          <div style="font-weight:700">${fmtSIBytes(n.capacity)}</div>
          <div style="color:var(--muted)">${esc(n.version || data.garageVersion || '—')}</div>
        </div>
      </div>`).join('') || '<p style="color:var(--muted);margin:0">Chưa phát hiện node nào.</p>';

    // Health & Quorum
    const h = data.health || {};
    if ($('#apiVersionTag')) $('#apiVersionTag').textContent = `Admin API ${data.apiVersion || 'v2'}`;
    $('#healthBox').innerHTML = `
      <div class="kv-row"><span class="kv-k">Trạng thái</span><span class="kv-v"><span class="badge ${data.healthStatus === 'healthy' ? 'badge-ok' : 'badge-warn'}">${data.healthStatus === 'healthy' ? 'Khỏe mạnh' : esc(data.healthStatus)}</span></span></div>
      <div class="kv-row"><span class="kv-k">Node kết nối</span><span class="kv-v tabular">${h.connectedNodes ?? '—'} / ${h.knownNodes ?? (data.nodes || []).length}</span></div>
      <div class="kv-row"><span class="kv-k">Node lưu trữ hoạt động</span><span class="kv-v tabular">${h.storageNodesUp ?? '—'} / ${h.storageNodes ?? '—'}</span></div>
      <div class="kv-row"><span class="kv-k">Partition đủ quorum</span><span class="kv-v tabular">${h.partitionsQuorum ?? '—'} / ${h.partitions ?? 256}</span></div>
      <div class="kv-row"><span class="kv-k">Partition hoàn toàn OK</span><span class="kv-v tabular">${h.partitionsAllOk ?? '—'} / ${h.partitions ?? 256}</span></div>
      <div class="kv-row"><span class="kv-k">Phiên bản Layout</span><span class="kv-v mono">v${data.layoutVersion ?? 0}</span></div>
      <div class="kv-row"><span class="kv-k">Phiên bản Garage</span><span class="kv-v mono">${esc(data.garageVersion || '—')}</span></div>`;

    // Interactive Quick-Start Flow
    const step1 = (t.buckets || 0) > 0;
    const step2 = (t.keys || 0) > 0;
    const step3 = !!t.hasGrantedPermissions;
    const step4 = step1 && step2 && step3;
    const doneCount = [step1, step2, step3, step4].filter(Boolean).length;
    $('#flowSummary').className = `badge ${doneCount === 4 ? 'badge-ok' : 'badge-accent'}`;
    $('#flowSummary').textContent = doneCount === 4 ? 'Sẵn sàng sử dụng' : `Hoàn thành ${doneCount}/4 bước`;

    const steps = [
      { n: 1, done: step1, title: 'Tạo Bucket', desc: 'Kho chứa S3', btn: 'Tạo bucket', fn: `switchTab('buckets'); setTimeout(openCreateBucketDialog, 60)` },
      { n: 2, done: step2, title: 'Tạo Access Key', desc: 'Khóa truy cập ứng dụng', btn: 'Tạo key', fn: `switchTab('keys'); setTimeout(openCreateKeyDialog, 60)` },
      { n: 3, done: step3, title: 'Gán quyền', desc: 'Đọc / Ghi theo bucket', btn: 'Phân quyền', fn: `switchTab('keys')` },
      { n: 4, done: step4, title: 'Duyệt File', desc: 'Upload & xem trước S3', btn: 'Mở File & ảnh', fn: `switchTab('objects')` },
    ];
    $('#flowSteps').innerHTML = steps.map((s) => `
      <div class="flow-step ${s.done ? 'done' : ''}">
        <div class="flow-step-top">
          <div class="flow-num">${s.done ? '<i data-lucide="check"></i>' : s.n}</div>
          <span class="flow-title">${s.title}</span>
        </div>
        <p class="flow-desc">${s.desc}</p>
        <div>
          <button class="btn ${s.done ? 'btn-secondary' : 'btn-primary'} btn-sm" type="button" onclick="${s.fn}">
            ${s.btn}
          </button>
        </div>
      </div>`).join('');

    refreshIcons();
  } catch (e) {
    const badge = $('#healthBadge');
    if (badge) {
      badge.className = 'badge badge-bad';
      badge.innerHTML = '<span class="dot"></span> Mất kết nối';
    }
    $('#globalAlert').innerHTML = `
      <div class="banner danger">
        <i data-lucide="circle-alert"></i>
        <div class="banner-body">
          <p class="banner-title">Không kết nối được tới Garage Admin API</p>
          <p class="banner-text">${esc(e.message)}</p>
        </div>
        <div class="banner-actions">
          <button class="btn btn-secondary btn-sm" type="button" onclick="loadDashboard()"><i data-lucide="refresh-cw"></i> Thử lại</button>
        </div>
      </div>`;
    refreshIcons();
  }
}

/* ==========================================================================
   2. BUCKETS
   ========================================================================== */
async function loadBuckets() {
  try {
    const [bRes, kRes] = await Promise.all([api('/api/buckets'), api('/api/keys')]);
    state.buckets = bRes.buckets || [];
    state.keys = kRes.keys || [];
    buildNav();
    renderBuckets();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function renderBuckets() {
  const q = ($('#bucketSearch')?.value || '').trim().toLowerCase();
  const list = state.buckets.filter((b) =>
    !q ||
    b.name.toLowerCase().includes(q) ||
    b.id.toLowerCase().includes(q) ||
    (b.globalAliases || []).some((a) => a.toLowerCase().includes(q))
  );

  $('#bucketEmpty').classList.toggle('hidden', list.length > 0);
  if (!list.length) {
    $('#bucketList').innerHTML = '';
    $('#bucketEmpty .empty-title').textContent = q ? 'Không tìm thấy bucket khớp từ khóa' : 'Chưa có bucket nào';
    refreshIcons();
    return;
  }

  $('#bucketList').innerHTML = list.map((b) => {
    const maxS = b.quotas?.maxSize;
    const pct = maxS ? Math.min(100, (b.bytes / maxS) * 100) : null;
    const keyChips = (b.keys || []).length
      ? b.keys.map((k) => `
          <span class="key-chip" title="${esc(k.accessKeyId)} — ${permLabels(k.permissions).join(', ')}">
            <i data-lucide="key-round"></i>
            <span>${esc(k.name || shortId(k.accessKeyId, 6, 4))}</span>
            <span class="perm-letters">${permShort(k.permissions)}</span>
          </span>`).join('')
      : `<button class="badge badge-warn" style="cursor:pointer" type="button" onclick="openBucketDetail('${escJs(b.id)}','perms')"><i data-lucide="plus"></i> Chưa gán key</button>`;

    return `
      <div class="bucket-card">
        <div class="bucket-top">
          <div class="bucket-ident">
            <div class="kpi-icon indigo" style="width:38px;height:38px"><i data-lucide="archive"></i></div>
            <div style="min-width:0">
              <div class="bucket-name truncate" onclick="openObjects('${escJs(b.name)}')">${esc(b.name)}</div>
              <div class="bucket-id-row">
                <span class="mono" title="${esc(b.id)}">${esc(shortId(b.id, 10, 6))}</span>
                <button class="toast-close" type="button" onclick="copyString('${escJs(b.id)}','Đã sao chép Bucket ID.')" data-tip="Chép ID">
                  <i data-lucide="copy"></i>
                </button>
              </div>
            </div>
          </div>
          ${b.websiteAccess ? '<span class="badge badge-info"><i data-lucide="globe"></i> Web</span>' : ''}
        </div>

        <div class="bucket-metrics">
          <div class="metric-cell">
            <div class="m-label">Số file</div>
            <div class="m-val">${b.objects.toLocaleString('vi-VN')}${b.quotas?.maxObjects ? ` <span style="font-size:11px;color:var(--muted);font-weight:500">/ ${b.quotas.maxObjects.toLocaleString('vi-VN')}</span>` : ''}</div>
          </div>
          <div class="metric-cell">
            <div class="m-label">Dung lượng</div>
            <div class="m-val">${fmtBytes(b.bytes)}${maxS ? ` <span style="font-size:11px;color:var(--muted);font-weight:500">/ ${fmtBytes(maxS)}</span>` : ''}</div>
          </div>
        </div>

        ${pct !== null ? `<div class="progress ${pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}

        <div class="bucket-keys-wrap">${keyChips}</div>

        <div class="bucket-foot">
          <span class="bucket-date">${fmtDate(b.created)}</span>
          <div class="icon-bar">
            <button class="icon-btn sm primary" type="button" onclick="openObjects('${escJs(b.name)}')" data-tip="Mở File & ảnh">
              <i data-lucide="folder-open"></i>
            </button>
            <button class="icon-btn sm" type="button" onclick="openBucketDetail('${escJs(b.id)}','perms')" data-tip="Quyền & Cài đặt">
              <i data-lucide="sliders-horizontal"></i>
            </button>
            <button class="icon-btn sm danger" type="button" onclick="deleteBucket('${escJs(b.id)}','${escJs(b.name)}')" data-tip="Xóa bucket">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </div>
      </div>`;
  }).join('');

  refreshIcons();
}

async function openCreateBucketDialog() {
  if (!state.keys.length) {
    try { const k = await api('/api/keys'); state.keys = k.keys || []; } catch { /* ignore */ }
  }
  $('#newBucketName').value = '';
  $('#newBucketMaxGB').value = '';
  $('#newBucketMaxObj').value = '';
  $('#bucketNameError').classList.add('hidden');

  const picker = $('#createBucketKeyPicker');
  if (state.keys.length) {
    $('#createBucketKeysSection').classList.remove('hidden');
    picker.innerHTML = state.keys.map((k, idx) => `
      <div class="grant-picker-row">
        <label class="check-row" style="flex:1;min-width:0">
          <input type="checkbox" class="cb-key-grant" value="${esc(k.id)}" ${idx === 0 ? 'checked' : ''} />
          <span class="truncate"><strong>${esc(k.name || shortId(k.id))}</strong> <span class="mono" style="color:var(--muted);font-size:11px">${esc(shortId(k.id, 6, 4))}</span></span>
        </label>
        <select class="select select-sm cb-key-preset" data-kid="${esc(k.id)}">
          <option value="rw" selected>Đọc &amp; Ghi</option>
          <option value="full">Toàn quyền</option>
          <option value="ro">Chỉ đọc</option>
        </select>
      </div>`).join('');
  } else {
    $('#createBucketKeysSection').classList.add('hidden');
  }
  openDialog('createBucketDialog');
}

async function submitCreateBucket() {
  const name = $('#newBucketName').value.trim().toLowerCase();
  const errEl = $('#bucketNameError');
  if (!/^[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/.test(name)) {
    errEl.textContent = 'Tên bucket phải dài 3–63 ký tự, chỉ chữ thường, số, dấu - và dấu ., bắt đầu/kết thúc bằng chữ hoặc số.';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');

  const maxGB = parseFloat($('#newBucketMaxGB').value);
  const maxObj = parseInt($('#newBucketMaxObj').value, 10);
  const quotas = {};
  if (!isNaN(maxGB) && maxGB > 0) quotas.maxSize = Math.round(maxGB * 1024 * 1024 * 1024);
  if (!isNaN(maxObj) && maxObj > 0) quotas.maxObjects = maxObj;

  const keyGrants = [];
  $$('.cb-key-grant:checked').forEach((chk) => {
    const kid = chk.value;
    const presetSel = document.querySelector(`.cb-key-preset[data-kid="${CSS.escape(kid)}"]`);
    const p = PERM_PRESETS[presetSel?.value || 'rw'];
    keyGrants.push({ accessKeyId: kid, read: p.read, write: p.write, owner: p.owner });
  });

  const btn = $('#createBucketSubmitBtn');
  btn.disabled = true;
  try {
    await api('/api/buckets', {
      method: 'POST',
      body: JSON.stringify({ name, quotas: Object.keys(quotas).length ? quotas : null, keyGrants }),
    });
    closeDialog('createBucketDialog');
    toast(`Đã tạo bucket “${name}”${keyGrants.length ? ` và gán quyền cho ${keyGrants.length} key` : ''}.`, 'ok');
    await loadBuckets();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

function deleteBucket(id, name) {
  askConfirm(
    'Xóa bucket?',
    `Bucket “${name}” sẽ bị xóa vĩnh viễn. Garage chỉ cho phép xóa khi bucket đã trống hoàn toàn (không còn file).`,
    async () => {
      try {
        await api(`/api/buckets/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast(`Đã xóa bucket “${name}”.`, 'ok');
        await loadBuckets();
      } catch (e) {
        toast(e.message, 'err');
      }
    }
  );
}

/* ---------- Bucket Detail / Manage Modal ---------- */
async function openBucketDetail(bucketId, tab = 'perms') {
  state.bdBucketId = bucketId;
  state.bdTab = tab;
  try {
    const [b, kRes] = await Promise.all([
      api(`/api/buckets/${encodeURIComponent(bucketId)}`),
      api('/api/keys'),
    ]);
    state.keys = kRes.keys || [];
    const idx = state.buckets.findIndex((x) => x.id === b.id);
    if (idx >= 0) state.buckets[idx] = b;
    renderBucketDetailModal(b);
    switchBdTab(tab);
    openDialog('bucketDetailDialog');
  } catch (e) {
    toast(e.message, 'err');
  }
}

function switchBdTab(tab) {
  state.bdTab = tab;
  $$('[data-bdtab]').forEach((btn) => btn.classList.toggle('active', btn.dataset.bdtab === tab));
  ['perms', 'settings', 'connect'].forEach((t) => {
    $(`#bdPanel-${t}`).classList.toggle('hidden', t !== tab);
  });
}

function renderBucketDetailModal(b) {
  $('#bdTitle').textContent = `Bucket: ${b.name}`;

  // Tab 1: Permissions
  const assignedIds = new Set((b.keys || []).map((k) => k.accessKeyId));
  if ((b.keys || []).length) {
    $('#bdPermList').innerHTML = b.keys.map((k) => {
      const p = k.permissions || {};
      return `
        <div class="perm-row">
          <div class="perm-row-name">
            <i data-lucide="key-round"></i>
            <div style="min-width:0">
              <div class="truncate">${esc(k.name || shortId(k.accessKeyId))}</div>
              <div class="mono" style="font-size:11px;color:var(--muted)">${esc(shortId(k.accessKeyId, 10, 6))}</div>
            </div>
          </div>
          <div class="perm-toggles">
            <button type="button" class="perm-toggle ${p.read ? 'on-read' : ''}" onclick="togglePerm('${escJs(b.id)}','${escJs(k.accessKeyId)}',${!p.read},${!!p.write},${!!p.owner},'bucket')">
              <i data-lucide="eye"></i> Đọc
            </button>
            <button type="button" class="perm-toggle ${p.write ? 'on-write' : ''}" onclick="togglePerm('${escJs(b.id)}','${escJs(k.accessKeyId)}',${!!p.read},${!p.write},${!!p.owner},'bucket')">
              <i data-lucide="pencil"></i> Ghi
            </button>
            <button type="button" class="perm-toggle ${p.owner ? 'on-owner' : ''}" onclick="togglePerm('${escJs(b.id)}','${escJs(k.accessKeyId)}',${!!p.read},${!!p.write},${!p.owner},'bucket')">
              <i data-lucide="crown"></i> Chủ
            </button>
            <button type="button" class="icon-btn sm danger" onclick="togglePerm('${escJs(b.id)}','${escJs(k.accessKeyId)}',false,false,false,'bucket')" data-tip="Gỡ quyền key này">
              <i data-lucide="x"></i>
            </button>
          </div>
        </div>`;
    }).join('');
  } else {
    $('#bdPermList').innerHTML = `
      <div class="banner warn">
        <i data-lucide="triangle-alert"></i>
        <div class="banner-body">
          <p class="banner-title">Bucket này chưa có key nào truy cập được</p>
          <p class="banner-text">Chọn một Access Key bên dưới để cấp quyền Đọc/Ghi cho bucket này.</p>
        </div>
      </div>`;
  }

  const unassigned = state.keys.filter((k) => !assignedIds.has(k.id));
  if (unassigned.length) {
    $('#bdAddKeyRow').innerHTML = `
      <select id="bdAddKeySel" class="select select-sm" style="flex:1;min-width:160px">
        ${unassigned.map((k) => `<option value="${esc(k.id)}">${esc(k.name || k.id)} (${esc(shortId(k.id, 6, 4))})</option>`).join('')}
      </select>
      <select id="bdAddKeyPreset" class="select select-sm">
        <option value="rw">Đọc &amp; Ghi</option>
        <option value="full">Toàn quyền</option>
        <option value="ro">Chỉ đọc</option>
      </select>
      <button class="btn btn-primary btn-sm" type="button" onclick="grantKeyOnBucket('${escJs(b.id)}')">
        <i data-lucide="plus"></i> Gán key
      </button>`;
  } else if (!state.keys.length) {
    $('#bdAddKeyRow').innerHTML = `
      <button class="btn btn-secondary btn-sm" type="button" onclick="closeDialog('bucketDetailDialog'); switchTab('keys'); setTimeout(openCreateKeyDialog, 60)">
        <i data-lucide="key-round"></i> Tạo Access Key mới để gán quyền
      </button>`;
  } else {
    $('#bdAddKeyRow').innerHTML = '';
    $('#bdAddKeyRow').classList.add('hidden');
  }
  if (unassigned.length || !state.keys.length) $('#bdAddKeyRow').classList.remove('hidden');

  // Tab 2: Quotas, Website, Aliases
  $('#bdMaxSizeMB').value = b.quotas?.maxSize ? Math.round(b.quotas.maxSize / (1024 * 1024)) : '';
  $('#bdMaxObjects').value = b.quotas?.maxObjects ?? '';
  $('#bdWebsiteEnabled').checked = !!b.websiteAccess;
  $('#bdIndexDoc').value = b.websiteConfig?.indexDocument || 'index.html';
  $('#bdErrorDoc').value = b.websiteConfig?.errorDocument || '';
  toggleBdWebsiteFields();

  const aliases = b.globalAliases || [];
  $('#bdAliasList').innerHTML = aliases.map((a) => `
    <span class="badge badge-accent mono" style="gap:6px">
      ${esc(a)}
      ${aliases.length > 1 ? `<button type="button" class="toast-close" style="color:inherit" onclick="removeBucketAlias('${escJs(b.id)}','${escJs(a)}')" title="Xóa alias"><i data-lucide="x"></i></button>` : ''}
    </span>`).join('') || '<span style="font-size:12px;color:var(--muted)">Không có alias</span>';
  $('#bdNewAlias').value = '';

  // Tab 3: S3 Connection Info
  const ep = state.config.s3PublicEndpoint || `http://${location.hostname}:3900`;
  const region = state.config.region || 'garage';
  $('#bdConnectSpecs').innerHTML = `
    <div class="kv-row"><span class="kv-k">S3 Endpoint</span><span class="kv-v mono">${esc(ep)}</span></div>
    <div class="kv-row"><span class="kv-k">Region</span><span class="kv-v mono">${esc(region)}</span></div>
    <div class="kv-row"><span class="kv-k">Bucket Name</span><span class="kv-v mono">${esc(b.name)}</span></div>
    <div class="kv-row"><span class="kv-k">Bucket ID</span><span class="kv-v mono">${esc(shortId(b.id, 14, 8))}</span></div>
    <div class="kv-row"><span class="kv-k">Addressing Style</span><span class="kv-v mono">path-style (bắt buộc)</span></div>`;
  $('#bdAwsCli').textContent = `aws --endpoint-url ${ep} --region ${region} s3 ls s3://${b.name}/`;

  refreshIcons();
}

function toggleBdWebsiteFields() {
  $('#bdWebsiteFields').classList.toggle('hidden', !$('#bdWebsiteEnabled').checked);
}

async function grantKeyOnBucket(bucketId) {
  const keyId = $('#bdAddKeySel')?.value;
  const preset = PERM_PRESETS[$('#bdAddKeyPreset')?.value || 'rw'];
  if (!keyId) return;
  await togglePerm(bucketId, keyId, preset.read, preset.write, preset.owner, 'bucket');
}

async function saveBucketSettings() {
  const bid = state.bdBucketId;
  if (!bid) return;
  const maxMB = parseFloat($('#bdMaxSizeMB').value);
  const maxObj = parseInt($('#bdMaxObjects').value, 10);
  const websiteEnabled = $('#bdWebsiteEnabled').checked;
  const payload = {
    quotas: {
      maxSize: !isNaN(maxMB) && maxMB > 0 ? Math.round(maxMB * 1024 * 1024) : null,
      maxObjects: !isNaN(maxObj) && maxObj > 0 ? maxObj : null,
    },
    websiteAccess: websiteEnabled
      ? {
          enabled: true,
          indexDocument: $('#bdIndexDoc').value.trim() || 'index.html',
          errorDocument: $('#bdErrorDoc').value.trim(),
        }
      : { enabled: false },
  };
  try {
    const updated = await api(`/api/buckets/${encodeURIComponent(bid)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    renderBucketDetailModal(updated);
    toast('Đã lưu cấu hình bucket.', 'ok');
    loadBuckets();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function addBucketAlias() {
  const bid = state.bdBucketId;
  const alias = $('#bdNewAlias').value.trim().toLowerCase();
  if (!bid || !alias) return;
  try {
    const updated = await api(`/api/buckets/${encodeURIComponent(bid)}/aliases`, {
      method: 'POST',
      body: JSON.stringify({ alias }),
    });
    renderBucketDetailModal(updated);
    toast(`Đã thêm alias “${alias}”.`, 'ok');
    loadBuckets();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function removeBucketAlias(bid, alias) {
  try {
    const updated = await api(`/api/buckets/${encodeURIComponent(bid)}/aliases/${encodeURIComponent(alias)}`, {
      method: 'DELETE',
    });
    renderBucketDetailModal(updated);
    toast(`Đã gỡ alias “${alias}”.`, 'ok');
    loadBuckets();
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ==========================================================================
   3. KEYS & PERMISSIONS
   ========================================================================== */
async function loadKeys() {
  try {
    const [kRes, bRes] = await Promise.all([api('/api/keys'), api('/api/buckets')]);
    state.keys = kRes.keys || [];
    state.buckets = bRes.buckets || [];
    buildNav();
    renderKeys();
  } catch (e) {
    toast(e.message, 'err');
  }
}

function renderKeys() {
  const q = ($('#keySearch')?.value || '').trim().toLowerCase();
  const list = state.keys.filter((k) =>
    !q ||
    (k.name || '').toLowerCase().includes(q) ||
    (k.id || '').toLowerCase().includes(q)
  );

  $('#keyEmpty').classList.toggle('hidden', list.length > 0);
  if (!list.length) {
    $('#keyList').innerHTML = '';
    refreshIcons();
    return;
  }

  const bucketMap = new Map(state.buckets.map((b) => [b.id, b]));

  $('#keyList').innerHTML = list.map((k) => {
    const assigned = (k.buckets || []).filter((kb) => kb.permissions && (kb.permissions.read || kb.permissions.write || kb.permissions.owner));
    const assignedIds = new Set(assigned.map((kb) => kb.bucketId));
    const unassignedBuckets = state.buckets.filter((b) => !assignedIds.has(b.id));

    const permRows = assigned.map((kb) => {
      const bObj = bucketMap.get(kb.bucketId);
      const bName = bObj?.name || kb.bucketName || shortId(kb.bucketId);
      const p = kb.permissions;
      return `
        <div class="perm-row">
          <div class="perm-row-name">
            <i data-lucide="archive"></i>
            <span class="truncate" style="cursor:pointer" onclick="openObjects('${escJs(bName)}')">${esc(bName)}</span>
          </div>
          <div class="perm-toggles">
            <button type="button" class="perm-toggle ${p.read ? 'on-read' : ''}" onclick="togglePerm('${escJs(kb.bucketId)}','${escJs(k.id)}',${!p.read},${!!p.write},${!!p.owner},'keys')" data-tip="Bật/tắt quyền Đọc">
              <i data-lucide="eye"></i> Đọc
            </button>
            <button type="button" class="perm-toggle ${p.write ? 'on-write' : ''}" onclick="togglePerm('${escJs(kb.bucketId)}','${escJs(k.id)}',${!!p.read},${!p.write},${!!p.owner},'keys')" data-tip="Bật/tắt quyền Ghi">
              <i data-lucide="pencil"></i> Ghi
            </button>
            <button type="button" class="perm-toggle ${p.owner ? 'on-owner' : ''}" onclick="togglePerm('${escJs(kb.bucketId)}','${escJs(k.id)}',${!!p.read},${!!p.write},${!p.owner},'keys')" data-tip="Bật/tắt quyền Chủ sở hữu">
              <i data-lucide="crown"></i> Chủ
            </button>
            <button type="button" class="icon-btn sm danger" onclick="togglePerm('${escJs(kb.bucketId)}','${escJs(k.id)}',false,false,false,'keys')" data-tip="Gỡ toàn bộ quyền">
              <i data-lucide="x"></i>
            </button>
          </div>
        </div>`;
    }).join('');

    let grantFooter = '';
    if (!state.buckets.length) {
      grantFooter = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 2px;font-size:12.5px;color:var(--muted)">
          <span>Chưa có bucket nào trong hệ thống để phân quyền.</span>
          <button class="btn btn-secondary btn-sm" type="button" onclick="switchTab('buckets'); setTimeout(openCreateBucketDialog, 60)">
            <i data-lucide="plus"></i> Tạo bucket ngay
          </button>
        </div>`;
    } else if (unassignedBuckets.length) {
      grantFooter = `
        <div class="grant-bar">
          <select id="grantBucket-${esc(k.id)}" class="select select-sm" style="flex:1;min-width:160px">
            ${unassignedBuckets.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}
          </select>
          <select id="grantPreset-${esc(k.id)}" class="select select-sm">
            <option value="rw">Đọc &amp; Ghi</option>
            <option value="full">Toàn quyền</option>
            <option value="ro">Chỉ đọc</option>
          </select>
          <button class="btn btn-secondary btn-sm" type="button" onclick="grantBucketOnKey('${escJs(k.id)}')">
            <i data-lucide="plus"></i> Gán bucket
          </button>
        </div>`;
    } else {
      grantFooter = '';
    }

    return `
      <div class="key-card">
        <div class="key-card-head">
          <div class="kpi-icon sky" style="width:38px;height:38px"><i data-lucide="key-round"></i></div>
          <div class="key-meta">
            <div class="key-title-row">
              <span class="key-name">${esc(k.name || '(không tên)')}</span>
              <span class="badge badge-accent">${assigned.length} bucket</span>
              ${k.canCreateBucket ? '<span class="badge badge-ok"><i data-lucide="plus-circle"></i> Tạo bucket</span>' : ''}
              ${k.expired ? '<span class="badge badge-bad">Hết hạn</span>' : ''}
            </div>
            <div class="key-id-line">
              <span class="mono">${esc(k.id)}</span>
              <button class="toast-close" type="button" onclick="copyString('${escJs(k.id)}','Đã sao chép Key ID.')" data-tip="Sao chép Key ID">
                <i data-lucide="copy"></i>
              </button>
              <span>· Tạo lúc ${fmtDate(k.created)}</span>
            </div>
          </div>
          <div class="icon-bar">
            <button class="icon-btn sm" type="button" onclick="revealKeySecret('${escJs(k.id)}')" data-tip="Xem Secret & cấu hình S3">
              <i data-lucide="eye"></i>
            </button>
            <button class="icon-btn sm" type="button" onclick="openEditKeyDialog('${escJs(k.id)}')" data-tip="Chỉnh sửa key">
              <i data-lucide="pencil"></i>
            </button>
            <button class="icon-btn sm danger" type="button" onclick="deleteKey('${escJs(k.id)}','${escJs(k.name || k.id)}')" data-tip="Xóa key">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </div>
        <div class="key-perms-body">
          ${permRows || '<div style="font-size:12.5px;color:var(--muted)">Chưa được cấp quyền trên bucket nào. Chọn bucket bên dưới để cấp quyền ngay.</div>'}
          ${grantFooter}
        </div>
      </div>`;
  }).join('');

  refreshIcons();
}

async function togglePerm(bucketId, keyId, read, write, owner, source = 'keys') {
  try {
    const updatedBucket = await api(`/api/buckets/${encodeURIComponent(bucketId)}/permissions`, {
      method: 'POST',
      body: JSON.stringify({ accessKeyId: keyId, read, write, owner }),
    });
    const labels = permLabels({ read, write, owner });
    toast(labels.length ? `Đã cập nhật quyền: ${labels.join(', ')}.` : 'Đã gỡ quyền truy cập bucket.', 'ok');
    if (source === 'bucket') {
      renderBucketDetailModal(updatedBucket);
      loadBuckets();
    } else if (source === 'objects') {
      await loadObjectsTab(state.objBucket);
    } else {
      await loadKeys();
    }
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function grantBucketOnKey(keyId) {
  const bucketId = document.getElementById(`grantBucket-${keyId}`)?.value;
  const presetKey = document.getElementById(`grantPreset-${keyId}`)?.value || 'rw';
  const preset = PERM_PRESETS[presetKey];
  if (!bucketId) return;
  await togglePerm(bucketId, keyId, preset.read, preset.write, preset.owner, 'keys');
}

async function openCreateKeyDialog() {
  if (!state.buckets.length) {
    try { const b = await api('/api/buckets'); state.buckets = b.buckets || []; } catch { /* ignore */ }
  }
  $('#newKeyName').value = '';
  $('#newKeyCanCreateBucket').checked = false;
  $('#keyNameError').classList.add('hidden');

  const picker = $('#createKeyBucketPicker');
  if (state.buckets.length) {
    $('#createKeyBucketsSection').classList.remove('hidden');
    picker.innerHTML = state.buckets.map((b) => `
      <div class="grant-picker-row">
        <label class="check-row" style="flex:1;min-width:0">
          <input type="checkbox" class="ck-bucket-grant" value="${esc(b.id)}" checked />
          <span class="truncate"><strong>${esc(b.name)}</strong></span>
        </label>
        <select class="select select-sm ck-bucket-preset" data-bid="${esc(b.id)}">
          <option value="rw" selected>Đọc &amp; Ghi</option>
          <option value="full">Toàn quyền</option>
          <option value="ro">Chỉ đọc</option>
        </select>
      </div>`).join('');
  } else {
    $('#createKeyBucketsSection').classList.add('hidden');
  }
  openDialog('createKeyDialog');
}

async function submitCreateKey() {
  const name = $('#newKeyName').value.trim();
  const errEl = $('#keyNameError');
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$/.test(name)) {
    errEl.textContent = 'Tên key dài 1–64 ký tự, gồm chữ, số, dấu ., _, -, bắt đầu bằng chữ hoặc số.';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');

  const canCreateBucket = $('#newKeyCanCreateBucket').checked;
  const bucketGrants = [];
  $$('.ck-bucket-grant:checked').forEach((chk) => {
    const bid = chk.value;
    const presetSel = document.querySelector(`.ck-bucket-preset[data-bid="${CSS.escape(bid)}"]`);
    const p = PERM_PRESETS[presetSel?.value || 'rw'];
    bucketGrants.push({ bucketId: bid, read: p.read, write: p.write, owner: p.owner });
  });

  const btn = $('#createKeySubmitBtn');
  btn.disabled = true;
  try {
    const created = await api('/api/keys', {
      method: 'POST',
      body: JSON.stringify({ name, canCreateBucket, bucketGrants }),
    });
    closeDialog('createKeyDialog');
    showSecretModal(created.id, created.secretAccessKey, `Đã tạo key “${name}”`, 'Hãy lưu lại Key ID và Secret Key bên dưới vào cấu hình ứng dụng của bạn.');
    toast(`Đã tạo key “${name}”${bucketGrants.length ? ` và gán quyền trên ${bucketGrants.length} bucket` : ''}.`, 'ok');
    await loadKeys();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

function openEditKeyDialog(keyId) {
  const k = state.keys.find((x) => x.id === keyId);
  if (!k) return;
  state.editKeyId = keyId;
  $('#editKeyId').value = k.id;
  $('#editKeyName').value = k.name || '';
  $('#editKeyCanCreateBucket').checked = !!k.canCreateBucket;
  $('#editKeyError').classList.add('hidden');
  openDialog('editKeyDialog');
}

async function submitEditKey() {
  const kid = state.editKeyId;
  const name = $('#editKeyName').value.trim();
  const errEl = $('#editKeyError');
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$/.test(name)) {
    errEl.textContent = 'Tên key không hợp lệ (chỉ chữ, số, ., _, -).';
    errEl.classList.remove('hidden');
    return;
  }
  try {
    await api(`/api/keys/${encodeURIComponent(kid)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, canCreateBucket: $('#editKeyCanCreateBucket').checked }),
    });
    closeDialog('editKeyDialog');
    toast('Đã cập nhật thông tin key.', 'ok');
    await loadKeys();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove('hidden');
  }
}

async function revealKeySecret(keyId) {
  try {
    const data = await api(`/api/keys/${encodeURIComponent(keyId)}/secret`);
    showSecretModal(
      data.id,
      data.secretAccessKey,
      `Thông tin S3: ${data.name || shortId(data.id)}`,
      'Không chia sẻ Secret Access Key qua kênh công khai.'
    );
  } catch (e) {
    toast(e.message, 'err');
  }
}

function showSecretModal(keyId, secret, title, sub) {
  $('#secretDialogTitle').textContent = title;
  $('#secretDialogSub').textContent = sub;
  $('#secretKeyId').value = keyId || '';
  $('#secretKeyValue').value = secret || '';
  $('#secretKeyValue').type = 'password';
  $('#toggleSecretBtn').innerHTML = '<i data-lucide="eye"></i>';

  const ep = state.config.s3PublicEndpoint || `http://${location.hostname}:3900`;
  const region = state.config.region || 'garage';
  $('#secretEnvSnippet').textContent =
    `S3_ENDPOINT=${ep}\nS3_REGION=${region}\nS3_ACCESS_KEY_ID=${keyId || ''}\nS3_SECRET_ACCESS_KEY=${secret || ''}`;
  openDialog('secretDialog');
}

function toggleSecret() {
  const el = $('#secretKeyValue');
  const showing = el.type === 'password';
  el.type = showing ? 'text' : 'password';
  $('#toggleSecretBtn').innerHTML = `<i data-lucide="${showing ? 'eye-off' : 'eye'}"></i>`;
  refreshIcons();
}

function deleteKey(id, name) {
  askConfirm(
    'Xóa Access Key?',
    `Key “${name}” sẽ bị thu hồi vĩnh viễn. Mọi ứng dụng đang dùng key này sẽ lập tức mất quyền truy cập S3.`,
    async () => {
      try {
        await api(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast(`Đã xóa key “${name}”.`, 'ok');
        await loadKeys();
      } catch (e) {
        toast(e.message, 'err');
      }
    }
  );
}

/* ==========================================================================
   4. OBJECT BROWSER (FILE & ẢNH)
   ========================================================================== */
function openObjects(bucketName) {
  state.objBucket = bucketName;
  state.objPrefix = '';
  state.objSelected.clear();
  if ($('#objSearch')) $('#objSearch').value = '';
  switchTab('objects', { bucket: bucketName });
}

async function loadObjectsTab(preferredBucket) {
  state.objSelected.clear();
  updateBulkBar();
  try {
    const bData = await api('/api/buckets');
    state.buckets = bData.buckets || [];
    buildNav();

    const sel = $('#objBucket');
    if (!state.buckets.length) {
      sel.innerHTML = '<option value="">(Chưa có bucket)</option>';
      state.objBucket = '';
      $('#s3KeySelect').innerHTML = '<option value="auto">Tự động</option>';
      $('#objPermBadges').innerHTML = '';
      $('#objQuickGrant').innerHTML = '';
      $('#breadcrumb').innerHTML = '';
      $('#objectList').innerHTML = '';
      $('#objectEmpty').classList.remove('hidden');
      $('#objectEmptyTitle').textContent = 'Chưa có bucket nào';
      $('#objectEmptyDesc').textContent = 'Hãy tạo bucket đầu tiên ở tab Buckets để bắt đầu tải file lên.';
      $('#s3Warning').innerHTML = `
        <div class="banner info">
          <i data-lucide="info"></i>
          <div class="banner-body">
            <p class="banner-title">Cần tạo Bucket trước khi duyệt file</p>
            <p class="banner-text">Tạo 1 bucket và 1 key để bắt đầu lưu trữ file S3.</p>
          </div>
          <div class="banner-actions">
            <button class="btn btn-primary btn-sm" type="button" onclick="switchTab('buckets'); setTimeout(openCreateBucketDialog, 60)"><i data-lucide="plus"></i> Tạo bucket</button>
          </div>
        </div>`;
      refreshIcons();
      return;
    }

    const target = preferredBucket || state.objBucket || sel.value;
    state.objBucket = state.buckets.some((b) => b.name === target) ? target : state.buckets[0].name;
    sel.innerHTML = state.buckets.map((b) => `<option value="${esc(b.name)}">${esc(b.name)}</option>`).join('');
    sel.value = state.objBucket;

    await syncS3KeyContext();
    await loadObjects();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function syncS3KeyContext() {
  try {
    const s3 = await api(`/api/s3-key?bucket=${encodeURIComponent(state.objBucket)}`);
    state.s3 = s3;
    const keySel = $('#s3KeySelect');
    const permWrap = $('#objPermBadges');
    const quickWrap = $('#objQuickGrant');

    if (!s3.configured) {
      keySel.innerHTML = '<option value="auto">Chưa có key</option>';
      permWrap.innerHTML = '';
      quickWrap.innerHTML = '';
      $('#s3Warning').innerHTML = `
        <div class="banner warn">
          <i data-lucide="triangle-alert"></i>
          <div class="banner-body">
            <p class="banner-title">Chưa có Access Key S3 nào</p>
            <p class="banner-text">Tạo 1 key ở tab <strong>Khóa &amp; quyền</strong> rồi gán quyền cho bucket — tab này sẽ tự kết nối ngay mà không cần sửa <code>.env</code>.</p>
          </div>
          <div class="banner-actions">
            <button class="btn btn-primary btn-sm" type="button" onclick="switchTab('keys'); setTimeout(openCreateKeyDialog, 60)">
              <i data-lucide="key-round"></i> Tạo key ngay
            </button>
          </div>
        </div>`;
      refreshIcons();
      return;
    }

    $('#s3Warning').innerHTML = '';
    const keys = s3.keys || [];
    const autoLabel = s3.source === 'auto' ? `Tự động (${s3.keyName})` : 'Tự động theo bucket';
    const opts = [
      `<option value="auto" ${!s3.selectedKeyId ? 'selected' : ''}>${esc(autoLabel)}</option>`,
      ...keys.map((k) => {
        const ps = permShort(k.bucketPermissions);
        return `<option value="${esc(k.id)}" ${s3.selectedKeyId === k.id ? 'selected' : ''}>${esc(k.name)}${ps ? ` [${ps}]` : ' [Chưa có quyền]'}</option>`;
      }),
    ];
    keySel.innerHTML = opts.join('');

    const bp = s3.bucketPermissions || {};
    permWrap.innerHTML = `
      <span class="badge ${bp.read ? 'badge-ok' : 'badge-muted'}">Đọc</span>
      <span class="badge ${bp.write ? 'badge-info' : 'badge-muted'}">Ghi</span>
      ${bp.owner ? '<span class="badge badge-warn">Chủ</span>' : ''}`;

    if (s3.bucketId && s3.keyId && (!bp.read || !bp.write)) {
      quickWrap.innerHTML = `
        <button class="btn btn-ok-soft btn-sm" type="button" onclick="togglePerm('${escJs(s3.bucketId)}','${escJs(s3.keyId)}',true,true,${!!bp.owner},'objects')">
          <i data-lucide="shield-check"></i> Cấp quyền Đọc &amp; Ghi ngay
        </button>`;
    } else {
      quickWrap.innerHTML = '';
    }
    refreshIcons();
  } catch { /* ignore */ }
}

async function onBucketChange() {
  state.objBucket = $('#objBucket').value;
  state.objPrefix = '';
  state.objSelected.clear();
  updateBulkBar();
  await syncS3KeyContext();
  await loadObjects();
}

async function onS3KeyChange() {
  const val = $('#s3KeySelect').value;
  try {
    await api('/api/s3-key', {
      method: 'POST',
      body: JSON.stringify({ keyId: val === 'auto' ? null : val, bucket: state.objBucket }),
    });
    await syncS3KeyContext();
    await loadObjects();
    toast(val === 'auto' ? 'Đã chuyển sang tự động chọn key theo bucket.' : 'Đã chuyển Access Key S3.', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

function setObjView(mode) {
  state.objView = mode;
  localStorage.setItem('garage-ui-objview', mode);
  $('#viewListBtn').classList.toggle('active', mode === 'list');
  $('#viewGridBtn').classList.toggle('active', mode === 'grid');
  if (state.lastObjData) renderObjects(state.lastObjData);
}

function renderBreadcrumb() {
  const parts = state.objPrefix.split('/').filter(Boolean);
  let html = `
    <button class="crumb-btn ${parts.length === 0 ? 'current' : ''}" type="button" onclick="goPrefix('')">
      <i data-lucide="archive"></i> ${esc(state.objBucket || 'Bucket')}
    </button>`;
  let acc = '';
  parts.forEach((p, i) => {
    acc += p + '/';
    const isLast = i === parts.length - 1;
    html += `<span class="crumb-sep">/</span>
      <button class="crumb-btn ${isLast ? 'current' : ''}" type="button" onclick="goPrefix('${escJs(acc)}')">${esc(p)}</button>`;
  });
  $('#breadcrumb').innerHTML = html;
  refreshIcons();
}

function goPrefix(prefix) {
  state.objPrefix = prefix;
  state.objSelected.clear();
  updateBulkBar();
  loadObjects();
}

function objKindIcon(kind) {
  const map = {
    image: 'image',
    video: 'film',
    audio: 'music',
    pdf: 'file-text',
    text: 'file-code',
    archive: 'file-archive',
  };
  return map[kind] || 'file';
}

async function loadObjects() {
  if (!state.objBucket) return;
  renderBreadcrumb();
  const seq = ++state.objReqSeq;
  const search = ($('#objSearch')?.value || '').trim();

  if (state.s3 && !state.s3.configured) {
    $('#objectList').innerHTML = '';
    $('#objectEmpty').classList.add('hidden');
    return;
  }

  $('#objectEmpty').classList.add('hidden');
  $('#objectList').innerHTML = `<div class="empty-state" style="padding:36px 20px"><p class="empty-desc">Đang tải danh sách file…</p></div>`;

  try {
    const data = await api(
      `/api/objects?bucket=${encodeURIComponent(state.objBucket)}&prefix=${encodeURIComponent(state.objPrefix)}&search=${encodeURIComponent(search)}`
    );
    if (seq !== state.objReqSeq) return; // Bỏ kết quả cũ nếu có request mới hơn
    state.lastObjData = data;
    renderObjects(data);
  } catch (e) {
    if (seq !== state.objReqSeq) return;
    state.lastObjData = null;
    $('#objectList').innerHTML = `
      <div class="empty-state">
        <div class="empty-icon" style="color:var(--danger);border-color:var(--danger-border);background:var(--danger-soft)"><i data-lucide="lock"></i></div>
        <p class="empty-title">Không thể đọc danh sách file</p>
        <p class="empty-desc">${esc(e.message)}</p>
      </div>`;
    $('#objectEmpty').classList.add('hidden');
    refreshIcons();
  }
}

function renderObjects(data) {
  const folders = data.folders || [];
  const files = data.files || [];
  const total = folders.length + files.length;

  $('#viewListBtn').classList.toggle('active', state.objView === 'list');
  $('#viewGridBtn').classList.toggle('active', state.objView === 'grid');

  if (!total) {
    $('#objectList').innerHTML = '';
    $('#objectEmpty').classList.remove('hidden');
    const search = ($('#objSearch')?.value || '').trim();
    $('#objectEmptyTitle').textContent = search ? 'Không tìm thấy file phù hợp' : 'Thư mục này đang trống';
    $('#objectEmptyDesc').textContent = search
      ? `Không có file nào khớp từ khóa “${search}”.`
      : 'Kéo thả file vào khung này hoặc nhấn “Tải lên” để thêm dữ liệu.';
    refreshIcons();
    return;
  }

  $('#objectEmpty').classList.add('hidden');

  if (state.objView === 'grid') {
    const tiles = [
      ...folders.map((f) => {
        const checked = state.objSelected.has(f.key);
        return `
          <div class="obj-tile" onclick="goPrefix('${escJs(f.key)}')">
            <div class="obj-tile-preview" style="color:var(--warn)">
              <input class="obj-tile-check" type="checkbox" ${checked ? 'checked' : ''} onclick="event.stopPropagation(); toggleObjSelect('${escJs(f.key)}', this.checked)" />
              <i data-lucide="folder"></i>
            </div>
            <div class="obj-tile-body">
              <span class="obj-name truncate" title="${esc(f.name)}">${esc(f.name)}</span>
              <div class="obj-tile-foot">
                <span>Thư mục</span>
                <button class="toast-close" type="button" onclick="event.stopPropagation(); deleteObject('${escJs(f.key)}', true)" data-tip="Xóa"><i data-lucide="trash-2"></i></button>
              </div>
            </div>
          </div>`;
      }),
      ...files.map((f) => {
        const checked = state.objSelected.has(f.key);
        const previewUrl = `/api/objects/preview?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(f.key)}`;
        return `
          <div class="obj-tile" onclick="handleObjectClick('${escJs(f.key)}','${escJs(f.kind)}',${f.size})">
            <div class="obj-tile-preview">
              <input class="obj-tile-check" type="checkbox" ${checked ? 'checked' : ''} onclick="event.stopPropagation(); toggleObjSelect('${escJs(f.key)}', this.checked)" />
              ${f.isImage
                ? `<img src="${previewUrl}" alt="${esc(f.name)}" loading="lazy" />`
                : `<i data-lucide="${objKindIcon(f.kind)}" style="color:var(--accent-text)"></i>`}
            </div>
            <div class="obj-tile-body">
              <span class="obj-name truncate" title="${esc(f.key)}">${esc(f.name)}</span>
              <div class="obj-tile-foot">
                <span class="tabular">${fmtBytes(f.size)}</span>
                <div style="display:flex;gap:3px">
                  <button class="toast-close" type="button" onclick="event.stopPropagation(); downloadObject('${escJs(f.key)}')" data-tip="Tải xuống"><i data-lucide="download"></i></button>
                  <button class="toast-close" type="button" onclick="event.stopPropagation(); deleteObject('${escJs(f.key)}', false)" data-tip="Xóa"><i data-lucide="trash-2"></i></button>
                </div>
              </div>
            </div>
          </div>`;
      }),
    ];
    $('#objectList').innerHTML = `<div class="obj-grid">${tiles.join('')}</div>`;
    refreshIcons();
    return;
  }

  // List Table View
  const allKeys = [...folders.map((f) => f.key), ...files.map((f) => f.key)];
  const allChecked = allKeys.length > 0 && allKeys.every((k) => state.objSelected.has(k));

  const rows = [
    ...folders.map((f) => `
      <tr onclick="goPrefix('${escJs(f.key)}')">
        <td class="col-check" onclick="event.stopPropagation()">
          <input type="checkbox" ${state.objSelected.has(f.key) ? 'checked' : ''} onchange="toggleObjSelect('${escJs(f.key)}', this.checked)" />
        </td>
        <td>
          <div class="obj-cell">
            <div class="obj-icon folder"><i data-lucide="folder"></i></div>
            <div style="min-width:0">
              <span class="obj-name truncate">${esc(f.name)}</span>
              <span class="obj-sub">Thư mục</span>
            </div>
          </div>
        </td>
        <td class="col-num">—</td>
        <td class="col-num hide-sm">—</td>
        <td class="col-act" onclick="event.stopPropagation()">
          <div class="icon-bar" style="justify-content:flex-end">
            <button class="icon-btn sm danger" type="button" onclick="deleteObject('${escJs(f.key)}', true)" data-tip="Xóa thư mục">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </td>
      </tr>`),
    ...files.map((f) => {
      const previewUrl = `/api/objects/preview?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(f.key)}`;
      const canPreview = ['image', 'video', 'audio', 'pdf', 'text'].includes(f.kind);
      return `
        <tr onclick="handleObjectClick('${escJs(f.key)}','${escJs(f.kind)}',${f.size})">
          <td class="col-check" onclick="event.stopPropagation()">
            <input type="checkbox" ${state.objSelected.has(f.key) ? 'checked' : ''} onchange="toggleObjSelect('${escJs(f.key)}', this.checked)" />
          </td>
          <td>
            <div class="obj-cell">
              ${f.isImage
                ? `<img class="obj-thumb" src="${previewUrl}" alt="" loading="lazy" />`
                : `<div class="obj-icon ${esc(f.kind)}"><i data-lucide="${objKindIcon(f.kind)}"></i></div>`}
              <div style="min-width:0">
                <span class="obj-name truncate">${esc(f.name)}</span>
                <span class="obj-sub mono truncate">${esc(f.key)}</span>
              </div>
            </div>
          </td>
          <td class="col-num">${fmtBytes(f.size)}</td>
          <td class="col-num hide-sm">${fmtDate(f.lastModified)}</td>
          <td class="col-act" onclick="event.stopPropagation()">
            <div class="icon-bar" style="justify-content:flex-end">
              ${canPreview ? `<button class="icon-btn sm" type="button" onclick="openPreview('${escJs(f.key)}','${escJs(f.kind)}',${f.size})" data-tip="Xem trước"><i data-lucide="eye"></i></button>` : ''}
              <button class="icon-btn sm" type="button" onclick="copyString('${escJs(f.key)}','Đã sao chép Object Key.')" data-tip="Chép key"><i data-lucide="copy"></i></button>
              <button class="icon-btn sm" type="button" onclick="downloadObject('${escJs(f.key)}')" data-tip="Tải xuống"><i data-lucide="download"></i></button>
              <button class="icon-btn sm danger" type="button" onclick="deleteObject('${escJs(f.key)}', false)" data-tip="Xóa file"><i data-lucide="trash-2"></i></button>
            </div>
          </td>
        </tr>`;
    }),
  ];

  $('#objectList').innerHTML = `
    <table class="obj-table">
      <thead>
        <tr>
          <th class="col-check"><input type="checkbox" ${allChecked ? 'checked' : ''} onchange="toggleAllObjSelect(this.checked)" /></th>
          <th>Tên</th>
          <th class="col-num">Kích thước</th>
          <th class="col-num hide-sm">Cập nhật</th>
          <th class="col-act">Thao tác</th>
        </tr>
      </thead>
      <tbody>${rows.join('')}</tbody>
    </table>`;
  refreshIcons();
}

function toggleObjSelect(key, checked) {
  if (checked) state.objSelected.add(key);
  else state.objSelected.delete(key);
  updateBulkBar();
}

function toggleAllObjSelect(checked) {
  const data = state.lastObjData;
  if (!data) return;
  const all = [...(data.folders || []).map((f) => f.key), ...(data.files || []).map((f) => f.key)];
  if (checked) all.forEach((k) => state.objSelected.add(k));
  else state.objSelected.clear();
  updateBulkBar();
  renderObjects(data);
}

function clearObjSelection() {
  state.objSelected.clear();
  updateBulkBar();
  if (state.lastObjData) renderObjects(state.lastObjData);
}

function updateBulkBar() {
  const n = state.objSelected.size;
  $('#bulkBar').classList.toggle('hidden', n === 0);
  $('#bulkCount').innerHTML = `Đã chọn <strong>${n}</strong> mục`;
}

function handleObjectClick(key, kind, size) {
  if (['image', 'video', 'audio', 'pdf', 'text'].includes(kind)) {
    openPreview(key, kind, size);
  } else {
    downloadObject(key);
  }
}

async function openPreview(key, kind, size) {
  const name = key.split('/').pop();
  $('#previewTitle').innerHTML = `<i data-lucide="${objKindIcon(kind)}"></i> <span class="truncate">${esc(name)}</span>`;
  $('#previewMeta').innerHTML = `<span class="mono truncate">${esc(state.objBucket)}/${esc(key)}</span><span class="tabular">${fmtBytes(size)}</span>`;
  $('#previewCopyBtn').onclick = () => copyString(key, 'Đã sao chép Object Key.');
  $('#previewDownloadBtn').onclick = () => downloadObject(key);

  const stage = $('#previewStage');
  const url = `/api/objects/preview?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(key)}`;

  if (kind === 'image') {
    stage.innerHTML = `<img src="${url}" alt="${esc(name)}" />`;
  } else if (kind === 'video') {
    stage.innerHTML = `<video src="${url}" controls autoplay></video>`;
  } else if (kind === 'audio') {
    stage.innerHTML = `<audio src="${url}" controls style="width:85%"></audio>`;
  } else if (kind === 'pdf') {
    stage.innerHTML = `<iframe src="${url}" title="${esc(name)}"></iframe>`;
  } else if (kind === 'text') {
    stage.innerHTML = `<pre>Đang tải nội dung…</pre>`;
    openDialog('previewDialog');
    try {
      const res = await api(`/api/objects/text?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(key)}`);
      stage.innerHTML = `<pre>${esc(res.text)}${res.truncated ? '\n\n--- Đã cắt bớt (chỉ hiển thị 256 KB đầu) ---' : ''}</pre>`;
    } catch (e) {
      stage.innerHTML = `<pre style="color:var(--danger)">${esc(e.message)}</pre>`;
    }
    return;
  }
  openDialog('previewDialog');
}

function openFolderDialog() {
  if (!state.objBucket) { toast('Hãy chọn hoặc tạo bucket trước.', 'warn'); return; }
  $('#newFolderName').value = '';
  $('#folderPathPreview').textContent = `Vị trí: ${state.objBucket}/${state.objPrefix}`;
  openDialog('folderDialog');
}

async function submitCreateFolder() {
  const name = $('#newFolderName').value.trim().replace(/^\/+|\/+$/g, '');
  if (!name) { toast('Vui lòng nhập tên thư mục.', 'warn'); return; }
  try {
    await api('/api/objects/folder', {
      method: 'POST',
      body: JSON.stringify({ bucket: state.objBucket, prefix: state.objPrefix, name }),
    });
    closeDialog('folderDialog');
    toast(`Đã tạo thư mục “${name}”.`, 'ok');
    await loadObjects();
  } catch (e) {
    toast(e.message, 'err');
  }
}

async function uploadFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length || !state.objBucket) return;
  const prog = $('#uploadProgress');
  prog.classList.remove('hidden');
  prog.textContent = `Đang tải lên ${files.length} file vào ${state.objBucket}/${state.objPrefix}…`;

  const form = new FormData();
  files.forEach((f) => form.append('files', f));
  try {
    const data = await api(
      `/api/objects/upload?bucket=${encodeURIComponent(state.objBucket)}&prefix=${encodeURIComponent(state.objPrefix)}`,
      { method: 'POST', body: form }
    );
    const ok = (data.uploaded || []).length;
    const fail = (data.failed || []).length;
    toast(fail ? `Tải lên ${ok} file thành công, ${fail} file lỗi.` : `Đã tải lên ${ok} file.`, fail ? 'warn' : 'ok');
    $('#uploadInput').value = '';
    await loadObjects();
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    prog.classList.add('hidden');
    prog.textContent = '';
  }
}

function downloadObject(key) {
  window.open(`/api/objects/download?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(key)}`, '_blank');
}

function deleteObject(key, isFolder) {
  askConfirm(
    isFolder ? 'Xóa thư mục?' : 'Xóa file?',
    isFolder
      ? `Thư mục “${key}” và toàn bộ file bên trong sẽ bị xóa vĩnh viễn khỏi bucket “${state.objBucket}”.`
      : `File “${key}” sẽ bị xóa vĩnh viễn khỏi bucket “${state.objBucket}”.`,
    async () => {
      try {
        await api(`/api/objects?bucket=${encodeURIComponent(state.objBucket)}&key=${encodeURIComponent(key)}`, { method: 'DELETE' });
        state.objSelected.delete(key);
        updateBulkBar();
        toast('Đã xóa thành công.', 'ok');
        await loadObjects();
      } catch (e) {
        toast(e.message, 'err');
      }
    }
  );
}

function deleteSelectedObjects() {
  const keys = Array.from(state.objSelected);
  if (!keys.length) return;
  askConfirm(
    `Xóa ${keys.length} mục đã chọn?`,
    `Toàn bộ ${keys.length} file / thư mục đã chọn trong bucket “${state.objBucket}” sẽ bị xóa vĩnh viễn.`,
    async () => {
      try {
        const res = await api('/api/objects/delete-batch', {
          method: 'POST',
          body: JSON.stringify({ bucket: state.objBucket, keys }),
        });
        state.objSelected.clear();
        updateBulkBar();
        toast(`Đã xóa ${res.deleted} object.`, 'ok');
        await loadObjects();
      } catch (e) {
        toast(e.message, 'err');
      }
    }
  );
}

/* ==========================================================================
   5. CLUSTER LAYOUT
   ========================================================================== */
async function loadLayout() {
  try {
    const [layoutRes, status] = await Promise.all([api('/api/layout'), api('/api/status')]);
    updateClusterChrome(status);
    const l = layoutRes.layout || {};
    const roles = l.roles || [];
    const staged = l.stagedRoleChanges || [];
    const totalCap = roles.reduce((s, r) => s + (Number(r.capacity) || 0), 0);
    const redundancy = l.parameters?.zoneRedundancy;
    const redLabel = typeof redundancy === 'string'
      ? redundancy
      : redundancy?.atLeast ? `Tối thiểu ${redundancy.atLeast} zone` : 'Mặc định';

    $('#layoutStats').innerHTML = [
      { icon: 'layers', color: 'indigo', label: 'Phiên bản Layout', val: `v${l.version ?? status.layoutVersion ?? 0}` },
      { icon: 'server', color: 'sky', label: 'Node lưu trữ', val: roles.length },
      { icon: 'hard-drive', color: 'emerald', label: 'Tổng dung lượng gán', val: fmtSIBytes(totalCap) },
      { icon: 'shield-check', color: 'amber', label: 'Zone Redundancy', val: redLabel },
    ].map((s) => `
      <div class="kpi-card" style="cursor:default">
        <div class="kpi-icon ${s.color}"><i data-lucide="${s.icon}"></i></div>
        <div class="kpi-body">
          <div class="kpi-val" style="font-size:19px">${esc(s.val)}</div>
          <div class="kpi-label">${s.label}</div>
        </div>
      </div>`).join('');

    const stagedTag = $('#layoutStagedTag');
    stagedTag.className = `badge ${staged.length ? 'badge-warn' : 'badge-ok'}`;
    stagedTag.textContent = staged.length ? `${staged.length} thay đổi chờ apply` : 'Đã áp dụng';

    const nodeMap = new Map((status.nodes || []).map((n) => [n.id, n]));
    const rows = (status.nodes || []).map((n) => {
      const r = roles.find((x) => x.id === n.id) || {};
      return `
        <tr>
          <td>
            <div style="font-weight:600">${esc(n.hostname || shortId(n.id))}</div>
            <div class="mono" style="font-size:11.5px;color:var(--muted)" title="${esc(n.id)}">${esc(shortId(n.id, 12, 8))}</div>
          </td>
          <td><span class="badge badge-accent">${esc(n.zone || r.zone || '—')}</span></td>
          <td class="tabular" style="font-weight:600">${fmtSIBytes(n.capacity || r.capacity || 0)}</td>
          <td class="tabular">${r.storedPartitions ?? '—'}</td>
          <td class="tabular">${n.dataTotal ? `${fmtBytes(n.dataAvail)} / ${fmtBytes(n.dataTotal)}` : '—'}</td>
          <td class="mono">${esc(n.version || '—')}</td>
          <td><span class="badge ${n.isUp ? 'badge-ok' : 'badge-bad'}"><span class="dot"></span> ${n.isUp ? 'Đang chạy' : 'Mất kết nối'}</span></td>
        </tr>`;
    }).join('');

    $('#layoutNodes').innerHTML = `
      <div class="table-wrap" style="border:0;border-radius:0">
        <table class="data-table">
          <thead>
            <tr>
              <th>Node</th>
              <th>Zone</th>
              <th>Dung lượng gán</th>
              <th>Partitions</th>
              <th>Ổ đĩa trống / Tổng</th>
              <th>Phiên bản</th>
              <th>Trạng thái</th>
            </tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="7" style="text-align:center;color:var(--muted)">Không có node nào.</td></tr>'}</tbody>
        </table>
      </div>`;
    refreshIcons();
  } catch (e) {
    toast(e.message, 'err');
  }
}

/* ==========================================================================
   Init & Event Wiring
   ========================================================================== */
function initDragDrop() {
  const card = $('#explorerCard');
  if (!card) return;
  let dragDepth = 0;
  card.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    card.classList.add('drag-over');
  });
  card.addEventListener('dragover', (e) => e.preventDefault());
  card.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) card.classList.remove('drag-over');
  });
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    card.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) uploadFiles(e.dataTransfer.files);
  });
}

let objSearchTimer = null;
function initEvents() {
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#refreshBtn').addEventListener('click', () => switchTab(state.tab));
  $('#copyEndpointBtn').addEventListener('click', () => {
    const ep = state.config.s3PublicEndpoint || `http://${location.hostname}:3900`;
    copyString(ep, `Đã sao chép S3 Endpoint: ${ep}`);
  });

  $('#menuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#sidebar').classList.add('open');
    $('#scrim').classList.add('show');
  });
  $('#scrim').addEventListener('click', closeSidebarMobile);

  $('#bucketSearch').addEventListener('input', renderBuckets);
  $('#keySearch').addEventListener('input', renderKeys);
  $('#objSearch').addEventListener('input', () => {
    clearTimeout(objSearchTimer);
    objSearchTimer = setTimeout(loadObjects, 260);
  });

  $('#confirmBtn').addEventListener('click', async () => {
    closeDialog('confirmDialog');
    if (state.confirmAction) {
      const fn = state.confirmAction;
      state.confirmAction = null;
      await fn();
    }
  });

  $$('.modal-backdrop').forEach((d) => {
    d.addEventListener('click', (e) => {
      if (e.target === d) d.classList.add('hidden');
    });
  });

  document.addEventListener('click', closeCSelect);
  window.addEventListener('resize', closeCSelect);
  $('#contentScroll').addEventListener('scroll', closeCSelect, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (activeCSelect) { closeCSelect(); return; }
      closeAllDialogs();
      closeSidebarMobile();
    }
  });

  initDragDrop();
}

(async function boot() {
  syncThemeIcon();
  initEvents();
  buildNav();
  await loadConfig();
  switchTab('dashboard');
})();
