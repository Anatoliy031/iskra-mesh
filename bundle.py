"""Deterministic single-file release. No external resources or service worker."""
from pathlib import Path
import base64,hashlib,re
root=Path(__file__).parent
web=root/'web'
def data(rel,mime):
 return 'data:'+mime+';base64,'+base64.b64encode((web/rel).read_bytes()).decode()
s=(web/'index.html').read_text()
s=s.replace('icon-192.png',data('icon-192.png','image/png'))
s=s.replace('<link rel="manifest" href="manifest.webmanifest">','<meta name="offline-bundle" content="yes">')
css=(web/'style.css').read_text()
for f in ['latin','cyrillic']:
 p='vendor/'+f+'.woff2'
 css=css.replace(p,data(p,'font/woff2'))
s=s.replace('<link rel="stylesheet" href="style.css">','<style>'+css+'</style>')
hashes=[]
def js(m):
 src=(web/m.group(1)).read_text()
 assert '</script' not in src.lower()
 hashes.append("'sha256-"+base64.b64encode(hashlib.sha256(src.encode()).digest()).decode()+"'")
 return '<script>'+src+'</script>'
s=re.sub(r'<script src="([^"]+)"></script>',js,s)
s=s.replace("default-src 'self' file:;", "default-src 'none'; script-src "+' '.join(hashes)+';')
licenses='\n'.join(p.read_text() for p in sorted((web/'vendor').glob('*.LICENSE')))
s+='\n<!--\n'+licenses.replace('--','- -')+'\n-->\n'
(root/'dist').mkdir(exist_ok=True)
(root/'dist'/'Iskra.html').write_text(s)
