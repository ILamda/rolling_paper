'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { moderate, composeJamo } = require('../src/filter');

const act = (t, w) => moderate(t, w).action;

test('따뜻한 쪽지는 통과', () => {
  for (const t of ['1년 동안 정말 고마웠어! 앞으로도 연락하자', '고마워!', '다시 발표할 때 멋있었어', '시발점이 된 우리 반',
    '웃겨 죽어 진짜 ㅋㅋ', '새끼손가락 걸고 약속', '보지 마 부끄러워', '3개년 계획 세우자', '죽어도 못 잊을 거야', '연락해 010-1234-5678'])
    assert.strictEqual(act(t), 'allow', t);
});

test('욕설과 우회 표현은 거절', () => {
  for (const t of ['씨발', '씨 발 진짜', '시1발', 'ㅅㅣㅂㅏㄹ', '병.신아', '개 새 끼', 'fuck you', 'ㅅㅂ 뭐야', '니미 뭐하냐', '꺼져라'])
    assert.strictEqual(act(t), 'block', t);
});

test('애매한 표현은 검토', () => {
  for (const t of ['존나 재밌었어', '너 진짜 돼지야', '못생겼지만 착해']) assert.strictEqual(act(t), 'review', t);
});

test('장난 쪽지는 거절', () => {
  for (const t of ['ㅋㅋㅋㅋㅋㅋㅋ', 'ㅎㅇ', '안녕안녕안녕안녕안녕안녕안녕', 'www.test.com 들어가봐', '아아아아아아아아아아아아아아아아', 'ㅁㄴㅇㄹ', 'x'.repeat(501)])
    assert.strictEqual(act(t), 'block', t);
});

test('관리자 지정 단어', () => {
  assert.strictEqual(act('너 완전 뭉치야', [{ word: '뭉치', level: 'block' }]), 'block');
  assert.strictEqual(act('존나 고마워', [{ word: '존나', level: 'allow' }]), 'allow');
});

test('자모 조합', () => {
  assert.strictEqual(composeJamo('ㅅㅣㅂㅏㄹ'), '시발');
  assert.strictEqual(composeJamo('ㄱㅏㄴㅏ'), '가나');
});
