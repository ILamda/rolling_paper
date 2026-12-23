'use strict';
// 데모용 데이터: 지역·트랙마다 가상의 수강생을 넣고 한 사람에게 쪽지를 몇 장 붙인다.
// 사용법: DB_FILE=data/demo.db npm run seed:demo
const path = require('node:path');
const { openDb, newCode, now } = require('../src/db');

const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'rolling-paper.db');
const db = openDb(file);
if (db.prepare('SELECT COUNT(*) n FROM members').get().n) {
  console.log('이미 수강생이 등록되어 있어서 데모 데이터를 넣지 않았어요.');
  process.exit(0);
}
const last = '김이박최정강조윤장임한오서신권황안송류홍';
const first = ['민준', '서연', '도윤', '하은', '시우', '지유', '주원', '서윤', '하준', '지아', '예준', '수아', '지호', '하린', '건우', '채원', '우진', '지민', '선우', '유나', '현우', '소율', '연우', '다은', '정우'];
const tracks = db.prepare('SELECT id FROM classes ORDER BY id').all();
const ins = db.prepare('INSERT INTO members (class_id, name, code, created_at) VALUES (?, ?, ?, ?)');
let k = 0;
for (const t of tracks) {
  const n = 20 + ((t.id * 7) % 21);
  for (let i = 0; i < n; i++, k++) ins.run(t.id, last[(k * 7) % last.length] + first[(k * 3 + t.id) % first.length], newCode(db), now());
}
const members = db.prepare('SELECT id, class_id FROM members ORDER BY id').all();
const msgs = [
  '6개월 동안 옆자리에서 많이 배웠어요. 막힐 때마다 같이 고민해 줘서 고마웠습니다. 다음 프로젝트에서도 꼭 만나요!',
  '수료 축하해요 🎉',
  '팀 프로젝트 때 밤새 같이 디버깅하던 거 오래 기억날 것 같아요.',
  '항상 먼저 인사해 주셔서 아침이 즐거웠어요. 어디서든 잘하실 거라 믿어요.',
  '덕분에 끝까지 올 수 있었어요. 진심으로 감사합니다.',
  '발표할 때마다 정리 진짜 깔끔하셨어요. 많이 보고 배웠습니다!',
  '취업 꼭 잘 되길 응원할게요. 연락 자주 해요 :)',
  '처음엔 낯설었는데 이제는 제일 든든한 동료가 됐네요. 고마워요.',
];
const colors = ['butter', 'peach', 'rose', 'lilac', 'sky', 'sage'];
const insN = db.prepare(`INSERT INTO notes (sender_id, recipient_id, body, color, anonymous, status, created_at) VALUES (?, ?, ?, ?, ?, 'approved', ?)`);
const target = members[0];
members.filter((m) => m.class_id === target.class_id && m.id !== target.id).slice(0, 11)
  .forEach((s, i) => insN.run(s.id, target.id, msgs[i % msgs.length], colors[i % 6], i % 3 === 0 ? 1 : 0, now() - i * 60e3));
const code = db.prepare('SELECT code FROM members WHERE id = ?').get(target.id).code;
console.log(`데모 데이터 ${members.length}명 생성. 쪽지를 받은 수강생 코드: ${code}`);
