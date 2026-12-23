/* Merch norms (ERP) — the download button of the views: one "Export CSV" button.
 * Owner 2026-12-16 first asked for Excel and CSV on every part, then: "jaha jaha pe excel / csv hai vo hata
 * do ar export to csv rehn do jse pehle tha" + "hr jgh asa he krdo". So each view keeps one Export CSV
 * button where it had a download before; the Norms view keeps its own Export CSV buttons. xlsx() stays
 * here unused, in case Excel is wanted again.
 *
 *   MerchDL.pair(base, rows)     one "Export CSV" button; rows = an array of rows or a function
 *                                giving one (called on click, so it is always what the screen shows)
 *   MerchDL.xlsx(base, rows) / MerchDL.csv(base, rows)
 *   MerchDL.choose(rows, name)   a small Excel / CSV menu at the clicked button (the Norms view's own exports)
 *   MerchDL.tables(root)         an Excel / CSV bar above every table under root that has none (Norms view)
 *
 * Numbers stay numbers (Excel can add them); text starting with = + - @ is written as text, not a formula.
 * The .xlsx is written here (no library): one sheet, header row bold and frozen, plain zip (stored).
 */
(() => {
  'use strict';
  const clean = (base) => String(base || 'merch').replace(/\.(csv|xlsx)$/i, '').replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '') || 'merch';
  const rowsOf = (rows) => (typeof rows === 'function' ? rows() : rows) || [];
  const save = (blob, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const text = (v) => (v == null ? '' : String(v));

  /* ── CSV ── */
  const csvText = (rows) => rows.map((r) => r.map((v) => {
    if (isNum(v)) return String(Math.round(v * 1000) / 1000);
    const s = text(v);
    return '"' + (/^[=+@\t\r-]/.test(s) && !/^-?\d/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  const csv = (base, rows) => save(new Blob(['﻿' + csvText(rowsOf(rows))], { type: 'text/csv;charset=utf-8' }), clean(base) + '.csv');

  /* ── XLSX ── */
  const enc = new TextEncoder();
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const zip = (files) => {   // [[name, Uint8Array]] → Blob, stored (no compression)
    const parts = [], central = [];
    let at = 0;
    const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
    for (const [name, data] of files) {
      const n = enc.encode(name), crc = crc32(data);
      const common = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(n.length), ...u16(0)];
      const local = new Uint8Array([0x50, 0x4b, 3, 4, ...common, ...n]);
      central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(at), ...n]));
      parts.push(local, data);
      at += local.length + data.length;
    }
    const size = central.reduce((s, c) => s + c.length, 0);
    const end = new Uint8Array([0x50, 0x4b, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(size), ...u32(at), ...u16(0)]);
    return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  };
  const xml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  const colName = (i) => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
  const sheetXml = (rows) => {
    const width = rows.reduce((w, r) => Math.max(w, r.length), 1);
    const len = Array.from({ length: width }, (_, c) => Math.min(60, Math.max(8, ...rows.slice(0, 500).map((r) => text(r[c]).length + 2))));
    const body = rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => {
      const ref = colName(ci) + (ri + 1), st = ri === 0 ? ' s="1"' : '';
      if (isNum(v)) return `<c r="${ref}"${st}><v>${v}</v></c>`;
      const s = text(v);
      return s === '' ? '' : `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xml(s)}</t></is></c>`;
    }).join('') + '</row>').join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + (rows.length > 1 ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '')
      + '<cols>' + len.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols>'
      + `<sheetData>${body}</sheetData></worksheet>`;
  };
  const xlsxBlob = (rows, sheetName) => {
    const name = xml(String(sheetName || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1');
    const files = [
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
      ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
      ['xl/worksheets/sheet1.xml', sheetXml(rows)],
    ];
    return zip(files.map(([n, s]) => [n, enc.encode(s)]));
  };
  const xlsx = (base, rows) => save(xlsxBlob(rowsOf(rows), clean(base).slice(0, 31)), clean(base) + '.xlsx');

  /* ── buttons ── */
  const button = (label, title, run) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'dl-btn dl-' + label.toLowerCase(); b.textContent = label; b.title = title;
    b.addEventListener('click', (e) => { e.stopPropagation(); try { run(); } catch (err) { alert('Could not download: ' + err.message); } });
    return b;
  };
  const pair = (base, rows, opts = {}) => {
    const box = document.createElement('span');
    box.className = 'dl-pair' + (opts.dark ? ' is-dark' : '');
    const b = button('CSV', 'Download as CSV (opens in Excel)', () => csv(typeof base === 'function' ? base() : base, rows));
    b.textContent = 'Export CSV';
    box.append(b);
    return box;
  };

  /* The Norms view's own exports (Export overview, a category's table, pending mapping): pick Excel or CSV. */
  let menu = null;
  const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };
  const choose = (rows, name) => {
    closeMenu();
    const at = document.activeElement && document.activeElement !== document.body ? document.activeElement.getBoundingClientRect() : null;
    menu = document.createElement('div');
    menu.className = 'dl-menu'; menu.setAttribute('role', 'menu');
    const go = (fn) => () => { closeMenu(); fn(name, rows); };
    const x = button('Excel', 'Download as Excel (.xlsx)', go(xlsx)), c = button('CSV', 'Download as CSV', go(csv));
    x.setAttribute('role', 'menuitem'); c.setAttribute('role', 'menuitem');
    menu.append(Object.assign(document.createElement('span'), { className: 'dl-menu-label', textContent: 'Download as' }), x, c);
    (document.querySelector('dialog[open]') || document.body).append(menu);
    const top = at ? at.bottom + 6 : 80, left = at ? Math.min(at.left, innerWidth - 230) : 20;
    menu.style.cssText = `top:${Math.max(8, top)}px;left:${Math.max(8, left)}px`;
    x.focus();
    setTimeout(() => document.addEventListener('click', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, { once: true, capture: true }), 0);
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  };

  /* A table as rows: header and body text, a cell spanning columns repeated as blanks; numbers as numbers. */
  const tableRows = (t) => [...t.rows].map((tr) => [...tr.cells].flatMap((td) => {
    const s = td.innerText.replace(/\s+/g, ' ').trim();
    const n = /^[+−-]?[\d,]+(\.\d+)?$/.test(s) ? Number(s.replace(/,/g, '').replace('−', '-')) : null;
    return [n != null && Number.isFinite(n) ? n : s, ...Array(Math.max(0, (td.colSpan || 1) - 1)).fill('')];
  }));
  const titleOf = (t) => {
    const cap = t.caption && t.caption.innerText.trim();
    if (cap) return cap;
    let n = t;
    for (let i = 0; n && i < 6; i++, n = n.parentElement) {
      const h = n.querySelector && n.querySelector('h1, h2, h3, [class*=title]');
      if (h && h.innerText.trim()) return h.innerText.trim().split('\n')[0];
    }
    return 'table';
  };
  const tables = (root) => {
    const add = () => {
      for (const t of root.querySelectorAll('table')) {
        if (t.dataset.dl || t.closest('[data-dl-own]')) continue;
        t.dataset.dl = '1';
        let host = t;
        while (host.parentElement && host.parentElement !== root && getComputedStyle(host.parentElement).overflowX !== 'visible' && host.parentElement.children.length === 1) host = host.parentElement;
        const bar = document.createElement('div');
        bar.className = 'dl-bar';
        bar.append(pair(() => titleOf(t), () => tableRows(t)));
        host.before(bar);
      }
    };
    new MutationObserver(() => { clearTimeout(tables.t); tables.t = setTimeout(add, 120); }).observe(root, { childList: true, subtree: true });
    add();
  };

  window.MerchDL = { pair, csv, xlsx, choose, tables, tableRows };
})();
