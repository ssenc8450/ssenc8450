#pragma once
#include <stdint.h>
// 측정 모듈 고르기: 1 = 다스 VWM100 (센서 3개 + 온도 1개), 0 = Geokon 8960-01C
#define USE_DAS 1
static const uint8_t DAS_ID = 0xA0;          // VWM100 공장 초기 ID (DIP 스위치로 바꿈)
// [Geokon일 때만] 센서 한 개마다 8960-01C 한 대. 여기 적은 주소가 화면의 채널 번호가 됨 (주소가 서로 달라야 함)
static const uint8_t ADDR[] = {1};
static const uint32_t EVERY = 3600;          // 처음 간격(초). 접속한 뒤에는 화면에서 정한 간격을 씀
static const float BATT_MIN = 3.5;           // 이보다 낮으면 전송하지 않고 저장만 함(V)
// 핀: LilyGO T-SIM7080G-S3 회로도(V1.0, 2024-03-29)로 확인. 16~18번은 카메라와 함께 쓰는 핀이라 카메라를 달면 안 됨
static const int MODEM_RX = 4, MODEM_TX = 5, MODEM_PWR = 41, PMU_SDA = 15, PMU_SCL = 7;
static const int RS_RX = 16, RS_TX = 17;     // VWM100: RS232 변환 모듈(MAX3232, 3.3V) / Geokon: RS-485 변환 모듈(3.3V, 자동 방향 전환)
static const int EN_12V = 18;                // 12V 승압 회로 켜기 (HIGH = 켬)
