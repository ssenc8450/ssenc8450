#pragma once
#include <stdint.h>
// 센서 한 개마다 8960-01C 한 대. 여기 적은 주소가 화면의 채널 번호가 됨 (주소가 서로 달라야 함)
static const uint8_t ADDR[] = {1};
static const uint32_t EVERY = 3600;          // 처음 간격(초). 접속한 뒤에는 화면에서 정한 간격을 씀
static const float BATT_MIN = 3.35;          // 이보다 낮으면 전송하지 않고 저장만 함(V)
// 핀: 구입한 기판의 핀 배치도와 꼭 맞춰 볼 것
static const int MODEM_RX = 4, MODEM_TX = 5, MODEM_PWR = 41, PMU_SDA = 15, PMU_SCL = 7;
static const int RS_RX = 16, RS_TX = 17;     // RS-485 변환 모듈 (3.3V, 자동 방향 전환)
static const int EN_12V = 18;                // 12V 승압 회로 켜기 (HIGH = 켬)
