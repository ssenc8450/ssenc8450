/* 자동계측 서버 (Firebase Functions)
   ingest : 로거 → 서버. 본문을 로거별 비밀키로 서명(HMAC-SHA256)해 보냄. 같은 시각을 다시 보내도 한 번만 저장
   newKey : 화면에서 로거 비밀키 만들기 (등록된 사람만)
   watch  : 1시간마다 값이 끊긴 로거 확인 */
const crypto = require('node:crypto');
const { onRequest, onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('./core.js');
initializeApp();
const db = getFirestore(), REGION = 'asia-northeast3';
const now = () => Math.floor(Date.now() / 1000);

async function store(dev, reads) {
  const ref = db.doc('loggers/' + dev);
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref); if (!snap.exists) return null;
    const L = snap.data(), last = reads.reduce((a, r) => r.t > a.t ? r : a);
    const st = { ...(L.st || {}) }, isNew = !L.last || last.t > L.last.t;
    if (isNew) for (const s of L.sensors || []) {
      const v = C.value(s, last.ch), lv = C.level(s, v), old = st[s.id] || 0;
      if (lv == null) continue;               // 센서를 못 읽었으면 직전 상태 유지
      if (lv > old) tx.set(db.collection('alerts').doc(), { t: last.t, at: now(), dev, site: L.site || '', kind: 'over', no: s.no, lv, v, unit: s.unit || (s.type === 'SG' ? 'MPa' : ''), done: false });
      st[s.id] = lv;
    }
    for (const r of reads) tx.set(ref.collection('reads').doc(String(r.t)), r);
    const up = { seen: now(), lost: false }; if (isNew) { up.last = last; up.st = st; }
    tx.update(ref, up);
    return { ok: true, next: Math.min(86400, Math.max(600, Number(L.every) || 3600)) };
  });
}

exports.ingest = onRequest({ region: REGION, maxInstances: 5, memory: '256MiB' }, async (q, res) => {
  if (q.method !== 'POST') return res.status(405).json({ err: 'method' });
  if (!q.rawBody || q.rawBody.length > 32768) return res.status(413).json({ err: 'size' });
  const p = C.parse(q.body, now());
  if (!p.dev) return res.status(400).json({ err: p.err });
  const key = (await db.doc('keys/' + p.dev).get()).get('secret');
  const want = crypto.createHmac('sha256', key || crypto.randomBytes(32)).update(q.rawBody).digest();
  const got = Buffer.from(String(q.get('x-sig') || ''), 'hex');
  if (!key || got.length !== 32 || !crypto.timingSafeEqual(want, got)) return res.status(401).json({ err: 'sig' });
  const out = await store(p.dev, p.reads);
  return out ? res.json(out) : res.status(404).json({ err: 'logger' });
});

exports.newKey = onCall({ region: REGION, maxInstances: 2 }, async r => {
  const t = r.auth && r.auth.token;
  if (!t || !t.email || !t.email_verified || !(await db.doc('members/' + t.email).get()).exists) throw new HttpsError('permission-denied', '등록된 사용자가 아닙니다');
  const dev = String((r.data || {}).dev || '');
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(dev) || !(await db.doc('loggers/' + dev).get()).exists) throw new HttpsError('not-found', '로거를 먼저 등록하세요');
  const secret = crypto.randomBytes(24).toString('hex');
  await db.doc('keys/' + dev).set({ secret, at: now() });
  return { secret };
});

async function checkLost() {
  const n = now(), q = await db.collection('loggers').get(); let c = 0;
  for (const d of q.docs) {
    const L = d.data(); if (!L.seen || L.lost || n - L.seen < 3 * (Number(L.every) || 3600)) continue;
    const b = db.batch(); b.update(d.ref, { lost: true });
    b.set(db.collection('alerts').doc(), { t: L.seen, at: n, dev: d.id, site: L.site || '', kind: 'lost', done: false });
    await b.commit(); c++;
  }
  return c;
}
exports.watch = onSchedule({ region: REGION, schedule: 'every 60 minutes', timeZone: 'Asia/Seoul' }, checkLost);
