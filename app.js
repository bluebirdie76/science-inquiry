/* =========================================================
   자유탐구 설계소 — 애플리케이션 로직
   저장소는 Store 객체 한 곳에만 의존합니다. 나중에 Supabase 등
   공용 서버로 옮길 때 Store의 내부 구현만 바꾸면 됩니다.
   ========================================================= */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const el = (t, c, h) => { const n = document.createElement(t); if (c) n.className = c; if (h != null) n.innerHTML = h; return n; };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const today = () => new Date().toISOString().slice(0, 10);
  const uid = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  /* 앞 낱말의 받침을 보고 조사를 골라 붙입니다. (예: 비율을 / 씨앗이)
     한글 음절이 아니면 판단할 수 없으므로 두 형태를 함께 보여 줍니다. */
  function josa(word, withJong, withoutJong) {
    const s = String(word == null ? '' : word).trim();
    if (!s) return withJong + '(' + withoutJong + ')';
    const c = s.charCodeAt(s.length - 1);
    if (c >= 0xAC00 && c <= 0xD7A3) return (c - 0xAC00) % 28 ? withJong : withoutJong;
    return withJong + '(' + withoutJong + ')';
  }

  /* ================= 저장소 =================
     이 기기의 localStorage 가 언제나 1차 저장소입니다. 화면은 여기서만 읽으므로
     인터넷이 끊겨도 그대로 동작합니다. 공용 서버가 설정되어 있으면 저장할 때마다
     뒤에서 올려 보내고(pushSoon), 목록을 열 때 내려받아 합칩니다(syncDown).     */
  const KEY = 'sci-inquiry.v1';
  const Store = {
    all() {
      try { return JSON.parse(localStorage.getItem(KEY) || '[]'); }
      catch (e) { return []; }
    },
    save(list) { localStorage.setItem(KEY, JSON.stringify(list)); },
    get(id) { return this.all().find(d => d.id === id) || null; },
    put(doc) {
      const list = this.all();
      const i = list.findIndex(d => d.id === doc.id);
      doc.updatedAt = Date.now();
      if (i < 0) list.unshift(doc); else list[i] = doc;
      this.save(list);
      Sync.pushSoon(doc);
      return doc;
    },
    /* 서버에서 내려온 것을 합칠 때 씁니다. 다시 올려 보내지 않습니다. */
    putLocal(doc) {
      const list = this.all();
      const i = list.findIndex(d => d.id === doc.id);
      if (i < 0) list.unshift(doc); else list[i] = doc;
      this.save(list);
      return doc;
    },
    remove(id) {
      this.save(this.all().filter(d => d.id !== id));
      if (Cloud.configured()) Cloud.remove(id).catch(() => {});
    },
    create() {
      return {
        id: uid(), status: 'draft', createdAt: Date.now(), updatedAt: Date.now(),
        data: { date: today(), mode: '개인 탐구' },
        feedback: {}, rubric: {}, overall: '', fbBy: '', fbAt: 0
      };
    }
  };

  /* ================= 동기화 ================= */
  const Sync = {
    state: 'off',        // off | idle | working | error
    note: '',
    _timer: null,
    _pending: new Map(),

    /* 저장 직후 곧바로 올리지 않고 조금 모아서 보냅니다(타자마다 요청하지 않도록).
       예시 계획서는 올리지 않습니다. 학생마다 열어 볼 때 사본이 쌓여
       선생님 목록이 예시로 뒤덮이기 때문입니다. */
    pushSoon(doc) {
      if (!Cloud.configured() || !doc || doc.sample) return;
      this._pending.set(doc.id, doc);
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.flush(), 1200);
    },

    async flush() {
      if (!Cloud.configured() || !this._pending.size) return;
      const jobs = [...this._pending.values()];
      this._pending.clear();
      this.mark('working');
      try {
        for (const d of jobs) await Cloud.put(d);
        this.mark('idle', '저장됨');
      } catch (e) {
        // 못 보낸 것은 다시 대기열에 넣어 다음 기회에 올립니다.
        jobs.forEach(d => this._pending.set(d.id, d));
        this.mark('error', e.message);
      }
    },

    /* 서버 목록을 내려받아 이 기기 것과 합칩니다. 수정 시각이 늦은 쪽을 남깁니다. */
    async down() {
      if (!Cloud.configured()) return 0;
      this.mark('working');
      try {
        const remote = await Cloud.list();
        const local = Store.all();
        const byId = new Map(local.map(d => [d.id, d]));
        let changed = 0;
        for (const r of remote) {
          const mine = byId.get(r.id);
          if (!mine || (r.updatedAt || 0) > (mine.updatedAt || 0)) {
            Store.putLocal(r); changed++;
          }
        }
        this.mark('idle', changed ? changed + '건 받음' : '최신 상태');
        return changed;
      } catch (e) {
        this.mark('error', e.message);
        return 0;
      }
    },

    mark(s, note) {
      this.state = Cloud.configured() ? s : 'off';
      this.note = note || '';
      const b = $('#syncBadge');
      if (b) paintSync(b);
    }
  };

  function paintSync(b) {
    if (!b) return;
    if (!Cloud.configured()) { b.className = 'sync hidden'; b.textContent = ''; return; }
    const m = {
      working: ['sync working', '⟳ 주고받는 중'],
      error: ['sync error', '⚠ 연결 안 됨'],
      idle: ['sync ok', '☁ ' + (Sync.note || '연결됨')],
      off: ['sync', '☁']
    }[Sync.state] || ['sync ok', '☁'];
    b.className = m[0];
    b.textContent = m[1];
    // 자세한 사정은 툴팁으로만 알립니다. 상단바가 길어지면 화면이 흐트러집니다.
    b.title = (Sync.state === 'error' ? Sync.note + '\n' : '') +
      '학급 코드: ' + Cloud.className() + '\n눌러서 다시 받기';
  }

  /* ================= 상태 ================= */
  let state = { view: 'home', docId: null, sec: 0, teacher: false };
  let doc = null;

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('on'), 2000);
  }

  /* ================= 값 접근 ================= */
  const D = () => doc.data;
  function val(k) { return D()[k]; }
  function set(k, v) { D()[k] = v; Store.put(doc); updateProgress(); }

  function visible(f) { return !f.when || f.when(D()); }

  function isFilled(f) {
    const v = val(f.k);
    switch (f.type) {
      case 'tags': case 'list': case 'check': return Array.isArray(v) && v.filter(x => x === true || (typeof x === 'string' && x.trim())).length > 0;
      case 'table': return Array.isArray(v) && v.some(r => r.some(c => (c || '').trim()));
      case 'steps': return Array.isArray(v) && v.some(s => (s || '').trim());
      case 'qbuilder': return !!(v && v.iv && v.dv);
      case 'gallery': return true;
      default: return !!(v && String(v).trim());
    }
  }

  function secStat(sec) {
    const fs = sec.fields.filter(f => visible(f) && f.type !== 'gallery');
    const done = fs.filter(isFilled).length;
    const reqLeft = fs.filter(f => f.req && !isFilled(f)).length;
    return { done, total: fs.length, reqLeft, ok: reqLeft === 0 && done >= Math.ceil(fs.length * 0.7) };
  }

  function progress() {
    let w = 0, t = 0;
    SECTIONS.forEach(s => {
      s.fields.filter(f => visible(f) && f.type !== 'gallery').forEach(f => {
        const weight = f.req ? 2 : 1;
        t += weight; if (isFilled(f)) w += weight;
      });
    });
    return t ? Math.round(w / t * 100) : 0;
  }

  function updateProgress() {
    if (!doc) return;
    const p = progress();
    const bar = $('#progBar'), pct = $('#progPct');
    if (bar) bar.style.width = p + '%';
    if (pct) pct.textContent = p + '%';
    document.querySelectorAll('.navbtn').forEach((b, i) => {
      const t = b.querySelector('.tick');
      if (t) t.textContent = secStat(SECTIONS[i]).ok ? '✓' : '';
    });
  }

  /* ================= 라우팅 ================= */
  function go(view, opts = {}) {
    Object.assign(state, { view }, opts);
    if (state.docId) doc = Store.get(state.docId);
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'auto' : 'auto' });
    render();
  }

  function render() {
    const v = $('#view');
    v.innerHTML = '';
    $('#topProg').classList.toggle('hidden', state.view !== 'edit');
    $('#btnTeacher').textContent = state.teacher ? '학생 모드' : '교사 모드';
    if (!Cloud.configured() && Sync.state !== 'off') Sync.state = 'off';
    paintSync($('#syncBadge'));

    if (state.view === 'edit' && !doc) state.view = 'home';

    switch (state.view) {
      case 'edit': viewEdit(v); break;
      case 'preview': viewPreview(v); break;
      case 'review': viewReview(v); break;
      default: viewHome(v);
    }
    updateProgress();
  }

  /* ================= 홈 ================= */
  function viewHome(root) {
    const hero = el('div', 'card hero');
    hero.innerHTML =
      '<div class="em">🔬</div>' +
      '<h1>자유탐구 설계소</h1>' +
      '<p>궁금한 것에서 출발해 다섯 단계를 따라가면<br>나만의 자유탐구 계획서가 완성됩니다.</p>' +
      '<div class="cycle">' + CYCLE.map(c =>
        `<div class="cyc"><div class="n">${c.icon} ${c.n}단계</div>` +
        `<div class="t">${esc(c.name)}</div><div class="l">${esc(c.line)}</div></div>`).join('') +
      '</div>';
    root.appendChild(hero);

    const act = el('div', 'card');
    act.innerHTML = '<div class="btnrow"><button class="btn btn-p" id="newDoc">✏️ 새 계획서 시작하기</button>' +
      '<button class="btn btn-g" id="sampleDoc">📘 예시 계획서 보기</button>' +
      '<button class="btn btn-g" id="openFile">📂 파일 불러오기</button>' +
      '<button class="btn btn-g" id="howto">❓ 사용 방법</button>' +
      '<button class="btn btn-g" id="cloudBtn">' +
      (Cloud.configured() ? '☁ 공용 서버 설정' : '☁ 공용 서버 연결') + '</button></div>' +
      '<input type="file" id="fileIn" accept=".json,application/json" class="hidden">';
    root.appendChild(act);
    $('#cloudBtn', act).onclick = showCloudSetup;
    $('#newDoc', act).onclick = () => { doc = Store.put(Store.create()); go('edit', { docId: doc.id, sec: 0 }); };
    $('#openFile', act).onclick = () => $('#fileIn', act).click();
    $('#fileIn', act).onchange = e => importFile(e.target.files[0]);
    $('#howto', act).onclick = showHowto;
    $('#sampleDoc', act).onclick = () => {
      const ex = Store.all().find(d => d.sample);
      if (ex) return go('preview', { docId: ex.id });
      const s = JSON.parse(JSON.stringify(window.__SAMPLE));
      s.id = uid(); s.sample = true;
      Store.put(s);
      toast('선배들이 쓴 예시 계획서입니다. 어떻게 쓰는지 살펴보세요.');
      go('preview', { docId: s.id });
    };

    const list = Store.all();
    const box = el('div', 'card');
    box.innerHTML = `<h2>${state.teacher ? '제출된 계획서' : '내 계획서'}</h2>` +
      (Cloud.configured()
        ? '<div class="sub">학급 <b>' + esc(Cloud.className()) + '</b> 의 공용 서버와 이어져 있습니다. ' +
          '<button class="btn btn-g btn-sm" id="reSync" style="margin-left:6px">↻ 다시 받기</button></div>'
        : '');
    if (Cloud.configured()) {
      // 목록을 열 때마다 서버에서 새로 받아옵니다.
      Sync.down().then(n => { if (n) render(); });
    }
    if (!list.length) {
      box.appendChild(el('div', 'empty', '<span class="em">🌱</span>아직 계획서가 없습니다.<br>위의 <b>새 계획서 시작하기</b>를 눌러 보세요.'));
    } else {
      const dl = el('div', 'doclist');
      list.forEach(d => {
        const s = d.status === 'posted' ? 'posted' : 'draft';
        const hasFb = Object.values(d.feedback || {}).some(x => (x || '').trim()) || (d.overall || '').trim();
        const b = el('button', 'doc');
        b.innerHTML =
          `<span class="badge ${hasFb ? 'fb' : s}">${hasFb ? '피드백 도착' : (s === 'posted' ? '게시됨' : '작성 중')}</span>` +
          '<span class="body">' +
          `<span class="t">${esc(d.data.title || '(제목 없는 계획서)')}</span>` +
          `<span class="m">${esc(d.data.name || '이름 없음')} · ${esc(d.data.date || '')} · ${docProgress(d)}% 작성</span>` +
          '</span><span style="color:var(--mute)">›</span>';
        b.onclick = () => {
          if (state.teacher) go('review', { docId: d.id });
          else go('edit', { docId: d.id, sec: 0 });
        };
        dl.appendChild(b);
      });
      box.appendChild(dl);
    }
    root.appendChild(box);
    const rs = $('#reSync', box);
    if (rs) rs.onclick = async () => {
      rs.disabled = true; rs.textContent = '받는 중…';
      const n = await Sync.down();
      toast(n ? n + '건을 새로 받았습니다.' : '이미 최신 상태입니다.');
      render();
    };

    if (!state.teacher) {
      const tip = el('div', 'card');
      tip.innerHTML = Cloud.configured()
        ? '<h2>📄 제출과 피드백</h2>' +
          '<ol class="steps-guide">' +
          '<li>작성한 내용은 <b>저장하는 즉시 선생님 화면에도 나타납니다.</b> 따로 제출할 것이 없습니다.</li>' +
          '<li>선생님이 피드백을 남기면 이 화면의 계획서에 <b>피드백 도착</b> 표시가 붙습니다.</li>' +
          '<li>바로 보이지 않으면 위쪽 <b>☁</b> 표시를 눌러 다시 받아 보세요.</li>' +
          '<li>완성본을 문서로 남기려면 미리보기에서 <b>계획서(.docx) 내려받기</b>를 누릅니다.</li>' +
          '</ol>'
        : '<h2>📄 계획서를 선생님께 보내는 방법</h2>' +
          '<ol class="steps-guide">' +
          '<li>다섯 단계를 모두 채운 뒤 <b>미리보기</b>로 확인합니다.</li>' +
          '<li><b>계획서(.docx) 내려받기</b>를 누릅니다.</li>' +
          '<li>내려받은 파일을 <b>구글 드라이브</b>에 올리고, 구글 문서로 열어 선생님께 공유합니다.</li>' +
          '<li>선생님은 구글 문서에서 문장을 끌어 <b>댓글</b>로 피드백을 남깁니다.</li>' +
          '<li>앱 안에서 바로 주고받으려면 <b>제출 링크 만들기</b>를 이용해도 됩니다.</li>' +
          '</ol>' +
          '<div class="fhelp" style="margin-top:10px">여러 사람이 한 곳에 모아 보려면 위의 ' +
          '<b>☁ 공용 서버 연결</b>을 이용하세요.</div>';
      root.appendChild(tip);
    }
  }

  function docProgress(d) {
    const saved = doc; doc = d;
    const p = progress(); doc = saved; return p;
  }

  /* ---------- 공용 서버 설정 ---------- */
  function showCloudSetup() {
    const c = Cloud.cfg() || { url: '', key: '', cls: '' };
    const m = modal('☁ 공용 서버 연결',
      '<p>연결하면 학생이 제출한 계획서가 선생님 화면에 <b>자동으로 모입니다</b>. ' +
      '비워 두면 지금처럼 이 기기 안에서만 저장됩니다.</p>' +
      '<ol class="steps-guide">' +
      '<li><b>supabase.com</b> 에서 무료 계정을 만들고 프로젝트를 하나 만듭니다.</li>' +
      '<li>SQL Editor 에 폴더의 <b>supabase-설정.sql</b> 내용을 붙여넣고 RUN 을 누릅니다.</li>' +
      '<li>Project Settings → API 에서 <b>Project URL</b> 과 <b>anon public</b> 키를 복사해 아래에 넣습니다.</li>' +
      '<li>학급 코드를 정해 학생들과 똑같이 씁니다. 이 코드를 모르면 계획서를 볼 수 없습니다.</li>' +
      '</ol>' +
      '<div class="field"><div class="flabel"><span>Project URL</span></div>' +
      `<input type="text" id="cUrl" placeholder="https://xxxxxxxx.supabase.co" value="${esc(c.url)}"></div>` +
      '<div class="field"><div class="flabel"><span>anon public 키</span></div>' +
      '<div class="fhelp">service_role 키가 아닙니다. 이 키는 공개되어도 되는 키입니다.</div>' +
      `<textarea id="cKey" rows="3" placeholder="eyJhbGciOi...">${esc(c.key)}</textarea></div>` +
      '<div class="field"><div class="flabel"><span>학급 코드</span></div>' +
      '<div class="fhelp">추측하기 어렵게 정하세요. 예) bidu-2026-science-7f3a</div>' +
      `<input type="text" id="cCls" placeholder="bidu-2026-science-7f3a" value="${esc(c.cls)}"></div>` +
      '<div id="cMsg" class="fhelp" style="min-height:20px"></div>' +
      '<div class="btnrow" style="margin-top:6px">' +
      '<button class="btn btn-g btn-sm" id="cTest">연결 확인</button>' +
      '<button class="btn btn-p btn-sm" id="cSave">저장</button>' +
      (Cloud.configured() ? '<button class="btn btn-g btn-sm" id="cInvite">🔗 학생 초대 링크</button>' : '') +
      (Cloud.configured() ? '<button class="btn btn-g btn-sm" id="cOff">연결 끊기</button>' : '') +
      '</div>');

    const msg = $('#cMsg', m);
    const read = () => ({
      url: $('#cUrl', m).value, key: $('#cKey', m).value, cls: $('#cCls', m).value
    });
    const show = (t, ok) => {
      msg.textContent = t;
      msg.style.color = ok === true ? 'var(--ok)' : ok === false ? 'var(--no)' : 'var(--sub)';
    };

    $('#cTest', m).onclick = async () => {
      const btn = $('#cTest', m);
      const v = read();
      if (!v.url || !v.key || !v.cls) return show('세 칸을 모두 채워 주세요.', false);
      if (!/^https?:\/\//.test(v.url)) return show('주소는 https:// 로 시작해야 합니다.', false);
      btn.disabled = true;
      show('확인하는 중…');
      try {
        // 저장된 설정은 그대로 두고 입력값만으로 시험합니다.
        await Cloud.ping(Cloud.clean(v));
        show('연결에 성공했습니다. 저장을 누르세요.', true);
      } catch (e) {
        show('연결하지 못했습니다: ' + e.message, false);
      } finally {
        btn.disabled = false;
      }
    };

    $('#cSave', m).onclick = async () => {
      const v = read();
      if (!v.url || !v.key || !v.cls) return show('세 칸을 모두 채워 주세요.', false);
      Cloud.setCfg(v);
      show('저장했습니다. 계획서를 주고받는 중…');
      // 이 기기에 있던 계획서를 서버로 올리고, 서버에 있던 것을 받아옵니다.
      Store.all().filter(d => !d.sample).forEach(d => Sync.pushSoon(d));
      await Sync.flush();
      await Sync.down();
      m.remove();
      toast('공용 서버에 연결했습니다.');
      go('home');
    };

    const inv = $('#cInvite', m);
    if (inv) inv.onclick = () => {
      const url = location.origin + location.pathname + '#c=' + Cloud.packCfg(Cloud.cfg());
      m.remove();
      const im = modal('🔗 학생 초대 링크',
        '<p>학생이 이 주소를 한 번 열면 공용 서버 설정이 끝납니다. ' +
        '주소·키·학급 코드를 따로 불러 줄 필요가 없습니다.</p>' +
        '<div class="fhelp" style="color:var(--warn)">이 링크를 받은 사람은 우리 학급 계획서를 ' +
        '읽고 고칠 수 있습니다. 학급 안에서만 나눠 주세요.</div>' +
        `<div class="linkbox"><input type="text" id="ivk" readonly value="${esc(url)}">` +
        '<button class="btn btn-p btn-sm" id="ivkCp">복사</button></div>');
      const inp = $('#ivk', im);
      $('#ivkCp', im).onclick = async () => {
        inp.select();
        try { await navigator.clipboard.writeText(url); } catch (e) { document.execCommand('copy'); }
        toast('복사했습니다.');
      };
    };

    const off = $('#cOff', m);
    if (off) off.onclick = () => {
      Cloud.setCfg(null);
      Sync.mark('off');
      m.remove();
      toast('연결을 끊었습니다. 이 기기 안에서만 저장됩니다.');
      go('home');
    };
  }

  function showHowto() {
    modal('사용 방법',
      '<ol class="steps-guide">' +
      '<li><b>1단계 주제 탐색</b> — 궁금했던 순간을 3가지 이상 적고, 주제 예시를 참고해 후보를 좁힙니다.</li>' +
      '<li><b>2단계 문제 설정</b> — 먼저 조사한 뒤, 문장 만들기 도구로 탐구 문제를 진술하고 가설과 변인을 정합니다.</li>' +
      '<li><b>3단계 방법 선택</b> — 준비물·순서·측정 계획·안전 수칙을 표로 정리합니다.</li>' +
      '<li><b>4단계 활동 수행</b> — 주차별 일정, 역할, 어려움에 대한 대비책을 세웁니다.</li>' +
      '<li><b>5단계 결과 정리</b> — 자료 정리 방법과 발표 형태, 이어질 탐구를 적습니다.</li>' +
      '<li>작성 내용은 이 기기에 <b>자동 저장</b>됩니다.</li>' +
      '</ol>');
  }

  /* ================= 작성 화면 ================= */
  function viewEdit(root) {
    const wrap = el('div', 'layout');
    const nav = el('div', 'nav');
    SECTIONS.forEach((s, i) => {
      const b = el('button', 'navbtn' + (i === state.sec ? ' on' : ''));
      b.innerHTML = `<span class="ic">${s.icon}</span><span>${esc(s.short)}</span><span class="tick"></span>`;
      b.onclick = () => { state.sec = i; render(); };
      nav.appendChild(b);
    });
    wrap.appendChild(nav);

    const main = el('div');
    const sec = SECTIONS[state.sec];
    const card = el('div', 'card');
    card.innerHTML = `<h2>${sec.icon} ${esc(sec.title)}</h2><div class="sub">${esc(sec.sub)}</div>` +
      (sec.quote ? `<div class="quote">${esc(sec.quote)}</div>` : '');

    sec.fields.forEach(f => { if (visible(f)) card.appendChild(renderField(f)); });

    if (COACH[sec.id]) {
      const c = el('div', 'coach');
      c.innerHTML = '<h4>💡 생각 도우미</h4><ul>' +
        COACH[sec.id].map(x => `<li>${esc(x)}</li>`).join('') + '</ul>';
      card.appendChild(c);
    }

    if (doc.feedback && (doc.feedback[sec.id] || '').trim()) {
      const fb = el('div', 'fbbox');
      fb.innerHTML = `<div class="h">✍️ 지도교사 피드백</div><div class="b">${esc(doc.feedback[sec.id])}</div>`;
      card.appendChild(fb);
    }

    const nrow = el('div', 'navrow');
    const prev = el('button', 'btn btn-g', '← 이전');
    prev.disabled = state.sec === 0;
    prev.onclick = () => { state.sec--; render(); };
    nrow.appendChild(prev);
    if (state.sec < SECTIONS.length - 1) {
      const nx = el('button', 'btn btn-p', '다음 →');
      nx.onclick = () => { state.sec++; render(); };
      nrow.appendChild(nx);
    } else {
      const nx = el('button', 'btn btn-p', '📄 미리보기 · 계획서 만들기');
      nx.onclick = () => go('preview');
      nrow.appendChild(nx);
    }
    card.appendChild(nrow);
    main.appendChild(card);
    wrap.appendChild(main);
    root.appendChild(wrap);
  }

  /* ---------- 필드 렌더러 ---------- */
  function renderField(f) {
    const box = el('div', 'field');
    box.innerHTML = `<div class="flabel"><span>${esc(f.label)}</span>` +
      (f.req ? '<span class="req">필수</span>' : '') + '</div>' +
      (f.help ? `<div class="fhelp">${esc(f.help)}</div>` : '');
    const body = el('div');
    box.appendChild(body);
    ({
      text: fText, date: fDate, radio: fRadio, textarea: fArea, tags: fTags,
      list: fList, table: fTable, steps: fSteps, check: fCheck,
      qbuilder: fQB, gallery: fGallery
    }[f.type] || fText)(body, f);
    return box;
  }

  function fText(box, f) {
    const i = el('input'); i.type = 'text'; i.value = val(f.k) || ''; i.placeholder = f.ph || '';
    i.oninput = () => set(f.k, i.value);
    box.appendChild(i);
  }
  function fDate(box, f) {
    const i = el('input'); i.type = 'date'; i.value = val(f.k) || today();
    i.onchange = () => set(f.k, i.value);
    box.appendChild(i);
  }
  function fRadio(box, f) {
    if (!val(f.k) && f.def) D()[f.k] = f.def;
    const c = el('div', 'chips');
    f.opts.forEach(o => {
      const b = el('button', 'chip' + (val(f.k) === o ? ' on' : ''), esc(o));
      b.onclick = () => { set(f.k, o); render(); };
      c.appendChild(b);
    });
    box.appendChild(c);
  }
  function fArea(box, f) {
    const t = el('textarea'); t.rows = f.rows || 3; t.value = val(f.k) || ''; t.placeholder = f.ph || '';
    const cnt = el('div', 'count');
    const upd = () => {
      const n = t.value.trim().length;
      cnt.textContent = n + '자';
      cnt.classList.toggle('thin', n > 0 && n < 20);
      if (n > 0 && n < 20) cnt.textContent = n + '자 · 조금 더 자세히 적어 보세요';
    };
    t.oninput = () => { set(f.k, t.value); upd(); };
    upd();
    box.appendChild(t); box.appendChild(cnt);
  }
  function fTags(box, f) {
    const cur = () => val(f.k) || [];
    const c = el('div', 'chips');
    f.opts.forEach(o => {
      const b = el('button', 'chip' + (cur().includes(o) ? ' on' : ''), esc(o));
      b.onclick = () => {
        const s = new Set(cur());
        s.has(o) ? s.delete(o) : s.add(o);
        set(f.k, [...s]);
        b.classList.toggle('on');
      };
      c.appendChild(b);
    });
    box.appendChild(c);
  }

  function fList(box, f) {
    const min = f.min || 1;
    let arr = val(f.k);
    if (!Array.isArray(arr) || !arr.length) arr = new Array(min).fill('');
    D()[f.k] = arr;
    const wrap = el('div');
    const draw = () => {
      wrap.innerHTML = '';
      arr.forEach((v, i) => {
        const r = el('div', 'rowitem');
        r.appendChild(el('span', 'no', String(i + 1)));
        const inp = el('input'); inp.type = 'text'; inp.value = v; inp.placeholder = i === 0 ? (f.ph || '') : '';
        inp.oninput = () => { arr[i] = inp.value; set(f.k, arr); };
        r.appendChild(inp);
        const del = el('button', 'iconbtn', '✕');
        del.title = '삭제';
        del.onclick = () => { arr.splice(i, 1); if (!arr.length) arr.push(''); set(f.k, arr); draw(); };
        r.appendChild(del);
        wrap.appendChild(r);
      });
      const add = el('button', 'addbtn', '+ 줄 추가');
      add.onclick = () => { arr.push(''); set(f.k, arr); draw(); };
      wrap.appendChild(add);
    };
    draw(); box.appendChild(wrap);
  }

  function fSteps(box, f) {
    const min = f.min || 1;
    let arr = val(f.k);
    if (!Array.isArray(arr) || !arr.length) arr = new Array(min).fill('');
    D()[f.k] = arr;
    const wrap = el('div');
    const draw = () => {
      wrap.innerHTML = '';
      arr.forEach((v, i) => {
        const r = el('div', 'rowitem');
        r.appendChild(el('span', 'no', String(i + 1)));
        const t = el('textarea'); t.rows = 2; t.value = v; t.placeholder = i === 0 ? (f.ph || '') : '';
        t.oninput = () => { arr[i] = t.value; set(f.k, arr); };
        r.appendChild(t);
        const col = el('div');
        col.style.cssText = 'display:flex;flex-direction:column;gap:3px';
        const up = el('button', 'iconbtn mv', '↑'); up.title = '위로';
        up.onclick = () => { if (i) { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; set(f.k, arr); draw(); } };
        const del = el('button', 'iconbtn', '✕'); del.title = '삭제';
        del.onclick = () => { arr.splice(i, 1); if (!arr.length) arr.push(''); set(f.k, arr); draw(); };
        col.appendChild(up); col.appendChild(del);
        r.appendChild(col);
        wrap.appendChild(r);
      });
      const add = el('button', 'addbtn', '+ 순서 추가');
      add.onclick = () => { arr.push(''); set(f.k, arr); draw(); };
      wrap.appendChild(add);
    };
    draw(); box.appendChild(wrap);
  }

  function fTable(box, f) {
    const nc = f.cols.length, min = f.min || 2;
    let rows = val(f.k);
    if (!Array.isArray(rows) || !rows.length) rows = Array.from({ length: min }, () => new Array(nc).fill(''));
    rows.forEach(r => { while (r.length < nc) r.push(''); });
    D()[f.k] = rows;

    const wrap = el('div');
    const draw = () => {
      wrap.innerHTML = '';
      const tw = el('div', 'tblwrap');
      const tb = el('table', 'grid');
      tb.innerHTML = '<thead><tr>' + f.cols.map(c => `<th>${esc(c)}</th>`).join('') + '<th></th></tr></thead>';
      const tbody = el('tbody');
      rows.forEach((r, ri) => {
        const tr = el('tr');
        r.forEach((cv, ci) => {
          const td = el('td');
          const long = (f.cols[ci] || '').length > 6 || nc <= 2;
          const inp = long ? el('textarea') : el('input');
          if (long) inp.rows = 2; else inp.type = 'text';
          inp.value = cv;
          if (ri === 0 && f.ph && f.ph[ci]) inp.placeholder = f.ph[ci];
          inp.oninput = () => { rows[ri][ci] = inp.value; set(f.k, rows); };
          td.appendChild(inp); tr.appendChild(td);
        });
        const td = el('td', 'act');
        const del = el('button', 'iconbtn', '✕'); del.title = '행 삭제';
        del.onclick = () => {
          rows.splice(ri, 1);
          if (!rows.length) rows.push(new Array(nc).fill(''));
          set(f.k, rows); draw();
        };
        td.appendChild(del); tr.appendChild(td);
        tbody.appendChild(tr);
      });
      tb.appendChild(tbody); tw.appendChild(tb); wrap.appendChild(tw);
      const add = el('button', 'addbtn', '+ 행 추가');
      add.style.marginTop = '8px';
      add.onclick = () => { rows.push(new Array(nc).fill('')); set(f.k, rows); draw(); };
      wrap.appendChild(add);
    };
    draw(); box.appendChild(wrap);
  }

  function fCheck(box, f) {
    let arr = val(f.k);
    if (!Array.isArray(arr)) arr = new Array(f.items.length).fill(false);
    D()[f.k] = arr;
    const wrap = el('div', 'checks');
    const sig = el('div', 'signal');
    const upd = () => {
      const n = arr.filter(Boolean).length, t = f.items.length;
      sig.className = 'signal ' + (n >= t - 1 ? 'g' : n >= Math.ceil(t * 0.6) ? 'y' : 'r');
      sig.textContent = n >= t - 1
        ? `🟢 ${n}/${t} — 아주 좋은 주제입니다. 이대로 진행해 보세요!`
        : n >= Math.ceil(t * 0.6)
          ? `🟡 ${n}/${t} — 할 수 있지만, 체크하지 못한 항목을 어떻게 해결할지 생각해 봅시다.`
          : `🔴 ${n}/${t} — 지금 그대로는 어려울 수 있어요. 주제를 조금 좁히거나 방법을 바꿔 볼까요?`;
    };
    f.items.forEach((it, i) => {
      const b = el('button', 'checkitem' + (arr[i] ? ' on' : ''));
      b.innerHTML = '<span class="box">✓</span><span>' + esc(it) + '</span>';
      b.onclick = () => { arr[i] = !arr[i]; set(f.k, arr); b.classList.toggle('on', arr[i]); upd(); };
      wrap.appendChild(b);
    });
    upd();
    box.appendChild(wrap); box.appendChild(sig);
  }

  function fQB(box, f) {
    const v = val(f.k) || { subject: '', iv: '', dv: '' };
    D()[f.k] = v;
    const wrap = el('div', 'qb');
    wrap.innerHTML =
      '<div class="grid3">' +
      '<div><label>대상 · 상황</label><input type="text" id="qbS" placeholder="예) 무순 씨앗"></div>' +
      '<div><label>내가 바꿀 것 (조작변인)</label><input type="text" id="qbI" placeholder="예) 커피 찌꺼기를 섞은 비율"></div>' +
      '<div><label>달라지는지 볼 것 (종속변인)</label><input type="text" id="qbD" placeholder="예) 2주 뒤 싹의 키"></div>' +
      '</div><div class="prev" id="qbP"></div>' +
      '<div class="use"><button class="btn btn-g btn-sm" id="qbUse">이 문장을 탐구 문제로 쓰기</button></div>';
    const S = $('#qbS', wrap), I = $('#qbI', wrap), Dd = $('#qbD', wrap), P = $('#qbP', wrap);
    S.value = v.subject; I.value = v.iv; Dd.value = v.dv;
    const sentence = () => {
      const s = v.subject || '(대상)', i = v.iv || '(바꿀 것)', d = v.dv || '(볼 것)';
      return `${s}에서 ${i}${josa(i, '을', '를')} 다르게 하면, ` +
        `${d}${josa(d, '은', '는')} 어떻게 달라질까?`;
    };
    const upd = () => {
      const done = v.subject && v.iv && v.dv;
      P.innerHTML = done ? esc(sentence()) : `<span class="ph">${esc(sentence())}</span>`;
    };
    [[S, 'subject'], [I, 'iv'], [Dd, 'dv']].forEach(([n, k]) => {
      n.oninput = () => { v[k] = n.value; set(f.k, v); upd(); };
    });
    $('#qbUse', wrap).onclick = () => {
      if (!(v.subject && v.iv && v.dv)) return toast('세 칸을 모두 채워 주세요.');
      D().question = sentence(); Store.put(doc);
      toast('탐구 문제 칸에 옮겨 적었습니다.');
      render();
    };
    upd();
    box.appendChild(wrap);
  }

  function fGallery(box, f) {
    const groups = [...new Set(TOPIC_BANK.map(t => t.g))];
    let filter = '전체';
    const fw = el('div', 'galfilter');
    const gw = el('div', 'gal');
    const draw = () => {
      gw.innerHTML = '';
      TOPIC_BANK.filter(t => filter === '전체' || t.g === filter).forEach(t => {
        const b = el('button', 'galcard');
        b.innerHTML = `<div class="g">${esc(t.g)}</div><div class="t">${esc(t.t)}</div><div class="q">${esc(t.q)}</div>`;
        b.onclick = () => pickTopic(t);
        gw.appendChild(b);
      });
    };
    ['전체'].concat(groups).forEach(g => {
      const b = el('button', 'chip' + (g === '전체' ? ' on' : ''), esc(g));
      b.onclick = () => {
        filter = g;
        fw.querySelectorAll('.chip').forEach(x => x.classList.remove('on'));
        b.classList.add('on'); draw();
      };
      fw.appendChild(b);
    });
    draw();
    box.appendChild(fw); box.appendChild(gw);
  }

  function pickTopic(t) {
    const rows = D().cands || [];
    let r = rows.find(x => !(x[0] || '').trim());
    if (!r) { r = ['', '', '']; rows.push(r); }
    r[0] = t.t; r[1] = r[1] || t.q;
    D().cands = rows;
    D().gallery = [...new Set((D().gallery || []).concat(t.t))];
    Store.put(doc);
    toast('“' + t.t + '”' + josa(t.t, '을', '를') + ' 후보로 담았습니다.');
    render();
  }

  /* ================= 직렬화 (미리보기 · docx 공용) ================= */
  function serialize(d) {
    const data = d.data || {};
    const out = [];
    SECTIONS.forEach(sec => {
      if (sec.id === 'info') return;
      const items = [];
      sec.fields.forEach(f => {
        if (f.type === 'gallery') return;
        if (f.when && !f.when(data)) return;
        const v = data[f.k];
        let item = null;
        switch (f.type) {
          case 'tags': {
            const a = (v || []).filter(Boolean);
            if (a.length) item = { kind: 'text', label: f.label, text: a.join(', ') };
            break;
          }
          case 'list': {
            const a = (v || []).filter(x => (x || '').trim());
            if (a.length) item = { kind: 'list', label: f.label, list: a };
            break;
          }
          case 'steps': {
            const a = (v || []).filter(x => (x || '').trim());
            if (a.length) item = { kind: 'steps', label: f.label, list: a };
            break;
          }
          case 'table': {
            const rows = (v || []).filter(r => r.some(c => (c || '').trim()));
            if (rows.length) item = { kind: 'table', label: f.label, cols: f.cols, rows };
            break;
          }
          case 'check': {
            const a = f.items.filter((_, i) => (v || [])[i]);
            if (a.length) item = { kind: 'list', label: f.label + ` (${a.length}/${f.items.length} 확인)`, list: a };
            break;
          }
          case 'qbuilder': break;
          default:
            if ((v || '').trim()) item = { kind: 'text', label: f.label, text: v.trim() };
        }
        if (item) items.push(item);
      });
      const fb = ((d.feedback || {})[sec.id] || '').trim();
      out.push({ id: sec.id, icon: sec.icon, title: sec.title, items, feedback: fb });
    });
    return out;
  }

  /* ================= 미리보기 ================= */
  function viewPreview(root) {
    const d = doc, data = d.data;
    const bar = el('div', 'card');
    bar.innerHTML = '<div class="btnrow">' +
      '<button class="btn btn-g btn-sm" id="back">← 계속 작성하기</button>' +
      '<div class="spacer" style="flex:1"></div>' +
      '<button class="btn btn-g btn-sm" id="lnk">🔗 제출 링크 만들기</button>' +
      '<button class="btn btn-g btn-sm" id="exp">💾 파일로 저장</button>' +
      '<button class="btn btn-p btn-sm" id="dl">📄 계획서(.docx) 내려받기</button>' +
      '</div>';
    root.appendChild(bar);
    $('#back', bar).onclick = () => go('edit');
    $('#dl', bar).onclick = downloadDocx;
    $('#exp', bar).onclick = exportFile;
    $('#lnk', bar).onclick = makeLink;

    const miss = [];
    SECTIONS.forEach(s => s.fields.forEach(f => {
      if (f.req && visible(f) && !isFilled(f)) miss.push(`${s.short} — ${f.label}`);
    }));
    if (miss.length) {
      const w = el('div', 'card');
      w.innerHTML = '<div class="signal y">⚠️ 아직 비어 있는 필수 항목이 ' + miss.length + '개 있습니다.<br>' +
        '<span style="font-weight:600;font-size:13.5px">' + miss.map(esc).join(' · ') + '</span></div>';
      root.appendChild(w);
    }

    const p = el('div', 'paper');
    let h = `<h1>${esc(data.title || '자유탐구 계획서')}</h1>` +
      `<div class="pmeta">${esc(data.grade || '')} ${esc(data.name || '')}` +
      (data.mode === '모둠 탐구' && data.team ? ` · ${esc(data.team)}` : '') +
      ` · 지도교사 ${esc(data.teacher || '―')} · ${esc(data.date || '')}</div>`;

    serialize(d).forEach(sec => {
      h += `<h2>${sec.icon} ${esc(sec.title)}</h2>`;
      if (!sec.items.length) h += '<div class="val none">아직 작성하지 않았습니다.</div>';
      sec.items.forEach(it => {
        h += `<h3>${esc(it.label)}</h3>`;
        if (it.kind === 'text') h += `<div class="val">${esc(it.text)}</div>`;
        else if (it.kind === 'list') h += '<ul class="val">' + it.list.map(x => `<li>${esc(x)}</li>`).join('') + '</ul>';
        else if (it.kind === 'steps') h += '<ol class="val">' + it.list.map(x => `<li>${esc(x)}</li>`).join('') + '</ol>';
        else if (it.kind === 'table') {
          h += '<table><thead><tr>' + it.cols.map(c => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>' +
            it.rows.map(r => '<tr>' + r.map(c => `<td>${esc(c)}</td>`).join('') + '</tr>').join('') +
            '</tbody></table>';
        }
      });
      if (sec.feedback) h += `<div class="fbbox"><div class="h">✍️ 지도교사 피드백</div><div class="b">${esc(sec.feedback)}</div></div>`;
    });

    if ((d.overall || '').trim() || Object.keys(d.rubric || {}).length) {
      h += '<h2>✍️ 지도교사 총평</h2>';
      const rr = RUBRIC.filter(r => d.rubric[r.k]);
      if (rr.length) {
        h += '<table><tbody>' + rr.map(r =>
          `<tr><th style="width:45%">${esc(r.label)}</th><td>${esc(d.rubric[r.k])}</td></tr>`).join('') + '</tbody></table>';
      }
      if ((d.overall || '').trim()) h += `<div class="val" style="margin-top:8px">${esc(d.overall)}</div>`;
    }

    p.innerHTML = h;
    root.appendChild(p);

    const help = el('div', 'card');
    help.innerHTML = '<h2>📤 구글 드라이브에 게시하기</h2>' +
      '<ol class="steps-guide">' +
      '<li><b>계획서(.docx) 내려받기</b>를 누릅니다.</li>' +
      '<li>구글 드라이브에서 <b>새로 만들기 → 파일 업로드</b>로 올립니다.</li>' +
      '<li>올린 파일을 두 번 눌러 <b>구글 문서로 열기</b>를 선택합니다.</li>' +
      '<li>오른쪽 위 <b>공유</b>에서 선생님 계정을 <b>댓글 작성자</b>로 추가합니다.</li>' +
      '<li>선생님은 문장을 끌어 선택한 뒤 <b>댓글(Ctrl+Alt+M)</b>로 피드백을 남깁니다.</li>' +
      '</ol>';
    root.appendChild(help);
  }

  /* ================= docx 생성 ================= */
  function docxBlocks(d) {
    const data = d.data;
    const B = [];
    B.push({ t: 'h1', text: data.title || '자유탐구 계획서', align: 'center' });
    B.push({
      t: 'p', text:
        [data.grade, data.name, data.mode === '모둠 탐구' ? data.team : '',
         data.teacher ? '지도교사 ' + data.teacher : '', data.date]
          .filter(x => (x || '').trim()).join('   |   '),
      align: 'center'
    });
    B.push({ t: 'rule' });
    B.push({
      t: 'note',
      text: '이 계획서는 「2024 영재교육원 초등과학 교수학습자료집(지도교사 박가람)」의 자유탐구 5단계' +
        '(주제 탐색 → 문제 설정 → 방법 선택 → 활동 수행 → 결과 정리)에 따라 작성되었습니다.'
    });

    serialize(d).forEach(sec => {
      B.push({ t: 'h2', text: sec.icon + ' ' + sec.title });
      if (!sec.items.length) B.push({ t: 'p', text: '(작성하지 않음)' });
      sec.items.forEach(it => {
        B.push({ t: 'h3', text: it.label });
        if (it.kind === 'text') B.push({ t: 'p', text: it.text });
        else if (it.kind === 'list') it.list.forEach(x => B.push({ t: 'p', text: '· ' + x }));
        else if (it.kind === 'steps') it.list.forEach((x, i) => B.push({ t: 'p', text: (i + 1) + ') ' + x }));
        else if (it.kind === 'table') B.push({ t: 'table', rows: [it.cols].concat(it.rows) });
      });
      B.push({ t: 'table', rows: [['✍️ ' + sec.title.replace(/^\d단계 · /, '') + ' — 지도교사 피드백'], [sec.feedback || ' ']] });
    });

    B.push({ t: 'h2', text: '✍️ 지도교사 종합 의견' });
    const rrows = [['평가 항목', '평가']].concat(RUBRIC.map(r => [r.label, d.rubric[r.k] || '']));
    B.push({ t: 'table', rows: rrows, widths: [5600, 3760] });
    B.push({ t: 'h3', text: '총평' });
    B.push({ t: 'table', rows: [[d.overall || ' ']] });
    B.push({ t: 'space', h: 200 });
    B.push({ t: 'quote', text: '구글 문서로 열면 문장을 선택해 댓글(Ctrl+Alt+M)로 피드백을 남길 수 있습니다.' });
    return B;
  }

  async function downloadDocx() {
    try {
      const blob = await DocxBuilder.build(docxBlocks(doc), {
        title: doc.data.title || '자유탐구 계획서',
        author: doc.data.name || ''
      });
      const safe = (doc.data.title || '자유탐구계획서').replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
      const who = (doc.data.name || '').replace(/[\\/:*?"<>|]/g, '');
      DocxBuilder.save(blob, `자유탐구계획서_${who ? who + '_' : ''}${safe}.docx`);
      if (doc.status !== 'posted') { doc.status = 'posted'; Store.put(doc); }
      toast('계획서를 내려받았습니다. 구글 드라이브에 올려 보세요.');
    } catch (e) {
      console.error(e);
      toast('파일을 만드는 중 문제가 생겼습니다: ' + e.message);
    }
  }

  /* ================= 파일 · 링크로 주고받기 ================= */
  function exportFile() {
    const blob = new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' });
    const nm = `자유탐구_${(doc.data.name || '학생')}_${doc.data.date || today()}.json`;
    DocxBuilder.save(blob, nm);
    toast('파일로 저장했습니다. 이 파일을 선생님께 보내세요.');
  }

  function importFile(file) {
    if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const d = JSON.parse(r.result);
        if (!d || !d.data) throw new Error('형식이 올바르지 않습니다');
        d.id = uid();
        Store.put(d);
        toast('계획서를 불러왔습니다.');
        render();
      } catch (e) { toast('불러오지 못했습니다: ' + e.message); }
    };
    r.readAsText(file);
  }

  async function encode(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let out = bytes;
    if (typeof CompressionStream === 'function') {
      const cs = new CompressionStream('deflate-raw');
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
      out = new Uint8Array(buf);
    }
    let s = '';
    out.forEach(b => { s += String.fromCharCode(b); });
    return (out === bytes ? 'r' : 'z') + btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function decode(str) {
    const flag = str[0];
    const b64 = str.slice(1).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    if (flag === 'z') {
      const ds = new DecompressionStream('deflate-raw');
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer();
      return JSON.parse(new TextDecoder().decode(buf));
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async function makeLink() {
    try {
      const payload = await encode(doc);
      const url = location.origin + location.pathname + '#s=' + payload;
      if (url.length > 30000) {
        return modal('링크가 너무 깁니다',
          '<p>내용이 많아 링크로 담기 어렵습니다. 대신 <b>파일로 저장</b>을 눌러 .json 파일을 선생님께 보내 주세요.</p>');
      }
      doc.status = 'posted'; Store.put(doc);
      modal('제출 링크', '<p>아래 주소를 복사해 선생님께 보내세요. 선생님이 열면 계획서 전체가 그대로 보이고, 단계별로 피드백을 남길 수 있습니다.</p>' +
        `<div class="linkbox"><input type="text" id="lk" readonly value="${esc(url)}">` +
        '<button class="btn btn-p btn-sm" id="cp">복사</button></div>');
      const inp = $('#lk');
      $('#cp').onclick = async () => {
        inp.select();
        try { await navigator.clipboard.writeText(url); } catch (e) { document.execCommand('copy'); }
        toast('복사했습니다.');
      };
    } catch (e) { toast('링크를 만들지 못했습니다: ' + e.message); }
  }

  /* ================= 교사 검토 화면 ================= */
  function viewReview(root) {
    const d = doc;
    const head = el('div', 'card');
    head.innerHTML =
      '<div class="tmark">✍️ <b>교사 모드</b> — 단계마다 피드백을 남기고 저장하면 학생 화면과 계획서(.docx)에 함께 표시됩니다.</div>' +
      `<h2>${esc(d.data.title || '(제목 없는 계획서)')}</h2>` +
      `<div class="sub">${esc(d.data.name || '')} ${esc(d.data.grade || '')}` +
      (d.data.mode === '모둠 탐구' && d.data.team ? ' · ' + esc(d.data.team) : '') +
      ` · ${esc(d.data.date || '')}</div>` +
      '<div class="btnrow" style="margin-top:14px">' +
      '<button class="btn btn-g btn-sm" id="back">← 목록</button>' +
      '<button class="btn btn-g btn-sm" id="prev">👁 학생이 보는 화면</button>' +
      '<button class="btn btn-p btn-sm" id="dl">📄 피드백 포함 .docx 내려받기</button>' +
      '</div>';
    root.appendChild(head);
    $('#back', head).onclick = () => go('home');
    $('#prev', head).onclick = () => go('preview');
    $('#dl', head).onclick = downloadDocx;

    serialize(d).forEach(sec => {
      const c = el('div', 'card');
      let h = `<h2>${sec.icon} ${esc(sec.title)}</h2>`;
      if (!sec.items.length) h += '<div class="empty" style="padding:18px">아직 작성하지 않은 단계입니다.</div>';
      sec.items.forEach(it => {
        h += `<h3 style="font-size:13.5px;color:#3d5852;margin:14px 0 3px">${esc(it.label)}</h3>`;
        if (it.kind === 'text') h += `<div class="val" style="white-space:pre-wrap;font-size:14.5px">${esc(it.text)}</div>`;
        else if (it.kind === 'list') h += '<ul style="margin:2px 0;padding-left:20px;font-size:14.5px">' + it.list.map(x => `<li>${esc(x)}</li>`).join('') + '</ul>';
        else if (it.kind === 'steps') h += '<ol style="margin:2px 0;padding-left:20px;font-size:14.5px">' + it.list.map(x => `<li>${esc(x)}</li>`).join('') + '</ol>';
        else if (it.kind === 'table') {
          h += '<div class="tblwrap" style="margin-top:5px"><table class="grid"><thead><tr>' +
            it.cols.map(x => `<th>${esc(x)}</th>`).join('') + '</tr></thead><tbody>' +
            it.rows.map(r => '<tr>' + r.map(x => `<td style="padding:8px 10px;font-size:14px">${esc(x)}</td>`).join('') + '</tr>').join('') +
            '</tbody></table></div>';
        }
      });
      c.innerHTML = h;

      const fb = el('div', 'field');
      fb.innerHTML = '<div class="flabel"><span>✍️ 이 단계에 대한 피드백</span></div>';
      const qw = el('div', 'quickwrap');
      (QUICK[sec.id] || []).concat(QUICK.all).forEach(q => {
        const b = el('button', 'quick', esc(q));
        b.onclick = () => {
          const cur = ta.value.trim();
          ta.value = cur ? cur + '\n' + q : q;
          d.feedback[sec.id] = ta.value; Store.put(d);
        };
        qw.appendChild(b);
      });
      const ta = el('textarea');
      ta.rows = 3; ta.value = (d.feedback || {})[sec.id] || '';
      ta.placeholder = '학생이 다음에 무엇을 하면 좋을지 한두 문장으로 적어 주세요.';
      ta.oninput = () => { d.feedback[sec.id] = ta.value; Store.put(d); };
      fb.appendChild(qw); fb.appendChild(ta);
      c.appendChild(fb);
      root.appendChild(c);
    });

    const fin = el('div', 'card');
    fin.innerHTML = '<h2>✍️ 종합 평가</h2>';
    RUBRIC.forEach(r => {
      const row = el('div', 'rub');
      row.innerHTML = `<span class="rl">${esc(r.label)}</span>`;
      const ch = el('div', 'chips');
      RUBRIC_LV.forEach(lv => {
        const b = el('button', 'chip' + (d.rubric[r.k] === lv ? ' on' : ''), esc(lv));
        b.onclick = () => {
          d.rubric[r.k] = d.rubric[r.k] === lv ? '' : lv;
          Store.put(d);
          ch.querySelectorAll('.chip').forEach(x => x.classList.remove('on'));
          if (d.rubric[r.k]) b.classList.add('on');
        };
        ch.appendChild(b);
      });
      row.appendChild(ch); fin.appendChild(row);
    });
    const ov = el('div', 'field');
    ov.innerHTML = '<div class="flabel"><span>총평</span></div>';
    const ota = el('textarea');
    ota.rows = 4; ota.value = d.overall || '';
    ota.placeholder = '잘한 점 한 가지와 다음에 보완할 점 한 가지를 적어 주면 학생에게 큰 도움이 됩니다.';
    ota.oninput = () => { d.overall = ota.value; Store.put(d); };
    ov.appendChild(ota); fin.appendChild(ov);

    const save = el('button', 'btn btn-p btn-wide', '피드백 저장하고 목록으로');
    save.style.marginTop = '14px';
    save.onclick = () => { d.fbAt = Date.now(); Store.put(d); toast('피드백을 저장했습니다.'); go('home'); };
    fin.appendChild(save);
    root.appendChild(fin);
  }

  /* ================= 모달 ================= */
  function modal(title, html) {
    const m = el('div', 'modal');
    m.innerHTML = `<div class="box"><h3>${esc(title)}</h3>${html}` +
      '<button class="btn btn-g btn-wide" style="margin-top:16px" id="mc">닫기</button></div>';
    m.onclick = e => { if (e.target === m) m.remove(); };
    document.body.appendChild(m);
    $('#mc', m).onclick = () => m.remove();
    return m;
  }

  /* ================= 시작 ================= */
  $('#goHome').onclick = () => go('home');
  $('#btnTeacher').onclick = () => {
    state.teacher = !state.teacher;
    toast(state.teacher ? '교사 모드입니다. 계획서를 골라 피드백을 남겨 주세요.' : '학생 모드로 돌아왔습니다.');
    go('home');
  };

  /* 제출 링크(#s=...)를 받아 교사 검토 화면으로 엽니다.
     앱을 이미 열어 둔 상태에서 링크를 붙여넣으면 해시만 바뀌고 페이지가
     다시 읽히지 않으므로, hashchange 도 같은 경로로 처리합니다. */
  async function openSubmitLink(hash) {
    if (!hash.startsWith('#s=')) return false;
    try {
      const d = await decode(hash.slice(3));
      if (!d || !d.data) throw new Error('형식이 올바르지 않습니다');
      d.id = uid();
      Store.put(d);
      history.replaceState(null, '', location.pathname);
      state.teacher = true;
      toast('제출된 계획서를 열었습니다.');
      go('review', { docId: d.id });
      return true;
    } catch (e) {
      history.replaceState(null, '', location.pathname);
      toast('링크를 여는 데 실패했습니다: ' + e.message);
      return false;
    }
  }

  /* 초대 링크(#c=...) — 설정을 말없이 바꾸지 않고 반드시 확인을 받습니다. */
  function openInviteLink(hash) {
    if (!hash.startsWith('#c=')) return false;
    let c;
    try {
      c = Cloud.unpackCfg(hash.slice(3));
      if (!c.url || !c.key || !c.cls) throw new Error('값이 비어 있습니다');
    } catch (e) {
      history.replaceState(null, '', location.pathname);
      toast('초대 링크를 읽지 못했습니다: ' + e.message);
      return false;
    }
    history.replaceState(null, '', location.pathname);

    const now = Cloud.cfg();
    const m = modal('☁ 학급에 연결할까요?',
      `<p>학급 <b>${esc(c.cls)}</b> 의 공용 서버에 연결합니다.<br>` +
      '연결하면 내가 쓴 계획서가 선생님 화면에 모이고, 선생님 피드백을 받을 수 있습니다.</p>' +
      (now && now.cls !== c.cls
        ? `<div class="fhelp" style="color:var(--warn)">지금은 <b>${esc(now.cls)}</b> 에 연결되어 있습니다. ` +
          '연결을 바꾸면 이 기기의 계획서는 새 학급으로 올라갑니다.</div>'
        : '') +
      '<div class="btnrow" style="margin-top:14px">' +
      '<button class="btn btn-p btn-sm" id="ivYes">연결하기</button>' +
      '<button class="btn btn-g btn-sm" id="ivNo">그만두기</button></div>');

    $('#ivYes', m).onclick = async () => {
      Cloud.setCfg(c);
      m.remove();
      Store.all().filter(d => !d.sample).forEach(d => Sync.pushSoon(d));
      await Sync.flush();
      await Sync.down();
      toast('학급 ' + c.cls + ' 에 연결했습니다.');
      go('home');
    };
    $('#ivNo', m).onclick = () => { m.remove(); toast('연결하지 않았습니다.'); };
    return true;
  }

  window.addEventListener('hashchange', () => {
    if (openInviteLink(location.hash)) return;
    openSubmitLink(location.hash);
  });

  /* 상태 표시를 누르면 다시 받아옵니다. */
  $('#syncBadge').onclick = async () => {
    const n = await Sync.down();
    toast(n ? n + '건을 새로 받았습니다.' : '이미 최신 상태입니다.');
    render();
  };

  /* 인터넷이 돌아오거나 창으로 돌아왔을 때 못 보낸 것을 올립니다. */
  window.addEventListener('online', () => Sync.flush());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) Sync.flush();
  });

  (async function boot() {
    Sync.mark(Cloud.configured() ? 'idle' : 'off', Cloud.configured() ? '연결됨' : '');
    if (openInviteLink(location.hash)) { render(); return; }
    if (await openSubmitLink(location.hash)) return;
    render();
  })();
})();
