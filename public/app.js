'use strict';
(() => {
  const $app = document.getElementById('app');
  const PALETTE = ['butter', 'peach', 'rose', 'lilac', 'sky', 'sage'];
  const COLOR_LABEL = { butter: '버터', peach: '피치', rose: '로즈', lilac: '라일락', sky: '스카이', sage: '세이지' };
  let meta = {};
  let me = null;
  let lastTrack = null;

  // ── 유틸 ──────────────────────────────────────────────────
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rolling-paper' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || '문제가 생겼어요. 잠시 후 다시 시도해 주세요');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /** h('div.class', {attrs}, ...children) — 내용은 항상 텍스트로 넣어 XSS를 막는다 */
  function h(sel, attrs, ...kids) {
    const [, tag = 'div', rest = ''] = sel.match(/^([a-z0-9]*)(.*)$/i);
    const el = document.createElement(tag || 'div');
    for (const part of rest.match(/[.#][^.#]+/g) || []) {
      if (part[0] === '.') el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
      kids.unshift(attrs);
      attrs = null;
    }
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('--')) el.style.setProperty(k, v);
      else if (k === 'class') el.className += ` ${v}`;
      else if (k in el && !k.includes('-')) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }

  // id 기반 고정 난수 → 새로고침해도 쪽지 기울기가 그대로
  function rnd(seed, salt = 0) {
    let x = (seed * 374761393 + salt * 668265263) | 0;
    x = Math.imul(x ^ (x >>> 13), 1274126177);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
  }
  const tilt = (id, max = 1.4) => (rnd(id, 1) * max * 2 - max).toFixed(2);
  const initials = (name) => ([...name].length >= 3 ? [...name].slice(-2).join('') : name);

  function toast(msg) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = h('div.toast', { role: 'status' }, msg);
    document.body.append(t);
    setTimeout(() => t.remove(), 3100);
  }

  const fmtDate = (ms, opts) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', ...opts }).format(new Date(ms));
  const openLabel = (ms) => fmtDate(ms, { month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' });

  function sticky({ color = 'butter', r = 0, cls = '' }, ...kids) {
    return h(`div.sticky.${color}${cls}`, { '--r': `${r}deg` }, h('div.paper', ...kids));
  }

  function modal(content, cls = '') {
    const m = h(`div.modal${cls}`, { role: 'dialog', 'aria-modal': 'true' }, h('div.dialog', content));
    const prevFocus = document.activeElement;
    const close = () => {
      m.remove();
      document.removeEventListener('keydown', onKey);
      prevFocus?.focus?.();
    };
    const onKey = (e) => e.key === 'Escape' && close();
    m.addEventListener('mousedown', (e) => e.target === m && close());
    document.addEventListener('keydown', onKey);
    document.body.append(m);
    return { el: m, close };
  }

  function allTracks() {
    return me.regions.flatMap((r) => r.tracks.map((t) => ({ ...t, regionName: r.name })));
  }

  // ── 로그인 ────────────────────────────────────────────────
  // 로그인 화면의 흰 선 일러스트 (고정된 SVG, 사용자 데이터 없음)
  function heroArt() {
    const wrap = document.createElement('div');
    wrap.className = 'hero-art';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = `<svg viewBox="0 0 420 300" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
      <path d="M30 40 L360 22 Q372 21 373 33 L386 222 Q387 234 375 235 L48 256 Q36 257 35 245 L20 53 Q19 41 30 40Z" fill="rgba(255,255,255,.1)"/>
      <path d="M60 78 q10-8 20 0 t20 0 t20 0 M60 100 q10-8 20 0 t20 0"/>
      <path d="M210 66 q10-8 20 0 t20 0 t20 0 M210 88 q10-8 20 0 t20 0 t20 0 M210 110 q10-8 20 0"/>
      <path d="M66 150 q10-8 20 0 t20 0 t20 0 M66 172 q10-8 20 0 t20 0 t20 0 M66 194 q10-8 20 0"/>
      <path d="M178 150 c-6-14-26-8-20 8 c4 9 20 18 20 18 s16-9 20-18 c6-16-14-22-20-8z"/>
      <path d="M318 132 l6 13 14 2 -10 10 2 14 -12-7 -12 7 2-14 -10-10 14-2z"/>
      <path d="M244 172 L330 182 Q338 183 337 191 L330 248 L310 262 L236 253 Q228 252 229 244 L236 179 Q237 171 244 172Z" fill="rgba(255,255,255,.12)"/>
      <path d="M310 262 L312 246 Q313 240 319 241 L330 248"/>
      <path d="M252 202 q8-6 16 0 t16 0 M250 222 q8-6 16 0 t16 0"/>
      <path d="M150 220 L40 296 L30 300 L34 290 L144 212 Z M144 212 L156 204 Q164 200 168 206 Q171 212 164 218 L150 228"/>
      <path d="M138 222 L148 232"/>
    </svg>`;
    return wrap;
  }

  function renderLogin() {
    document.title = meta.title;
    const input = h('input.code-input#code', {
      maxLength: 8, autocomplete: 'one-time-code', placeholder: '••••••', 'aria-label': '접속 코드', spellcheck: 'false', autocapitalize: 'characters',
    });
    const err = h('p.err', { role: 'alert' });
    const btn = h('button.btn.block', { type: 'submit' }, '입장하기');
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        btn.disabled = true;
        try {
          await api('POST', '/api/login', { code: input.value });
          await boot();
        } catch (ex) {
          err.textContent = ex.message;
          btn.disabled = false;
        }
      },
    },
      h('label.field-label', { htmlFor: 'code' }, '접속 코드'),
      input, btn, err
    );

    $app.replaceChildren(
      h('div.login',
        h('section.login-hero',
          h('div.hero-top', h('span.hero-pill', meta.title), h('img.hero-logo', { src: '/img/letsgrow.webp', alt: "Let's Grow" })),
          h('div.hero-body',
            h('h1', '고마웠던 동기에게,', h('br'), '응원 ', h('mark', '한마디')),
            h('p.lead', meta.subtitle || '함께한 동료에게 마음을 남겨 주세요.')
          ),
          heroArt(),
          h('dl.hero-facts',
            h('div', h('dt', '수료식'), h('dd', '2027. 01. 19')),
            h('div', h('dt', '공개'), h('dd', '행사 종료 후')),
            h('div', h('dt', '쪽지'), h('dd', '받은 사람만'))
          )
        ),
        h('section.login-panel',
          h('div.login-form',
            h('h2', '로그인'),
            h('p.sub', '운영진에게 받은 6자리 접속 코드를 입력해 주세요.'),
            form,
            h('p.note-fine', '코드를 받지 못했거나 잊어버렸다면 소속 트랙 운영진에게 문의해 주세요.'),
            h('a.staff-link', { href: '/admin' }, '운영진 로그인 →')
          )
        )
      )
    );
    input.addEventListener('input', () => (input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '')));
    input.focus();
  }

  // ── 앱 껍데기 ─────────────────────────────────────────────
  function shell(route, ...content) {
    const n = me.open ? me.unread : me.received;
    const link = (href, label, key, badge) =>
      h('a', { href, className: route === key ? 'on' : '', 'aria-current': route === key ? 'page' : null }, label,
        badge ? h(`span.count${me.open ? '.new' : ''}`, String(badge)) : null);
    $app.replaceChildren(
      h('header.topbar',
        h('a.logo', { href: '#/board' }, h('span.logo-mark', h('i'), h('i')), meta.title, h('span.region-tag', me.me.regionName)),
        h('nav.seg', { 'aria-label': '메뉴' },
          link(`#/board/${lastTrack || me.me.trackId}`, '동료 찾기', 'board'),
          link('#/inbox', '받은 쪽지', 'inbox', n),
          link('#/sent', '보낸 쪽지', 'sent')
        ),
        h('div.me',
          h('div.who', h('b', me.me.name), h('span', `${me.me.regionName} · ${me.me.trackName}`)),
          h('button.btn.secondary.small', { onclick: logout }, '로그아웃')
        )
      ),
      h('main', ...content)
    );
    scrollTo(0, 0);
  }

  async function logout() {
    await api('POST', '/api/logout').catch(() => {});
    me = null;
    lastTrack = null;
    history.replaceState(null, '', location.pathname);
    renderLogin();
  }

  // ── 동료 찾기 (지역 > 트랙 보드) ───────────────────────────
  async function renderBoard(trackId) {
    const tracks = allTracks();
    if (!tracks.some((t) => t.id === trackId)) trackId = me.me.trackId;
    lastTrack = trackId;
    const data = await api('GET', `/api/board/${trackId}`);
    const region = me.regions.find((r) => r.id === data.track.region_id);

    const picker = h('div.picker',
      me.regions.length > 1
        ? h('div.chips', { role: 'tablist', 'aria-label': '지역' }, me.regions.map((r) =>
            h('button.chip', {
              className: `chip${r.id === region.id ? ' on' : ''}`, role: 'tab', 'aria-selected': String(r.id === region.id),
              onclick: () => {
                const target = r.id === me.me.regionId ? me.me.trackId : r.tracks[0]?.id;
                if (target) location.hash = `#/board/${target}`;
              },
            }, r.name, r.id === me.me.regionId ? h('span.mine', { title: '내 지역' }) : null)))
        : null,
      me.regions.length > 1 ? h('span.divider') : null,
      h('div.chips', { role: 'tablist', 'aria-label': '트랙' }, region.tracks.map((t) =>
        h('button.chip', {
          className: `chip${t.id === trackId ? ' on' : ''}${t.name === '운영진' ? ' staff' : ''}`, role: 'tab', 'aria-selected': String(t.id === trackId),
          onclick: () => (location.hash = `#/board/${t.id}`),
        }, t.name, t.id === me.me.trackId ? h('span.mine', { title: '내 트랙' }) : null)))
    );

    const grid = h('div.people');
    for (const m of data.members) {
      const pill = m.isMe ? h('span.pill.me-pill', '나') : m.sent ? h('span.pill', `보냄 ${m.sent}`) : null;
      const card = h('button.person', {
        class: m.sent ? 'sent-some' : '',
        disabled: m.isMe,
        'aria-label': m.isMe ? `${m.name} (나)` : `${m.name}에게 쪽지 쓰기`,
        onclick: () => openCompose(m, data.track, card),
      },
        h('span.avatar', { '--c': `var(--${PALETTE[m.id % PALETTE.length]})` }, initials(m.name)),
        h('span.info', h('span.name', m.name), h('span.act', m.isMe ? '내 카드' : '쪽지 남기기 →')),
        pill
      );
      grid.append(card);
    }

    shell('board',
      h('div.page-head',
        h('div',
          h('p.eyebrow', data.track.region_name, h('span.dot'), data.track.name, h('span.dot'), `${data.members.length}명`),
          h('h1', h('span.hello', `안녕하세요, ${me.me.name}님`), '함께한 동료에게 ', h('mark', '마음'), '을 전해 보세요'),
          h('p.desc', '이름을 누르면 쪽지를 쓸 수 있어요. 쪽지는 받은 분만 읽을 수 있습니다.')
        )
      ),
      picker,
      data.members.length ? grid : h('div.empty', h('b', '아직 등록된 수강생이 없어요'), '운영진이 명단을 등록하면 여기에 표시돼요.')
    );
  }

  // ── 쪽지 쓰기 ─────────────────────────────────────────────
  function openCompose(member, track, card) {
    let color = PALETTE[0];
    const ta = h('textarea', { placeholder: `${member.name}님에게 전하고 싶은 말을 적어 주세요.`, maxLength: me.maxLen + 50, 'aria-label': '쪽지 내용' });
    const counter = h('span.counter', `0 / ${me.maxLen}`);
    const anon = h('input', { type: 'checkbox' });
    const fromName = h('div.from', me.me.name);
    const err = h('p.err', { role: 'alert' });
    const note = sticky({ color }, h('div.to', `To. ${member.name}`), ta, h('div.sticky-foot', fromName, counter));
    const colors = h('div.colors', { role: 'radiogroup', 'aria-label': '쪽지 색' }, PALETTE.map((c) =>
      h('button.color', {
        type: 'button', className: `color${c === color ? ' on' : ''}`, '--c': `var(--${c})`, role: 'radio',
        'aria-checked': String(c === color), 'aria-label': COLOR_LABEL[c], title: COLOR_LABEL[c],
        onclick: (e) => {
          color = c;
          note.className = `sticky ${c}`;
          colors.querySelectorAll('.color').forEach((b) => {
            b.classList.toggle('on', b === e.currentTarget);
            b.setAttribute('aria-checked', String(b === e.currentTarget));
          });
          ta.focus();
        },
      })));
    const send = h('button.btn', { type: 'button' }, '쪽지 남기기');
    const m = modal(h('div.card.compose',
      h('div.compose-head',
        h('span.avatar', { '--c': `var(--${PALETTE[member.id % PALETTE.length]})` }, initials(member.name)),
        h('div.t', h('b', member.name), h('span', `${track.region_name} · ${track.name}`)),
        h('button.x', { type: 'button', 'aria-label': '닫기', onclick: () => m.close() }, '✕')
      ),
      note,
      h('div.options', colors, h('label.switch', anon, h('span.track'), '익명으로 보내기')),
      h('div.actions', h('button.btn.secondary', { type: 'button', onclick: () => m.close() }, '취소'), send),
      err,
      h('p.hint', '쪽지는 수료식 행사가 끝난 뒤 공개돼요. 부적절한 표현은 자동으로 걸러집니다.')
    ));

    anon.addEventListener('change', () => (fromName.textContent = anon.checked ? '익명' : me.me.name));
    ta.addEventListener('input', () => {
      const len = [...ta.value.trim()].length;
      counter.textContent = `${len} / ${me.maxLen}`;
      counter.classList.toggle('over', len > me.maxLen);
      err.textContent = '';
    });
    send.addEventListener('click', async () => {
      err.textContent = '';
      if (!ta.value.trim()) return (err.textContent = '내용을 입력해 주세요'), ta.focus();
      send.disabled = true;
      try {
        const r = await api('POST', '/api/notes', { recipientId: member.id, body: ta.value, color, anonymous: anon.checked });
        m.close();
        toast(r.message);
        member.sent = (member.sent || 0) + 1;
        card.classList.add('sent-some');
        let pill = card.querySelector('.pill');
        if (!pill) card.append((pill = h('span.pill')));
        pill.textContent = `보냄 ${member.sent}`;
      } catch (ex) {
        err.textContent = ex.message;
        send.disabled = false;
      }
    });
    ta.focus();
  }

  // ── 받은 쪽지 ─────────────────────────────────────────────
  let countdownTimer = null;
  async function renderInbox() {
    const data = await api('GET', '/api/notes/inbox');
    clearInterval(countdownTimer);

    if (data.locked) {
      const cells = ['일', '시간', '분', '초'].map((l) => h('div', h('b', '00'), h('span', l)));
      const tick = () => {
        const left = Math.max(0, data.openAt - Date.now());
        if (!left) {
          clearInterval(countdownTimer);
          return boot();
        }
        const v = [Math.floor(left / 864e5), Math.floor((left % 864e5) / 36e5), Math.floor((left % 36e5) / 6e4), Math.floor((left % 6e4) / 1e3)];
        cells.forEach((c, i) => (c.firstChild.textContent = String(v[i]).padStart(2, '0')));
      };
      tick();
      countdownTimer = setInterval(() => (document.contains(cells[0]) ? tick() : clearInterval(countdownTimer)), 1000);

      const shown = Math.min(data.count, 6);
      const pile = h('div.pile', Array.from({ length: shown }, (_, i) =>
        h('i', { style: { background: `var(--${PALETTE[i % 6]})`, transform: `translateX(${(i - (shown - 1) / 2) * 18}px) rotate(${(rnd(i + 3, 2) * 16 - 8).toFixed(1)}deg)` } })));

      shell('inbox',
        h('div.page-head', h('div', h('p.eyebrow', '받은 쪽지'), h('h1', h('mark', me.me.name), '님에게 도착한 쪽지'))),
        h('section.card.locked',
          h('p.eyebrow', '공개까지 남은 시간'),
          h('div.countdown', { 'aria-live': 'off' }, cells),
          h('p.when', `${openLabel(data.openAt)} 공개`),
          data.count ? pile : null,
          h('p.msg', data.count ? `${data.count}개의 쪽지가 도착해 있어요` : '아직 도착한 쪽지가 없어요'),
          h('p.fine', '수료식 행사가 모두 끝나면 열어볼 수 있어요.')
        )
      );
      return;
    }

    const wall = h('div.wall');
    data.notes.forEach((n) => {
      const el = sticky({ color: n.color, r: tilt(n.id) },
        h('div.text', n.body),
        h('div.from', n.from || '익명')
      );
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      if (n.unread) el.append(h('span.new-dot', 'NEW'));
      const open = () => openZoom(n, el);
      el.addEventListener('click', open);
      el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open()));
      wall.append(el);
    });

    shell('inbox',
      h('div.page-head',
        h('div', h('p.eyebrow', '받은 쪽지', h('span.dot'), `${data.count}개`), h('h1', h('mark', me.me.name), '님에게 도착한 쪽지'),
          h('p.desc', '함께한 동료들이 남긴 마음이에요. 쪽지를 누르면 크게 볼 수 있어요.')),
        data.notes.length ? h('button.btn.secondary.small', { onclick: () => print() }, 'PDF로 저장') : null
      ),
      data.notes.length ? wall : h('div.empty', h('b', '아직 도착한 쪽지가 없어요'), '먼저 동료에게 쪽지를 남겨 보는 건 어때요?')
    );
    requestAnimationFrame(() => wall.querySelectorAll('.text').forEach((t) => t.scrollHeight <= t.clientHeight + 2 && t.classList.add('fits')));

    if (data.notes.some((n) => n.unread)) {
      api('POST', '/api/notes/read-all').then(() => {
        me.unread = 0;
        document.querySelector('.seg .count')?.remove();
      }).catch(() => {});
    }
  }

  function openZoom(n, el) {
    el.querySelector('.new-dot')?.remove();
    const m = modal(h('div',
      sticky({ color: n.color, r: -0.5 },
        h('div.text', n.body),
        h('div.from', n.from ? `${n.from} · ${n.fromTrack}` : '익명')
      ),
      h('div.meta',
        h('span', fmtDate(n.createdAt, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })),
        h('button.link', {
          onclick: async () => {
            if (!confirm('이 쪽지를 신고하고 숨길까요?\n운영진이 내용을 확인하게 됩니다.')) return;
            try {
              await api('POST', `/api/notes/${n.id}/report`);
              m.close();
              el.remove();
              toast('쪽지를 숨기고 신고했어요');
            } catch (ex) {
              toast(ex.message);
            }
          },
        }, '신고하고 숨기기')
      )
    ), '.zoom');
  }

  // ── 보낸 쪽지 ─────────────────────────────────────────────
  async function renderSent() {
    const { notes } = await api('GET', '/api/notes/sent');
    const label = { approved: '전달됨', pending: '운영진 확인 중', rejected: '전달되지 않음' };
    const grid = h('div.sent-grid', notes.map((n) => {
      const item = sticky({ color: n.color, r: tilt(n.id, 0.8) },
        h('div.to', `To. ${n.to} · ${n.toTrack}`),
        h('div.text', n.body),
        h('div.from', n.anonymous ? '익명으로 보냄' : me.me.name),
        h('div.sent-foot',
          h(`span.status.${n.status}`, label[n.status] || n.status),
          n.status !== 'rejected'
            ? h('button.link', {
                onclick: async () => {
                  if (!confirm('이 쪽지를 삭제할까요? 되돌릴 수 없어요.')) return;
                  try {
                    await api('DELETE', `/api/notes/${n.id}`);
                    item.remove();
                    toast('쪽지를 삭제했어요');
                  } catch (ex) {
                    toast(ex.message);
                  }
                },
              }, '삭제')
            : null
        )
      );
      return item;
    }));
    shell('sent',
      h('div.page-head', h('div',
        h('p.eyebrow', '보낸 쪽지', h('span.dot'), `${notes.length}개`),
        h('h1', '내가 남긴 쪽지'),
        h('p.desc', me.open ? '받은 사람만 읽을 수 있어요.' : `받은 사람은 ${openLabel(me.openAt)}부터 읽을 수 있어요.`)
      )),
      notes.length ? grid : h('div.empty', h('b', '아직 보낸 쪽지가 없어요'), h('a.btn.small', { href: '#/board', style: { marginTop: '10px' } }, '동료 찾기'))
    );
  }

  // ── 라우터 ────────────────────────────────────────────────
  async function route() {
    if (!me) return;
    const hash = location.hash || '#/board';
    try {
      const mBoard = hash.match(/^#\/board(?:\/(\d+))?/);
      if (hash.startsWith('#/inbox')) await renderInbox();
      else if (hash.startsWith('#/sent')) await renderSent();
      else if (mBoard) await renderBoard(Number(mBoard[1]) || lastTrack || me.me.trackId);
      else location.hash = '#/board';
    } catch (ex) {
      if (ex.status === 401) return logout();
      toast(ex.message);
    }
  }
  addEventListener('hashchange', route);

  async function boot() {
    meta = await api('GET', '/api/meta').catch(() => ({ title: '롤링페이퍼', subtitle: '' }));
    try {
      me = await api('GET', '/api/me');
    } catch {
      me = null;
      return renderLogin();
    }
    document.title = meta.title;
    await route();
  }

  boot();
})();
