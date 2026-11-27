import { fetchLive, SoopChat, bidFromUrl } from './soop.js';
import { loadFavorites, searchStreamers } from './finder.js';

const MAX_MSGS = 300;
const MAX_ALL = 600;
const POLL_MS = 30000;
const STORE_KEY = 'streamers';
const COLOR_KEY = 'colors';
const ALL = '__all__';

// 방송별 표시 색상 (라이트/다크 모두에서 읽히는 중간 톤)
const PALETTE = [
  '#e11d48', '#2563eb', '#16a34a', '#d97706', '#9333ea',
  '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'
];

/** bid -> entry */
const entries = new Map();
/** 전체 탭용: 모든 방송 채팅을 도착 순서대로 */
const allMsgs = [];
let colorMap = {};
/** 스트리머별 구독 뱃지 아이콘 URL (방송 탭에서 읽어와 저장) */
let subIcons = {};
/** 구독 뱃지 아이콘을 못 불러올 때 대신 쓰는 기본 아이콘 */
const FALLBACK_SUB_ICON =
  'data:image/svg+xml;charset=utf-8;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIGZpbGw9J25vbmUnIHZpZXdCb3g9JzAgMCAyNCAyNCc+PGNpcmNsZSBjeD0nMTInIGN5PScxMicgcj0nMTInIGZpbGw9JyNFRjU2NUYnLz48cGF0aCBzdHJva2U9JyNmZmYnIHN0cm9rZS13aWR0aD0nMS4xNycgZD0nTTE2LjggMTQuMDkyYy4yMjguMDQyLjQ0Ni4wNy42NTUuMDcgMS43NSAwIDIuNzA1LTEuMjIzIDIuNzA1LTIuNzExIDAtMS40ODktLjk1NS0yLjY5LTIuNzA1LTIuNjktLjE2OSAwLS4zNDUuMDItLjUyNS4wNDcnLz48cGF0aCBmaWxsPScjZmZmJyBzdHJva2U9JyNmZmYnIHN0cm9rZS1saW5lam9pbj0ncm91bmQnIHN0cm9rZS13aWR0aD0nLjk5MicgZD0nTTUuNDE4IDEzLjU4OGE1LjQ3MyA1LjQ3MyAwIDAgMCA1LjQ0NiA1LjAxNGMyLjM5MiAwIDQuNTczLTEuNTQ0IDUuMzcyLTMuNjg4LjExLS4yOTkuMzIzLTEuMTguMzIzLTEuNjI1VjcuNDQ1YS44NDMuODQzIDAgMCAwLS44NDMtLjg0M0g2LjI0MmEuODQzLjg0MyAwIDAgMC0uODQzLjg0M3Y1LjNsLjAxOS44NDNaJy8+PHBhdGggZmlsbD0nI0VGNTY1RicgZmlsbC1ydWxlPSdldmVub2RkJyBkPSdNMTEuNjMgOS4zNjdhLjc1Ny43NTcgMCAwIDAtMS4yOTggMGwtLjcxNSAxLjE5LTEuMzUuMzEyYS43NTkuNzU5IDAgMCAwLS40IDEuMjM2bC45MDggMS4wNDgtLjEyIDEuMzgyYS43NTcuNzU3IDAgMCAwIDEuMDUuNzY0bDEuMjc2LS41NDEgMS4yNzYuNTRhLjc1Ny43NTcgMCAwIDAgMS4wNS0uNzYzbC0uMTItMS4zODIuOTA4LTEuMDQ4YS43NTkuNzU5IDAgMCAwLS40MDEtMS4yMzZsLTEuMzUtLjMxMy0uNzE1LTEuMTg5WicgY2xpcC1ydWxlPSdldmVub2RkJy8+PC9zdmc+';
/** 방송 페이지 호스트 (사용자가 쓰는 쪽을 기억) */
let playHost = 'play.sooplive.co.kr';
/** 채팅 전송용으로 우리가 직접 연 백그라운드 방송 탭: 아이디(소문자) -> { tabId, timer } */
const sendTabs = new Map();
const SEND_TAB_IDLE_MS = 3 * 60 * 1000;
/** 최근 추가한 스트리머 [{ bid, nick }] (최신순) */
let recent = [];
const RECENT_KEY = 'recent';
const RECENT_MAX = 20;
const SUBICON_KEY = 'subIcons';
const NICK_KEY = 'nicks';
/** 스트리머 아이디 -> 닉네임 (오프라인일 때도 닉네임으로 보이게 저장) */
let nickMap = {};
let selected = null;
let currentTabBid = null;

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const $ = (id) => document.getElementById(id);
const el = {
  form: $('addForm'), input: $('addInput'), err: $('addError'), tabs: $('tabs'),
  chat: $('chat'), notices: $('notices'), empty: $('empty'),
  suggestMenu: $('suggestMenu'),
  gear: $('gearBtn'), settings: $('settings'), topBtn: $('topBtn'),
  setSub: $('setSub'), setFan: $('setFan'), setVip: $('setVip'),
  markAvatar: $('markAvatar'), markBar: $('markBar'), markTag: $('markTag'),
  tabColors: $('tabColors'), themeSystem: $('themeSystem'), themeLight: $('themeLight'), themeDark: $('themeDark'),
  send: $('sendForm'), sendInput: $('sendInput'), sendBtn: $('sendBtn'), sendMsg: $('sendMsg'), sendTarget: $('sendTarget')
};

// 항상 팝업 창으로만 열린다.
const isPopup = true;

// ───────────── 설정 ─────────────
const DEFAULT_SETTINGS = { badgeSub: true, badgeFan: true, badgeVip: true, allMark: 'avatar', theme: 'system' };
let settings = { ...DEFAULT_SETTINGS };
// 뱃지 종류(soop.js 의 cls) → 설정 키
const BADGE_SETTING = { sub: 'badgeSub', fanb: 'badgeFan', vip: 'badgeVip' };

// ───────────── 테마 (시스템 / 라이트 / 다크) ─────────────
function themeMode() {
  return settings.theme === 'light' || settings.theme === 'dark' ? settings.theme : 'system';
}
function isDark() {
  const t = themeMode();
  return t === 'dark' || (t === 'system' && dark.matches);
}
function applyTheme() {
  const t = themeMode();
  for (const d of [document, pipWin && pipWin.document]) {
    if (!d) continue;
    if (t === 'system') d.documentElement.removeAttribute('data-theme');
    else d.documentElement.setAttribute('data-theme', t);
  }
}
dark.addEventListener('change', () => {
  if (themeMode() === 'system') renderChat();
});

async function loadSettings() {
  const data = await chrome.storage.local.get('settings');
  settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
}
function saveSettings() {
  return chrome.storage.local.set({ settings });
}
// 설정 > 탭 색상: 스트리머마다 색 선택 (바꾸면 바로 탭에 반영되고 저장된다)
let tabColorsKey = '';
function renderColorSettings() {
  const list = [...entries.values()];
  const key = list.map((e) => `${e.bid}|${e.nick || ''}`).join(',');
  if (key === tabColorsKey) return;
  tabColorsKey = key;
  el.tabColors.replaceChildren();
  if (!list.length) {
    const none = document.createElement('span');
    none.className = 'none';
    none.textContent = '추가된 스트리머가 없습니다';
    el.tabColors.append(none);
    return;
  }
  for (const e of list) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'color';
    input.value = /^#[0-9a-f]{6}$/i.test(e.color) ? e.color : '#2563eb';
    input.addEventListener('input', () => {
      e.color = input.value;
      renderTabs();
    });
    input.addEventListener('change', async () => {
      e.color = input.value;
      await persist();
      renderTabs();
      renderChat();
    });
    label.append(input, document.createTextNode(e.nick || e.bid));
    el.tabColors.append(label);
  }
}

function syncSettingsUi() {
  el.setSub.checked = settings.badgeSub !== false;
  el.setFan.checked = settings.badgeFan !== false;
  el.setVip.checked = settings.badgeVip !== false;
  const mk = ['bar', 'tag'].includes(settings.allMark) ? settings.allMark : 'avatar';
  el.markAvatar.checked = mk === 'avatar';
  el.markBar.checked = mk === 'bar';
  el.markTag.checked = mk === 'tag';
  const th = themeMode();
  el.themeSystem.checked = th === 'system';
  el.themeLight.checked = th === 'light';
  el.themeDark.checked = th === 'dark';
  applyTheme();
}

for (const [input, val] of [[el.markAvatar, 'avatar'], [el.markBar, 'bar'], [el.markTag, 'tag']]) {
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    settings.allMark = val;
    await saveSettings();
    renderChat();
  });
}

for (const [input, val] of [[el.themeSystem, 'system'], [el.themeLight, 'light'], [el.themeDark, 'dark']]) {
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    settings.theme = val;
    applyTheme();
    await saveSettings();
    renderChat();
  });
}

el.gear.addEventListener('click', () => {
  const open = el.settings.hidden;
  if (open) renderColorSettings();
  el.settings.hidden = !open;
  el.gear.setAttribute('aria-expanded', String(open));
});
for (const [input, key] of [[el.setSub, 'badgeSub'], [el.setFan, 'badgeFan'], [el.setVip, 'badgeVip']]) {
  input.addEventListener('change', async () => {
    settings[key] = input.checked;
    await saveSettings();
    renderChat();
  });
}

// 다른 창(사이드패널/팝업)에서 바꾼 설정도 반영
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const next = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
  const badgesChanged = ['badgeSub', 'badgeFan', 'badgeVip', 'allMark', 'theme'].some((k) => next[k] !== settings[k]);
  settings = next;
  syncSettingsUi();
  if (badgesChanged) renderChat();
});

// ───────────── 팝업: 위치/크기 기억 + 항상 위 ─────────────
let pipWin = null;
let pipNodes = [];
let pipHolder = null;
let popupWinId = null;     // 항상 위를 켜는 동안 최소화해 두는 원래 팝업 창
let popupPrevState = 'normal';

function setTopButton(on) {
  el.topBtn.setAttribute('aria-pressed', String(on));
  el.topBtn.title = on ? '항상 위 끄기' : '항상 위에 띄우기';
}

function showNote(text) {
  el.err.textContent = text;
  el.err.hidden = false;
}

// 확장프로그램 API에는 일반 창을 "항상 위"로 만드는 기능이 없다.
// 대신 브라우저의 Document Picture-in-Picture 창을 쓴다. 이 창은 다른 창 위에 항상 떠 있다.
async function toggleOnTop() {
  if (pipWin) { pipWin.close(); return; }
  if (!('documentPictureInPicture' in window)) {
    showNote('이 브라우저에서는 항상 위 기능을 쓸 수 없습니다 (크롬 116 이상 필요)');
    return;
  }
  try {
    pipWin = await window.documentPictureInPicture.requestWindow({
      width: Math.max(320, window.innerWidth),
      height: Math.max(400, window.innerHeight)
    });
  } catch (err) {
    pipWin = null;
    showNote(`항상 위 창을 열지 못했습니다: ${err && err.message ? err.message : err}`);
    return;
  }
  el.err.hidden = true;

  for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
    const copy = pipWin.document.createElement('link');
    copy.rel = 'stylesheet';
    copy.href = link.href;
    pipWin.document.head.append(copy);
  }
  pipWin.document.title = 'SOOP 채팅';
  applyTheme();
  pipWin.document.addEventListener('keydown', onSendHotkey);
  pipWin.document.addEventListener('click', onDocClickCloseRecent);
  pipWin.document.addEventListener('keydown', onDocKeyCloseRecent);

  pipNodes = [...document.body.children].filter((n) => n.tagName !== 'SCRIPT');
  pipHolder = document.createElement('div');
  pipHolder.className = 'empty';
  pipHolder.textContent = '항상 위 창에서 표시 중입니다. 그 창을 닫으면 여기로 돌아옵니다.';
  pipWin.document.body.append(...pipNodes);
  document.body.append(pipHolder);
  el.chat.scrollTop = el.chat.scrollHeight;
  setTopButton(true);

  // 원래 팝업은 최소화해서, 팝업 자체가 고정된 것처럼 보이게 한다.
  try {
    const w = await chrome.windows.getCurrent();
    popupWinId = w.id;
    popupPrevState = w.state === 'maximized' ? 'maximized' : 'normal';
    await chrome.windows.update(w.id, { state: 'minimized' });
  } catch (_) {
    popupWinId = null;
  }

  pipWin.addEventListener('pagehide', () => {
    // 항상 위 창을 닫으면 원래 팝업을 다시 꺼낸다.
    if (popupWinId !== null) {
      chrome.windows.update(popupWinId, { state: popupPrevState, focused: true }).catch(() => {});
      popupWinId = null;
    }
    document.body.prepend(...pipNodes);
    if (pipHolder) pipHolder.remove();
    pipHolder = null;
    pipNodes = [];
    pipWin = null;
    setTopButton(false);
    el.chat.scrollTop = el.chat.scrollHeight;
  });
}

if (isPopup) {
  el.topBtn.hidden = false;
  el.topBtn.addEventListener('click', toggleOnTop);

  let boundsTimer = null;
  const saveBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      chrome.storage.local.set({
        popupBounds: {
          left: window.screenX, top: window.screenY,
          width: window.outerWidth, height: window.outerHeight
        }
      });
    }, 400);
  };
  window.addEventListener('resize', saveBounds);
  window.addEventListener('pagehide', saveBounds);
  setInterval(saveBounds, 5000); // 창 이동은 이벤트가 없어서 가끔 저장
}

// ───────────── 색상 ─────────────
function pickColor(bid) {
  if (colorMap[bid]) return colorMap[bid];
  const used = new Set([...entries.values()].map((e) => e.color));
  const free = PALETTE.find((c) => !used.has(c));
  if (free) return free;
  let h = 0;
  for (const ch of bid) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// 닉네임 색: 유저마다 고정된 랜덤 색 (같은 사람은 항상 같은 색)
function randomNickColor(key) {
  let h = 2166136261;
  for (const ch of String(key)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const hue = h % 360;
  return `hsl(${hue} 70% ${isDark() ? 68 : 40}%)`;
}

// ───────────── 저장 ─────────────
async function loadSaved() {
  const data = await chrome.storage.local.get([STORE_KEY, COLOR_KEY, SUBICON_KEY, RECENT_KEY, NICK_KEY, 'playHost']);
  if (data.playHost === 'play.sooplive.com' || data.playHost === 'play.sooplive.co.kr') playHost = data.playHost;
  recent = Array.isArray(data[RECENT_KEY])
    ? data[RECENT_KEY].filter((r) => r && typeof r.bid === 'string').slice(0, RECENT_MAX)
    : [];
  nickMap = (data[NICK_KEY] && typeof data[NICK_KEY] === 'object') ? data[NICK_KEY] : {};
  subIcons = (data[SUBICON_KEY] && typeof data[SUBICON_KEY] === 'object') ? data[SUBICON_KEY] : {};
  colorMap = (data[COLOR_KEY] && typeof data[COLOR_KEY] === 'object') ? data[COLOR_KEY] : {};
  const list = Array.isArray(data[STORE_KEY]) ? data[STORE_KEY] : [];
  for (const bid of list) ensureEntry(bid, { saved: true });
}
function persist() {
  const saved = [...entries.values()].filter((e) => e.saved);
  const colors = {};
  for (const e of saved) colors[e.bid] = e.color;
  colorMap = colors;
  return chrome.storage.local.set({ [STORE_KEY]: saved.map((e) => e.bid), [COLOR_KEY]: colors });
}

// ───────────── 엔트리 관리 ─────────────
// 저장해 둔 닉네임 → 최근 추가 목록의 닉네임 → 없으면 아이디
function knownNick(bid) {
  const low = bid.toLowerCase();
  if (nickMap[bid]) return nickMap[bid];
  if (nickMap[low]) return nickMap[low];
  const r = recent.find((x) => x.bid.toLowerCase() === low);
  return (r && r.nick && r.nick !== r.bid) ? r.nick : bid;
}

// 닉네임이 바뀌었을 때 저장하고, 보내기 드롭다운/입력창 문구에 바로 반영
function rememberNick(e) {
  if (!e.nick || e.nick === e.bid || nickMap[e.bid] === e.nick) return;
  nickMap[e.bid] = e.nick;
  chrome.storage.local.set({ [NICK_KEY]: nickMap });
  refreshSendLabels();
}

function refreshSendLabels() {
  for (const opt of el.sendTarget.options) {
    const x = entries.get(opt.value);
    if (x) opt.textContent = x.nick || x.bid;
  }
  const bid = currentSendBid();
  const e = bid && entries.get(bid);
  if (e && !el.sendInput.disabled) el.sendInput.placeholder = `${e.nick || e.bid}에게 채팅 보내기`;
}

function ensureEntry(bid, opts = {}) {
  let e = entries.get(bid);
  if (!e) {
    e = {
      bid, nick: knownNick(bid), title: '', online: false, status: 'checking',
      saved: !!opts.saved, temp: !!opts.temp, color: pickColor(bid),
      chat: null, msgs: [], unread: 0, connecting: false, retryTimer: null
    };
    entries.set(bid, e);
  } else {
    if (opts.saved) { e.saved = true; e.temp = false; }
  }
  return e;
}

function statusText(e) {
  switch (e.status) {
    case 'checking': return '확인 중…';
    case 'offline': return '오프라인';
    case 'adult': return '19금 방송 (연령 인증 필요)';
    case 'connecting': return '채팅 연결 중…';
    case 'connected': return '채팅 연결됨';
    case 'disconnected': return '연결 끊김 · 재시도 대기';
    case 'error': return e.error || '오류';
    default: return '';
  }
}

function pushMsg(e, msg) {
  e.msgs.push(msg);
  if (e.msgs.length > MAX_MSGS) e.msgs.splice(0, e.msgs.length - MAX_MSGS);
  if (!subIcons[e.bid] && msg.badges && msg.badges.some((b) => b.cls === 'sub') && Date.now() - (e.subScanAt || 0) > 20000) {
    e.subScanAt = Date.now();
    scanSubIcon(e);
  }
  allMsgs.push({ bid: e.bid, m: msg });
  if (allMsgs.length > MAX_ALL) allMsgs.splice(0, allMsgs.length - MAX_ALL);

  if (selected === e.bid) appendMsgDom(msgNode(msg, e, false), MAX_MSGS);
  else if (selected === ALL) appendMsgDom(msgNode(msg, e, true), MAX_ALL);
}

async function refresh(e) {
  let live;
  try {
    live = await fetchLive(e.bid);
  } catch (err) {
    if (!e.online) { e.status = 'error'; e.error = err.message; }
    renderTabs(); renderInfo();
    return;
  }
  if (live.online) {
    e.online = true;
    e.nick = live.nick || e.bid;
    rememberNick(e);
    updateRecentNick(e);
    e.title = live.title || '';
    if (!e.chat && !e.connecting) connect(e, live);
    else if (e.status === 'checking') e.status = e.chat ? 'connected' : 'connecting';
  } else {
    e.online = false;
    e.title = live.title || '';
    e.status = live.adult ? 'adult' : 'offline';
    if (e.chat) { e.chat.close(); e.chat = null; }
  }
  renderTabs(); renderInfo();
}

function connect(e, live) {
  e.connecting = true;
  e.status = 'connecting';
  e.entered = false;
  let chat;
  try {
    chat = new SoopChat(live, {
      onEnter() {
        e.connecting = false;
        e.status = 'connected';
        pushMsg(e, { kind: 'local', text: '채팅방에 연결되었습니다' });
        renderTabs(); renderInfo();
      },
      onChat(m) { pushMsg(e, { kind: 'chat', ...m }); },
      onEvent(ev) {
        // 공지는 채팅에 섞지 않고 맨 위 고정 배너로 보여준다.
        if (ev.kind === 'notice') {
          e.notice = ev.text;
          renderNotices();
          return;
        }
        pushMsg(e, { kind: ev.kind, text: ev.text, img: ev.img });
      },
      onClose(reason) {
        if (e.chat !== chat) return;
        e.chat = null;
        e.connecting = false;
        if (reason === 'user') return;
        e.status = 'disconnected';
        pushMsg(e, { kind: 'local', text: '연결이 끊어졌습니다' });
        renderTabs(); renderInfo();
        clearTimeout(e.retryTimer);
        e.retryTimer = setTimeout(() => { if (entries.has(e.bid)) refresh(e); }, 3000);
      }
    });
    e.chat = chat;
    chat.connect();
  } catch (err) {
    e.chat = null;
    e.connecting = false;
    e.status = 'error';
    e.error = err.message;
  }
  // 입장 응답이 오지 않는 경우 대비
  setTimeout(() => {
    if (e.chat === chat && e.status === 'connecting') {
      chat.close();
      e.chat = null;
      e.connecting = false;
      e.status = 'disconnected';
      renderTabs(); renderInfo();
    }
  }, 15000);
}

function removeEntry(bid) {
  const e = entries.get(bid);
  if (!e) return;
  clearTimeout(e.retryTimer);
  if (e.chat) { e.chat.close(); e.chat = null; }
  entries.delete(bid);
  for (let i = allMsgs.length - 1; i >= 0; i--) if (allMsgs[i].bid === bid) allMsgs.splice(i, 1);
  if (selected === bid) selected = entries.size ? ALL : null;
  persist();
  renderAll();
}

// ───────────── 현재 탭 감지 ─────────────
// SOOP 방송 탭이 아니면(다른 사이트, 팝업 창 자신 등) 아무것도 바꾸지 않는다.
function syncFromTab(tab) {
  applyBid(bidFromUrl((tab && tab.url) || ''));
}

// 시작할 때: 열려 있는 모든 창의 활성 탭 중 SOOP 방송 탭을 찾는다.
async function syncAllActive() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ active: true }); } catch (_) {}
  for (const t of tabs) {
    const bid = bidFromUrl(t.url || '');
    if (bid) { applyBid(bid); return; }
  }
}

function applyBid(bid) {
  if (!bid || bid === currentTabBid) return;

  currentTabBid = bid;

  const e = ensureEntry(bid, { temp: !entries.has(bid) });
  selected = bid;
  e.unread = 0;
  renderAll();
  refresh(e);
}

// 열려 있는 SOOP 방송 탭을 전부 목록에 올린다. (탭이 닫히면, 고정하지 않은 방송은 목록에서 빠진다)
let syncTimer = null;
function scheduleSyncOpen() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncOpenBroadcasts, 300);
}

async function syncOpenBroadcasts() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ['*://play.sooplive.co.kr/*', '*://play.sooplive.com/*'] });
  } catch (_) { return; }

  const open = new Map(); // 소문자 아이디 -> 아이디
  for (const t of tabs) {
    const bid = bidFromUrl(t.url || '');
    if (bid && !open.has(bid.toLowerCase())) open.set(bid.toLowerCase(), bid);
    try {
      const host = new URL(t.url).hostname;
      if (host !== playHost && (host === 'play.sooplive.com' || host === 'play.sooplive.co.kr')) {
        playHost = host;
        chrome.storage.local.set({ playHost });
      }
    } catch (_) {}
  }

  let changed = false;
  const added = [];
  for (const [low, bid] of open) {
    const exists = [...entries.keys()].some((k) => k.toLowerCase() === low);
    if (!exists) {
      added.push(ensureEntry(bid, { temp: true }));
      changed = true;
    }
  }
  for (const e of [...entries.values()]) {
    if (e.temp && !e.saved && !open.has(e.bid.toLowerCase())) {
      removeEntry(e.bid);
      changed = true;
    }
  }
  if (!changed) return;
  if (!selected && entries.size) selected = ALL;
  renderAll();
  for (const e of added) refresh(e);
}

// ───────────── 렌더링 ─────────────
function dotClass(e) {
  if (e.status === 'connected') return 'dot on';
  if (e.status === 'connecting' || e.status === 'disconnected' || e.status === 'checking') return 'dot wait';
  return 'dot';
}

// 프로필 사진: https://stimg.sooplive.com/LOGO/아이디앞2글자/아이디/아이디.jpg
function profileUrl(bid) {
  return `https://stimg.sooplive.com/LOGO/${bid.slice(0, 2)}/${bid}/${bid}.jpg`;
}

// 방송 중이면(19금 방송 포함) true. 방송 중이 아니면 프로필 사진이 흑백 + 정지(gif) 상태가 된다.
function isLive(e) {
  return e.online || e.status === 'adult';
}

/** 오프라인 프로필 사진의 첫 프레임(정지 이미지) 캐시: 아이디 -> dataURL */
const frozenAvatars = new Map();

/** gif 같은 움직이는 이미지를 첫 프레임으로 고정한다. 실패하면 원본을 그대로 둔다. */
async function freezeImg(img, bid) {
  try {
    let url = frozenAvatars.get(bid);
    if (!url) {
      const res = await fetch(profileUrl(bid));
      if (!res.ok) return;
      const bmp = await createImageBitmap(await res.blob());
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close && bmp.close();
      url = c.toDataURL('image/png');
      frozenAvatars.set(bid, url);
    }
    if (img.isConnected) img.src = url;
  } catch { /* 고정 실패 시 원본 유지 */ }
}

function makeAvatar(e) {
  const live = isLive(e);
  const wrap = document.createElement('span');
  wrap.className = 'avatar' + (live ? '' : ' off');
  const img = document.createElement('img');
  img.src = frozenAvatars.get(e.bid) || profileUrl(e.bid);
  img.alt = '';
  img.draggable = false;
  img.addEventListener('error', () => {
    img.remove();
    wrap.classList.add('noimg');
    wrap.textContent = (e.nick || e.bid).slice(0, 1);
  });
  wrap.append(img);
  if (!live && !frozenAvatars.has(e.bid)) queueMicrotask(() => freezeImg(img, e.bid));
  return wrap;
}

function makeTab(active, onSelect) {
  const tab = document.createElement('div');
  tab.className = 'tab' + (active ? ' active' : '');
  tab.setAttribute('role', 'button');
  tab.tabIndex = 0;
  tab.addEventListener('click', onSelect);
  tab.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onSelect(); } });
  return tab;
}

function renderTabs() {
  el.tabs.replaceChildren();
  if (entries.size > 0) {
    const live = [...entries.values()].filter((e) => e.status === 'connected').length;
    const tab = makeTab(selected === ALL, () => selectEntry(ALL));
    tab.classList.add('all');
    const name = document.createElement('span');
    name.textContent = '전체';
    const cnt = document.createElement('span');
    cnt.className = 'cur';
    cnt.textContent = `${live}/${entries.size}`;
    tab.append(name, cnt);
    el.tabs.append(tab);
  }
  for (const e of entries.values()) {
    const tab = makeTab(selected === e.bid, () => selectEntry(e.bid));
    tab.style.setProperty('--c', e.color);
    const name = document.createElement('span');
    name.textContent = e.nick || e.bid;
    // 삭제(×) 버튼은 탭에 마우스를 올리면 프로필 사진 위에 겹쳐서 나타난다 (탭 너비는 그대로)
    const av = document.createElement('span');
    av.className = 'tab-av';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tab-btn tab-del';
    del.title = '삭제';
    del.setAttribute('aria-label', `${e.nick || e.bid} 삭제`);
    del.textContent = '×';
    del.addEventListener('click', (ev) => { ev.stopPropagation(); removeEntry(e.bid); });
    del.addEventListener('keydown', (ev) => ev.stopPropagation());
    av.append(makeAvatar(e), del);
    tab.append(av, name);
    tab.title = `${e.nick || e.bid} (${e.bid}) · ${statusText(e)}`;
    el.tabs.append(tab);
  }
  renderColorSettings();
}

function renderInfo() {}

// showSource=true(전체 탭): 방송 출처 표시 + 유저별 랜덤 닉네임 색
// showSource=false(개별 탭): 유저별 랜덤 닉네임 색
// 전체 탭에서 어느 방송의 채팅인지 보여주는 작은 프로필 사진
function makeSrcAvatar(e) {
  const img = document.createElement('img');
  img.className = 'src-avatar';
  img.src = profileUrl(e.bid);
  img.alt = '';
  img.title = e.nick || e.bid;
  img.draggable = false;
  img.addEventListener('error', () => {
    const fb = document.createElement('span');
    fb.className = 'src-avatar noimg';
    fb.title = e.nick || e.bid;
    fb.textContent = (e.nick || e.bid).slice(0, 1);
    img.replaceWith(fb);
  });
  return img;
}

// 스트리머 이름 태그: 방송 색을 옅게 깐 칩 + 같은 색 계열의 진한 글자 (색은 CSS가 테마에 맞게 계산)
function makeSrcTag(e) {
  const t = document.createElement('span');
  t.className = 'src-tag';
  const full = e.nick || e.bid;
  const chars = [...full];
  t.textContent = chars.length > 5 ? chars.slice(0, 5).join('') : full;
  t.title = full;
  t.style.setProperty('--c', e.color);
  return t;
}

// 전체 탭에서 어느 방송의 채팅인지 표시: 프로필 사진 / 색상 막대(줄마다 끊김) / 이름 태그 (설정)
function markSource(row, e) {
  if (settings.allMark === 'bar') {
    row.classList.add('has-bar');
    row.style.setProperty('--src', e.color);
  } else if (settings.allMark === 'tag') {
    row.append(makeSrcTag(e));
  } else {
    row.append(makeSrcAvatar(e));
  }
}

function msgNode(m, e, showSource) {
  const row = document.createElement('div');

  if (m.kind === 'chat') {
    row.className = 'msg';
    if (showSource) markSource(row, e);
    for (const b of m.badges || []) {
      const settingKey = BADGE_SETTING[b.cls];
      if (settingKey && settings[settingKey] === false) continue;
      const title = b.title || (m.flag ? `flag: ${m.flag}` : b.text);
      const chip = () => {
        const c = document.createElement('span');
        c.className = `bdg ${b.cls}${b.kind ? ' ' + b.kind : ''}`;
        c.textContent = b.text;
        c.title = title;
        return c;
      };
      if (b.cls === 'sub') {
        // 구독 뱃지는 스트리머의 구독 아이콘 이미지로 표시 (없거나 못 불러오면 기본 구독 아이콘으로)
        const img = document.createElement('img');
        img.className = 'bdg-img';
        img.src = subIcons[e.bid] || FALLBACK_SUB_ICON;
        img.alt = b.text;
        img.title = title;
        img.draggable = false;
        img.addEventListener('error', () => {
          if (img.src !== FALLBACK_SUB_ICON) img.src = FALLBACK_SUB_ICON;
          else img.replaceWith(chip());
        }, { once: false });
        row.append(img);
      } else {
        row.append(chip());
      }
    }
    const nick = document.createElement('span');
    nick.className = 'nick';
    nick.textContent = m.nick;
    nick.style.color = randomNickColor(m.userId || m.nick);
    row.append(nick, document.createTextNode(m.message));
  } else {
    row.className = m.kind === 'local' ? 'msg local' : `msg sys ${m.kind}`;
    if (showSource) markSource(row, e);
    row.append(document.createTextNode(m.text));
    if (m.img) {
      const im = document.createElement('img');
      im.className = 'emoticon-img';
      im.alt = 'OGQ 이모티콘';
      im.draggable = false;
      im.src = m.img.url;
      im.addEventListener('error', () => {
        if (im.src !== m.img.staticUrl) im.src = m.img.staticUrl;
        else im.remove();
      });
      row.append(im);
    }
  }
  return row;
}

function isNearBottom() {
  return el.chat.scrollHeight - el.chat.scrollTop - el.chat.clientHeight < 60;
}

function appendMsgDom(node, limit) {
  const stick = isNearBottom();
  el.chat.append(node);
  while (el.chat.childElementCount > limit) el.chat.firstElementChild.remove();
  if (stick) el.chat.scrollTop = el.chat.scrollHeight;
}

function renderChat() {
  el.chat.replaceChildren();
  const frag = document.createDocumentFragment();
  if (selected === ALL) {
    for (const { bid, m } of allMsgs) {
      const e = entries.get(bid);
      if (e) frag.append(msgNode(m, e, true));
    }
  } else {
    const e = selected && entries.get(selected);
    if (!e) return;
    for (const m of e.msgs) frag.append(msgNode(m, e, false));
  }
  el.chat.append(frag);
  el.chat.scrollTop = el.chat.scrollHeight;
}

// ───────────── 공지 배너 (채팅 맨 위 고정, 접기/펼치기) ─────────────
const MEGAPHONE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>';
const CHEVRON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';

function renderNotices() {
  const list = [];
  // 전체 탭에서는 공지를 보이지 않는다.
  if (selected !== ALL) {
    const e = selected && entries.get(selected);
    if (e && e.notice) list.push({ e, withName: false });
  }
  el.notices.replaceChildren();
  el.notices.hidden = list.length === 0;
  for (const { e, withName } of list) {
    const open = e.noticeOpen === true;
    const bar = document.createElement('div');
    bar.className = 'notice-bar' + (open ? ' open' : '');
    bar.setAttribute('role', 'button');
    bar.tabIndex = 0;
    bar.setAttribute('aria-expanded', String(open));
    bar.title = open ? '공지 접기' : '공지 펼치기';
    const icon = document.createElement('span');
    icon.className = 'notice-icon';
    icon.innerHTML = MEGAPHONE_SVG;
    const body = document.createElement('span');
    body.className = 'notice-body';
    const text = document.createElement('span');
    text.className = 'notice-text';
    if (withName) {
      const who = document.createElement('b');
      who.className = 'notice-who';
      who.textContent = `${e.nick || e.bid} `;
      text.append(who);
    }
    text.append(document.createTextNode(e.notice));
    body.append(text);
    const chev = document.createElement('span');
    chev.className = 'notice-chev';
    chev.innerHTML = CHEVRON_SVG;
    bar.append(icon, body, chev);
    // 다시 그리지 않고 클래스만 바꿔서 CSS transition 으로 스르륵 접히고 펼쳐지게 한다.
    const toggle = () => {
      const next = !e.noticeOpen;
      e.noticeOpen = next;
      bar.classList.toggle('open', next);
      bar.setAttribute('aria-expanded', String(next));
      bar.title = next ? '공지 접기' : '공지 펼치기';
    };
    bar.addEventListener('click', toggle);
    bar.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
    el.notices.append(bar);
  }
}

function renderAll() {
  renderTabs();
  renderInfo();
  renderNotices();
  renderChat();
  updateSendBox();
  el.empty.hidden = entries.size > 0;
}

// ───────────── 채팅 보내기 ─────────────
// 1순위: 방송 탭 없이, 채팅 서버에 로그인 소켓으로 바로 보낸다 (background.js 의 중계 창 → relay.js).
//        SOOP 에 로그인되어 있기만 하면 된다.
// 2순위(중계 창을 못 쓸 때만): 해당 스트리머의 방송 탭(play.sooplive…/아이디)의
//        채팅 입력란(#write_area)에 글을 넣고 엔터를 쳐서 보낸다.
function showSendMsg(text, ok = false) {
  el.sendMsg.textContent = text;
  el.sendMsg.classList.toggle('ok', ok);
  el.sendMsg.hidden = !text;
}

let sendTarget = null; // 전체 탭에서 고른 보낼 스트리머

// 지금 채팅을 보낼 스트리머: 개별 탭이면 그 탭, 전체 탭이면 드롭다운에서 고른 사람
function currentSendBid() {
  if (selected && selected !== ALL && entries.has(selected)) return selected;
  if (selected === ALL) {
    if (sendTarget && entries.has(sendTarget)) return sendTarget;
    const first = entries.keys().next().value;
    return first || null;
  }
  return null;
}

function updateSendBox() {
  const isAll = selected === ALL;
  const bid = currentSendBid();
  const e = bid && entries.get(bid);
  el.send.hidden = entries.size === 0;

  el.sendTarget.hidden = !isAll;
  if (isAll) {
    el.sendTarget.replaceChildren();
    for (const x of entries.values()) {
      const opt = document.createElement('option');
      opt.value = x.bid;
      opt.textContent = x.nick || x.bid;
      el.sendTarget.append(opt);
    }
    el.sendTarget.title = 'Ctrl+1, Ctrl+2 … 로 바꿀 수 있어요';
    if (bid) el.sendTarget.value = bid;
  }

  el.sendInput.disabled = !e;
  el.sendBtn.disabled = !e;
  el.sendInput.placeholder = !e
    ? '스트리머 탭을 선택하면 채팅을 보낼 수 있어요'
    : `${e.nick || e.bid}에게 채팅 보내기`;
  showSendMsg('');
}

async function findBroadcastTab(bid) {
  const tabs = await chrome.tabs.query({ url: ['*://play.sooplive.co.kr/*', '*://play.sooplive.com/*'] });
  const want = bid.toLowerCase();
  const hits = tabs.filter((t) => (bidFromUrl(t.url || '') || '').toLowerCase() === want);
  return hits.find((t) => t.active) || hits[0] || null;
}

// 구독 뱃지 아이콘: SOOP 채팅창에서는 스트리머가 정한 이미지 아이콘으로 보인다.
// 웹소켓 채팅에는 이미지 주소가 없어서, 그 스트리머의 방송 탭이 열려 있을 때 채팅창에서 읽어 저장해 둔다.
async function scanSubIcon(e) {
  try {
    const tab = await findBroadcastTab(e.bid);
    if (!tab) return;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        for (const b of document.querySelectorAll('.username button')) {
          if (b.getAttribute('is_subscriber') !== 'true') continue;
          const li = b.closest('.chatting-list-item');
          const img = li && li.querySelector('.thumb img');
          const src = (img && (img.currentSrc || img.src)) || b.getAttribute('personalcon') || '';
          if (src && !/signature-default\.svg/i.test(src)) return src;
        }
        return '';
      }
    });
    const src = results && results[0] && results[0].result;
    if (src && subIcons[e.bid] !== src) {
      subIcons[e.bid] = src;
      await chrome.storage.local.set({ [SUBICON_KEY]: subIcons });
      renderChat();
    }
  } catch (_) {}
}

// 방송 탭이 없을 때: 백그라운드(비활성) 탭으로 방송 페이지를 열고 음소거한 뒤 채팅을 넣는다.
// 한 번 열면 재사용하고, 일정 시간 안 쓰면 알아서 닫는다.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function inputReady(tabId) {
  try {
    const r = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => !!(document.querySelector('#write_area') || document.querySelector('[contenteditable="true"]'))
    });
    return !!(r && r[0] && r[0].result);
  } catch (_) {
    return false; // 아직 로딩 중
  }
}

function touchSendTab(bid) {
  const rec = sendTabs.get(bid.toLowerCase());
  if (!rec) return;
  clearTimeout(rec.timer);
  rec.timer = setTimeout(async () => {
    sendTabs.delete(bid.toLowerCase());
    try {
      const t = await chrome.tabs.get(rec.tabId);
      if (!t.active) await chrome.tabs.remove(rec.tabId); // 사용자가 보고 있는 탭이면 닫지 않는다
    } catch (_) {}
  }, SEND_TAB_IDLE_MS);
}

async function openSendTab(e) {
  const low = e.bid.toLowerCase();
  const t = await chrome.tabs.create({ url: `https://${playHost}/${e.bid}`, active: false });
  try { await chrome.tabs.update(t.id, { muted: true }); } catch (_) {}
  sendTabs.set(low, { tabId: t.id, timer: null });
  touchSendTab(e.bid);

  // 채팅 입력란이 나올 때까지 기다린다 (최대 약 20초)
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try { await chrome.tabs.get(t.id); } catch (_) { return null; } // 중간에 닫힘
    if (await inputReady(t.id)) { await sleep(800); return t; } // 입력창 뒤 스크립트 초기화 여유
  }
  try { await chrome.tabs.remove(t.id); } catch (_) {}
  sendTabs.delete(low);
  return null;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const [k, rec] of sendTabs) {
    if (rec.tabId === tabId) { clearTimeout(rec.timer); sendTabs.delete(k); }
  }
});

// 직접 전송이 실패했을 때 안내 문구
function directErrorText(e, r) {
  const who = e.nick || e.bid;
  switch (r && r.error) {
    case 'login': return 'SOOP 로그인이 필요해요. 같은 브라우저에서 SOOP에 로그인한 뒤 다시 보내 주세요';
    case 'adult': return `${who}님은 19금 방송이라 채팅만 연결로는 보낼 수 없어요`;
    case 'locked': return `${who}님은 비밀번호 방송이라 채팅만 연결로는 보낼 수 없어요`;
    case 'offline': return `${who}님이 방송 중이 아니에요`;
    case 'empty': return '';
    case 'rejected': return (r && r.detail) || '채팅 서버가 글을 받지 않았어요';
    case 'unconfirmed':
      return `보냈지만 채팅에 올라온 게 확인되지 않아요${r && r.detail ? ` (${r.detail})` : ''}`;
    default: return '채팅 서버에 연결하지 못했어요';
  }
}

// 보내기 전에 막혀서 "글이 서버에 가지 않았다"고 확신할 수 있는 오류만 → 방송 탭 방식으로 대신 시도
const DIRECT_FALLBACK_ERRORS = new Set(['relay', 'server', 'timeout']);

async function sendChat() {
  const bid = currentSendBid();
  const e = bid && entries.get(bid);
  const text = el.sendInput.value.trim();
  if (!e || !text) return;

  if (!isLive(e)) {
    showSendMsg(`${e.nick || e.bid}님이 방송 중이 아니라 채팅을 보낼 수 없습니다`);
    return;
  }

  el.sendBtn.disabled = true;
  showSendMsg('전송 중…', true);
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type: 'chat-direct-send', bid: e.bid, text, host: playHost });
  } catch (_) {
    r = { ok: false, error: 'relay' };
  }

  if (r && r.ok) {
    el.sendInput.value = '';
    showSendMsg('');
    el.sendBtn.disabled = !currentSendBid();
    el.sendInput.focus();
    return;
  }
  if (r && DIRECT_FALLBACK_ERRORS.has(r.error)) {
    showSendMsg('');
    return sendChatViaTab(); // 방송 탭 방식으로 대신 시도
  }
  showSendMsg(directErrorText(e, r));
  el.sendBtn.disabled = !currentSendBid();
  el.sendInput.focus();
}

async function sendChatViaTab() {
  const bid = currentSendBid();
  const e = bid && entries.get(bid);
  const text = el.sendInput.value.trim();
  if (!e || !text) return;

  el.sendBtn.disabled = true;
  try {
    let tab = await findBroadcastTab(e.bid);
    if (!tab) {
      if (!isLive(e)) {
        showSendMsg(`${e.nick || e.bid}님이 방송 중이 아니라 채팅을 보낼 수 없습니다`);
        return;
      }
      showSendMsg('방송 페이지를 백그라운드로 여는 중…', true);
      tab = await openSendTab(e);
      if (!tab) {
        showSendMsg('방송 페이지에서 채팅 입력란을 찾지 못했습니다 (SOOP 로그인 상태를 확인해 주세요)');
        return;
      }
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (chatText) => {
        const area = document.querySelector('#write_area') || document.querySelector('[contenteditable="true"]');
        if (!area) return { success: false, message: '방송 페이지에서 채팅 입력란을 찾을 수 없습니다' };
        area.focus();
        area.innerHTML = '';
        document.execCommand('insertText', false, chatText);
        for (const type of ['keydown', 'keypress', 'keyup']) {
          area.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        }
        return { success: true };
      },
      args: [text]
    });
    const r = results && results[0] && results[0].result;
    if (r && r.success) {
      el.sendInput.value = '';
      showSendMsg('');
      touchSendTab(e.bid);
    } else {
      showSendMsg((r && r.message) || '전송 실패: 알 수 없는 오류');
    }
  } catch (err) {
    showSendMsg(`전송 오류: ${err && err.message ? err.message : err}`);
  } finally {
    el.sendBtn.disabled = !currentSendBid();
    el.sendInput.focus();
  }
}


function selectEntry(bid) {
  selected = bid;
  if (bid === ALL) { for (const e of entries.values()) e.unread = 0; }
  else { const e = entries.get(bid); if (e) e.unread = 0; }
  renderAll();
}

// ───────────── 이벤트 ─────────────
// ───────────── 최근 추가한 스트리머 ─────────────
function saveRecent() {
  return chrome.storage.local.set({ [RECENT_KEY]: recent });
}

function pushRecent(bid, nick) {
  const low = bid.toLowerCase();
  const old = recent.find((r) => r.bid.toLowerCase() === low);
  recent = [{ bid: low, nick: nick || (old && old.nick) || low }, ...recent.filter((r) => r.bid.toLowerCase() !== low)]
    .slice(0, RECENT_MAX);
  saveRecent();
}

function updateRecentNick(e) {
  const r = recent.find((x) => x.bid.toLowerCase() === e.bid.toLowerCase());
  if (r && e.nick && r.nick !== e.nick) {
    r.nick = e.nick;
    saveRecent();
  }
}

async function addStreamer(bid) {
  const id = bid.toLowerCase();
  const e = ensureEntry(id, { saved: true });
  selected = id;
  pushRecent(id, e.nick !== id ? e.nick : '');
  await persist();
  renderAll();
  refresh(e);
}

// 바깥을 누르거나 Esc 를 누르면 닫기 (항상 위 창에서도 동작하도록 문서마다 건다)
function onDocClickCloseRecent(ev) {
  if (!el.suggestMenu.hidden && !el.suggestMenu.contains(ev.target) && ev.target !== el.input) closeSuggest();
}
function onDocKeyCloseRecent(ev) {
  if (ev.key === 'Escape' && !el.suggestMenu.hidden) closeSuggest();
}
document.addEventListener('click', onDocClickCloseRecent);
document.addEventListener('keydown', onDocKeyCloseRecent);

// ───────────── 스트리머 찾기 (닉네임 검색 · 내 즐겨찾기) ─────────────
// 입력창을 누르면 내 SOOP 즐겨찾기(로그인 상태일 때)가, 글자를 입력하면 닉네임/아이디가 비슷한
// 즐겨찾기 · 최근 · 추가한 스트리머와 SOOP 검색 결과가 자동완성으로 나온다.
let favState = { status: 'idle', items: [] };
let remoteItems = [];
let remoteFor = '';
let searching = false;
let suggestList = [];
let suggestIdx = -1;
let searchTimer = 0;
let searchCtl = null;

const normText = (t) => String(t || '').toLowerCase().replace(/\s+/g, '');

function closeSuggest() {
  el.suggestMenu.hidden = true;
  suggestIdx = -1;
}

// 즐겨찾기 · 추가한 스트리머 · 최근 목록을 아이디 기준으로 합친다 (닉네임은 즐겨찾기 → 추가한 → 최근 순으로 우선)
function suggestPool() {
  const map = new Map();
  const add = (bid, nick, flags) => {
    const low = String(bid).toLowerCase();
    const p = map.get(low) || { bid: low, nick: '', live: false, fav: false, added: false };
    if (nick && nick.toLowerCase() !== low && !p.nick) p.nick = nick;
    p.live = p.live || !!flags.live;
    p.fav = p.fav || !!flags.fav;
    p.added = p.added || !!flags.added;
    map.set(low, p);
  };
  for (const f of favState.items) add(f.bid, f.nick, { fav: true, live: f.live });
  for (const e of entries.values()) add(e.bid, e.nick, { added: e.saved, live: e.online });
  for (const r of recent) add(r.bid, r.nick, {});
  return [...map.values()];
}

function buildSuggestions(q) {
  const nq = normText(q);
  const pool = suggestPool();
  const byLiveFav = (a, b) => (b.fav - a.fav) || (b.live - a.live) || (a.nick || a.bid).localeCompare(b.nick || b.bid, 'ko');
  if (!nq) {
    return pool.filter((x) => x.fav).sort((a, b) => (b.live - a.live) || (a.nick || a.bid).localeCompare(b.nick || b.bid, 'ko')).slice(0, 30);
  }
  const list = [];
  for (const x of pool) {
    const n = normText(x.nick);
    const i = normText(x.bid);
    const score = (n.startsWith(nq) || i.startsWith(nq)) ? 0 : (n.includes(nq) || i.includes(nq)) ? 1 : -1;
    if (score >= 0) list.push({ ...x, score });
  }
  list.sort((a, b) => (a.score - b.score) || byLiveFav(a, b));
  const out = list.slice(0, 12);
  if (remoteFor === q) {
    const have = new Set(out.map((x) => x.bid));
    for (const r of remoteItems) {
      if (have.has(r.bid)) continue;
      out.push({ bid: r.bid, nick: r.nick !== r.bid ? r.nick : '', live: r.live, fav: false, added: false, remote: true });
      have.add(r.bid);
      if (out.length >= 20) break;
    }
  }
  return out;
}

function renderSuggest() {
  const q = el.input.value.trim();
  // URL 을 붙여넣는 중이면 자동완성을 띄우지 않는다
  if (/[\/:.]/.test(q)) { closeSuggest(); return; }

  suggestList = buildSuggestions(q);
  if (suggestIdx >= suggestList.length) suggestIdx = -1;
  const loginHint = favState.status === 'login';
  const note = q && !suggestList.length ? (searching ? '검색 중…' : '검색 결과가 없어요. 스트리머 ID(영문/숫자/_)를 직접 입력해도 돼요') : '';
  // 보여 줄 게 없으면 닫는다 (로그인 안내만 있는 빈 입력 상태는 띄우지 않는다)
  if (!suggestList.length && !note) { closeSuggest(); return; }

  el.suggestMenu.replaceChildren();
  suggestList.forEach((it, idx) => {
    const item = document.createElement('div');
    item.className = 'recent-item' + (idx === suggestIdx ? ' active' : '');
    item.setAttribute('role', 'option');
    item.dataset.idx = String(idx);

    const name = document.createElement('span');
    name.className = 'recent-name';
    name.textContent = it.nick || it.bid;
    if (it.nick) {
      const id = document.createElement('small');
      id.textContent = it.bid;
      name.append(id);
    }
    item.append(makeSrcAvatar({ bid: it.bid, nick: it.nick }), name);

    if (it.live) {
      const dot = document.createElement('span');
      dot.className = 'suggest-live';
      dot.title = '방송 중';
      item.append(dot);
    }
    const tagText = it.added ? '추가됨' : it.fav ? '즐겨찾기' : '';
    if (tagText) {
      const tag = document.createElement('span');
      tag.className = 'suggest-tag';
      tag.textContent = tagText;
      item.append(tag);
    }
    item.addEventListener('click', () => pickSuggest(it));
    el.suggestMenu.append(item);
  });

  if (note) {
    const n = document.createElement('div');
    n.className = 'recent-empty';
    n.textContent = note;
    el.suggestMenu.append(n);
  }
  if (loginHint) {
    const h = document.createElement('div');
    h.className = 'suggest-hint';
    h.textContent = '같은 브라우저에서 SOOP에 로그인하면 내 즐겨찾기에서 바로 고를 수 있어요';
    el.suggestMenu.append(h);
  }
  el.suggestMenu.hidden = false;
}

async function pickSuggest(it) {
  closeSuggest();
  el.input.value = '';
  el.err.hidden = true;
  if (it.nick && it.nick.toLowerCase() !== it.bid) {
    nickMap[it.bid] = it.nick;
    chrome.storage.local.set({ [NICK_KEY]: nickMap });
    const ex = entries.get(it.bid);
    if (ex) ex.nick = it.nick;
  }
  await addStreamer(it.bid);
  refreshSendLabels();
}

function onSuggestInput() {
  const q = el.input.value.trim();
  clearTimeout(searchTimer);
  if (searchCtl) { searchCtl.abort(); searchCtl = null; }
  remoteItems = [];
  remoteFor = '';
  suggestIdx = -1;
  if (!q || /[\/:.]/.test(q)) { searching = false; renderSuggest(); return; }
  searching = true;
  renderSuggest();
  searchTimer = setTimeout(async () => {
    const ctl = new AbortController();
    searchCtl = ctl;
    let items = [];
    try { items = await searchStreamers(q, ctl.signal); } catch (_) {}
    if (searchCtl !== ctl || el.input.value.trim() !== q) return;
    searchCtl = null;
    remoteItems = items;
    remoteFor = q;
    searching = false;
    renderSuggest();
  }, 300);
}

async function openSuggest() {
  renderSuggest();
  const fav = await loadFavorites();
  favState = fav;
  if (document.activeElement === el.input || !el.suggestMenu.hidden) renderSuggest();
}

el.input.addEventListener('focus', openSuggest);
el.input.addEventListener('click', () => { if (el.suggestMenu.hidden) openSuggest(); });
el.input.addEventListener('input', onSuggestInput);
el.input.addEventListener('keydown', (ev) => {
  if (el.suggestMenu.hidden) {
    if (ev.key === 'ArrowDown') { ev.preventDefault(); openSuggest(); }
    return;
  }
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    if (!suggestList.length) return;
    ev.preventDefault();
    const n = suggestList.length;
    suggestIdx = ev.key === 'ArrowDown' ? (suggestIdx + 1) % n : (suggestIdx - 1 + n) % n;
    renderSuggest();
    const active = el.suggestMenu.querySelector('.recent-item.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  } else if (ev.key === 'Enter' && suggestIdx >= 0 && suggestList[suggestIdx]) {
    ev.preventDefault();
    pickSuggest(suggestList[suggestIdx]);
  }
});
// 목록을 눌러도 입력창의 포커스가 풀리지 않게
el.suggestMenu.addEventListener('mousedown', (ev) => ev.preventDefault());

el.form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  el.err.hidden = true;
  const raw = el.input.value.trim();
  // URL을 붙여넣어도 ID를 뽑아준다
  const bid = bidFromUrl(raw) || raw;
  if (!/^[A-Za-z0-9_]{2,30}$/.test(bid)) {
    // 닉네임(한글 등)을 입력하고 엔터를 쳤다면, 자동완성 첫 번째 결과를 추가한다
    if (raw && suggestList.length) { pickSuggest(suggestList[0]); return; }
    el.err.textContent = searching
      ? '닉네임을 검색하는 중입니다. 잠시 후 목록에서 골라 주세요'
      : '일치하는 스트리머를 찾지 못했습니다. 닉네임을 다시 확인하거나 스트리머 ID(영문/숫자/_)를 입력해 주세요';
    el.err.hidden = false;
    return;
  }
  closeSuggest();
  el.input.value = '';
  await addStreamer(bid);
});

// 전체 탭에서 Ctrl+1, Ctrl+2 … 로 채팅 보낼 스트리머를 바꾼다 (탭 순서대로)
function onSendHotkey(ev) {
  if (selected !== ALL) return;
  if (!ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey) return;
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code || '');
  if (!m) return;
  const target = [...entries.keys()][Number(m[1]) - 1];
  if (!target) return;
  ev.preventDefault();
  sendTarget = target;
  updateSendBox();
  el.sendInput.focus();
}
document.addEventListener('keydown', onSendHotkey);

el.sendTarget.addEventListener('change', () => {
  sendTarget = el.sendTarget.value;
  updateSendBox();
  el.sendInput.focus();
});
el.send.addEventListener('submit', (ev) => { ev.preventDefault(); sendChat(); });

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { syncFromTab(await chrome.tabs.get(tabId)); } catch (_) {}
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url || change.status === 'complete') scheduleSyncOpen();
  if (tab.active && (change.url || change.status === 'complete')) syncFromTab(tab);
});
chrome.tabs.onRemoved.addListener(() => scheduleSyncOpen());
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    syncFromTab(tab);
  } catch (_) {}
});

setInterval(() => { for (const e of entries.values()) refresh(e); }, POLL_MS);

window.addEventListener('pagehide', () => {
  for (const e of entries.values()) if (e.chat) e.chat.close();
  for (const rec of sendTabs.values()) { try { chrome.tabs.remove(rec.tabId); } catch (_) {} }
});

// ───────────── 시작 ─────────────
(async () => {
  await loadSettings();
  syncSettingsUi();
  await loadSaved();
  if (!selected && entries.size) selected = ALL;
  renderAll();
  for (const e of entries.values()) refresh(e);
  await syncAllActive();
  await syncOpenBroadcasts();
})();
