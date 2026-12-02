#!/usr/bin/env python3
"""Turn packs-src/*.json (aura-skillpack v1) into packs/<id>.js and packs/manifest.js.
Run from this folder after adding or changing pack files:  python3 make_packs.py"""
import json,glob,os,re,sys
ID=re.compile(r'^[a-z0-9][a-z0-9_\-]{0,59}$')
os.makedirs('packs',exist_ok=True)
for f in glob.glob('packs/*.js'):os.remove(f)
files=[];bad=0;total=0
for p in sorted(glob.glob('packs-src/*.json')):
    j=json.load(open(p,encoding='utf8'))
    if j.get('format')!='aura-skillpack' or j.get('version')!=1 or not ID.match(str(j.get('id',''))) or not isinstance(j.get('skills'),list) or not j['skills']:
        print('SKIP (bad header):',p);bad+=1;continue
    if j['id']=='manifest':print('SKIP reserved id',p);bad+=1;continue
    n='packs/%s.js'%j['id']
    open(n,'w',encoding='utf8').write('window.pcPackRegister&&window.pcPackRegister(%s);\n'%json.dumps(j,ensure_ascii=False,separators=(',',':')).replace('</','<\\/').replace('\u2028','\\u2028').replace('\u2029','\\u2029'))
    files.append(n);total+=len(j['skills']);print(n,len(j['skills']),'skills',os.path.getsize(n),'bytes')
open('packs/manifest.js','w',encoding='utf8').write('self.AURA_PACK_FILES=%s;\n'%json.dumps(files))
print('packs:',len(files),'skills:',total,'skipped:',bad)
sys.exit(1 if bad else 0)
