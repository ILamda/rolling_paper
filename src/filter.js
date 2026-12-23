'use strict';
/**
 * 쪽지 내용 필터
 *
 * moderate(text, customWords) → { action: 'allow' | 'review' | 'block', reasons: string[], message }
 *  - block  : 바로 거절. 보내는 사람에게 이유를 알려 준다.
 *  - review : 저장은 하되 관리자가 승인해야 받는 사람에게 보인다.
 *  - allow  : 바로 전달.
 *
 * 우회 표현(띄어쓰기·특수문자·숫자 끼워 넣기, 자모 분리 "ㅅㅣㅂㅏㄹ")도 잡을 수 있도록
 * 여러 형태로 정규화한 문자열을 만들어 검사한다.
 *
 * 규칙의 mode
 *  - compact : 공백/기호/숫자를 모두 지운 문자열 전체에서 찾는다. (욕설 외 의미가 거의 없는 말)
 *  - word    : 한 단어(띄어쓰기 단위) 안에서만 찾는다. 단, "시 발"처럼 한 글자씩 띄운 것은 이어 붙여 검사.
 *              ("다시 발표" → "다시발표" 같은 오탐을 막기 위함)
 */

const MIN_LEN = 3;
const MAX_LEN = 500;

const RULES = [
  // ── 바로 거절 (block) ──────────────────────────────────────────
  ...[
    '씨발', '씨빨', '씨벌', '씨부럴', '씌발', '쓰발', '쒸발', '씨바ㄹ', '십알', '씹새', '씹년', '씹할', '씹창', '씹놈',
    'ㅅㅂ', 'ㅆㅂ', 'ㅅ발', 'ㅆ발', 'c발', 'ㅅㅣ발', '시ㅂ', '씨ㅂ', 'tlqkf', 'tlqk',
    '병신', '븅신', '빙신', '병쉰', '뷩신', 'ㅂㅅ', 'ㅄ', 'qudtls',
    '좆', '좃같', '좇같', '좃밥', 'ㅈ같',
    '개새끼', '개새기', '개색기', '개색끼', '개쌔끼', '개세끼', '개섀끼', '개새꺄', '개색히', '개새퀴', '개쉐이', '개시키', 'ㄱㅅㄲ',
    '지랄', 'ㅈㄹ', '염병', '엠창', '느금', '니애미', '니앰', '애미뒤', '애미없', '애비없', '니미럴', '썅년', '썅놈', '쌍년', '쌍놈',
    '미친년', '미친놈', '미친새', '미친색', '찐따', '한남충', '김치녀', '틀딱', '급식충', '맘충',
    '죽여버', '죽일거', '죽일꺼', '죽어버려', '자살해', '자살하', '뒤져라', '뒤지셈', '디져라', '뒈져', '꺼져라', '엿먹', 'ㄲㅈ', 'ㄷㅊ',
    '섹스', '야동', '포르노', '자위',
    'fuck', 'fuk', 'fxck', 'phuck', 'shit', 'bitch', 'asshole', 'motherf', 'nigg', 'porn',
  ].map((p) => ({ p, level: 'block', mode: 'compact', reason: '욕설·비하 표현' })),
  ...[
    '시발', '시빨', '씨바', '시바', '씨팔', '시팔', '쉬발', '쉬바', '슈발', '시벌', '니미', '애미', '애비', '썅', '등신', '호로', '후레',
    '닥쳐', '꺼져', 'ㅗㅗ', 'sex', 'dick', 'damn',
  ].map((p) => ({ p, level: 'block', mode: 'word', reason: '욕설·비하 표현' })),

  // ── 관리자 검토 (review) ─────────────────────────────────────
  ...['존나', '졸라', '존내', '좆나', 'ㅈㄴ', '개같', '새끼', '새꺄', '십팔', '18놈', '18년'].map((p) => ({
    p, level: 'review', mode: 'compact', reason: '거친 표현',
  })),
  ...[
    '죽어', '죽여', '죽을래', '뒤질', '뒤져', '디질', '디져', '패버', '때릴', '꼴보기', '꼴도', '재수없', '역겨', '극혐', '혐오', '저주',
    '멍청', '돌대가리', '또라이', '돼지', '뚱뚱', '못생', '찐특', '병맛', '노답', '한심', '쓰레기', '빡대가리', '정신병', '장애', 'ㅗ', 'wtf', 'stfu',
  ].map((p) => ({ p, level: 'review', mode: 'word', reason: '상처가 될 수 있는 표현' })),
];

// 욕설 규칙과 겹치지만 정상적인 말 (먼저 지운 뒤 검사)
const ALLOW_WORDS = [
  '시발점', '시바견', '시바이누', '새끼손가락', '새끼발가락', '새끼고양이', '새끼강아지', '십팔번', '수십팔',
  '죽어도', '웃겨죽어', '웃겨죽', '배고파죽', '보고싶어죽', '좋아죽', '죽어라공부', '죽을만큼', '죽을뻔', '죽을때까지',
  '장애물', '개같이웃', '호로록', '호로요이', '돼지고기', '돼지국밥', '돼지갈비', '애비뉴', '시바스', '다시발',
];

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

/** "ㅅㅣㅂㅏㄹ" → "시발" 처럼 흩어진 자모를 음절로 합친다. */
function composeJamo(s) {
  const chars = [...s];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const ci = CHO.indexOf(c);
    const vi = i + 1 < chars.length ? JUNG.indexOf(chars[i + 1]) : -1;
    if (ci >= 0 && vi >= 0) {
      let ji = 0;
      const n2 = chars[i + 2];
      const n3 = chars[i + 3];
      if (n2 && JONG.indexOf(n2) > 0 && !(n3 && JUNG.includes(n3))) {
        ji = JONG.indexOf(n2);
      }
      out += String.fromCharCode(0xac00 + (ci * 21 + vi) * 28 + ji);
      i += ji ? 2 : 1;
    } else {
      out += c;
    }
  }
  return out;
}

const KEEP_RE = /[^가-힣ㄱ-ㅣa-z]/g;

function stripAllow(s, allow) {
  for (const w of allow) if (w && s.includes(w)) s = s.split(w).join('|');
  return s;
}

function normalize(text, allow = ALLOW_WORDS) {
  const base = text.normalize('NFC').toLowerCase();
  const compactRaw = base.replace(KEEP_RE, '');
  const compact = stripAllow(compactRaw, allow);
  const composed = stripAllow(composeJamo(compactRaw), allow);

  // 단어 단위 (한 글자씩 띄어 쓴 것은 이어 붙인다)
  const rawTokens = base.split(/\s+/).map((t) => t.replace(KEEP_RE, '')).filter(Boolean);
  const tokens = [];
  let run = '';
  for (const t of rawTokens) {
    if ([...t].length === 1) {
      run += t;
      continue;
    }
    if (run) tokens.push(run), (run = '');
    tokens.push(t);
  }
  if (run) tokens.push(run);
  const words = tokens.flatMap((t) => [stripAllow(t, allow), stripAllow(composeJamo(t), allow)]);

  return { base, compactRaw, compact, composed, words };
}

function matchRules(n, rules) {
  const hits = [];
  for (const r of rules) {
    const p = r.p;
    let hit;
    if (r.mode === 'compact') hit = n.compact.includes(p) || n.composed.includes(p);
    // 단어 단위 규칙도 허용어를 지운 전체 문자열에 남아 있어야 한다 ("웃겨 죽어" 같은 관용 표현 제외)
    else hit = n.words.some((w) => w.includes(p)) && (n.compact.includes(p) || n.composed.includes(p));
    if (hit) hits.push(r);
  }
  return hits;
}

function moderate(text, customWords = []) {
  const reasons = [];
  let level = 'allow';
  const raise = (lv, reason) => {
    if (lv === 'block' || (lv === 'review' && level === 'allow')) level = lv;
    if (!reasons.includes(reason)) reasons.push(reason);
  };

  const str = String(text ?? '').trim();
  if ([...str].length > MAX_LEN) {
    return result('block', [`${MAX_LEN}자 이하로 써 주세요`]);
  }

  const allow = [...ALLOW_WORDS, ...customWords.filter((w) => w.level === 'allow').map((w) => clean(w.word))];
  const n = normalize(str, allow);
  const len = [...n.compactRaw].length;

  // 링크
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|kr|io|ly|me|gg|xyz|link)\b)/i.test(str)) {
    raise('block', '링크는 보낼 수 없어요');
  }

  // 웃음·자음만 / 자모 비율
  const jamo = (n.compactRaw.match(/[ㄱ-ㅣ]/g) || []).length;
  if (/^[ㄱ-ㅣ]+$/.test(n.compactRaw)) {
    raise('block', '자음·모음만으로 된 쪽지는 보낼 수 없어요');
  } else {
    const jamoNoLaugh = (n.compactRaw.match(/[ㄱ-ㅊㅌㅍㅏ-ㅓㅕ-ㅛㅡ-ㅣ]/g) || []).length; // ㅋ ㅎ ㅠ ㅜ 제외
    if (jamo / len > 0.7) raise('block', '자음·모음이 너무 많아요');
    else if (jamoNoLaugh / len > 0.3 && jamoNoLaugh >= 4) raise('review', '알아보기 어려운 글자가 많음');
  }

  // 같은 글자 반복 / 다양성 부족 (도배)
  if (/(.)\1{14,}/u.test(n.compactRaw)) raise('block', '같은 글자를 너무 많이 반복했어요');
  const uniq = new Set(n.compactRaw).size;
  if (len >= 12 && uniq / len < 0.2) raise('block', '같은 말을 반복한 장난 쪽지 같아요');

  // 키보드 막치기 (모음 없는 긴 영문 덩어리)
  if (/[bcdfghjklmnpqrstvwxz]{6,}/.test(n.compactRaw.replace(/[가-힣ㄱ-ㅣ]/g, ' '))) {
    raise('review', '키보드를 막 친 것 같은 글자');
  }

  // 금지어
  const custom = customWords
    .filter((w) => w.level !== 'allow')
    .map((w) => ({ p: clean(w.word), level: w.level, mode: 'compact', reason: '관리자 지정 금지어' }))
    .filter((r) => r.p);
  for (const r of matchRules(n, [...RULES, ...custom])) raise(r.level, r.reason);

  if (len < MIN_LEN && level !== 'block') return result('block', ['마음이 담기도록 조금만 더 길게 써 주세요']);

  return result(level, reasons);
}

function clean(w) {
  return String(w || '').normalize('NFC').toLowerCase().replace(KEEP_RE, '');
}

function result(action, reasons) {
  let message = '';
  if (action === 'block') message = `이 쪽지는 보낼 수 없어요. (${reasons.join(', ')})`;
  else if (action === 'review') message = '쪽지가 접수됐어요. 운영진 확인 후 전달됩니다.';
  return { action, reasons, message };
}

module.exports = { moderate, normalize, composeJamo, MIN_LEN, MAX_LEN };
