// 채팅 전송 중계 스크립트
// ─────────────────────────────────────────────────────────────────────────────
// SOOP 채팅 서버는 "확장프로그램 출처(chrome-extension://)"에서 연 웹소켓의 채팅 글은
// 로그인을 해도 "손님은 채팅할 수 없음(코드 35)"으로 거절한다.
// 그래서 SOOP 출처(https://play.sooplive...)의 숨은 창 안에서 로그인 채팅 소켓을 열고,
// 이 스크립트가 로그인 → 입장 → 채팅 전송까지 대신 처리한다. (참조: 스트림 도우미의 채팅 중계 창)
//
// 동작 조건: 최상위 창이고 주소에 soop-chat-relay 가 있을 때만. 방송 페이지 본문은 받지 않는다(window.stop).
(() => {
  if (window.top !== window) return;
  if (!new URLSearchParams(location.search).has('soop-chat-relay')) return;
  try { window.stop(); } catch (_) {}

  const F = '\x0c';
  const UUID = '00000000-0000-0000-0000-000000000000';
  const SOOP_ID_RE = /^[a-z0-9_]{1,40}$/i;
  const CHAT_HOST_RE = /^chat-[a-z0-9-]+\.sooplive\.(com|co\.kr)$/i;
  const PING_MS = 20000;
  const GAP_MS = 1000;          // 방송마다 1초에 한 번
  const JOIN_SETTLE_MS = 1200;  // 입장 직후 바로 보내면 첫 글을 서버가 버린다
  const ECHO_MS = 4000;
  const OPEN_TIMEOUT_MS = 10000;
  const IDLE_MS = 5 * 60 * 1000;

  const API_HOST = 'live.' + location.hostname.replace(/^play\./, '');
  const LIVE_API = `https://${API_HOST}/afreeca/player_live_api.php`;

  const REJECT_TEXT = {
    2: 'SOOP 로그인이 안 됐어요',
    3: '채팅 서버가 패킷 형식을 받지 않았어요(코드 3)',
    14: '채팅 서버가 패킷 머리를 받지 않았어요(코드 14)',
    15: '채팅 서버가 패킷 내용을 받지 않았어요(코드 15)',
    16: '채팅방에 들어가 있지 않아요',
    19: '채팅 금지 중이에요',
    29: '실명 인증이 필요해요',
    34: '도배로 잠시 채팅 금지됐어요',
    35: '손님은 채팅할 수 없어요 — SOOP 로그인이 필요해요',
    39: '채팅이 얼려 있어요',
    40: '빈칸만 보낼 수 없어요',
    41: '강제 퇴장된 방송이에요',
    42: '지금 채팅할 수 없는 방송이에요',
    47: '느린 채팅 중이에요 — 잠시 뒤 보내 주세요',
    49: '채팅이 얼려 있어요(팬클럽만)',
    50: '채팅이 얼려 있어요(구독자만)',
    51: '채팅이 얼려 있어요(팬클럽 · 구독자만)',
    53: '금칙어가 들어 있어요',
    55: '스트리머가 등록한 이용자만 채팅할 수 있어요',
    56: '비정상 입장으로 막혔어요',
    70: '채팅에서 임시 차단됐어요',
    71: '채팅에서 임시 차단됐어요'
  };
  const rejectText = (ret) => REJECT_TEXT[ret] || `채팅 서버가 거절했어요(코드 ${ret})`;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8');

  // SOOP 플레이어처럼 바이너리로, 머리는 \x1d\t + 서비스(4) + 길이(6) + '00' + UUID(36)
  function packet(svc, body) {
    const len = encoder.encode(body).length;
    return encoder.encode(`\x1d\t${String(svc).padStart(4, '0')}${String(len).padStart(6, '0')}00${UUID}${body}`);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ───────────── 방송 정보 (이 창의 쿠키로 받아야 로그인 채팅 티켓 TK 가 온다) ─────────────
  async function getLive(bid) {
    let json;
    try {
      const res = await fetch(`${LIVE_API}?bjid=${encodeURIComponent(bid)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          bid, type: 'live', pwd: '', player_type: 'html5', mode: 'landing', from_api: '0'
        }).toString()
      });
      if (!res.ok) return { ok: false, error: 'server', detail: `방송 조회 HTTP ${res.status}` };
      json = await res.json();
    } catch (err) {
      return { ok: false, error: 'server', detail: '방송 조회 실패' };
    }
    const ch = json && json.CHANNEL;
    if (!ch) return { ok: false, error: 'server', detail: '방송 조회 응답 오류' };
    const result = Number(ch.RESULT);
    if (ch.BPWD === 'Y') return { ok: false, error: 'locked' };
    if (result === 0) return { ok: false, error: 'offline' };
    if (result === -6) return { ok: false, error: 'adult' };
    if (result !== 1) return { ok: false, error: 'server', detail: `방송 조회 RESULT=${result}` };

    const host = String(ch.CHDOMAIN || '').toLowerCase();
    const port = Number(ch.CHPT) + 1;
    const chatNo = String(ch.CHATNO || '');
    const ftk = typeof ch.FTK === 'string' ? ch.FTK : '';
    const tk = typeof ch.TK === 'string' && /^[\x21-\x7e]{1,2048}$/.test(ch.TK) ? ch.TK : '';
    if (!CHAT_HOST_RE.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535 ||
        !/^\d{1,12}$/.test(chatNo) || !ftk) {
      return { ok: false, error: 'server', detail: '채팅 서버 정보 없음' };
    }
    // TK 가 없다는 것은 이 창이 로그인 상태가 아니라는 뜻
    if (!tk) return { ok: false, error: 'login', detail: 'SOOP 로그인 정보(TK)를 받지 못했어요' };
    return { ok: true, host, port, chatNo, ftk: ftk.slice(0, 512), tk };
  }

  // ───────────── 방송별 로그인 채팅 연결 ─────────────
  const conns = new Map(); // bid -> conn
  let idleTimer = 0;

  function closeConn(bid) {
    const c = conns.get(bid);
    if (!c) return;
    conns.delete(bid);
    clearInterval(c.pingTimer);
    for (const w of c.waiters) w(false);
    try { c.ws.close(); } catch (_) {}
  }

  function resetIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      for (const bid of [...conns.keys()]) closeConn(bid);
      // 배경에 알려 이 창을 닫게 한다
      try { chrome.runtime.sendMessage({ type: 'relay-idle' }); } catch (_) {}
    }, IDLE_MS);
  }

  async function openChat(bid) {
    const existing = conns.get(bid);
    if (existing) return existing.ready;

    const info = await getLive(bid);
    if (!info.ok) return info;

    const conn = {
      ws: null, ready: null, userId: '', loginFlag: '', joinedAt: 0, lastSendAt: 0,
      sendTurn: Promise.resolve(), pingTimer: 0, waiters: new Set(), notices: [], lastReject: null
    };
    conns.set(bid, conn);

    conn.ready = new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
        if (!result.ok) closeConn(bid);
      };
      const timer = setTimeout(() => done({ ok: false, error: 'timeout' }), OPEN_TIMEOUT_MS);

      let ws;
      try {
        ws = new WebSocket(`wss://${info.host}:${info.port}/Websocket/${bid}`, 'chat');
      } catch (_) {
        return done({ ok: false, error: 'server' });
      }
      ws.binaryType = 'arraybuffer';
      conn.ws = ws;

      // 1) 로그인: [티켓][빈칸][플래그 16]
      ws.onopen = () => ws.send(packet(1, `${F}${info.tk}${F}${F}16${F}`));

      ws.onmessage = (event) => {
        const text = typeof event.data === 'string' ? event.data : decoder.decode(event.data);
        const head = text.startsWith('\x1d\t') ? 50 : text.startsWith('\x1b\t') ? 14 : 0;
        if (!head) return;
        const svc = Number(text.slice(2, 6));
        const fields = text.slice(head).split(F);
        const ret = Number(text.slice(12, 14)); // 0보다 크면 서버가 거절

        if (ret > 0) {
          conn.lastReject = { svc, ret };
          if (svc === 5 || conn.waiters.size) for (const w of conn.waiters) w(false);
          if (svc === 1 || svc === 2) {
            done({
              ok: false,
              error: ret === 2 || ret === 35 ? 'login' : 'rejected',
              detail: `${rejectText(ret)} · ${svc === 1 ? '로그인' : '입장'} 단계 코드 ${ret}`
            });
          }
          return;
        }

        if (svc === 1) {
          // 로그인 답: [1]=내 아이디, [2]=내 권한 플래그
          conn.loginFlag = String(fields[2] || '').slice(0, 20);
          conn.userId = String(fields[1] || '').slice(0, 60).replace(/\(\d+\)$/, '').toLowerCase();
          // 2) 입장
          ws.send(packet(2, `${F}${info.chatNo}${F}${info.ftk}${F}0${F}${F}${F}`));
        } else if (svc === 2) {
          conn.joinedAt = Date.now();
          // 3) 입장 뒤 내 플래그를 서버에 다시 알린다 (안 하면 손님 플래그가 남아 채팅이 거절됨)
          if (conn.userId && /^\d+\|\d+$/.test(conn.loginFlag)) {
            const [f1, f2] = conn.loginFlag.split('|').map(Number);
            ws.send(packet(12, `${F}${(f1 & ~(1 << 17)) >>> 0}|${f2}${F}0${F}`));
          }
          conn.pingTimer = setInterval(() => {
            try { ws.send(packet(0, F)); } catch (_) {}
          }, PING_MS);
          done({ ok: true });
        } else if (svc === 5) {
          // 내가 보낸 글이 돌아오면 전송 성공으로 본다
          const from = String(fields[2] || '').replace(/\(\d+\)$/, '').toLowerCase();
          const body = String(fields[1] || '').replace(/\r/g, '');
          if (conn.userId && from === conn.userId) for (const w of conn.waiters) w(body);
        } else if (conn.waiters.size && ![0, 4, 7, 12, 127].includes(svc)) {
          conn.notices.push(`${svc}${fields[1] ? `:${String(fields[1]).slice(0, 24)}` : ''}`);
          if (conn.notices.length > 4) conn.notices.shift();
        }
      };

      ws.onerror = () => done({ ok: false, error: 'server' });
      ws.onclose = () => {
        done({ ok: false, error: 'server' });
        if (conns.get(bid) === conn) closeConn(bid);
      };
    });
    return conn.ready;
  }

  // 방송마다 1초 간격을 지키며 차례대로 보낸다
  async function takeTurn(conn) {
    const turn = conn.sendTurn.then(async () => {
      const wait = Math.max(conn.lastSendAt + GAP_MS, conn.joinedAt + JOIN_SETTLE_MS) - Date.now();
      if (wait > 0) await sleep(wait);
      conn.lastSendAt = Date.now();
    });
    conn.sendTurn = turn;
    await turn;
  }

  async function sendChat(bid, rawText) {
    if (!SOOP_ID_RE.test(String(bid || ''))) return { ok: false, error: 'denied' };
    bid = bid.toLowerCase();
    // 패킷을 깨뜨리는 제어 문자 제거, 300자까지
    const text = String(rawText ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 300);
    if (!text) return { ok: false, error: 'empty' };

    resetIdle();
    const opened = await openChat(bid);
    if (!opened.ok) return opened;

    const conn = conns.get(bid);
    if (!conn || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) return { ok: false, error: 'server' };
    if (!conn.userId) return { ok: false, error: 'login', detail: '로그인 답에 내 아이디가 없어요' };

    await takeTurn(conn);
    if (conns.get(bid) !== conn || conn.ws.readyState !== WebSocket.OPEN) return { ok: false, error: 'server' };

    conn.notices = [];
    conn.lastReject = null;
    const echoed = new Promise((resolve) => {
      let timer = 0;
      const waiter = (body) => {
        if (body !== false && body !== text) return; // 앞서 보낸 다른 글
        clearTimeout(timer);
        conn.waiters.delete(waiter);
        resolve(body === text);
      };
      timer = setTimeout(() => { conn.waiters.delete(waiter); resolve(false); }, ECHO_MS);
      conn.waiters.add(waiter);
    });

    try {
      // 4) 채팅 전송: 서비스 5 [내용][0]
      conn.ws.send(packet(5, `${F}${text}${F}0${F}`));
    } catch (_) {
      return { ok: false, error: 'server' };
    }

    if (await echoed) return { ok: true };
    if (conn.lastReject) {
      const { svc, ret } = conn.lastReject;
      return {
        ok: false,
        error: ret === 2 || ret === 35 ? 'login' : 'rejected',
        detail: `${rejectText(ret)} (svc ${svc} · 코드 ${ret})`
      };
    }
    const detail = [...conn.notices, `로그인 ${conn.loginFlag || '?'}`].join(' · ').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160);
    return { ok: false, error: 'unconfirmed', detail };
  }

  // ───────────── 배경(background.js)과의 통신 ─────────────
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.target !== 'soop-chat-relay' || sender.id !== chrome.runtime.id) return false;
    if (msg.cmd === 'ping') {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.cmd === 'send') {
      sendChat(msg.bid, msg.text).then(sendResponse, () => sendResponse({ ok: false, error: 'server' }));
      return true; // 비동기 응답
    }
    if (msg.cmd === 'close') {
      for (const bid of [...conns.keys()]) closeConn(bid);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  window.addEventListener('pagehide', () => {
    for (const bid of [...conns.keys()]) closeConn(bid);
  });

  resetIdle();
})();
