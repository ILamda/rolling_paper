'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { newJoinKey, openDb, newCode, hashPassword, checkPassword, getSetting, setSetting, tx, now } = require('./db');
const { moderate, MAX_LEN } = require('./filter');

const COLORS = ['butter', 'peach', 'rose', 'lilac', 'sky', 'sage'];
const SESSION_DAYS = 30;
const STRIKES_FOR_REVIEW = 3; // 반려·신고가 이만큼 쌓인 사람의 쪽지는 모두 검토로 보낸다
// 기본 공개 시각: 수료식 행사가 모두 끝난 뒤 (2027-01-19 18:00 KST). 관리자 화면에서 바꿀 수 있다.
const DEFAULT_OPEN_AT = Date.UTC(2027, 0, 19, 9, 0, 0);

function createApp({ dbFile, adminPassword } = {}) {
  const db = openDb(dbFile || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'rolling-paper.db'));

  // 전체 관리자 비밀번호: 환경변수 → 없으면 최초 실행 시 만들어 DB에 저장하고 로그로 알려 준다.
  let adminPw = adminPassword || process.env.ADMIN_PASSWORD || getSetting(db, 'admin_password');
  if (!adminPw) {
    adminPw = crypto.randomBytes(9).toString('base64url');
    setSetting(db, 'admin_password', adminPw);
    console.log(`\n[롤링페이퍼] 전체 관리자 비밀번호가 생성되었습니다: ${adminPw}\n  (ADMIN_PASSWORD 환경변수로 바꿀 수 있어요)\n`);
  }

  const logManagerEnv = () => {
    const raw = process.env.MANAGER_PASSWORDS;
    if (raw == null) console.log('[롤링페이퍼] MANAGER_PASSWORDS 환경 변수가 없습니다 (지역 운영진 비밀번호는 관리자 화면에서 정할 수 있어요)');
    else console.log(`[롤링페이퍼] MANAGER_PASSWORDS에서 읽은 지역: ${Object.keys(envManagerPw()).join(', ') || '(없음 — 형식을 확인하세요: 대전=비번,대구=비번,부산=비번)'}`);
  };
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('X-Frame-Options', 'DENY');
    next();
  });

  // ── 공통 유틸 ───────────────────────────────────────────────
  const q = (sql) => db.prepare(sql);
  const cookies = (req) =>
    Object.fromEntries(
      (req.headers.cookie || '')
        .split(';')
        .map((c) => c.trim().split('='))
        .filter((p) => p[0])
        .map(([k, ...v]) => [k, decodeURIComponent(v.join('='))])
    );
  const fail = (res, status, error) => res.status(status).json({ error });

  function setCookie(req, res, name, value, maxAgeSec) {
    const secure = req.secure || process.env.COOKIE_SECURE === '1';
    res.append(
      'Set-Cookie',
      `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`
    );
  }

  function createSession({ memberId = null, isAdmin = false, regionId = null, days = SESSION_DAYS }) {
    const token = crypto.randomBytes(32).toString('base64url');
    q('INSERT INTO sessions (token, member_id, is_admin, region_id, expires_at) VALUES (?, ?, ?, ?, ?)').run(
      token, memberId, isAdmin ? 1 : 0, regionId, now() + days * 86400e3
    );
    return token;
  }

  // 간단한 메모리 rate limiter
  const buckets = new Map();
  function limited(key, max, windowMs) {
    const t = now();
    const arr = (buckets.get(key) || []).filter((x) => t - x < windowMs);
    const over = arr.length >= max;
    if (!over) arr.push(t);
    buckets.set(key, arr);
    return over;
  }
  setInterval(() => {
    const t = now();
    for (const [k, arr] of buckets) if (!arr.some((x) => t - x < 3600e3)) buckets.delete(k);
    q('DELETE FROM sessions WHERE expires_at < ?').run(t);
  }, 600e3).unref();

  // 다른 사이트에서 보낸 요청(CSRF) 차단: 변경 요청은 우리 페이지만 붙이는 헤더가 있어야 한다.
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'rolling-paper') return fail(res, 403, '잘못된 요청이에요');
    next();
  });

  function loadSession(req, cookieName, admin) {
    const token = cookies(req)[cookieName];
    if (!token) return null;
    const s = q('SELECT * FROM sessions WHERE token = ? AND expires_at > ? AND is_admin = ?').get(token, now(), admin ? 1 : 0);
    return s ? { ...s, token } : null;
  }

  const MEMBER_SQL = `SELECT m.id, m.name, m.class_id, c.name AS track_name, c.region_id, r.name AS region_name
                        FROM members m JOIN classes c ON c.id = m.class_id JOIN regions r ON r.id = c.region_id`;

  function requireMember(req, res, next) {
    const s = loadSession(req, 'rp_s', false);
    const m = s && q(`${MEMBER_SQL} WHERE m.id = ?`).get(s.member_id);
    if (!m) return fail(res, 401, '로그인이 필요해요');
    req.member = m;
    next();
  }

  function requireAdmin(req, res, next) {
    const s = loadSession(req, 'rp_a', true);
    if (!s) return fail(res, 401, '관리자 로그인이 필요해요');
    req.adminRegion = s.region_id; // null = 전체 관리자
    next();
  }
  const requireSuper = (req, res, next) => (req.adminRegion == null ? next() : fail(res, 403, '전체 관리자만 할 수 있어요'));

  const settings = () => ({
    title: getSetting(db, 'title', '수료 롤링페이퍼'),
    subtitle: getSetting(db, 'subtitle', '함께한 시간에 고마움을 전해요'),
    openAt: Number(getSetting(db, 'open_at', String(DEFAULT_OPEN_AT))) || 0,
    maxPerPair: Number(getSetting(db, 'max_per_pair', '3')) || 3,
  });
  // 지역 공개 시각이 따로 있으면 그것을, 없으면 전체 공개 시각을 따른다
  const openAtFor = (regionId, s = settings()) => {
    const r = q('SELECT open_at FROM regions WHERE id = ?').get(regionId);
    return r && r.open_at != null ? r.open_at : s.openAt;
  };
  const isOpenAt = (openAt) => !openAt || now() >= openAt;
  const customWords = () => q('SELECT word, level FROM custom_words').all();

  function regionsWithTracks(onlyRegion = null) {
    // 입장 링크 키가 비어 있는 지역이 있으면 바로 만들어 둔다
    for (const r of q('SELECT id FROM regions WHERE join_key IS NULL OR join_key = \'\'').all()) q('UPDATE regions SET join_key = ? WHERE id = ?').run(newJoinKey(), r.id);
    const regions = q('SELECT id, name, open_at, join_key, admin_hash IS NOT NULL AS has_admin FROM regions ORDER BY sort, id').all()
      .filter((r) => onlyRegion == null || r.id === onlyRegion);
    const tracks = q('SELECT c.id, c.region_id, c.name, (SELECT COUNT(*) FROM members m WHERE m.class_id = c.id) AS count FROM classes c ORDER BY c.sort, c.id').all();
    return regions.map((r) => ({ ...r, has_admin: !!r.has_admin, tracks: tracks.filter((t) => t.region_id === r.id) }));
  }

  // ── 공개 ───────────────────────────────────────────────────
  // 배포 플랫폼이 서버가 살아 있는지 확인하는 주소
  app.get('/healthz', (req, res) => {
    q('SELECT 1').get();
    res.json({ ok: true });
  });

  app.get('/api/meta', (req, res) => {
    const s = settings();
    res.json({ title: s.title, subtitle: s.subtitle, now: now() });
  });

  app.post('/api/login', (req, res) => {
    if (limited(`login:${req.ip}`, 15, 10 * 60e3)) return fail(res, 429, '시도가 너무 많아요. 10분 뒤에 다시 해 주세요');
    const code = String(req.body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const m = code && q('SELECT id FROM members WHERE code = ?').get(code);
    if (!m) return fail(res, 401, '접속 코드를 다시 확인해 주세요');
    q('UPDATE members SET last_login_at = ? WHERE id = ?').run(now(), m.id);
    setCookie(req, res, 'rp_s', createSession({ memberId: m.id }), SESSION_DAYS * 86400);
    res.json({ ok: true });
  });

  // ── 지역 입장 링크: 이름 고르기 + PIN ─────────────────────────
  const regionByKey = (key) => q('SELECT id, name FROM regions WHERE join_key = ?').get(String(key || '').toLowerCase());
  const validPin = (p) => /^\d{4}$/.test(p);

  // 기본 주소(/)로 들어왔을 때 쓸 지역: DEFAULT_REGION 환경 변수 → 명단이 있는 지역이 하나뿐이면 그 지역 → 명단이 아직 없으면 첫 지역
  app.get('/api/join-default', (req, res) => {
    const regions = q(`SELECT r.id, r.name, r.join_key, (SELECT COUNT(*) FROM members m JOIN classes c ON c.id = m.class_id WHERE c.region_id = r.id) AS n
                         FROM regions r ORDER BY r.sort, r.id`).all();
    const want = String(process.env.DEFAULT_REGION || '').trim();
    const withMembers = regions.filter((r) => r.n > 0);
    const r = (want && regions.find((x) => x.name === want))
      || (withMembers.length === 1 ? withMembers[0] : null)
      || (withMembers.length === 0 ? regions[0] : null);
    if (!r) return fail(res, 404, '지역 입장 링크로 들어와 주세요');
    res.json({ key: r.join_key });
  });

  app.get('/api/join/:key', (req, res) => {
    if (limited(`joinv:${req.ip}`, 60, 10 * 60e3)) return fail(res, 429, '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요');
    const r = regionByKey(req.params.key);
    if (!r) return fail(res, 404, '입장 링크가 맞지 않아요. 운영진에게 새 링크를 받아 주세요');
    const tracks = q('SELECT id, name FROM classes WHERE region_id = ? ORDER BY sort, id').all(r.id);
    const members = q(`SELECT m.id, m.name, m.class_id, m.pin_hash IS NOT NULL AS has_pin FROM members m
                         JOIN classes c ON c.id = m.class_id WHERE c.region_id = ? ORDER BY m.name COLLATE NOCASE, m.id`).all(r.id);
    res.json({
      region: r,
      tracks: tracks
        .map((t) => ({ ...t, members: members.filter((m) => m.class_id === t.id).map((m) => ({ id: m.id, name: m.name, hasPin: !!m.has_pin })) }))
        .filter((t) => t.members.length),
    });
  });

  app.post('/api/join/:key/login', (req, res) => {
    if (limited(`pin:${req.ip}`, 30, 10 * 60e3)) return fail(res, 429, '시도가 너무 많아요. 10분 뒤에 다시 해 주세요');
    const r = regionByKey(req.params.key);
    if (!r) return fail(res, 404, '입장 링크가 맞지 않아요');
    const id = Number(req.body?.memberId);
    const pin = String(req.body?.pin || '');
    const m = q('SELECT m.id, m.pin_hash FROM members m JOIN classes c ON c.id = m.class_id WHERE m.id = ? AND c.region_id = ?').get(id, r.id);
    if (!m) return fail(res, 404, '이름을 다시 골라 주세요');
    if (!validPin(pin)) return fail(res, 400, '숫자 4자리를 입력해 주세요');
    let firstTime = false;
    if (!m.pin_hash) {
      // 처음 들어오는 사람: 이 PIN을 본인 것으로 정한다 (동시에 두 사람이 정하면 먼저 저장된 쪽만 인정)
      firstTime = q('UPDATE members SET pin_hash = ?, pin_set_at = ? WHERE id = ? AND pin_hash IS NULL').run(hashPassword(pin), now(), m.id).changes === 1;
      if (!firstTime) return fail(res, 409, '방금 다른 곳에서 PIN이 정해졌어요. 다시 시도해 주세요');
    } else {
      // 한 사람당 10분에 5번까지만 틀릴 수 있다
      if (limited(`pinm:${m.id}`, 5, 10 * 60e3)) return fail(res, 429, 'PIN을 여러 번 틀렸어요. 10분 뒤에 다시 해 주세요');
      if (!checkPassword(pin, m.pin_hash)) return fail(res, 401, 'PIN이 맞지 않아요');
    }
    q('UPDATE members SET last_login_at = ? WHERE id = ?').run(now(), m.id);
    setCookie(req, res, 'rp_s', createSession({ memberId: m.id }), SESSION_DAYS * 86400);
    res.json({ ok: true, firstTime });
  });

  app.post('/api/logout', (req, res) => {
    const s = loadSession(req, 'rp_s', false);
    if (s) q('DELETE FROM sessions WHERE token = ?').run(s.token);
    setCookie(req, res, 'rp_s', '', 0);
    res.json({ ok: true });
  });

  // ── 수강생 ─────────────────────────────────────────────────
  app.get('/api/me', requireMember, (req, res) => {
    const m = req.member;
    const s = settings();
    const counts = q(
      `SELECT COUNT(*) AS total, SUM(read_at IS NULL) AS unread FROM notes WHERE recipient_id = ? AND status = 'approved'`
    ).get(m.id);
    const openAt = openAtFor(m.region_id, s);
    res.json({
      me: { id: m.id, name: m.name, trackId: m.class_id, trackName: m.track_name, regionId: m.region_id, regionName: m.region_name },
      // 지역끼리는 완전히 분리: 내 지역 정보만 내려 준다
      // 명단이 비어 있는 칸(예: 아직 등록 안 한 운영진)은 수강생 화면에 보이지 않게 한다
      regions: regionsWithTracks(m.region_id).map((r) => ({ id: r.id, name: r.name, tracks: r.tracks.filter((t) => t.count > 0).map(({ id, name }) => ({ id, name })) })),
      received: counts.total || 0,
      unread: counts.unread || 0,
      open: isOpenAt(openAt),
      openAt,
      maxLen: MAX_LEN,
      colors: COLORS,
    });
  });

  app.get('/api/board/:trackId', requireMember, (req, res) => {
    const track = q('SELECT c.id, c.name, c.region_id, r.name AS region_name FROM classes c JOIN regions r ON r.id = c.region_id WHERE c.id = ?')
      .get(Number(req.params.trackId));
    // 다른 지역 트랙은 존재 여부도 알 수 없게 같은 404로 응답
    if (!track || track.region_id !== req.member.region_id) return fail(res, 404, '트랙을 찾을 수 없어요');
    const members = q(
      `SELECT m.id, m.name,
              (SELECT COUNT(*) FROM notes n WHERE n.recipient_id = m.id AND n.sender_id = ? AND n.status IN ('approved','pending')) AS sent
         FROM members m WHERE m.class_id = ? ORDER BY m.name COLLATE NOCASE, m.id`
    ).all(req.member.id, track.id);
    res.json({ track, members: members.map((x) => ({ ...x, isMe: x.id === req.member.id })) });
  });

  app.post('/api/notes', requireMember, (req, res) => {
    const me = req.member;
    const recipientId = Number(req.body?.recipientId);
    const color = COLORS.includes(req.body?.color) ? req.body.color : COLORS[0];
    const anonymous = req.body?.anonymous ? 1 : 0;
    const body = String(req.body?.body || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const recipient = q(`${MEMBER_SQL} WHERE m.id = ?`).get(recipientId);
    if (!recipient || recipient.region_id !== me.region_id) return fail(res, 404, '받는 사람을 찾을 수 없어요');
    if (recipient.id === me.id) return fail(res, 400, '나에게는 쪽지를 보낼 수 없어요');
    const s = settings();

    if (limited(`note:${me.id}`, 8, 60e3) || limited(`note10:${me.id}`, 40, 10 * 60e3)) {
      return fail(res, 429, '쪽지를 너무 빨리 보내고 있어요. 잠시 후에 다시 보내 주세요');
    }

    const pair = q(
      `SELECT COUNT(*) AS n FROM notes WHERE sender_id = ? AND recipient_id = ? AND status IN ('approved','pending')`
    ).get(me.id, recipient.id).n;
    if (pair >= s.maxPerPair) return fail(res, 400, `한 사람에게는 쪽지를 ${s.maxPerPair}장까지 남길 수 있어요`);

    if (q(`SELECT 1 FROM notes WHERE sender_id = ? AND recipient_id = ? AND body = ?`).get(me.id, recipient.id, body)) {
      return fail(res, 400, '같은 내용의 쪽지를 이미 보냈어요');
    }

    const mod = moderate(body, customWords());
    if (mod.action === 'block') return fail(res, 400, mod.message);

    let status = mod.action === 'review' ? 'pending' : 'approved';
    const reasons = [...mod.reasons];

    // 장난 쪽지로 반려·신고를 여러 번 받은 사람은 이후 쪽지를 모두 검토
    const strikes = q(`SELECT COUNT(*) AS n FROM notes WHERE sender_id = ? AND (status = 'rejected' OR reported = 1)`).get(me.id).n;
    if (strikes >= STRIKES_FOR_REVIEW && status === 'approved') {
      status = 'pending';
      reasons.push(`반려·신고 ${strikes}회 이력`);
    }
    // 같은 문장을 여러 사람에게 복사해 붙이는 경우
    const copies = q(`SELECT COUNT(DISTINCT recipient_id) AS n FROM notes WHERE sender_id = ? AND body = ?`).get(me.id, body).n;
    if (copies >= 5 && status === 'approved') {
      status = 'pending';
      reasons.push('같은 문장을 여러 명에게 보냄');
    }

    const info = q(
      `INSERT INTO notes (sender_id, recipient_id, body, color, anonymous, status, flag_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(me.id, recipient.id, body, color, anonymous, status, reasons.join(', ') || null, now());

    res.json({
      ok: true,
      id: Number(info.lastInsertRowid),
      status,
      message: status === 'pending' ? '접수됐어요. 운영진 확인 후 전달됩니다.' : `${recipient.name}님에게 쪽지를 남겼어요`,
    });
  });

  app.get('/api/notes/inbox', requireMember, (req, res) => {
    const openAt = openAtFor(req.member.region_id);
    const count = q(`SELECT COUNT(*) AS n FROM notes WHERE recipient_id = ? AND status = 'approved'`).get(req.member.id).n;
    if (!isOpenAt(openAt)) return res.json({ locked: true, openAt, count, notes: [] });
    const notes = q(
      `SELECT n.id, n.body, n.color, n.anonymous, n.created_at, n.read_at, m.name AS sender_name, c.name AS sender_track, r.name AS sender_region
         FROM notes n JOIN members m ON m.id = n.sender_id JOIN classes c ON c.id = m.class_id JOIN regions r ON r.id = c.region_id
        WHERE n.recipient_id = ? AND n.status = 'approved' ORDER BY n.created_at`
    ).all(req.member.id);
    res.json({
      locked: false,
      count,
      notes: notes.map((n) => ({
        id: n.id,
        body: n.body,
        color: n.color,
        from: n.anonymous ? null : n.sender_name,
        fromTrack: n.anonymous ? null : `${n.sender_region} ${n.sender_track}`,
        createdAt: n.created_at,
        unread: n.read_at == null,
      })),
    });
  });

  app.post('/api/notes/read-all', requireMember, (req, res) => {
    if (isOpenAt(openAtFor(req.member.region_id))) {
      q(`UPDATE notes SET read_at = ? WHERE recipient_id = ? AND status = 'approved' AND read_at IS NULL`).run(now(), req.member.id);
    }
    res.json({ ok: true });
  });

  app.post('/api/notes/:id/report', requireMember, (req, res) => {
    const r = q(`UPDATE notes SET status = 'hidden', reported = 1 WHERE id = ? AND recipient_id = ? AND status = 'approved'`).run(
      Number(req.params.id), req.member.id
    );
    if (!r.changes) return fail(res, 404, '쪽지를 찾을 수 없어요');
    res.json({ ok: true });
  });

  app.get('/api/notes/sent', requireMember, (req, res) => {
    const notes = q(
      `SELECT n.id, n.body, n.color, n.anonymous, n.status, n.created_at, m.name AS to_name, c.name AS to_track, r.name AS to_region
         FROM notes n JOIN members m ON m.id = n.recipient_id JOIN classes c ON c.id = m.class_id JOIN regions r ON r.id = c.region_id
        WHERE n.sender_id = ? ORDER BY n.created_at DESC`
    ).all(req.member.id);
    res.json({
      notes: notes.map((n) => ({
        id: n.id,
        body: n.body,
        color: n.color,
        anonymous: !!n.anonymous,
        // 받는 사람이 숨긴 것은 보낸 사람에게는 '전달됨'으로 보여 준다
        status: n.status === 'hidden' ? 'approved' : n.status,
        createdAt: n.created_at,
        to: n.to_name,
        toTrack: `${n.to_region} ${n.to_track}`,
      })),
    });
  });

  app.delete('/api/notes/:id', requireMember, (req, res) => {
    const r = q(`DELETE FROM notes WHERE id = ? AND sender_id = ? AND status IN ('approved','pending')`).run(Number(req.params.id), req.member.id);
    if (!r.changes) return fail(res, 404, '쪽지를 찾을 수 없어요');
    res.json({ ok: true });
  });

  // ── 관리자 ─────────────────────────────────────────────────
  // 전체 관리자 비밀번호 또는 지역 매니저 비밀번호로 로그인
  // 지역 매니저 비밀번호는 관리자 화면에서 정하거나, 환경 변수 MANAGER_PASSWORDS="대전=비번1,대구=비번2,부산=비번3"으로 넣을 수 있다
  // 따옴표·공백·줄바꿈·세미콜론, '대전:비번' 형식, 맥에서 입력한 한글(자모 분리)도 받아 준다
  const regionKey = (name) => String(name || '').normalize('NFC').replace(/\s+/g, '').replace(/(운영진|매니저)$/, '');
  const envManagerPw = () => Object.fromEntries(
    String(process.env.MANAGER_PASSWORDS || '').normalize('NFC').replace(/^['"]|['"]$/g, '')
      .split(/[,;\n]+/)
      .map((x) => x.trim().replace(/^['"]|['"]$/g, ''))
      .map((x) => { const i = x.search(/[=:]/); return i < 0 ? [] : [regionKey(x.slice(0, i)), x.slice(i + 1).trim()]; })
      .filter(([k, v]) => k && v)
  );
  const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
  const sameText = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

  logManagerEnv();

  // 로그인 화면의 드롭다운: 지역 이름과 비밀번호가 정해져 있는지만 알려 준다
  app.get('/api/admin/login-options', (req, res) => {
    const env = envManagerPw();
    res.json({
      regions: q('SELECT id, name, admin_hash IS NOT NULL AS has_pw FROM regions ORDER BY sort, id').all()
        .map((r) => ({ id: r.id, name: r.name, ready: !!r.has_pw || !!env[regionKey(r.name)] })),
    });
  });

  app.post('/api/admin/login', (req, res) => {
    if (limited(`admin:${req.ip}`, 10, 10 * 60e3)) return fail(res, 429, '시도가 너무 많아요. 10분 뒤에 다시 해 주세요');
    const pw = String(req.body?.password || '');
    const role = req.body?.regionId;
    let regionId = null;
    if (role === undefined) {
      // 역할을 안 고른 예전 방식: 전체 관리자 → 지역 매니저 순서로 맞춰 본다
      if (!pw || !sameText(pw, adminPw)) {
        const env = envManagerPw();
        const r = pw && q('SELECT id, name, admin_hash FROM regions').all()
          .find((x) => (x.admin_hash && checkPassword(pw, x.admin_hash)) || (env[regionKey(x.name)] && sameText(pw, env[regionKey(x.name)])));
        if (!r) return fail(res, 401, '비밀번호가 틀렸어요');
        regionId = r.id;
      }
    } else if (role == null || role === '' || role === 'super') {
      if (!pw || !sameText(pw, adminPw)) return fail(res, 401, '비밀번호가 틀렸어요');
    } else {
      const r = q('SELECT id, name, admin_hash FROM regions WHERE id = ?').get(Number(role));
      if (!r) return fail(res, 400, '지역을 다시 골라 주세요');
      const envPw = envManagerPw()[regionKey(r.name)];
      const ok = pw && ((r.admin_hash && checkPassword(pw, r.admin_hash)) || (envPw && sameText(pw, envPw)));
      if (!ok) return fail(res, 401, r.admin_hash || envPw ? '비밀번호가 틀렸어요' : `${r.name} 매니저 비밀번호가 아직 정해지지 않았어요. 전체 관리자에게 요청해 주세요`);
      regionId = r.id;
    }
    setCookie(req, res, 'rp_a', createSession({ isAdmin: true, regionId, days: 1 }), 86400);
    res.json({ ok: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    const s = loadSession(req, 'rp_a', true);
    if (s) q('DELETE FROM sessions WHERE token = ?').run(s.token);
    setCookie(req, res, 'rp_a', '', 0);
    res.json({ ok: true });
  });

  app.use('/api/admin', requireAdmin);

  // 지역 매니저는 자기 지역만 다룰 수 있다
  const inScope = (req, regionId) => req.adminRegion == null || req.adminRegion === regionId;
  const trackRegion = (trackId) => q('SELECT region_id FROM classes WHERE id = ?').get(trackId)?.region_id;
  const memberRegion = (memberId) =>
    q('SELECT c.region_id FROM members m JOIN classes c ON c.id = m.class_id WHERE m.id = ?').get(memberId)?.region_id;

  app.get('/api/admin/overview', (req, res) => {
    const regions = regionsWithTracks(req.adminRegion);
    const members = q(
      `SELECT m.id, m.class_id, m.name, m.code, m.last_login_at, m.pin_set_at,
              (SELECT COUNT(*) FROM notes n WHERE n.recipient_id = m.id AND n.status = 'approved') AS received,
              (SELECT COUNT(*) FROM notes n WHERE n.sender_id = m.id) AS sent
         FROM members m ORDER BY m.name COLLATE NOCASE, m.id`
    ).all();
    const regionFilter = req.adminRegion == null ? '' : 'WHERE c.region_id = ?';
    const stats = q(
      `SELECT COUNT(*) AS total, SUM(n.status='approved') AS approved, SUM(n.status='pending') AS pending,
              SUM(n.status='rejected') AS rejected, SUM(n.reported=1 AND n.status='hidden') AS reported
         FROM notes n JOIN members m ON m.id = n.recipient_id JOIN classes c ON c.id = m.class_id ${regionFilter}`
    ).get(...(req.adminRegion == null ? [] : [req.adminRegion]));
    const s = settings();
    res.json({
      role: req.adminRegion == null ? 'super' : 'region',
      regions: regions.map((r) => ({
        ...r,
        effectiveOpenAt: r.open_at != null ? r.open_at : s.openAt,
        tracks: r.tracks.map((t) => ({ ...t, members: members.filter((m) => m.class_id === t.id) })),
      })),
      stats: Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v || 0])),
      settings: s,
    });
  });

  // 지역: 추가(전체) / 이름·매니저 비밀번호(전체) / 공개 시각(전체 또는 해당 지역 매니저)
  app.post('/api/admin/regions', requireSuper, (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 30);
    if (!name) return fail(res, 400, '지역 이름을 입력해 주세요');
    const sort = q('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM regions').get().s;
    q('INSERT INTO regions (name, sort, join_key) VALUES (?, ?, ?)').run(name, sort, newJoinKey());
    res.json({ ok: true });
  });

  app.patch('/api/admin/regions/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!q('SELECT 1 FROM regions WHERE id = ?').get(id)) return fail(res, 404, '지역을 찾을 수 없어요');
    if (!inScope(req, id)) return fail(res, 403, '담당 지역만 바꿀 수 있어요');
    const b = req.body || {};
    if ((b.name != null || b.password !== undefined) && req.adminRegion != null) return fail(res, 403, '전체 관리자만 할 수 있어요');
    if (b.name != null) {
      const name = String(b.name).trim().slice(0, 30);
      if (!name) return fail(res, 400, '지역 이름을 입력해 주세요');
      q('UPDATE regions SET name = ? WHERE id = ?').run(name, id);
    }
    if (b.password !== undefined) {
      const pw = b.password == null ? '' : String(b.password);
      if (pw && pw.length < 6) return fail(res, 400, '비밀번호는 6자 이상으로 정해 주세요');
      if (pw === adminPw) return fail(res, 400, '전체 관리자 비밀번호와 달라야 해요');
      q('UPDATE regions SET admin_hash = ? WHERE id = ?').run(pw ? hashPassword(pw) : null, id);
      if (!pw) q('DELETE FROM sessions WHERE is_admin = 1 AND region_id = ?').run(id);
    }
    if (b.openAt !== undefined) {
      // null = 전체 설정 따르기, 0 = 지금 공개
      q('UPDATE regions SET open_at = ? WHERE id = ?').run(b.openAt == null ? null : Number(b.openAt) || 0, id);
    }
    res.json({ ok: true });
  });

  app.delete('/api/admin/regions/:id', requireSuper, (req, res) => {
    const id = Number(req.params.id);
    if (q('SELECT COUNT(*) AS n FROM classes WHERE region_id = ?').get(id).n) return fail(res, 400, '트랙이 있는 지역은 지울 수 없어요');
    q('DELETE FROM regions WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // 트랙
  app.post('/api/admin/tracks', requireSuper, (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 30);
    const regionId = Number(req.body?.regionId);
    if (!name) return fail(res, 400, '트랙 이름을 입력해 주세요');
    if (!q('SELECT 1 FROM regions WHERE id = ?').get(regionId)) return fail(res, 400, '지역을 찾을 수 없어요');
    const sort = q('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM classes WHERE region_id = ?').get(regionId).s;
    q('INSERT INTO classes (region_id, name, sort) VALUES (?, ?, ?)').run(regionId, name, sort);
    res.json({ ok: true });
  });

  app.patch('/api/admin/tracks/:id', (req, res) => {
    const id = Number(req.params.id);
    const name = String(req.body?.name || '').trim().slice(0, 30);
    if (!name) return fail(res, 400, '트랙 이름을 입력해 주세요');
    const rid = trackRegion(id);
    if (rid == null || !inScope(req, rid)) return fail(res, 403, '담당 지역만 바꿀 수 있어요');
    q('UPDATE classes SET name = ? WHERE id = ?').run(name, id);
    res.json({ ok: true });
  });

  app.delete('/api/admin/tracks/:id', requireSuper, (req, res) => {
    const id = Number(req.params.id);
    if (q('SELECT COUNT(*) AS n FROM members WHERE class_id = ?').get(id).n) {
      return fail(res, 400, '수강생이 있는 트랙은 지울 수 없어요. 먼저 수강생을 지우거나 옮겨 주세요');
    }
    q('DELETE FROM classes WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // 일괄 등록: trackId가 있으면 한 줄에 이름 하나(쉼표 구분도 가능),
  // 없으면 한 줄에 "지역, 트랙, 이름" (쉼표·탭·공백 구분)
  app.post('/api/admin/members', (req, res) => {
    const tracks = q('SELECT c.id, c.name, c.region_id, r.name AS region FROM classes c JOIN regions r ON r.id = c.region_id').all()
      .filter((t) => inScope(req, t.region_id));
    const norm = (v) => String(v || '').replace(/\s/g, '');
    const fixed = req.body?.trackId ? Number(req.body.trackId) : null;
    if (fixed && !tracks.some((t) => t.id === fixed)) return fail(res, 400, '트랙을 찾을 수 없어요');

    const lines = String(req.body?.text || '').split(/\n/).map((l) => l.trim()).filter(Boolean);
    const rows = [];
    const errors = [];
    for (const line of lines) {
      if (fixed) {
        for (const nm of line.split(/[,\t]/).map((x) => x.trim()).filter(Boolean)) rows.push([fixed, nm.slice(0, 30)]);
        continue;
      }
      let t = null;
      let name = '';
      const sameTrack = (x, track) => norm(x.name) === norm(track) || norm(x.name) === `${norm(track)}트랙`;
      if (line.includes(',') || line.includes('\t')) {
        const [region, track, ...rest] = line.split(/\s*[,\t]\s*/);
        name = rest.join(' ').trim();
        t = tracks.find((x) => norm(x.region) === norm(region) && sameTrack(x, track));
      } else {
        // "대전 AX 워크플로우 홍길동"처럼 트랙 이름에 띄어쓰기가 있어도 앞에서부터 맞춰 본다
        const [region, ...words] = line.split(/\s+/);
        for (let k = 1; k < words.length && !t; k++) {
          const cand = tracks.find((x) => norm(x.region) === norm(region) && sameTrack(x, words.slice(0, k).join('')));
          if (cand) (t = cand), (name = words.slice(k).join(' '));
        }
      }
      if (!t || !name) errors.push(line);
      else rows.push([t.id, name.slice(0, 30)]);
    }
    if (!rows.length) {
      return fail(res, 400, errors.length ? `지역·트랙을 알 수 없는 줄: ${errors.slice(0, 5).join(' / ')}` : '등록할 이름이 없어요');
    }
    const ins = q('INSERT INTO members (class_id, name, code, created_at) VALUES (?, ?, ?, ?)');
    tx(db, () => rows.forEach(([tid, nm]) => ins.run(tid, nm, newCode(db), now())));
    res.json({ ok: true, added: rows.length, errors });
  });

  app.patch('/api/admin/members/:id', (req, res) => {
    const id = Number(req.params.id);
    const m = q('SELECT * FROM members WHERE id = ?').get(id);
    if (!m || !inScope(req, memberRegion(id))) return fail(res, 404, '수강생을 찾을 수 없어요');
    const name = req.body?.name != null ? String(req.body.name).trim().slice(0, 30) : m.name;
    const trackId = req.body?.trackId != null ? Number(req.body.trackId) : m.class_id;
    if (!name) return fail(res, 400, '이름을 입력해 주세요');
    const tr = trackRegion(trackId);
    if (tr == null || !inScope(req, tr)) return fail(res, 400, '트랙을 찾을 수 없어요');
    q('UPDATE members SET name = ?, class_id = ? WHERE id = ?').run(name, trackId, id);
    res.json({ ok: true });
  });

  app.post('/api/admin/members/:id/reset-pin', (req, res) => {
    const id = Number(req.params.id);
    const rid = memberRegion(id);
    if (rid == null || !inScope(req, rid)) return fail(res, 404, '수강생을 찾을 수 없어요');
    q('UPDATE members SET pin_hash = NULL, pin_set_at = NULL WHERE id = ?').run(id);
    q('DELETE FROM sessions WHERE member_id = ?').run(id);
    res.json({ ok: true });
  });

  // 지역 입장 링크 새로 만들기 (예전 링크는 바로 못 쓰게 된다)
  app.post('/api/admin/regions/:id/join-key', (req, res) => {
    const id = Number(req.params.id);
    if (!q('SELECT 1 FROM regions WHERE id = ?').get(id) || !inScope(req, id)) return fail(res, 404, '지역을 찾을 수 없어요');
    q('UPDATE regions SET join_key = ? WHERE id = ?').run(newJoinKey(), id);
    res.json({ ok: true });
  });

  app.get('/api/admin/regions/:id/qr.svg', async (req, res) => {
    const id = Number(req.params.id);
    const r = q('SELECT join_key FROM regions WHERE id = ?').get(id);
    if (!r || !inScope(req, id)) return fail(res, 404, '지역을 찾을 수 없어요');
    const url = `${req.protocol}://${req.get('host')}/j/${r.join_key}`;
    res.set('Content-Type', 'image/svg+xml');
    res.send(await QRCode.toString(url, { type: 'svg', margin: 1, color: { dark: '#141414', light: '#ffffff' } }));
  });

  app.post('/api/admin/members/:id/reset-code', (req, res) => {
    const id = Number(req.params.id);
    const rid = memberRegion(id);
    if (rid == null || !inScope(req, rid)) return fail(res, 404, '수강생을 찾을 수 없어요');
    const code = newCode(db);
    q('UPDATE members SET code = ? WHERE id = ?').run(code, id);
    q('DELETE FROM sessions WHERE member_id = ?').run(id);
    res.json({ ok: true, code });
  });

  app.delete('/api/admin/members/:id', (req, res) => {
    const id = Number(req.params.id);
    const rid = memberRegion(id);
    if (rid == null || !inScope(req, rid)) return fail(res, 404, '수강생을 찾을 수 없어요');
    q('DELETE FROM members WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // 검토함: 검토 대기 + 신고된 쪽지만 내용이 보인다. (정상 전달된 쪽지 내용은 관리자도 보지 않는다)
  // 받는 사람의 지역 기준으로 지역 매니저에게 보인다.
  app.get('/api/admin/queue', (req, res) => {
    const rows = q(
      `SELECT n.id, n.body, n.color, n.anonymous, n.status, n.reported, n.flag_reason, n.created_at,
              s.name AS sender_name, sr.name || ' ' || sc.name AS sender_track,
              r.name AS recipient_name, rr.name || ' ' || rc.name AS recipient_track, rc.region_id,
              (SELECT COUNT(*) FROM notes x WHERE x.sender_id = n.sender_id AND (x.status = 'rejected' OR x.reported = 1)) AS sender_strikes
         FROM notes n
         JOIN members s ON s.id = n.sender_id JOIN classes sc ON sc.id = s.class_id JOIN regions sr ON sr.id = sc.region_id
         JOIN members r ON r.id = n.recipient_id JOIN classes rc ON rc.id = r.class_id JOIN regions rr ON rr.id = rc.region_id
        WHERE n.status = 'pending' OR (n.status = 'hidden' AND n.reported = 1)
        ORDER BY n.created_at`
    ).all();
    res.json({ notes: rows.filter((n) => inScope(req, n.region_id)) });
  });

  app.post('/api/admin/notes/:id/:action', (req, res) => {
    const id = Number(req.params.id);
    const n = q('SELECT * FROM notes WHERE id = ?').get(id);
    if (!n || !inScope(req, memberRegion(n.recipient_id))) return fail(res, 404, '쪽지를 찾을 수 없어요');
    const action = req.params.action;
    if (action === 'approve' && n.status === 'pending') q(`UPDATE notes SET status = 'approved' WHERE id = ?`).run(id);
    else if (action === 'reject') q(`UPDATE notes SET status = 'rejected' WHERE id = ?`).run(id);
    else if (action === 'dismiss' && n.reported) q(`UPDATE notes SET reported = 2 WHERE id = ?`).run(id); // 숨김은 유지, 신고 처리 완료
    else return fail(res, 400, '처리할 수 없는 요청이에요');
    res.json({ ok: true });
  });

  app.put('/api/admin/settings', requireSuper, (req, res) => {
    const b = req.body || {};
    if (b.title != null) setSetting(db, 'title', String(b.title).trim().slice(0, 60));
    if (b.subtitle != null) setSetting(db, 'subtitle', String(b.subtitle).trim().slice(0, 100));
    if (b.openAt != null) setSetting(db, 'open_at', String(Number(b.openAt) || 0));
    if (b.maxPerPair != null) setSetting(db, 'max_per_pair', String(Math.min(20, Math.max(1, Number(b.maxPerPair) || 3))));
    res.json({ ok: true, settings: settings() });
  });

  app.get('/api/admin/words', (req, res) => res.json({ words: customWords() }));
  app.post('/api/admin/words', requireSuper, (req, res) => {
    const word = String(req.body?.word || '').trim().slice(0, 30);
    const level = ['block', 'review', 'allow'].includes(req.body?.level) ? req.body.level : 'block';
    if (!word) return fail(res, 400, '단어를 입력해 주세요');
    q('INSERT INTO custom_words (word, level) VALUES (?, ?) ON CONFLICT(word) DO UPDATE SET level = excluded.level').run(word, level);
    res.json({ ok: true });
  });
  app.delete('/api/admin/words/:word', requireSuper, (req, res) => {
    q('DELETE FROM custom_words WHERE word = ?').run(req.params.word);
    res.json({ ok: true });
  });

  app.get('/api/admin/test-filter', (req, res) => res.json(moderate(String(req.query.text || ''), customWords())));

  app.get('/api/admin/codes.csv', (req, res) => {
    const rows = q(
      `SELECT r.id AS region_id, r.name AS region, c.name AS track, m.name, m.code
         FROM members m JOIN classes c ON c.id = m.class_id JOIN regions r ON r.id = c.region_id
        ORDER BY r.sort, r.id, c.sort, c.id, m.name`
    ).all().filter((r) => inScope(req, r.region_id));
    const esc = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = '\ufeff지역,트랙,이름,접속코드\n' + rows.map((r) => [r.region, r.track, r.name, r.code].map(esc).join(',')).join('\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="rolling-paper-codes.csv"');
    res.send(csv);
  });

  app.use('/api', (req, res) => fail(res, 404, '없는 주소예요'));

  // ── 화면 ───────────────────────────────────────────────────
  const pub = path.join(__dirname, '..', 'public');
  const fontDir = path.join(path.dirname(require.resolve('pretendard/package.json')), 'dist', 'web', 'variable');
  app.use('/fonts', express.static(fontDir, { maxAge: '30d', immutable: true }));
  // 배포할 때마다 css/js 주소 뒤에 버전을 붙여서, 사파리처럼 캐시를 오래 쥐고 있는 브라우저도 새 파일을 받게 한다
  const version = (process.env.RAILWAY_GIT_COMMIT_SHA || String(Date.now())).slice(0, 12);
  const pages = {};
  for (const f of ['index.html', 'admin.html']) {
    pages[f] = fs.readFileSync(path.join(pub, f), 'utf8').replace(/(href|src)="(\/(?:style\.css|app\.js|admin\.js))"/g, `$1="$2?v=${version}"`);
  }
  const page = (file) => (req, res) => res.set('Cache-Control', 'no-cache, no-store, must-revalidate').type('html').send(pages[file]);
  app.get(['/', '/index.html'], page('index.html'));
  app.get(['/admin', '/admin.html'], page('admin.html'));
  app.get('/j/:key', page('index.html'));
  // 화면 파일(html/js/css)은 매번 바뀌었는지 확인하게 해서, 업데이트하면 바로 보이도록 한다
  app.use(express.static(pub, {
    setHeaders: (res, file) => res.set('Cache-Control', /\.(html|js|css)$/.test(file) ? 'no-cache' : 'public, max-age=86400'),
  }));

  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    fail(res, err.status || 500, err.status === 400 ? '잘못된 요청이에요' : '서버에 문제가 생겼어요');
  });

  return { app, db };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { app } = createApp();
  app.listen(port, () => console.log(`[롤링페이퍼] http://localhost:${port}  (관리자: /admin)`));
}

module.exports = { createApp };
