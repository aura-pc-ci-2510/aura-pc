/* ===== Search by meaning for "Ask my files" (local embeddings through the local Ollama) =====
   - OFF by default. Turning it on is a yes on a card, and it works only if the Ollama address is on this computer
     (localhost, 127.0.0.1 or ::1). A remote address is refused, so file text never leaves the device through this.
   - Vectors are made per folder when he presses the button, kept in memory only (never saved, never in backups),
     and dropped when the folder is refreshed, deleted or the page closes.
   - Search = word match (BM25) fused with meaning match (cosine), by reciprocal rank. If embeddings are off, missing,
     or Ollama does not answer, search falls back to the plain word match and says why.
   - Nothing here changes files or acts on the PC. */
(function(){
var ONKEY='aiEmbedOn', MODELKEY='aiEmbedModel', DEFMODEL='nomic-embed-text', MAXCHUNKS=1500, MAXDIM=8192, BATCH=16, POOL=20, RRF=60;
var EMB=new WeakMap(); /* folder object -> {model, vecs:[Float32Array|null], done, total} */
var last='', busy=null;
function T(s){return String(s==null?'':s);}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}
function lsGet(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);}catch(e){}}
function on(){return lsGet(ONKEY)==='1';}
function model(){return (lsGet(MODELKEY)||DEFMODEL).trim()||DEFMODEL;}
function base(){
  var u=(lsGet('ollamaUrl')||'http://localhost:11434').replace(/\/+$/,'');
  try{var x=new URL(u);var h=x.hostname;if((x.protocol==='http:'||x.protocol==='https:')&&(h==='localhost'||h==='127.0.0.1'||h==='[::1]'||h==='::1')){return u;}}catch(e){}
  return '';
}
function folders(){return Array.isArray(window.PC_INDEX)?window.PC_INDEX:[];}

async function embed(texts,signal){
  var b=base();if(!b){throw new Error('remote');}
  var r=await fetch(b+'/api/embed',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:model(),input:texts}),signal:signal});
  if(r.status===404){throw new Error('nomodel');}
  if(!r.ok){throw new Error('http'+r.status);}
  var j=await r.json();
  if(!j||!Array.isArray(j.embeddings)||j.embeddings.length!==texts.length){throw new Error('shape');}
  return j.embeddings.map(function(v){
    if(!Array.isArray(v)||!v.length||v.length>MAXDIM){throw new Error('shape');}
    var f=new Float32Array(v.length),n=0,i;for(i=0;i<v.length;i++){f[i]=+v[i]||0;n+=f[i]*f[i];}
    n=Math.sqrt(n)||1;for(i=0;i<f.length;i++){f[i]/=n;}return f;
  });
}
function whyText(e){
  var m=e&&e.message||'';
  if(m==='remote'){return 'عنوان Ollama مش على جهازك، فالبحث بالمعاني مقفول.';}
  if(m==='nomodel'){return 'موديل البحث بالمعاني "'+model()+'" مش منزّل في Ollama. لو عايزه: ollama pull '+model()+' (أنا مش بنزّل حاجة لوحدي).';}
  if(e&&e.name==='AbortError'){return 'اتلغى.';}
  return 'Ollama مش بيرد أو رد برد غريب ('+m.slice(0,30)+').';
}

/* build vectors for one folder; returns {ok,done,total,why} */
async function build(fo,onProgress,signal){
  var total=Math.min(fo.chunks.length,MAXCHUNKS),st={model:model(),vecs:new Array(fo.chunks.length).fill(null),done:0,total:total};
  EMB.set(fo,st);
  try{
    for(var i=0;i<total;i+=BATCH){
      if(signal&&signal.aborted){throw Object.assign(new Error('abort'),{name:'AbortError'});}
      var part=fo.chunks.slice(i,Math.min(total,i+BATCH)).map(function(c){return T(c.p)+'\n'+T(c.t).slice(0,1000);});
      var vs=await embed(part,signal);
      vs.forEach(function(v,k){st.vecs[i+k]=v;});
      st.done=Math.min(total,i+BATCH);
      if(onProgress){onProgress(st.done,total);}
    }
    return {ok:true,done:st.done,total:total,cut:fo.chunks.length>MAXCHUNKS};
  }catch(e){
    if(!(e&&e.name==='AbortError')){EMB.delete(fo);}
    return {ok:false,done:st.done,total:total,why:whyText(e),partial:!!(e&&e.name==='AbortError')};
  }
}
function clear(fo){EMB.delete(fo);}

/* hybrid search. bm25(query,opts) is pcindex's own synchronous search. */
async function hybridSearch(query,opts,bm25){
  opts=opts||{};last='';
  var max=Math.min(20,Math.max(1,Number(opts.max)||6));
  var o2={};for(var k in opts){o2[k]=opts[k];}o2.max=POOL;
  var lex=bm25(query,o2);
  if(!on()){return lex.slice(0,max);}
  var fs=folders().filter(function(fo){
    if(!fo.enabled){return false;}
    if(opts.folder&&fo.id!==opts.folder&&fo.name!==opts.folder){return false;}
    var st=EMB.get(fo);return st&&st.done>0&&st.model===model();
  });
  if(!fs.length){last='البحث بالمعاني مفعّل بس مفيش مجلد اتعمله فهرس معاني، فالبحث بالكلمات بس.';return lex.slice(0,max);}
  var qv;
  try{var c=new AbortController(),tm=setTimeout(function(){c.abort();},8000);qv=(await embed([T(query)],c.signal))[0];clearTimeout(tm);}
  catch(e){last='بحثت بالكلمات بس. '+whyText(e);return lex.slice(0,max);}
  var sem=[];
  fs.forEach(function(fo){
    var st=EMB.get(fo);
    for(var i=0;i<st.vecs.length;i++){
      var v=st.vecs[i];if(!v||v.length!==qv.length){continue;}
      var s=0;for(var j=0;j<v.length;j++){s+=v[j]*qv[j];}
      var ch=fo.chunks[i];if(!ch){continue;}
      sem.push({score:s,folder:fo.name,folderId:fo.id,path:ch.p,n:ch.n,pg:ch.pg||0,text:ch.t});
    }
  });
  sem.sort(function(a,b){return b.score-a.score;});sem=sem.slice(0,POOL).filter(function(h){return h.score>0.3;});
  var fused={};
  function key(h){return h.folderId+'|'+h.path+'|'+h.n;}
  lex.forEach(function(h,r){var x=fused[key(h)]=fused[key(h)]||{h:h,s:0};x.s+=1/(RRF+r);});
  sem.forEach(function(h,r){var x=fused[key(h)]=fused[key(h)]||{h:h,s:0};x.s+=1/(RRF+r);});
  var out=Object.keys(fused).map(function(k2){var x=fused[k2];x.h.score=x.s;return x.h;});
  out.sort(function(a,b){return b.score-a.score;});
  return out.slice(0,max);
}

/* ---- panel section (called by pcindex's render) ---- */
function el(tag,cls,txt){var e=document.createElement(tag);if(cls){e.className=cls;}if(txt!==undefined){e.textContent=txt;}return e;}
function render(box){
  var sec=el('div','pcEmbSec');
  var row=el('div','row');
  var cb=document.createElement('input');cb.type='checkbox';cb.checked=on();
  cb.onchange=async function(){
    if(cb.checked){
      if(!base()){cb.checked=false;toast('عنوان Ollama لازم يبقى على جهازك (localhost) عشان البحث بالمعاني.');return;}
      var ok=await confirmCard('تشغيل البحث بالمعاني؟','نص ملفاتك المتفهرسة هيتبعت لـ Ollama اللي على جهازك بس ('+base()+') عشان يتحوّل لأرقام، ومبيخرجش من جهازك. محتاج موديل '+model()+' منزّل عندك. الأرقام بتفضل في الذاكرة وبتتمسح لما تقفل أورا أو تمسح المجلد. تمام؟','شغّله');
      if(!ok){cb.checked=false;return;}
      lsSet(ONKEY,'1');
    }else{lsSet(ONKEY,'0');folders().forEach(function(fo){clear(fo);});toast('البحث بالمعاني اتقفل واتمسحت أرقام المعاني من الذاكرة.');}
    if(window.pcIdxPanelToggle){/* re-render in place */}
    render2();
  };
  row.appendChild(cb);row.appendChild(el('span','','بحث بالمعاني (Ollama المحلي، اختياري)'));sec.appendChild(row);
  var holder=el('div','');sec.appendChild(holder);
  function render2(){
    holder.innerHTML='';
    if(!on()){return;}
    var mrow=el('div','row');
    var mi=document.createElement('input');mi.type='text';mi.value=model();mi.title='اسم موديل البحث في Ollama';
    mi.onchange=function(){lsSet(MODELKEY,mi.value.trim()||DEFMODEL);render2();};
    mrow.appendChild(el('span','','الموديل:'));mrow.appendChild(mi);holder.appendChild(mrow);
    folders().forEach(function(fo){
      var r=el('div','row'),st=EMB.get(fo);
      var label=fo.name+': '+(st&&st.done?('فهرس المعاني '+st.done+' من '+st.total):'من غير فهرس معاني');
      var sp=el('span','',label);
      var b=el('button','',st&&st.done?'أعد البناء':'ابنِ فهرس المعاني');b.type='button';
      b.onclick=async function(){
        if(busy){toast('في بناء شغال دلوقتي.');return;}
        var ac=new AbortController();busy={ac:ac};
        var stop=el('button','','وقّف');stop.type='button';stop.onclick=function(){ac.abort();};r.appendChild(stop);b.disabled=true;
        var res=await build(fo,function(d,t){sp.textContent=fo.name+': بيتبني '+d+' من '+t;},ac.signal);
        busy=null;
        if(res.ok){toast('فهرس المعاني جاهز ('+res.done+' قطعة)'+(res.cut?'. اتعمل لأول '+MAXCHUNKS+' قطعة بس.':''));}
        else{toast(res.why);}
        render2();
      };
      var d=el('button','','امسح');d.type='button';d.onclick=function(){clear(fo);render2();};
      r.appendChild(sp);r.appendChild(b);if(st&&st.done){r.appendChild(d);}holder.appendChild(r);
    });
  }
  render2();box.appendChild(sec);
}
window.pcEmbedRender=render;
window.pcEmbedSearch=hybridSearch;
window.pcEmbedNote=function(){return last;};
window.pcEmbed={on:on,model:model,base:base,build:build,clear:clear,search:hybridSearch,state:function(fo){return EMB.get(fo)||null;}};
})();
