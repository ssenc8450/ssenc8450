/* 진동현 계산·검사 공통 코드. 서버(functions/)와 화면(public/)이 같은 파일을 씀 — 고치면 tools/build.sh 로 복사
   계측기 s: {no, type:'SG'|'L'|'X', ch:[채널번호], r0, k, e, unit, lim:[1차,2차,3차]}
   변형률계 응력(MPa) = (Hz²/1000 − 초기Hz²/1000) × 게이지 계수 × 탄성계수 / 10⁶
   하중계·기타       = 계수 × (초기 평균 10³Hz² − 현재 평균 10³Hz²) */
(function (g, f) { if (typeof module === 'object') module.exports = f(); else g.VW = f(); })(this, function () {
  const fin = v => typeof v === 'number' && Number.isFinite(v);
  const dg = h => h * h / 1000;
  // 써미스터 3kΩ (25℃) 표준식
  function temp(ohm) { if (!(ohm > 0)) return null; const l = Math.log(ohm), t = 1 / (1.4051e-3 + 2.369e-4 * l + 1.019e-7 * l ** 3) - 273.2; return t > -60 && t < 150 ? Math.round(t * 10) / 10 : null; }
  const hzOf = (s, ch) => s.ch.map(c => { const x = ch && ch[c]; return x && fin(x.hz) && x.hz > 0 ? x.hz : null; });
  function value(s, ch) {
    const hz = hzOf(s, ch); if (!hz.length || hz.some(h => h == null) || !fin(s.r0)) return null;
    if (s.type === 'SG') return (dg(hz[0]) - dg(s.r0)) * (fin(s.k) ? s.k : 4.062) * (fin(s.e) ? s.e : 210000) / 1e6;
    return fin(s.k) ? s.k * (s.r0 - hz.reduce((a, h) => a + dg(h), 0) / hz.length) : null;
  }
  // 0 정상 · 1~3 기준 초과 · null 판정 불가
  function level(s, v) { if (v == null) return null; const a = Math.abs(v); let n = 0; (s.lim || []).forEach((x, i) => { if (fin(x) && a > x) n = i + 1; }); return n; }
  const base = (s, ch) => { const hz = hzOf(s, ch); return hz.some(h => h == null) || !hz.length ? null : s.type === 'SG' ? hz[0] : hz.reduce((a, h) => a + dg(h), 0) / hz.length; };
  // 로거가 보낸 내용 검사. 잘못된 값은 이유를 돌려줌
  function parse(b, now) {
    if (!b || typeof b !== 'object' || !/^[A-Za-z0-9_-]{3,40}$/.test(b.dev || '')) return { err: 'dev' };
    if (!Array.isArray(b.reads) || !b.reads.length || b.reads.length > 50) return { err: 'reads' };
    const reads = [];
    for (const r of b.reads) {
      if (!r || !Number.isInteger(r.t) || r.t < 1735689600 || r.t > now + 600 || !Array.isArray(r.ch) || r.ch.length > 32) return { err: 'read' };
      const ch = {};
      for (const c of r.ch) {
        if (!c || !Number.isInteger(c.c) || c.c < 1 || c.c > 247) return { err: 'ch' };
        ch[c.c] = { hz: fin(c.hz) && c.hz >= 100 && c.hz <= 10000 ? c.hz : null, tp: fin(c.tc) && c.tc > -60 && c.tc < 150 ? Math.round(c.tc * 10) / 10 : fin(c.ohm) ? temp(c.ohm) : null };
      }
      reads.push({ t: r.t, ch, batt: fin(r.batt) ? r.batt : null, rssi: fin(r.rssi) ? r.rssi : null });
    }
    return { dev: b.dev, reads };
  }
  return { dg, temp, value, level, base, hzOf, parse };
});
