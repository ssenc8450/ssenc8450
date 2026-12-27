// 진동현 자동계측 로거: 깨어남 → 센서 측정 → 저장 → 통신사망으로 전송 → 잠자기
#define XPOWERS_CHIP_AXP2101
#include <Arduino.h>
#include <ArduinoHttpClient.h>
#include <LittleFS.h>
#include <TinyGsmClient.h>
#include <Wire.h>
#include <driver/gpio.h>
#include <XPowersLib.h>
#include <esp_sleep.h>
#include <esp_timer.h>
#include <mbedtls/md.h>
#include <sys/time.h>
#include <time.h>
#include "config.h"
#include "core.h"
#include "secrets.h"

RTC_DATA_ATTR uint32_t every = EVERY;
RTC_NOINIT_ATTR uint32_t stuck;                       // 멈춰서 다시 켜졌다는 표시
static const uint32_t STUCK = 0x57A11ED5, MIN_TIME = 1735689600, QMAX = 1000000;
XPowersPMU pmu;
TinyGsm modem(Serial1);
TinyGsmClientSecure net(modem);

static void sleepNow() {
  digitalWrite(EN_12V, LOW); gpio_hold_en((gpio_num_t)EN_12V);   // 자는 동안에도 12V가 켜지지 않게 붙잡아 둠
  pmu.disableDC3(); pmu.disableDC5(); pmu.disableBLDO1();          // 모뎀, 변환 모듈, 신호 변환 전원 끄기
  Serial.printf("sleep %u s\n", (unsigned)every); Serial.flush();
  esp_sleep_enable_timer_wakeup((uint64_t)every * 1000000ULL);
  esp_deep_sleep_start();
}
// 제조사 예제와 같은 전원 설정. DC1은 ESP32 전원이라 건드리지 않음
static void powerSetup() {
  pmu.disableDC2(); pmu.disableDC4(); pmu.disableALDO1(); pmu.disableALDO2(); pmu.disableALDO3(); pmu.disableALDO4();
  pmu.disableBLDO2(); pmu.disableCPUSLDO(); pmu.disableDLDO1(); pmu.disableDLDO2();
  pmu.setBLDO1Voltage(3300); pmu.enableBLDO1();        // 모뎀과 ESP32 사이 신호 변환. 꺼지면 통신 안 됨
  pmu.setDC5Voltage(3300); pmu.enableDC5();            // DC5 단자: RS232 변환 모듈 전원
  pmu.disableTSPinMeasure();                           // 배터리 온도센서가 없어 끄지 않으면 충전이 안 됨
  pmu.setChargerConstantCurr(XPOWERS_AXP2101_CHG_CUR_500MA);
  pmu.setChargeTargetVoltage(XPOWERS_AXP2101_CHG_VOL_4V2);
  pmu.enableBattDetection(); pmu.enableBattVoltageMeasure();
}
static void onStuck(void *) { stuck = STUCK; esp_restart(); }

#if USE_DAS
static float dasAsk(int ch) {
  std::string q = dasCmd(DAS_ID, ch);
  for (int k = 0; k < 2; k++) {
    while (Serial2.available()) Serial2.read();
    Serial2.print(q.c_str());
    std::string a; uint32_t t = millis();
    while (millis() - t < 6000 && a.size() < 256) {   // 설명서: 진동현 읽기에 3초 이상 필요
      if (!Serial2.available()) { delay(1); continue; }
      char c = Serial2.read(); a += c;
      if (c == '\n' && a.find('=') != std::string::npos) break;
    }
    float v = dasValue(a, ch);
    if (isfinite(v)) return v;
    Serial.printf("ch%d no value: %s\n", ch, a.c_str());
  }
  return NAN;
}
static void measureAll(Reading &r) {
  float tc = dasAsk(0);                               // 온도는 1개뿐. 1번 채널 센서의 온도선을 연결
  for (int c = 1; c <= 3; c++) r.ch.push_back({c, dasAsk(c), NAN, c == 1 ? tc : NAN});
}
#else
static bool ask(const uint8_t *q, uint8_t *a, size_t n, uint32_t ms) {
  while (Serial2.available()) Serial2.read();
  Serial2.write(q, 8); Serial2.flush();
  size_t i = 0; uint32_t t = millis();
  while (i < n && millis() - t < ms) { if (Serial2.available()) a[i++] = Serial2.read(); else delay(1); }
  return i == n && crcOk(a, n);
}
static Ch measure(uint8_t addr) {
  Ch c{addr, NAN, NAN, NAN}; uint8_t q[8], a[13];
  for (int k = 0; k < 3; k++) {
    frame(q, addr, 0x06, 0x0118, 1);
    if (!ask(q, a, 8, 300) || memcmp(q, a, 8)) continue;
    delay(500);                                       // 설명서: 값이 준비되기까지 370ms
    frame(q, addr, 0x03, 0x0100, 4);
    if (ask(q, a, 13, 300) && parseReply(a, 13, addr, c.hz, c.ohm) && isfinite(c.hz)) break;
  }
  return c;
}
static void measureAll(Reading &r) { for (uint8_t x : ADDR) r.ch.push_back(measure(x)); }
#endif
static bool modemOn() {
  pmu.setDC3Voltage(3000); pmu.enableDC3();
  pinMode(MODEM_PWR, OUTPUT);
  Serial1.begin(115200, SERIAL_8N1, MODEM_RX, MODEM_TX);
  for (int k = 0; k < 3; k++) {
    digitalWrite(MODEM_PWR, LOW); delay(100); digitalWrite(MODEM_PWR, HIGH); delay(1000); digitalWrite(MODEM_PWR, LOW);
    if (modem.testAT(6000L)) return true;
  }
  return false;
}
static bool connectNet() {
  if (!modemOn() || !modem.init()) return false;
  modem.setNetworkMode(38);                           // LTE만
  modem.setPreferredMode(3);                          // LTE-M과 NB-IoT 둘 다
  return modem.waitForNetwork(120000L) && modem.gprsConnect(APN);
}
static bool syncTime() {
  int y, mo, d, h, mi, s; float tz;
  if (!modem.getNetworkTime(&y, &mo, &d, &h, &mi, &s, &tz) || y < 2025) return false;
  setenv("TZ", "UTC0", 1); tzset();
  struct tm t = {}; t.tm_year = y - 1900; t.tm_mon = mo - 1; t.tm_mday = d; t.tm_hour = h; t.tm_min = mi; t.tm_sec = s;
  timeval tv = {mktime(&t) - (time_t)(tz * 3600), 0};
  return settimeofday(&tv, nullptr) == 0;
}
static void save(const Reading &r) {
  File f = LittleFS.open("/q", "a"); if (!f) return;
  if (f.size() < QMAX) f.println(toJson(r).c_str());
  f.close();
}
static std::string sign(const std::string &b) {
  uint8_t m[32]; char h[65];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), (const uint8_t *)DEV_KEY, strlen(DEV_KEY), (const uint8_t *)b.data(), b.size(), m);
  for (int i = 0; i < 32; i++) sprintf(h + i * 2, "%02x", m[i]);
  return h;
}
static bool post(const std::string &b) {
  HttpClient http(net, HOST, 443); http.setHttpResponseTimeout(30000);
  std::string sg = sign(b);
  http.beginRequest();
  if (http.post(PATH_)) return false;
  http.sendHeader("Content-Type", "application/json");
  http.sendHeader("Content-Length", (int)b.size());
  http.sendHeader("X-Sig", sg.c_str());
  http.beginBody(); http.write((const uint8_t *)b.data(), b.size()); http.endRequest();
  int code = http.responseStatusCode(); std::string r = http.responseBody().c_str(); http.stop();
  Serial.printf("server %d %s\n", code, r.c_str());
  if (code != 200 || r.find("\"ok\":true") == std::string::npos) return false;
  every = nextSec(r, every); return true;
}
// 못 보낸 값까지 차례로 전송. 서버가 받았다고 답한 곳까지만 지움
static void sendAll() {
  uint32_t pos = 0; { File p = LittleFS.open("/pos"); if (p) { pos = p.parseInt(); p.close(); } }
  File f = LittleFS.open("/q"); if (!f) return;
  size_t size = f.size(); if (pos > size) pos = 0;
  f.seek(pos);
  while (f.position() < size) {
    std::vector<std::string> v; size_t n = 0;
    while (f.position() < size && v.size() < 40 && n < 16000) {
      String s = f.readStringUntil('\n'); s.trim();
      if (s.startsWith("{") && s.endsWith("}")) { v.push_back(s.c_str()); n += s.length(); }  // 쓰다 끊긴 줄은 버림
    }
    if (!v.empty() && !post(body(DEV_ID, v))) { f.close(); return; }
    File p = LittleFS.open("/pos", "w"); p.print(f.position()); p.close();
  }
  f.close(); LittleFS.remove("/q"); LittleFS.remove("/pos");
}
void setup() {
  Serial.begin(115200); Serial.setTxTimeoutMs(0);     // USB가 안 꽂혀 있어도 멈추지 않게
  pinMode(EN_12V, OUTPUT); digitalWrite(EN_12V, LOW); gpio_hold_dis((gpio_num_t)EN_12V);
  bool hasPmu = pmu.begin(Wire, AXP2101_SLAVE_ADDRESS, PMU_SDA, PMU_SCL);
  if (stuck == STUCK) { stuck = 0; sleepNow(); }      // 멈췄던 경우: 전원을 끄고 다음 차례까지 쉼
  esp_timer_handle_t h; esp_timer_create_args_t a = {}; a.callback = onStuck;
  if (esp_timer_create(&a, &h) == ESP_OK) esp_timer_start_once(h, 6ULL * 60 * 1000000);
  if (hasPmu) { powerSetup(); delay(200); }
  LittleFS.begin(true);

  Reading r; r.batt = hasPmu && pmu.isBatteryConnect() ? pmu.getBattVoltage() / 1000.0f : NAN; r.rssi = 0;
  digitalWrite(EN_12V, HIGH); delay(3000);
  Serial2.begin(115200, SERIAL_8N1, RS_RX, RS_TX);
  uint32_t at = millis();
  measureAll(r);
  for (const Ch &c : r.ch) Serial.printf("ch%d %.2f Hz %.0f ohm %.1f C\n", c.c, c.hz, c.ohm, c.tc);
  Serial2.end(); pinMode(RS_TX, INPUT); pinMode(RS_RX, INPUT); digitalWrite(EN_12V, LOW); pmu.disableDC5();

  uint32_t now = time(nullptr); bool timed = now > MIN_TIME, low = isfinite(r.batt) && r.batt < BATT_MIN;
  if (timed) { r.t = now - (millis() - at) / 1000; }
  if (timed && low) save(r);
  if (!low) {
    bool on = connectNet();
    if (on) {
      syncTime(); int q = modem.getSignalQuality(); if (q > 0 && q < 32) r.rssi = -113 + 2 * q;
      if (!timed) { now = time(nullptr); timed = now > MIN_TIME; r.t = now - (millis() - at) / 1000; }
    }
    if (timed) save(r);
    if (on) sendAll();
    modem.poweroff();
  }
  sleepNow();
}
void loop() {}
