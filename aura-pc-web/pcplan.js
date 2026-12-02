/* ===== Plan mode: file changes only by per-item approval, with rollback checkpoints =====
   - OFF by default. The model can only PROPOSE changes (tool pc_plan_propose). It has no tool that applies,
     deletes, renames or reads anything on the disk. Proposals sit in a queue and do nothing.
   - Writing is possible only inside ONE folder he picks (system picker, read and write), for this session only:
     the folder handle is kept in memory and is gone when Aura closes.
   - Every proposal is applied only by his click on that item (delete also asks again). No "approve all".
   - Before any change Aura saves a checkpoint (the old and the new text) in this device's own storage.
     If the checkpoint cannot be saved, the change is not made. Each applied change has its own rollback button,
     which refuses if the file was edited after Aura changed it.
   - Text files only (up to 1 MB), relative paths inside the folder only, no hidden or sensitive-named files.
   - No network, no code, no commands. Checkpoints are not in backups. */
(function(){
var ONKEY='aiPlanOn', DBNAME='aura-plan', STORE='checkpoints', MAXBYTES=1024*1024, MAXPENDING=50, MAXPERCALL=20, CAPBYTES=50*1024*1024;
var ROOT=null, ROOTNAME='', QUEUE=[], store=null, seq=0;
function T(s){return String(s==null?'':s);}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}
function lsGet(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);}catch(e){}}
function on(){return lsGet(ONKEY)==='1';}
function nid(){seq++;return 'p'+Date.now().toString(36)+seq+Math.random().toString(36).slice(2,5);}

/* ---- checkpoint store (IndexedDB by default; swappable for tests) ---- */
function idbStore(){
  function open(){return new Promise(function(res,rej){
    if(!window.indexedDB){rej(new Error('no indexedDB'));return;}
    var r=indexedDB.open(DBNAME,1);
    r.onupgradeneeded=function(){r.result.createObjectStore(STORE,{keyPath:'id'});};
    r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error||new Error('db'));};
  });}
  function run(mode,fn){return open().then(function(db){return new Promise(function(res,rej){
    var tx=db.transaction(STORE,mode),out=fn(tx.objectStore(STORE));
    tx.oncomplete=function(){db.close();res(out&&out.result!==undefined?out.result:undefined);};
    tx.onerror=function(){db.close();rej(tx.error||new Error('tx'));};tx.onabort=function(){db.close();rej(tx.error||new Error('abort'));};
  });});}
  return {put:function(r){return run('readwrite',function(s){s.put(r);});},
          del:function(id){return run('readwrite',function(s){s.delete(id);});},
          all:function(){return run('readonly',function(s){return s.getAll();}).then(function(a){return a||[];});},
          clear:function(){return run('readwrite',function(s){s.clear();});}};
}
function S(){if(!store){store=idbStore();}return store;}

/* ---- paths ---- */
var WINRES=/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function cleanPath(p){
  if(typeof p!=='string'){return '';}
  if(!p||p.length>200||/[\\\u0000-\u001f:*?"<>|]/.test(p)||p.charAt(0)==='/'||/\/$/.test(p)){return '';}
  var parts=p.split('/');
  for(var i=0;i<parts.length;i++){var s=parts[i];if(!s||s==='.'||s==='..'||s.charAt(0)==='.'||s.length>120){return '';}
    if(/[. ]$/.test(s)||/^ /.test(s)||WINRES.test(s.split('.')[0].replace(/ +$/,''))){return '';}}
  try{if(typeof window.pcIdxIsSensitive==='function'&&window.pcIdxIsSensitive('x/'+p)){return '';}}catch(e){}
  return parts.join('/');
}
async function dirOf(parts,create){
  var d=ROOT;for(var i=0;i<parts.length-1;i++){d=await d.getDirectoryHandle(parts[i],{create:!!create});}
  return d;
}
async function readText(path){ /* null when the file does not exist */
  var parts=path.split('/'),d;
  try{d=await dirOf(parts,false);}catch(e){return null;}
  var fh;try{fh=await d.getFileHandle(parts[parts.length-1]);}catch(e){return null;}
  var f=await fh.getFile();
  if(f.size>MAXBYTES){throw new Error('big');}
  var buf=await f.arrayBuffer();
  if(buf.byteLength>MAXBYTES){throw new Error('big');}
  var u=new Uint8Array(buf);
  for(var i=0;i<u.length;i++){if(u[i]===0){throw new Error('binary');}}
  try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(u);}catch(e){throw new Error('binary');}
}
async function writeText(path,text){
  var parts=path.split('/'),d=await dirOf(parts,true);
  var fh=await d.getFileHandle(parts[parts.length-1],{create:true});
  var w=await fh.createWritable();await w.write(text);await w.close();
}
async function removeFile(path){
  var parts=path.split('/'),d=await dirOf(parts,false);
  await d.removeEntry(parts[parts.length-1]);
}
function okText(c){return typeof c==='string'&&c.length<=MAXBYTES&&c.indexOf('\u0000')<0;}

/* ---- propose (the only thing the model can do) ---- */
async function propose(list){
  if(!on()){return 'وضع الخطة مقفول. اطلب من فتحي يشغّله من "خطة التغييرات".';}
  if(!ROOT){return 'لسه مفيش مجلد شغل اتختار. فتحي لازم يختار المجلد من "خطة التغييرات".';}
  if(!Array.isArray(list)||!list.length){return 'ابعت قايمة تغييرات: كل واحد فيه op (create أو overwrite أو delete أو rename) وpath.';}
  var pend=QUEUE.filter(function(q){return q.status==='pending';}).length,res=[],added=0,used={};
  list=list.slice(0,MAXPERCALL);
  for(var i=0;i<list.length;i++){
    var c=list[i]||{},op=T(c.op),path=cleanPath(c.path),why=T(c.why).slice(0,300),tag='#'+(i+1)+' ';
    if(['create','overwrite','delete','rename'].indexOf(op)<0){res.push(tag+'مرفوض: op غير معروف');continue;}
    if(!path){res.push(tag+'مرفوض: المسار مش مسموح (لازم نسبي جوه المجلد، من غير ملفات مخفية أو حساسة)');continue;}
    if(pend+added>=MAXPENDING){res.push(tag+'مرفوض: الطابور مليان، استنى فتحي يراجع.');continue;}
    var base=null,to='';
    if(used[path]||QUEUE.some(function(q){return q.status==='pending'&&(q.path===path||q.to===path);})){res.push(tag+'مرفوض: المسار ده مذكور قبل كده في الطابور');continue;}
    try{base=await readText(path);}catch(e){res.push(tag+'مرفوض: '+(e&&e.message==='binary'?'مش ملف نصي (UTF-8) فمش هقترح عليه تغيير':'الملف كبير أو مش مقروء'));continue;}
    if(op==='create'){
      if(base!==null){res.push(tag+'مرفوض: الملف موجود، استخدم overwrite');continue;}
      if(!okText(c.content)){res.push(tag+'مرفوض: المحتوى لازم يبقى نص لحد 1 ميجا');continue;}
    }else if(op==='overwrite'){
      if(base===null){res.push(tag+'مرفوض: الملف مش موجود، استخدم create');continue;}
      if(!okText(c.content)){res.push(tag+'مرفوض: المحتوى لازم يبقى نص لحد 1 ميجا');continue;}
    }else if(op==='delete'){
      if(base===null){res.push(tag+'مرفوض: الملف مش موجود');continue;}
    }else{
      to=cleanPath(c.to);
      if(base===null){res.push(tag+'مرفوض: الملف مش موجود');continue;}
      if(!to||to===path){res.push(tag+'مرفوض: المسار الجديد مش مسموح');continue;}
      if(used[to]||QUEUE.some(function(q){return q.status==='pending'&&(q.path===to||q.to===to);})){res.push(tag+'مرفوض: المسار الجديد مذكور قبل كده في الطابور');continue;}
      var ex=null;try{ex=await readText(to);}catch(e){ex='x';}
      if(ex!==null){res.push(tag+'مرفوض: في ملف بنفس الاسم الجديد');continue;}
    }
    QUEUE.push({id:nid(),ts:Date.now(),op:op,path:path,to:to,content:(op==='create'||op==='overwrite')?c.content:'',why:why,base:base,status:'pending',err:''});
    used[path]=1;if(to){used[to]=1;}
    added++;res.push(tag+'اتحط في الطابور (محتاج موافقة فتحي)');
  }
  renderIfOpen();
  return res.join('\n')+'\nمفيش حاجة اتغيّرت على الجهاز. فتحي هيراجع كل تغيير لوحده.';
}

/* ---- apply / reject / rollback: called only from his clicks in the panel ---- */
async function ensureWrite(){
  if(!ROOT){throw new Error('noroot');}
  if(typeof ROOT.requestPermission==='function'){
    var p=await ROOT.requestPermission({mode:'readwrite'});
    if(p!=='granted'){throw new Error('perm');}
  }
}
function errText(e){
  var m=e&&e.message||'';
  if(m==='noroot'){return 'مفيش مجلد شغل مختار.';}
  if(m==='perm'){return 'المتصفح مرضيش يدي إذن الكتابة.';}
  if(m==='nocp'){return 'معرفتش أحفظ نسخة الرجوع، فمغيّرتش حاجة.';}
  if(m==='binary'){return 'الملف مش نص UTF-8 سليم (أو فيه بايتات ثنائية)، فمش هلمسه.';}
  if(m==='big'){return 'الملف أكبر من 1 ميجا.';}
  if(m==='cap'){return 'مساحة نسخ الرجوع وصلت الحد (50 ميجا). امسح نسخ قديمة الأول.';}
  return 'العملية فشلت ('+m.slice(0,40)+').';
}
async function cpBytes(){var a=await S().all();return a.reduce(function(n,r){return n+T(r.before).length+T(r.after).length;},0);}
async function apply(id){
  var q=QUEUE.filter(function(x){return x.id===id;})[0];
  if(!q||q.status!=='pending'){return {ok:false,err:'الاقتراح ده مش مستني.'};}
  var cp=null;
  try{
    await ensureWrite();
    var cur=await readText(q.path);
    if(cur!==q.base){q.status='failed';q.err='الملف اتغيّر بعد الاقتراح (أو اتمسح). اطلب اقتراح جديد.';renderIfOpen();return {ok:false,err:q.err};}
    if(q.op==='rename'){var ex=await readText(q.to);if(ex!==null){q.status='failed';q.err='ظهر ملف بالاسم الجديد.';renderIfOpen();return {ok:false,err:q.err};}}
    var after=(q.op==='create'||q.op==='overwrite')?q.content:(q.op==='rename'?q.base:null);
    if((await cpBytes())+T(q.base).length+T(after).length>CAPBYTES){throw new Error('cap');}
    cp={id:'c'+nid(),ts:Date.now(),op:q.op,path:q.path,to:q.to,before:q.base,after:after,rootName:ROOTNAME,rolled:false};
    try{await S().put(cp);}catch(e){throw new Error('nocp');}
    try{
      if(q.op==='create'||q.op==='overwrite'){await writeText(q.path,q.content);}
      else if(q.op==='delete'){await removeFile(q.path);}
      else{await writeText(q.to,q.base);await removeFile(q.path);}
    }catch(e){try{await S().del(cp.id);}catch(e2){}throw e;}
    q.status='applied';q.cp=cp.id;q.err='';renderIfOpen();return {ok:true,cp:cp.id};
  }catch(e){q.status='failed';q.err=errText(e);renderIfOpen();return {ok:false,err:q.err};}
}
function reject(id){var q=QUEUE.filter(function(x){return x.id===id;})[0];if(q&&q.status==='pending'){q.status='rejected';renderIfOpen();return true;}return false;}
async function rollback(cpId){
  var all=await S().all(),cp=all.filter(function(r){return r.id===cpId;})[0];
  if(!cp){return {ok:false,err:'نسخة الرجوع مش موجودة.'};}
  if(cp.rolled){return {ok:false,err:'اترجّع قبل كده.'};}
  try{
    await ensureWrite();
    if(ROOTNAME!==cp.rootName){return {ok:false,err:'اختار نفس مجلد الشغل ('+cp.rootName+') الأول.'};}
    var cur=await readText(cp.path),why='';
    if(cp.op==='create'){
      if(cur!==cp.after){why='الملف اتغيّر بعد ما أورا عملته، فمش هلمسه.';}else{await removeFile(cp.path);}
    }else if(cp.op==='overwrite'){
      if(cur!==cp.after){why='الملف اتغيّر بعد ما أورا عدّله، فمش هكتب فوقه.';}else{await writeText(cp.path,cp.before);}
    }else if(cp.op==='delete'){
      if(cur!==null){why='في ملف دلوقتي بنفس الاسم، فمش هكتب فوقه.';}else{await writeText(cp.path,cp.before);}
    }else{
      var moved=await readText(cp.to);
      if(cur!==null||moved!==cp.after){why='الملفات اتغيّرت بعد النقل، فمش هلمسها.';}else{await writeText(cp.path,cp.before);await removeFile(cp.to);}
    }
    if(why){return {ok:false,err:why};}
    cp.rolled=true;cp.rolledTs=Date.now();await S().put(cp);
    renderIfOpen();return {ok:true};
  }catch(e){return {ok:false,err:errText(e)};}
}
async function wipeCheckpoints(){try{await S().clear();}catch(e){}renderIfOpen();}

/* ---- tools: propose + status only ---- */
async function planTool(name,a){
  a=a||{};
  if(name==='pc_plan_propose'){return await propose(a.changes);}
  if(name==='pc_plan_status'){
    if(!QUEUE.length){return 'الطابور فاضي.';}
    return QUEUE.slice(-30).map(function(q){return q.op+' '+q.path+(q.to?' -> '+q.to:'')+': '+({pending:'مستني موافقة',applied:'اتنفّذ',rejected:'اترفض',failed:'فشل'}[q.status]||q.status);}).join('\n');
  }
  return undefined;
}

/* ---- panel ---- */
function el(tag,cls,txt){var e=document.createElement(tag);if(cls){e.className=cls;}if(txt!==undefined){e.textContent=txt;}return e;}
function fmt(t){try{return new Date(t).toLocaleString('ar-EG');}catch(e){return '';}}
function lines(s){return T(s).split('\n');}
function diff(a,b){ /* small line diff, capped */
  var x=lines(a),y=lines(b);
  if(x.length>300||y.length>300){return ['(الملف كبير: '+x.length+' سطر قبل، '+y.length+' بعد)'];}
  var n=x.length,m=y.length,L=[],i,j;
  for(i=0;i<=n;i++){L.push(new Array(m+1).fill(0));}
  for(i=n-1;i>=0;i--){for(j=m-1;j>=0;j--){L[i][j]=x[i]===y[j]?L[i+1][j+1]+1:Math.max(L[i+1][j],L[i][j+1]);}}
  var out=[];i=0;j=0;
  while(i<n&&j<m){if(x[i]===y[j]){i++;j++;}else if(L[i+1][j]>=L[i][j+1]){out.push('- '+x[i++]);}else{out.push('+ '+y[j++]);}}
  while(i<n){out.push('- '+x[i++]);}while(j<m){out.push('+ '+y[j++]);}
  return out.slice(0,60).concat(out.length>60?['… (+'+(out.length-60)+' سطر)']:[]);
}
var OPNAME={create:'إنشاء ملف',overwrite:'تعديل ملف',delete:'مسح ملف',rename:'نقل/إعادة تسمية'};
async function pickRoot(){
  if(typeof window.showDirectoryPicker!=='function'){toast('اختيار مجلد للكتابة مش متاح هنا.');return false;}
  var yes=await confirmCard('اختيار مجلد الشغل','أورا هتقدر تقترح تغييرات جوه المجلد ده بس، ومفيش تغيير بيتنفّذ إلا لما تدوس "وافق" على كل تغيير. بتتحفظ نسخة رجوع قبل أي تغيير. اختيارك للمجلد بيفضل لحد ما تقفل أورا. هيظهر اختيار المجلد دلوقتي، وهيطلب إذن الكتابة.','اختار المجلد');
  if(!yes){return false;}
  try{var h=await window.showDirectoryPicker({mode:'readwrite'});ROOT=h;ROOTNAME=T(h.name);return true;}catch(e){return false;}
}
async function render(){
  var box=document.getElementById('pcPlanBox');if(!box){return;}
  box.innerHTML='';
  box.appendChild(el('div','note','في وضع الخطة أورا بتقترح بس. كل تغيير على ملفاتك مستني موافقتك لوحده، وقبل ما يتنفّذ بتتحفظ نسخة رجوع، وتقدر ترجّعه بزرار. الكتابة جوه مجلد واحد بتختاره، نصوص بس.'));
  var row=el('div','row');var cb=document.createElement('input');cb.type='checkbox';cb.checked=on();
  cb.onchange=async function(){
    if(cb.checked){
      var ok=await confirmCard('تشغيل وضع الخطة؟','المساعد هيقدر يقترح إنشاء/تعديل/مسح/نقل ملفات نصية في مجلد تختاره. مفيش حاجة بتتنفّذ من غير موافقتك على كل تغيير. تمام؟','شغّله');
      if(!ok){cb.checked=false;return;}lsSet(ONKEY,'1');
    }else{lsSet(ONKEY,'0');QUEUE.forEach(function(q){if(q.status==='pending'){q.status='rejected';}});}
    render();
  };
  row.appendChild(cb);row.appendChild(el('span','','وضع الخطة'));box.appendChild(row);
  if(!on()){return;}
  var r2=el('div','row');r2.appendChild(el('span','',ROOT?('مجلد الشغل: '+ROOTNAME):'مفيش مجلد شغل مختار'));
  var pb=el('button','',ROOT?'غيّر المجلد':'اختار المجلد');pb.type='button';pb.onclick=async function(){if(await pickRoot()){render();}};r2.appendChild(pb);box.appendChild(r2);
  box.appendChild(el('div','hd2','تغييرات مستنية'));
  var pend=QUEUE.filter(function(q){return q.status==='pending';});
  if(!pend.length){box.appendChild(el('div','item','مفيش.'));}
  pend.forEach(function(q){
    var it=el('div','item');
    it.appendChild(el('b','',OPNAME[q.op]+': '+q.path+(q.to?' ← إلى '+q.to:'')));
    if(q.why){it.appendChild(el('div','',q.why));}
    var pre=el('pre','pcDiff');
    pre.textContent=q.op==='create'?lines(q.content).slice(0,40).map(function(l){return '+ '+l;}).join('\n'):q.op==='overwrite'?diff(q.base,q.content).join('\n'):q.op==='delete'?lines(q.base).slice(0,20).map(function(l){return '- '+l;}).join('\n'):'(المحتوى زي ما هو)';
    it.appendChild(pre);
    var ok=el('button','','وافق');ok.type='button';
    ok.onclick=async function(){
      if(q.op==='delete'){var y=await confirmCard('مسح ملف','هيتمسح '+q.path+' من المجلد. بتتحفظ نسخة رجوع وتقدر ترجّعه. تمام؟','امسح');if(!y){return;}}
      var r=await apply(q.id);toast(r.ok?'اتنفّذ. نسخة الرجوع محفوظة.':r.err);render();
    };
    var no=el('button','','ارفض');no.type='button';no.onclick=function(){reject(q.id);render();};
    it.appendChild(ok);it.appendChild(no);box.appendChild(it);
  });
  var done=QUEUE.filter(function(q){return q.status==='failed';}).slice(-5);
  done.forEach(function(q){box.appendChild(el('div','item warn',OPNAME[q.op]+' '+q.path+': '+q.err));});
  box.appendChild(el('div','hd2','اللي اتنفّذ (نسخ الرجوع)'));
  var cps=[];try{cps=(await S().all()).sort(function(a,b){return b.ts-a.ts;});}catch(e){}
  if(!cps.length){box.appendChild(el('div','item','مفيش.'));}
  cps.slice(0,20).forEach(function(cp){
    var it=el('div','item',fmt(cp.ts)+' - '+OPNAME[cp.op]+': '+cp.path+(cp.to?' ← '+cp.to:'')+(cp.rolled?' (اترجّع)':''));
    if(!cp.rolled){var b=el('button','','رجّع');b.type='button';b.onclick=async function(){
      var y=await confirmCard('رجوع عن تغيير','هيتم الرجوع عن: '+OPNAME[cp.op]+' '+cp.path+'. لو الملف اتعدّل بعد كده مش هلمسه. تمام؟','رجّع');if(!y){return;}
      var r=await rollback(cp.id);toast(r.ok?'اترجّع':r.err);render();};it.appendChild(b);}
    box.appendChild(it);
  });
  if(cps.length){var w=el('button','','امسح كل نسخ الرجوع');w.type='button';w.onclick=async function(){var y=await confirmCard('مسح نسخ الرجوع','مش هتقدر ترجّع التغييرات اللي فاتت بعد كده. الملفات نفسها مش هتتلمس. تمام؟','امسح');if(y){await wipeCheckpoints();}};box.appendChild(w);}
}
function renderIfOpen(){var p=document.getElementById('pcPlanPanel');if(p&&p.style.display==='block'){render();}}
function ensurePanel(){
  if(document.getElementById('pcPlanPanel')){return;}
  var p=el('div','');p.id='pcPlanPanel';
  var hd=el('div','hd');hd.appendChild(el('span','','خطة التغييرات'));
  var cl=el('button','','إغلاق');cl.type='button';cl.onclick=function(){p.style.display='none';};hd.appendChild(cl);
  p.appendChild(hd);var b=el('div','');b.id='pcPlanBox';p.appendChild(b);document.body.appendChild(p);
}
window.pcPlanToggle=function(){
  ensurePanel();var p=document.getElementById('pcPlanPanel');
  var open=p.style.display==='block';p.style.display=open?'none':'block';
  if(!open){['pcFilesPanel','pcIdxPanel','pcRepairPanel'].forEach(function(i){var e=document.getElementById(i);if(e){e.style.display='none';}});render();}
};
window.pcPlan={propose:propose,apply:apply,reject:reject,rollback:rollback,queue:function(){return QUEUE;},wipe:wipeCheckpoints,on:on,
  setRoot:function(h,name){ROOT=h;ROOTNAME=T(name||(h&&h.name));},root:function(){return ROOT?ROOTNAME:'';},
  _store:function(s){store=s;},cleanPath:cleanPath,diff:diff,render:render};
if(Array.isArray(window.pcCmds)){window.pcCmds.push(['خطة التغييرات (وضع الخطة)','',function(){pcPlanToggle();}]);}

try{
  if(window.TOOLS&&TOOLS[0]&&TOOLS[0].function_declarations){
    var d=TOOLS[0].function_declarations;
    [
     {name:'pc_plan_propose',description:'PROPOSE file changes inside the folder the user picked for plan mode. Nothing is changed by this call: each change waits in a queue for the user to approve it, one by one. Text files only. Each change: op (create, overwrite, delete or rename), path (relative, inside the folder), content (for create and overwrite, the full new text), to (for rename), why (short reason). Read the file first with the file tools before proposing an overwrite.',parameters:{type:'OBJECT',properties:{changes:{type:'ARRAY',items:{type:'OBJECT',properties:{op:{type:'STRING'},path:{type:'STRING'},content:{type:'STRING'},to:{type:'STRING'},why:{type:'STRING'}},required:['op','path']}}},required:['changes']}},
     {name:'pc_plan_status',description:'Show which proposed changes are waiting, applied, rejected or failed (names only, no content).',parameters:{type:'OBJECT',properties:{}}}
    ].forEach(function(t){if(!d.some(function(x){return x.name===t.name;})){d.push(t);}});
  }
}catch(e){console.log('[aura] plan decls',e);}
try{
  if(typeof window.runTool==='function'&&!window.runTool.__pcPlan){
    var orig=window.runTool;
    var wrapped=async function(name,args){var r=await planTool(name,args);if(r!==undefined){return r;}return await orig(name,args);};
    wrapped.__pcPlan=1;wrapped.__pcIdx=orig.__pcIdx;wrapped.__pcFiles=orig.__pcFiles;
    window.runTool=wrapped;
  }
}catch(e){console.log('[aura] plan runTool hook',e);}
})();
