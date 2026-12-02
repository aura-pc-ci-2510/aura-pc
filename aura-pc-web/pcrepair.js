/* ===== Aura self-check and repair =====
   Looks only at Aura's own data in this app (settings, saved lists, skill-pack choices, the file index).
   - Runs at startup (local checks only, no network) and when he asks ("فحص وإصلاح أورا").
   - Fixes by itself ONLY what is inside Aura's own data and can be undone: a broken saved value is
     moved to a snapshot (kept in Aura's own storage) and the key is cleared, so Aura falls back to its default.
   - Every fix goes in a visible log with an undo button.
   - Anything else (the file index on disk, the Ollama connection, missing packs, a full storage) is only
     reported, and a delete needs his yes on a card, per item.
   - No network calls, no code is changed or downloaded, nothing outside Aura is touched. */
(function(){
var IGNKEY='aiRepairIgnore',LOGKEY='aiRepairLog', SNAPKEY='aiRepairSnap', AUTOKEY='aiRepairAuto', SNAPCAP=20, SNAPBYTES=1500000, LOGCAP=60;
var ARR=['aiNotes','aiExpenses','aiTasks','aiRoutines','aiPlaces','aiDocs','aiIncome','aiBills','aiCards','aiProjects','aiTime','aiWird','aiHifz','aiMuh'];
var OBJ=['aiBudget','aiTasbeeh','aiSkillPacksB'];
var PROVIDERS={gemini:1,groq:1,openrouter:1,ollama:1,custom:1,pollinations:1};
function T(s){return String(s==null?'':s);}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}
function lsGet(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);return true;}catch(e){return false;}}
function lsDel(k){try{localStorage.removeItem(k);return true;}catch(e){return false;}}
function readJSON(k,fallback){try{var j=JSON.parse(lsGet(k)||'null');return j==null?fallback:j;}catch(e){return fallback;}}
function id(){return 'r'+Date.now().toString(36)+Math.random().toString(36).slice(2,5);}

function logAdd(kind,msg,snapId){
  var l=readJSON(LOGKEY,[]);if(!Array.isArray(l)){l=[];}
  l.push({id:id(),ts:Date.now(),kind:kind,msg:msg,snap:snapId||'',undone:false});
  while(l.length>LOGCAP){l.shift();}
  lsSet(LOGKEY,JSON.stringify(l));
}
function snaps(){var s=readJSON(SNAPKEY,[]);return Array.isArray(s)?s:[];}
function snapBytes(s){return s.reduce(function(n,x){return n+T(x.raw).length;},0);}
function snapshot(key,raw){
  var s=snaps();
  if(T(raw).length>SNAPBYTES){return '';}
  while(s.length&&(s.length>=SNAPCAP||snapBytes(s)+T(raw).length>SNAPBYTES)){s.shift();}
  var sid=id();s.push({id:sid,ts:Date.now(),key:key,raw:raw});
  return lsSet(SNAPKEY,JSON.stringify(s))?sid:'';
}

/* ---- the checks ---- */
function checkValue(key,kind){
  var raw=lsGet(key);if(raw===null){return null;}
  var v;
  try{v=JSON.parse(raw);}catch(e){return {key:key,raw:raw,why:'قيمة محفوظة بايظة (مش JSON صالح)'};}
  if(kind==='arr'&&!Array.isArray(v)){return {key:key,raw:raw,why:'المفروض قايمة'};}
  if(kind==='obj'&&(!v||typeof v!=='object'||Array.isArray(v))){return {key:key,raw:raw,why:'المفروض كائن'};}
  if(kind==='packs'&&(!v||typeof v!=='object'||!v.packs||typeof v.packs!=='object'||Array.isArray(v.packs))){return {key:key,raw:raw,why:'بيانات حزم المهارات بايظة'};}
  if(kind==='setup'&&(!v||typeof v!=='object'||!Array.isArray(v.items))){return {key:key,raw:raw,why:'تقرير التجهيز بايظ'};}
  return null;
}
function checkSettings(){
  var out=[],p=lsGet('aiProvider');
  if(p!==null&&!PROVIDERS[p]){out.push({key:'aiProvider',raw:p,why:'مزود غير معروف: '+p.slice(0,30)});}
  return out;
}
async function checkIndex(){
  var out=[];
  if(!window.indexedDB){return out;}
  try{
    var db=await new Promise(function(res,rej){var r=indexedDB.open('aura-index',1);r.onupgradeneeded=function(){r.result.createObjectStore('folders',{keyPath:'id'});};r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error);};});
    var all=await new Promise(function(res,rej){var q=db.transaction('folders').objectStore('folders').getAll();q.onsuccess=function(){res(q.result||[]);};q.onerror=function(){rej(q.error);};});
    db.close();
    all.forEach(function(r){
      var bad=!r||!r.id||!Array.isArray(r.chunks)||r.chunks.some(function(c){return !c||typeof c.t!=='string'||typeof c.p!=='string';});
      if(bad){out.push({id:r&&r.id,name:r&&r.name});}
    });
  }catch(e){}
  return out;
}
async function dropIndexRecord(rid){
  var db=await new Promise(function(res,rej){var r=indexedDB.open('aura-index',1);r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error);};});
  await new Promise(function(res,rej){var tx=db.transaction('folders','readwrite');tx.objectStore('folders').delete(rid);tx.oncomplete=res;tx.onerror=function(){rej(tx.error);};});
  db.close();
}
function storageUsed(){var n=0;try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);n+=k.length+T(localStorage.getItem(k)).length;}}catch(e){}return n*2;}

/* check(opts): opts.fix=true applies the safe, undoable fixes. Returns what was found, fixed and what waits for a yes. */
async function check(opts){
  opts=opts||{};
  var res={fixed:[],pending:[],notes:[],ok:[]};
  var problems=[];
  ['ollamaUrl','customUrl'].forEach(function(k){
    var u=lsGet(k);if(u===null||u===''){return;}
    var ok=false;try{var x=new URL(u);ok=x.protocol==='http:'||x.protocol==='https:';}catch(e){}
    if(!ok){res.notes.push('العنوان في '+k+' مش صالح. صلّحه من الإعدادات (أنا مش بغيّره).');}
  });
  ARR.forEach(function(k){var p=checkValue(k,'arr');if(p){problems.push(p);}});
  OBJ.forEach(function(k){var p=checkValue(k,'obj');if(p){problems.push(p);}});
  var pk=checkValue('aiSkillPacks','packs');if(pk){problems.push(pk);}
  var su=checkValue('aiSetupReport','setup');if(su){problems.push(su);}
  checkSettings().forEach(function(p){problems.push(p);});
  var ign=readJSON(IGNKEY,{});if(!ign||typeof ign!=='object'||Array.isArray(ign)){ign={};}
  var ignChanged=false;
  Object.keys(ign).forEach(function(k){if(lsGet(k)!==ign[k]){delete ign[k];ignChanged=true;}});
  if(ignChanged){lsSet(IGNKEY,JSON.stringify(ign));}
  var kept=0;
  problems=problems.filter(function(p){if(Object.prototype.hasOwnProperty.call(ign,p.key)&&ign[p.key]===p.raw){kept++;return false;}return true;});
  if(kept){res.notes.push('سبت '+kept+' قيمة زي ما رجّعتها بإيدك. هرجع أصلّحها لو اتغيّرت.');}
  problems.forEach(function(p){
    if(!opts.fix){res.pending.push({kind:'value',key:p.key,why:p.why,fixable:true});return;}
    var sid=snapshot(p.key,p.raw);
    if(!sid){res.pending.push({kind:'value',key:p.key,why:p.why+' (كبيرة أوي على النسخة الاحتياطية الداخلية، محتاجة موافقتك)',fixable:false});return;}
    lsDel(p.key);
    var msg=p.key+': '+p.why+'. اتنقلت لنسخة احتياطية جوه أورا واتمسحت من الإعدادات، وأورا بترجع للافتراضي.';
    logAdd('fix',msg,sid);res.fixed.push({key:p.key,why:p.why,snap:sid});
  });
  /* the file index: reported, deleting a record needs a yes */
  var badIdx=await checkIndex();
  badIdx.forEach(function(r){res.pending.push({kind:'index',recordId:r.id,why:'فهرس محفوظ بايظ'+(r.name?' ('+T(r.name)+')':'')+'، المسح محتاج موافقتك',fixable:false});});
  /* in-memory index: drop malformed chunks (rebuilt data only, nothing stored changes) */
  if(window.PC_INDEX&&opts.fix){
    window.PC_INDEX.forEach(function(fo){
      if(!fo||!Array.isArray(fo.chunks)){return;}
      var before=fo.chunks.length;
      fo.chunks=fo.chunks.filter(function(c){return c&&typeof c.t==='string'&&typeof c.p==='string';});
      if(fo.chunks.length!==before){fo._idx=null;logAdd('fix','فهرس "'+T(fo.name)+'": اتشالت '+(before-fo.chunks.length)+' قطعة بايظة من الذاكرة.','');res.fixed.push({key:'index:'+fo.name,why:'قطع بايظة'});}
    });
  }
  /* things only reported */
  var used=storageUsed();
  if(used>4500000){res.notes.push('مساحة التخزين المحلي قربت تخلص (حوالي '+(used/1048576).toFixed(1)+' ميجا). امسح محادثات أو فهارس قديمة، أو خد نسخة احتياطية.');}
  try{
    var want=(window.AURA_PACK_FILES||[]).length,have=(window.pcPacks&&window.pcPacks.bundled?window.pcPacks.bundled().length:0);
    if(want&&have<want){res.notes.push('حزم مهارات ناقصة: اتحمّل '+have+' من '+want+'. قفّل أورا وافتحها تاني، ولو فضلت كده أعد تثبيت النسخة.');}
    else if(want){res.ok.push('حزم المهارات '+have+' من '+want);}
  }catch(e){}
  if(lsGet('aiProvider')==='ollama'&&opts.probe){
    var base=(lsGet('ollamaUrl')||'http://localhost:11434').replace(/\/+$/,''),model=(lsGet('ollamaModel')||'llama3.2').trim();
    var hostOk=false;try{var hn=new URL(base).hostname;hostOk=hn==='localhost'||hn==='127.0.0.1'||hn==='[::1]'||hn==='::1';}catch(e){}
    if(!hostOk){res.notes.push('عنوان Ollama مش على جهازك، فمش هفحصه من هنا.');return res;}
    try{
      var c=new AbortController(),tm=setTimeout(function(){c.abort();},4000);
      var r=await fetch(base+'/api/tags',{signal:c.signal});clearTimeout(tm);
      var j=r.ok?await r.json():null,names=((j&&j.models)||[]).map(function(m){return T(m.name);});
      if(!r.ok){res.notes.push('Ollama رد بحالة '+r.status+'. افتح "فحص الإعدادات" من لوحة الأوامر.');}
      else if(!names.some(function(n){return n===model||n.split(':')[0]===model||n.indexOf(model+':')===0;})){res.notes.push('الموديل '+model+' مش منزّل في Ollama. لو عايزه: ollama pull '+model+' (أنا مش بنزّل حاجة لوحدي).');}
      else{res.ok.push('Ollama شغال والموديل '+model+' موجود');}
    }catch(e){res.notes.push('Ollama مش بيرد على '+base+'. اتأكد إنه شغال.');}
  }
  return res;
}

/* ---- undo ---- */
function undo(logId){
  var l=readJSON(LOGKEY,[]),e=l.filter(function(x){return x.id===logId;})[0];
  if(!e||!e.snap||e.undone){return false;}
  var s=snaps(),sn=s.filter(function(x){return x.id===e.snap;})[0];
  if(!sn){return false;}
  if(lsGet(sn.key)!==null){return false;} /* he has since set the key again: do not overwrite */
  if(!lsSet(sn.key,sn.raw)){return false;}
  e.undone=true;lsSet(LOGKEY,JSON.stringify(l));
  var ig=readJSON(IGNKEY,{});if(!ig||typeof ig!=='object'||Array.isArray(ig)){ig={};}ig[sn.key]=sn.raw;lsSet(IGNKEY,JSON.stringify(ig));
  logAdd('undo',sn.key+': رجّعت القيمة القديمة.','');
  return true;
}

/* ---- panel ---- */
function el(tag,cls,txt){var e=document.createElement(tag);if(cls){e.className=cls;}if(txt!==undefined){e.textContent=txt;}return e;}
function fmt(t){try{return new Date(t).toLocaleString('ar-EG');}catch(e){return '';}}
async function render(res){
  var box=document.getElementById('pcRepairBox');if(!box){return;}
  box.innerHTML='';
  box.appendChild(el('div','note','الفحص بيبص على بيانات أورا بس. اللي جوه أورا وممكن يتراجع عنه بيتصلح لوحده ويتسجّل هنا مع زرار رجوع. أي حاجة برا أورا أو مش بترجع بتستنى موافقتك.'));
  var row=el('div','row');
  var cb=document.createElement('input');cb.type='checkbox';cb.checked=lsGet(AUTOKEY)!=='0';cb.onchange=function(){lsSet(AUTOKEY,cb.checked?'1':'0');};
  row.appendChild(cb);row.appendChild(el('span','','فحص تلقائي لما أورا تفتح (من غير نت)'));box.appendChild(row);
  var go=el('button','','افحص وصلّح دلوقتي');go.type='button';go.onclick=async function(){try{var r=await check({fix:true,probe:true});render(r);}catch(e){box.appendChild(el('div','item warn','الفحص وقع في مشكلة غير متوقعة، ومفيش حاجة اتغيّرت بعدها. جرّب تاني.'));}};box.appendChild(go);
  if(res){
    var h=el('div','hd2','نتيجة آخر فحص');box.appendChild(h);
    res.ok.forEach(function(t){box.appendChild(el('div','item','تمام: '+t));});
    res.fixed.forEach(function(f){box.appendChild(el('div','item','اتصلّح: '+f.key+' ('+f.why+')'));});
    res.notes.forEach(function(t){box.appendChild(el('div','item warn',t));});
    res.pending.forEach(function(p){
      var it=el('div','item warn',p.why+(p.key?' ['+p.key+']':''));
      if(p.kind==='index'){
        var b=el('button','','مسح الفهرس التالف');b.type='button';
        b.onclick=async function(){
          var ok=await confirmCard('مسح فهرس تالف','هيتمسح الفهرس المحفوظ ده من تخزين أورا ومش بيترجع. الملفات الأصلية على جهازك مش هتتلمس، وتقدر تفهرس المجلد تاني. موافق؟','امسح');
          if(ok){try{await dropIndexRecord(p.recordId);logAdd('approved','اتمسح فهرس محفوظ تالف بموافقتك.','');toast('اتمسح');render(await check({fix:false}));}catch(e){toast('معرفتش أمسحه');}}
        };it.appendChild(b);
      }
      box.appendChild(it);
    });
    if(!res.ok.length&&!res.fixed.length&&!res.notes.length&&!res.pending.length){box.appendChild(el('div','item','مفيش مشاكل.'));}
  }
  box.appendChild(el('div','hd2','سجل الإصلاح'));
  var l=readJSON(LOGKEY,[]);if(!Array.isArray(l)){l=[];}
  if(!l.length){box.appendChild(el('div','item','السجل فاضي.'));}
  l.slice().reverse().slice(0,20).forEach(function(e){
    var r2=el('div','item',fmt(e.ts)+' - '+e.msg+(e.undone?' (اترجع)':''));
    if(e.kind==='fix'&&e.snap&&!e.undone){var u=el('button','','رجّع');u.type='button';u.onclick=function(){if(undo(e.id)){toast('اترجّعت القيمة القديمة');}else{toast('مقدرتش أرجّعها (اتغيّرت بعد كده أو النسخة اتمسحت)');}render(res);};r2.appendChild(u);}
    box.appendChild(r2);
  });
}
function ensurePanel(){
  if(document.getElementById('pcRepairPanel')){return;}
  var p=el('div','');p.id='pcRepairPanel';
  var hd=el('div','hd');hd.appendChild(el('span','','فحص وإصلاح أورا'));
  var cl=el('button','','إغلاق');cl.type='button';cl.onclick=function(){p.style.display='none';};hd.appendChild(cl);
  p.appendChild(hd);var b=el('div','');b.id='pcRepairBox';p.appendChild(b);document.body.appendChild(p);
}
window.pcRepairToggle=async function(){
  ensurePanel();var p=document.getElementById('pcRepairPanel');
  var open=p.style.display==='block';p.style.display=open?'none':'block';
  if(!open){['pcFilesPanel','pcIdxPanel'].forEach(function(i){var e=document.getElementById(i);if(e){e.style.display='none';}});try{render(await check({fix:false,probe:false}));}catch(e){var b=document.getElementById('pcRepairBox');if(b){b.textContent='الفحص وقع في مشكلة غير متوقعة.';}}}
};
window.pcRepair={check:check,undo:undo,log:function(){return readJSON(LOGKEY,[]);},snaps:snaps,dropIndexRecord:dropIndexRecord,render:render};
if(Array.isArray(window.pcCmds)){window.pcCmds.push(['فحص وإصلاح أورا','',function(){pcRepairToggle();}]);}

/* ---- startup: local checks only, quiet unless something was fixed ---- */
async function startup(){
  if(lsGet(AUTOKEY)==='0'){return;}
  try{
    var r=await check({fix:true,probe:false});
    if(r.fixed.length){toast('أورا صلّحت '+r.fixed.length+' حاجة في بياناتها. التفاصيل في "فحص وإصلاح أورا".');}
    else if(r.pending.length){toast('في حاجة محتاجة موافقتك في "فحص وإصلاح أورا".');}
  }catch(e){}
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',function(){setTimeout(startup,1500);});}else{setTimeout(startup,1500);}
})();
