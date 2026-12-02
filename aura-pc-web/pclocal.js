/* ===== Ollama as a full local model + real offline mode =====
   - Chat mode (one chat in Aura): "local" (default) / "localfirst" / "cloud". Applies only when the selected provider is Ollama.
   - Local only never falls back: it shows the error and suggests a smaller model.
   - Local first falls back to a cloud provider only if he switched cloud on (card), and the reply carries a visible badge.
   - Offline guard: in local mode every request that is not to this page or to localhost is refused (fetch, XHR, beacon,
     WebSocket, script loading). One "internet allowed" switch (card) lifts it. Anything that needs the internet (Telegram, GitHub, web fetches) is refused with the reason.
   - Aura never installs Ollama and never pulls a model by itself: the pull is a card with the size, then Ollama downloads it.
   - Chat goes through Ollama /api/chat with stream:true, keep_alive 30m, num_ctx capped, tools only for models that report them. */
(function(){
var K={route:'aiRoute',cloud:'aiCloudOk',net:'aiNetAllowed',ctx:'aiNumCtx',slow:'aiSlowSec',ram:'aiRamGb'};
var CTX_DEF=4096,CTX_MAX=16384,CTX_MIN=1024,SLOW_DEF=30,KEEP='30m';
var LOOP={localhost:1,'127.0.0.1':1,'[::1]':1,'::1':1};
var blocked=[],hostsSeen={};
function ls(k){try{return localStorage.getItem(k);}catch(e){return null;}}
function lsSet(k,v){try{localStorage.setItem(k,v);}catch(e){}}
function T(s){return String(s==null?'':s);}
function toast(t){try{if(window.pcToast){window.pcToast(t);}}catch(e){}}
function route(){var r=ls(K.route);return r==='localfirst'||r==='cloud'?r:'local';}
function cloudOk(){return ls(K.cloud)==='1';}
function netOk(){return ls(K.net)==='1';}
function selProv(){return ls('aiProvider')||'gemini';}
function intIn(v,lo,hi,d){var n=parseInt(v,10);if(!isFinite(n)){return d;}return Math.max(lo,Math.min(hi,n));}
function numCtx(){return intIn(ls(K.ctx),CTX_MIN,CTX_MAX,CTX_DEF);}
function slowMs(){return intIn(ls(K.slow),3,600,SLOW_DEF)*1000;}
/* guard is on when Ollama is the provider and nothing cloud-side was switched on */
function guardOn(){
  if(selProv()!=='ollama'){return false;}
  if(netOk()){return false;}
  if(route()!=='local'&&cloudOk()){return false;}
  return true;
}
function isLocalUrl(u){
  var x;try{x=new URL(T(u),(typeof location!=='undefined'&&location.href)||'http://localhost/');}catch(e){return false;}
  var p=x.protocol;
  if(p==='file:'||p==='about:'||p==='data:'||p==='blob:'){return true;}
  if(p==='http:'||p==='https:'||p==='ws:'||p==='wss:'){
    if(typeof location!=='undefined'&&x.origin===location.origin){return true;}
    return !!LOOP[x.hostname.toLowerCase()];
  }
  /* custom app scheme of the desktop shell */
  if(typeof location!=='undefined'&&x.protocol===location.protocol&&x.host===location.host){return true;}
  return false;
}
function note(u){
  var h='?';try{h=new URL(T(u),location.href).hostname||'?';}catch(e){}
  hostsSeen[h]=(hostsSeen[h]||0)+1;blocked.push({ts:Date.now(),host:h});if(blocked.length>200){blocked.shift();}
}
function check(u){
  if(guardOn()&&!isLocalUrl(u)){note(u);return false;}
  return true;
}
function BlockErr(m){var e=new TypeError(m||'الوضع المحلي شغال، والاتصال بالإنترنت مقفول. لو عايزه افتح "الموديل المحلي" واسمح بالإنترنت.');e.pcBlocked=true;return e;}
function wrapFetch(of){
  var w=function(i,o){
    var u=typeof i==='string'?i:(i&&i.url)||T(i);
    if(!check(u)){return Promise.reject(BlockErr());}
    return of.apply(this,arguments);
  };
  w.__pcGuard=true;return w;
}
/* installed at once: these run before any other Aura script touches the network */
try{
  if(typeof window.fetch==='function'&&!window.fetch.__pcGuard){window.fetch=wrapFetch(window.fetch);}
  var X=window.XMLHttpRequest;
  if(X&&X.prototype&&!X.prototype.open.__pcGuard){
    var oo=X.prototype.open;
    X.prototype.open=function(m,u){if(!check(u)){throw BlockErr();}return oo.apply(this,arguments);};
    X.prototype.open.__pcGuard=true;
  }
  if(navigator&&typeof navigator.sendBeacon==='function'&&!navigator.sendBeacon.__pcGuard){
    var ob=navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon=function(u,d){if(!check(u)){return false;}return ob(u,d);};navigator.sendBeacon.__pcGuard=true;
  }
  ['WebSocket','EventSource'].forEach(function(n){
    var C=window[n];if(typeof C!=='function'||C.__pcGuard){return;}
    var W=function(u,a){if(!check(u)){throw BlockErr();}return a===undefined?new C(u):new C(u,a);};
    W.prototype=C.prototype;W.__pcGuard=true;
    ['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){if(k in C){try{W[k]=C[k];}catch(e){}}});
    window[n]=W;
  });
  /* speech-to-text is a browser service that sends audio away: refuse it in local mode */
  ['SpeechRecognition','webkitSpeechRecognition'].forEach(function(n){
    var C=window[n];if(typeof C!=='function'||C.__pcGuard){return;}
    var S=function(){
      if(!guardOn()){return new C();}
      var o={lang:'',interimResults:false,continuous:false,onresult:null,onerror:null,onend:null};
      o.start=function(){throw BlockErr('المايك مقفول في الوضع المحلي لأنه بيبعت الصوت لخدمة المتصفح. اكتب رسالتك.');};
      o.stop=function(){};o.abort=function(){};return o;
    };
    S.__pcGuard=true;S.prototype=C.prototype;window[n]=S;
  });
}catch(e){}

/* ---- detection (local calls only, short timeout) ---- */
function base(){
  var u=(ls('ollamaUrl')||'http://localhost:11434').replace(/\/+$/,'');
  try{var x=new URL(u);if((x.protocol==='http:'||x.protocol==='https:')){return u;}}catch(e){}
  return '';
}
function toff(ms,fn){
  var ac=new AbortController(),t=setTimeout(function(){ac.abort();},ms);
  return fn(ac.signal).finally(function(){clearTimeout(t);});
}
async function detect(){
  var b=base();if(!b){return {up:false,why:'bad-url',models:[]};}
  var res={up:false,version:'',models:[],base:b};
  try{
    var r=await toff(1500,function(s){return fetch(b+'/api/version',{signal:s,cache:'no-store'});});
    if(!r.ok){res.why='http:'+r.status;return res;}
    var j=await r.json();res.up=true;res.version=T(j&&j.version);
  }catch(e){res.why=e&&e.pcBlocked?'blocked':'down';return res;}
  try{
    var t=await toff(2000,function(s){return fetch(b+'/api/tags',{signal:s,cache:'no-store'});});
    if(t.ok){var tj=await t.json();res.models=((tj&&tj.models)||[]).map(function(m){return {name:T(m.name||m.model),size:+m.size||0};}).filter(function(m){return m.name;});}
  }catch(e){}
  return res;
}
var CAPS={},CAP_TTL=60000;
/* only a final answer from /api/show is remembered, and only for a minute; a failed or blocked check is retried next time */
async function supportsTools(model){
  var key=base()+'|'+model,hit=CAPS[key];
  if(hit&&Date.now()-hit.ts<CAP_TTL){return hit.ok;}
  var ok=false,final=false;
  try{
    var r=await toff(2500,function(s){return fetch(base()+'/api/show',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:model}),signal:s});});
    if(r.ok){var j=await r.json();ok=Array.isArray(j&&j.capabilities)&&j.capabilities.indexOf('tools')>=0;final=true;}
  }catch(e){}
  if(final){CAPS[key]={ok:ok,ts:Date.now()};}
  return ok;
}
function recommend(ramGb){
  var g=+ramGb;
  if(!isFinite(g)||g<=0){return null;}
  if(g>=16){return {model:'qwen3:8b',gb:5.2};}
  if(g>=8){return {model:'gemma3:4b',gb:3.3};}
  return {model:'gemma3:1b',gb:0.8,weak:true};
}

/* ---- providers: chat(messages,tools,opts) -> async stream of {text} | {tools:[{name,args}]} ---- */
var OllamaProvider={
  name:'Ollama',
  chat:async function*(messages,tools,opts){
    opts=opts||{};
    var b=base();if(!b){throw new Error('bad-url');}
    var model=T(opts.model||ls('ollamaModel')||'llama3.2');
    var ac=new AbortController();
    /* Stop sets __auraStopped (pcStop); poll it so the stream is cut even though this call is not through fetchT */
    var poll=setInterval(function(){if(window.__auraStopped){ac.abort();}},120);
    if(opts.signal){try{opts.signal.addEventListener('abort',function(){ac.abort();});}catch(e){}}
    var slow=null,slowFired=false;
    if(opts.firstTokenMs){slow=setTimeout(function(){slowFired=true;ac.abort();},opts.firstTokenMs);}
    var body={model:model,messages:messages,stream:true,keep_alive:KEEP,options:{num_ctx:numCtx(),num_predict:opts.maxOut||1500}};
    if(tools&&tools.length){body.tools=tools;}
    try{
      if(window.__auraStopped){throw new DOMException('stopped','AbortError');}
      var r=await fetch(b+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:ac.signal});
      if(r.status===404){throw new Error('nomodel');}
      if(!r.ok){var tx='';try{tx=(await r.text()).slice(0,120);}catch(e){}throw new Error('http:'+r.status+':'+tx);}
      var rd=r.body.getReader(),dec=new TextDecoder(),buf='',got=false;
      for(;;){
        var x=await rd.read();if(x.done){break;}
        buf+=dec.decode(x.value,{stream:true});
        var idx;
        while((idx=buf.indexOf('\n'))>=0){
          var line=buf.slice(0,idx).trim();buf=buf.slice(idx+1);
          if(!line){continue;}
          var ev;try{ev=JSON.parse(line);}catch(e){continue;}
          if(ev.error){throw new Error('model:'+T(ev.error).slice(0,120));}
          var m=ev.message||{};
          if(m.content){got=true;if(slow){clearTimeout(slow);slow=null;}yield {text:T(m.content)};}
          if(Array.isArray(m.tool_calls)&&m.tool_calls.length){
            got=true;if(slow){clearTimeout(slow);slow=null;}
            yield {tools:m.tool_calls.map(function(c){var f=c.function||{},a=f.arguments;if(typeof a==='string'){try{a=JSON.parse(a);}catch(e){a={};}}return {name:T(f.name),args:(a&&typeof a==='object')?a:{}};})};
          }
          if(ev.done){if(slow){clearTimeout(slow);slow=null;}yield {stats:{evalCount:+ev.eval_count||0,evalNs:+ev.eval_duration||0,loadNs:+ev.load_duration||0}};}
        }
      }
    }catch(e){
      if(slowFired){throw new Error('slow');}
      throw e;
    }finally{
      if(slow){clearTimeout(slow);}
      clearInterval(poll);
    }
  }
};
/* cloud side keeps the existing providers; this adapter only gives them the same chat() shape */
var CloudProvider={
  name:'Cloud',
  chat:async function*(messages,tools,opts){
    opts=opts||{};
    var sys='',msgs=[];
    messages.forEach(function(m){if(m.role==='system'){sys+=m.content;}else{msgs.push({role:m.role==='assistant'?'model':'user',text:m.content});}});
    var p=opts.provider;if(!p){throw new Error('no-provider');}
    var res=p==='gemini'?await window.chatGemini(sys,msgs,ls('geminiKey')||''):await window.chatOAI(p,sys,msgs,(window.provCfg(p).keyField&&ls(window.provCfg(p).keyField))||null);
    if(!res.ok){throw new Error(res.err||'cloud failed');}
    yield {text:res.reply};
  }
};
function liveBubble(){try{var c=document.getElementById('chat');var l=c&&c.querySelectorAll('.think');return l&&l.length?l[l.length-1]:null;}catch(e){return null;}}
function errText(e){
  var m=T(e&&e.message||e);
  var hint=' جرّب موديل أصغر (مثلا gemma3:4b) من "الموديل المحلي".';
  if(e&&e.pcBlocked){return m;}
  if(m==='slow'){return 'Ollama اتأخر في أول رد.';}
  if(m==='nomodel'){return 'الموديل '+(ls('ollamaModel')||'llama3.2')+' مش منزّل في Ollama. افتح "الموديل المحلي" واختار موديل منزّل.';}
  if(/^http:/.test(m)||/^model:/.test(m)){return 'Ollama رجّع خطأ ('+m.replace(/^(http|model):/,'').slice(0,100)+').'+hint;}
  if(e&&e.name==='AbortError'){return 'stopped';}
  return 'Ollama مش بيرد على '+(base()||'العنوان')+'. اتأكد إنه شغال (افتح "الموديل المحلي").';
}
async function chatOllama(sys,msgs,fallbackOk){
  var P=window.provCfg('ollama');var model=P.model;
  var convo=[{role:'system',content:sys}];
  msgs.forEach(function(m){convo.push({role:m.role==='model'?'assistant':'user',content:m.text});});
  var reply='';
  try{
    window.agReset();
    var useTools=await supportsTools(model);
    var tl=useTools?window.oaiTools():null;
    for(var round=0;round<window.AG.maxSteps;round++){
      window.AGRUN.steps++;
      var calls=null,txt='',bub=liveBubble();
      var stream=OllamaProvider.chat(convo,tl,{model:model,maxOut:P.maxOut,firstTokenMs:(route()==='localfirst'&&cloudOk()&&fallbackOk)?slowMs():0});
      for await(var ev of stream){
        if(ev.text){txt+=ev.text;if(bub){bub.classList.remove('think');bub.textContent=txt;}}
        if(ev.tools){calls=(calls||[]).concat(ev.tools);}
      }
      if(txt){reply=txt;}
      var am={role:'assistant',content:txt};
      if(calls){am.tool_calls=calls.map(function(c){return {function:{name:c.name,arguments:c.args}};});}
      convo.push(am);
      if(!calls){if(!reply){return {ok:false,err:'Ollama: رد فاضي. جرّب موديل تاني.'};}return {ok:true,reply:window.agFooter(reply)};}
      for(var ci=0;ci<calls.length;ci++){
        var c=calls[ci];
        var lbl=(window.STEP_LABELS[c.name]||function(){return c.name;})(c.args);
        var st=window.addStep(lbl);
        var result=await window.agRunTool(c.name,c.args);
        st.textContent+=' ✓';
        convo.push({role:'tool',tool_name:c.name,content:typeof result==='string'?result:JSON.stringify(result)});
      }
      if(window.agLeft()<=1){convo.push({role:'user',content:window.agNote()});}
    }
    return {ok:true,reply:window.agFooter(reply||'(تم)')};
  }catch(e){return {ok:false,err:errText(e)};}
}

/* ---- wiring (after every other script is loaded) ---- */
function cloudList(){
  var o=[];['gemini','groq','openrouter','pollinations'].forEach(function(p){try{if(window.usable(p)){o.push(p);}}catch(e){}});return o;
}
function order(){
  var sel=selProv();
  if(sel!=='ollama'){return null;}
  var r=route();
  if(r!=='local'&&!cloudOk()){return ['ollama'];} /* cloud not switched on: same as local only, as the panel says */
  var cl=cloudList();
  if(r==='cloud'){return cl;}
  if(r==='localfirst'){return ['ollama'].concat(cl);}
  return ['ollama'];
}
function install(){
  if(install.done){return;}install.done=true;
  var oBuild=window.buildOrder,oOAI=window.chatOAI,oGem=window.chatGemini,oLoad=window.loadScript,oAsk=window.agAsk;
  if(typeof oBuild==='function'){window.buildOrder=function(){var o=order();return o===null?oBuild():o;};}
  function badge(res,p){
    if(res&&res.ok&&selProv()==='ollama'&&p!=='ollama'&&res.reply!==undefined){
      var nm=(window.provCfg(p)||{}).name||p;
      res.reply=res.reply+'\n\n(أجاب المزود السحابي: '+nm+'، مش الموديل المحلي)';
    }
    return res;
  }
  if(typeof oOAI==='function'){window.chatOAI=async function(p,sys,msgs,key){
    if(p==='ollama'&&selProv()==='ollama'){
      var fb=route()==='localfirst'&&cloudOk()&&cloudList().length>0;
      return chatOllama(sys,msgs,fb);
    }
    return badge(await oOAI.apply(this,arguments),p);
  };}
  if(typeof oGem==='function'){window.chatGemini=async function(sys,msgs,key){return badge(await oGem.apply(this,arguments),'gemini');};}
  /* the rolling summary talks to Ollama through the same /api/chat path and settings (num_ctx, keep_alive) */
  if(typeof oAsk==='function'){window.agAsk=async function(prompt){
    if(selProv()!=='ollama'){return oAsk.apply(this,arguments);}
    try{
      var out='';
      for await(var ev of OllamaProvider.chat([{role:'user',content:T(prompt)}],null,{model:(window.provCfg('ollama')||{}).model,maxOut:500})){if(ev.text){out+=ev.text;}}
      return out;
    }catch(e){return '';}
  };}
  function mark(){try{document.body.classList.toggle('pcOffline',guardOn());}catch(e){}}
  mark();setInterval(mark,1000);window.addEventListener('storage',mark);
  if(Array.isArray(window.pcCmds)){window.pcCmds.push(['الموديل المحلي (Ollama)','',function(){pcLocalToggle();}]);}
  if(typeof oLoad==='function'){window.loadScript=function(u){if(!check(u)){return Promise.reject(BlockErr());}return oLoad.apply(this,arguments);};}
}
if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',install);}else{install();}

/* ---- panel ---- */
function el(tag,cls,txt){var e=document.createElement(tag);if(cls){e.className=cls;}if(txt!==undefined){e.textContent=txt;}return e;}
function fmtGb(n){return (n/1e9).toFixed(1)+' GB';}
var ROUTES=[['local','محلي بس (الافتراضي): مفيش حاجة بتخرج من جهازك ومفيش رجوع للسحابة'],['localfirst','محلي أولا، والسحابة لو فشل (لازم تشغّل السحابة تحت)'],['cloud','سحابة بس (لازم تشغّل السحابة تحت)']];
async function render(){
  var box=document.getElementById('pcLocalBox');if(!box){return;}
  box.innerHTML='';
  box.appendChild(el('div','note','الموديلات المحلية أضعف من السحابة في التفكير الطويل والبرمجة والعربي. جرّب وقرر بنفسك. الموديلات الصغيرة ممكن تغلط أكتر.'));
  if(selProv()!=='ollama'){
    var sw=el('button','','استخدم Ollama كمزود');sw.type='button';
    sw.onclick=function(){lsSet('aiProvider','ollama');try{var s=document.getElementById('provider');if(s){s.value='ollama';}}catch(e){}render();};
    box.appendChild(el('div','warn','المزود الحالي مش Ollama، فالإعدادات دي مش شغالة دلوقتي.'));box.appendChild(sw);
  }
  var rs=el('select','');rs.id='pcLocalRoute';
  ROUTES.forEach(function(r){var o=el('option','',r[1]);o.value=r[0];if(route()===r[0]){o.selected=true;}rs.appendChild(o);});
  rs.onchange=function(){lsSet(K.route,rs.value);render();};
  box.appendChild(el('div','hd2','وضع الشات'));box.appendChild(rs);
  if(route()!=='local'&&!cloudOk()){box.appendChild(el('div','warn','السحابة مش مشغّلة، فالوضع ده بيشتغل زي "محلي بس".'));}
  else if(route()==='cloud'&&!cloudList().length){box.appendChild(el('div','warn','وضع "سحابة بس" محتاج مفتاح مزود سحابي من الإعدادات، ومفيش مفتاح دلوقتي.'));}
  /* status */
  box.appendChild(el('div','hd2','حالة Ollama'));
  var st=el('div','item','بفحص...');box.appendChild(st);
  var d=await detect();
  var recs=recommend(ls(K.ram)||(navigator.deviceMemory||0));
  if(!d.up){
    st.textContent=d.why==='blocked'?'الفحص اتمنع.':'Ollama مش شغال على '+(base()||'عنوان غير صالح')+'. لازم تنزّله وتشغّله بنفسك (أورا مش بتنزّل حاجة لوحدها).';
    var ib=el('button','','صفحة تثبيت Ollama الرسمية');ib.type='button';
    ib.onclick=function(){try{window.open('https://ollama.com/download','_blank','noopener');}catch(e){}};
    var rb=el('button','','افحص تاني');rb.type='button';rb.onclick=function(){render();};
    box.appendChild(ib);box.appendChild(rb);
  }else{
    st.textContent='Ollama شغال'+(d.version?' (إصدار '+d.version+')':'')+'، '+d.models.length+' موديل منزّل.';
    box.appendChild(el('div','hd2','الموديل'));
    var ms=el('select','');ms.id='pcLocalModel';
    var cur=ls('ollamaModel')||'llama3.2';
    var have=false;
    d.models.forEach(function(m){var o=el('option','',m.name+(m.size?' ('+fmtGb(m.size)+')':''));o.value=m.name;if(m.name===cur){o.selected=true;have=true;}ms.appendChild(o);});
    if(!have){var o0=el('option','','(اختار موديل)');o0.value='';o0.selected=true;ms.insertBefore(o0,ms.firstChild);}
    ms.onchange=function(){if(ms.value){lsSet('ollamaModel',ms.value);var i=document.getElementById('ollamaModel');if(i){i.value=ms.value;}toast('الموديل: '+ms.value);}};
    box.appendChild(ms);
    if(have){
      var tk=el('div','item','بفحص دعم الأدوات...');box.appendChild(tk);
      supportsTools(cur).then(function(ok){tk.textContent=ok?'الموديل ده بيدعم الأدوات.':'الموديل ده مش بيعلن دعم الأدوات، فأورا هتكلمه شات من غير أدوات.';});
      var tb=el('button','','اختبر سرعة الموديل ده');tb.type='button';tb.id='pcLocalTest';
      var tres=el('div','item','');tres.id='pcLocalTestRes';
      tb.onclick=async function(){
        if(tb.disabled){return;}
        tb.disabled=true;tres.textContent='بجرّب رسالة واحدة قصيرة على '+cur+' (لو الموديل لسه بيتحمّل أول مرة هياخد وقت)...';
        var sp=el('button','','وقّف');sp.type='button';tres.appendChild(sp);
        var res=await testModel(cur,{onStop:function(ac){sp.onclick=function(){ac.abort();};}});
        tb.disabled=false;
        if(!res.ok){tres.textContent=res.err==='stopped'?'وقفت الاختبار.':'الاختبار فشل: '+res.err;return;}
        var vt={fast:'سريع',ok:'مقبول',slow:'بطيء'}[res.verdict];
        tres.textContent='النتيجة: '+vt+'. أول رد بعد '+(res.firstMs/1000).toFixed(1)+' ث'+(res.loadMs?' (منها '+(res.loadMs/1000).toFixed(1)+' ث تحميل الموديل)':'')+(res.tps?'، حوالي '+res.tps+' توكن في الثانية':'')+'. الرد: "'+res.reply+'". ده اختبار سرعة بس مش جودة'+(res.verdict==='slow'&&res.suggest?'. بطيء على جهازك، جرّب موديل أصغر زي '+res.suggest+'.':'.');
      };
      box.appendChild(tb);box.appendChild(tres);
    }
  }
  /* recommendation */
  box.appendChild(el('div','hd2','موديل مقترح حسب الرام'));
  var rr=el('div','row');var ri=document.createElement('input');ri.type='number';ri.min='1';ri.max='512';ri.id='pcLocalRam';ri.placeholder='الرام بالجيجا';ri.value=ls(K.ram)||'';
  ri.onchange=function(){var n=intIn(ri.value,1,512,0);if(n){lsSet(K.ram,String(n));}render();};
  rr.appendChild(el('span','','الرام (GB): '));rr.appendChild(ri);box.appendChild(rr);
  if(recs){
    box.appendChild(el('div','item','المقترح: '+recs.model+' (حوالي '+recs.gb+' GB تنزيل)'+(recs.weak?'. رامك قليلة، والرد هيبقى ضعيف.':'')+'. الأحجام تقريبية.'));
    var has=d.up&&d.models.some(function(m){return m.name===recs.model||m.name.indexOf(recs.model+':')===0;});
    if(d.up&&!has){
      var pb=el('button','','نزّل '+recs.model);pb.type='button';
      pb.onclick=async function(){
        var y=await confirmCard('تنزيل موديل','Ollama هينزّل '+recs.model+' (حوالي '+recs.gb+' GB) من ollama.com وده هيستخدم الإنترنت والمساحة. أورا مش هتنزّل حاجة غير بعد موافقتك دلوقتي. تمام؟','نزّل');
        if(!y){return;}
        await pull(recs.model,box);
      };
      box.appendChild(pb);
    }
  }else{box.appendChild(el('div','item','اكتب الرام عشان أقترح موديل.'));}
  /* switches */
  box.appendChild(el('div','hd2','السحابة والإنترنت'));
  function sw(label,key,title,body,ok){
    var r=el('div','row'),cb=document.createElement('input');cb.type='checkbox';cb.checked=ls(key)==='1';cb.id='pcLocal_'+key;
    cb.onchange=async function(){
      if(cb.checked){var y=await confirmCard(title,body,ok);if(!y){cb.checked=false;return;}lsSet(key,'1');}else{lsSet(key,'0');}
      render();
    };
    r.appendChild(cb);r.appendChild(el('span','',label));box.appendChild(r);
  }
  sw('السماح بالسحابة (للرجوع أو وضع السحابة)',K.cloud,'تشغيل السحابة؟','لو الموديل المحلي فشل أو اتأخر (في وضع "محلي أولا") أو لو اخترت "سحابة بس"، رسالتك وسياق المحادثة هيتبعتوا للمزود السحابي اللي عندك مفتاحه. وهيبقى فيه علامة واضحة على الرد. تمام؟','شغّلها');
  sw('السماح بالإنترنت (تليجرام، جيت هب، اتصالات خارجية)',K.net,'السماح بالإنترنت؟','الوضع المحلي هيبطّل منع الاتصالات الخارجية. تليجرام وأي اتصال خارجي هيرجعوا يشتغلوا. الشات نفسه يفضل محلي. تمام؟','اسمح');
  if(guardOn()){box.appendChild(el('div','note','الإنترنت مقفول دلوقتي. أي اتصال خارجي (تليجرام، جيت هب، تحميل سكربتات) بيتمنع، والمايك مقفول كمان لأنه بيبعت الصوت لخدمة المتصفح.'));}
  /* limits */
  box.appendChild(el('div','hd2','حدود'));
  function num(label,key,lo,hi,def){
    var r=el('div','row'),i=document.createElement('input');i.type='number';i.min=String(lo);i.max=String(hi);i.value=ls(key)||String(def);
    i.onchange=function(){lsSet(key,String(intIn(i.value,lo,hi,def)));render();};
    r.appendChild(el('span','',label+': '));r.appendChild(i);box.appendChild(r);
  }
  num('حجم السياق (num_ctx، أقصى '+CTX_MAX+')',K.ctx,CTX_MIN,CTX_MAX,CTX_DEF);
  num('ثواني أول رد قبل الرجوع للسحابة (محلي أولا)',K.slow,3,600,SLOW_DEF);
  var bl=Object.keys(hostsSeen);
  box.appendChild(el('div','note',bl.length?('اتمنع '+blocked.length+' طلب خارجي في الجلسة دي ('+bl.slice(0,6).join('، ')+').'):'مفيش طلب خارجي اتمنع في الجلسة دي.'));
}
async function pull(model,box){
  var line=el('div','item','بيبدأ التنزيل...');box.appendChild(line);
  var ac=new AbortController();var sb=el('button','','وقّف');sb.type='button';sb.onclick=function(){ac.abort();};box.appendChild(sb);
  try{
    var r=await fetch(base()+'/api/pull',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:model,stream:true}),signal:ac.signal});
    if(!r.ok){throw new Error('http '+r.status);}
    var rd=r.body.getReader(),dec=new TextDecoder(),buf='',ok=false;
    for(;;){
      var x=await rd.read();if(x.done){break;}
      buf+=dec.decode(x.value,{stream:true});var i;
      while((i=buf.indexOf('\n'))>=0){
        var l=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!l){continue;}
        var ev;try{ev=JSON.parse(l);}catch(e){continue;}
        if(ev.error){throw new Error(T(ev.error).slice(0,100));}
        if(ev.total&&ev.completed){line.textContent=T(ev.status)+' '+Math.round(ev.completed/ev.total*100)+'%';}else if(ev.status){line.textContent=T(ev.status);}
        if(ev.status==='success'){ok=true;}
      }
    }
    toast(ok?'الموديل نزل':'التنزيل وقف قبل ما يخلص');
  }catch(e){toast(e&&e.name==='AbortError'?'وقفت التنزيل':'التنزيل فشل: '+T(e&&e.message).slice(0,80));}
  render();
}
/* ---- "test this model": one fixed prompt, speed only. Not saved to the chat, no tools, local calls only ---- */
var TEST_PROMPT='رد بجملة واحدة قصيرة بالعربي: إيه عاصمة مصر؟';
var LADDER=['qwen3:8b','gemma3:4b','gemma3:1b'];
function smaller(model){
  var base=T(model).toLowerCase();
  for(var i=0;i<LADDER.length;i++){if(base===LADDER[i]){return LADDER[i+1]||'';}}
  return 'gemma3:4b';
}
function verdict(firstMs,tps){
  if(firstMs>15000||(tps&&tps<5)){return 'slow';}
  if(firstMs>5000||(tps&&tps<12)){return 'ok';}
  return 'fast';
}
async function testModel(model,opts){
  opts=opts||{};model=T(model||ls('ollamaModel')||'llama3.2');
  var ac=new AbortController(),t0=Date.now(),first=0,text='',stats=null,cap=setTimeout(function(){ac.abort();},opts.maxMs||120000);
  if(opts.onStop){opts.onStop(ac);}
  try{
    for await(var ev of OllamaProvider.chat([{role:'user',content:TEST_PROMPT}],null,{model:model,maxOut:60,signal:ac.signal})){
      if(ev.text){if(!first){first=Date.now()-t0;}text+=ev.text;}
      if(ev.stats){stats=ev.stats;}
    }
  }catch(e){clearTimeout(cap);return {ok:false,model:model,err:e&&e.name==='AbortError'?'stopped':errText(e)};}
  clearTimeout(cap);
  var total=Date.now()-t0,tps=stats&&stats.evalNs>0&&stats.evalCount>0?stats.evalCount/(stats.evalNs/1e9):0;
  if(!text.trim()){return {ok:false,model:model,err:'الموديل رجّع رد فاضي.'};}
  var v=verdict(first||total,tps);
  return {ok:true,model:model,firstMs:first,totalMs:total,loadMs:stats&&stats.loadNs?Math.round(stats.loadNs/1e6):0,tps:tps?Math.round(tps*10)/10:0,reply:text.trim().slice(0,200),verdict:v,suggest:v==='slow'?smaller(model):''};
}
function ensurePanel(){
  if(document.getElementById('pcLocalPanel')){return;}
  var p=el('div','');p.id='pcLocalPanel';
  var hd=el('div','hd');hd.appendChild(el('span','','الموديل المحلي (Ollama)'));
  var cl=el('button','','إغلاق');cl.type='button';cl.onclick=function(){p.style.display='none';};hd.appendChild(cl);
  p.appendChild(hd);var b=el('div','');b.id='pcLocalBox';p.appendChild(b);document.body.appendChild(p);
}
window.pcLocalToggle=function(){
  ensurePanel();var p=document.getElementById('pcLocalPanel');
  var open=p.style.display==='block';p.style.display=open?'none':'block';
  if(!open){['pcFilesPanel','pcIdxPanel','pcRepairPanel','pcPlanPanel'].forEach(function(i){var e=document.getElementById(i);if(e){e.style.display='none';}});render();}
};
window.pcLocal={route:route,cloudOk:cloudOk,netOk:netOk,guardOn:guardOn,isLocalUrl:isLocalUrl,wrapFetch:wrapFetch,blocked:function(){return blocked.slice();},
  detect:detect,supportsTools:supportsTools,recommend:recommend,OllamaProvider:OllamaProvider,CloudProvider:CloudProvider,order:order,
  numCtx:numCtx,render:render,testModel:testModel,smaller:smaller,verdict:verdict,markOffline:function(){try{document.body.classList.toggle('pcOffline',guardOn());}catch(e){}},_install:install,_resetCaps:function(){CAPS={};}};
})();
