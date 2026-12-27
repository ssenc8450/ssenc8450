// 하드웨어와 상관없는 부분: Modbus 문장, 값 읽기, 전송 문장. PC에서도 시험함 (firmware/test/test.cpp)
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>

struct Ch { int c; float hz; float ohm; };                          // 못 읽으면 NAN
struct Reading { uint32_t t; float batt; int rssi; std::vector<Ch> ch; };

inline uint16_t crc16(const uint8_t *p, size_t n) {
  uint16_t c = 0xFFFF;
  while (n--) { c ^= *p++; for (int i = 0; i < 8; i++) c = c & 1 ? (c >> 1) ^ 0xA001 : c >> 1; }
  return c;
}
// fn 0x06 = 한 칸 쓰기(측정 시작), 0x03 = 읽기
inline void frame(uint8_t o[8], uint8_t addr, uint8_t fn, uint16_t reg, uint16_t v) {
  o[0] = addr; o[1] = fn; o[2] = reg >> 8; o[3] = reg; o[4] = v >> 8; o[5] = v;
  uint16_t c = crc16(o, 6); o[6] = c; o[7] = c >> 8;
}
inline bool crcOk(const uint8_t *p, size_t n) { return n >= 4 && crc16(p, n - 2) == (uint16_t)(p[n - 2] | p[n - 1] << 8); }
// Geokon 8960-01C: 32비트 실수를 앞뒤 16비트가 바뀐 순서로 보냄
inline float f32(const uint8_t *d) { uint32_t u = (uint32_t)d[2] << 24 | (uint32_t)d[3] << 16 | (uint32_t)d[0] << 8 | d[1]; float f; memcpy(&f, &u, 4); return f; }
// 0x0100부터 4칸 읽은 응답 → Hz, 저항
inline bool parseReply(const uint8_t *p, size_t n, uint8_t addr, float &hz, float &ohm) {
  if (n != 13 || p[0] != addr || p[1] != 0x03 || p[2] != 8 || !crcOk(p, n)) return false;
  hz = f32(p + 3); ohm = f32(p + 7);
  if (!(hz >= 100 && hz <= 10000)) hz = NAN;
  if (!(ohm > 0 && ohm < 1e7)) ohm = NAN;
  return true;
}
inline std::string num(float v, int d) { if (!isfinite(v)) return "null"; char b[32]; snprintf(b, sizeof b, "%.*f", d, v); return b; }
inline std::string toJson(const Reading &r) {
  std::string s = "{\"t\":" + std::to_string(r.t) + ",\"batt\":" + num(r.batt, 2) + ",\"rssi\":" + (r.rssi ? std::to_string(r.rssi) : "null") + ",\"ch\":[";
  for (size_t i = 0; i < r.ch.size(); i++) s += (i ? "," : "") + std::string("{\"c\":") + std::to_string(r.ch[i].c) + ",\"hz\":" + num(r.ch[i].hz, 3) + ",\"ohm\":" + num(r.ch[i].ohm, 1) + "}";
  return s + "]}";
}
inline std::string body(const char *dev, const std::vector<std::string> &reads) {
  std::string s = std::string("{\"dev\":\"") + dev + "\",\"reads\":[";
  for (size_t i = 0; i < reads.size(); i++) s += (i ? "," : "") + reads[i];
  return s + "]}";
}
// 서버 응답 {"ok":true,"next":3600} 에서 다음 간격(초)
inline uint32_t nextSec(const std::string &s, uint32_t def) {
  if (s.find("\"ok\":true") == std::string::npos) return def;
  size_t p = s.find("\"next\":"); if (p == std::string::npos) return def;
  long v = atol(s.c_str() + p + 7); return v >= 600 && v <= 86400 ? v : def;
}
