# Candleworks 중계 서버 (토스증권 시세)

> 지금은 보류 중이에요. 계좌·고정 IP 서버가 준비되면 다시 써요. 현재 주식 차트는 `supabase/functions/market`(야후 지연 시세)을 써요.

토스증권 Open API 키를 서버에만 두고, Candleworks 앱에 **시세만** 넘겨 주는 작은 프로그램이에요.
주문·계좌 기능은 아예 들어 있지 않아요.

- 앱 → 중계 서버: Candleworks 로그인(Supabase) 토큰으로 본인만 쓸 수 있어요.
- 중계 서버 → 토스: 서버에 저장된 키로 시세를 받아요. 토스에는 이 서버 IP만 허용 IP로 등록해요.

## 설치 (Ubuntu 서버, 예: 오라클 클라우드 무료 등급)

```
curl -fsSL https://raw.githubusercontent.com/mown33/candleworks/main/relay/setup.sh | sudo bash
```

끝나면 화면에 나오는 두 가지를 쓰면 돼요.
1. 서버 IP → 토스증권 웹 설정 > Open API > 허용 IP에 등록
2. 중계 서버 주소(https://…sslip.io) → Candleworks 설정에 입력

오라클은 콘솔의 네트워크 보안 목록(Security List)에서도 80, 443 포트를 열어야 해요.

## 제공하는 것

| 앱이 부르는 주소 | 토스 API |
|---|---|
| GET /api/candles | /api/v1/candles (1m, 1d) |
| GET /api/prices | /api/v1/prices |
| GET /api/trades | /api/v1/trades |
| GET /api/orderbook | /api/v1/orderbook |
| GET /api/stocks, /api/stocks/all | 종목 정보, 종목 목록 |
| GET /api/calendar | 국내 장 운영 시간 |
| WS /ws | 실시간 체결·호가 (trade:kr:005930, trade:us:SPY …) |

WS 사용법: 연결 후 `{"op":"auth","token":"<로그인 토큰>"}`, 그다음 `{"op":"set","topics":[...]}`(보고 싶은 목록 전체를 매번 보냄).

## 관리

- 상태 보기: `sudo systemctl status candleworks-relay`, 기록: `sudo journalctl -u candleworks-relay -n 50`
- 코드 업데이트·키 교체: 설치 명령을 다시 실행
