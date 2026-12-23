'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const STAFF_TRACK = '운영진';

// 기본 구성 (관리자 화면에서 바꿀 수 있다)
const DEFAULT_REGIONS = [
  ['대전', ['디지털마케팅', 'AX 워크플로우']],
  ['대구', ['AX 워크플로우', '스마트 팩토리']],
  ['부산', ['스마트 팩토리', '디지털마케팅', 'AX 워크플로우']],
];
// 헷갈리는 문자(0/O, 1/I/L)를 뺀 접속 코드용 문자
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS regions (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      sort INTEGER NOT NULL DEFAULT 0,
      admin_hash TEXT,          -- 지역 매니저 비밀번호 (scrypt)
      open_at INTEGER           -- 지역별 공개 시각 (없으면 전체 설정을 따른다)
    );
    -- classes = 트랙
    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY,
      region_id INTEGER NOT NULL REFERENCES regions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY,
      class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_members_class ON members(class_id);
    CREATE TABLE IF NOT EXISTS notes (
      id INTEGER PRIMARY KEY,
      sender_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      recipient_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      color TEXT NOT NULL,
      anonymous INTEGER NOT NULL DEFAULT 0,
      -- approved: 받는 사람에게 보임 / pending: 관리자 검토 대기 / rejected: 반려 / hidden: 받는 사람이 신고·숨김
      status TEXT NOT NULL,
      flag_reason TEXT,
      reported INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      read_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_notes_recipient ON notes(recipient_id, status);
    CREATE INDEX IF NOT EXISTS idx_notes_sender ON notes(sender_id);
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
      is_admin INTEGER NOT NULL DEFAULT 0,
      region_id INTEGER,        -- 지역 매니저 세션이면 담당 지역, 전체 관리자는 NULL
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS custom_words (
      word TEXT PRIMARY KEY,
      level TEXT NOT NULL CHECK (level IN ('block','review','allow'))
    );
  `);

  const count = db.prepare('SELECT COUNT(*) AS n FROM regions').get().n;
  if (count === 0) {
    const insR = db.prepare('INSERT INTO regions (name, sort) VALUES (?, ?)');
    const insT = db.prepare('INSERT INTO classes (region_id, name, sort) VALUES (?, ?, ?)');
    DEFAULT_REGIONS.forEach(([name, tracks], i) => {
      const rid = Number(insR.run(name, i + 1).lastInsertRowid);
      tracks.forEach((t, j) => insT.run(rid, t, j + 1));
    });
  }

  // 예전 기본 이름("1트랙", "2트랙"...)으로 만들어진 DB는 한 번만 실제 트랙 이름으로 바꾼다.
  // 관리자가 이미 이름을 바꾼 트랙은 건드리지 않는다.
  const done = db.prepare("SELECT 1 FROM settings WHERE key = 'track_names_v1'").get();
  if (!done) {
    const upd = db.prepare('UPDATE classes SET name = ? WHERE id = ?');
    for (const [region, names] of DEFAULT_REGIONS) {
      const r = db.prepare('SELECT id FROM regions WHERE name = ?').get(region);
      if (!r) continue;
      const tracks = db.prepare('SELECT id, name FROM classes WHERE region_id = ? ORDER BY sort, id').all(r.id);
      tracks.forEach((t, j) => {
        if (names[j] && t.name === `${j + 1}트랙`) upd.run(names[j], t.id);
      });
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('track_names_v1', '1')").run();
  }

  // 이름 + PIN 로그인용 칼럼 / 지역 입장 링크 키
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('members').includes('pin_hash')) db.exec('ALTER TABLE members ADD COLUMN pin_hash TEXT; ALTER TABLE members ADD COLUMN pin_set_at INTEGER;');
  if (!cols('regions').includes('join_key')) db.exec('ALTER TABLE regions ADD COLUMN join_key TEXT');
  for (const r of db.prepare('SELECT id FROM regions WHERE join_key IS NULL').all()) {
    db.prepare('UPDATE regions SET join_key = ? WHERE id = ?').run(newJoinKey(), r.id);
  }

  // 지역마다 '운영진' 칸을 한 번만 만든다 (매니저도 쪽지를 받을 수 있게). 관리자가 지우면 다시 만들지 않는다.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'staff_track_v1'").get()) {
    for (const r of db.prepare('SELECT id FROM regions').all()) {
      if (db.prepare('SELECT 1 FROM classes WHERE region_id = ? AND name = ?').get(r.id, STAFF_TRACK)) continue;
      db.prepare('INSERT INTO classes (region_id, name, sort) VALUES (?, ?, 99)').run(r.id, STAFF_TRACK);
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('staff_track_v1', '1')").run();
  }
}

// 지역 입장 링크용 키 (추측하기 어렵게 10자)
function newJoinKey() {
  let k = '';
  for (const b of crypto.randomBytes(10)) k += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return k.toLowerCase();
}

function now() {
  return Date.now();
}

function newCode(db) {
  const exists = db.prepare('SELECT 1 FROM members WHERE code = ?');
  for (;;) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!exists.get(code)) return code;
  }
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('base64url');
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('base64url')}`;
}

function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const a = crypto.scryptSync(pw, salt, 32);
  const b = Buffer.from(hash, 'base64url');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row && row.value != null ? row.value : fallback;
}

function setSetting(db, key, value) {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = {
  STAFF_TRACK, newJoinKey, openDb, newCode, hashPassword, checkPassword, getSetting, setSetting, tx, now, CODE_ALPHABET };
