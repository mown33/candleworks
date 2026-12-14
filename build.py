import pathlib,sys
r=pathlib.Path(__file__).parent
lib=(r/'src/lightweight-charts.standalone.production.js').read_text()
s=(r/'src/app.html').read_text()
assert '<!--LIB-->' in s
import time
build=time.strftime('%Y%m%d%H%M%S')
(r/'index.html').write_text(s.replace('__BUILD__',build).replace('<!--LIB-->','<script>\n'+lib+'\n</script>'))
