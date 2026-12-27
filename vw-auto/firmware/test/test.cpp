#include "../src/core.h"
#include <cassert>
int main() {
  uint8_t f[8]; frame(f, 1, 6, 0x0118, 1);
  const uint8_t want[8] = {1, 6, 1, 0x18, 0, 1, 0xC9, 0xF1}; assert(!memcmp(f, want, 8));   // 제조사 설명서의 예문
  float a = 3255.08f, b = 3000.f; uint32_t u, w; memcpy(&u, &a, 4); memcpy(&w, &b, 4);
  uint8_t r[13] = {5, 3, 8, uint8_t(u >> 8), uint8_t(u), uint8_t(u >> 24), uint8_t(u >> 16), uint8_t(w >> 8), uint8_t(w), uint8_t(w >> 24), uint8_t(w >> 16)};
  uint16_t c = crc16(r, 11); r[11] = c; r[12] = c >> 8; float hz, ohm;
  assert(parseReply(r, 13, 5, hz, ohm) && hz == a && ohm == b); assert(!parseReply(r, 13, 4, hz, ohm));
  r[4] ^= 1; assert(!parseReply(r, 13, 5, hz, ohm));                                          // 깨진 응답
  Reading x{1800000000, 3.91f, -85, {{1, 850.123f, 4200}, {2, NAN, NAN}}};
  puts(body("LOG-01", {toJson(x)}).c_str());
  assert(nextSec("{\"ok\":true,\"next\":21600}", 3600) == 21600 && nextSec("{\"ok\":true,\"next\":5}", 3600) == 3600 && nextSec("oops", 3600) == 3600);
}
