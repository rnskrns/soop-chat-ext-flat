// SOOP 방송 조회 + 채팅 WebSocket 클라이언트
// 참고: zzik2/soop4j (패킷 형식, 엔드포인트), getCurrentThread/soopapi (조회 파라미터, 필드 위치)

const LIVE_API = 'https://live.sooplive.co.kr/afreeca/player_live_api.php';

const STARTER = '\x1b\t';
const SEP = '\f';
const PROTOCOL_VERSION = '16';

const TYPE = {
  PING: '0000',
  CONNECT: '0001',
  ENTER: '0002',
  EXIT: '0004',
  CHAT: '0005',
  DISCONNECT: '0007',
  TEXT_DONATION: '0018',
  AD_BALLOON: '0087',
  SUBSCRIBE: '0093',
  NOTIFICATION: '0104',
  VIDEO_DONATION: '0105',
  EMOTICON: '0109'
};

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

function buildPacket(code, payload) {
  const len = enc.encode(payload).length;
  if (len > 999999) throw new Error('패킷이 너무 큽니다');
  return STARTER + code + String(len).padStart(6, '0') + '00' + payload;
}

const connectPacket = () => buildPacket(TYPE.CONNECT, SEP.repeat(3) + PROTOCOL_VERSION + SEP);
const joinPacket = (chatNo) => buildPacket(TYPE.ENTER, SEP + chatNo + SEP.repeat(5));
const pingPacket = () => buildPacket(TYPE.PING, SEP);

function parsePacket(text) {
  if (!text.startsWith(STARTER) || text.length < 14) return null;
  const code = text.substring(2, 6);
  const parts = text.split(SEP);
  return { code, parts };
}

// ───────────── 뱃지 ─────────────
// 등급 플래그는 "주|보조" 형식. 비트 정의는 getCurrentThread/soopapi 의 UserFlag / UserFlag2 를 따른다.
const P = { BJ: 4, FANCLUB: 32, MANAGER: 256, TOPFAN: 32768, VIP_BOTH: 1 << 19, VIP_MONTHLY: 1 << 31, FOLLOWER: 1 << 28 };
// 열혈팬 등급 비트 (주 플래그). 채팅 DOM 의 userflag 로 확인한 값:
//   누적만 = 15번 / 월간만 = 31번 / 누적+월간 = 15번 + 19번
const S = [
  // 보조 그룹의 기간 플래그 (긴 것부터)
  { bit: 1 << 22, months: 36 },
  { bit: 1 << 20, months: 24 },
  { bit: 1 << 19, months: 12 },
  { bit: 1 << 18, months: 6 },
  { bit: 1 << 23, months: 3 }
];

function parseMask(text) {
  const n = Number(String(text || '').trim());
  return Number.isFinite(n) ? (n >>> 0) : 0;
}

function safeColor(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (/^#?[0-9a-fA-F]{6}$/.test(s)) return s.startsWith('#') ? s : '#' + s;
  return '';
}

export function decodeBadges(flag, subMonth) {
  const out = [];
  const [a, b] = String(flag || '').split('|');
  const pm = parseMask(a);
  const sm = parseMask(b);
  const has = (m, bit) => (m & bit) !== 0;

  if (has(pm, P.BJ)) out.push({ cls: 'bj', text: '방송인' });
  if (has(pm, P.MANAGER)) out.push({ cls: 'mgr', text: '매니저' });

  // 구독 뱃지: 화면에는 "구독"만 표시하고, 개월 수는 마우스를 올렸을 때만 보여준다.
  const months = parseInt(subMonth, 10);
  const period = S.find((p) => has(sm, p.bit));
  if ((Number.isFinite(months) && months > 0) || has(pm, P.FOLLOWER) || period) {
    const tip = months > 0 ? `구독 ${months}개월` : (period ? `구독 ${period.months}개월+` : '구독');
    out.push({ cls: 'sub', text: '구독', title: tip });
  }
  // SOOP 채팅과 같은 순서: 구독 → 등급(열혈팬이면 "열", 아니면 팬클럽 "F")
  const cumulative = has(pm, P.TOPFAN);
  const both = cumulative && has(pm, P.VIP_BOTH);
  const monthly = has(pm, P.VIP_MONTHLY);
  if (cumulative || monthly) {
    // 열혈팬 유형: 누적(기본) / 월간 / 누적 · 월간
    const kind = both ? 'vip-both' : monthly ? 'vip-monthly' : '';
    const label = kind === 'vip-both' ? '누적 · 월간 열혈팬' : kind === 'vip-monthly' ? '월간 열혈팬' : '누적 열혈팬';
    out.push({ cls: 'vip', kind, text: '열', title: `${label} (flag ${a || 0}|${b || 0})` });
  } else if (has(pm, P.FANCLUB)) out.push({ cls: 'fanb', text: 'F', title: `팬클럽 (flag ${a || 0}|${b || 0})` });
  return out;
}

/**
 * 방송 정보 조회.
 * 반환: { online, bid, nick, title, bno, chatNo, chatDomain, chatPort, adult }
 */
export async function fetchLive(bid) {
  const body = new URLSearchParams({
    bid,
    type: 'live',
    pwd: '',
    player_type: 'html5',
    stream_type: 'common',
    quality: 'HD',
    mode: 'landing',
    from_api: '0',
    is_revive: 'false'
  });
  const res = await fetch(`${LIVE_API}?bjid=${encodeURIComponent(bid)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    credentials: 'omit'
  });
  if (!res.ok) throw new Error(`방송 조회 실패 (HTTP ${res.status})`);
  const json = await res.json();
  const ch = json && json.CHANNEL;
  if (!ch || ch.RESULT === undefined || ch.RESULT === null) {
    throw new Error('방송 조회 응답 형식이 올바르지 않습니다');
  }
  const result = Number(ch.RESULT);
  if (result === 0) return { online: false, bid };
  if (result === -6) return { online: false, bid, adult: true, title: ch.TITLE };
  if (result !== 1) throw new Error(`방송 조회 오류 (RESULT=${result})`);
  return {
    online: true,
    bid: ch.BJID || bid,
    nick: ch.BJNICK || bid,
    title: ch.TITLE || '',
    bno: ch.BNO,
    chatNo: ch.CHATNO,
    chatDomain: String(ch.CHDOMAIN || '').toLowerCase(),
    chatPort: Number(ch.CHPT) + 1
  };
}

/**
 * 읽기 전용(익명) 채팅 연결.
 * handlers: { onOpen, onEnter, onChat({userId, nick, message}), onEvent({kind, text}), onClose(reason) }
 */
export class SoopChat {
  constructor(live, handlers = {}) {
    this.live = live;
    this.h = handlers;
    this.ws = null;
    this.pingTimer = null;
    this.closedByUser = false;
    this.entered = false;
  }

  connect() {
    const { chatDomain, chatPort, bid } = this.live;
    if (!chatDomain || !chatPort || !this.live.chatNo) {
      throw new Error('채팅 서버 정보가 없습니다');
    }
    const url = `wss://${chatDomain}:${chatPort}/Websocket/${bid}`;
    const ws = new WebSocket(url, 'chat');
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      ws.send(connectPacket());
      this.h.onOpen && this.h.onOpen();
    };
    ws.onmessage = (ev) => {
      const text = typeof ev.data === 'string' ? ev.data : dec.decode(ev.data);
      this._handle(text);
    };
    ws.onerror = () => {};
    ws.onclose = (ev) => {
      this._stopPing();
      if (this.ws === ws) this.ws = null;
      this.h.onClose && this.h.onClose(this.closedByUser ? 'user' : (ev.reason || `code ${ev.code}`));
    };
  }

  _handle(text) {
    const p = parsePacket(text);
    if (!p) return;
    const { code, parts } = p;
    switch (code) {
      case TYPE.CONNECT:
        this.ws && this.ws.send(joinPacket(this.live.chatNo));
        break;
      case TYPE.ENTER:
        if (!this.entered) {
          this.entered = true;
          this._startPing();
          this.h.onEnter && this.h.onEnter();
        }
        break;
      case TYPE.CHAT: {
        // parts[0]=헤더, [1]=메시지, [2]=아이디, [6]=닉네임
        const message = parts[1];
        if (message === undefined) break;
        // [7]=등급 플래그("주|보조"), [8]=구독 개월, [9]/[10]=닉네임 색(라이트/다크)
        const flag = parts[7] || '';
        this.h.onChat && this.h.onChat({
          userId: parts[2] || '',
          nick: parts[6] || parts[2] || '',
          message,
          flag,
          badges: decodeBadges(flag, parts[8]),
          color: safeColor(parts[9]),
          colorDark: safeColor(parts[10])
        });
        break;
      }
      case TYPE.EMOTICON: {
        // OGQ 이모티콘: 상품 ID(숫자 10~16자리) + 하위 번호(1~3자리)로 이미지 주소를 만든다.
        // 패킷 칸 위치를 확정하지 못해 숫자 모양으로 찾는다. 콘솔에 원본을 남겨 확인할 수 있게 한다.
        console.debug('[SOOP 0109 이모티콘]', parts);
        const pi = parts.findIndex((v) => /^\d{10,16}$/.test(v));
        let img = null;
        if (pi >= 0) {
          const after = parts.slice(pi + 1).find((v) => /^\d{1,3}$/.test(v));
          const before = parts.slice(0, pi).reverse().find((v) => /^\d{1,3}$/.test(v));
          const sub = after !== undefined ? after : before;
          if (sub !== undefined) {
            const base = `https://ogq-sticker-global-cdn-z01.sooplive.com/sticker/${parts[pi]}/${sub}_160`;
            img = { url: `${base}.webp`, staticUrl: `${base}.png` };
          }
        }
        this.h.onEvent && this.h.onEvent({
          kind: 'emoticon',
          text: `${parts[7] || parts[6] || ''}님이 이모티콘을 보냈습니다`,
          img
        });
        break;
      }
      case TYPE.TEXT_DONATION:
        this.h.onEvent && this.h.onEvent({
          kind: 'donation',
          text: `${parts[3] || parts[2] || ''}님이 풍선 ${parts[4] || ''}개를 선물했습니다`
        });
        break;
      case TYPE.VIDEO_DONATION:
        this.h.onEvent && this.h.onEvent({
          kind: 'donation',
          text: `${parts[4] || parts[3] || ''}님이 영상풍선 ${parts[5] || ''}개를 선물했습니다`
        });
        break;
      case TYPE.AD_BALLOON:
        this.h.onEvent && this.h.onEvent({
          kind: 'donation',
          text: `${parts[4] || parts[3] || ''}님이 애드벌룬 ${parts[10] || ''}개를 선물했습니다`
        });
        break;
      case TYPE.SUBSCRIBE:
        this.h.onEvent && this.h.onEvent({
          kind: 'sub',
          text: `${parts[3] || parts[2] || ''}님이 구독했습니다 (${parts[4] || ''}개월)`
        });
        break;
      case TYPE.NOTIFICATION:
        if (parts[4]) this.h.onEvent && this.h.onEvent({ kind: 'notice', text: parts[4] });
        break;
      case TYPE.DISCONNECT:
        this.close();
        break;
      default:
        break;
    }
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(pingPacket());
    }, 60000);
  }

  _stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  close() {
    this.closedByUser = true;
    this._stopPing();
    try { this.ws && this.ws.close(1000, 'client'); } catch (_) {}
  }
}

// 현재 탭 URL에서 스트리머 ID 추출: https://play.sooplive.co.kr/{bid}/{bno}
export function bidFromUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)sooplive\.(co\.kr|com)$/.test(u.hostname)) return null;
    if (u.hostname.split('.')[0] !== 'play') return null;
    const seg = u.pathname.split('/').filter(Boolean)[0];
    return seg && /^[A-Za-z0-9_]{2,30}$/.test(seg) ? seg : null;
  } catch (_) {
    return null;
  }
}
