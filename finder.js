// 스트리머 찾기: 내 즐겨찾기 목록 + 닉네임 검색
//
// ① 즐겨찾기: 스트림 도우미가 쓰는 SOOP 내부 API(myapi.sooplive.com/api/favorite)를 로그인 쿠키로 호출한다.
//    (SOOP 에 로그인되어 있지 않으면 'login' 으로 알려 준다)
// ② 닉네임 검색: SOOP 검색 서버(sch.sooplive...)를 부른다. 공개 문서가 없는 내부 API 라서
//    응답 모양이 달라도 읽을 수 있게 "아이디 + 닉네임이 함께 있는 객체"를 찾아내는 방식으로 읽고,
//    실패하면 조용히 빈 결과를 돌려준다(즐겨찾기 · 최근 목록은 그대로 동작).

const FAV_URLS = [
  'https://myapi.sooplive.com/api/favorite',
  'https://myapi.sooplive.co.kr/api/favorite'
];
const SEARCH_BASES = [
  'https://sch.sooplive.co.kr/api.php',
  'https://sch.sooplive.com/api.php'
];
// 검색 종류 후보 (앞에서부터 시도해 결과가 나오는 첫 번째를 쓴다)
const SEARCH_MODES = ['bjSearch', 'liveSearch'];

const ID_RE = /^[A-Za-z0-9_]{2,30}$/;
const FAV_TTL_MS = 60 * 1000;

const ID_KEYS = ['user_id', 'bj_id', 'szBjId', 'station_id', 'userid'];
const NICK_KEYS = ['user_nick', 'bj_nick', 'szBjNick', 'station_name', 'nickname', 'nick', 'user_name'];

function pick(obj, keys) {
  for (const k of keys) {
    const v = obj && obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

// 검색어 강조용 <em> 같은 태그와 HTML 엔티티 제거
function clean(text) {
  return String(text)
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .trim();
}

function truthy(v) {
  return v === true || v === 1 || v === '1' || v === 'Y' || v === 'y' || v === 'true';
}

// 응답 어디에 있든 "아이디 + 닉네임" 객체를 모은다
function collect(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) {
    for (const x of node) collect(x, out, depth + 1);
    return;
  }
  const id = pick(node, ID_KEYS);
  const nick = pick(node, NICK_KEYS);
  if (typeof id === 'string' && ID_RE.test(id.trim()) && typeof nick === 'string') {
    const broad = Array.isArray(node.broad_info) ? node.broad_info[0] : node.broad_info;
    const liveFlag = pick(node, ['is_live', 'isLive', 'onair', 'is_broad', 'broad_on']);
    out.push({
      bid: id.trim().toLowerCase(),
      nick: clean(nick) || id.trim(),
      live: liveFlag !== undefined ? truthy(liveFlag) : Boolean(node.broad_no || broad)
    });
  }
  for (const v of Object.values(node)) {
    if (v && typeof v === 'object') collect(v, out, depth + 1);
  }
}

function dedupe(list) {
  const map = new Map();
  for (const it of list) {
    const prev = map.get(it.bid);
    map.set(it.bid, prev ? { ...prev, live: prev.live || it.live, nick: prev.nick !== prev.bid ? prev.nick : it.nick } : it);
  }
  return [...map.values()];
}

// ───────────── 즐겨찾기 ─────────────
let favCache = { at: 0, status: 'idle', items: [] };
let favPending = null;

async function fetchFavoritesOnce() {
  let lastError = 'network';
  for (const url of FAV_URLS) {
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch (_) {
      lastError = 'network';
      continue;
    }
    let json = null;
    try { json = await res.json(); } catch (_) {}
    if (res.status === 401 || res.status === 403 || (json && json.code === -10000)) return { status: 'login', items: [] };
    if (!res.ok || !json) { lastError = 'error'; continue; }
    const found = [];
    collect(json, found);
    // 비어 있는 계정은 data 가 null 인 채로 온다 — 정상(빈 목록)
    return { status: 'ok', items: dedupe(found) };
  }
  return { status: lastError === 'network' ? 'network' : 'error', items: [] };
}

/** 즐겨찾기 목록 (1분 캐시). 반환: { status: 'ok'|'login'|'network'|'error', items: [{bid, nick, live}] } */
export async function loadFavorites(force = false) {
  if (!force && favCache.status === 'ok' && Date.now() - favCache.at < FAV_TTL_MS) return favCache;
  if (!force && favCache.status !== 'ok' && favCache.status !== 'idle' && Date.now() - favCache.at < 15000) return favCache;
  if (favPending) return favPending;
  favPending = fetchFavoritesOnce().then((r) => {
    favCache = { at: Date.now(), ...r };
    return favCache;
  }).finally(() => { favPending = null; });
  return favPending;
}

// ───────────── 닉네임 검색 ─────────────
const searchCache = new Map(); // 검색어 -> { at, items }
const SEARCH_TTL_MS = 5 * 60 * 1000;
let workingSearch = null; // 결과가 나온 { base, mode } 를 기억해 다음부터 바로 쓴다

async function trySearch(base, mode, keyword, signal) {
  const params = new URLSearchParams({
    m: mode, v: '1.0', szOrder: '', szKeyword: keyword, szFileType: '',
    nPageNo: '1', nListCnt: '12', hl: '1', onlyParent: '1', isMobile: '0'
  });
  let res;
  try {
    res = await fetch(`${base}?${params}`, { credentials: 'include', signal });
  } catch (_) {
    return null;
  }
  if (!res.ok) return null;
  let json = null;
  try { json = await res.json(); } catch (_) { return null; }
  const found = [];
  collect(json, found);
  return dedupe(found);
}

/** 닉네임(또는 아이디) 검색. 실패하면 빈 배열. 반환: [{bid, nick, live}] */
export async function searchStreamers(keyword, signal) {
  const q = String(keyword || '').trim();
  if (!q || q.length > 40) return [];
  const hit = searchCache.get(q.toLowerCase());
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.items;

  const attempts = workingSearch
    ? [workingSearch]
    : SEARCH_BASES.flatMap((base) => SEARCH_MODES.map((mode) => ({ base, mode })));

  for (const a of attempts) {
    if (signal && signal.aborted) return [];
    const items = await trySearch(a.base, a.mode, q, signal);
    if (items && items.length) {
      workingSearch = a;
      searchCache.set(q.toLowerCase(), { at: Date.now(), items });
      return items;
    }
  }
  // 결과가 정말 없거나 API 가 안 맞는 경우 — 잠깐 기억해 같은 검색을 반복하지 않는다
  searchCache.set(q.toLowerCase(), { at: Date.now() - SEARCH_TTL_MS + 30 * 1000, items: [] });
  return [];
}
