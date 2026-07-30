/* =========================================================
   docx.js — 외부 라이브러리 없이 .docx(OOXML) 파일을 만드는 최소 구현
   ZIP은 무압축(STORE) 방식으로 저장합니다. 계획서 한 편은 수십 KB 수준이라
   압축하지 않아도 충분히 작고, 브라우저 호환성 문제가 없습니다.
   ========================================================= */
(function (global) {
  'use strict';

  /* ---------- CRC-32 ---------- */
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  const utf8 = (s) => new TextEncoder().encode(s);

  /* raw deflate 압축. 브라우저가 지원하지 않으면 null 을 돌려 무압축으로 저장합니다. */
  async function deflate(bytes) {
    if (typeof CompressionStream !== 'function') return null;
    try {
      const cs = new CompressionStream('deflate-raw');
      const buf = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
      const out = new Uint8Array(buf);
      return out.length < bytes.length ? out : null;   // 커지면 압축하지 않음
    } catch (e) { return null; }
  }

  /* ---------- ZIP 작성기 (deflate, 미지원 시 무압축) ---------- */
  async function zip(files) {
    const enc = files.map(f => ({ name: utf8(f.name), data: utf8(f.body) }));
    const chunks = [];
    const central = [];
    let offset = 0;

    const u16 = (n) => [n & 0xFF, (n >>> 8) & 0xFF];
    const u32 = (n) => [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF];

    for (const f of enc) {
      const crc = crc32(f.data);                 // CRC 는 항상 원본 기준
      const packed = await deflate(f.data);
      const body = packed || f.data;
      const method = packed ? 8 : 0;

      const head = [].concat(
        u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0),
        u32(crc), u32(body.length), u32(f.data.length),
        u16(f.name.length), u16(0)
      );
      chunks.push(new Uint8Array(head), f.name, body);

      central.push([].concat(
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0),
        u32(crc), u32(body.length), u32(f.data.length),
        u16(f.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset)
      ), f.name);

      offset += head.length + f.name.length + body.length;
    }

    const cdParts = [];
    let cdSize = 0;
    for (const c of central) {
      const arr = c instanceof Uint8Array ? c : new Uint8Array(c);
      cdParts.push(arr);
      cdSize += arr.length;
    }
    const eocd = new Uint8Array([].concat(
      u32(0x06054b50), u16(0), u16(0), u16(enc.length), u16(enc.length),
      u32(cdSize), u32(offset), u16(0)
    ));

    const all = chunks.concat(cdParts, [eocd]);
    const total = all.reduce((n, a) => n + a.length, 0);
    const out = new Uint8Array(total);
    let p = 0;
    for (const a of all) { out.set(a, p); p += a.length; }
    return new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    });
  }

  /* ---------- XML 헬퍼 ---------- */
  const esc = (s) => String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const FONT = '맑은 고딕';
  const rPr = (o = {}) =>
    '<w:rPr>' +
    `<w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>` +
    (o.b ? '<w:b/>' : '') + (o.i ? '<w:i/>' : '') +
    (o.color ? `<w:color w:val="${o.color}"/>` : '') +
    (o.sz ? `<w:sz w:val="${o.sz * 2}"/><w:szCs w:val="${o.sz * 2}"/>` : '') +
    '</w:rPr>';

  /* 줄바꿈이 포함된 텍스트를 w:br 로 이어 붙인 run 묶음 */
  function runs(text, o) {
    const lines = String(text == null ? '' : text).split('\n');
    return lines.map((ln, i) =>
      '<w:r>' + rPr(o) + (i ? '<w:br/>' : '') +
      `<w:t xml:space="preserve">${esc(ln)}</w:t></w:r>`
    ).join('');
  }

  function para(text, o = {}) {
    const pPr = '<w:pPr>' +
      (o.align ? `<w:jc w:val="${o.align}"/>` : '') +
      (o.style ? `<w:pStyle w:val="${o.style}"/>` : '') +
      `<w:spacing w:before="${o.before || 0}" w:after="${o.after == null ? 80 : o.after}" w:line="288" w:lineRule="auto"/>` +
      (o.ind ? `<w:ind w:left="${o.ind}"/>` : '') +
      (o.shade ? `<w:shd w:val="clear" w:fill="${o.shade}"/>` : '') +
      (o.border ? '<w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="' + o.border + '"/></w:pBdr>' : '') +
      '</w:pPr>';
    return `<w:p>${pPr}${runs(text, o)}</w:p>`;
  }

  const BORDER = (c) => ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(s => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="${c}"/>`).join('');

  /* rows: 문자열 2차원 배열. 첫 행은 머리글 */
  function table(rows, widths) {
    if (!rows || !rows.length) return '';
    const nCol = rows[0].length;
    const w = widths || new Array(nCol).fill(Math.floor(9360 / nCol));
    const grid = w.map(x => `<w:gridCol w:w="${x}"/>`).join('');

    const body = rows.map((r, ri) => {
      const cells = r.map((cell, ci) =>
        '<w:tc><w:tcPr>' +
        `<w:tcW w:w="${w[ci]}" w:type="dxa"/>` +
        (ri === 0 ? '<w:shd w:val="clear" w:fill="E8F1EE"/>' : '') +
        '<w:vAlign w:val="center"/></w:tcPr>' +
        para(cell, { b: ri === 0, sz: 10, after: 20 }) +
        '</w:tc>'
      ).join('');
      return `<w:tr>${ri === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells}</w:tr>`;
    }).join('');

    return '<w:tbl><w:tblPr>' +
      '<w:tblW w:w="5000" w:type="pct"/>' +
      `<w:tblBorders>${BORDER('BFD8D1')}</w:tblBorders>` +
      '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/>' +
      '<w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>' +
      `</w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>` +
      '<w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>';
  }

  /* ---------- 문서 조립 ---------- */
  const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>';

  const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '</Relationships>';

  const DOCRELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults><w:rPrDefault><w:rPr>' +
    `<w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/>` +
    '<w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '</w:styles>';

  function coreXml(title, author) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
      'xmlns:dc="http://purl.org/dc/elements/1.1/">' +
      `<dc:title>${esc(title)}</dc:title><dc:creator>${esc(author)}</dc:creator>` +
      '<cp:keywords>자유탐구,계획서,영재교육원</cp:keywords></cp:coreProperties>';
  }

  function documentXml(bodyXml) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${bodyXml}` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1200" w:right="1100" w:bottom="1200" w:left="1100" w:header="720" w:footer="720"/>' +
      '</w:sectPr></w:body></w:document>';
  }

  /* ---------- 공개 API ---------- */
  const DocxBuilder = {
    /** blocks: [{t:'h1'|'h2'|'h3'|'p'|'quote'|'note'|'table'|'space'|'rule', ...}]
        Blob 을 담은 Promise 를 돌려줍니다. */
    async build(blocks, meta = {}) {
      const xml = blocks.map(b => {
        switch (b.t) {
          case 'h1': return para(b.text, { b: true, sz: 20, color: '0B5D50', after: 60, align: b.align });
          case 'h2': return para(b.text, { b: true, sz: 14, color: '0B5D50', before: 260, after: 100 });
          case 'h3': return para(b.text, { b: true, sz: 11, color: '2F4F49', before: 140, after: 40 });
          case 'p': return para(b.text, { sz: 10.5 });
          case 'quote': return para(b.text, { sz: 9.5, i: true, color: '5C726C', ind: 120, border: 'BFD8D1' });
          case 'note': return para(b.text, { sz: 10, color: '7A4B00', shade: 'FFF6E0', ind: 60 });
          case 'label': return para(b.text, { b: true, sz: 10, color: '4A6660', before: 100, after: 20 });
          case 'table': return table(b.rows, b.widths);
          case 'space': return '<w:p><w:pPr><w:spacing w:after="' + (b.h || 120) + '"/></w:pPr></w:p>';
          case 'rule': return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFD8D1"/></w:pBdr></w:pPr></w:p>';
          default: return '';
        }
      }).join('');

      return zip([
        { name: '[Content_Types].xml', body: CT },
        { name: '_rels/.rels', body: RELS },
        { name: 'docProps/core.xml', body: coreXml(meta.title || '자유탐구 계획서', meta.author || '') },
        { name: 'word/_rels/document.xml.rels', body: DOCRELS },
        { name: 'word/styles.xml', body: STYLES },
        { name: 'word/document.xml', body: documentXml(xml) }
      ]);
    },

    /** 브라우저에서 내려받기 */
    save(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  };

  global.DocxBuilder = DocxBuilder;
})(window);
