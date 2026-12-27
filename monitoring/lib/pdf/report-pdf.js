/* 보고서 → PDF (인쇄 모양 그대로, 글자는 진짜 글자로)
   - 인쇄 규칙을 적용해 그린 보고서(iframe)를 재서, 쪽 나누기를 인쇄처럼 하고
   - 글자·선·칸·그래프(SVG)·그림을 PDF에 벡터로 그린다 → 확대해도 깨지지 않고 글자 검색·복사가 된다.
   - 글꼴: 프리텐다드(OFL) — 화면 배치도 같은 글꼴로 재서 줄바꿈·위치가 PDF와 똑같다. */

const PT = 0.75;                 // CSS px → pt
const MM = 72 / 25.4;            // mm → pt
const MMPX = 96 / 25.4;          // mm → CSS px

export async function reportToPdf(doc, o) {
  const L = o.PDFLib;
  const pdf = await L.PDFDocument.create();
  pdf.registerFontkit(o.fontkit);
  const FR = await pdf.embedFont(alignGlyf(o.fonts.r), { subset: true });
  const FB = await pdf.embedFont(alignGlyf(o.fonts.b), { subset: true });
  pdf.setTitle(o.title || '보고서'); if (o.creator) pdf.setAuthor(o.creator);
  pdf.setCreator('계측관리 보고서'); pdf.setProducer('계측관리 보고서');
  const R = new Renderer(L, pdf, FR, FB, o);
  const port = { W: 210, H: 297, t: 26, r: 16, b: 16, l: 16 };
  const land = { W: 297, H: 210, t: 16, r: 14, b: 12, l: 14 };
  const main = paginate(doc, port, o.landDoc ? 'main+land' : 'main');
  const landPages = o.landDoc ? paginate(o.landDoc, land, 'land') : [];
  // 가로 평면도 쪽: 본문 흐름에서 표시한 자리에 순서대로 끼움
  const landBy = []; landPages.forEach(p => { (landBy[p.sec] = landBy[p.sec] || []).push(p); });
  const seq = [];
  main.forEach(p => { if (p.land != null) (landBy[p.land] || []).forEach(q => seq.push({ p: q, g: land, d: o.landDoc })); else seq.push({ p, g: port, d: doc }); });
  for (let n = 0; n < seq.length; n++) {
    const { p, g, d } = seq[n];
    await R.page(d, p, g, n);
    if (o.onProgress) o.onProgress(n + 1, seq.length);
    if (n % 3 === 2) await new Promise(ok => setTimeout(ok, 0));
  }
  return await pdf.save({ useObjectStreams: true });
}

/* ───────── 쪽 나누기 ───────── */
function css(el) { return el.ownerDocument.defaultView.getComputedStyle(el); }
function forcedBreak(s) { return /page|always|left|right/.test(s.breakBefore || '') || /always|left|right/.test(s.pageBreakBefore || ''); }
function avoidAfter(s) { return /avoid/.test(s.breakAfter || '') || /avoid/.test(s.pageBreakAfter || ''); }
function avoidInside(s) { return /avoid/.test(s.breakInside || '') || /avoid/.test(s.pageBreakInside || ''); }
function hasDeco(s) {
  return colorOf(s.backgroundColor) || /gradient/.test(s.backgroundImage || '') ||
    ['Top', 'Right', 'Bottom', 'Left'].some(k => parseFloat(s['border' + k + 'Width']) > 0 && s['border' + k + 'Style'] !== 'none' && colorOf(s['border' + k + 'Color']));
}

function paginate(doc, g, mode) {
  const body = doc.body, pageH = (g.H - g.t - g.b) * MMPX;
  const items = [], decos = [];
  let landK = 0;
  const walk = (el, depth) => {
    const s = css(el);
    if (s.display === 'none') return;
    if (forcedBreak(s) && items.length) items.push({ brk: 1 });
    if (mode === 'main+land' && el.matches && el.matches('.plan-pg.land')) { items.push({ land: landK++ }); return; }
    const r = el.getBoundingClientRect();
    if (r.height === 0 && r.width === 0 && !el.children.length) return;
    const tag = el.tagName;
    const kids = [...el.children].filter(k => css(k).display !== 'none');
    const directText = [...el.childNodes].some(n => n.nodeType === 3 && n.data.trim());
    const flexy = /flex|grid|table|inline/.test(s.display) && tag !== 'TABLE';
    let atomic = tag === 'IMG' || tag === 'svg' || tag === 'SVG' || tag === 'CANVAS' || tag === 'TR' || tag === 'THEAD' ||
      !kids.length || directText || avoidInside(s) || flexy || s.position === 'absolute';
    if (depth === 0) atomic = false;
    if (atomic && r.height > pageH && kids.length && !/^(IMG|svg|SVG|TR)$/.test(tag) && !directText) atomic = false;
    if (tag === 'TABLE') {
      if (r.height <= pageH) atomic = true;
      else { tableRows(el, s, depth); return; }
    }
    if (atomic) { items.push({ el, top: r.top, bottom: r.bottom, kwn: avoidAfter(s) }); return; }
    if (depth > 0 && hasDeco(s)) decos.push(el);
    kids.forEach(k => walk(k, depth + 1));
    if (avoidAfter(s)) { for (let i = items.length - 1; i >= 0; i--) if (items[i].el) { items[i].kwn = true; break; } }
  };
  const tableRows = (t, s, depth) => {
    const thead = t.tHead, rows = [];
    [...t.tBodies].forEach(b => rows.push(...b.rows));
    if (!t.tBodies.length) rows.push(...[...t.rows].filter(r => r.parentElement !== thead));
    const tr = t.getBoundingClientRect();
    if (thead) { const h = thead.getBoundingClientRect(); items.push({ el: thead, top: tr.top, bottom: h.bottom, kwn: true, table: t, part: 1 }); }
    rows.forEach((row, k) => { const r = row.getBoundingClientRect(); items.push({ el: row, top: k || thead ? r.top : tr.top, bottom: k === rows.length - 1 ? tr.bottom : r.bottom, table: t, thead, part: 1 }); });
    if (hasDeco(s)) decos.push(t);
  };
  walk(body, 0);

  const pages = [];
  let cur = null;
  const open = (S, pre) => { cur = { S, pre: pre || 0, preEl: null, items: [] }; pages.push(cur); };
  for (const it of items) {
    if (it.brk) { if (cur) cur.endSec = true; cur = null; continue; }
    if (it.land != null) { pages.push({ land: it.land }); cur = null; continue; }
    if (!cur) open(it.top);
    const cap = pageH - cur.pre;
    if (it.bottom - cur.S > cap + 0.5 && cur.items.length) {
      // 제목 등 '다음과 붙여라' 항목은 함께 다음 쪽으로
      const move = [];
      while (cur.items.length > 1 && cur.items[cur.items.length - 1].kwn) move.unshift(cur.items.pop());
      const first = move[0] || it;
      const contTable = first.table && first.part && first.thead && first.el !== first.thead && cur.items.some(x => x.table === first.table);
      const prevS = cur;
      open(first.top);
      if (contTable) { const h = first.thead.getBoundingClientRect(); cur.pre = h.height; cur.preEl = first.thead; cur.preTop = h.top; }
      cur.items.push(...move);
      void prevS;
    }
    cur.items.push(it);
  }
  if (cur) cur.endSec = true;
  // 쪽마다 흐름 범위
  pages.forEach(p => { if (p.items) { p.E = Math.max(...p.items.map(i => i.bottom)); p.decos = decos.filter(d => { const r = d.getBoundingClientRect(); return r.bottom > p.S + 0.5 && r.top < p.E - 0.5; }); } });
  if (mode === 'land') {
    // 가로 문서: 쪽마다 어느 평면도 구역(section)인지
    const secs = [...doc.querySelectorAll('.plan-pg.land')];
    pages.forEach(p => { if (!p.items) return; const el = p.items[0].el; p.sec = Math.max(0, secs.findIndex(sc => sc.contains(el))); });
  }
  return pages;
}

/* ───────── 그리기 ───────── */
function colorOf(c) {
  if (!c || c === 'none' || c === 'transparent') return null;
  let m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/.exec(c);
  if (!m) { m = /^#([0-9a-f]{3,8})$/i.exec(c.trim()); if (!m) return null; let h = m[1]; if (h.length < 6) h = h.split('').map(x => x + x).join(''); return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255, a: h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 }; }
  let a = m[4] == null ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4];
  if (a <= 0.003) return null;
  return { r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255, a };
}
function gradientOf(bg) {
  const m = /linear-gradient\((.*)\)/.exec(bg || ''); if (!m) return null;
  const parts = []; let dep = 0, cur = '';
  for (const ch of m[1]) { if (ch === '(') dep++; if (ch === ')') dep--; if (ch === ',' && !dep) { parts.push(cur.trim()); cur = ''; } else cur += ch; }
  parts.push(cur.trim());
  let ang = 180;
  if (/deg$/.test(parts[0])) ang = parseFloat(parts.shift());
  else if (/^to /.test(parts[0])) { const d = parts.shift(); ang = /right/.test(d) ? 90 : /left/.test(d) ? 270 : /top/.test(d) ? 0 : 180; }
  const stops = parts.map((p, i, a) => { const c = /(rgba?\([^)]*\)|#[0-9a-f]+|[a-z]+)\s*([\d.]+%)?/i.exec(p); return { c: c && colorOf(c[1]) || { r: 1, g: 1, b: 1, a: 0 }, p: c && c[2] ? parseFloat(c[2]) / 100 : i / Math.max(1, a.length - 1) }; });
  return { ang, stops };
}
function mixAt(stops, t) {
  if (t <= stops[0].p) return stops[0].c; const z = stops[stops.length - 1]; if (t >= z.p) return z.c;
  for (let i = 1; i < stops.length; i++) if (t <= stops[i].p) { const a = stops[i - 1], b = stops[i], u = (t - a.p) / Math.max(1e-6, b.p - a.p); const ca = a.c, cb = b.c; return { r: ca.r + (cb.r - ca.r) * u, g: ca.g + (cb.g - ca.g) * u, b: ca.b + (cb.b - ca.b) * u, a: ca.a + (cb.a - ca.a) * u }; }
  return z.c;
}

class Renderer {
  constructor(L, pdf, FR, FB, o) { this.L = L; this.pdf = pdf; this.FR = FR; this.FB = FB; this.o = o; this.img = new Map(); this.base = new Map(); this.miss = new Set(); }
  rgb(c) { return this.L.rgb(Math.min(1, Math.max(0, c.r)), Math.min(1, Math.max(0, c.g)), Math.min(1, Math.max(0, c.b))); }

  async page(doc, p, g, n) {
    const L = this.L, W = g.W * MM, H = g.H * MM;
    const pg = this.pdf.addPage([W, H]);
    this.pg = pg; this.H = H; this.doc = doc; this.win = doc.defaultView;
    this.ox = g.l * MM; this.oy = g.t * MM; this.S = p.S; this.pre = p.pre || 0;
    this.clipTop = null;
    // 머리말·꼬리말 (첫 쪽 표지는 없음 — 인쇄의 @page:first 와 같게)
    if (n > 0) this.headFoot(g, n + 1);
    // 여러 쪽에 걸친 테두리·배경 상자: 이 쪽 범위만
    this.dy = -p.S + this.pre;
    for (const d of p.decos || []) this.boxDeco(d, css(d), { top: p.S - this.pre, bottom: p.E });
    // 이어지는 표: 머리줄 다시
    if (p.preEl) { this.dy = -p.preTop; await this.drawEl(p.preEl); }
    this.dy = -p.S + this.pre;
    for (const it of p.items) await this.drawEl(it.el, true);
  }
  X(x) { return this.ox + x * PT; }
  Y(y) { return this.H - (this.oy + (y + this.dy) * PT); }

  headFoot(g, num) {
    const o = this.o, W = g.W * MM, H = g.H * MM, FR = this.FR;
    const gray = c => this.L.rgb(c, c, c);
    const hc = o.head && o.head.center, hr = o.head && o.head.right, fr = o.foot && o.foot.right;
    const baseY = H - (g.t - 9.6) * MM;             // 머리말 글자 바닥선
    if (hc) {
      const sz = 9, w = FR.widthOfTextAtSize(hc, sz);
      this.text(hc, W / 2 - w / 2, baseY, sz, FR, gray(0.333));
      const ly = H - (g.t - 7) * MM;
      this.pg.drawLine({ start: { x: W * 0.198, y: ly }, end: { x: W * 0.802, y: ly }, thickness: 0.6, color: gray(0.533) });
    }
    if (hr) { const sz = 8, w = FR.widthOfTextAtSize(hr, sz); this.text(hr, W - g.r * MM - w, baseY, sz, FR, gray(0.533)); }
    const fy = g.b * MM / 2 - 2.5;
    const pn = '- ' + num + ' -', pw = FR.widthOfTextAtSize(pn, 9);
    this.text(pn, W / 2 - pw / 2, fy, 9, FR, gray(0.333));
    if (fr) { const w = FR.widthOfTextAtSize(fr, 8); this.text(fr, W - g.r * MM - w, fy, 8, FR, gray(0.6)); }
  }

  text(t, x, y, size, font, color, opt) {
    t = this.safe(t, font);
    if (!t) return;
    const hv = opt && opt.heavy; if (opt) { opt = Object.assign({}, opt); delete opt.heavy; }
    // 글자 외곽선(-webkit-text-stroke): 같은 색 외곽선을 덧그려 굵게 (선 두께 = 화면의 2배, 반은 글자 안쪽에 묻힘)
    const L = this.L;
    if (hv) this.pg.pushOperators(L.pushGraphicsState(), L.setTextRenderingMode(L.TextRenderingMode.FillAndOutline), L.setLineWidth(size * hv), L.setStrokingColor(color));
    try { this.pg.drawText(t, Object.assign({ x, y, size, font, color }, opt || {})); } catch (e) { /* 그릴 수 없는 글자 */ }
    if (hv) this.pg.pushOperators(L.popGraphicsState());
  }
  /* 글꼴에 없는 글자는 비슷한 글자로 */
  safe(t, font) {
    const f = font.embedder && font.embedder.font;
    if (!f || !f.hasGlyphForCodePoint) return t;
    let out = '';
    for (const ch of t) {
      const cp = ch.codePointAt(0);
      if (f.hasGlyphForCodePoint(cp)) { out += ch; continue; }
      const alt = { 0x3231: '(주)', 0x25aa: '■', 0x2219: '·', 0xa0: ' ', 0x2009: ' ', 0x200b: '' }[cp];
      if (alt != null) out += alt; else { this.miss.add(ch); out += ' '; }
    }
    return out;
  }

  /* 상자 배경·테두리 (clip: 여러 쪽에 걸친 상자의 이번 쪽 범위) */
  boxDeco(el, s, clip) {
    const rects = s.display === 'inline' ? [...el.getClientRects()] : [el.getBoundingClientRect()];
    const op = this.opacityOf(el);
    for (const r0 of rects) {
      let top = r0.top, bot = r0.bottom, cutT = false, cutB = false;
      if (clip) { if (top < clip.top) { top = clip.top; cutT = true; } if (bot > clip.bottom) { bot = clip.bottom; cutB = true; } if (bot <= top) continue; }
      const x = this.X(r0.left), w = r0.width * PT, y = this.Y(bot), h = (bot - top) * PT;
      if (w <= 0 || h <= 0) continue;
      const rr = ['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map(k => Math.min(parseFloat(s['border' + k + 'Radius']) || 0, r0.width / 2, (bot - top) / 2) * PT);
      const rad = Math.max(...rr) / PT;
      const coll = /^(TD|TH|TABLE)$/.test(el.tagName) && css(el.closest('table')).borderCollapse === 'collapse';
      const bg = colorOf(s.backgroundColor), gr = gradientOf(s.backgroundImage);
      if (bg) this.fillRect(x, y, w, h, bg, op, rr);
      if (gr) this.gradient(x, y, w, h, gr, op);
      // 테두리
      const side = k => ({ w: parseFloat(s['border' + k + 'Width']) || 0, st: s['border' + k + 'Style'], c: colorOf(s['border' + k + 'Color']) });
      const T = side('Top'), Rr = side('Right'), B = side('Bottom'), Lf = side('Left');
      const uni = [Rr, B, Lf].every(q => q.w === T.w && q.st === T.st && q.c && T.c && q.c.r === T.c.r && q.c.g === T.c.g && q.c.b === T.c.b);
      if (rad > 0.5 && uni && T.w > 0 && T.c && T.st !== 'none' && !cutT && !cutB) {
        this.pg.drawSvgPath(rrPath(0, 0, w - T.w * PT, h - T.w * PT, rr.map(v => Math.max(0, v - T.w * PT / 2))), { x: x + T.w * PT / 2, y: y + h - T.w * PT / 2, borderColor: this.rgb(T.c), borderWidth: T.w * PT, borderOpacity: T.c.a * op });
        continue;
      }
      const line = (q, x1, y1, x2, y2) => { if (q.w <= 0 || !q.c || q.st === 'none' || q.st === 'hidden') return; const dash = q.st === 'dashed' ? [q.w * 3 * PT, q.w * 2 * PT] : q.st === 'dotted' ? [q.w * PT, q.w * PT] : undefined; this.pg.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: q.w * PT, color: this.rgb(q.c), opacity: q.c.a * op, dashArray: dash }); };
      // 표 칸(border-collapse): 선은 칸 경계선 한가운데 한 줄 — 이웃 칸과 겹쳐 그려도 같은 자리
      const ins = q => coll ? 0 : q.w * PT / 2;
      if (!cutT) line(T, x, y + h - ins(T), x + w, y + h - ins(T));
      if (!cutB) line(B, x, y + ins(B), x + w, y + ins(B));
      line(Lf, x + ins(Lf), y, x + ins(Lf), y + h);
      line(Rr, x + w - ins(Rr), y, x + w - ins(Rr), y + h);
    }
  }
  fillRect(x, y, w, h, c, op, rad) {
    if (Array.isArray(rad) ? Math.max(...rad) > 0.3 : rad > 0.3) this.pg.drawSvgPath(rrPath(0, 0, w, h, rad), { x, y: y + h, color: this.rgb(c), opacity: c.a * op, borderWidth: 0 });
    else this.pg.drawRectangle({ x, y, width: w, height: h, color: this.rgb(c), opacity: c.a * op });
  }
  gradient(x, y, w, h, gr, op) {
    const horiz = gr.ang % 180 === 90, rev = gr.ang === 270 || gr.ang === 0, N = 32;
    for (let i = 0; i < N; i++) {
      let t = (i + 0.5) / N; if (rev) t = 1 - t;
      const c = mixAt(gr.stops, t); if (c.a <= 0.003) continue;
      if (horiz) this.pg.drawRectangle({ x: x + w * i / N, y, width: w / N + 0.05, height: h, color: this.rgb(c), opacity: c.a * op });
      else this.pg.drawRectangle({ x, y: y + h - h * (i + 1) / N, width: w, height: h / N + 0.05, color: this.rgb(c), opacity: c.a * op });
    }
  }
  opacityOf(el) { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const v = parseFloat(css(e).opacity); if (v < 1) o *= v; } return o; }

  /* 가상 요소(::before/::after) 장식 — 절대 위치 막대 등 */
  pseudo(el, which) {
    const s = this.win.getComputedStyle(el, which);
    if (!s || s.content === 'none' || s.content === 'normal' || s.display === 'none') return;
    if (s.position !== 'absolute') return;
    const bg = colorOf(s.backgroundColor), gr = gradientOf(s.backgroundImage);
    if (!bg && !gr) return;
    const r = el.getBoundingClientRect(), es = css(el);
    const bl = parseFloat(es.borderLeftWidth) || 0, bt = parseFloat(es.borderTopWidth) || 0;
    const pl = r.left + bl, pt = r.top + bt, pw = r.width - bl - (parseFloat(es.borderRightWidth) || 0), ph = r.height - bt - (parseFloat(es.borderBottomWidth) || 0);
    const v = k => s[k] === 'auto' ? null : parseFloat(s[k]);
    let w = v('width'), h = v('height'); const l = v('left'), ri = v('right'), t = v('top'), b = v('bottom');
    if (w == null && l != null && ri != null) w = pw - l - ri; if (h == null && t != null && b != null) h = ph - t - b;
    if (w == null || h == null) return;
    const x = l != null ? pl + l : ri != null ? pl + pw - ri - w : pl, y = t != null ? pt + t : b != null ? pt + ph - b - h : pt;
    const X = this.X(x), Y = this.Y(y + h), op = this.opacityOf(el);
    if (bg) this.fillRect(X, Y, w * PT, h * PT, bg, op, 0);
    if (gr) this.gradient(X, Y, w * PT, h * PT, gr, op);
  }

  async drawEl(el, top) {
    if (el.nodeType !== 1) return;
    const s = css(el);
    if (s.display === 'none') return;
    const tag = el.tagName;
    if (tag === 'svg' || tag === 'SVG') { if (s.visibility !== 'hidden') this.svg(el); return; }
    if (tag === 'IMG') { if (s.visibility !== 'hidden') await this.image(el, s); return; }
    if (tag === 'SCRIPT' || tag === 'STYLE') return;
    const lateBox = tag === 'TABLE' && s.borderCollapse === 'collapse';   // 표 바깥 굵은 선은 칸 선 위에
    if (s.visibility !== 'hidden') { if (hasDeco(s) && !lateBox) this.boxDeco(el, s, null); this.pseudo(el, '::before'); }
    if (s.display === 'list-item' && s.visibility !== 'hidden') this.marker(el, s);
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (s.visibility !== 'hidden') await this.textNode(n, el, s); }
      else if (n.nodeType === 1) await this.drawEl(n);
    }
    if (s.visibility !== 'hidden') { if (lateBox && hasDeco(s)) this.boxDeco(el, s, null); this.pseudo(el, '::after'); }
  }

  /* 글자: 낱말마다 화면에서 잰 자리에 그대로 */
  baseOff(fs, bold) {
    const k = fs + '|' + bold;
    if (this.base.has(k)) return this.base.get(k);
    const d = this.doc, sp = d.createElement('span'), mk = d.createElement('span');
    sp.style.cssText = `position:absolute;left:0;top:0;font-size:${fs}px;font-weight:${bold ? 700 : 400};line-height:normal;white-space:nowrap;visibility:hidden`;
    sp.textContent = '가H'; mk.style.cssText = 'display:inline-block;width:1px;height:0;vertical-align:baseline';
    sp.appendChild(mk); d.body.appendChild(sp);
    const rg = d.createRange(); rg.setStart(sp.firstChild, 0); rg.setEnd(sp.firstChild, 1);
    const cr = rg.getBoundingClientRect(), mr = mk.getBoundingClientRect();
    const off = mr.top - cr.top; sp.remove();
    this.base.set(k, off); return off;
  }
  /* 목록 번호·점 (::marker) */
  marker(li, s) {
    const t = s.listStyleType; if (!t || t === 'none' || s.listStylePosition === 'inside') return;
    let txt;
    if (t === 'decimal') {
      const ol = li.parentElement; let k = ol && ol.tagName === 'OL' ? (parseInt(ol.getAttribute('start')) || 1) : 1;
      for (let e = li.previousElementSibling; e; e = e.previousElementSibling) if (e.tagName === 'LI') k++;
      if (li.hasAttribute('value')) k = parseInt(li.getAttribute('value')) || k;
      txt = k + '.';
    } else if (t === 'disc') txt = '•'; else if (t === 'circle') txt = '◦'; else if (t === 'square') txt = '▪'; else return;
    const col = colorOf(s.color); if (!col) return;
    // 첫 줄 글자 위치
    const w = li.ownerDocument.createTreeWalker(li, 4); let tn, r = null;
    while ((tn = w.nextNode())) { if (!tn.data.trim()) continue; const rg = li.ownerDocument.createRange(); rg.selectNodeContents(tn); const rs = rg.getClientRects(); if (rs.length) { r = rs[0]; break; } }
    const fs = parseFloat(s.fontSize), bold = (parseInt(s.fontWeight) || 400) >= 600, font = bold ? this.FB : this.FR;
    const lr = li.getBoundingClientRect(), top = r ? r.top : lr.top;
    const wpt = font.widthOfTextAtSize(txt + ' ', fs * PT);
    this.text(txt, this.X(lr.left) - wpt, this.Y(top + this.baseOff(fs, bold)), fs * PT, font, this.rgb(col));
  }
  hasG(font, ch) { const f = font.embedder && font.embedder.font; return !f || !f.hasGlyphForCodePoint || f.hasGlyphForCodePoint(ch.codePointAt(0)); }
  /* 글꼴에 없는 글자(한자 등): 화면 글꼴로 아주 크게 그려 그림으로 */
  async glyphImg(ch, s, r, col) {
    const k = 10, fam = "'Malgun Gothic','Apple SD Gothic Neo','Noto Sans CJK KR','Noto Sans KR','Noto Serif CJK KR',sans-serif";
    const key = [ch, s.fontSize, s.fontWeight, s.color, Math.round(r.width), Math.round(r.height)].join('|');
    if (!this.gimg) this.gimg = new Map();
    if (!this.gimg.has(key)) this.gimg.set(key, (async () => {
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(r.width * k)); c.height = Math.max(1, Math.ceil(r.height * k));
      const g = c.getContext('2d'); g.scale(k, k); g.fillStyle = s.color; g.textBaseline = 'middle';
      g.font = `${s.fontWeight} ${s.fontSize} ${fam}`; const m = g.measureText(ch);
      g.fillText(ch, (r.width - m.width) / 2, r.height / 2);
      const b = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), x => x.charCodeAt(0));
      return await this.pdf.embedPng(b);
    })());
    const im = await this.gimg.get(key);
    this.pg.drawImage(im, { x: this.X(r.left), y: this.Y(r.bottom), width: r.width * PT, height: r.height * PT });
  }
  async textNode(tn, el, s) {
    const txt = tn.data; if (!txt.trim()) return;
    const col = colorOf(s.color); if (!col) return;
    const fs = parseFloat(s.fontSize), bold = (parseInt(s.fontWeight) || 400) >= 600, font = bold ? this.FB : this.FR;
    const ls = s.letterSpacing === 'normal' ? 0 : parseFloat(s.letterSpacing) || 0;
    const op = this.opacityOf(el), color = this.rgb(col), off = this.baseOff(fs, bold);
    const rg = this.doc.createRange();
    let run = null;
    const sw = parseFloat(s.webkitTextStrokeWidth) || 0, heavy = sw > 0 ? sw * 2 / fs : 0; // 글자 외곽선(-webkit-text-stroke)
    const flush = () => { if (!run) return; this.text(run.t, this.X(run.x), this.Y(run.top + off), fs * PT, font, color, { opacity: col.a * op, heavy }); run = null; };
    for (let i = 0; i < txt.length;) {
      const cp = txt.codePointAt(i), len = cp > 0xffff ? 2 : 1, ch = txt.substr(i, len);
      rg.setStart(tn, i); rg.setEnd(tn, i + len); i += len;
      if (/\s/.test(ch)) { flush(); continue; }
      const rs = rg.getClientRects(); if (!rs.length) { flush(); continue; }
      const r = rs[0]; if (r.width === 0 && r.height === 0) continue;
      if (!this.hasG(font, ch) && !/[\u200b\u00a0\u2009]/.test(ch)) { flush(); if (ch === '\u3231') { this.text('(주)', this.X(r.left), this.Y(r.top + off), fs * PT * 0.8, font, color); continue; } await this.glyphImg(ch, s, r, col); continue; }
      if (run && !ls && Math.abs(r.top - run.top) < 0.8 && Math.abs(r.left - run.right) < 0.8) { run.t += ch; run.right = r.right; }
      else { flush(); run = { t: ch, x: r.left, top: r.top, right: r.right }; }
    }
    flush();
  }

  /* 그림: 원본 그대로(사진은 너무 크면 줄임), object-fit 반영 */
  async embed(src) {
    if (this.img.has(src)) return this.img.get(src);
    const p = (async () => {
      try {
        const buf = new Uint8Array(await (await fetch(src)).arrayBuffer());
        const jpg = buf[0] === 0xff && buf[1] === 0xd8, png = buf[0] === 0x89 && buf[1] === 0x50;
        let bmp = null;
        try { bmp = await createImageBitmap(new Blob([buf])); } catch (e) { }
        const big = bmp && Math.max(bmp.width, bmp.height) > 2600;
        if (jpg && !big) return await this.pdf.embedJpg(buf);
        if (png && !big) return await this.pdf.embedPng(buf);
        if (!bmp) return null;
        const k = Math.min(1, 2600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
        c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
        const g = c.getContext('2d');
        if (jpg) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(bmp, 0, 0, c.width, c.height);
        const url = c.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.9);
        const b2 = Uint8Array.from(atob(url.split(',')[1]), x => x.charCodeAt(0));
        return jpg ? await this.pdf.embedJpg(b2) : await this.pdf.embedPng(b2);
      } catch (e) { console.warn('PDF 그림 실패', src.slice(0, 60), e); return null; }
    })();
    this.img.set(src, p); return p;
  }
  async image(el, s) {
    const src = el.currentSrc || el.src; if (!src) return;
    let im = await this.embed(src);
    if (!im && el.complete && el.naturalWidth) {   /* 주소로 못 읽으면 화면에 뜬 그림을 옮겨 그려 봄 */
      try {
        const c = document.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight;
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(el, 0, 0);
        const url = c.toDataURL('image/jpeg', 0.9); im = await this.pdf.embedJpg(Uint8Array.from(atob(url.split(',')[1]), x => x.charCodeAt(0)));
      } catch (e) { console.warn('PDF 그림 실패(화면 그림)', src.slice(0, 60), e); }
    }
    if (!im) { (this.o.onMissImg || (() => { }))(src); return; }
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return;
    const bl = parseFloat(s.borderLeftWidth) || 0, bt = parseFloat(s.borderTopWidth) || 0, pl = parseFloat(s.paddingLeft) || 0, ptp = parseFloat(s.paddingTop) || 0;
    const bx = r.left + bl + pl, by = r.top + bt + ptp, bw = r.width - bl - pl - (parseFloat(s.borderRightWidth) || 0) - (parseFloat(s.paddingRight) || 0), bh = r.height - bt - ptp - (parseFloat(s.borderBottomWidth) || 0) - (parseFloat(s.paddingBottom) || 0);
    if (hasDeco(s)) this.boxDeco(el, s, null);
    let dw = bw, dh = bh, dx = bx, dy = by; const fit = s.objectFit, iw = im.width, ih = im.height;
    if (fit === 'contain' || fit === 'scale-down' || fit === 'cover') {
      const k = fit === 'cover' ? Math.max(bw / iw, bh / ih) : Math.min(bw / iw, bh / ih, fit === 'scale-down' ? 1 : 1e9);
      dw = iw * k; dh = ih * k; dx = bx + (bw - dw) / 2; dy = by + (bh - dh) / 2;
    }
    const L = this.L, op = this.opacityOf(el), blend = s.mixBlendMode === 'multiply' ? L.BlendMode.Multiply : undefined;
    const clip = fit === 'cover';
    if (clip) this.pg.pushOperators(L.pushGraphicsState(), L.rectangle(this.X(bx), this.Y(by + bh), bw * PT, bh * PT), L.clip(), L.endPath());
    this.pg.drawImage(im, { x: this.X(dx), y: this.Y(dy + dh), width: dw * PT, height: dh * PT, opacity: op < 1 ? op : undefined, blendMode: blend });
    if (clip) this.pg.pushOperators(L.popGraphicsState());
  }

  /* SVG 그래프: 선·면·글자를 벡터로 */
  svg(svgEl) {
    const r = svgEl.getBoundingClientRect(), s0 = css(svgEl);
    const ox = r.left + (parseFloat(s0.borderLeftWidth) || 0) + (parseFloat(s0.paddingLeft) || 0), oy = r.top + (parseFloat(s0.borderTopWidth) || 0) + (parseFloat(s0.paddingTop) || 0);
    if (hasDeco(s0)) this.boxDeco(svgEl, s0, null);
    const walk = el => {
      for (const n of el.children) {
        const s = css(n);
        if (s.display === 'none' || s.visibility === 'hidden') continue;
        const t = n.tagName.toLowerCase();
        if (t === 'g' || t === 'a') { walk(n); continue; }
        if (/^(defs|title|desc|clippath|lineargradient|pattern|marker|style)$/.test(t)) continue;
        let m; try { m = n.getCTM(); } catch (e) { m = null; }
        if (!m) continue;
        const M = { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e + ox, f: m.f + oy };
        if (t === 'text') { this.svgText(n, s, M, ox, oy); continue; }
        const d = shapePath(n, t); if (!d) continue;
        this.svgShape(absPath(d), s, M, n);
      }
    };
    walk(svgEl);
  }
  svgShape(cmds, s, M, n) {
    const P = (x, y) => [M.a * x + M.c * y + M.e, M.b * x + M.d * y + M.f + this.dy];
    let d = '';
    for (const c of cmds) {
      if (c[0] === 'Z') { d += 'Z'; continue; }
      const pts = []; for (let i = 1; i < c.length; i += 2) pts.push(...P(c[i], c[i + 1]).map(v => +v.toFixed(3)));
      d += c[0] + pts.join(' ') + ' ';
    }
    const sc = Math.sqrt(Math.abs(M.a * M.d - M.b * M.c)) || 1, op = this.opacityOf(n);
    const fill = colorOf(s.fill), stroke = colorOf(s.stroke), sw = (parseFloat(s.strokeWidth) || 0) * sc;
    const fo = parseFloat(s.fillOpacity), so = parseFloat(s.strokeOpacity);
    const dash = s.strokeDasharray && s.strokeDasharray !== 'none' ? s.strokeDasharray.split(/[\s,]+/).map(v => parseFloat(v) * sc).filter(v => v > 0) : undefined;
    const opt = { x: this.ox, y: this.H - this.oy, scale: PT };
    if (fill) Object.assign(opt, { color: this.rgb(fill), opacity: fill.a * (isNaN(fo) ? 1 : fo) * op });
    if (stroke && sw > 0) Object.assign(opt, { borderColor: this.rgb(stroke), borderWidth: sw, borderOpacity: stroke.a * (isNaN(so) ? 1 : so) * op, borderDashArray: dash, borderLineCap: s.strokeLinecap === 'round' ? this.L.LineCapStyle.Round : s.strokeLinecap === 'square' ? this.L.LineCapStyle.Projecting : undefined });
    if (!fill && !(stroke && sw > 0)) return;
    if (!fill) opt.color = undefined;
    try { this.pg.drawSvgPath(d, opt); } catch (e) { console.warn('PDF 도형 실패', e); }
  }
  svgText(n, s, M, ox, oy) {
    const txt = n.textContent; if (!txt || !txt.trim()) return;
    const col = colorOf(s.fill); if (!col) return;
    let st; try { st = n.getStartPositionOfChar(0); } catch (e) { return; }
    const fsU = parseFloat(s.fontSize) || 10, sc = Math.sqrt(Math.abs(M.a * M.d - M.b * M.c)) || 1;
    const bold = (parseInt(s.fontWeight) || 400) >= 600, font = bold ? this.FB : this.FR;
    const x = M.a * st.x + M.c * st.y + M.e, y = M.b * st.x + M.d * st.y + M.f;
    const ang = Math.atan2(M.b, M.a) * 180 / Math.PI;
    this.text(txt.replace(/\s+/g, ' '), this.X(x), this.Y(y), fsU * sc * PT, font, this.rgb(col), { opacity: col.a * this.opacityOf(n), rotate: ang ? this.L.degrees(-ang) : undefined });
  }
}

/* 둥근 사각형 (왼쪽 위 0,0 기준, 아래로 +) */
function rrPath(x, y, w, h, r) {
  const [a, b, c, d] = (Array.isArray(r) ? r : [r, r, r, r]).map(v => Math.max(0, Math.min(v || 0, w / 2, h / 2))), K = 0.5523;
  return `M${x + a} ${y}H${x + w - b}C${x + w - b + K * b} ${y} ${x + w} ${y + b - K * b} ${x + w} ${y + b}V${y + h - c}C${x + w} ${y + h - c + K * c} ${x + w - c + K * c} ${y + h} ${x + w - c} ${y + h}H${x + d}C${x + d - K * d} ${y + h} ${x} ${y + h - d + K * d} ${x} ${y + h - d}V${y + a}C${x} ${y + a - K * a} ${x + a - K * a} ${y} ${x + a} ${y}Z`;
}
/* SVG 도형 → 경로 문자열 */
function shapePath(n, t) {
  const A = k => { const v = n.getAttribute(k); return v == null ? 0 : parseFloat(v) || 0; };
  if (t === 'path') return n.getAttribute('d');
  if (t === 'line') return `M${A('x1')} ${A('y1')}L${A('x2')} ${A('y2')}`;
  if (t === 'rect') { const x = A('x'), y = A('y'), w = A('width'), h = A('height'); if (w <= 0 || h <= 0) return null; const rx = A('rx') || A('ry'); return rx ? rrPath(x, y, w, h, rx) : `M${x} ${y}H${x + w}V${y + h}H${x}Z`; }
  if (t === 'circle' || t === 'ellipse') { const cx = A('cx'), cy = A('cy'), rx = t === 'circle' ? A('r') : A('rx'), ry = t === 'circle' ? A('r') : A('ry'); if (rx <= 0) return null; const kx = 0.5523 * rx, ky = 0.5523 * ry; return `M${cx + rx} ${cy}C${cx + rx} ${cy + ky} ${cx + kx} ${cy + ry} ${cx} ${cy + ry}C${cx - kx} ${cy + ry} ${cx - rx} ${cy + ky} ${cx - rx} ${cy}C${cx - rx} ${cy - ky} ${cx - kx} ${cy - ry} ${cx} ${cy - ry}C${cx + kx} ${cy - ry} ${cx + rx} ${cy - ky} ${cx + rx} ${cy}Z`; }
  if (t === 'polyline' || t === 'polygon') { const v = (n.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number); if (v.length < 4) return null; let d = `M${v[0]} ${v[1]}`; for (let i = 2; i + 1 < v.length; i += 2) d += `L${v[i]} ${v[i + 1]}`; return t === 'polygon' ? d + 'Z' : d; }
  return null;
}
/* 경로를 절대 좌표 M/L/C/Q/Z 로 */
function absPath(d) {
  const tok = (d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) || []);
  const out = []; let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, lc = null, lq = null;
  const num = () => parseFloat(tok[i++]);
  while (i < tok.length) {
    if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    const bx = rel ? x : 0, by = rel ? y : 0;
    if (C === 'Z') { out.push(['Z']); x = sx; y = sy; lc = lq = null; continue; }
    if (C === 'M') { x = bx + num(); y = by + num(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; lc = lq = null; continue; }
    if (C === 'L') { x = bx + num(); y = by + num(); out.push(['L', x, y]); lc = lq = null; continue; }
    if (C === 'H') { x = bx + num(); out.push(['L', x, y]); lc = lq = null; continue; }
    if (C === 'V') { y = (rel ? y : 0) + num(); out.push(['L', x, y]); lc = lq = null; continue; }
    if (C === 'C') { const a = [bx + num(), by + num(), bx + num(), by + num(), bx + num(), by + num()]; out.push(['C', ...a]); lc = [a[2], a[3]]; x = a[4]; y = a[5]; lq = null; continue; }
    if (C === 'S') { const c1 = lc ? [2 * x - lc[0], 2 * y - lc[1]] : [x, y]; const a = [bx + num(), by + num(), bx + num(), by + num()]; out.push(['C', c1[0], c1[1], ...a]); lc = [a[0], a[1]]; x = a[2]; y = a[3]; lq = null; continue; }
    if (C === 'Q') { const a = [bx + num(), by + num(), bx + num(), by + num()]; out.push(['Q', ...a]); lq = [a[0], a[1]]; x = a[2]; y = a[3]; lc = null; continue; }
    if (C === 'T') { const c1 = lq ? [2 * x - lq[0], 2 * y - lq[1]] : [x, y]; const a = [bx + num(), by + num()]; out.push(['Q', c1[0], c1[1], ...a]); lq = c1; x = a[0]; y = a[1]; lc = null; continue; }
    if (C === 'A') { num(); num(); num(); num(); num(); x = bx + num(); y = by + num(); out.push(['L', x, y]); lc = lq = null; continue; }
    i++;
  }
  return out;
}

/* 글꼴 속 글자 모양 자료를 4바이트 단위로 다시 맞춤 (원본 파일은 그대로, 메모리에서만).
   pdf-lib 의 글꼴 줄이기(subset)가 홀수 위치에서 시작하는 글자 모양을 잘못 읽어
   일부 한글이 PDF 에서 빠지는 문제를 막는다. 글자 모양 자체는 바꾸지 않는다. */
function alignGlyf(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const n = dv.getUint16(4), dir = {};
  for (let i = 0; i < n; i++) { const o = 12 + i * 16; const tag = String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]); dir[tag] = { off: dv.getUint32(o + 8), len: dv.getUint32(o + 12) }; }
  if (!dir.glyf || !dir.loca || !dir.head || !dir.maxp) return u8;
  const ng = dv.getUint16(dir.maxp.off + 4), longFmt = dv.getInt16(dir.head.off + 50) === 1;
  const at = i => longFmt ? dv.getUint32(dir.loca.off + i * 4) : dv.getUint16(dir.loca.off + i * 2) * 2;
  let need = false; for (let i = 0; i <= ng; i++) if (at(i) & 3) { need = true; break; }
  if (!need) return u8;
  const pad4 = x => (x + 3) & ~3;
  let size = 0; for (let i = 0; i < ng; i++) size += pad4(at(i + 1) - at(i));
  const glyf = new Uint8Array(size), loca = new Uint8Array((ng + 1) * 4), lv = new DataView(loca.buffer);
  let p = 0;
  for (let i = 0; i < ng; i++) { lv.setUint32(i * 4, p); const a = at(i), b = at(i + 1); glyf.set(u8.subarray(dir.glyf.off + a, dir.glyf.off + b), p); p += pad4(b - a); }
  lv.setUint32(ng * 4, p);
  const tags = Object.keys(dir).sort();
  const data = tags.map(t => t === 'glyf' ? glyf : t === 'loca' ? loca : u8.slice(dir[t].off, dir[t].off + dir[t].len));
  const head = data[tags.indexOf('head')]; new DataView(head.buffer, head.byteOffset).setInt16(50, 1);
  let total = 12 + 16 * tags.length; data.forEach(d => total = pad4(total) + d.length);
  const out = new Uint8Array(pad4(total)), ov = new DataView(out.buffer);
  out.set(u8.subarray(0, 12)); ov.setUint16(4, tags.length);
  let off = pad4(12 + 16 * tags.length);
  tags.forEach((t, i) => {
    const d = data[i], o = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[o + k] = t.charCodeAt(k);
    let sum = 0; const padded = pad4(d.length);
    for (let k = 0; k < padded; k += 4) sum = (sum + ((d[k] << 24 | (d[k + 1] || 0) << 16 | (d[k + 2] || 0) << 8 | (d[k + 3] || 0)) >>> 0)) >>> 0;
    ov.setUint32(o + 4, sum); ov.setUint32(o + 8, off); ov.setUint32(o + 12, d.length);
    out.set(d, off); off = pad4(off + d.length);
  });
  return out;
}

/* ───────── 쪽 채우기 ─────────
   1) 표마다 줄 높이를 같게 (가장 높은 줄에 맞춤 — 너무 차이 나는 표는 그대로)
   2) 장(구역)의 마지막 쪽에 빈 곳이 많이 남으면 그 쪽의 표 줄을 조금 높이고 덩어리 사이를 넓혀 쪽을 채움
   인쇄 규칙(@media print → all)이 적용된, 인쇄 본문 폭(178mm)의 문서에서 불러야 함 */
export function fillPages(doc) {
  const g = { W: 210, H: 297, t: 26, r: 16, b: 16, l: 16 }, pageH = (g.H - g.t - g.b) * MMPX;
  const skip = el => el.closest('.cover,.dsp,.toc,.submit,.apx-cover,.plan-pg.land,.nofill');
  const bodyRows = t => [...t.tBodies].flatMap(b => [...b.rows]);
  [...doc.querySelectorAll('table')].forEach(t => {
    if (skip(t) || t.closest('svg') || t.querySelector('table')) return;
    const rs = bodyRows(t).filter(r => !r.querySelector('[rowspan]:not([rowspan="1"])') && r.cells.length);
    if (rs.length < 2) return;
    const hs = rs.map(r => r.getBoundingClientRect().height), mx = Math.max(...hs), mn = Math.min(...hs);
    if (mx - mn < 1 || mx > mn * 2.6 || mx > 22 * MMPX) return;
    rs.forEach(r => { r.style.height = mx.toFixed(2) + 'px'; });
  });
  const pages = paginate(doc, g, 'main');
  const log = [];
  pages.forEach((p, pi) => {
    if (!p.items || !p.items.length || (p === pages[pages.length - 1] && !p.endSec)) return;
    const els = p.items.map(i => i.el).filter(Boolean);
    if (els.some(skip)) return;
    const used = p.E - p.S + (p.pre || 0), left = pageH - used;
    log.push([pi + 1, Math.round(used / MMPX), Math.round(left / MMPX)]);
    if (left < 15 * MMPX || used < pageH * 0.45) return;
    let F = left * 0.9 - 8 * MMPX;
    const sec = els[0].closest('section') || doc.body;
    const blockOf = el => { let b = el; while (b.parentElement && b.parentElement !== sec && b.parentElement !== doc.body) b = b.parentElement; return b; };
    const blocks = []; els.forEach(e => { const b = blockOf(e); if (!blocks.includes(b)) blocks.push(b); });
    const rows = []; els.forEach(e => { (e.tagName === 'TR' ? [e] : e.tagName === 'THEAD' ? [] : [...e.querySelectorAll('tbody tr')]).forEach(r => { if (!r.closest('svg') && !skip(r) && !rows.includes(r)) rows.push(r); }); });
    const adds = [];
    const grow = rows.filter(r => r.querySelector('td') && !r.querySelector('img,svg,canvas'));
    const gaps = blocks.slice(1);
    const gp = gaps.length ? Math.min(F * (grow.length ? 0.4 : 1) / gaps.length, 8 * MMPX) : 0;
    gaps.forEach(b => adds.push([b, 'm', gp])); F -= gp * gaps.length;
    /* 줄은 조금만(원래 높이의 35%, 최대 5mm) — 그 이상 늘리면 칸이 텅 비어 보여 오히려 안 예쁨 */
    if (grow.length && F > 0) { const per = Math.min(F / grow.length, 5 * MMPX); grow.forEach(r => adds.push([r, 'h', Math.min(per, r.getBoundingClientRect().height * 0.35)])); }
    const win = doc.defaultView;
    const base = adds.map(([el, k]) => k === 'h' ? el.getBoundingClientRect().height : (() => { const prev = el.previousElementSibling; return Math.max(parseFloat(win.getComputedStyle(el).marginTop) || 0, prev ? parseFloat(win.getComputedStyle(prev).marginBottom) || 0 : 0); })());
    adds.forEach(([el, k, v], i) => { if (k === 'h') el.style.height = (base[i] + v).toFixed(2) + 'px'; else el.style.marginTop = (base[i] + v).toFixed(2) + 'px'; });
  });
  return log;
}
