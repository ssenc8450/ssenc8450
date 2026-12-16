/* 보고서 인쇄 화면 → 한글(HWPX)
   브라우저가 인쇄 모양(A4, 본문 폭 178mm)으로 그린 보고서의 실제 위치·크기·글꼴·테두리를 재서
   한글 문서 구조(문단·표·그림·머리말·꼬리말)로 옮긴다. 1px = 75 HWPUNIT (1/7200 inch).
   - 테두리·배경이 있는 상자 → 1칸 표, 가로 배치(flex/grid) → 테두리 없는 배치 표
   - 문단 사이 간격은 화면에서 잰 거리를 그대로 '문단 위 간격'으로
   - 표는 칸 경계를 재서 칸 너비·줄 높이·합친 칸을 그대로 */
export async function reportToHwpx(doc, o) {
  const W = doc.defaultView, JSZip = o.JSZip;
  const ST = e => W.getComputedStyle(e), RC = e => e.getBoundingClientRect();
  const hu = v => Math.max(0, Math.round(v * 75));
  const MM = 283.465, PXMM = 96 / 25.4;
  const xe = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const BODYH = (297 - 26 - 16) * PXMM;
  let nid = 1000; const NID = () => ++nid; let zo = 0;

  /* ── 색 ── */
  const rgb = c => {
    const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null;
    const a = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); const al = a.length > 3 ? a[3] : 1; if (!(al > .04)) return null;
    const mix = v => Math.max(0, Math.min(255, Math.round(v * al + 255 * (1 - al))));
    return '#' + [a[0], a[1], a[2]].map(v => mix(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  };
  const bgOf = s => {
    let c = rgb(s.backgroundColor); const bi = s.backgroundImage;
    if (bi && bi !== 'none' && /gradient/.test(bi)) {
      const cs = [...bi.matchAll(/rgba?\([^)]+\)/g)].map(m => rgb(m[0])).filter(Boolean);
      if (cs.length) { const v = [0, 1, 2].map(k => Math.round(cs.reduce((t, x) => t + parseInt(x.substr(1 + k * 2, 2), 16), 0) / cs.length)); c = '#' + v.map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase(); }
    }
    return c;
  };

  /* ── 모양 목록 (header.xml) ── */
  const mkReg = start => { const L = [], M = new Map(); return { L, get(ob) { const k = JSON.stringify(ob); if (M.has(k)) return M.get(k); const id = L.length + start; L.push(ob); M.set(k, id); return id; } }; };
  const BF = mkReg(1), CP = mkReg(0), PP = mkReg(0), TP = mkReg(0);
  BF.get({}); TP.get([]);
  const WL = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
  const wmm = px => { const mm = px * 25.4 / 96; let b = WL[0]; for (const w of WL) if (Math.abs(w - mm) < Math.abs(b - mm)) b = w; return (Number.isInteger(b) ? b.toFixed(1) : String(b)) + ' mm'; };
  const LT = { solid: 'SOLID', dashed: 'DASH', dotted: 'DOT', double: 'DOUBLE_SLIM', groove: 'SOLID', ridge: 'SOLID', inset: 'SOLID', outset: 'SOLID' };
  const side = (s, d) => { const w = parseFloat(s['border' + d + 'Width']), t = s['border' + d + 'Style']; if (!(w >= .3) || !LT[t]) return null; const c = rgb(s['border' + d + 'Color']); return c ? { t: LT[t], w: wmm(w), c, px: w } : null; };
  const sides = s => ({ L: side(s, 'Left'), R: side(s, 'Right'), T: side(s, 'Top'), B: side(s, 'Bottom') });
  const bfId = (sd, f) => { const o = {}; for (const k of ['L', 'R', 'T', 'B']) if (sd && sd[k]) o[k] = { t: sd[k].t, w: sd[k].w, c: sd[k].c }; if (f) o.f = f; return BF.get(o); };
  const hasDeco = s => { const sd = sides(s); if (sd.L || sd.R || sd.T || sd.B) return true; const b = bgOf(s); return !!b && b !== '#FFFFFF'; };

  const CH0 = CP.get({ h: 1000, c: '#000000' }); const TINY = CP.get({ h: 100, c: '#000000' });
  const charOf = (s, shade) => {
    const fs = parseFloat(s.fontSize) || 13.33, o = { h: Math.max(100, Math.round(fs * 75)), c: rgb(s.color) || '#000000' };
    if (+s.fontWeight >= 600 || s.fontWeight === 'bold') o.b = 1; if (s.fontStyle === 'italic') o.i = 1;
    const ls = parseFloat(s.letterSpacing); if (ls) o.sp = Math.max(-50, Math.min(50, Math.round(ls / fs * 100)));
    if (/underline/.test(s.textDecorationLine || s.textDecoration || '')) o.u = 1; if (shade) o.sh = shade;
    return CP.get(o);
  };
  const P0 = PP.get({ al: 'LEFT', ls: 100 });

  /* ── 그림 ── */
  const BIN = []; const binOf = new Map();
  const addBin = (bytes, ext, key) => { if (key && binOf.has(key)) return binOf.get(key); const b = { id: 'image' + (BIN.length + 1), ext, bytes }; BIN.push(b); if (key) binOf.set(key, b); return b; };
  const toBytes = async cv => { const png = cv._png; const bl = await new Promise(ok => cv.toBlob(ok, png ? 'image/png' : 'image/jpeg', .92)); return new Uint8Array(await bl.arrayBuffer()); };
  const imgCache = new Map();
  const loadBmp = async src => { if (imgCache.has(src)) return imgCache.get(src); const p = (async () => { const bl = await (await fetch(src)).blob(); return { bm: await createImageBitmap(bl), png: /png|gif|svg|webp/.test(bl.type) }; })(); imgCache.set(src, p); return p; };
  const picOfImg = async (img, wpx, hpx) => {
    try {
      const { bm, png } = await loadBmp(img.currentSrc || img.src); const s = ST(img), fit = s.objectFit;
      let sx = 0, sy = 0, sw = bm.width, sh = bm.height;
      if (fit === 'cover') { const r = Math.max(wpx / sw, hpx / sh); const cw = wpx / r, ch = hpx / r; sx = (sw - cw) / 2; sy = (sh - ch) / 2; sw = cw; sh = ch; }
      let dw = sw, dh = sh, dx = 0, dy = 0, cwid = sw, chei = sh;
      if (fit === 'contain') { const r = Math.min(wpx / sw, hpx / sh); const iw = sw * r, ih = sh * r; const k = Math.min(1, 3000 / Math.max(wpx, hpx)) * Math.max(sw / iw, 1); cwid = wpx * k; chei = hpx * k; dw = iw * k; dh = ih * k; dx = (cwid - dw) / 2; dy = (chei - dh) / 2; }
      const cap = Math.min(1, 3000 / Math.max(cwid, chei)); cwid *= cap; chei *= cap; dw *= cap; dh *= cap; dx *= cap; dy *= cap;
      const cv = doc.createElement('canvas'); cv.width = Math.max(1, Math.round(cwid)); cv.height = Math.max(1, Math.round(chei)); const g = cv.getContext('2d');
      if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); }
      g.drawImage(bm, sx, sy, sw, sh, dx, dy, dw, dh); cv._png = png;
      return addBin(await toBytes(cv), png ? 'png' : 'jpg');
    } catch (e) { console.warn('그림을 한글 파일에 넣지 못함', e); return null; }
  };
  const picOfSvg = async el => {
    const r = RC(el); const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    const c = el.cloneNode(true); c.setAttribute('width', w); c.setAttribute('height', h); c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(c));
    const im = new Image(); await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = src; });
    const k = 3, cv = doc.createElement('canvas'); cv.width = w * k; cv.height = h * k; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height);
    return addBin(await toBytes(cv), 'jpg');
  };
  const picXml = (b, wpx, hpx, fl) => {
    const w = hu(wpx), h = hu(hpx), M1 = '<hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>';
    return `<hp:pic id="${NID()}" zOrder="${zo++}" numberingType="PICTURE" textWrap="${fl ? 'IN_FRONT_OF_TEXT' : 'TOP_AND_BOTTOM'}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${NID()}" reverse="0"><hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${w >> 1}" centerY="${h >> 1}" rotateimage="1"/><hp:renderingInfo>${M1}</hp:renderingInfo><hc:img binaryItemIDRef="${b.id}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect><hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${w}" dimheight="${h}"/><hp:effects/><hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="${fl ? 0 : 1}" affectLSpacing="0" flowWithText="${fl ? 0 : 1}" allowOverlap="${fl ? 1 : 0}" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${fl ? Math.round(fl.y * 75) : 0}" horzOffset="${fl ? Math.round(fl.x * 75) : 0}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`;
  };

  /* ── 상자 계산 ── */
  const box = (el, s) => { s = s || ST(el); const r = RC(el), f = k => parseFloat(s[k]) || 0;
    const bl = f('borderLeftWidth'), br = f('borderRightWidth'), bt = f('borderTopWidth'), bb = f('borderBottomWidth');
    const pl = f('paddingLeft'), pr = f('paddingRight'), pt = f('paddingTop'), pb = f('paddingBottom');
    return { b: r, p: { l: r.left + bl, r: r.right - br, t: r.top + bt, bo: r.bottom - bb }, c: { l: r.left + bl + pl, r: r.right - br - pr, t: r.top + bt + pt, bo: r.bottom - bb - pb }, pad: { l: pl + bl, r: pr + br, t: pt + bt, b: pb + bb } }; };
  const vis = (el, s) => { s = s || ST(el); return s.display !== 'none' && s.visibility !== 'hidden' && !/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName); };
  const BLK = /^(block|flex|grid|table|list-item|flow-root|table-row-group|table-row|table-cell)$/;
  const isInline = (el, s) => {
    if (el.tagName === 'IMG' || el.tagName.toLowerCase() === 'svg' || el.tagName === 'BR') return true;
    if (s.position === 'absolute' || s.position === 'fixed') return true;
    if (!/^inline/.test(s.display)) return false;
    for (const d of el.querySelectorAll('*')) { const ds = ST(d); if (BLK.test(ds.display) && ds.position !== 'absolute' && !/^(IMG|svg)$/i.test(d.tagName) && d.closest('svg') === null) return false; }
    return true;
  };
  const kidsOf = el => [...el.childNodes].filter(n => n.nodeType === 1 ? vis(n) && ST(n).position !== 'absolute' : n.nodeType === 3 && n.nodeValue.trim());
  const rectOf = n => { if (n.nodeType === 1) return RC(n); const rg = doc.createRange(); rg.selectNodeContents(n); return rg.getBoundingClientRect(); };
  const ALN = s => { const a = s.textAlign; return a === 'center' || a === '-webkit-center' ? 'CENTER' : (a === 'right' || a === 'end' || a === '-webkit-right') ? 'RIGHT' : a === 'justify' ? 'JUSTIFY' : 'LEFT'; };

  /* ── 문단 ── */
  // item: {t:'p', pp:{...}, runs:'', pb, kwn, top, bottom}
  const lsOf = s => { const fs = parseFloat(s.fontSize) || 13.33; const lh = s.lineHeight === 'normal' ? fs * 1.3 : parseFloat(s.lineHeight); return Math.max(80, Math.min(400, Math.round(lh / fs * 100))); };
  const runsXml = segs => { // segs: [{cp, x}] — 같은 글자 모양은 하나로
    let out = '', cur = null, buf = '';
    const fl = () => { if (cur !== null) out += `<hp:run charPrIDRef="${cur}">${buf}</hp:run>`; buf = ''; };
    for (const g of segs) { if (g.cp !== cur) { fl(); cur = g.cp; } buf += g.x; }
    fl(); return out;
  };
  async function inlineSegs(nodes, pctx) { // pctx: {left px of paragraph content, top, s}
    const segs = []; let tabs = [];
    const txt = (t, cp) => { if (t) segs.push({ cp, t }); };
    const walk = async (n, shade) => {
      if (n.nodeType === 3) { const ps = ST(n.parentNode); const pre = /^pre/.test(ps.whiteSpace); let t = n.nodeValue; if (!pre) t = t.replace(/[\s\n\r\t]+/g, ' '); const cp = charOf(ps, shade);
        if (pre) { const parts = t.split('\n'); parts.forEach((p, k) => { if (k) segs.push({ cp, br: 1 }); txt(p, cp); }); } else txt(t, cp); return; }
      if (n.nodeType !== 1) return; const s = ST(n); if (!vis(n, s)) return;
      const tg = n.tagName;
      if (tg === 'BR') { segs.push({ cp: charOf(s, shade), br: 1 }); return; }
      if (tg === 'IMG' || tg.toLowerCase() === 'svg') {
        const r = RC(n); if (r.width < 1 || r.height < 1) return;
        let w = r.width, h = r.height;
        if (pctx.land && tg === 'IMG') { const k = Math.min(269 * PXMM / w, 160 * PXMM / h); w *= k; h *= k; }
        const b = tg === 'IMG' ? await picOfImg(n, r.width, r.height) : await picOfSvg(n); if (!b) return;
        const fl = (s.position === 'absolute') ? { x: r.left - pctx.left, y: r.top - pctx.top } : null;
        segs.push({ cp: charOf(s), obj: picXml(b, w, h, fl), fl: !!fl, w: fl ? 0 : w }); return;
      }
      if (s.position === 'absolute') return;
      const sh = (/^inline/.test(s.display) ? bgOf(s) : null) || shade;
      // 빈 색 막대(범례 등) → ━
      if (/^inline-block/.test(s.display) && !n.textContent.trim() && !n.querySelector('img,svg')) {
        const c = bgOf(s) || (side(s, 'Top') || {}).c; if (c) { const fs = parseFloat(ST(n.parentNode).fontSize) || 12; segs.push({ cp: CP.get({ h: Math.round(fs * 75), c, b: 1 }), t: (side(s, 'Top') && !bgOf(s)) ? '╍╍' : '━━' }); }
        return;
      }
      for (const c of n.childNodes) await walk(c, sh);
      // 최소 너비가 있는 앞말(.k 등) → 탭으로 다음 글 위치 맞춤
      if (/^inline-(block|flex)/.test(s.display) && parseFloat(s.minWidth) > 0) { const r = RC(n); const pos = r.right - pctx.left; if (pos > 0) { tabs.push(hu(pos)); segs.push({ cp: charOf(s), tab: hu(pos) }); } }
    };
    for (const n of nodes) await walk(n, null);
    // 공백 정리 (HTML처럼 겹친 공백 하나로, 앞뒤 공백 없앰)
    let prevSp = true;
    for (const g of segs) { if (g.t == null) { if (g.br || g.tab) prevSp = true; continue; } let t = g.t; if (prevSp) t = t.replace(/^ +/, ''); if (t) prevSp = / $/.test(t); g.t = t; }
    for (let i = segs.length - 1; i >= 0; i--) { const g = segs[i]; if (g.t == null) { if (g.br || g.tab) continue; if (g.obj) break; continue; } g.t = g.t.replace(/ +$/, ''); if (g.t) break; }
    for (let i = 0; i < segs.length; i++) if (segs[i].tab && i > 0 && segs[i - 1].t) segs[i - 1].t = segs[i - 1].t.replace(/ +$/, '');
    const has = segs.some(g => (g.t && g.t.length) || g.obj);
    const xs = segs.filter(g => g.t || g.obj || g.br || g.tab).map(g => ({ cp: g.cp, x: g.obj ? g.obj : g.br ? '<hp:t><hp:lineBreak/></hp:t>' : g.tab ? `<hp:t><hp:tab width="1000" leader="0" type="1"/></hp:t>` : `<hp:t>${xe(g.t.replace(/ /g, ' '))}</hp:t>` }));
    return { xs, has, tabs, objOnly: segs.every(g => g.obj || !(g.t)) && segs.some(g => g.obj && !g.fl) };
  }

  /* ctx: {L,R (px, 문단을 담는 칸의 안쪽 좌우), y (마지막 아래끝), out:[], ov (칸 맞춤 강제), noM, land} */
  async function para(blk, nodes, ctx, whole, extra) {
    const s = ST(blk), cb = box(blk, s).c;
    let top, bot;
    if (whole) { top = cb.t; bot = cb.bo; }
    else { const rg = doc.createRange(); rg.setStartBefore(nodes[0]); rg.setEndAfter(nodes[nodes.length - 1]); const r = rg.getBoundingClientRect(); const fs = parseFloat(s.fontSize) || 13; const lh = s.lineHeight === 'normal' ? fs * 1.3 : parseFloat(s.lineHeight); const hl = Math.max(0, (lh - fs * 1.15) / 2); top = r.top - hl; bot = r.bottom + hl; }
    // 떠 있는 그림(도장 등) 위치의 기준 = 한글 문단의 왼쪽 끝: 칸 맞춤(noM)이면 칸 안쪽 왼쪽, 아니면 내용 왼쪽
    const pctx = { left: ctx.noM ? ctx.L : cb.l, top, land: ctx.land };
    const nds = extra && extra.prefix ? nodes : nodes;
    const { xs, has, tabs, objOnly } = await inlineSegs(nds, pctx);
    if (!has && !(extra && extra.keepEmpty)) return;
    if (extra && extra.prefix) xs.unshift({ cp: charOf(s), x: `<hp:t>${xe(extra.prefix)}</hp:t>` });
    let al = ctx.ov || ALN(s);
    if (objOnly) { // 그림만 있는 줄: 실제 위치로 정렬
      const rg = doc.createRange(); rg.setStartBefore(nodes[0]); rg.setEndAfter(nodes[nodes.length - 1]); const r = rg.getBoundingClientRect();
      const ls = r.left - ctx.L, rs = ctx.R - r.right; al = Math.abs(ls - rs) < 4 ? 'CENTER' : (rs < ls ? 'RIGHT' : 'LEFT');
    }
    const pp = { al, ls: objOnly ? 100 : lsOf(s), wb: s.wordBreak === 'keep-all' ? 'K' : 'B' };
    if (!ctx.noM) { pp.l = hu(Math.max(0, cb.l - ctx.L)); pp.r = hu(Math.max(0, ctx.R - cb.r)); }
    { /* 한 줄짜리 글은 글꼴 폭 차이로 줄이 바뀌지 않게 여백을 풀어 줌 */
      const fs = parseFloat(s.fontSize) || 13, lh = s.lineHeight === 'normal' ? fs * 1.3 : parseFloat(s.lineHeight);
      if (!objOnly && bot - top < lh * 1.6 && pp.l != null) { const l = pp.l, r = pp.r; if (Math.abs(l - r) < 300 && l > 300) { pp.al = 'CENTER'; pp.l = pp.r = 0; } else if (pp.al === 'LEFT' || pp.al === 'JUSTIFY') pp.r = 0; else if (pp.al === 'RIGHT') pp.l = 0; else if (pp.al === 'CENTER') { const m = Math.min(l, r); pp.l = l - m; pp.r = r - m; } }
    }
    if (extra && extra.first) { const ti = parseFloat(s.textIndent) || 0; if (ti) pp.ind = hu(Math.abs(ti)) * Math.sign(ti); }
    if (extra && extra.hang) { pp.ind = -hu(extra.hang); pp.l = (pp.l || 0) + hu(extra.hang); }
    if (tabs.length) pp.tab = TP.get(tabs.map(t => t - (pp.ind && pp.ind < 0 ? 0 : 0)));
    pp.prev = hu(Math.max(0, top - ctx.y));
    ctx.out.push({ t: 'p', pp, runs: runsXml(xs), top, bottom: bot });
    ctx.y = Math.max(ctx.y, bot);
  }

  /* 칸(셀) 안 문단들 */
  const cellParas = items => items.length ? items : [{ t: 'p', pp: { al: 'LEFT', ls: 100 }, runs: `<hp:run charPrIDRef="${TINY}"/>` }];

  async function flow(el, ctx) {
    const s = ST(el); let inl = [], first = true; const kids = [...el.childNodes];
    const onlyInline = kids.every(n => n.nodeType !== 1 || !vis(n) || isInline(n, ST(n)));
    const li = el.tagName === 'LI' ? liPrefix(el) : null;
    const flush = async () => { if (!inl.length) return; await para(el, inl, ctx, onlyInline, { first, prefix: first && li ? li : null, hang: first && li ? (parseFloat(s.fontSize) || 13) * 1.2 : 0 }); first = false; inl = []; };
    for (const n of kids) {
      if (n.nodeType === 3) { inl.push(n); continue; }
      if (n.nodeType !== 1) continue; const ns = ST(n); if (!vis(n, ns)) continue;
      if (isInline(n, ns)) { inl.push(n); continue; }
      await flush(); first = false; await block(n, ns, ctx);
    }
    await flush();
  }
  const liPrefix = li => { const p = li.parentElement; if (!p) return '• '; if (p.tagName === 'OL') { const k = [...p.children].filter(c => c.tagName === 'LI').indexOf(li); return (k + (+p.getAttribute('start') || 1)) + '. '; } return ST(li).listStyleType === 'none' ? null : '• '; };

  const markKeep = (ctx, from) => { const it = ctx.out; for (let i = from; i < it.length - 1; i++) { it[i].pp = { ...it[i].pp, kwn: 1, kl: 1 }; } if (it.length > from) it[it.length - 1].pp = { ...it[it.length - 1].pp, kl: 1 }; };

  async function block(el, s, ctx) {
    const from = ctx.out.length; const r = RC(el);
    if (r.height < .5 && r.width < .5) return;
    const pb = el.classList.contains('pg') || s.breakBefore === 'page' || s.pageBreakBefore === 'always';
    const avoid = /avoid/.test(s.breakInside) || /avoid/.test(s.pageBreakInside);
    const kids = kidsOf(el);
    const row = /flex/.test(s.display) && /^row/.test(s.flexDirection) && kids.length > 1;
    const grid = /grid/.test(s.display) && kids.length > 1;
    if (el.tagName === 'TABLE') await table(el, s, ctx, avoid);
    else if ((row || grid) && r.height < BODYH * 1.6) await layoutTable(el, s, kids, ctx);
    else if (hasDeco(s) && !el.matches('section,.pg')) await boxTable(el, s, ctx);
    else { await flow(el, ctx); }
    if (pb && ctx.out.length > from) ctx.out[from].pb = 1;
    if (avoid && ctx.out.length - from > 1) markKeep(ctx, from);
    if ((/avoid/.test(s.breakAfter) || /avoid/.test(s.pageBreakAfter)) && ctx.out.length > from) { const it = ctx.out[ctx.out.length - 1]; it.pp = { ...it.pp, kwn: 1 }; }
  }

  /* ── 표 공통: 칸 격자 만들기 ── */
  const merge = (arr, tol = 1.6) => { arr.sort((a, b) => a - b); const o = []; for (const v of arr) { if (!o.length || v - o[o.length - 1] > tol) o.push(v); } return o; };
  const near = (arr, v) => { let b = 0; for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i] - v) < Math.abs(arr[b] - v)) b = i; return b; };
  // cells: [{x0,x1,y0,y1, bf, m:{l,r,t,b}, va, paras:[], hdr}]
  function tblXml(cells, xs, ys, opt) {
    const nc = xs.length - 1, nr = ys.length - 1; const X = xs.map(x => hu(x - xs[0])), Y = ys.map(y => hu(y - ys[0]));
    const grid = Array.from({ length: nr }, () => Array(nc).fill(null)); const C = [];
    for (const c of cells) { const c0 = near(xs, c.x0), c1 = near(xs, c.x1), r0 = near(ys, c.y0), r1 = near(ys, c.y1); if (c1 <= c0 || r1 <= r0) continue; let ok = true; for (let r = r0; r < r1; r++)for (let k = c0; k < c1; k++) if (grid[r][k]) ok = false; if (!ok) continue; for (let r = r0; r < r1; r++)for (let k = c0; k < c1; k++) grid[r][k] = c; C.push({ ...c, c0, c1, r0, r1 }); }
    for (let r = 0; r < nr; r++)for (let k = 0; k < nc; k++) if (!grid[r][k]) { const f = { c0: k, c1: k + 1, r0: r, r1: r + 1, bf: opt.fill ? bfId(null, opt.fill) : 1, m: { l: 0, r: 0, t: 0, b: 0 }, va: 'TOP', paras: null }; grid[r][k] = f; C.push(f); }
    if (opt.edge) for (const c of C) { // 바깥 상자의 테두리·배경을 가장자리 칸에
      const e = opt.edge; const o = c.bfo ? { ...c.bfo } : {}; if (c.c0 === 0 && e.L) o.L = e.L; if (c.c1 === nc && e.R) o.R = e.R; if (c.r0 === 0 && e.T) o.T = e.T; if (c.r1 === nr && e.B) o.B = e.B; c.bf = bfId(o, c.fill || e.f);
    }
    C.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0);
    let rows = ''; for (let r = 0; r < nr; r++) { const rc = C.filter(c => c.r0 === r); if (!rc.length) continue; rows += '<hp:tr>' + rc.map(c => { const w = X[c.c1] - X[c.c0], h = Y[c.r1] - Y[c.r0];
      return `<hp:tc name="" header="${c.hdr ? 1 : 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${c.bf}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${c.va || 'CENTER'}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${ser(cellParas(c.paras || []))}</hp:subList><hp:cellAddr colAddr="${c.c0}" rowAddr="${c.r0}"/><hp:cellSpan colSpan="${c.c1 - c.c0}" rowSpan="${c.r1 - c.r0}"/><hp:cellSz width="${w}" height="${Math.max(h, 1)}"/><hp:cellMargin left="${hu(c.m.l)}" right="${hu(c.m.r)}" top="${hu(c.m.t)}" bottom="${hu(c.m.b)}"/></hp:tc>`; }).join('') + '</hp:tr>'; }
    const inl = opt.inl !== false;
    return `<hp:tbl id="${NID()}" zOrder="${zo++}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${opt.pbk || (inl ? 'NONE' : 'CELL')}" repeatHeader="${opt.rep ? 1 : 0}" rowCnt="${nr}" colCnt="${nc}" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="${X[nc]}" widthRelTo="ABSOLUTE" height="${Y[nr]}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="${inl ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="${opt.ha || 'LEFT'}" vertOffset="0" horzOffset="${inl ? 0 : hu(opt.hoff || 0)}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>${rows}</hp:tbl>`;
  }
  const anchor = (ctx, xml, r, opt) => { // 표를 담는 문단
    const ls = r.left - ctx.L, rs = ctx.R - r.right; let al = 'LEFT', l = 0;
    if (Math.abs(ls - rs) < 4 && ls > 3) al = 'CENTER'; else if (rs < 3 && ls > 3) al = 'RIGHT'; else l = Math.max(0, ls);
    const pp = { al, ls: 100, l: hu(l), prev: hu(Math.max(0, r.top - ctx.y)) };
    ctx.out.push({ t: 'p', pp, runs: `<hp:run charPrIDRef="${TINY}">${xml}<hp:t/></hp:run>`, top: r.top, bottom: r.bottom, tbl: 1 });
    ctx.y = Math.max(ctx.y, r.bottom);
    return { al, l };
  };
  const sub = (ctx, L, R, y, x) => ({ L, R, y, out: [], land: ctx.land, ...(x || {}) });

  async function table(t, s, ctx, avoid) {
    const r = RC(t); const coll = s.borderCollapse === 'collapse'; const tsd = sides(s);
    const cells = []; let xs = [r.left, r.right], ys = [r.top, r.bottom];
    const rows = [...t.rows].filter(tr => vis(tr));
    for (const tr of rows) for (const td of tr.cells) { if (!vis(td)) continue; const q = RC(td); if (q.width < .5) continue; xs.push(q.left, q.right); ys.push(q.top, q.bottom); }
    xs = merge(xs); ys = merge(ys);
    const keep = avoid || ctx.keep || [...anc(t)].some(a => /avoid/.test(ST(a).breakInside));
    for (const tr of rows) { const trs = ST(tr); for (const td of tr.cells) {
      const cs = ST(td); if (!vis(td, cs)) continue; const q = box(td, cs); if (q.b.width < .5) continue;
      const sd = sides(cs);
      if (coll) { const c0 = near(xs, q.b.left), c1 = near(xs, q.b.right), r0 = near(ys, q.b.top), r1 = near(ys, q.b.bottom);
        const big = (a, b) => (!a ? b : !b ? a : (b.px > a.px ? b : a));
        if (r0 === 0) sd.T = big(sd.T, tsd.T); if (r1 === ys.length - 1) sd.B = big(sd.B, tsd.B); if (c0 === 0) sd.L = big(sd.L, tsd.L); if (c1 === xs.length - 1) sd.R = big(sd.R, tsd.R); }
      const fill = bgOf(cs) || bgOf(trs) || (tr.parentElement && bgOf(ST(tr.parentElement))) || bgOf(s);
      const sc = sub(ctx, q.c.l, q.c.r, q.c.t, { keep: 0 });
      await flow(td, sc);
      const va = cs.verticalAlign === 'top' || cs.verticalAlign === 'baseline' ? 'TOP' : cs.verticalAlign === 'bottom' ? 'BOTTOM' : 'CENTER';
      if (va !== 'TOP' && sc.out[0]) sc.out[0].pp = { ...sc.out[0].pp, prev: 0 };
      const pad = coll ? { l: parseFloat(cs.paddingLeft) || 0, r: parseFloat(cs.paddingRight) || 0, t: parseFloat(cs.paddingTop) || 0, b: parseFloat(cs.paddingBottom) || 0 } : q.pad;
      cells.push({ x0: q.b.left, x1: q.b.right, y0: q.b.top, y1: q.b.bottom, bf: bfId(sd, fill), m: pad, va, paras: sc.out, hdr: tr.parentElement && tr.parentElement.tagName === 'THEAD' });
    } }
    const inl = r.height < BODYH * .95; /* 표는 쪽에서 잘리지 않게 통째로 (한 쪽보다 긴 표만 나눔) */
    const a = { ls: r.left - ctx.L, rs: ctx.R - r.right };
    const ha = Math.abs(a.ls - a.rs) < 4 && a.ls > 3 ? 'CENTER' : 'LEFT';
    const xml = tblXml(cells, xs, ys, { inl, rep: cells.some(c => c.hdr), ha, hoff: ha === 'LEFT' ? a.ls : 0 });
    anchor(ctx, xml, r);
  }
  function* anc(e) { let p = e.parentElement; while (p && p.tagName !== 'BODY') { yield p; p = p.parentElement; } }

  async function boxTable(el, s, ctx) {
    const q = box(el, s); const sd = sides(s), fill = bgOf(s);
    const sc = sub(ctx, q.c.l, q.c.r, q.c.t);
    await flow(el, sc);
    const tall = q.b.height > BODYH * .95;
    const xml = tblXml([{ x0: q.b.left, x1: q.b.right, y0: q.b.top, y1: q.b.bottom, bf: bfId(sd, fill), m: q.pad, va: 'TOP', paras: sc.out }], [q.b.left, q.b.right], [q.b.top, q.b.bottom], { inl: !tall, pbk: tall ? 'TABLE' : 'NONE' });
    anchor(ctx, xml, q.b);
  }

  async function layoutTable(el, s, kids, ctx, inner) {
    const q = box(el, s); const sdC = inner ? {} : sides(s), fillC = inner ? null : bgOf(s);
    const its = kids.map(n => { const ns = n.nodeType === 1 ? ST(n) : null; return { n, s: ns, r: rectOf(n), deco: ns ? hasDeco(ns) : false }; }).filter(i => i.r.width > .5 || i.r.height > .5);
    if (!its.length) return;
    const decoMode = its.some(i => i.deco);
    // 줄 나누기 (세로로 겹치면 같은 줄)
    const rowsA = []; for (const it of [...its].sort((a, b) => a.r.top - b.r.top)) { const rw = rowsA.find(R => it.r.top < R.b - 1 && it.r.bottom > R.t + 1); if (rw) { rw.i.push(it); rw.t = Math.min(rw.t, it.r.top); rw.b = Math.max(rw.b, it.r.bottom); } else rowsA.push({ t: it.r.top, b: it.r.bottom, i: [it] }); }
    rowsA.sort((a, b) => a.t - b.t);
    /* 글꼴 차이로 한글에서 글자가 더 넓어도 줄이 안 바뀌게: 늘어나는 칸(flex-grow)에서 여유를 떼어 글자 칸을 넓힘 */
    for (const R of rowsA) { R.i.sort((a, b) => a.r.left - b.r.left); const G = R.i.filter(i => i.s && parseFloat(i.s.flexGrow) > 0 && !i.n.textContent.trim()), F = R.i.filter(i => !G.includes(i) && i.n.textContent.trim());
      if (!G.length || !F.length) continue; const room = G.reduce((t, i) => t + Math.max(0, i.r.width - 30), 0); if (room <= 0) continue;
      const want = F.map(i => Math.min(i.r.width * .3 + 8, 60)); const tot = want.reduce((a, b) => a + b, 0), k = Math.min(1, room / tot);
      let sh = 0; for (const i of R.i) { const r = { left: i.r.left + sh, right: i.r.right + sh, top: i.r.top, bottom: i.r.bottom }; const f = F.indexOf(i); if (f >= 0) { r.right += want[f] * k; sh += want[f] * k; } else if (G.includes(i)) { const cut = tot * k * (Math.max(0, i.r.width - 30) / room); r.right -= cut; sh -= cut; } r.width = r.right - r.left; r.height = r.bottom - r.top; i.r = r; i.wide = 1; } }
    if (inner) q.p = q.c;
    let xs = [q.p.l, q.p.r, q.c.l, q.c.r], ys = [q.p.t, q.p.bo];
    const cells = [];
    rowsA.forEach((R, ri) => {
      R.i.sort((a, b) => a.r.left - b.r.left);
      const yt = decoMode ? R.t : (ri === 0 ? q.p.t : (rowsA[ri - 1].b + R.t) / 2), yb = decoMode ? R.b : (ri === rowsA.length - 1 ? q.p.bo : (R.b + rowsA[ri + 1].t) / 2);
      ys.push(yt, yb);
      R.i.forEach((it, k) => {
        const x0 = decoMode ? it.r.left : (k === 0 ? q.p.l : (R.i[k - 1].r.right + it.r.left) / 2), x1 = decoMode ? it.r.right : (k === R.i.length - 1 ? q.p.r : (it.r.right + R.i[k + 1].r.left) / 2);
        const y0 = it.deco ? it.r.top : yt, y1 = it.deco ? it.r.bottom : yb; if (it.deco) ys.push(y0, y1);
        xs.push(x0, x1); it.cell = { x0, x1, y0, y1 };
      });
    });
    xs = merge(xs); ys = merge(ys);
    for (const it of its) {
      const c = it.cell; if (!c) continue;
      let sc, m, va = 'TOP', bfo = null, fill = null;
      if (it.n.nodeType === 3) { sc = sub(ctx, c.x0, c.x1, it.r.top, { noM: 1 }); await para(el, [it.n], sc, false); m = { l: Math.max(0, it.r.left - c.x0), r: 0, t: 0, b: 0 }; }
      else if (it.deco) { const b = box(it.n, it.s); sc = sub(ctx, b.c.l, b.c.r, b.c.t); const ik = kidsOf(it.n);
        if (((/flex/.test(it.s.display) && /^row/.test(it.s.flexDirection)) || /grid/.test(it.s.display)) && ik.length > 1) await layoutTable(it.n, it.s, ik, sc, 1); else await flow(it.n, sc); m = b.pad; bfo = sides(it.s); fill = bgOf(it.s);
        if (it.s.alignItems === 'center' && /flex/.test(it.s.display)) va = 'CENTER'; if (/flex/.test(it.s.display) && /column/.test(it.s.flexDirection) && it.s.justifyContent === 'center') va = 'CENTER'; }
      else {
        const b = box(it.n, it.s); const Ls = b.b.left - c.x0, Rs = c.x1 - b.b.right; const narrow = (c.x1 - c.x0) - b.b.width > 4;
        let ov = null; m = { l: 0, r: 0, t: 0, b: 0 };
        if (narrow) { if (Math.abs(Ls - Rs) < 4) ov = 'CENTER'; else if (Ls < Rs) { ov = ALN(it.s) === 'CENTER' ? null : 'LEFT'; m.l = Ls; } else { ov = 'RIGHT'; m.r = Rs; } }
        if (narrow && ov === null) { m.l = Ls; m.r = Rs; }
        sc = sub(ctx, narrow ? c.x0 + m.l : b.c.l, narrow ? c.x1 - m.r : b.c.r, b.b.top, narrow ? { ov, noM: ov ? 1 : 0 } : {});
        if (!narrow) { m.l = Math.max(0, b.b.left - c.x0); m.r = Math.max(0, c.x1 - b.b.right); }
        await flow(it.n, sc);
        const Ts = b.b.top - c.y0, Bs = c.y1 - b.b.bottom; if (Ts < 3) { va = 'TOP'; } else if (Math.abs(Ts - Bs) < 3) va = 'CENTER'; else if (Bs < Ts) { va = 'BOTTOM'; m.b = Math.max(0, Bs); } else { va = 'TOP'; m.t = Math.max(0, Ts); }
        if (va !== 'TOP' && sc.out[0]) sc.out[0].pp = { ...sc.out[0].pp, prev: 0 };
      }
      if (va === 'TOP' && it.n.nodeType === 1 && sc.out[0] && !it.deco) { sc.out[0].pp = { ...sc.out[0].pp, prev: 0 }; }
      cells.push({ ...c, bfo: bfo || {}, fill: fill || null, bf: bfId(bfo, fill || null), m, va, paras: sc.out });
    }
    // 바깥 상자 장식: 가장자리 칸 테두리, 전체 배경
    const edge = (sdC.L || sdC.R || sdC.T || sdC.B || fillC) ? { ...sdC, f: fillC } : null;
    if (edge) for (const c of cells) { if (!c.fill && fillC) c.fill = fillC; }
    const tall = q.b.height > BODYH * .95;
    const xml = tblXml(cells, xs, ys, { inl: !tall, pbk: tall ? 'TABLE' : 'NONE', edge: edge ? { L: sdC.L && { t: sdC.L.t, w: sdC.L.w, c: sdC.L.c }, R: sdC.R && { t: sdC.R.t, w: sdC.R.w, c: sdC.R.c }, T: sdC.T && { t: sdC.T.t, w: sdC.T.w, c: sdC.T.c }, B: sdC.B && { t: sdC.B.t, w: sdC.B.w, c: sdC.B.c }, f: fillC } : null, fill: fillC });
    anchor(ctx, xml, { left: q.p.l, right: q.p.r, top: q.b.top, bottom: q.b.bottom });
  }

  /* ── 문단 XML ── */
  let pid = 0;
  const ppId = pp => PP.get({ al: pp.al || 'LEFT', ls: pp.ls || 100, l: pp.l || 0, r: pp.r || 0, ind: pp.ind || 0, prev: pp.prev || 0, nx: pp.nx || 0, kwn: pp.kwn || 0, kl: pp.kl || 0, tab: pp.tab || 0, wb: pp.wb || 'K' });
  function ser(items, head) { return items.map((it, k) => `<hp:p id="${pid++}" paraPrIDRef="${ppId(it.pp)}" styleIDRef="0" pageBreak="${it.pb ? 1 : 0}" columnBreak="0" merged="0">${k === 0 && head ? head : ''}${it.runs || `<hp:run charPrIDRef="${CH0}"/>`}</hp:p>`).join(''); }

  /* ── 머리말·꼬리말 ── */
  const hdrFtr = (bodyW) => {
    const Wp = bodyW, c1 = Wp * .22, c2 = Wp * .61; const hd = o.head || {}, ft = o.foot || {};
    const cell = (x0, x1, runs, al, bf, mb) => ({ x0, x1, y0: 0, y1: 7 * PXMM, bf, m: { l: 0, r: 0, t: 0, b: mb || 0 }, va: 'BOTTOM', paras: [{ t: 'p', pp: { al, ls: 100 }, runs }] });
    const txt = (t, h, c) => t ? `<hp:run charPrIDRef="${CP.get({ h, c })}"><hp:t>${xe(t)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${TINY}"/>`;
    const lineBf = bfId({ B: { t: 'SOLID', w: '0.2 mm', c: '#888888' } });
    const H = tblXml([cell(0, c1, txt('', 100, '#000000'), 'LEFT', 1), cell(c1, c1 + c2, txt(hd.center, 900, '#555555'), 'CENTER', lineBf, 2 * PXMM), cell(c1 + c2, Wp, txt(hd.right, 800, '#888888'), 'RIGHT', 1, 2 * PXMM)], [0, c1, c1 + c2, Wp], [0, 7 * PXMM], { inl: true });
    const pn = `<hp:run charPrIDRef="${CP.get({ h: 900, c: '#555555' })}"><hp:t>- </hp:t><hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl><hp:t> -</hp:t></hp:run>`;
    const F = tblXml([cell(0, c1, txt('', 100, '#000000'), 'LEFT', 1), { ...cell(c1, c1 + c2, pn, 'CENTER', 1), va: 'CENTER' }, { ...cell(c1 + c2, Wp, txt(ft.right, 800, '#999999'), 'RIGHT', 1), va: 'CENTER' }], [0, c1, c1 + c2, Wp], [0, 6 * PXMM], { inl: true });
    const sl = (x, h, va) => `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${va}" linkListIDRef="0" linkListNextIDRef="0" textWidth="${hu(Wp)}" textHeight="${hu(h)}" hasTextRef="0" hasNumRef="0"><hp:p id="${pid++}" paraPrIDRef="${P0}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${TINY}">${x}<hp:t/></hp:run></hp:p></hp:subList>`;
    return `<hp:run charPrIDRef="${CH0}"><hp:ctrl><hp:header id="${NID()}" applyPageType="BOTH">${sl(H, 14 * PXMM, 'TOP')}</hp:header></hp:ctrl><hp:ctrl><hp:footer id="${NID()}" applyPageType="BOTH">${sl(F, 10 * PXMM, 'CENTER')}</hp:footer></hp:ctrl></hp:run>`;
  };
  const secPr = (land, first) => {
    const mg = land ? { l: 14, r: 14, t: 6, h: 10, b: 5, f: 7 } : { l: 16, r: 16, t: 12, h: 14, b: 6, f: 10 };
    const m = k => Math.round(mg[k] * MM);
    return `<hp:run charPrIDRef="${CH0}"><hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/><hp:visibility hideFirstHeader="${first ? 1 : 0}" hideFirstFooter="${first ? 1 : 0}" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="${first ? 1 : 0}" hideFirstEmptyLine="0" showLineNumber="0"/><hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/><hp:pagePr landscape="${land ? 'NARROWLY' : 'WIDELY'}" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="${m('h')}" footer="${m('f')}" gutter="0" left="${m('l')}" right="${m('r')}" top="${m('t')}" bottom="${m('b')}"/></hp:pagePr><hp:footNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr><hp:endNotePr><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>${['BOTH', 'EVEN', 'ODD'].map(t => `<hp:pageBorderFill type="${t}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`).join('')}</hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run>` + hdrFtr((land ? 269 : 178) * PXMM);
  };

  /* ── 본문 ── */
  const roots = [...doc.body.children].filter(e => vis(e));
  const secs = []; let cur = null, lastB = 0;
  for (const rt of roots) {
    const land = rt.classList.contains('land');
    if (!cur || cur.land !== land) { cur = { land, items: [] }; secs.push(cur); }
    const q = box(rt); const brk = rt.classList.contains('pg') || rt.classList.contains('cover') || !cur.items.length;
    const ctx = { L: q.c.l, R: q.c.r, y: brk ? q.b.top : lastB, out: [], land };
    await block(rt, ST(rt), ctx);
    if (ctx.out.length && cur.items.length && (rt.classList.contains('pg') || rt.classList.contains('cover'))) ctx.out[0].pb = 1;
    cur.items.push(...ctx.out); lastB = q.b.bottom;
  }
  const NS = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';
  const secXml = secs.map((sc, k) => { const items = sc.items.length ? sc.items : [{ t: 'p', pp: {}, runs: '' }]; items[0].pb = 0; return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hs:sec ${NS}>${ser(items, secPr(sc.land, k === 0))}</hs:sec>`; });

  /* ── header.xml ── */
  const LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
  const all = v => LANGS.map(l => `${l.toLowerCase()}="${v}"`).join(' ');
  const bfX = (o, id) => { const sd = (n, b) => `<hh:${n} type="${b ? b.t : 'NONE'}" width="${b ? b.w : '0.1 mm'}" color="${b ? b.c : '#000000'}"/>`; return `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>${sd('leftBorder', o.L)}${sd('rightBorder', o.R)}${sd('topBorder', o.T)}${sd('bottomBorder', o.B)}<hh:diagonal type="NONE" width="0.1 mm" color="#000000"/>${o.f ? `<hc:fillBrush><hc:winBrush faceColor="${o.f}" hatchColor="#000000" alpha="0"/></hc:fillBrush>` : ''}</hh:borderFill>`; };
  const cpX = (o, id) => `<hh:charPr id="${id}" height="${o.h}" textColor="${o.c}" shadeColor="${o.sh || 'none'}" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:fontRef ${all(0)}/><hh:ratio ${all(100)}/><hh:spacing ${all(o.sp || 0)}/><hh:relSz ${all(100)}/><hh:offset ${all(0)}/>${o.i ? '<hh:italic/>' : ''}${o.b ? '<hh:bold/>' : ''}<hh:underline type="${o.u ? 'BOTTOM' : 'NONE'}" shape="SOLID" color="${o.c}"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;
  const tpX = (L, id) => L.length ? `<hh:tabPr id="${id}" autoTabLeft="0" autoTabRight="0">${L.map(p => `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:tabItem pos="${p}" type="LEFT" leader="NONE" unit="HWPUNIT"/></hp:case><hp:default><hh:tabItem pos="${p * 2}" type="LEFT" leader="NONE"/></hp:default></hp:switch>`).join('')}</hh:tabPr>` : `<hh:tabPr id="${id}" autoTabLeft="0" autoTabRight="0"/>`;
  const ppX = (o, id) => { const mg = k => `<hh:margin><hc:intent value="${o.ind * k}" unit="HWPUNIT"/><hc:left value="${o.l * k}" unit="HWPUNIT"/><hc:right value="${o.r * k}" unit="HWPUNIT"/><hc:prev value="${o.prev * k}" unit="HWPUNIT"/><hc:next value="${o.nx * k}" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="PERCENT" value="${o.ls}" unit="HWPUNIT"/>`;
    return `<hh:paraPr id="${id}" tabPrIDRef="${o.tab}" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0"><hh:align horizontal="${o.al}" vertical="BASELINE"/><hh:heading type="NONE" idRef="0" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="${o.wb === 'K' ? 'KEEP_WORD' : 'BREAK_WORD'}" widowOrphan="0" keepWithNext="${o.kwn}" keepLines="${o.kl}" pageBreakBefore="0" lineWrap="BREAK"/><hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${mg(1)}</hp:case><hp:default>${mg(2)}</hp:default></hp:switch><hh:border borderFillIDRef="1" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`; };
  // 쓰인 문단 모양 id 0번이 기본이 되도록 P0 먼저 정해 둠 (ppId로 이미 등록)
  const PPL = PP.L.map((o, i) => ppX({ al: o.al || 'LEFT', ls: o.ls || 100, l: o.l || 0, r: o.r || 0, ind: o.ind || 0, prev: o.prev || 0, nx: o.nx || 0, kwn: o.kwn || 0, kl: o.kl || 0, tab: o.tab || 0, wb: o.wb || 'K' }, i));
  const numb = `<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">${[1, 2, 3, 4, 5, 6, 7].map(l => `<hh:paraHead start="1" level="${l}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">^${l}.</hh:paraHead>`).join('')}</hh:numbering></hh:numberings>`;
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hh:head ${NS} version="1.4" secCnt="${secs.length}"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList><hh:fontfaces itemCnt="7">${LANGS.map(l => `<hh:fontface lang="${l}" fontCnt="1"><hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/></hh:fontface>`).join('')}</hh:fontfaces><hh:borderFills itemCnt="${BF.L.length}">${BF.L.map((o, i) => bfX(o, i + 1)).join('')}</hh:borderFills><hh:charProperties itemCnt="${CP.L.length}">${CP.L.map(cpX).join('')}</hh:charProperties><hh:tabProperties itemCnt="${TP.L.length}">${TP.L.map(tpX).join('')}</hh:tabProperties><hh:paraProperties itemCnt="${PPL.length}">${PPL.join('')}</hh:paraProperties><hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles></hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>`;

  /* ── 묶기 ── */
  const z = new JSZip();
  z.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
  z.file('version.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="1" os="1" xmlVersion="1.4" application="Hancom Office Hangul" appVersion="11, 0, 0, 0"/>');
  z.file('settings.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>');
  z.file('META-INF/container.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/></ocf:rootfiles></ocf:container>');
  z.file('META-INF/manifest.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>');
  const parts = ['Contents/header.xml', ...secXml.map((_, i) => `Contents/section${i}.xml`)];
  z.file('META-INF/container.rdf', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' + parts.map((p, i) => `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="${p}"/></rdf:Description><rdf:Description rdf:about="${p}"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#${i ? 'SectionFile' : 'HeaderFile'}"/></rdf:Description>`).join('') + '<rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description></rdf:RDF>');
  z.file('Contents/header.xml', header);
  secXml.forEach((x, i) => z.file(`Contents/section${i}.xml`, x));
  for (const b of BIN) z.file(`BinData/${b.id}.${b.ext}`, b.bytes);
  const mt = e => e === 'png' ? 'image/png' : 'image/jpeg';
  z.file('Contents/content.hpf', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>${xe(o.title || '')}</opf:title><opf:language>ko</opf:language><opf:meta name="creator" content="text">${xe(o.creator || '')}</opf:meta></opf:metadata><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${secXml.map((_, i) => `<opf:item id="section${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`).join('')}${BIN.map(b => `<opf:item id="${b.id}" href="BinData/${b.id}.${b.ext}" media-type="${mt(b.ext)}" isEmbeded="1"/>`).join('')}<opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="yes"/>${secXml.map((_, i) => `<opf:itemref idref="section${i}" linear="yes"/>`).join('')}</opf:spine></opf:package>`);
  z.file('Preview/PrvText.txt', (doc.body.innerText || '').slice(0, 1000));
  return await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/hwp+zip' });
}
