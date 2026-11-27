const PAGE_URL = chrome.runtime.getURL('sidepanel.html');

chrome.runtime.onInstalled.addListener(() => { applyMode(); installHeaderRules(); });
chrome.runtime.onStartup.addListener(() => { applyMode(); installHeaderRules(); });
// 서비스 워커가 다시 시작될 때도 최신 상태로 맞춰 둔다.
installHeaderRules();
applyMode();

// ───────────── 표시 방식: 항상 팝업 ─────────────
// 사이드패널은 쓰지 않는다. 아이콘을 누르면 항상 팝업 창이 열린다.
async function applyMode() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
  } catch (e) {}
}

// 아이콘을 누르면 팝업 창을 연다.
chrome.action.onClicked.addListener(() => { openPopup().catch(() => {}); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'open-popup') {
    openPopup().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  // 채팅만 연결된 상태에서 채팅 보내기 (방송 탭 없이 로그인 채팅 소켓으로 전송)
  if (msg && msg.type === 'chat-direct-send' && sender.id === chrome.runtime.id) {
    directSend(msg).then(sendResponse, () => sendResponse({ ok: false, error: 'relay' }));
    return true;
  }
  // 중계 창이 오래 안 쓰여서 스스로 정리를 요청
  if (msg && msg.type === 'relay-idle' && sender.tab && sender.tab.id != null) {
    closeRelay(sender.tab.id);
    return false;
  }
  return false;
});

// ───────────── 채팅 전송 중계 창 ─────────────
// SOOP 채팅 서버는 확장프로그램 출처에서 연 소켓의 채팅 글을 "손님"으로 거절한다.
// 그래서 SOOP 출처의 작은(최소화된) 창을 하나 열어 두고, 그 안의 relay.js 가
// 로그인 → 입장 → 전송을 처리한다. 이 창은 일정 시간 안 쓰이면 스스로 닫힌다.
// 주소 경로에 '-'를 넣어 방송 아이디로 오인되지 않게 한다(사이드패널이 탭 주소로 스트리머를 자동 추가하므로).
const RELAY_PATH = '/soop-chat-relay';
const RELAY_MSG = 'soop-chat-relay';
const HOST_RE = /^play\.sooplive\.(co\.kr|com)$/;
const BID_RE = /^[a-z0-9_]{1,40}$/i;
let relayCreating = null;

async function relayAlive(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { target: RELAY_MSG, cmd: 'ping' });
    return !!(r && r.ok);
  } catch (_) {
    return false;
  }
}

async function closeRelay(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.remove(tab.windowId);
  } catch (_) {}
  try {
    const { relayTab } = await chrome.storage.session.get('relayTab');
    if (relayTab === tabId) await chrome.storage.session.remove('relayTab');
  } catch (_) {}
}

async function ensureRelay(host) {
  try {
    const { relayTab } = await chrome.storage.session.get('relayTab');
    if (relayTab != null && (await relayAlive(relayTab))) return relayTab;
  } catch (_) {}
  if (relayCreating) return relayCreating;

  relayCreating = (async () => {
    const url = `https://${host}${RELAY_PATH}?soop-chat-relay=1`;
    let win;
    try {
      win = await chrome.windows.create({ url, type: 'popup', state: 'minimized', focused: false });
    } catch (_) {
      // 최소화 생성이 막히면 아주 작은 창을 화면 밖에 만든다
      try {
        win = await chrome.windows.create({ url, type: 'popup', width: 100, height: 100, left: -32000, top: -32000, focused: false });
      } catch (_2) {
        win = await chrome.windows.create({ url, type: 'popup', width: 320, height: 160, focused: false });
      }
    }
    // 브라우저가 최소화 요청을 무시해 창이 떠 있으면 다시 한번 최소화하고, 안 되면 작게 줄여 화면 밖으로 보낸다.
    if (win && win.id != null) {
      try {
        if (win.state !== 'minimized') {
          await chrome.windows.update(win.id, { state: 'minimized' });
        }
      } catch (_) {
        try {
          await chrome.windows.update(win.id, { state: 'normal', width: 100, height: 100, left: -32000, top: -32000 });
        } catch (_2) {}
      }
    }
    const tabId = win && win.tabs && win.tabs[0] && win.tabs[0].id;
    if (tabId == null) return null;
    // 스크립트가 올라올 때까지 최대 15초 기다린다
    for (let i = 0; i < 50; i++) {
      if (await relayAlive(tabId)) {
        await chrome.storage.session.set({ relayTab: tabId });
        return tabId;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    await closeRelay(tabId);
    return null;
  })();
  try {
    return await relayCreating;
  } finally {
    relayCreating = null;
  }
}

async function directSend(msg) {
  const bid = typeof msg.bid === 'string' ? msg.bid : '';
  const host = HOST_RE.test(msg.host || '') ? msg.host : 'play.sooplive.co.kr';
  if (!BID_RE.test(bid)) return { ok: false, error: 'denied' };
  const tabId = await ensureRelay(host);
  if (tabId == null) return { ok: false, error: 'relay' };
  try {
    const r = await chrome.tabs.sendMessage(tabId, { target: RELAY_MSG, cmd: 'send', bid, text: String(msg.text ?? '') });
    return r || { ok: false, error: 'relay' };
  } catch (_) {
    return { ok: false, error: 'relay' };
  }
}

async function openPopup() {
  // 이미 열려 있으면 새로 만들지 않고 앞으로 가져온다.
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
  const existing = wins.find((w) => (w.tabs || []).some((t) => (t.url || '').startsWith(PAGE_URL)));
  if (existing) {
    await chrome.windows.update(existing.id, { focused: true, drawAttention: true });
    return;
  }
  const { popupBounds } = await chrome.storage.local.get('popupBounds');
  const opts = { url: PAGE_URL + '?popup=1', type: 'popup', width: 400, height: 720 };
  if (popupBounds && Number.isFinite(popupBounds.width) && Number.isFinite(popupBounds.height)) {
    opts.width = Math.max(300, Math.round(popupBounds.width));
    opts.height = Math.max(300, Math.round(popupBounds.height));
    if (Number.isFinite(popupBounds.left) && Number.isFinite(popupBounds.top)) {
      opts.left = Math.round(popupBounds.left);
      opts.top = Math.round(popupBounds.top);
    }
  }
  await chrome.windows.create(opts);
}

// ───────────── 요청 헤더 ─────────────
// SOOP 서버가 Origin/Referer를 확인할 수 있어서, 확장프로그램에서 나가는
// 요청(API, 웹소켓)의 헤더를 일반 방송 페이지처럼 보이게 맞춘다.
async function installHeaderRules() {
  const headers = [
    { header: 'Origin', operation: 'set', value: 'https://play.sooplive.co.kr' },
    { header: 'Referer', operation: 'set', value: 'https://play.sooplive.co.kr/' }
  ];
  const rules = [
    {
      id: 1,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: headers },
      condition: {
        // 이 확장프로그램(사이드패널/팝업)이 보내는 요청에만 적용한다.
        // 범위를 지정하지 않으면 방송 페이지의 영상/채팅 요청까지 바뀌어 화면이 멈춘다.
        initiatorDomains: [chrome.runtime.id],
        regexFilter: '^(https|wss)://([a-z0-9-]+\\.)*sooplive\\.(co\\.kr|com)/',
        resourceTypes: ['xmlhttprequest', 'websocket']
      }
    },
    {
      // 프로필 사진/구독 아이콘 같은 이미지 요청: 핫링크 방지를 통과하도록 Referer를 맞춘다.
      id: 2,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [
        { header: 'Referer', operation: 'set', value: 'https://play.sooplive.co.kr/' }
      ] },
      condition: {
        initiatorDomains: [chrome.runtime.id],
        regexFilter: '^https://([a-z0-9-]+\\.)*sooplive\\.(co\\.kr|com)/',
        resourceTypes: ['image']
      }
    }
  ];
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [1, 2],
      addRules: rules
    });
  } catch (e) {
    console.warn('DNR rule 설치 실패', e);
  }
}
