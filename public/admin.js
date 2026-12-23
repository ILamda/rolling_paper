'use strict';
(() => {
  const $app = document.getElementById('app');
  let tab = location.hash.slice(1) || 'queue';
  let data = null;
  let slipFilter = null; // { regionId } | { trackId } | null

  // ── 유틸 ──
  async function api(method, url, body) {
    const res = await fetch(url, {
      method, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rolling-paper' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = new Error(d.error || '오류가 났어요');
      e.status = res.status;
      throw e;
    }
    return d;
  }
  function h(sel, attrs, ...kids) {
    const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9]*)(.*)$/i);
    const el = document.createElement(tag || 'div');
    for (const p of rest.match(/[.#][^.#]+/g) || []) p[0] === '.' ? el.classList.add(p.slice(1)) : (el.id = p.slice(1));
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) kids.unshift(attrs), (attrs = null);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k.startsWith('--')) el.style.setProperty(k, v);
      else if (k in el && !k.includes('-')) el[k] = v;
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }
  const toast = (msg) => {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = h('div.toast', msg);
    document.body.append(t);
    setTimeout(() => t.remove(), 3000);
  };
  const fmt = (ms) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
  const fmtShort = (ms) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  // KST 기준 datetime-local 값 <-> ms
  const toLocalInput = (ms) => (ms ? new Date(ms + 9 * 3600e3).toISOString().slice(0, 16) : '');
  const fromLocalInput = (v) => (v ? Date.parse(`${v}:00+09:00`) : 0);
  const isOpen = (ms) => !ms || Date.now() >= ms;
  const act = (fn) => async (e) => {
    const b = e?.currentTarget;
    if (b && b.tagName === 'BUTTON') b.disabled = true;
    try {
      await fn(e);
    } catch (ex) {
      if (ex.status === 401) return renderLogin();
      toast(ex.message);
    } finally {
      if (b && b.tagName === 'BUTTON') b.disabled = false;
    }
  };
  const isSuper = () => data.role === 'super';
  const allTracks = () => data.regions.flatMap((r) => r.tracks.map((t) => ({ ...t, regionName: r.name, regionId: r.id })));

  // ── 로그인 ──
  function renderLogin() {
    const pw = h('input.code-input', { type: 'password', placeholder: '비밀번호', autocomplete: 'current-password', style: 'letter-spacing:.1em;font-size:1.1rem;padding-left:0' });
    const err = h('p.err');
    $app.replaceChildren(h('div.login', { style: 'grid-template-columns:1fr;max-width:440px' },
      h('section.card.login-card',
        h('h2', '관리자 로그인'),
        h('p.sub', '전체 관리자 또는 지역 매니저 비밀번호를 입력하세요.'),
        h('form', {
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              await api('POST', '/api/admin/login', { password: pw.value });
              load();
            } catch (ex) {
              err.textContent = ex.message;
            }
          },
        }, pw, h('button.btn.block', { type: 'submit' }, '로그인'), err)
      )
    ));
    pw.focus();
  }

  async function load() {
    try {
      const [ov, queue, words] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/queue'), api('GET', '/api/admin/words')]);
      data = { ...ov, queue: queue.notes, words: words.words };
      render();
    } catch (ex) {
      if (ex.status === 401) return renderLogin();
      toast(ex.message);
    }
  }

  function render() {
    const tabs = [
      ['queue', '검토함', data.queue.length],
      ['roster', '명단 · 접속 코드'],
      ['open', '공개 · 설정'],
      ...(isSuper() ? [['words', '금지어']] : []),
    ];
    if (!tabs.some(([k]) => k === tab)) tab = 'queue';
    const body = { queue: renderQueue, roster: renderRoster, open: renderOpen, words: renderWords }[tab];
    const roleLabel = isSuper() ? '전체 관리자' : `${data.regions[0]?.name || ''} 매니저`;
    $app.replaceChildren(
      h('header.topbar',
        h('a.logo', { href: '#queue' }, h('span.logo-mark', h('i'), h('i')), '관리자'),
        h('nav.seg', tabs.map(([k, label, n]) =>
          h('a', { href: `#${k}`, className: tab === k ? 'on' : '' }, label, n ? h('span.count.new', String(n)) : null))),
        h('div.me', h('span.role', roleLabel), h('a.btn.secondary.small', { href: '/', target: '_blank', rel: 'noopener' }, '수강생 화면'),
          h('button.btn.secondary.small', { onclick: act(async () => { await api('POST', '/api/admin/logout'); renderLogin(); }) }, '로그아웃'))
      ),
      h('main', body()),
      renderSlips()
    );
  }

  // ── 통계 ──
  function statsPanel() {
    const st = data.stats;
    const members = allTracks().flatMap((t) => t.members);
    const zero = members.filter((m) => !m.received).length;
    const logged = members.filter((m) => m.last_login_at).length;
    return h('section.panel',
      h('h2', '현황'),
      h('p.muted', isSuper() ? '전체 지역 기준' : `${data.regions[0]?.name} 지역 기준`),
      h('div.stats', [['등록 인원', members.length], ['접속한 사람', logged], ['전달된 쪽지', st.approved], ['검토 대기', st.pending], ['반려', st.rejected], ['신고', st.reported], ['아직 0장', zero]]
        .map(([k, v]) => h('div.stat', h('b', String(v)), h('span', k))))
    );
  }

  // ── 검토함 ──
  function renderQueue() {
    const items = data.queue.map((n) => {
      const reported = n.status === 'hidden';
      const post = (a) => act(async () => { await api('POST', `/api/admin/notes/${n.id}/${a}`); load(); });
      return h(`div.sticky.${n.color}`, h('div.paper',
        h('div.text', n.body),
        h('div.qmeta',
          h('div', reported ? h('span.tag.block', '받은 사람이 신고') : h('span.tag.review', '검토 대기'), n.anonymous ? h('span.tag', '익명') : null),
          n.flag_reason ? h('div.why', `사유: ${n.flag_reason}`) : null,
          h('div', `보낸 사람: ${n.sender_track} ${n.sender_name}`, n.sender_strikes ? ` (반려·신고 ${n.sender_strikes}회)` : ''),
          h('div', `받는 사람: ${n.recipient_track} ${n.recipient_name}`),
          h('div', fmtShort(n.created_at))
        ),
        h('div.qact', reported
          ? [h('button.btn.secondary.small', { onclick: post('dismiss') }, '확인 (숨김 유지)'), h('button.btn.danger.small', { onclick: post('reject') }, '반려')]
          : [h('button.btn.small', { onclick: post('approve') }, '승인 · 전달'), h('button.btn.danger.small', { onclick: post('reject') }, '반려')])
      ));
    });
    return [
      h('section.panel',
        h('h2', '검토함', h('span.sp'), h('button.btn.secondary.small', { onclick: act(load) }, '새로고침')),
        h('p.muted', '필터에 걸린 쪽지와 받은 사람이 신고한 쪽지만 이곳에 표시됩니다. 정상 전달된 쪽지의 내용은 관리자도 볼 수 없어요. 반려·신고가 3회 누적된 사람의 쪽지는 이후 모두 검토를 거칩니다.' +
          (isSuper() ? '' : ' 받는 사람이 담당 지역인 쪽지만 보여요.')),
        items.length ? h('div.queue', items) : h('div.empty', h('b', '검토할 쪽지가 없어요'), '새로 들어오면 여기에 표시돼요.')
      ),
      statsPanel(),
    ];
  }

  // ── 명단 ──
  function renderRoster() {
    const total = allTracks().reduce((s, t) => s + t.members.length, 0);
    const bulk = h('textarea', { placeholder: '한 줄에 한 명씩: 지역, 트랙, 이름\n예)\n대전, 1트랙, 김민준\n부산 3트랙 이서연\n(엑셀에서 세 칸을 복사해 붙여 넣어도 돼요)' });

    const regionBlocks = data.regions.map((r) => h('div.region-block',
      h('div.region-head',
        h('b', r.name), h('span.muted', `${r.tracks.length}개 트랙 · ${r.tracks.reduce((s, t) => s + t.members.length, 0)}명`),
        h('span', { style: 'flex:1' }),
        h('button.btn.secondary.small', { onclick: () => printSlips({ regionId: r.id }) }, '이 지역 코드 인쇄'),
        isSuper() ? h('button.btn.secondary.small', { onclick: act(async () => { const name = prompt('새 트랙 이름', `${r.tracks.length + 1}트랙`); if (name) { await api('POST', '/api/admin/tracks', { regionId: r.id, name }); load(); } }) }, '트랙 추가') : null,
        isSuper() ? h('button.btn.secondary.small', { onclick: act(async () => { const name = prompt('지역 이름', r.name); if (name) { await api('PATCH', `/api/admin/regions/${r.id}`, { name }); load(); } }) }, '이름 변경') : null,
        isSuper() && !r.tracks.length ? h('button.btn.secondary.small', { onclick: act(async () => { if (confirm(`${r.name} 지역을 삭제할까요?`)) { await api('DELETE', `/api/admin/regions/${r.id}`); load(); } }) }, '지역 삭제') : null
      ),
      r.tracks.map((t) => trackBlock(r, t))
    ));

    return [
      h('section.panel',
        h('h2', `명단 · 총 ${total}명`, h('span.sp'),
          h('a.btn.secondary.small', { href: '/api/admin/codes.csv' }, 'CSV 내려받기'),
          h('button.btn.secondary.small', { onclick: () => printSlips(null) }, '전체 코드 인쇄')),
        h('p.muted', '등록된 사람만 접속할 수 있어요. 한 사람마다 6자리 접속 코드가 만들어지니, 인쇄하거나 CSV로 받아서 나눠 주세요. 빨간 숫자는 아직 쪽지를 받지 못한 사람이에요.'),
        regionBlocks,
        isSuper() ? h('div.row', { style: 'margin-top:4px' }, (() => {
          const inp = h('input.input', { placeholder: '새 지역 이름' });
          return [inp, h('button.btn.secondary.small', { onclick: act(async () => { await api('POST', '/api/admin/regions', { name: inp.value }); load(); }) }, '지역 추가')];
        })()) : null
      ),
      h('section.panel',
        h('h2', '한꺼번에 등록'),
        h('p.muted', isSuper() ? '여러 지역·트랙의 명단을 한 번에 넣을 수 있어요.' : `${data.regions[0]?.name} 지역 명단만 등록할 수 있어요.`),
        bulk,
        h('div', { style: 'margin-top:10px' }, h('button.btn.small', { onclick: act(async () => {
          const r = await api('POST', '/api/admin/members', { text: bulk.value });
          toast(`${r.added}명 등록했어요${r.errors.length ? ` · 인식 못 한 줄 ${r.errors.length}개` : ''}`);
          if (r.errors.length) alert(`지역·트랙을 알 수 없어서 건너뛴 줄:\n${r.errors.join('\n')}`);
          load();
        }) }, '등록'))
      ),
    ];
  }

  function trackBlock(r, t) {
    const add = h('textarea', { placeholder: `${r.name} ${t.name}에 추가할 이름 (한 줄에 한 명, 또는 쉼표로 구분)`, style: 'min-height:64px' });
    const moveTo = (m) => act(async () => {
      const options = allTracks().map((x, i) => `${i + 1}. ${x.regionName} ${x.name}`).join('\n');
      const pick = prompt(`옮길 트랙 번호를 입력하세요\n${options}`);
      const target = pick && allTracks()[Number(pick) - 1];
      if (pick && !target) return toast('번호를 다시 확인해 주세요');
      if (target) { await api('PATCH', `/api/admin/members/${m.id}`, { trackId: target.id }); load(); }
    });
    return h('details.track', { open: t.members.length === 0 ? true : null },
      h('summary', t.name, h('span.muted', `${t.members.length}명`)),
      h('div.inner',
        h('div.row', { style: 'margin-bottom:12px' },
          h('button.btn.secondary.small', { onclick: act(async () => { const name = prompt('트랙 이름', t.name); if (name) { await api('PATCH', `/api/admin/tracks/${t.id}`, { name }); load(); } }) }, '트랙 이름 변경'),
          h('button.btn.secondary.small', { onclick: () => printSlips({ trackId: t.id }) }, '이 트랙 코드 인쇄'),
          isSuper() && !t.members.length ? h('button.btn.secondary.small', { onclick: act(async () => { if (confirm(`${t.name}을(를) 삭제할까요?`)) { await api('DELETE', `/api/admin/tracks/${t.id}`); load(); } }) }, '트랙 삭제') : null
        ),
        t.members.length
          ? h('table',
              h('thead', h('tr', ['이름', '접속 코드', '받은 쪽지', '보낸 쪽지', '마지막 접속', ''].map((x) => h('th', x)))),
              h('tbody', t.members.map((m) => h('tr',
                h('td', m.name),
                h('td.code', m.code),
                h('td.num', { className: `num${m.received ? '' : ' zero'}` }, String(m.received)),
                h('td.num', String(m.sent)),
                h('td.muted', m.last_login_at ? fmtShort(m.last_login_at) : '—'),
                h('td', { style: 'white-space:nowrap' },
                  h('button.link', { onclick: act(async () => { const name = prompt('이름', m.name); if (name) { await api('PATCH', `/api/admin/members/${m.id}`, { name }); load(); } }) }, '이름'),
                  h('button.link', { onclick: moveTo(m) }, '트랙 이동'),
                  h('button.link', { onclick: act(async () => { if (confirm(`${m.name}님의 코드를 새로 발급할까요? 기존 코드로는 접속할 수 없게 돼요.`)) { await api('POST', `/api/admin/members/${m.id}/reset-code`); load(); } }) }, '코드 재발급'),
                  h('button.link.red', { onclick: act(async () => { if (confirm(`${m.name}님을 삭제할까요? 주고받은 쪽지도 모두 지워져요.`)) { await api('DELETE', `/api/admin/members/${m.id}`); load(); } }) }, '삭제')
                )
              )))
            )
          : h('p.muted', '아직 등록된 사람이 없어요.'),
        h('div', { style: 'margin-top:12px' }, add,
          h('button.btn.small', { style: 'margin-top:8px', onclick: act(async () => {
            const res = await api('POST', '/api/admin/members', { trackId: t.id, text: add.value });
            toast(`${res.added}명 등록했어요`);
            load();
          }) }, `${t.name}에 추가`))
      )
    );
  }

  function renderSlips() {
    const tracks = allTracks().filter((t) => !slipFilter || (slipFilter.regionId ? t.regionId === slipFilter.regionId : t.id === slipFilter.trackId));
    return h('div.slips', tracks.flatMap((t) => t.members.map((m) => h('div.slip',
      h('div.t', data.settings.title),
      h('div.n', `${t.regionName} ${t.name} · ${m.name}`),
      h('div.c', m.code),
      h('div.u', `${location.origin} 에 접속해 위 코드를 입력하세요. 코드는 다른 사람과 공유하지 마세요.`)
    ))));
  }
  function printSlips(filter) {
    slipFilter = filter;
    render();
    setTimeout(() => print(), 50);
  }

  // ── 공개 · 설정 ──
  function renderOpen() {
    const s = data.settings;
    const rows = data.regions.map((r) => {
      const inp = h('input.input', { type: 'datetime-local', value: toLocalInput(r.open_at != null ? r.open_at : s.openAt) });
      const eff = r.effectiveOpenAt;
      return h('div.open-row',
        h('div', h('b', r.name), h('div', { className: `state ${isOpen(eff) ? 'on' : 'off'}` }, isOpen(eff) ? '● 공개됨' : '○ 잠김')),
        h('div',
          h('div', { style: 'font-weight:600' }, eff ? fmt(eff) : '즉시 공개'),
          h('div.muted', r.open_at != null ? '이 지역만 따로 정한 시각' : '전체 공개 시각을 따름')
        ),
        h('div.row',
          inp,
          h('button.btn.small', { onclick: act(async () => { await api('PATCH', `/api/admin/regions/${r.id}`, { openAt: fromLocalInput(inp.value) || null }); toast(`${r.name} 공개 시각을 저장했어요`); load(); }) }, '저장'),
          r.open_at != null ? h('button.btn.secondary.small', { onclick: act(async () => { await api('PATCH', `/api/admin/regions/${r.id}`, { openAt: null }); load(); }) }, '전체 설정 따르기') : null,
          !isOpen(eff) ? h('button.btn.danger.small', { onclick: act(async () => { if (confirm(`${r.name} 지역의 쪽지를 지금 바로 공개할까요?`)) { await api('PATCH', `/api/admin/regions/${r.id}`, { openAt: 0 }); toast('공개했어요'); load(); } }) }, '지금 공개') : null
        )
      );
    });

    const panels = [
      h('section.panel',
        h('h2', '지역별 공개 시각'),
        h('p.muted', '쪽지는 공개 시각 전까지 받은 사람도 열어볼 수 없고, 몇 개가 왔는지만 보여요. 기본값은 수료식 행사가 끝난 뒤인 1월 19일 오후 6시입니다. 지역마다 행사 종료 시각이 다르면 따로 정해 주세요. (한국 시간 기준)'),
        rows
      ),
    ];

    if (isSuper()) {
      const globalOpen = h('input.input', { type: 'datetime-local', value: toLocalInput(s.openAt) });
      const title = h('input.input', { value: s.title, style: 'width:100%' });
      const subtitle = h('input.input', { value: s.subtitle, style: 'width:100%' });
      const maxPer = h('input.input', { type: 'number', min: 1, max: 20, value: s.maxPerPair, style: 'width:90px' });
      const cross = h('input', { type: 'checkbox', checked: s.crossRegion });
      panels.push(
        h('section.panel',
          h('h2', '전체 공개 시각'),
          h('p.muted', '지역별 시각을 따로 정하지 않은 지역은 이 시각을 따릅니다.'),
          h('div.row', globalOpen, h('button.btn.small', { onclick: act(async () => { await api('PUT', '/api/admin/settings', { openAt: fromLocalInput(globalOpen.value) }); toast('저장했어요'); load(); }) }, '저장'))
        ),
        h('section.panel',
          h('h2', '지역 매니저'),
          h('p.muted', '지역마다 매니저 비밀번호를 정하면, 해당 지역 운영진이 같은 /admin 주소로 로그인해서 자기 지역의 명단·코드·검토함·공개 시각만 관리할 수 있어요.'),
          data.regions.map((r) => {
            const pw = h('input.input', { type: 'text', placeholder: r.has_admin ? '새 비밀번호 (6자 이상)' : '비밀번호 정하기 (6자 이상)', autocomplete: 'off' });
            return h('div.open-row',
              h('b', r.name),
              h('div', { className: `state ${r.has_admin ? 'on' : 'off'}` }, r.has_admin ? '● 매니저 계정 있음' : '○ 없음'),
              h('div.row', pw,
                h('button.btn.small', { onclick: act(async () => { await api('PATCH', `/api/admin/regions/${r.id}`, { password: pw.value }); toast(`${r.name} 매니저 비밀번호를 저장했어요`); load(); }) }, '저장'),
                r.has_admin ? h('button.btn.secondary.small', { onclick: act(async () => { if (confirm('매니저 계정을 없앨까요?')) { await api('PATCH', `/api/admin/regions/${r.id}`, { password: null }); load(); } }) }, '해제') : null)
            );
          })
        ),
        h('section.panel',
          h('h2', '기본 설정'),
          h('div', { style: 'display:grid;gap:14px;margin-top:14px' },
            h('label', h('div.field-label', '페이지 제목'), title),
            h('label', h('div.field-label', '부제목'), subtitle),
            h('label', h('div.field-label', '한 사람에게 보낼 수 있는 쪽지 수'), maxPer),
            h('label.switch', cross, h('span.track'), '다른 지역 수강생에게도 쪽지 보내기 허용')
          ),
          h('div', { style: 'margin-top:16px' }, h('button.btn.small', { onclick: act(async () => {
            await api('PUT', '/api/admin/settings', { title: title.value, subtitle: subtitle.value, maxPerPair: Number(maxPer.value), crossRegion: cross.checked });
            toast('저장했어요');
            load();
          }) }, '저장'))
        )
      );
    }
    panels.push(statsPanel());
    return panels;
  }

  // ── 금지어 (전체 관리자) ──
  function renderWords() {
    const word = h('input.input', { placeholder: '단어' });
    const level = h('select', h('option', { value: 'block' }, '바로 거절'), h('option', { value: 'review' }, '검토로 보내기'), h('option', { value: 'allow' }, '허용 (오탐 해제)'));
    const test = h('textarea', { placeholder: '문장을 넣고 필터 결과를 미리 확인해 보세요', style: 'min-height:64px' });
    const out = h('p', { style: 'font-weight:600' });
    const label = { block: '거절', review: '검토', allow: '허용' };
    return [
      h('section.panel',
        h('h2', '금지어'),
        h('p.muted', '기본 욕설·비하·장난 필터가 이미 들어 있어요. 띄어쓰기, 특수문자·숫자를 끼워 넣거나 자모를 나눠 쓴 표현(예: "ㅅㅣㅂㅏㄹ")도 걸러냅니다. 과정에서 쓰이는 은어나 막고 싶은 말을 추가하고, 정상적인 말이 걸리면 "허용"으로 등록하세요.'),
        h('div.row', word, level, h('button.btn.small', { onclick: act(async () => { await api('POST', '/api/admin/words', { word: word.value, level: level.value }); load(); }) }, '추가')),
        h('div', { style: 'margin-top:14px;display:flex;flex-wrap:wrap;gap:6px' }, data.words.length
          ? data.words.map((w) => h('span', { className: `tag ${w.level}`, style: 'padding:5px 10px;font-size:.85rem' }, `${w.word} · ${label[w.level]} `,
              h('button.link', { style: 'margin-left:4px', onclick: act(async () => { await api('DELETE', `/api/admin/words/${encodeURIComponent(w.word)}`); load(); }) }, '✕')))
          : h('p.muted', '추가한 단어가 없어요.'))
      ),
      h('section.panel',
        h('h2', '필터 미리 확인'),
        test,
        h('div', { style: 'margin-top:10px' }, h('button.btn.secondary.small', { onclick: act(async () => {
          const r = await api('GET', `/api/admin/test-filter?text=${encodeURIComponent(test.value)}`);
          out.textContent = r.action === 'allow' ? '바로 전달돼요' : r.action === 'review' ? `검토함으로 가요 — ${r.reasons.join(', ')}` : `거절돼요 — ${r.reasons.join(', ')}`;
          out.style.color = r.action === 'allow' ? 'var(--ok)' : r.action === 'review' ? 'var(--warn)' : 'var(--danger)';
        }) }, '확인')),
        out
      ),
    ];
  }

  addEventListener('hashchange', () => { tab = location.hash.slice(1) || 'queue'; data && render(); });
  load();
})();
