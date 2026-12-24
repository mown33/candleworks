# 시장 화면용 종목 목록 만들기: python3 tools/market_lists.py us|kr  (야후, 키 필요 없음)
# us: S&P 500 목록 CSV가 /tmp/sp.csv에 있어야 함 (github.com/datasets/s-and-p-500-companies data/constituents.csv)
# kr: data/krx.json 의 코스피 종목 중 시가총액 상위 200

import json,csv,urllib.request,urllib.parse,concurrent.futures as cf,time,sys
UA={'User-Agent':'Mozilla/5.0'}
def get(u):
  for k in range(3):
    try: return json.load(urllib.request.urlopen(urllib.request.Request(u,headers=UA),timeout=20))
    except Exception as e: time.sleep(1+k)
  return None
def shares(s):
  j=get(f"https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{urllib.parse.quote(s)}?type=quarterlyOrdinarySharesNumber,annualOrdinarySharesNumber&period1=1690000000&period2=1798000000")
  best=None
  try:
    for r in j['timeseries']['result']:
      for k,v in r.items():
        if k.endswith('OrdinarySharesNumber') and v:
          for x in v:
            if x and (best is None or x['asOfDate']>best[0]): best=(x['asOfDate'],x['reportedValue']['raw'])
  except Exception: pass
  return best[1] if best else None
def sector(s):
  j=get(f"https://query1.finance.yahoo.com/v1/finance/search?q={urllib.parse.quote(s)}&quotesCount=3&newsCount=0")
  try:
    for q in j['quotes']:
      if q.get('symbol')==s: return q.get('sector')
  except Exception: pass
def prices(syms):
  out={}
  for i in range(0,len(syms),20):
    b=syms[i:i+20];j=get("https://query1.finance.yahoo.com/v8/finance/spark?range=1d&interval=1d&symbols="+','.join(map(urllib.parse.quote,b)))
    for s,v in (j or {}).items():
      try: out[s]=v['close'][-1]
      except Exception: pass
  return out
YK={'Technology':'기술','Financial Services':'금융','Healthcare':'헬스케어','Consumer Cyclical':'경기소비재','Consumer Defensive':'필수소비재','Industrials':'산업재','Basic Materials':'소재','Energy':'에너지','Utilities':'유틸리티','Real Estate':'부동산','Communication Services':'통신'}
GK={'Information Technology':'기술','Financials':'금융','Health Care':'헬스케어','Consumer Discretionary':'경기소비재','Consumer Staples':'필수소비재','Industrials':'산업재','Materials':'소재','Energy':'에너지','Utilities':'유틸리티','Real Estate':'부동산','Communication Services':'통신'}
ex=cf.ThreadPoolExecutor(8)
which=sys.argv[1]
if which=='us':
  rows=list(csv.DictReader(open('/tmp/sp.csv')))
  syms=[r['Symbol'].replace('.','-') for r in rows]
  sh=list(ex.map(shares,syms))
  out=[[s,r['Security'],GK.get(r['GICS Sector'],'기타'),int(n) if n else 0] for s,r,n in zip(syms,rows,sh)]
  json.dump(out,open('data/sp500.json','w'),ensure_ascii=False,separators=(',',':'))
  print(len(out),sum(1 for o in out if not o[3]))
else:
  krx=json.load(open('data/krx.json'))
  ks=[(c+'.KS',n) for c,n,m in krx if m=='KOSPI' and not n.endswith(('우','우B','우C')) and '스팩' not in n and not n.endswith('리츠')]
  syms=[s for s,_ in ks];pr=prices(syms)
  sh=dict(zip(syms,ex.map(shares,syms)))
  cap=sorted([(pr[s]*sh[s],s,n) for s,n in ks if pr.get(s) and sh.get(s)],reverse=True)[:200]
  sec=list(ex.map(sector,[s for _,s,_ in cap]))
  out=[[s,n,YK.get(c,'기타'),int(sh[s])] for (_,s,n),c in zip(cap,sec)]
  json.dump(out,open('data/kospi200.json','w'),ensure_ascii=False,separators=(',',':'))
  print(len(ks),len(out),sum(1 for o in out if o[2]=='기타'),out[:5])
