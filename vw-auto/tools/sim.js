#!/usr/bin/env node
/* 가상 로거: 부품이 오기 전에 서버를 시험. 쓰는 법: node tools/sim.js <서버주소> <로거ID> <비밀키> [몇 번] [첫 Hz] */
const crypto = require('node:crypto'), [, , url, dev, key, n = '1', hz = '850'] = process.argv;
if (!key) { console.error('node tools/sim.js <서버주소> <로거ID> <비밀키> [몇 번] [첫 Hz]'); process.exit(1); }
const t0 = Math.floor(Date.now() / 1000), reads = Array.from({ length: +n }, (_, i) => ({ t: t0 - (n - 1 - i) * 3600, batt: 3.9, rssi: -85,
  ch: [{ c: 1, hz: +hz + i, ohm: 4200 }, ...[2, 3, 4].map(c => ({ c, hz: 2400 + c, ohm: 4200 }))] }));
(async () => { for (let i = 0; i < reads.length; i += 50) {
  const body = JSON.stringify({ dev, reads: reads.slice(i, i + 50) });
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sig': crypto.createHmac('sha256', key).update(body).digest('hex') }, body });
  console.log(r.status, await r.text()); if (!r.ok) process.exitCode = 1; } })();
