/* Aura PC setup assistant: checks what is installed, lists what is missing, and downloads only what the user approves.
   Rules: nothing is fetched or installed by itself; the only network calls from this file go to the user's own
   loopback Ollama server; Windows programs are installed by a script the user reads in full and runs himself. */
(function(){
var CAT=[
 {id:'ollama',k:'winget',n:'Ollama',d:'محرك الموديلات اللي بتشتغل على جهازك',pkg:'Ollama.Ollama',ver:'0.40.19',m:'o/Ollama/Ollama',rec:1,lk:'script',ld:'محرك الموديلات اللي بتشتغل على جهازك (سكربت Ollama الرسمي من ollama.com، بتشوفه قبل التشغيل)'},
 {id:'origins',k:'env',n:'السماح لأورا تكلم Ollama',d:'متغير ويندوز OLLAMA_ORIGINS بعنوان أورا بس',needs:['ollama'],rec:1,lk:'sysd',ld:'على لينكس أورا (تطبيق سطح المكتب) متسمّح لها لوحدها. السكربت بيضيف عنوان أورا بس لو بتشغّلها من المتصفح'},
 {id:'qwen25_3b',k:'model',n:'موديل qwen2.5:3b',d:'خفيف وبيفهم عربي كويس، مناسب لأغلب الأجهزة',model:'qwen2.5:3b',gb:1.9,needs:['ollama'],rec:1},
 {id:'qwen25_7b',k:'model',n:'موديل qwen2.5:7b',d:'أقوى وأبطأ، محتاج رامات أكتر',model:'qwen2.5:7b',gb:4.7,needs:['ollama']},
 {id:'llama32_3b',k:'model',n:'موديل llama3.2:3b',d:'بديل خفيف، الإنجليزي عنده أقوى من العربي',model:'llama3.2:3b',gb:2.0,needs:['ollama']},
 {id:'git',k:'winget',n:'Git',d:'إدارة نسخ الكود',pkg:'Git.Git',ver:'2.56.1',m:'g/Git/Git',lk:'apt',apt:'git',ld:'إدارة نسخ الكود (من مستودع أوبونتو الرسمي)'},
 {id:'node',k:'winget',n:'Node.js (LTS)',d:'تشغيل أدوات وسكربتات جافاسكريبت (ويندوز هيطلب موافقة مدير)',pkg:'OpenJS.NodeJS.LTS',ver:'26.13.1',m:'o/OpenJS/NodeJS/LTS',lk:'apt',apt:'nodejs npm',ld:'تشغيل سكربتات جافاسكريبت (نسخة مستودع أوبونتو، ممكن تكون أقدم من الأحدث)'},
 {id:'python',k:'winget',n:'Python 3.12',d:'تشغيل سكربتات بايثون',pkg:'Python.Python.3.12',ver:'3.12.10',m:'p/Python/Python/3/12',lk:'apt',apt:'python3 python3-venv python3-pip',ld:'تشغيل سكربتات بايثون (python3 وpip وvenv من مستودع أوبونتو)'},
 {id:'vscode',k:'winget',n:'Visual Studio Code',d:'محرر أكواد',pkg:'Microsoft.VisualStudioCode',ver:'1.148.0',m:'m/Microsoft/VisualStudioCode',lk:'snap',snap:'code',ld:'محرر أكواد (من Snap Store الرسمي، محتاج snapd)'},
 {id:'tts',k:'winget',lo:1,pkg:'speech-dispatcher',ver:'0',n:'أصوات القراءة بصوت عالي',d:'',lk:'apt',apt:'speech-dispatcher espeak-ng',ld:'لازم عشان أورا تقرا بصوت عالي على لينكس. الصوت العربي في espeak-ng آلي ومش حلو، وده مجاني ومحلي'}
];
var EXCL=['Docker وWSL: محتاجين صلاحيات مدير وإعادة تشغيل ومش لازمين لأورا.','تعريفات كارت الشاشة وCUDA: بتختلف من جهاز للتاني، نزّلها من موقع الشركة المصنعة.','تحويل الصوت لنص محلي (Whisper) وffmpeg وPandoc وOCR: كبيرة ومش في مسار أورا الأساسي دلوقتي.','المتصفحات ولغات الويندوز: خارج نطاق أورا.'];
var KEY_SEEN='aiSetupSeen',KEY_REP='aiSetupReport',OK_STATUS={installed:1,'installed-now':1,missing:1,failed:1,skipped:1,declined:1,'env-set':1};
var live={checked:false,up:false,models:[],err:'',base:''};
var sel={};
function $(i){return document.getElementById(i);}
function el(t,c,x){var e=document.createElement(t);if(c){e.className=c;}if(x!==undefined){e.textContent=x;}return e;}
function item(id){for(var i=0;i<CAT.length;i++){if(CAT[i].id===id){return CAT[i];}}return null;}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}
function isWindows(){try{var u=navigator.userAgentData&&navigator.userAgentData.platform||navigator.platform||'';return /win/i.test(u)||/Windows/i.test(navigator.userAgent||'');}catch(e){return false;}}
function isLinux(){try{var u=navigator.userAgentData&&navigator.userAgentData.platform||navigator.platform||'';var ua=navigator.userAgent||'';return /linux/i.test(u+' '+ua)&&!/android/i.test(ua)&&!/win/i.test(u);}catch(e){return false;}}
function vis(c){return isLinux()?(c.k==='model'||!!c.lk):!c.lo;}
function dsc(c){return (isLinux()&&c.ld)?c.ld:c.d;}
function ollamaBase(){var raw=localStorage.getItem('ollamaUrl')||'http://localhost:11434';try{var u=new URL(raw);
 if((u.protocol==='http:'||u.protocol==='https:')&&['localhost','127.0.0.1','[::1]'].indexOf(u.hostname.toLowerCase())>=0){return u.origin;}}catch(e){}return '';}
function readReport(){try{var r=JSON.parse(localStorage.getItem(KEY_REP)||'null');return r&&Array.isArray(r.items)?r:null;}catch(e){return null;}}
function repStatus(id){var r=readReport();if(!r){return '';}for(var i=0;i<r.items.length;i++){if(r.items[i].id===id){return r.items[i].status;}}return '';}
function hasModel(name){return live.models.some(function(m){return m===name||m===name+':latest'||(name.indexOf(':')<0&&m.split(':')[0]===name);});}
function statusOf(c){
 var rs=repStatus(c.id);
 if(c.id==='ollama'){if(live.up){return 'yes';}if(rs==='installed'||rs==='installed-now'){return 'yes';}if(rs==='missing'||rs==='failed'||rs==='declined'||rs==='skipped'){return 'no';}return 'unk';}
 if(c.k==='model'){if(!live.up){return 'unk';}return hasModel(c.model)?'yes':'no';}
 if(c.id==='origins'){if(live.up){return 'yes';}if(statusOf(item('ollama'))==='yes'&&live.checked){return 'no';}return 'unk';}
 if(rs==='installed'||rs==='installed-now'){return 'yes';}
 if(rs==='missing'||rs==='failed'||rs==='declined'||rs==='skipped'){return 'no';}
 return 'unk';
}
var LBL={yes:'موجود',no:'ناقص',unk:'مش معروف'};
/* ---- live check of the user's own Ollama (loopback only) ---- */
async function probe(){
 live={checked:true,up:false,models:[],err:'',base:ollamaBase()};
 if(!live.base){live.err='عنوان Ollama مش على جهازك نفسه، فأورا مش بتفحصه ولا بتنزّل عليه حاجة.';return live;}
 var ac=typeof AbortController==='function'?new AbortController():null,t=setTimeout(function(){if(ac){ac.abort();}},2500);
 try{
  var r=await fetch(live.base+'/api/tags',{signal:ac?ac.signal:undefined,cache:'no-store'});
  if(!r.ok){throw Error('http '+r.status);}
  var j=await r.json();live.up=true;live.models=(j.models||[]).map(function(m){return String(m.name||m.model||'');}).filter(Boolean);
 }catch(e){live.err='مش قادر أوصل لـ Ollama على '+live.base+'. يا إما مش شغال، يا إما محتاج السماح لعنوان أورا (OLLAMA_ORIGINS).';}
 finally{clearTimeout(t);}
 return live;
}
/* ---- script generator: only catalog constants go into the script, never free text ---- */
function safeId(s){if(!/^[A-Za-z0-9.]+$/.test(s)){throw Error('bad id');}return s;}
function safeVer(s){if(!/^[0-9A-Za-z.\-]+$/.test(s)){throw Error('bad version');}return s;}
function safeApt(s){if(!/^[a-z0-9][a-z0-9.+\- ]{0,80}$/.test(s)){throw Error('bad package');}return s;}
function safeOrigin(s){if(!/^(https?:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?|app:\/\/[a-z]{1,20})$/.test(s)){throw Error('bad origin');}return s;}
function genLinux(ids,mode){
 var L=[],check=mode==='check',i,c,rows=[];
 for(i=0;i<ids.length;i++){c=item(ids[i]);if(c&&c.lk){rows.push(c);}}
 L.push('#!/usr/bin/env bash');
 L.push('# Aura PC '+(check?'check (read only)':'setup helper')+' for Ubuntu / Debian');
 if(check){L.push('# This script only LOOKS at what is installed. It installs and changes nothing.');}
 else{L.push('# It installs ONLY the items listed here, one at a time, and asks you Y/N before each one.');
  L.push('# Sources: the Ubuntu archive through apt (signed by Ubuntu), the Snap Store, and the official Ollama installer from ollama.com.');
  L.push('# Each sudo command is shown before it runs. Nothing here turns off any check. Press Ctrl+C at any time to stop.');}
 L.push('set -u');
 L.push('REPORT=""');
 L.push('add_row() { REPORT="${REPORT}${REPORT:+,}{\\"id\\":\\"$1\\",\\"status\\":\\"$2\\"}"; }');
 L.push('ask() { local a=N; read -r -p "$1 [Y/N] " a 2> /dev/null < /dev/tty || a=N; case "$a" in [Yy]*) return 0;; *) return 1;; esac; }');
 L.push('have_apt() { for p in $1; do dpkg -s "$p" > /dev/null 2>&1 || return 1; done; return 0; }');
 if(!check){L.push('run() { echo "+ $*"; "$@"; }');}
 rows.forEach(function(c){
  L.push('');L.push('# '+c.id);
  if(c.lk==='apt'){
   var pk=safeApt(c.apt);
   L.push('if ! command -v dpkg > /dev/null 2>&1; then echo "'+c.id+': this is not a Debian/Ubuntu system, skipped"; add_row "'+c.id+'" "skipped"');
   L.push('elif have_apt "'+pk+'"; then echo "'+c.id+': already installed"; add_row "'+c.id+'" "installed"');
   if(check){L.push('else echo "'+c.id+': missing"; add_row "'+c.id+'" "missing"; fi');}
   else{L.push('elif ask "Install '+pk+' with apt (Ubuntu archive)?"; then');
    L.push('  if run sudo apt-get install -y '+pk+'; then add_row "'+c.id+'" "installed-now"; else echo "'+c.id+': failed (see the message above)"; add_row "'+c.id+'" "failed"; fi');
    L.push('else add_row "'+c.id+'" "declined"; fi');}
  }else if(c.lk==='snap'){
   var sn=safeApt(c.snap);
   L.push('if ! command -v snap > /dev/null 2>&1; then echo "'+c.id+': snapd was not found, skipped"; add_row "'+c.id+'" "skipped"');
   L.push('elif snap list '+sn+' > /dev/null 2>&1; then echo "'+c.id+': already installed"; add_row "'+c.id+'" "installed"');
   if(check){L.push('else echo "'+c.id+': missing"; add_row "'+c.id+'" "missing"; fi');}
   else{L.push('elif ask "Install '+sn+' from the Snap Store (classic confinement)?"; then');
    L.push('  if run sudo snap install '+sn+' --classic; then add_row "'+c.id+'" "installed-now"; else echo "'+c.id+': failed"; add_row "'+c.id+'" "failed"; fi');
    L.push('else add_row "'+c.id+'" "declined"; fi');}
  }else if(c.lk==='script'){
   var v=safeVer(c.ver);
   L.push('if command -v ollama > /dev/null 2>&1; then echo "Ollama: already installed ($(ollama --version 2>/dev/null | head -n1))"; add_row "'+c.id+'" "installed"');
   if(check){L.push('else echo "Ollama: missing"; add_row "'+c.id+'" "missing"; fi');}
   else{L.push('elif ask "Download the official Ollama installer from ollama.com (version '+v+') and look at it first?"; then');
    L.push('  tmp="$(mktemp)"');
    L.push('  if curl -fsSL https://ollama.com/install.sh -o "$tmp"; then');
    L.push('    echo "Downloaded $(wc -l < "$tmp") lines, SHA-256: $(sha256sum "$tmp" | cut -d" " -f1)"');
    L.push('    echo "Note: ollama.com publishes no official hash for this installer, so the SHA-256 above is for your records only. The installer itself does not verify a checksum or signature of the download."');
    L.push('    if ask "Read the installer now with less?"; then less "$tmp"; fi');
    L.push('    if ask "Run this installer now (it uses sudo to put Ollama in /usr/local and set up its service)?"; then');
    L.push('      if OLLAMA_VERSION='+v+' sh "$tmp"; then add_row "'+c.id+'" "installed-now"; else echo "Ollama: failed"; add_row "'+c.id+'" "failed"; fi');
    L.push('    else add_row "'+c.id+'" "declined"; fi');
    L.push('  else echo "Could not download the installer"; add_row "'+c.id+'" "failed"; fi');
    L.push('  rm -f "$tmp"');
    L.push('else add_row "'+c.id+'" "declined"; fi');}
  }else if(c.lk==='sysd'&&!check){
   var o=safeOrigin(location.origin);
   if(/^app:/.test(o)){
    L.push('echo "Ollama already allows the Aura desktop app (app:// origins) by default. Nothing to change."; add_row "origins" "installed"');
   }else{
    L.push('conf=/etc/systemd/system/ollama.service.d/aura.conf');
    L.push('if [ -f "$conf" ] && grep -q "'+o+'" "$conf"; then echo "OLLAMA_ORIGINS already allows Aura"; add_row "origins" "installed"');
    L.push('elif ! command -v systemctl > /dev/null 2>&1; then echo "systemd not found, skipped"; add_row "origins" "skipped"');
    L.push('elif ask "Allow '+o+' to call your Ollama (writes a systemd drop-in with sudo and restarts Ollama)?"; then');
    L.push('  sudo mkdir -p /etc/systemd/system/ollama.service.d');
    L.push('  printf \'[Service]\\nEnvironment="OLLAMA_ORIGINS='+o+'"\\n\' | sudo tee "$conf" > /dev/null && sudo systemctl daemon-reload && sudo systemctl restart ollama && add_row "origins" "env-set" || add_row "origins" "failed"');
    L.push('else add_row "origins" "declined"; fi');
   }
  }
 });
 L.push('');
 L.push('out="${XDG_DOWNLOAD_DIR:-$HOME/Downloads}"; mkdir -p "$out"; out="$out/aura-setup-report.json"');
 L.push('printf \'{"made":"%s","items":[%s]}\\n\' "$(date +%Y-%m-%dT%H:%M:%S)" "$REPORT" > "$out"');
 L.push('echo; echo "Report saved: $out"; echo "In Aura, open the setup page and load this report."');
 return L.join('\n')+'\n';
}
function genScript(ids,mode,os){
 if((os||(isLinux()?'linux':'windows'))==='linux'){return genLinux(ids,mode);}
 var L=[],wg=[],env=null,i,c;
 for(i=0;i<ids.length;i++){c=item(ids[i]);if(!c){continue;}if(c.k==='winget'){wg.push(c);}else if(c.k==='env'){env=c;}}
 var check=mode==='check';
 L.push('# Aura PC '+(check?'check (read only)':'setup helper'));
 if(check){L.push('# This script only LOOKS at what is installed. It installs and changes nothing.');}
 else{L.push('# It installs ONLY the items listed here, one at a time, and asks you Y/N before each one.');
  L.push('# Source: winget (Microsoft package manager). winget checks each installer SHA256 against the public manifest and stops on a mismatch.');
  L.push('# Nothing here turns off any check. Close this window at any time to stop.');}
 L.push('$ErrorActionPreference = "Continue"');
 L.push('$report = @()');
 L.push('function Add-Row($id, $status) { $script:report += [pscustomobject]@{ id = $id; status = $status } }');
 L.push('if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Write-Host "winget was not found. Install App Installer from the Microsoft Store, then run this again."; Read-Host "Press Enter to close"; exit 1 }');
 L.push('function Test-Pkg($pkg) { winget list --id $pkg --exact --source winget *> $null; return ($LASTEXITCODE -eq 0) }');
 if(!check){L.push('function Ask($text) { $a = Read-Host "$text [Y/N]"; return ($a -match "^[Yy]") }');}
 wg.forEach(function(c){
  var pk=safeId(c.pkg),v=safeVer(c.ver);
  L.push('');L.push('# '+c.n+' '+v);
  L.push('if (Test-Pkg "'+pk+'") { Write-Host "'+c.n+': already installed"; Add-Row "'+c.id+'" "installed" }');
  if(check){L.push('else { Write-Host "'+c.n+': missing"; Add-Row "'+c.id+'" "missing" }');}
  else{L.push('elseif (Ask "Install '+c.n+' '+v+' ('+pk+') from winget?") {');
   L.push('  winget install --id "'+pk+'" --exact --version "'+v+'" --source winget');
   L.push('  if ($LASTEXITCODE -eq 0) { Add-Row "'+c.id+'" "installed-now" } else { Write-Host "'+c.n+': failed (see the message above)"; Add-Row "'+c.id+'" "failed" }');
   L.push('} else { Add-Row "'+c.id+'" "declined" }');}
 });
 if(env&&!check){
  var o=safeOrigin(location.origin);
  L.push('');L.push('# Allow Aura to talk to Ollama: sets the user variable OLLAMA_ORIGINS (no admin needed)');
  L.push('$cur = [Environment]::GetEnvironmentVariable("OLLAMA_ORIGINS", "User")');
  L.push('if ($cur -and ($cur -split ",") -contains "'+o+'") { Write-Host "OLLAMA_ORIGINS already allows Aura"; Add-Row "origins" "installed" }');
  L.push('elseif (Ask "Add '+o+' to the user variable OLLAMA_ORIGINS?") {');
  L.push('  $new = if ($cur) { "$cur,'+o+'" } else { "'+o+'" }');
  L.push('  [Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", $new, "User"); Write-Host "Done. Quit Ollama from the tray icon and start it again."; Add-Row "origins" "env-set"');
  L.push('} else { Add-Row "origins" "declined" }');
 }
 L.push('');
 L.push('$out = Join-Path ([Environment]::GetFolderPath("UserProfile")) "Downloads\\aura-setup-report.json"');
 L.push('@{ made = (Get-Date).ToString("s"); items = $report } | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $out');
 L.push('Write-Host ""; Write-Host "Report saved: $out"; Write-Host "In Aura, open the setup page and load this report."');
 L.push('Read-Host "Press Enter to close"');
 return L.join('\r\n')+'\r\n';
}
async function sha256(text){try{if(!window.crypto||!crypto.subtle){return '';}
 var b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return Array.prototype.map.call(new Uint8Array(b),function(x){return ('0'+x.toString(16)).slice(-2);}).join('');}catch(e){return '';}}
function download(name,text){var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));a.download=name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(function(){URL.revokeObjectURL(a.href);},4000);}
/* ---- report import: read-only, schema checked, never executed ---- */
function importReport(text){
 var j;try{j=JSON.parse(String(text).replace(/^\uFEFF/,''));}catch(e){return 'الملف مش JSON صالح.';}
 var rows=Array.isArray(j)?j:(j&&Array.isArray(j.items)?j.items:(j&&j.items&&j.items.id?[j.items]:null));
 if(!rows||!rows.length||rows.length>40){return 'شكل التقرير مش مظبوط.';}
 var out=[];
 for(var i=0;i<rows.length;i++){var r=rows[i];
  if(!r||typeof r.id!=='string'||typeof r.status!=='string'||!item(r.id)||item(r.id).k==='model'||!Object.prototype.hasOwnProperty.call(OK_STATUS,r.status)){return 'التقرير فيه سطر مش مفهوم، اتجاهل كله.';}
  out.push({id:r.id,status:r.status});}
 localStorage.setItem(KEY_REP,JSON.stringify({ts:Date.now(),items:out}));return '';
}
/* ---- model download through the user's own Ollama, with per-item approval ---- */
var pulling=null;
var STEP={'pulling manifest':'بيجيب قايمة الموديل','verifying sha256 digest':'بيتحقق من البصمة','writing manifest':'بيكتب بيانات الموديل','removing any unused layers':'بينضف الملفات الزايدة','success':'خلّص'};
async function pullModel(c){
 if(pulling){toast('في تنزيل شغال دلوقتي');return;}
 await probe();
 if(!live.base){toast('عنوان Ollama مش على جهازك، مش هنزّل عليه.');render();return;}
 if(!live.up){toast('Ollama مش شغال أو مش مسموح لأورا توصله');render();return;}
 var ok=await confirmCard('تنزيل '+c.model+' (حوالي '+c.gb+' جيجا)','Ollama اللي على جهازك هو اللي هينزّل الموديل من موقع ollama.com (مكتبته الرسمية) وهو بيتحقق من بصمة كل جزء. محادثاتك وملفاتك مش بتتبعت. التنزيل بياخد مساحة ووقت وتقدر توقفه في أي لحظة. نكمّل؟','موافق، نزّل');
 if(!ok){return;}
 var ac=new AbortController();pulling={id:c.id,ac:ac,pct:0,txt:'بيبدأ...'};render();
 try{
  var r=await fetch(live.base+'/api/pull',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:c.model,stream:true}),signal:ac.signal});
  if(!r.ok||!r.body){throw Error('http '+r.status);}
  var rd=r.body.getReader(),dec=new TextDecoder(),buf='',done=false;
  while(true){var s=await rd.read();if(s.done){break;}buf+=dec.decode(s.value,{stream:true});
   var ln=buf.split('\n');buf=ln.pop();
   for(var i=0;i<ln.length;i++){if(!ln[i].trim()){continue;}var m;try{m=JSON.parse(ln[i]);}catch(e){continue;}
    if(m.error){throw Error(String(m.error).slice(0,120));}
    if(m.total&&m.completed){pulling.pct=Math.min(100,Math.round(m.completed*100/m.total));pulling.txt='بينزّل '+pulling.pct+'%';}
    else if(m.status){var k=String(m.status);pulling.txt=STEP[k]||(k.indexOf('pulling')===0?'بينزّل...':'شغال...');if(k==='success'){done=true;}}
    render();}}
  if(!done){throw Error('incomplete');}
  toast('الموديل نزل: '+c.model);
 }catch(e){toast(e&&e.name==='AbortError'?'التنزيل اتوقف':'التنزيل مخلصش: '+String(e&&e.message||e).slice(0,80));}
 pulling=null;await probe();render();
}
function stopPull(){if(pulling){pulling.ac.abort();}}
/* ---- apply: point Aura at the local model (asks first) ---- */
async function useLocal(c){
 var ok=await confirmCard('خلّي أورا تستخدم '+c.model+' على جهازك','هغيّر المزود لـ Ollama والموديل لـ '+c.model+'. وقتها الشغل كله بيفضل على جهازك. تقدر ترجع من الإعدادات. موافق؟','موافق');
 if(!ok){return;}
 localStorage.setItem('aiProvider','ollama');localStorage.setItem('ollamaModel',c.model);
 var p=$('provider');if(p){p.value='ollama';}var m=$('ollamaModel');if(m){m.value=c.model;}
 toast('أورا هتشتغل بـ '+c.model+' على جهازك');render();
}
/* ---- UI ---- */
function ensurePanel(){
 var p=$('pcSetup');if(p){return p;}
 p=el('div');p.id='pcSetup';
 document.body.appendChild(p);return p;
}
function missingRec(){return CAT.filter(function(c){return vis(c)&&c.rec&&statusOf(c)!=='yes';}).map(function(c){return c.id;});}
function render(){
 var p=$('pcSetup');if(!p||p.style.display==='none'){return;}
 p.textContent='';
 var box=el('div','box'),hd=el('div','hd');
 hd.appendChild(el('b','','تجهيز أورا على الكمبيوتر'));
 var x=el('button','','إغلاق');x.type='button';x.onclick=close;hd.appendChild(x);box.appendChild(hd);
 var body=el('div','bd');
 body.appendChild(el('p','note','أورا ما بتنزّلش حاجة لوحدها. هنا بتشوف إيه الموجود وإيه الناقص، وكل حاجة بتنزل بموافقتك واحدة واحدة. المتصفح مش بيقدر يشوف البرامج ولا يثبّتها بصمت، فالبرامج بتتثبت بسكربت بتقراه كله وبتشغّله انت.'));
 var sys=el('div','sec');sys.appendChild(el('h4','','الجهاز'));
 sys.appendChild(el('div','row','النظام: '+(isWindows()?'ويندوز':(isLinux()?'لينكس':'نظام تاني (التثبيت بالسكربت لويندوز ولينكس بس)'))));
 sys.appendChild(el('div','row','الاتصال بالإنترنت: '+(navigator.onLine===false?'مقطوع (الفحص المحلي شغال عادي)':'متاح')));
 var cap=[];cap.push('الميكروفون: '+(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia?'المتصفح بيدعمه':'مش مدعوم'));
 cap.push('التعرف على الصوت: '+((window.SpeechRecognition||window.webkitSpeechRecognition)?'المتصفح بيدعمه':'مش مدعوم في المتصفح ده'));
 sys.appendChild(el('div','row',cap.join(' . ')));
 if(!isLinux()){sys.appendChild(el('div','row','إملاء ويندوز الجاهز: اضغط Win+H في أي خانة كتابة. محتاج اللغة العربية مثبتة في إعدادات ويندوز، وأورا مش بتنزّلها.'));}else{sys.appendChild(el('div','row','الإملاء بالصوت في تطبيق سطح المكتب على لينكس مش شغال (الميزة محتاجة خدمة جوجل). اكتب أو استخدم إملاء من متصفح Chrome.'));}
 var lv=live.checked?(live.up?'Ollama شغال على '+live.base+' ('+live.models.length+' موديل)':(live.err||'')):'لسه ما فحصتش Ollama';
 sys.appendChild(el('div','row'+(live.checked&&!live.up?' warn':''),lv));
 var fb=el('button','','افحص Ollama دلوقتي');fb.type='button';fb.onclick=function(){probe().then(render);};sys.appendChild(fb);
 body.appendChild(sys);
 var tl=el('div','sec');tl.appendChild(el('h4','','الأدوات والموديلات'));
 CAT.filter(vis).forEach(function(c){
  var st=statusOf(c),row=el('div','it');
  var cb=el('input');cb.type='checkbox';cb.id='pcSetupCb_'+c.id;cb.checked=!!sel[c.id];cb.disabled=(c.k==='model');
  cb.onchange=function(){sel[c.id]=cb.checked;render();};
  if(c.k!=='model'){row.appendChild(cb);}
  var tx=el('div','tx');tx.appendChild(el('b','',c.n));tx.appendChild(el('span','dd',dsc(c)+(c.ver&&!isLinux()?' . النسخة المثبّتة '+c.ver:'')+(c.gb?' . حوالي '+c.gb+' جيجا':'')));
  if(c.needs){tx.appendChild(el('span','dd','محتاج: '+c.needs.map(function(n){return item(n).n;}).join('، ')));}
  if(isLinux()&&c.apt){var la=el('a','dd','صفحة الحزمة في أوبونتو');la.href='https://packages.ubuntu.com/search?keywords='+encodeURIComponent(c.apt.split(' ')[0]);la.target='_blank';la.rel='noopener noreferrer';tx.appendChild(la);}
  if(isLinux()&&c.lk==='script'){var oa=el('a','dd','سكربت Ollama الرسمي');oa.href='https://ollama.com/install.sh';oa.target='_blank';oa.rel='noopener noreferrer';tx.appendChild(oa);}
  if(c.m&&!isLinux()){var a=el('a','dd','قايمة الحزمة الرسمية (winget)');a.href='https://github.com/microsoft/winget-pkgs/tree/master/manifests/'+c.m+'/'+c.ver;a.target='_blank';a.rel='noopener noreferrer';tx.appendChild(a);}
  row.appendChild(tx);
  row.appendChild(el('span','st '+st,LBL[st]));
  if(c.k==='model'){
   if(pulling&&pulling.id===c.id){var bar=el('div','bar'),fill=el('i');fill.style.width=pulling.pct+'%';bar.appendChild(fill);tx.appendChild(bar);tx.appendChild(el('span','dd',pulling.txt));
    var sb=el('button','','وقّف');sb.type='button';sb.onclick=stopPull;row.appendChild(sb);}
   else if(st==='no'||st==='unk'){var db=el('button','','نزّل');db.type='button';db.id='pcSetupPull_'+c.id;db.onclick=function(){pullModel(c);};row.appendChild(db);}
   else if(st==='yes'){var ub=el('button','','استخدمه في أورا');ub.type='button';ub.onclick=function(){useLocal(c);};row.appendChild(ub);}
  }
  tl.appendChild(row);
 });
 body.appendChild(tl);
 var sc=el('div','sec');sc.appendChild(el('h4','',isLinux()?'تثبيت برامج لينكس':'تثبيت برامج ويندوز'));
 var rec=el('button','','اختار الناقص من الأساسيات');rec.type='button';rec.onclick=function(){missingRec().forEach(function(i){if(item(i).k!=='model'&&vis(item(i))){sel[i]=true;}});render();};sc.appendChild(rec);
 var chk=el('button','','سكربت الفحص (قراءة بس)');chk.type='button';chk.id='pcSetupCheck';chk.onclick=function(){showScript('check');};sc.appendChild(chk);
 var ins=el('button','','سكربت التثبيت للي اخترته');ins.type='button';ins.id='pcSetupInstall';ins.onclick=function(){showScript('install');};sc.appendChild(ins);
 var out=el('div');out.id='pcSetupOut';sc.appendChild(out);
 var lb=el('label','imp','حمّل تقرير السكربت (aura-setup-report.json): ');var fi=el('input');fi.type='file';fi.accept='.json,application/json';fi.id='pcSetupFile';
 fi.onchange=function(){var f=fi.files&&fi.files[0];if(!f){return;}if(f.size>100000){toast('الملف كبير على تقرير');return;}
  var r=new FileReader();r.onload=function(){var e=importReport(r.result);toast(e||'التقرير اتحمّل');render();};r.readAsText(f);};
 lb.appendChild(fi);sc.appendChild(lb);
 body.appendChild(sc);
 var ex=el('div','sec');ex.appendChild(el('h4','','اللي مش داخل في التجهيز'));EXCL.forEach(function(t){ex.appendChild(el('div','row',t));});body.appendChild(ex);
 box.appendChild(body);p.appendChild(box);
}
async function showScript(mode){
 var lin=isLinux();
 var ids=mode==='check'?CAT.filter(function(c){return lin?(c.lk&&c.lk!=='sysd'):(c.k==='winget'&&!c.lo);}).map(function(c){return c.id;}):CAT.filter(function(c){return sel[c.id]&&c.k!=='model'&&vis(c);}).map(function(c){return c.id;});
 var out=$('pcSetupOut');if(!out){return;}out.textContent='';
 if(!ids.length){out.appendChild(el('div','row warn','اختار حاجة الأول.'));return;}
 var txt;try{txt=genScript(ids,mode);}catch(e){out.appendChild(el('div','row warn','مقدرتش أجهّز السكربت: '+e.message));return;}
 var h=await sha256(txt),name=(mode==='check'?'aura-check':'aura-setup')+(lin?'.sh':'.ps1');
 out.appendChild(el('div','row','ده السكربت كامل، اقراه قبل ما تشغّله. بيشتغل على جهازك انت، وأورا مش بتشغّله.'));
 var pre=el('pre','',txt);pre.id='pcSetupScript';pre.dir='ltr';out.appendChild(pre);
if(lin){
  if(h){out.appendChild(el('div','row','بصمة SHA-256 للسكربت: '+h));out.appendChild(el('div','row','بعد التنزيل قارنها بالأمر: sha256sum ~/Downloads/'+name));}
  out.appendChild(el('div','row','افتح Terminal ونفّذ السطر ده (من غير chmod، بيشغّله bash مباشرة). السكربت بيسألك Y/N قبل كل حاجة وبيعرض أوامر sudo قبل ما ينفّذها، ومتشغّلش حاجة لو البصمة مختلفة:'));
  var cmd2=el('pre','','bash ~/Downloads/'+name);cmd2.id='pcSetupCmd';cmd2.dir='ltr';out.appendChild(cmd2);
 }else{
 if(h){out.appendChild(el('div','row','بصمة SHA-256 للسكربت: '+h));out.appendChild(el('div','row','بعد التنزيل قارنها بالأمر: Get-FileHash .\\'+name+' -Algorithm SHA256'));}
 out.appendChild(el('div','row','ويندوز بيمنع تشغيل السكربتات المنزّلة افتراضيا. بعد ما تقارن البصمة، افتح PowerShell في فولدر التنزيلات ونفّذ السطرين دول بالترتيب:'));
 var cmd=el('pre','','Unblock-File .\\'+name+'\r\npowershell -ExecutionPolicy RemoteSigned -File .\\'+name);cmd.id='pcSetupCmd';cmd.dir='ltr';out.appendChild(cmd);
 out.appendChild(el('div','row','الأول بيشيل علامة "جاي من الإنترنت" من الملف ده بس. التاني بيشغّله بسياسة RemoteSigned وبيطبقها على العملية دي بس، ومبيغيّرش إعدادات ويندوز. لو الجهاز عندك أصلا RemoteSigned أو أوسع، كفاية تكتب .\\'+name+'. ومتشغّلش حاجة لو البصمة مختلفة.'));
 }
 var d=el('button','','نزّل '+name);d.type='button';d.id='pcSetupDl';d.onclick=function(){download(name,txt);};out.appendChild(d);
}
document.addEventListener('keydown',function(e){if(e.key!=='Escape'){return;}var p=$('pcSetup');if(!p||p.style.display!=='flex'||$('cfm')){return;}e.stopImmediatePropagation();e.preventDefault();close();},true);
function open(){var p=ensurePanel();p.style.display='flex';render();probe().then(render);}
function close(){var p=$('pcSetup');if(p){p.style.display='none';}}
window.pcSetupOpen=open;window.pcSetupClose=close;
window.pcSetup={isLinux:isLinux,vis:vis,CAT:CAT,genScript:genScript,importReport:importReport,statusOf:statusOf,probe:probe,isWindows:isWindows,sel:sel,hint:hint};
/* first run: a small card that offers, never starts anything */
function hint(){
 if(localStorage.getItem(KEY_SEEN)||!(isWindows()||isLinux())||$('pcSetupHint')){return;}
 var h=el('div');h.id='pcSetupHint';
 h.appendChild(el('span','',(isLinux()?'تحب أجهّز أورا على لينكس؟ هفحص بس':'تحب أجهّز أورا على ويندوز؟ هفحص بس')+'، ومفيش حاجة هتتنزل من غير موافقتك.'));
 var a=el('button','','افتح التجهيز');a.type='button';a.onclick=function(){localStorage.setItem(KEY_SEEN,'1');h.remove();open();};
 var b=el('button','','مش دلوقتي');b.type='button';b.onclick=function(){h.remove();};
 var c=el('button','','متسألنيش تاني');c.type='button';c.onclick=function(){localStorage.setItem(KEY_SEEN,'1');h.remove();};
 h.appendChild(a);h.appendChild(b);h.appendChild(c);
 var bar=$('pcBar');if(bar&&bar.parentNode){bar.parentNode.insertBefore(h,bar.nextSibling);}else{document.body.insertBefore(h,document.body.firstChild);}
}
function wire(){
 var bar=$('pcBar');
 if(bar&&!$('pcSetupBtn')){var b=el('button','','التجهيز');b.type='button';b.id='pcSetupBtn';b.onclick=open;var ins=$('pcInstall');bar.insertBefore(b,ins||null);}
 if(window.pcCmds&&!window.pcCmds.some(function(c){return c[0]==='تجهيز أورا (الأدوات والموديلات)';})){window.pcCmds.push(['تجهيز أورا (الأدوات والموديلات)','',open]);}
 setTimeout(hint,2500);
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',wire);}else{wire();}
})();
