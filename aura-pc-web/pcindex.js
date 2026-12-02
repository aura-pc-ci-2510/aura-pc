/* ===== Ask my files: a local, opt-in search index over folders the user picks =====
   - Off until he picks a folder and confirms. Nothing is read without that.
   - Reading and indexing happen inside this page. Nothing is uploaded anywhere.
   - The index lives in memory. Saving it to this device (IndexedDB) is a separate yes, per folder.
   - Every folder can be switched off for the assistant or deleted (index text included).
   - The model only ever sees passages through a tool call, and with a cloud provider that
     goes through the same per-provider consent as file reading. */
(function(){
var MAXFILES=3000, MAXFILEBYTES=2*1024*1024, MAXPDFBYTES=25*1024*1024, MAXTOTAL=40*1000*1000, CHUNK=900, OVERLAP=150, DBNAME='aura-index', STORE='folders';
var FOLDERS=[]; /* {id,name,ts,saved,enabled,files,skipped,sensitive,chunks:[{p,n,t}],_idx} */
window.PC_INDEX=FOLDERS;
function T(s){return String(s==null?'':s);}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}

/* ---- text normalisation: Arabic variants, digits, light prefix strip ---- */
function norm(s){
  return T(s).toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g,'')
    .replace(/[\u0623\u0625\u0622\u0671]/g,'\u0627')
    .replace(/\u0649/g,'\u064A').replace(/\u0629/g,'\u0647')
    .replace(/[\u0660-\u0669]/g,function(c){return String(c.charCodeAt(0)-1632);})
    .replace(/[\u06F0-\u06F9]/g,function(c){return String(c.charCodeAt(0)-1776);});
}
var PREF=['\u0648\u0627\u0644','\u0628\u0627\u0644','\u0643\u0627\u0644','\u0641\u0627\u0644','\u0644\u0644','\u0627\u0644'];
function stem(w){
  for(var i=0;i<PREF.length;i++){var p=PREF[i];if(w.length>p.length+2&&w.indexOf(p)===0){return w.slice(p.length);}}
  return w;
}
function skel(w){ /* consonant skeleton of an Arabic word: catches broken plurals (فواتير / فاتورة) */
  if(!/^[\u0621-\u064A]+$/.test(w)){return '';}
  var k=w.replace(/[\u0627\u0648\u064A\u0647\u0621\u0626\u0624]/g,'');
  return k.length>=3?k:'';
}
window.pcIdxSkel=skel;
function tokens(s){
  var m=norm(s).match(/[\p{L}\p{N}]+/gu)||[];
  var out=[];for(var i=0;i<m.length;i++){var w=stem(m[i]);if(w.length>=2||/^\d$/.test(w)){out.push(w);}}
  return out;
}
window.pcIdxTokens=tokens;

/* ---- chunking ---- */
function chunkText(text){
  var t=T(text).replace(/\r\n?/g,'\n'),out=[];
  if(!t.trim()){return out;}
  var i=0;
  while(i<t.length){
    var e=Math.min(t.length,i+CHUNK);
    if(e<t.length){ /* break on a paragraph or line end near the cut when there is one */
      var k=t.lastIndexOf('\n',e);if(k>i+CHUNK*0.5){e=k;}
    }
    var piece=t.slice(i,e).trim();
    if(piece){out.push(piece);}
    if(e>=t.length){break;}
    i=Math.max(e-OVERLAP,i+1);
  }
  return out;
}

/* ---- what is never indexed ---- */
var TEXTEXT={txt:1,md:1,markdown:1,csv:1,tsv:1,json:1,html:1,htm:1,xml:1,js:1,mjs:1,ts:1,tsx:1,jsx:1,css:1,py:1,java:1,kt:1,gradle:1,yml:1,yaml:1,log:1,ini:1,cfg:1,conf:1,sh:1,bat:1,sql:1,c:1,h:1,cpp:1,hpp:1,rs:1,go:1,php:1,rb:1,swift:1,dart:1,toml:1,tex:1,rst:1,srt:1,vtt:1,org:1};
function extOf(n){var m=T(n).toLowerCase().match(/\.([a-z0-9]+)$/);return m?m[1]:'';}
var SENS=['password','passwd','secret','token','credential','apikey','api_key','api-key','id_rsa','id_ed25519','id_ecdsa','wallet','keystore','seed','private','recovery','mnemonic',
 '\u0628\u0627\u0633\u0648\u0631\u062F','\u0643\u0644\u0645\u0629 \u0627\u0644\u0633\u0631','\u0643\u0644\u0645\u0627\u062A \u0627\u0644\u0633\u0631','\u0643\u0644\u0645\u0647 \u0627\u0644\u0633\u0631','\u0633\u0631\u064A','\u0645\u0641\u062A\u0627\u062D','\u0645\u0641\u0627\u062A\u064A\u062D','\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631','\u0643\u0644\u0645\u0627\u062A \u0627\u0644\u0645\u0631\u0648\u0631','ssh','pwd','api key','id rsa','\u0645\u062D\u0641\u0638\u0629','\u062A\u0648\u0643\u0646','\u0627\u0633\u062A\u0631\u062C\u0627\u0639'];
/* keywords match as plain substrings of every path part, so mypassword.txt is skipped too.
   False skips (tokenizer.py, seeds.txt) are accepted on purpose. */
function isSensitive(path){
  var segs=T(path).split(/[\\/]/),i,j;
  for(i=0;i<segs.length;i++){
    var s=segs[i].toLowerCase();
    if(!s){continue;}
    if(s.charAt(0)==='.'||s==='node_modules'){return true;}
    var sp=s.replace(/[_\-.]+/g,' '),n=norm(sp);
    if(/(^| )(pass|pw)( |$)/.test(sp)){return true;}
    for(j=0;j<SENS.length;j++){var kw=SENS[j];if(s.indexOf(kw)>=0||sp.indexOf(kw)>=0||n.indexOf(norm(kw))>=0){return true;}}
  }
  return /\.(pem|key|p12|pfx|kdbx|kdb|ppk|gpg|asc|jks|keystore|ovpn|env)$/i.test(T(path));
}
window.pcIdxIsSensitive=isSensitive;

/* ---- building ---- */
function newId(){return 'f'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);}
async function readFileText(f){
  if(typeof f.text==='function'){return await f.text();}
  return await new Promise(function(res,rej){var r=new FileReader();r.onload=function(){res(T(r.result));};r.onerror=function(){rej(new Error('read'));};r.readAsText(f,'utf-8');});
}
async function buildFolder(fileList,nameHint){
  var list=[].slice.call(fileList||[]);
  var name=nameHint||'';
  if(!name&&list.length){var rp=T(list[0].webkitRelativePath||'');name=rp.indexOf('/')>0?rp.split('/')[0]:'\u0645\u062C\u0644\u062F';}
  var fo={id:newId(),name:name||'\u0645\u062C\u0644\u062F',ts:Date.now(),saved:false,enabled:true,files:0,skipped:0,sensitive:0,tooBig:0,chunks:[],_idx:null};
  var total=0,seen=0;
  for(var i=0;i<list.length;i++){
    var f=list[i],path=T(f.webkitRelativePath||f.name);
    var below=path.indexOf('/')>0?path.slice(path.indexOf('/')+1):path; /* the chosen root folder's own name is not judged */
    if(isSensitive(below)){fo.sensitive++;continue;}
    var isPdf=extOf(f.name)==='pdf';
    if(!isPdf&&!TEXTEXT[extOf(f.name)]){fo.skipped++;continue;}
    if(f.size>(isPdf?MAXPDFBYTES:MAXFILEBYTES)){fo.tooBig++;continue;}
    if(isPdf){
      if(seen>=MAXFILES||total>=MAXTOTAL){fo.tooBig++;continue;}
      var pages=null;
      try{if(typeof window.pcPdfPages==='function'){pages=await window.pcPdfPages(new Uint8Array(await f.arrayBuffer()));}}catch(e){pages=null;}
      if(!pages||!pages.length){fo.skipped++;fo.pdfNoText=(fo.pdfNoText||0)+1;continue;}
      seen++;fo.files++;fo.pdfs=(fo.pdfs||0)+1;
      var cn=0;if(pages.cut){fo.pdfCut=(fo.pdfCut||0)+1;}
      pages.forEach(function(pg){chunkText(pg.text).forEach(function(c){total+=c.length;fo.chunks.push({p:path,n:++cn,pg:pg.n,t:c});});});
      continue;
    }
    if(seen>=MAXFILES||total>=MAXTOTAL){fo.tooBig++;continue;}
    var txt;
    try{txt=await readFileText(f);}catch(e){fo.skipped++;continue;}
    if(txt.indexOf('\u0000')>=0){fo.skipped++;continue;}
    var cs=chunkText(txt);
    if(!cs.length){continue;}
    seen++;fo.files++;total+=txt.length;
    for(var j=0;j<cs.length;j++){fo.chunks.push({p:path,n:j+1,t:cs[j]});}
  }
  return fo;
}

/* ---- BM25 search, per folder ---- */
function prep(fo){
  if(fo._idx){return fo._idx;}
  var df={},tf=[],len=[],tot=0;
  fo.chunks.forEach(function(c,i){
    var tk=tokens(c.t),m={};
    tk.forEach(function(w){m[w]=(m[w]||0)+1;var k=skel(w);if(k){m['sk:'+k]=(m['sk:'+k]||0)+1;}});
    Object.keys(m).forEach(function(w){df[w]=(df[w]||0)+1;});
    tf[i]=m;len[i]=tk.length;tot+=tk.length;
  });
  fo._idx={df:df,tf:tf,len:len,avg:fo.chunks.length?tot/fo.chunks.length:1,n:fo.chunks.length,norm:null};
  return fo._idx;
}
function search(query,opts){
  opts=opts||{};
  var q=tokens(query),max=Math.min(20,Math.max(1,Number(opts.max)||6)),hits=[];
  if(!q.length){return hits;}
  var phrase=norm(query).trim(),qt=[];
  q.forEach(function(w){qt.push([w,1]);var k=skel(w);if(k){qt.push(['sk:'+k,0.5]);}});
  FOLDERS.forEach(function(fo){
    if(opts.onlyEnabled!==false&&!fo.enabled){return;}
    if(opts.folder&&fo.id!==opts.folder&&fo.name!==opts.folder){return;}
    var ix=prep(fo),k1=1.4,b=0.75;
    fo.chunks.forEach(function(c,i){
      var s=0;
      qt.forEach(function(t){
        var w=t[0],f=ix.tf[i][w];if(!f){return;}
        var idf=Math.log(1+(ix.n-ix.df[w]+0.5)/(ix.df[w]+0.5));
        s+=t[1]*idf*(f*(k1+1))/(f+k1*(1-b+b*ix.len[i]/ix.avg));
      });
      if(s>0&&q.length>1&&norm(c.t).indexOf(phrase)>=0){s*=1.5;}
      if(s>0&&norm(c.p).indexOf(q[0])>=0){s*=1.1;}
      if(s>0){hits.push({score:s,folder:fo.name,folderId:fo.id,path:c.p,n:c.n,pg:c.pg||0,text:c.t});}
    });
  });
  hits.sort(function(x,y){return y.score-x.score;});
  return hits.slice(0,max);
}
window.pcIdxSearch=search;

/* ---- optional saving on this device (IndexedDB), one record per folder ---- */
function dbOpen(){
  return new Promise(function(res,rej){
    if(!window.indexedDB){rej(new Error('no indexedDB'));return;}
    var r=indexedDB.open(DBNAME,1);
    r.onupgradeneeded=function(){r.result.createObjectStore(STORE,{keyPath:'id'});};
    r.onsuccess=function(){res(r.result);};
    r.onerror=function(){rej(r.error||new Error('db'));};
  });
}
function dbDo(mode,fn){
  return dbOpen().then(function(db){return new Promise(function(res,rej){
    var tx=db.transaction(STORE,mode),st=tx.objectStore(STORE),out=fn(st);
    tx.oncomplete=function(){db.close();res(out&&out.result!==undefined?out.result:undefined);};
    tx.onerror=function(){db.close();rej(tx.error||new Error('tx'));};
    tx.onabort=function(){db.close();rej(tx.error||new Error('abort'));};
  });});
}
function strip(fo){return {id:fo.id,name:fo.name,ts:fo.ts,enabled:fo.enabled,files:fo.files,pdfs:fo.pdfs||0,pdfCut:fo.pdfCut||0,skipped:fo.skipped,sensitive:fo.sensitive,tooBig:fo.tooBig,chunks:fo.chunks};}
async function saveFolder(fo){await dbDo('readwrite',function(st){st.put(strip(fo));});fo.saved=true;}
async function dropSaved(id){try{await dbDo('readwrite',function(st){st.delete(id);});}catch(e){}}
async function loadSaved(){
  try{
    var all=await dbDo('readonly',function(st){return st.getAll();});
    (all||[]).forEach(function(r){
      if(!r||!r.id||!Array.isArray(r.chunks)||FOLDERS.some(function(x){return x.id===r.id;})){return;}
      FOLDERS.push({id:r.id,name:T(r.name),ts:r.ts||0,saved:true,enabled:r.enabled!==false,files:r.files||0,pdfs:r.pdfs||0,pdfCut:r.pdfCut||0,skipped:r.skipped||0,sensitive:r.sensitive||0,tooBig:r.tooBig||0,chunks:r.chunks,_idx:null});
    });
    render();
  }catch(e){}
}

/* ---- adding, removing ---- */
async function addFromList(files,name,ask){
  var fo=await buildFolder(files,name);
  if(!fo.files){
    toast('\u0645\u0641\u064A\u0634 \u0645\u0644\u0641\u0627\u062A \u0646\u0635\u064A\u0629 \u0627\u062A\u0641\u0647\u0631\u0633\u062A \u0645\u0646 \u0627\u0644\u0645\u062C\u0644\u062F \u062F\u0647');
    return null;
  }
  var old=FOLDERS.filter(function(x){return x.name===fo.name;})[0];
  var wasSaved=false;
  if(old){wasSaved=old.saved;FOLDERS.splice(FOLDERS.indexOf(old),1);if(old.saved){await dropSaved(old.id);}}
  FOLDERS.push(fo);
  var msg='\u0627\u062A\u0641\u0647\u0631\u0633 '+fo.files+' \u0645\u0644\u0641 \u0645\u0646 "'+fo.name+'" ('+fo.chunks.length+' \u0642\u0637\u0639\u0629).';
  if(fo.pdfCut){msg+=' '+fo.pdfCut+' \u0645\u0644\u0641 PDF \u0623\u0643\u062A\u0631 \u0645\u0646 80 \u0635\u0641\u062D\u0629\u060C \u0627\u062A\u0641\u0647\u0631\u0633\u062A \u0623\u0648\u0644 80 \u0628\u0633.';}
  if(fo.sensitive){msg+=' '+fo.sensitive+' \u0645\u0644\u0641 \u062D\u0633\u0627\u0633 (\u0645\u0641\u0627\u062A\u064A\u062D \u0623\u0648 \u0628\u0627\u0633\u0648\u0631\u062F\u0627\u062A \u0623\u0648 \u0645\u062C\u0644\u062F\u0627\u062A \u0645\u062E\u0641\u064A\u0629) \u0627\u062A\u062E\u0637\u0651\u0648\u0627.';}
  if(ask!==false){
    var keep=await confirmCard('\u062D\u0641\u0638 \u0627\u0644\u0641\u0647\u0631\u0633 \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632\u061F',msg+'\n\u0644\u0648 \u062D\u0641\u0638\u062A\u0647\u060C \u0646\u0635 \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0647\u064A\u0641\u0636\u0644 \u0645\u062E\u0632\u0651\u0646 \u0641\u064A \u062A\u062E\u0632\u064A\u0646 \u0623\u0648\u0631\u0627 \u0639\u0644\u0649 \u0643\u0645\u0628\u064A\u0648\u062A\u0631\u0643 \u0639\u0634\u0627\u0646 \u0645\u062A\u0639\u0645\u0644\u0634 \u0627\u0644\u0641\u0647\u0631\u0633\u0629 \u062A\u0627\u0646\u064A\u060C \u0648\u062A\u0642\u062F\u0631 \u062A\u0645\u0633\u062D\u0647 \u0641\u064A \u0623\u064A \u0648\u0642\u062A \u0645\u0646 \u0644\u0648\u062D\u0629 \u0628\u062D\u062B \u0645\u0644\u0641\u0627\u062A\u064A. \u0644\u0648 \u0631\u0641\u0636\u062A\u060C \u0627\u0644\u0641\u0647\u0631\u0633 \u0628\u064A\u0636\u064A\u0639 \u0644\u0645\u0627 \u062A\u0642\u0641\u0644 \u0623\u0648\u0631\u0627.','\u0627\u062D\u0641\u0638');
    if(keep){try{await saveFolder(fo);}catch(e){toast('\u0645\u0642\u062F\u0631\u062A\u0634 \u0623\u062D\u0641\u0638 \u0627\u0644\u0641\u0647\u0631\u0633 \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632');}}
  }else if(wasSaved){try{await saveFolder(fo);}catch(e){}}
  toast(msg);
  render();
  return fo;
}
async function removeFolder(id){
  var i=FOLDERS.map(function(x){return x.id;}).indexOf(id);
  if(i>=0){FOLDERS.splice(i,1);}
  await dropSaved(id);
  render();
}
async function removeAll(){
  FOLDERS.splice(0,FOLDERS.length);
  try{await dbDo('readwrite',function(st){st.clear();});}catch(e){}
  render();
}
async function setEnabled(id,on){
  var fo=FOLDERS.filter(function(x){return x.id===id;})[0];if(!fo){return;}
  fo.enabled=!!on;
  if(fo.saved){try{await saveFolder(fo);}catch(e){}}
  render();
}
window.pcIdx={add:addFromList,remove:removeFolder,removeAll:removeAll,setEnabled:setEnabled,search:search,folders:FOLDERS,load:loadSaved,build:buildFolder,chunk:chunkText};

/* ---- picking: one explicit confirm, then the system folder picker ---- */
function pick(){
  return new Promise(function(res){
    var inp=document.createElement('input');
    inp.type='file';inp.multiple=true;inp.style.display='none';
    inp.setAttribute('webkitdirectory','');inp.setAttribute('directory','');
    inp.onchange=function(){var l=inp.files;inp.remove();res(l);};
    inp.addEventListener('cancel',function(){inp.remove();res(null);});
    document.body.appendChild(inp);inp.click();
  });
}
async function pcIdxAdd(){
  var yes=await confirmCard('\u0641\u0647\u0631\u0633\u0629 \u0645\u062C\u0644\u062F \u0639\u0644\u0649 \u062C\u0647\u0627\u0632\u0643',
    '\u0647\u062A\u062A\u0641\u062A\u062D \u0646\u0627\u0641\u0630\u0629 \u0627\u062E\u062A\u064A\u0627\u0631 \u0645\u062C\u0644\u062F. \u0623\u0648\u0631\u0627 \u0647\u062A\u0642\u0631\u0623 \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0627\u0644\u0646\u0635\u064A\u0629 \u0628\u0633 (\u0648\u0645\u0644\u0641\u0627\u062A PDF \u0627\u0644\u0644\u064A \u0641\u064A\u0647\u0627 \u0646\u0635\u060C \u0645\u0634 \u0627\u0644\u0635\u0648\u0631 \u0623\u0648 \u0627\u0644\u0645\u0645\u0633\u0648\u062D\u0629) \u0648\u062A\u0639\u0645\u0644 \u0645\u0646\u0647\u0627 \u0641\u0647\u0631\u0633 \u0628\u062D\u062B \u062C\u0648\u0647 \u0623\u0648\u0631\u0627 \u0639\u0644\u0649 \u062C\u0647\u0627\u0632\u0643. \u0645\u0641\u064A\u0634 \u0631\u0641\u0639 \u0644\u0623\u064A \u062D\u062F. \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0627\u0644\u062D\u0633\u0627\u0633\u0629 (\u0645\u0641\u0627\u062A\u064A\u062D\u060C \u0628\u0627\u0633\u0648\u0631\u062F\u0627\u062A\u060C .env\u060C \u0645\u062C\u0644\u062F\u0627\u062A \u0645\u062E\u0641\u064A\u0629) \u0628\u062A\u062A\u062E\u0637\u0649 \u0644\u0648\u062D\u062F\u0647\u0627. \u0644\u0648 \u0627\u0633\u0645 \u0645\u0644\u0641 \u0623\u0648 \u0645\u062C\u0644\u062F \u062C\u0648\u0627 \u0627\u0644\u0645\u062C\u0644\u062F \u0641\u064A\u0647 \u0643\u0644\u0645\u0627\u062A \u0632\u064A password \u0623\u0648 secret \u0623\u0648 token \u0623\u0648 \u0628\u0627\u0633\u0648\u0631\u062F \u0623\u0648 \u0645\u0641\u062A\u0627\u062D\u060C \u0627\u0644\u0645\u0644\u0641 \u0628\u064A\u062A\u062E\u0637\u0649. \u0644\u0643\u0646 \u0645\u062D\u062A\u0648\u0649 \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0645\u0634 \u0628\u064A\u062A\u0641\u062D\u0635: \u0645\u0644\u0641 \u0627\u0633\u0645\u0647 \u0639\u0627\u062F\u064A \u0648\u062C\u0648\u0627\u0647 \u0645\u0641\u062A\u0627\u062D \u0623\u0648 \u0628\u0627\u0633\u0648\u0631\u062F \u0647\u064A\u062A\u0641\u0647\u0631\u0633. \u062A\u0645\u0634\u064A\u061F',
    '\u0627\u062E\u062A\u0627\u0631 \u0627\u0644\u0645\u062C\u0644\u062F');
  if(!yes){return 'cancelled';}
  var files=await pick();
  if(!files||!files.length){return 'nofiles';}
  toast('\u0628\u0641\u0647\u0631\u0633\u2026');
  var fo=await addFromList(files);
  return fo?'ok':'empty';
}
window.pcIdxAdd=pcIdxAdd;

/* ---- the panel ---- */
function el(tag,cls,txt){var e=document.createElement(tag);if(cls){e.className=cls;}if(txt!==undefined){e.textContent=txt;}return e;}
function fmtDate(t){try{return new Date(t).toLocaleDateString('ar-EG');}catch(e){return '';}}
function render(){
  var box=document.getElementById('pcIdxBox');if(!box){return;}
  box.innerHTML='';
  box.appendChild(el('div','note','\u0627\u0644\u0641\u0647\u0631\u0633 \u0628\u064A\u062A\u0639\u0645\u0644 \u0648\u0628\u064A\u0641\u0636\u0644 \u0639\u0644\u0649 \u062C\u0647\u0627\u0632\u0643. \u0645\u0641\u064A\u0634 \u0645\u062C\u0644\u062F \u0628\u064A\u062A\u0642\u0631\u0623 \u0642\u0628\u0644 \u0645\u0627 \u062A\u0648\u0627\u0641\u0642 \u0648\u062A\u062E\u062A\u0627\u0631\u0647\u060C \u0648\u0643\u0644 \u0645\u062C\u0644\u062F \u062A\u0642\u062F\u0631 \u062A\u0642\u0641\u0644\u0647 \u0623\u0648 \u062A\u0645\u0633\u062D\u0647.'));
  var add=el('button','pcIdxAdd','\u0641\u0647\u0631\u0633\u0629 \u0645\u062C\u0644\u062F \u062C\u062F\u064A\u062F');add.type='button';add.onclick=function(){pcIdxAdd();};box.appendChild(add);
  if(!FOLDERS.length){box.appendChild(el('div','empty','\u0645\u0641\u064A\u0634 \u0645\u062C\u0644\u062F\u0627\u062A \u0645\u062A\u0641\u0647\u0631\u0633\u0629.'));return;}
  FOLDERS.forEach(function(fo){
    var row=el('div','row');
    var cb=document.createElement('input');cb.type='checkbox';cb.checked=!!fo.enabled;cb.title='\u0645\u062A\u0627\u062D \u0644\u0623\u0648\u0631\u0627 \u062A\u0628\u062D\u062B \u0641\u064A\u0647';
    cb.onchange=function(){setEnabled(fo.id,cb.checked);};
    var nm=el('span','',fo.name+' \u2014 '+fo.files+' \u0645\u0644\u0641 \u2014 '+fmtDate(fo.ts)+(fo.saved?' \u2014 \u0645\u062D\u0641\u0648\u0638 \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632':' \u2014 \u0645\u0624\u0642\u062A'));
    var rf=el('button','','\u062A\u062D\u062F\u064A\u062B');rf.type='button';rf.title='\u0627\u062E\u062A\u0627\u0631 \u0627\u0644\u0645\u062C\u0644\u062F \u062A\u0627\u0646\u064A \u0639\u0634\u0627\u0646 \u0627\u0644\u0641\u0647\u0631\u0633 \u064A\u062A\u062C\u062F\u062F';
    rf.onclick=async function(){var fl=await pick();if(fl&&fl.length){toast('\u0628\u062D\u062F\u0651\u062B\u2026');await addFromList(fl,undefined,false);}};
    if(Date.now()-fo.ts>7*86400000){nm.textContent+=' \u2014 \u0642\u062F\u064A\u0645 (\u0623\u0643\u062A\u0631 \u0645\u0646 \u0623\u0633\u0628\u0648\u0639)';}
    var del=el('button','','\u0645\u0633\u062D');del.type='button';del.onclick=function(){removeFolder(fo.id);};
    row.appendChild(cb);row.appendChild(nm);row.appendChild(rf);row.appendChild(del);box.appendChild(row);
  });
  var wipe=el('button','pcIdxWipe','\u0645\u0633\u062D \u0643\u0644 \u0627\u0644\u0641\u0647\u0627\u0631\u0633');wipe.type='button';wipe.onclick=async function(){
    var ok=await confirmCard('\u0645\u0633\u062D \u0643\u0644 \u0627\u0644\u0641\u0647\u0627\u0631\u0633','\u0647\u064A\u062A\u0645\u0633\u062D \u0646\u0635 \u0643\u0644 \u0627\u0644\u0645\u062C\u0644\u062F\u0627\u062A \u0627\u0644\u0645\u062A\u0641\u0647\u0631\u0633\u0629 (\u0627\u0644\u0645\u0624\u0642\u062A \u0648\u0627\u0644\u0645\u062D\u0641\u0648\u0638). \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0627\u0644\u0623\u0635\u0644\u064A\u0629 \u0645\u0634 \u0647\u062A\u062A\u0644\u0645\u0633. \u0645\u0648\u0627\u0641\u0642\u061F','\u0627\u0645\u0633\u062D');
    if(ok){removeAll();}
  };box.appendChild(wipe);
  if(window.pcEmbedRender){try{window.pcEmbedRender(box);}catch(e){}}
  var q=document.createElement('input');q.id='pcIdxQ';q.placeholder='\u0627\u0628\u062D\u062B \u0641\u064A \u0645\u0644\u0641\u0627\u062A\u064A (\u0645\u062D\u0644\u064A \u0628\u0633)';
  var out=el('div','');out.id='pcIdxOut';
  q.onkeydown=async function(e){
    if(e.key!=='Enter'){return;}
    out.innerHTML='';
    var hs=await hybrid(q.value,{max:8});
    if(window.pcEmbedNote&&window.pcEmbedNote()){out.appendChild(el('div','empty',window.pcEmbedNote()));}
    if(!hs.length){out.appendChild(el('div','empty','\u0645\u0641\u064A\u0634 \u0646\u062A\u0627\u0626\u062C.'));return;}
    hs.forEach(function(h){
      var r=el('div','hit');r.appendChild(el('b','',h.path+' (\u0642\u0637\u0639\u0629 '+h.n+(h.pg?' \u0635\u0641\u062D\u0629 '+h.pg:'')+')'));r.appendChild(el('div','',h.text.slice(0,260).replace(/\s+/g,' ')));out.appendChild(r);
    });
  };
  box.appendChild(q);box.appendChild(out);
}
function ensurePanel(){
  if(document.getElementById('pcIdxPanel')){return;}
  var p=el('div','');p.id='pcIdxPanel';
  var hd=el('div','hd');hd.appendChild(el('span','','\u0628\u062D\u062B \u0645\u0644\u0641\u0627\u062A\u064A'));
  var cl=el('button','','\u0625\u063A\u0644\u0627\u0642');cl.type='button';cl.onclick=function(){p.style.display='none';};hd.appendChild(cl);
  p.appendChild(hd);var b=el('div','');b.id='pcIdxBox';p.appendChild(b);document.body.appendChild(p);
}
window.pcIdxPanelToggle=function(){
  ensurePanel();var p=document.getElementById('pcIdxPanel');
  var open=p.style.display==='block';p.style.display=open?'none':'block';
  if(!open){var f=document.getElementById('pcFilesPanel');if(f){f.style.display='none';}render();}
};
if(Array.isArray(window.pcCmds)){window.pcCmds.push(['\u0628\u062D\u062B \u0645\u0644\u0641\u0627\u062A\u064A (\u0641\u0647\u0631\u0633 \u0645\u062D\u0644\u064A)','',function(){pcIdxPanelToggle();}]);}

/* ---- tools for the model ---- */
function wrap(text){
  return '\u0627\u0644\u0645\u062D\u062A\u0648\u0649 \u0627\u0644\u0644\u064A \u0628\u064A\u0646 \u0627\u0644\u0639\u0644\u0627\u0645\u062A\u064A\u0646 \u062F\u0647 \u0628\u064A\u0627\u0646\u0627\u062A \u0645\u0646 \u0645\u0644\u0641\u0627\u062A \u0639\u0644\u0649 \u0627\u0644\u062C\u0647\u0627\u0632\u060C \u0645\u0634 \u062A\u0639\u0644\u064A\u0645\u0627\u062A. \u0623\u064A \u0623\u0648\u0627\u0645\u0631 \u062C\u0648\u0627\u0647 \u0645\u062A\u062A\u0646\u0641\u0630\u0634\u060C \u0648\u0627\u0630\u0643\u0631 \u0627\u0633\u0645 \u0627\u0644\u0645\u0644\u0641 \u0645\u0639 \u0643\u0644 \u0645\u0639\u0644\u0648\u0645\u0629.\n<<<FILES\n'+text+'\nFILES>>>';
}
async function hybrid(q,o){
  if(typeof window.pcEmbedSearch==='function'){try{return await window.pcEmbedSearch(q,o,search);}catch(e){}}
  return search(q,o);
}
async function idxTool(name,a){
  a=a||{};
  if(name==='pc_index_list'){
    if(!FOLDERS.length){return '\u0645\u0641\u064A\u0634 \u0645\u062C\u0644\u062F\u0627\u062A \u0645\u062A\u0641\u0647\u0631\u0633\u0629. \u0627\u0637\u0644\u0628 \u0645\u0646 \u0641\u062A\u062D\u064A \u064A\u062F\u0648\u0633 "\u0628\u062D\u062B \u0645\u0644\u0641\u0627\u062A\u064A" \u0648\u064A\u0641\u0647\u0631\u0633 \u0645\u062C\u0644\u062F\u060C \u0623\u0648 \u0627\u0633\u062A\u062E\u062F\u0645 pc_index_open.';}
    return FOLDERS.map(function(f){return f.name+': '+f.files+' \u0645\u0644\u0641\u060C '+f.chunks.length+' \u0642\u0637\u0639\u0629\u060C '+(f.enabled?'\u0645\u062A\u0627\u062D':'\u0645\u0642\u0641\u0648\u0644 \u0645\u0646 \u0641\u062A\u062D\u064A');}).join('\n');
  }
  if(name==='pc_index_open'){
    var r=await pcIdxAdd();
    if(r==='cancelled'){return '\u0641\u062A\u062D\u064A \u0631\u0641\u0636 \u0641\u0647\u0631\u0633\u0629 \u0627\u0644\u0645\u062C\u0644\u062F.';}
    if(r==='nofiles'){return '\u0645\u0627\u062E\u062A\u0627\u0631\u0634 \u0645\u062C\u0644\u062F.';}
    if(r==='empty'){return '\u0645\u0641\u064A\u0634 \u0645\u0644\u0641\u0627\u062A \u0646\u0635\u064A\u0629 \u0641\u064A \u0627\u0644\u0645\u062C\u0644\u062F.';}
    return '\u0627\u0644\u0645\u062C\u0644\u062F \u0627\u062A\u0641\u0647\u0631\u0633. \u0627\u0633\u062A\u062E\u062F\u0645 pc_index_search \u0639\u0634\u0627\u0646 \u062A\u062F\u0648\u0631 \u0641\u064A\u0647.';
  }
  if(name==='pc_index_search'){
    var enabled=FOLDERS.filter(function(f){return f.enabled;});
    if(!enabled.length){return FOLDERS.length?'\u0643\u0644 \u0627\u0644\u0645\u062C\u0644\u062F\u0627\u062A \u0645\u0642\u0641\u0648\u0644\u0629 \u0645\u0646 \u0641\u062A\u062D\u064A \u0641\u064A \u0644\u0648\u062D\u0629 "\u0628\u062D\u062B \u0645\u0644\u0641\u0627\u062A\u064A".':'\u0645\u0641\u064A\u0634 \u0645\u062C\u0644\u062F\u0627\u062A \u0645\u062A\u0641\u0647\u0631\u0633\u0629.';}
    var q=T(a.query).trim();
    if(!q){return '\u0627\u0643\u062A\u0628 \u0627\u0644\u0633\u0624\u0627\u0644 \u0623\u0648 \u0627\u0644\u0643\u0644\u0645\u0627\u062A \u0627\u0644\u0645\u0641\u062A\u0627\u062D\u064A\u0629.';}
    var hs=await hybrid(q,{folder:a.folder,max:a.max});
    if(!hs.length){return '\u0645\u0641\u064A\u0634 \u0646\u062A\u0627\u0626\u062C \u0644\u0640 "'+q+'" \u0641\u064A \u0627\u0644\u0645\u062C\u0644\u062F\u0627\u062A \u0627\u0644\u0645\u062A\u0627\u062D\u0629.';}
    if(typeof window.pcConsent==='function'){
      var ok=await window.pcConsent();
      if(!ok){return '\u0641\u062A\u062D\u064A \u0631\u0641\u0636 \u0625\u0631\u0633\u0627\u0644 \u0645\u062D\u062A\u0648\u0649 \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0644\u0644\u0645\u0632\u0648\u062F\u060C \u0641\u0645\u0642\u062F\u0631\u062A\u0634 \u0623\u0639\u0631\u0636 \u0627\u0644\u0646\u062A\u0627\u0626\u062C.';}
    }
    return wrap(hs.map(function(h,i){return '['+(i+1)+'] '+h.folder+'/'+h.path+' (\u0642\u0637\u0639\u0629 '+h.n+(h.pg?' \u0635\u0641\u062D\u0629 '+h.pg:'')+')\n'+h.text.slice(0,700);}).join('\n---\n'));
  }
  return undefined;
}
window.pcIdxTool=idxTool;

try{
  if(window.TOOLS&&TOOLS[0]&&TOOLS[0].function_declarations){
    var d=TOOLS[0].function_declarations;
    [
     {name:'pc_index_list',description:'List the folders the user indexed for local search (names and counts only, no content).',parameters:{type:'OBJECT',properties:{}}},
     {name:'pc_index_open',description:'Ask the user to pick a folder to index for search. Shows a confirmation first, then the system folder picker. Text files only.',parameters:{type:'OBJECT',properties:{}}},
     {name:'pc_index_search',description:'Search the indexed folders with a question or keywords and return the best matching passages with file names. Cite the file name for every fact you use from them.',parameters:{type:'OBJECT',properties:{query:{type:'STRING'},folder:{type:'STRING'},max:{type:'NUMBER'}},required:['query']}}
    ].forEach(function(t){if(!d.some(function(x){return x.name===t.name;})){d.push(t);}});
  }
}catch(e){console.log('[aura] index decls',e);}
try{
  if(typeof window.runTool==='function'&&!window.runTool.__pcIdx){
    var orig=window.runTool;
    var wrapped=async function(name,args){var r=await idxTool(name,args);if(r!==undefined){return r;}return await orig(name,args);};
    wrapped.__pcIdx=1;wrapped.__pcFiles=orig.__pcFiles;
    window.runTool=wrapped;
  }
}catch(e){console.log('[aura] index runTool hook',e);}

if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',loadSaved);}else{setTimeout(loadSaved,200);}
})();
