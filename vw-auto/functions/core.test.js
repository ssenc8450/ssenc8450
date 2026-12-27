const test = require('node:test'), A = require('node:assert'), fs = require('node:fs'), C = require('./core.js');
const near = (a, b, e = 1e-6) => A.ok(Math.abs(a - b) < e, `${a} != ${b}`);
test('변형률계 응력', () => near(C.value({ type: 'SG', ch: [1], r0: 800 }, { 1: { hz: 850 } }), 70.37415, 1e-4));
test('하중계 3게이지', () => near(C.value({ type: 'L', ch: [2, 3, 4], r0: 6000, k: .5 }, { 2: { hz: 2400 }, 3: { hz: 2400 }, 4: { hz: 2400 } }), 120));
test('못 읽은 값·초기값 없음', () => { A.equal(C.value({ type: 'SG', ch: [1], r0: 800 }, { 1: { hz: null } }), null); A.equal(C.value({ type: 'SG', ch: [1], r0: null }, { 1: { hz: 850 } }), null); });
test('기준 단계는 부호와 무관', () => { const s = { lim: [60, 80, 100] }; A.deepEqual([10, 61, -81, 101, null].map(v => C.level(s, v)), [0, 1, 2, 3, null]); });
test('써미스터 3000Ω = 25℃', () => near(C.temp(3000), 25, .2));
test('잘못된 전송 거르기', () => {
  const n = 1800000000, ok = { dev: 'LOG-1', reads: [{ t: n, ch: [{ c: 1, hz: 850, ohm: 3000 }, { c: 2, hz: 900, ohm: null, tc: 23.75 }] }] };
  A.equal(C.parse(ok, n).reads[0].ch[1].hz, 850);
  for (const b of [null, {}, { ...ok, dev: 'a/b' }, { ...ok, reads: [] }, { ...ok, reads: [{ t: n + 9999, ch: [] }] }, { ...ok, reads: [{ t: n, ch: [{ c: 'x' }] }] }]) A.ok(C.parse(b, n).err);
});
test('화면과 서버의 계산 코드가 같음', () => A.equal(fs.readFileSync(__dirname + '/../public/core.js', 'utf8'), fs.readFileSync(__dirname + '/core.js', 'utf8')));
