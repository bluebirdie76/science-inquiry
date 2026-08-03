/* =========================================================
   cloud.js — 공용 서버(Supabase) 어댑터

   · SDK 를 쓰지 않고 REST(PostgREST) 만 fetch 로 호출합니다.
     외부 스크립트 의존이 없어 오프라인 캐시와 잘 맞습니다.
   · 설정(주소·키·학급 코드)이 없으면 configured() 가 false 이고,
     앱은 지금까지처럼 이 기기 안에서만 동작합니다.
   · 학급 코드는 x-class-code 헤더로 보냅니다. 서버의 보안 정책(RLS)이
     이 헤더와 행의 class_code 가 같을 때만 읽기·쓰기를 허용합니다.
     (설정 방법은 supabase-설정.sql 참고)
   ========================================================= */
(function (global) {
  'use strict';

  const CFG_KEY = 'sci-inquiry.cloud';
  const TABLE = 'plans';

  function cfg() {
    try {
      const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (c && c.url && c.key && c.cls) return c;
    } catch (e) { /* 형식이 깨졌으면 미설정으로 봅니다 */ }
    return null;
  }

  /* 입력값을 다듬습니다. 끝의 슬래시와 앞뒤 공백이 흔한 실수입니다. */
  function clean(o) {
    return {
      url: String((o && o.url) || '').trim().replace(/\/+$/, ''),
      key: String((o && o.key) || '').trim(),
      cls: String((o && o.cls) || '').trim()
    };
  }

  function setCfg(o) {
    if (!o) { localStorage.removeItem(CFG_KEY); return null; }
    const c = clean(o);
    localStorage.setItem(CFG_KEY, JSON.stringify(c));
    return c;
  }

  function headers(c, extra) {
    return Object.assign({
      'apikey': c.key,
      'Authorization': 'Bearer ' + c.key,
      'x-class-code': c.cls,
      'Content-Type': 'application/json'
    }, extra || {});
  }

  const TIMEOUT = 12000;

  /* over 가 있으면 저장된 설정 대신 그것을 씁니다(연결 확인용). */
  async function req(path, init, over) {
    const c = over || cfg();
    if (!c || !c.url || !c.key || !c.cls) throw new Error('공용 서버가 설정되지 않았습니다');

    // init 을 먼저 펼친 뒤 headers 를 덮어써야 합니다.
    // 순서를 바꾸면 init.headers 가 인증 헤더를 지워 버립니다.
    const opts = Object.assign({}, init);
    opts.headers = headers(c, init && init.headers);

    // 주소가 틀리면 응답이 오지 않을 수 있어 시간 제한을 둡니다.
    const ac = new AbortController();
    opts.signal = ac.signal;
    const timer = setTimeout(() => ac.abort(), TIMEOUT);

    let res;
    try {
      res = await fetch(c.url + '/rest/v1/' + path, opts);
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('응답이 없습니다. 주소를 확인해 주세요.');
      throw new Error('연결할 수 없습니다. 주소와 인터넷 상태를 확인해 주세요.');
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      let msg = res.status + ' ' + res.statusText;
      try {
        const j = await res.json();
        if (j && (j.message || j.hint)) msg = j.message || j.hint;
      } catch (e) { /* 본문이 JSON 이 아니면 상태 코드만 씁니다 */ }
      throw new Error(msg);
    }
    return res;
  }

  /* 앱의 문서 <-> 표의 행 */
  function toRow(doc, cls) {
    return {
      id: doc.id,
      class_code: cls,
      title: (doc.data && doc.data.title) || '',
      student: (doc.data && doc.data.name) || '',
      updated_ms: doc.updatedAt || Date.now(),
      payload: doc
    };
  }

  /* 설정을 링크에 담기 위한 인코딩. 비밀을 지키려는 것이 아니라
     주소에 넣을 수 있게 만드는 것뿐입니다. 링크를 받은 사람은 학급에 들어옵니다. */
  function packCfg(c) {
    const s = JSON.stringify([c.url, c.key, c.cls]);
    return btoa(unescape(encodeURIComponent(s)))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function unpackCfg(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const a = JSON.parse(decodeURIComponent(escape(atob(b64))));
    if (!Array.isArray(a) || a.length !== 3) throw new Error('형식이 올바르지 않습니다');
    return clean({ url: a[0], key: a[1], cls: a[2] });
  }

  const Cloud = {
    cfg, setCfg, clean, packCfg, unpackCfg,
    configured() { return !!cfg(); },
    className() { const c = cfg(); return c ? c.cls : ''; },

    /* 학급의 모든 계획서를 내려받습니다. */
    async list() {
      const res = await req(TABLE + '?select=payload&order=updated_ms.desc');
      const rows = await res.json();
      return rows.map(r => r.payload).filter(p => p && p.data);
    },

    /* 있으면 갱신, 없으면 추가 (upsert) */
    async put(doc) {
      const c = cfg();
      await req(TABLE + '?on_conflict=id', {
        method: 'POST',
        headers: { 'Prefer': 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(toRow(doc, c.cls))
      });
      return doc;
    },

    async remove(id) {
      await req(TABLE + '?id=eq.' + encodeURIComponent(id), { method: 'DELETE' });
    },

    /* 설정 화면의 "연결 확인" 단추가 씁니다.
       저장된 설정을 건드리지 않고, 넘겨받은 값으로만 시험합니다. */
    async ping(candidate) {
      const res = await req(TABLE + '?select=id&limit=1', null, candidate || null);
      await res.json();
      return true;
    }
  };

  global.Cloud = Cloud;
})(window);
