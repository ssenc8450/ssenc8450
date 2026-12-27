# -*- coding: utf-8 -*-
"""(주)신성이앤씨 앱 자료 → NAS 자동 백업

매일 정해진 시각(기본 23시, 한국 시간)에 Firebase 클라우드에서 모든 자료를 받아 NAS에 저장합니다.
  backups/daily/2026-12-23/신성이앤씨_전체백업_2026-12-23.json   ← 앱 [백업 복원]에 그대로 넣을 수 있는 파일
  backups/daily/2026-12-23/계측/...json                            ← 계측 보고서 자료 (현장별)
  backups/daily/2026-12-23/원본/...json                            ← 클라우드 문서 원본 그대로
  backups/daily/2026-12-23/파일목록.json                           ← 그날 클라우드에 있던 첨부파일 목록
  backups/files/...                                                ← 사진·도면·직인·서류 (새로 생긴 것만 받아 쌓음, 지우지 않음)
  보고서폴더/(계측) 공사명 - 시공사/보고서/(N회차)….pdf            ← 앱에서 받은 보고서 파일 (REPORT_DIR)
  backups/backup_log.txt                                           ← 실행 기록
매일 계측 현장 자료가 클라우드에 제때 올라오는지 살펴, 늦은 현장은 메일로 알립니다(동기화 감시).
KEEP_DAYS(기본 60)일이 지난 daily 폴더는 자동으로 지웁니다.

비밀키(key.json)는 NAS 안에만 두세요. 이 파일이 있으면 회사 자료를 모두 읽을 수 있습니다.
"""
import datetime as dt
import json
import os
import re
import shutil
import sys
import time
import traceback
import urllib.parse
from zoneinfo import ZoneInfo

PROJECT = os.environ.get("FB_PROJECT", "program-c8a24")
BUCKET = os.environ.get("FB_BUCKET", "program-c8a24.firebasestorage.app")
COLLECTIONS = [c for c in os.environ.get("FB_COLLECTIONS", "userdata,userdata_backup").split(",") if c]
MAIN_DOC = os.environ.get("MAIN_DOC", "ssenc8450")
KEY = os.environ.get("KEY_FILE", "/app/key.json")
OUT = os.environ.get("BACKUP_DIR", "/backup")
HOUR = int(os.environ.get("BACKUP_HOUR", "23"))
MINUTE = int(os.environ.get("BACKUP_MINUTE", "0"))
KEEP_DAYS = int(os.environ.get("KEEP_DAYS", "60"))
RUN_ON_START = os.environ.get("RUN_ON_START", "0") == "1"
TZ = ZoneInfo(os.environ.get("TZ", "Asia/Seoul"))
# 메일 알림 (mail.env 에 넣음 — 비밀번호가 들어 있으니 NAS 안에만 둘 것)
MAIL_TO = os.environ.get("MAIL_TO", "").strip()
MAIL_USER = os.environ.get("MAIL_USER", "").strip()
MAIL_PASS = os.environ.get("MAIL_PASS", "").strip()
MAIL_LOGIN = os.environ.get("MAIL_LOGIN", "").strip()  # 접속 아이디가 주소와 다를 때만
SMTP_HOST = os.environ.get("SMTP_HOST", "smtp.daum.net")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "465"))
MAIL_ON = os.environ.get("MAIL_ON", "all")  # all = 매일 / fail = 실패할 때만 / off
RUNLOG = []
WARN = []   # 동기화 감시 경고 (메일 맨 위에)
# 보고서 보관 폴더 (docker-compose 에서 NAS 공유 폴더를 /reports 로 연결). 연결 안 했으면 backups/계측보고서
REPORT_DIR = os.environ.get("REPORT_DIR", "/reports")
# 동기화 감시: 측정 주기(일) + 이 일수가 지나도록 클라우드에 새 자료가 없으면 경고
SYNC_GRACE = int(os.environ.get("SYNC_GRACE_DAYS", "3"))

# 앱 [백업 복원]이 받는 항목 (index.html SSENC_BACKUP_KEYS 와 같음 — 그 밖의 항목도 함께 넣어 둠)
FS = "https://firestore.googleapis.com/v1/projects/%s/databases/(default)/documents/" % PROJECT
GCS = "https://storage.googleapis.com/storage/v1/b/%s/o" % urllib.parse.quote(BUCKET, safe="")


def now():
    return dt.datetime.now(TZ)


def log(msg):
    line = "[%s] %s" % (now().strftime("%Y-%m-%d %H:%M:%S"), msg)
    print(line, flush=True)
    RUNLOG.append(line)
    try:
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, "backup_log.txt"), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def session():
    from google.oauth2 import service_account
    from google.auth.transport.requests import AuthorizedSession
    cred = service_account.Credentials.from_service_account_file(KEY, scopes=[
        "https://www.googleapis.com/auth/datastore",
        "https://www.googleapis.com/auth/devstorage.read_only",
    ])
    return AuthorizedSession(cred)


def val(v):
    """Firestore 값 → 파이썬 값"""
    if "stringValue" in v: return v["stringValue"]
    if "integerValue" in v: return int(v["integerValue"])
    if "doubleValue" in v: return v["doubleValue"]
    if "booleanValue" in v: return v["booleanValue"]
    if "nullValue" in v: return None
    if "timestampValue" in v: return v["timestampValue"]
    if "mapValue" in v: return {k: val(x) for k, x in (v["mapValue"].get("fields") or {}).items()}
    if "arrayValue" in v: return [val(x) for x in (v["arrayValue"].get("values") or [])]
    for k in ("referenceValue", "bytesValue"):
        if k in v: return v[k]
    if "geoPointValue" in v: return v["geoPointValue"]
    return None


def get_json(s, url, **kw):
    for n in range(4):
        r = s.get(url, timeout=120, **kw)
        if r.status_code == 200:
            return r.json()
        if r.status_code in (429, 500, 502, 503, 504) and n < 3:
            time.sleep(5 * (n + 1)); continue
        raise RuntimeError("%s → HTTP %s %s" % (url.split("?")[0], r.status_code, r.text[:300]))


UPD = {}  # 문서 이름 → 클라우드 마지막 수정 시각


def list_docs(s, col):
    docs, tok = {}, None
    while True:
        p = {"pageSize": 300}
        if tok: p["pageToken"] = tok
        j = get_json(s, FS + urllib.parse.quote(col), params=p)
        for d in j.get("documents") or []:
            nm = d["name"].rsplit("/", 1)[1]
            docs[nm] = {k: val(x) for k, x in (d.get("fields") or {}).items()}
            UPD[col + "/" + nm] = d.get("updateTime") or ""
        tok = j.get("nextPageToken")
        if not tok: return docs


def wjson(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def safe(name):
    return "".join(c if c not in '\\:*?"<>|' else "_" for c in name)


def msr_join(docs, did):
    """계측 자료: 큰 문서는 {id}, {id}_p1, _p2 … 로 나뉘어 있음 → 합쳐서 JSON 으로"""
    d = docs.get(did) or {}
    n = int(d.get("n") or 1)
    s = (d.get("d") or "") + "".join((docs.get("%s_p%d" % (did, k)) or {}).get("d") or "" for k in range(1, n))
    try:
        return json.loads(s) if s else None
    except Exception:
        return {"_parse_error": True, "raw": s}


def backup_storage(s, day_dir):
    base = os.path.join(OUT, "files")
    items, tok = [], None
    while True:
        p = {"maxResults": 1000, "fields": "items(name,size,md5Hash,updated),nextPageToken"}
        if tok: p["pageToken"] = tok
        j = get_json(s, GCS, params=p)
        items += j.get("items") or []
        tok = j.get("nextPageToken")
        if not tok: break
    new = 0
    for it in items:
        dst = os.path.join(base, *[safe(x) for x in it["name"].split("/") if x not in ("", ".", "..")])
        if os.path.exists(dst) and os.path.getsize(dst) == int(it.get("size") or -1):
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        r = s.get(GCS + "/" + urllib.parse.quote(it["name"], safe="") + "?alt=media", timeout=300, stream=True)
        if r.status_code != 200:
            log("  첨부파일 받기 실패: %s (HTTP %s)" % (it["name"], r.status_code)); continue
        with open(dst + ".tmp", "wb") as f:
            for ch in r.iter_content(1 << 16): f.write(ch)
        os.replace(dst + ".tmp", dst)
        new += 1
    wjson(os.path.join(day_dir, "파일목록.json"), items)
    try:
        keep_reports(items, base)
    except Exception as e:
        log("  보고서 폴더 정리 실패: %s" % e)
    return len(items), new


RPT = re.compile(r"^sitephotos/[^/]+/rpt__(.+?)__(.+)$")


def keep_reports(items, base):
    """앱에서 받은 보고서(rpt__폴더__파일) → 보고서폴더/폴더/보고서/파일 (같은 크기면 건너뜀, 바뀌었으면 덮어씀)"""
    root = REPORT_DIR if os.path.isdir(REPORT_DIR) else os.path.join(OUT, "계측보고서")
    n = 0
    for it in items:
        m = RPT.match(it["name"])
        if not m: continue
        src = os.path.join(base, *[safe(x) for x in it["name"].split("/") if x not in ("", ".", "..")])
        if not os.path.exists(src): continue
        folder, fname = safe(m.group(1)).strip(" ."), safe(m.group(2)).strip(" .")
        if not folder or not fname or ".." in folder or ".." in fname: continue
        dst = os.path.join(root, folder, "보고서", fname)
        if os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src): continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(src, dst + ".tmp"); os.replace(dst + ".tmp", dst)
        log("  보고서 보관: %s/보고서/%s" % (folder, fname)); n += 1
    if n: log("  보고서 파일 %d개를 %s 에 넣음" % (n, root))


def ms_to_dt(v):
    try:
        return dt.datetime.fromtimestamp(int(v) / 1000, TZ)
    except Exception:
        return None


def sync_watch(docs, g):
    """계측 현장마다: 측정 주기 + SYNC_GRACE 일이 지나도록 클라우드에 새 자료가 없으면 경고"""
    gd = msr_join(docs, g) or {}
    idx = gd.get("idx") or {}
    today = now().date()
    for sid in idx:
        d = msr_join(docs, g + "_s_" + sid)
        if not isinstance(d, dict) or "site" not in d: continue
        site = d.get("site") or {}
        if site.get("closed"): continue
        name = site.get("name") or site.get("title") or sid
        per = 31 if site.get("rkind") == "month" else int(float(site.get("freq") or 7) or 7)
        at = ms_to_dt((docs.get(g + "_s_" + sid) or {}).get("at") or idx.get(sid))
        dev = (docs.get(g + "_s_" + sid) or {}).get("dev") or ""
        dates = sorted(r.get("date") for r in (d.get("reads") or []) if r.get("date"))
        last = dates[-1] if dates else None
        if not at: continue
        gap = (today - at.date()).days
        if gap > per + SYNC_GRACE:
            WARN.append("%s: 클라우드에 %d일째 새 자료 없음 (마지막 저장 %s%s, 마지막 측정일 %s, 측정 주기 %d일)"
                        % (name, gap, at.strftime("%m-%d %H:%M"), (" · " + dev) if dev else "", last or "없음", per))


def prune():
    root = os.path.join(OUT, "daily")
    if not os.path.isdir(root): return 0
    cut = now().date() - dt.timedelta(days=KEEP_DAYS)
    n = 0
    for name in os.listdir(root):
        try:
            d = dt.date.fromisoformat(name)
        except ValueError:
            continue
        if d < cut:
            shutil.rmtree(os.path.join(root, name), ignore_errors=True); n += 1
    return n


def run_once(s=None):
    t0 = time.time()
    ymd = now().strftime("%Y-%m-%d")
    day = os.path.join(OUT, "daily", ymd)
    log("백업 시작 → %s" % day)
    s = s or session()
    os.makedirs(day, exist_ok=True)
    total = 0
    for col in COLLECTIONS:
        try:
            docs = list_docs(s, col)
        except Exception as e:
            log("  %s 읽기 실패: %s" % (col, e)); continue
        for did, f in docs.items():
            wjson(os.path.join(day, "원본", col, safe(did) + ".json"), f)
        total += len(docs)
        log("  %s: 문서 %d개" % (col, len(docs)))
        if col != "userdata": continue
        main = docs.get(MAIN_DOC)
        if main:
            data = {k: v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) for k, v in main.items() if v is not None}
            wjson(os.path.join(day, "신성이앤씨_전체백업_%s.json" % ymd),
                  {"_version": 1, "_exportedAt": now().isoformat(), "_company": "(주)신성이앤씨", "_source": "NAS 자동백업", "data": data})
            log("  현장관리 앱 자료: %d개 항목" % len(data))
        else:
            log("  ⚠ userdata/%s 문서를 찾지 못함" % MAIN_DOC)
        g = MAIN_DOC + "_msr"
        if g in docs:
            wjson(os.path.join(day, "계측", "회사설정_현장목록.json"), msr_join(docs, g))
            sites = [d for d in docs if d.startswith(g + "_s_") and not re.search(r"_p\d+$", d)]
            for d in sites:
                wjson(os.path.join(day, "계측", "현장_" + safe(d[len(g + "_s_"):]) + ".json"), msr_join(docs, d))
            log("  계측 보고서 자료: 현장 %d곳" % len(sites))
            try:
                sync_watch(docs, g)
                log("  동기화 감시: %s" % ("이상 없음" if not WARN else "확인 필요 %d곳" % len(WARN)))
            except Exception as e:
                log("  동기화 감시 실패: %s" % e)
    try:
        n, new = backup_storage(s, day)
        log("  첨부파일: 클라우드 %d개, 새로 받은 것 %d개" % (n, new))
    except Exception as e:
        log("  첨부파일 백업 실패: %s" % e)
    gone = prune()
    if gone: log("  %d일 지난 백업 %d개 삭제" % (KEEP_DAYS, gone))
    log("백업 끝 (문서 %d개, %.0f초)" % (total, time.time() - t0))


def send_mail(ok, ymd):
    if MAIL_ON == "off" or not (MAIL_TO and MAIL_USER and MAIL_PASS):
        return
    if MAIL_ON == "fail" and ok and not WARN:
        return
    import smtplib
    from email.mime.text import MIMEText
    from email.header import Header
    subj = ("✅ 신성이앤씨 백업 완료 " if ok else "⚠️ 신성이앤씨 백업 실패 ") + ymd + (" · 동기화 확인 %d곳" % len(WARN) if WARN else "")
    head = ""
    if WARN:
        head = ("■ 동기화 확인 필요 — 아래 현장은 측정 주기가 지났는데 클라우드에 새 자료가 없습니다.\n"
                "  측정을 했다면 그 자료가 휴대폰·태블릿에만 있을 수 있습니다. 측정한 기기에서 앱을 열어\n"
                "  [계측관리] → 관리자 → [☁ 지금 동기화]를 눌러 주세요. (측정을 쉬는 중이면 무시하세요)\n\n  - "
                + "\n  - ".join(WARN) + "\n\n")
    body = head + "\n".join(RUNLOG) + "\n\n백업 위치: NAS 공유 폴더 > docker > ssenc-backup > backups > daily > " + ymd
    m = MIMEText(body, "plain", "utf-8")
    m["Subject"] = Header(subj, "utf-8")
    m["From"] = MAIL_USER
    m["To"] = MAIL_TO
    try:
        if SMTP_PORT == 465:
            sv = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=60)
        else:
            sv = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=60); sv.starttls()
        try:
            sv.login(MAIL_LOGIN or MAIL_USER, MAIL_PASS)
        except smtplib.SMTPAuthenticationError:
            # 다음 메일은 '@daum.net' 없는 아이디로 접속하기도 함 → 한 번 더
            if MAIL_LOGIN or "@" not in MAIL_USER: raise
            sv.quit()
            sv = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=60) if SMTP_PORT == 465 else smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=60)
            if SMTP_PORT != 465: sv.starttls()
            sv.login(MAIL_USER.split("@")[0], MAIL_PASS)
        sv.sendmail(MAIL_USER, [x.strip() for x in MAIL_TO.split(",") if x.strip()], m.as_string())
        sv.quit()
        log("  알림 메일 보냄 → %s" % MAIL_TO)
    except Exception as e:
        log("  ⚠ 알림 메일 보내기 실패: %s (mail.env 의 주소·앱 비밀번호, 다음 메일 SMTP 사용 설정 확인)" % e)


def run_and_report():
    del RUNLOG[:]
    del WARN[:]
    ymd = now().strftime("%Y-%m-%d")
    ok = True
    try:
        run_once()
    except Exception:
        ok = False
        log("백업 실패:\n" + traceback.format_exc())
    if any("실패" in l or "⚠" in l for l in RUNLOG):
        ok = False
    send_mail(ok, ymd)


def next_run():
    n = now()
    t = n.replace(hour=HOUR, minute=MINUTE, second=0, microsecond=0)
    return t if t > n else t + dt.timedelta(days=1)


def main():
    if not os.path.exists(KEY):
        log("⚠ 비밀키 파일이 없습니다: %s (설치방법 2단계 참고)" % KEY); time.sleep(3600); sys.exit(1)
    if "--test-mail" in sys.argv:
        del RUNLOG[:]; log("메일 알림 시험입니다."); send_mail(True, now().strftime("%Y-%m-%d")); return
    if RUN_ON_START or "--now" in sys.argv:
        run_and_report()
        if "--now" in sys.argv: return
    while True:
        t = next_run()
        log("다음 백업: %s" % t.strftime("%Y-%m-%d %H:%M"))
        while now() < t:
            time.sleep(min(600, max(1, (t - now()).total_seconds())))
        run_and_report()


if __name__ == "__main__":
    main()
