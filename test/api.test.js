'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../src/server');

test('쪽지 흐름: 등록 → 로그인 → 보내기 → 공개 전 잠금 → 공개 후 받은 사람만 읽기', async () => {
  const { app, db } = createApp({ dbFile: ':memory:', adminPassword: 'pw' });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, cookie) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rolling-paper', cookie: cookie || '' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  try {
    const admin = (await call('POST', '/api/admin/login', { password: 'pw' })).cookie;
    assert.ok(admin.startsWith('rp_a='));
    // 명단이 없을 땐 기본 주소가 첫 지역(대전)으로 연결된다
    const djKey = db.prepare("SELECT join_key FROM regions WHERE name = '대전'").get().join_key;
    assert.strictEqual((await call('GET', '/api/join-default')).body.key, djKey);
    let r = await call('POST', '/api/admin/members', { text: '대전, 디지털마케팅, 가나\n대전 디지털 마케팅 다라\n대전 AX 워크플로우 사아\n부산\tAX워크플로우\t마바\n서울 디지털마케팅 없음' }, admin);
    assert.strictEqual(r.body.added, 4);
    assert.strictEqual(r.body.errors.length, 1);
    // 트랙 이름이 지역마다 실제 과정명으로 만들어진다
    const trackNames = db.prepare('SELECT r.name AS region, c.name FROM classes c JOIN regions r ON r.id = c.region_id ORDER BY r.sort, c.sort').all()
      .map((x) => `${x.region} ${x.name}`);
    assert.deepStrictEqual(trackNames, ['대전 디지털마케팅', '대전 AX 워크플로우', '대전 운영진', '대구 AX 워크플로우', '대구 스마트 팩토리', '대구 운영진', '부산 스마트 팩토리', '부산 디지털마케팅', '부산 AX 워크플로우', '부산 운영진']);
    const codes = Object.fromEntries(db.prepare('SELECT name, code, id FROM members').all().map((m) => [m.name, m]));
    // 명단이 여러 지역에 있으면 첫 지역(대전), DEFAULT_REGION으로 바꿀 수 있다
    assert.strictEqual((await call('GET', '/api/join-default')).body.key, djKey);
    process.env.DEFAULT_REGION = '부산';
    assert.notStrictEqual((await call('GET', '/api/join-default')).body.key, djKey);
    delete process.env.DEFAULT_REGION;

    // 등록 안 된 사람은 못 들어온다
    assert.strictEqual((await call('POST', '/api/login', { code: 'ZZZZZZ' })).status, 401);
    assert.strictEqual((await call('GET', '/api/board/1')).status, 401);
    // CSRF 헤더 없으면 거절
    assert.strictEqual((await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);

    const a = (await call('POST', '/api/login', { code: codes['가나'].code.toLowerCase() })).cookie;
    const b = (await call('POST', '/api/login', { code: codes['다라'].code })).cookie;
    const c = (await call('POST', '/api/login', { code: codes['마바'].code })).cookie;
    const d = (await call('POST', '/api/login', { code: codes['사아'].code })).cookie;

    r = await call('POST', '/api/notes', { recipientId: codes['다라'].id, body: '수료 축하해! 고마웠어', color: 'rose', anonymous: true }, a);
    assert.strictEqual(r.body.status, 'approved');
    r = await call('POST', '/api/notes', { recipientId: codes['다라'].id, body: '씨 발', color: 'pink' }, a);
    assert.strictEqual(r.status, 400);
    r = await call('POST', '/api/notes', { recipientId: codes['다라'].id, body: '존나 웃겼어', color: 'pink' }, d);
    assert.strictEqual(r.body.status, 'pending');
    r = await call('POST', '/api/notes', { recipientId: codes['가나'].id, body: '나한테 쓰기 테스트' }, a);
    assert.strictEqual(r.status, 400);

    // 기본 공개 시각(행사 후) 전에는 잠김
    r = await call('GET', '/api/notes/inbox', null, b);
    assert.strictEqual(r.body.locked, true);
    assert.strictEqual(r.body.count, 1);
    assert.deepStrictEqual(r.body.notes, []);

    await call('PUT', '/api/admin/settings', { openAt: 0 }, admin);
    r = await call('GET', '/api/notes/inbox', null, b);
    assert.strictEqual(r.body.locked, false);
    assert.strictEqual(r.body.notes.length, 1);
    assert.strictEqual(r.body.notes[0].from, null); // 익명
    // 다른 사람은 남의 쪽지를 볼 수 없다
    assert.strictEqual((await call('GET', '/api/notes/inbox', null, c)).body.notes.length, 0);

    // 검토 대기 쪽지 승인
    const q = (await call('GET', '/api/admin/queue', null, admin)).body.notes;
    assert.strictEqual(q.length, 1);
    await call('POST', `/api/admin/notes/${q[0].id}/approve`, {}, admin);
    assert.strictEqual((await call('GET', '/api/notes/inbox', null, b)).body.notes.length, 2);

    // 신고하면 숨겨진다
    const id = (await call('GET', '/api/notes/inbox', null, b)).body.notes[1].id;
    assert.strictEqual((await call('POST', `/api/notes/${id}/report`, {}, a)).status, 404); // 받은 사람만
    await call('POST', `/api/notes/${id}/report`, {}, b);
    assert.strictEqual((await call('GET', '/api/notes/inbox', null, b)).body.notes.length, 1);

    // 지역 매니저: 자기 지역만 보인다
    const regions = db.prepare('SELECT id, name FROM regions').all();
    const busan = regions.find((x) => x.name === '부산');
    const daejeon = regions.find((x) => x.name === '대전');
    assert.strictEqual((await call('PATCH', `/api/admin/regions/${busan.id}`, { password: 'busan-pw' }, admin)).status, 200);
    const mgr = (await call('POST', '/api/admin/login', { password: 'busan-pw' })).cookie;
    // 드롭다운 방식: 역할을 고르고 로그인
    const opts = (await call('GET', '/api/admin/login-options')).body.regions;
    const busanOpt = opts.find((x) => x.name === '부산');
    assert.strictEqual(busanOpt.ready, true);
    assert.strictEqual((await call('POST', '/api/admin/login', { regionId: String(busanOpt.id), password: 'pw' })).status, 401);
    assert.strictEqual((await call('POST', '/api/admin/login', { regionId: 'super', password: 'busan-pw' })).status, 401);
    assert.strictEqual((await call('POST', '/api/admin/login', { regionId: String(busanOpt.id), password: 'busan-pw' })).status, 200);
    const daeguOpt = opts.find((x) => x.name === '대구');
    assert.strictEqual((await call('POST', '/api/admin/login', { regionId: String(daeguOpt.id), password: 'x' })).status, 401);
    // 환경 변수로 매니저 비밀번호 넣기
    process.env.MANAGER_PASSWORDS = '"대전 운영진: dj-pw ; 대구=daegu-pw"'.normalize('NFD');
    const dmgr = await call('POST', '/api/admin/login', { regionId: String(daeguOpt.id), password: 'daegu-pw' });
    assert.strictEqual(dmgr.status, 200);
    assert.strictEqual((await call('GET', '/api/admin/overview', null, dmgr.cookie)).body.regions.map((x) => x.name).join(), '대구');
    delete process.env.MANAGER_PASSWORDS;
    const ov = (await call('GET', '/api/admin/overview', null, mgr)).body;
    assert.strictEqual(ov.role, 'region');
    assert.deepStrictEqual(ov.regions.map((x) => x.name), ['부산']);
    assert.strictEqual((await call('DELETE', `/api/admin/members/${codes['가나'].id}`, null, mgr)).status, 404); // 대전 수강생
    assert.strictEqual((await call('PATCH', `/api/admin/regions/${daejeon.id}`, { openAt: 0 }, mgr)).status, 403);
    assert.strictEqual((await call('PUT', '/api/admin/settings', { openAt: 0 }, mgr)).status, 403);
    assert.strictEqual((await call('GET', '/api/admin/queue', null, mgr)).body.notes.length, 0); // 대전 신고는 안 보임

    // 지역별 공개 시각: 대전만 다시 잠그면 대전 수강생은 잠기고 부산은 열려 있다
    await call('PATCH', `/api/admin/regions/${daejeon.id}`, { openAt: Date.now() + 86400e3 }, admin);
    assert.strictEqual((await call('GET', '/api/notes/inbox', null, b)).body.locked, true);
    assert.strictEqual((await call('GET', '/api/notes/inbox', null, c)).body.locked, false);

    // 지역 완전 분리: 부산 수강생은 대전의 존재조차 알 수 없다
    const meC = (await call('GET', '/api/me', null, c)).body;
    assert.deepStrictEqual(meC.regions.map((x) => x.name), ['부산']);
    const daejeonTrack = db.prepare('SELECT id FROM classes WHERE region_id = ? LIMIT 1').get(daejeon.id).id;
    assert.strictEqual((await call('GET', `/api/board/${daejeonTrack}`, null, c)).status, 404);
    r = await call('POST', '/api/notes', { recipientId: codes['가나'].id, body: '부산에서 응원해요!' }, c);
    assert.strictEqual(r.status, 404);
    // 같은 지역 운영진(매니저)에게도 보낼 수 있다
    r = await call('POST', '/api/admin/members', { text: '대전, 운영진, 매니저김' }, admin);
    assert.strictEqual(r.body.added, 1);
    const staff = db.prepare("SELECT id FROM members WHERE name = '매니저김'").get();
    r = await call('POST', '/api/notes', { recipientId: staff.id, body: '매니저님 덕분에 잘 마쳤어요!' }, d);
    assert.strictEqual(r.body.status, 'approved');
    // 같은 지역 다른 트랙은 가능
    r = await call('POST', '/api/notes', { recipientId: codes['가나'].id, body: '2트랙에서 응원해요!' }, d);
    assert.strictEqual(r.body.status, 'approved');
  } finally {
    server.close();
  }
});

test('예전 기본 이름(1트랙...)으로 만든 DB는 실제 트랙 이름으로 바뀐다', () => {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rp-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE regions (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, admin_hash TEXT, open_at INTEGER);
    CREATE TABLE classes (id INTEGER PRIMARY KEY, region_id INTEGER NOT NULL, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
    INSERT INTO regions (id, name, sort) VALUES (1, '대전', 1), (2, '대구', 2), (3, '부산', 3);
    INSERT INTO classes (region_id, name, sort) VALUES (1, '1트랙', 1), (1, '직접 바꾼 이름', 2), (2, '1트랙', 1), (2, '2트랙', 2), (3, '1트랙', 1), (3, '2트랙', 2), (3, '3트랙', 3);`);
  old.close();
  const { openDb } = require('../src/db');
  const db = openDb(file);
  const names = db.prepare('SELECT name FROM classes ORDER BY region_id, sort').all().map((x) => x.name);
  assert.deepStrictEqual(names, ['디지털마케팅', '직접 바꾼 이름', '운영진', 'AX 워크플로우', '스마트 팩토리', '운영진', '스마트 팩토리', '디지털마케팅', 'AX 워크플로우', '운영진']);
});

test('지역 입장 링크: 이름 고르기 + 처음에 PIN 정하기 + 지역 분리', async () => {
  const { app, db } = createApp({ dbFile: ':memory:', adminPassword: 'pw' });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, cookie) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rolling-paper', cookie: cookie || '' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  try {
    const admin = (await call('POST', '/api/admin/login', { password: 'pw' })).cookie;
    await call('POST', '/api/admin/members', { text: '대전, 디지털마케팅, 가나\n대전, AX 워크플로우, 다라\n부산, 스마트 팩토리, 마바' }, admin);
    const key = (name) => db.prepare('SELECT join_key FROM regions WHERE name = ?').get(name).join_key;
    const id = (name) => db.prepare('SELECT id FROM members WHERE name = ?').get(name).id;

    // 틀린 링크
    assert.strictEqual((await call('GET', '/api/join/nope')).status, 404);
    // 대전 링크에는 대전 사람만 보인다
    const dj = (await call('GET', `/api/join/${key('대전')}`)).body;
    assert.strictEqual(dj.region.name, '대전');
    const names = dj.tracks.flatMap((t) => t.members.map((m) => m.name));
    assert.deepStrictEqual(names.sort(), ['가나', '다라']);
    assert.ok(!JSON.stringify(dj).includes('code'));
    // 다른 지역 사람으로는 로그인할 수 없다
    assert.strictEqual((await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('마바'), pin: '1234' })).status, 404);

    // 처음: PIN 정하고 입장
    let r = await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '12a4' });
    assert.strictEqual(r.status, 400);
    r = await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '1234' });
    assert.strictEqual(r.body.firstTime, true);
    assert.ok(r.cookie.startsWith('rp_s='));
    assert.strictEqual((await call('GET', '/api/me', null, r.cookie)).body.me.name, '가나');
    // PIN은 해시로만 저장된다
    assert.ok(!db.prepare('SELECT pin_hash FROM members WHERE id = ?').get(id('가나')).pin_hash.includes('1234'));
    // 다음부터는 같은 PIN이어야 한다
    assert.strictEqual((await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '9999' })).status, 401);
    r = await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '1234' });
    assert.strictEqual(r.body.firstTime, false);
    // 5번 넘게 틀리면 잠깐 막힌다
    for (let i = 0; i < 4; i++) await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '0000' });
    assert.strictEqual((await call('POST', `/api/join/${key('대전')}/login`, { memberId: id('가나'), pin: '1234' })).status, 429);

    // 관리자가 PIN 초기화 → 다시 새로 정할 수 있고, 기존 세션은 끊긴다
    const old = r.cookie;
    await call('POST', `/api/admin/members/${id('가나')}/reset-pin`, {}, admin);
    assert.strictEqual((await call('GET', '/api/me', null, old)).status, 401);
    assert.strictEqual((await call('GET', `/api/join/${key('대전')}`)).body.tracks.flatMap((t) => t.members).find((m) => m.name === '가나').hasPin, false);

    // 링크 새로 만들기 → 예전 링크는 못 쓴다
    const oldKey = key('부산');
    await call('POST', `/api/admin/regions/${db.prepare("SELECT id FROM regions WHERE name='부산'").get().id}/join-key`, {}, admin);
    assert.strictEqual((await call('GET', `/api/join/${oldKey}`)).status, 404);
    assert.strictEqual((await call('GET', `/api/join/${key('부산')}`)).status, 200);

    // QR은 관리자만
    const regionId = db.prepare("SELECT id FROM regions WHERE name='대전'").get().id;
    assert.strictEqual((await fetch(`${base}/api/admin/regions/${regionId}/qr.svg`)).status, 401);
    const qr = await fetch(`${base}/api/admin/regions/${regionId}/qr.svg`, { headers: { cookie: admin } });
    assert.ok((await qr.text()).startsWith('<svg'));
    // 입장 페이지 주소는 앱 화면을 돌려준다
    assert.strictEqual((await fetch(`${base}/j/${key('대전')}`)).status, 200);
  } finally {
    server.close();
  }
});
