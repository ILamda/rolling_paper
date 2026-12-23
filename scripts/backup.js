'use strict';
// SQLite DB를 안전하게 복사한다 (서버가 돌아가는 중에도 가능).
// 사용법: DB_FILE=/var/lib/rolling-paper/rolling-paper.db node scripts/backup.js [저장할 폴더]
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const src = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'rolling-paper.db');
const dir = process.argv[2] || path.join(path.dirname(src), 'backups');
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');
const out = path.join(dir, `rolling-paper-${stamp}.db`);
const db = new DatabaseSync(src);
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
console.log(`백업 완료: ${out}`);
