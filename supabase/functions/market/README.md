# market 함수 (주식·지수 지연 시세)

Candleworks 웹페이지가 야후 파이낸스 차트(약 15~20분 늦은 시세)를 받을 수 있게 중간에서 전달하는 Supabase Edge Function이에요.
브라우저는 야후 주소를 직접 부를 수 없어서 필요해요. 키·로그인·개인정보는 다루지 않아요.

- `?f=chart&s=005930.KS&interval=60m&range=1y` (또는 `period1`, `period2`)
- `?f=quote&s=005930.KS,SPY,^GSPC` (최대 20개)
- `?f=search&q=apple`

## 올리는 방법 (Supabase 화면)
1. Supabase 대시보드 → candleworks 프로젝트 → Edge Functions → "Deploy a new function" → "Via Editor"
2. 함수 이름 `market`, 이 폴더의 `index.ts` 내용을 그대로 붙여넣기
3. 함수 설정에서 **Verify JWT(JWT 확인) 끄기** (앱이 새 형식 공개 키를 보내서 켜 두면 401이 나요)
4. 배포 후 `https://ovtsdyxltkbcrsgehvec.supabase.co/functions/v1/market?f=quote&s=SPY` 를 열어 숫자가 보이면 끝

주의: 야후 공식 API가 아니어서 예고 없이 막히거나 바뀔 수 있어요. 개인용으로만 쓰세요.
