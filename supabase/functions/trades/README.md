# trades 함수 ("내 매매 기록")

OKX 읽기 전용 키로 청산된 포지션과 열린 포지션을 읽어, 날짜별 손익·승률을 돌려줘요. 로그인한 본인(ALLOWED_EMAIL)만 쓸 수 있어요. 주문·이체는 하지 않아요(GET 요청만).

## 처음 한 번
1. Supabase > SQL Editor에서 `schema.sql` 내용을 실행 (표 `okx_trades`, 본인 행만 읽고 쓰는 규칙).
2. Supabase > Edge Functions > 새 함수 `trades` > 이 폴더의 `index.ts` 붙여넣고 배포. 함수 설정의 "Verify JWT with legacy secret"은 **끄세요**(함수가 직접 로그인을 확인해요. 켜 두면 새 방식 로그인 토큰이 막힐 수 있어요).
3. Supabase > Edge Functions > Secrets 에 아래 4개를 넣어요. 값은 채팅·코드·GitHub에 적지 않아요.
   - `ALLOWED_EMAIL` : Candleworks에 로그인하는 이메일
   - `OKX_API_KEY`, `OKX_SECRET_KEY`, `OKX_PASSPHRASE` : OKX에서 **읽기(Read)만** 켠 API 키

## 응답 모양
`GET /functions/v1/trades?f=sync` → `{asOf, today, month, unrealized:{total,list}, days:[{day,pnl,cum,wins,losses,long,short,winRate}], trades:[...]}`
- 하루 = 한국시간 09:00 ~ 다음날 09:00 (= UTC 날짜)
- pnl = OKX realizedPnl (수수료·펀딩 포함), 이긴 매매 = pnl > 0
- OKX는 posId를 다시 쓰므로 posId + cTime으로 매매를 나눠요.
- OKX가 주는 지난 기록은 약 3개월(확인 필요). 한 번 받은 기록은 표에 남아서 그 뒤로도 보여요.
