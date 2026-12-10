import './style.css'
import { db as store, members, whoami, signIn, signOut, live as live_, importDocs } from './db.js'
import { sea } from './sea.js'

const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeUrl=u=>/^https:\/\//i.test(u||'')?u:'';
const ST=['Not started','In progress','In review','Changes','Building','Final check','Done'];
const SHORT={'Not started':'not started','In progress':'in progress','In review':'in review','Changes':'changes','Building':'building','Final check':'final check','Done':'done'};
const HO={none:'nothing, approved = done',dev:'dev builds it',vendor:'vendor makes it',scheduled:'scheduled send'};
const DAY=864e5;
const SUN='<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.4"><path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3"/></g></svg>';
const MOON='<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.2A6 6 0 1 0 13.8 11 5 5 0 0 1 10.5 2.2Z" fill="currentColor"/></svg>';

let db=null,user=null,M=[],V=[],T=[],P=[],L=[],JP=[],JA=[],JT=[],loaded=0,me=null;
let idAdding=null,tdelArm=null;
let view='all',page=null,showDone=false,cur=-1,adding=null,menuOpen=false;
const flash=new Map(),FLASH_MS=1200;
// The highlight keeps its own clock: every repaint rebuilds the row, so the row starts the
// animation partway through instead of from the beginning.
function sweep(id){flash.set(id,Date.now());setTimeout(()=>{flash.delete(id);render()},FLASH_MS+60)}

try{view=localStorage.getItem('vessels.view')||'all'}catch(_){}

const today=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const fmt=d=>d?new Date(d+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}).toLowerCase():'';
const ago=ms=>{const n=Math.max(0,Math.floor((Date.now()-(ms||Date.now()))/DAY));return n===0?'today':n+'d'};
const person=id=>P.find(p=>p.id===id);
const pn=id=>id==='claude'?'Claude':(person(id)||{}).name||id||'';
const short=id=>id==='engineering'?'eng':pn(id);
const vs=id=>V.find(v=>v.id===id)||{};
const live=t=>t.status!=='Done';
const rev=t=>(t.status!=='In review'&&t.status!=='Final check')?'':t.reviewStage==='jeffrey'?'jeffrey':'noah';
const canAct=t=>!!rev(t)&&(me===rev(t)||me==='noah');
const shown=v=>v.state==='active'||showDone;
const queue=id=>T.filter(t=>rev(t)===id&&vs(t.vessel).state!=='done');
const projects=()=>V.filter(shown).sort((a,b)=>(a.state==='active'?0:1)-(b.state==='active'?0:1)||(a.order||0)-(b.order||0));
const isQ=v=>v==='q-noah'||v==='q-jeffrey';

/* who appears as a view: the people Noah manages, then Noah, then the grouped teams */
function viewPeople(){
  const rank=p=>p.role==='Group'?2:(p.perms||[]).includes('admin')?1:0;
  return P.filter(p=>!p.archived&&(p.plate||p.role==='Group')).sort((a,b)=>rank(a)-rank(b)||(a.name<b.name?-1:1));
}
function matches(t){
  if(view==='all')return true;
  if(isQ(view))return rev(t)===view.slice(2)&&(view!=='q-jeffrey'||vs(t.vessel).signoff!==false);
  return t.maker===view;
}
function sortTasks(list){
  if(isQ(view))return list.sort((a,b)=>(a.statusSince||0)-(b.statusSince||0));
  return list.sort((a,b)=>(live(a)?0:1)-(live(b)?0:1)||(a.due?0:1)-(b.due?0:1)||(a.due||'').localeCompare(b.due||'')||ST.indexOf(b.status)-ST.indexOf(a.status)||(a.title||'').localeCompare(b.title||''));
}

/* ---------- writes: every change logs what it was before, so it can be undone ---------- */
const status=(t,warn)=>{const s=$('#status');s.textContent=t||'';s.className=warn?'warn':''};
async function log(t,text,extra={}){if(!db)return;try{await db.collection('log').add({at:Date.now(),by:me||'',source:'app',vessel:t?t.vessel:(extra.vessel||''),task:t?t.id:'',title:t?t.title:'',text,...extra})}catch(_){}}
async function upd(t,patch,text,kind){
  if(!db)return status('not connected',1);
  const prev={};for(const k in patch)prev[k]=t[k]??'';
  Object.assign(t,patch,{updatedAt:Date.now(),updatedBy:me||''});render();
  try{await db.collection('tasks').doc(t.id).update({...patch,updatedAt:Date.now(),updatedBy:me||''});if(text)log(t,text,{patch,prev,kind:kind||'edit'});status('saved')}
  catch(e){status("couldn't save",1)}
  return prev;
}
async function addTask(vessel,title){if(!db||!title.trim()||!vessel)return;
  const maker=!isQ(view)&&view!=='all'?view:'';
  const d={vessel,title:title.trim(),maker,status:'Not started',due:'',handoff:'none',link:'',blockedBy:'',round:0,milestone:'',reviewStage:'',statusSince:Date.now(),createdAt:Date.now(),updatedAt:Date.now(),updatedBy:me||''};
  try{const r=await db.collection('tasks').add(d);log({id:r.id,vessel,title:d.title},'Added the task',{kind:'create'});status('added')}catch(e){status("couldn't add",1)}}
function done(t){sweep(t.id)}
function setStatus(t,s){if(s==='Done')done(t);return upd(t,{status:s,statusSince:Date.now(),reviewStage:(s==='In review'||s==='Final check')?'noah':''},'Moved to '+s)}
function sendToReview(t){return upd(t,{status:'In review',reviewStage:'noah',statusSince:Date.now()},'Sent to review'+(t.round?' (round '+(t.round+1)+')':''))}
function approve(t){const v=vs(t.vessel),who=pn(rev(t));sweep(t.id);
  if(rev(t)==='noah'&&t.status==='In review'&&v.signoff)return upd(t,{reviewStage:'jeffrey',statusSince:Date.now()},who+' approved, now with Jeffrey');
  if(t.status==='In review'){const s=t.handoff&&t.handoff!=='none'?'Building':'Done';return upd(t,{status:s,reviewStage:'',statusSince:Date.now()},who+' approved'+(s==='Building'?', to '+t.handoff:''))}
  return upd(t,{status:'Done',reviewStage:'',statusSince:Date.now()},who+' approved the final check')}
function sendBack(t){const who=pn(rev(t));sweep(t.id);
  if(t.status==='Final check')return upd(t,{status:'Building',reviewStage:'',statusSince:Date.now()},who+' sent back to '+(t.handoff||'build'));
  return upd(t,{status:'Changes',reviewStage:'',round:(t.round||0)+1,statusSince:Date.now()},who+' sent back (round '+((t.round||0)+2)+')')}
function built(t){return upd(t,{status:'Final check',reviewStage:'noah',statusSince:Date.now()},'Built, ready for final check')}
let delArm=null,delTimer=0;
async function undoLog(id){const l=L.find(x=>x.id===id);if(!l||!l.prev||user.role!=='admin')return;
  if(l.kind==='delete'){if(T.find(x=>x.id===l.task))return status('already restored',1);
    try{await db.collection('tasks').doc(l.task).set({...l.prev,updatedAt:Date.now(),updatedBy:me});await db.collection('log').doc(id).update({undone:true});log({id:l.task,vessel:l.prev.vessel,title:l.prev.title},'Restored the task',{kind:'undo'});status('restored')}catch(e){status("couldn't restore",1)}return}
  const t=T.find(x=>x.id===l.task);if(!t)return status('task is gone',1);
  await upd(t,l.prev,'Undid: '+l.text,'undo');try{await db.collection('log').doc(id).update({undone:true})}catch(_){}}

/* ---------- routing ---------- */
function readHash(){const h=decodeURIComponent(location.hash.slice(1));
  page=h.startsWith('t/')?{t:h.slice(2)}:h==='changes'?{c:1}:h==='access'?{a:1}:h==='id'?{id:1}:h.startsWith('p/')?{p:h.slice(2)}:h.startsWith('j/')?{j:h.slice(2)}:null;
  if(h.startsWith('v/')){view=h.slice(2);page=null}
}
function go(h){if(location.hash.slice(1)===h){readHash();render()}else location.hash=h}
addEventListener('hashchange',()=>{readHash();cur=-1;render();scrollTo(0,0)});
function setView(v){view=v;cur=-1;try{localStorage.setItem('vessels.view',v)}catch(_){}render()}

/* ---------- list ---------- */
function lineH(t,i){
  const q=isQ(view),late=t.due&&t.due<today()&&live(t),hot=['In review','Changes','Final check'].includes(t.status);
  const who=t.maker?`<span class="chip who">${esc(short(t.maker))}</span>`:`<span class="chip who none">nobody</span>`;
  const st=rev(t)&&!q?`${rev(t)==='jeffrey'?'jeffrey':'noah'} review`:SHORT[t.status]||'';
  const d=q?`<span class="d" title="Waiting since ${esc(new Date(t.statusSince||Date.now()).toLocaleDateString())}">${ago(t.statusSince)}</span>`
    :t.due?`<span class="d${late?' late':''}">${esc(fmt(t.due))}</span>`:`<span class="d none">·</span>`;
  const acts=q&&canAct(t)?`<span class="acts"><button class="chip" data-ok="${esc(t.id)}" title="Approve (a)">approve</button><button class="chip" data-back="${esc(t.id)}" title="Send back (x)">send back</button></span>`:'';
  const cls=['ln',q?(canAct(t)?'rv':'q'):'',i===cur?'cur':'',!live(t)?'done':'',flash.has(t.id)?'flash':''].filter(Boolean).join(' ');
  const fd=flash.has(t.id)?` style="--fd:-${Math.min(FLASH_MS,Date.now()-flash.get(t.id))}ms"`:'';
  return `<div class="${cls}"${fd} role="link" tabindex="-1" data-open="${esc(t.id)}" data-i="${i}">
    <span class="t">${esc(t.title||'Untitled')}${t.blockedBy?`<span class="b">blocked</span>`:''}${q&&t.status==='Final check'?`<span class="b">final check</span>`:''}</span>
    ${acts}${who}${q?'':`<span class="st${hot?' hot':''}">${esc(st)}</span>`}${d}</div>`;
}
let order=[];
function renderList(){
  const ppl=viewPeople(),lt=T.filter(t=>live(t)&&vs(t.vessel).state==='active');
  const nq=queue('noah').length,jq=queue('jeffrey').length;
  let h=`<div class="views" role="toolbar" aria-label="Views">
    <span class="lbl">who</span>
    <button class="chip${view==='all'?' on':''}" data-view="all">everyone<span class="n">${lt.length}</span></button>
    ${ppl.map(p=>`<button class="chip${view===p.id?' on':''}" data-view="${esc(p.id)}">${esc(short(p.id))}<span class="n">${lt.filter(t=>t.maker===p.id).length}</span></button>`).join('')}
    <span class="lbl">review</span>
    <button class="chip rq${view==='q-noah'?' on':''}" data-view="q-noah">noah<span class="n">${nq}</span></button>
    <button class="chip rq${view==='q-jeffrey'?' on':''}" data-view="q-jeffrey">jeffrey<span class="n">${jq}</span></button>
    <span class="lbl">threads</span>
    <button class="chip rq" data-go="id">industrial design<span class="n">${JA.filter(openPart).length}</span></button>
  </div>`;
  if(isQ(view))h+=`<p class="intro">${view==='q-noah'?'Waiting on Noah, oldest first. Approving a vessel with sign-off passes it to Jeffrey.':'Waiting on Jeffrey, oldest first. These already passed Noah.'} The number is days waiting.</p>`;
  order=[];let any=false;
  for(const v of projects()){
    let ts=T.filter(t=>t.vessel===v.id&&(matches(t)||flash.has(t.id)));
    if(!showDone&&!isQ(view))ts=ts.filter(t=>live(t)||flash.has(t.id));
    const openN=T.filter(t=>t.vessel===v.id&&live(t)).length;
    if(!ts.length&&(view!=='all'||v.state!=='active'))continue;
    any=true;sortTasks(ts);
    const next=(v.milestones||[]).filter(m=>m.date&&m.date>=today()).sort((a,b)=>a.date<b.date?-1:1)[0];
    h+=`<section class="proj"><div class="ph"><span class="chip">${esc(v.name||'Untitled')}</span><span class="meta">${openN} open${next?` · ${esc(next.name)} ${esc(fmt(next.date))}`:''}${v.state!=='active'?' · '+esc(v.state):''}</span></div>`;
    ts.forEach(t=>{h+=lineH(t,order.length);order.push(t.id)});
    if(!isQ(view))h+=adding===v.id?`<label class="add"><input id="addin" data-v="${esc(v.id)}" placeholder="new task, enter to add, esc to stop" autocomplete="off"></label>`:`<button class="add" data-add="${esc(v.id)}">+ add</button>`;
    h+=`</section>`;
  }
  if(!any)h+=`<p class="empty">${isQ(view)?'Nothing waiting. Clear queue.':'Nothing open here.'}</p>`;
  h+=`<div class="foot"><span class="keys"><kbd>↑↓</kbd> move <kbd>enter</kbd> open${isQ(view)?' <kbd>a</kbd> approve <kbd>x</kbd> send back':''}</span><span class="sp"></span>
    ${isQ(view)?'':`<button class="chip" id="showdone">${showDone?'hide':'show'} done</button>`}<button class="chip" data-go="changes">changes</button></div>`;
  return h;
}

/* ---------- a task's page ---------- */
function opts(list,sel){return list.map(([v,l])=>`<option value="${esc(v)}" ${v===sel?'selected':''}>${esc(l)}</option>`).join('')}
function renderTask(id){
  const t=T.find(x=>x.id===id);if(!t)return `<p class="empty">${loaded?'This task is gone.':'Loading.'}</p>`;
  const v=vs(t.vessel),link=safeUrl(t.link),ms=v.milestones||[];
  const people=P.filter(p=>!p.archived||p.id===t.maker).map(p=>[p.id,p.name]);
  const hist=L.filter(l=>l.task===t.id).sort((a,b)=>b.at-a.at).slice(0,40);
  const f=(k,inner)=>`<span>${k}</span><div>${inner}</div>`;
  let h=`<div class="page"><h1><input data-tf="title" value="${esc(t.title)}" aria-label="Title"></h1><div class="kv">
    ${f('owner',`<select data-tf="maker"><option value="">nobody</option>${opts(people,t.maker)}</select>`)}
    ${f('status',`<select data-tf="status">${opts(ST.map(s=>[s,SHORT[s]]),t.status)}</select>${t.round?`<span class="chip" style="font-size:13px;line-height:20px">round ${t.round+1}</span>`:''}`)}
    ${rev(t)?f('review',`<span>with ${esc(pn(rev(t)).toLowerCase())}, ${ago(t.statusSince)==='today'?'since today':ago(t.statusSince).replace('d',' days')}</span>`):''}
    ${f('due',`<input type="date" data-tf="due" value="${esc(t.due||'')}">`)}
    ${f('link',`<input type="url" data-tf="link" value="${esc(t.link||'')}" placeholder="figma, doc or page">${link?`<a class="lnk" href="${esc(link)}" target="_blank" rel="noopener">open ↗</a>`:''}`)}
    ${f('blocked by',`<input data-tf="blockedBy" value="${esc(t.blockedBy||'')}" placeholder="nothing">`)}
    ${f('after ok',`<select data-tf="handoff">${opts(Object.entries(HO),t.handoff||'none')}</select>`)}
    ${ms.length?f('milestone',`<select data-tf="milestone"><option value="">none</option>${opts(ms.map(m=>[m.name,m.name.toLowerCase()]),t.milestone)}</select>`):''}
    ${f('project',`<select data-tf="vessel">${opts(V.slice().sort((a,b)=>(a.order||0)-(b.order||0)).map(x=>[x.id,x.name]),t.vessel)}</select>`)}
    ${f('reviewers',`<span>${v.signoff?'noah, then jeffrey':'noah'}</span>`)}
    ${t.idPart&&ja(t.idPart)?f('id part',`<a class="lnk" href="#p/${esc(t.idPart)}">${esc(((jp(ja(t.idPart).project)||{}).name||'')+' · '+ja(t.idPart).name)}</a>`):''}
  </div>
  <h3><span>notes</span></h3><textarea class="notes" data-tf="notes" rows="3" placeholder="what this is, what done looks like, next steps" aria-label="Notes">${esc(t.notes||'')}</textarea>
  <div class="btns">
    ${['Not started','In progress','Changes'].includes(t.status)?`<button class="chip pri" data-do="send">send to review</button>`:''}
    ${canAct(t)?`<button class="chip pri" data-do="ok">approve${me!==rev(t)?' for '+esc(pn(rev(t)).toLowerCase()):''}</button><button class="chip" data-do="back">send back</button>`:''}
    ${t.status==='Building'?`<button class="chip" data-do="built">mark built</button>`:''}
    ${live(t)&&!rev(t)?`<button class="chip" data-do="done">mark done</button>`:''}
  </div>
  <h3><span>history</span></h3><div class="hist">${hist.map(l=>`<time>${esc(new Date(l.at).toLocaleDateString('en-US',{month:'short',day:'numeric'}).toLowerCase())}</time><div><span class="by">${esc((pn(l.by)||'someone').toLowerCase())}${l.source&&l.source!=='app'&&l.source!==l.by?' via '+esc(l.source):''}:</span> ${esc(l.text)}${safeUrl(l.sourceLink)?` <a href="${esc(safeUrl(l.sourceLink))}" target="_blank" rel="noopener">source ↗</a>`:''}${l.prev&&!l.undone&&user.role==='admin'?`<button class="undo" data-undo="${esc(l.id)}">undo</button>`:''}</div>`).join('')||'<span class="empty" style="grid-column:1/-1">nothing logged yet</span>'}</div>
  <button class="del${delArm===t.id?' armed':''}" data-do="del">${delArm===t.id?'tap again to delete for everyone':'delete task'}</button></div>`;
  return h;
}

/* ---------- changes ---------- */
function renderChanges(){
  const rows=L.filter(l=>l.at).sort((a,b)=>b.at-a.at).slice(0,300);let h='',day='';
  for(const l of rows){const d=new Date(l.at).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'}).toLowerCase();
    if(d!==day){h+=`${day?'</div>':''}<h3 class="dayh"><span>${esc(d)}</span></h3><div class="hist">`;day=d}
    const t=T.find(x=>x.id===l.task);
    h+=`<time>${esc(new Date(l.at).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}).toLowerCase().replace(' ',''))}</time><div><span class="by">${esc((pn(l.by)||'someone').toLowerCase())}${l.source&&l.source!=='app'&&l.source!==l.by?' via '+esc(l.source):''}:</span> ${(()=>{const nm=t?`<a href="#t/${esc(t.id)}">${esc(l.title||t.title)}</a>`:esc(l.title||vs(l.vessel).name||'');return nm?nm+', ':''})()}${esc(l.text)}${safeUrl(l.sourceLink)?` <a href="${esc(safeUrl(l.sourceLink))}" target="_blank" rel="noopener">source ↗</a>`:''}${l.undone?' <span class="by">(undone)</span>':l.prev&&user.role==='admin'?`<button class="undo" data-undo="${esc(l.id)}">undo</button>`:''}</div>`}
  return `<div class="page">${h?h+'</div>':'<p class="empty">No changes logged yet.</p>'}</div>`;
}


/* ---------- industrial design: one thread per part, tasks only when needed ---------- */
const PS=['open','sampling','approved','on hold','dropped'];
const KINDS=[['update','update'],['decision','decision'],['sample','sample']];
const IDV='phys';
const jp=id=>JP.find(x=>x.id===id)||null;
const ja=id=>JA.find(x=>x.id===id)||null;
const byOrd=(a,b)=>(a.order||0)-(b.order||0)||(a.createdAt||0)-(b.createdAt||0);
const partsOf=pid=>JA.filter(a=>a.project===pid).sort(byOrd);
const threadOf=(f)=>JT.filter(f).sort((a,b)=>(b.at||0)-(a.at||0));
const openPart=a=>a.state!=='approved'&&a.state!=='dropped';
const dshort=ms=>new Date(ms).toLocaleDateString('en-US',{month:'short',day:'numeric'}).toLowerCase();
const slug=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)||'x';
async function idLog(text,title,extra={}){if(!db)return;try{await db.collection('log').add({at:Date.now(),by:me||'',source:'app',vessel:IDV,task:'',title,text,...extra})}catch(_){}}
async function idUpd(col,obj,patch,text,title){
  if(!db)return status('not connected',1);
  Object.assign(obj,patch,{updatedAt:Date.now()});render();
  try{await db.collection(col).doc(obj.id).update({...patch,updatedAt:Date.now(),updatedBy:me||''});if(text)idLog(text,title);status('saved')}catch(e){status("couldn't save",1)}
}
async function addThread(project,part,kind,text,extra={}){
  if(!db||!text.trim())return;
  const d={project,part:part||'',at:Date.now(),by:me||'',kind,text:text.trim(),...extra};
  try{await db.collection('idthread').add(d);const a=ja(part),p=jp(project);
    idLog((kind==='decision'?'Decision: ':kind==='sample'?'Samples: ':kind==='task'?'':'Update: ')+d.text,(p?p.name:'')+(a?' · '+a.name:''),{idPart:part||'',idProject:project});status('added')}catch(e){status("couldn't add",1)}
}
async function addPart(project,name){
  if(!db||!name.trim())return;const p=jp(project);
  const d={project,name:name.trim(),state:'open',owner:'',nextDate:'',nextLabel:'',waitingOn:'',order:partsOf(project).length+1,createdAt:Date.now(),updatedAt:Date.now()};
  try{const id=project+'-'+slug(name)+'-'+Date.now().toString(36);await db.collection('idparts').doc(id).set(d);idLog('Added the part',(p?p.name:'')+' · '+d.name);status('added')}catch(e){status("couldn't add",1)}
}
async function addProject(name){
  if(!db||!name.trim())return;
  const d={name:name.trim(),manufacturer:'',contact:'',state:'active',order:JP.length+1,createdAt:Date.now(),updatedAt:Date.now()};
  try{const id=slug(name)+'-'+Date.now().toString(36);await db.collection('idprojects').doc(id).set(d);idLog('Added the ID project',d.name);status('added');go('j/'+id)}catch(e){status("couldn't add",1)}
}
async function addLinkedTask(part,title){
  if(!db||!title.trim())return;const a=ja(part);if(!a)return;const p=jp(a.project);
  const full=(p?p.name+' · ':'')+a.name.toLowerCase()+': '+title.trim();
  const d={vessel:IDV,title:full,maker:a.owner||'',status:'Not started',due:'',handoff:'none',link:'',blockedBy:'',round:0,milestone:'',reviewStage:'',statusSince:Date.now(),createdAt:Date.now(),updatedAt:Date.now(),updatedBy:me||'',idProject:a.project,idPart:a.id,manufacturer:p?p.manufacturer||'':''};
  try{const r=await db.collection('tasks').add(d);log({id:r.id,vessel:IDV,title:full},'Added the task (from the ID thread)',{kind:'create'});
    await db.collection('idthread').add({project:a.project,part:a.id,at:Date.now(),by:me||'',kind:'task',text:title.trim(),task:r.id});status('task added')}catch(e){status("couldn't add",1)}
}
function nextOf(a){return a.nextDate?`<span class="d${a.nextDate<today()&&openPart(a)?' late':''}">${esc(fmt(a.nextDate))}</span>`:`<span class="d none">·</span>`}
function partLine(a){
  const who=a.owner?`<span class="chip who">${esc(short(a.owner))}</span>`:`<span class="chip who none">nobody</span>`;
  const last=threadOf(x=>x.part===a.id&&x.kind==='decision')[0]||threadOf(x=>x.part===a.id)[0];
  const tasks=T.filter(t=>t.idPart===a.id&&live(t)).length;
  const sub=[a.nextLabel&&a.nextDate?`<b>${esc(a.nextLabel)} ${esc(fmt(a.nextDate))}</b>`:'',a.waitingOn?'waiting on '+esc(a.waitingOn):'',last?`${esc(dshort(last.at))} ${esc(last.kind)}: ${esc(last.text)}`:'',tasks?tasks+' open task'+(tasks>1?'s':''):''].filter(Boolean).join(' · ');
  return `<div class="ln${openPart(a)?'':' done'}" role="link" tabindex="-1" data-part="${esc(a.id)}"><span class="t">${esc(a.name)}</span>${who}<span class="st${a.state==='sampling'?' hot':''}">${esc(a.state||'open')}</span>${nextOf(a)}</div>${sub?`<div class="sub">${sub}</div>`:''}`;
}
function renderID(){
  const ps=JP.filter(p=>p.state!=='done'||showDone).sort(byOrd);
  const coming=JA.filter(a=>a.nextDate&&openPart(a)&&a.nextDate>=today()).sort((a,b)=>a.nextDate<b.nextDate?-1:1);
  let h=`<p class="intro" style="margin-top:0">One thread per part: decisions, sample dates, updates. Tasks made from a part land in the Industrial design vessel.</p>`;
  if(coming.length)h+=`<h3 style="margin-top:0"><span>coming up</span></h3><div class="transit">${coming.map(a=>{const p=jp(a.project);return `<time>${esc(fmt(a.nextDate))}</time><span>${esc(p?p.name:'')} · ${esc(a.name)}${a.nextLabel?': '+esc(a.nextLabel):''}</span>`}).join('')}</div>`;
  for(const p of ps){
    const as=partsOf(p.id).filter(a=>showDone||openPart(a));
    h+=`<section class="proj"><div class="ph"><a class="chip" href="#j/${esc(p.id)}">${esc(p.name)}</a><span class="meta">${esc(p.manufacturer||'no manufacturer yet')}${p.contact?' · '+esc(p.contact):''} · ${partsOf(p.id).filter(openPart).length} open</span></div>`;
    h+=as.map(partLine).join('');
    h+=idAdding==='part:'+p.id?`<label class="idadd"><input id="idaddin" data-k="part" data-p="${esc(p.id)}" placeholder="new part, enter to add, esc to stop" autocomplete="off"></label>`:`<button class="idadd" data-idadd="part:${esc(p.id)}">+ part</button>`;
    h+=`</section>`;
  }
  h+=idAdding==='project'?`<label class="idadd"><input id="idaddin" data-k="project" placeholder="new product, enter to add" autocomplete="off"></label>`:`<button class="idadd" data-idadd="project">+ product</button>`;
  h+=`<div class="foot"><span class="sp"></span><button class="chip" id="showdone">${showDone?'hide':'show'} approved</button><button class="chip" data-go="">vessels</button></div>`;
  return h;
}
function threadH(list,withPart){
  return `<div class="thread">${list.map(x=>{const a=withPart&&x.part?ja(x.part):null,t=x.task?T.find(y=>y.id===x.task):null;
    return `<time>${esc(dshort(x.at))}</time><div>${a?`<a class="pt" href="#p/${esc(a.id)}">${esc(a.name.toLowerCase())}</a>`:''}<span class="k ${esc(x.kind)}">${esc(x.kind==='task'?'task':x.kind)}</span>${t?`<a href="#t/${esc(t.id)}">${esc(x.text)}</a>${t.status==='Done'?' <span class="by">(done)</span>':''}`:esc(x.text)}<span class="by">${esc((pn(x.by)||'').toLowerCase())}</span><button class="rm${tdelArm===x.id?' armed':''}" data-tdel="${esc(x.id)}">${tdelArm===x.id?'tap again to remove':'remove'}</button></div>`}).join('')||'<span class="empty" style="grid-column:1/-1">nothing yet</span>'}</div>`;
}
function tadd(project,part,withPartSelect){
  const parts=partsOf(project);
  return `<div class="tadd"><select id="thkind" aria-label="Kind">${opts(KINDS,'update')}</select>${withPartSelect?`<select id="thpart" aria-label="Part"><option value="">whole product</option>${opts(parts.map(a=>[a.id,a.name.toLowerCase()]),'')}</select>`:''}<input id="thin" data-project="${esc(project)}" data-part="${esc(part||'')}" placeholder="add to the thread, enter to save" autocomplete="off"></div>`;
}
function renderPart(id){
  const a=ja(id);if(!a)return `<p class="empty">${JA.length?'This part is gone.':'Loading.'}</p>`;
  const p=jp(a.project)||{};
  const people=P.filter(x=>!x.archived||x.id===a.owner).map(x=>[x.id,x.name]);
  const f=(k,inner)=>`<span>${k}</span><div>${inner}</div>`;
  const tasks=T.filter(t=>t.idPart===a.id).sort((x,y)=>(live(x)?0:1)-(live(y)?0:1)||(x.createdAt||0)-(y.createdAt||0));
  return `<div class="page"><h1><input data-pf="name" value="${esc(a.name)}" aria-label="Part name"></h1><div class="kv">
    ${f('product',`<a class="lnk" href="#j/${esc(p.id||'')}">${esc(p.name||'')}</a><span style="color:var(--muted);font-size:13px">${esc(p.manufacturer||'')}${p.contact?' · '+esc(p.contact):''}</span>`)}
    ${f('state',`<select data-pf="state">${opts(PS.map(s=>[s,s]),a.state||'open')}</select>`)}
    ${f('follows up',`<select data-pf="owner"><option value="">nobody</option>${opts(people,a.owner)}</select>`)}
    ${f('next',`<input data-pf="nextLabel" value="${esc(a.nextLabel||'')}" placeholder="samples ship, samples arrive" style="max-width:28ch"><input type="date" data-pf="nextDate" value="${esc(a.nextDate||'')}">`)}
    ${f('waiting on',`<input data-pf="waitingOn" value="${esc(a.waitingOn||'')}" placeholder="nothing">`)}
  </div>
  <h3><span>thread</span></h3>${tadd(a.project,a.id,false)}${threadH(threadOf(x=>x.part===a.id),false)}
  <h3><span>linked tasks</span></h3>
  ${tasks.map(t=>`<div class="ln${live(t)?'':' done'}" role="link" tabindex="-1" data-open="${esc(t.id)}"><span class="t">${esc(t.title)}</span>${t.maker?`<span class="chip who">${esc(short(t.maker))}</span>`:`<span class="chip who none">nobody</span>`}<span class="st">${esc(SHORT[t.status]||'')}</span>${t.due?`<span class="d">${esc(fmt(t.due))}</span>`:`<span class="d none">·</span>`}</div>`).join('')}
  <div class="tadd"><input id="ltin" data-part="${esc(a.id)}" placeholder="new task in vessels, enter to add" autocomplete="off"></div>
  </div>`;
}
function renderProject(id){
  const p=jp(id);if(!p)return `<p class="empty">${JP.length?'This product is gone.':'Loading.'}</p>`;
  const f=(k,inner)=>`<span>${k}</span><div>${inner}</div>`;
  return `<div class="page"><h1><input data-jf="name" value="${esc(p.name)}" aria-label="Product name"></h1><div class="kv">
    ${f('manufacturer',`<input data-jf="manufacturer" value="${esc(p.manufacturer||'')}" placeholder="who makes it">`)}
    ${f('contact',`<input data-jf="contact" value="${esc(p.contact||'')}" placeholder="who, and where you talk">`)}
    ${f('state',`<select data-jf="state">${opts([['active','active'],['done','done']],p.state||'active')}</select>`)}
  </div>
  <h3><span>parts</span></h3>${partsOf(p.id).map(partLine).join('')}
  ${idAdding==='part:'+p.id?`<label class="idadd"><input id="idaddin" data-k="part" data-p="${esc(p.id)}" placeholder="new part, enter to add, esc to stop" autocomplete="off"></label>`:`<button class="idadd" data-idadd="part:${esc(p.id)}">+ part</button>`}
  <h3><span>thread, every part</span></h3>${tadd(p.id,'',true)}${threadH(threadOf(x=>x.project===p.id),true)}
  </div>`;
}

/* ---------- signing in, and who has access ---------- */
let booting=true;const authReturn=location.search+location.hash;
function gate(){
  if(booting)return '';
  const failed=/[?&#]error/.test(authReturn);
  if(!user)return `<div class="gate"><h1>dot.vessels</h1><p>Everything the Dot team is making, and where it stands.</p>${failed?`<p class="err" role="alert">Google sign-in didn't finish. Try again with your dot.cards account.</p>`:''}<button id="signin" class="go">Sign in with Google</button></div>`;
  return `<div class="gate"><h1>Not on the list yet</h1><p>${esc(user.email)} doesn't have access. Ask Noah to add it, then reload this page.</p><button id="signout" class="go">Use another account</button></div>`;
}
const ROLES=[['viewer','can view'],['editor','can edit'],['admin','admin']];
async function runImport(text){
  let j;try{j=JSON.parse(text)}catch(_){return status("that isn't the export",1)}
  if(!j||!j.tasks||!j.vessels)return status("that isn't the export",1);
  status('importing');
  try{const n=await importDocs(j);status(n+' items moved')}catch(e){status("couldn't import: "+(e.message||''),1)}
}
async function saveMember(fn,msg){try{await fn();M=await members.list();status(msg)}catch(e){status(e.code==='23505'?'already has access':"couldn't save",1)}render()}
function renderAccess(){
  if(user.role!=='admin')return '<p class="empty">Only admins can change access.</p>';
  const people=[['','not on the board'],...P.filter(p=>!p.archived&&p.role!=='Group').map(p=>[p.id,p.name])];
  return `<div class="page"><p class="intro" style="margin-top:0">People sign in with the Google account for this email. Hidden projects: ${esc(V.filter(v=>v.private).map(v=>v.name).join(', ')||'none')}.</p>
  ${M.map(m=>{const self=m.email===user.email,d=self?'disabled':'';return `<div class="acc"><span class="t">${esc(m.email)}</span>
    <select data-m="${esc(m.email)}" data-mf="person" aria-label="Who this is" ${d}>${opts(people,m.person)}</select>
    <select data-m="${esc(m.email)}" data-mf="role" aria-label="Role" ${d}>${opts(ROLES,m.role)}</select>
    <select data-m="${esc(m.email)}" data-mf="sees_private" aria-label="Hidden projects" ${d||(m.role==='admin'?'disabled':'')}>${opts([['','no hidden'],['1','sees hidden']],m.sees_private||m.role==='admin'?'1':'')}</select>
    ${self?'<span></span>':`<button class="del${delArm===m.email?' armed':''}" data-mdel="${esc(m.email)}">${delArm===m.email?'tap again':'remove'}</button>`}</div>`}).join('')}
  <div class="tadd"><input id="min" type="email" placeholder="email, enter to let them view" autocomplete="off"></div>
  ${loaded&&!T.length?`<h3><span>move the old vessels in</span></h3><p class="intro" style="margin:8px 0">On the old page, press "copy everything" at the bottom, then paste here.</p><textarea id="imptext" class="notes" rows="2" placeholder="paste here" aria-label="Everything from the old page"></textarea>`:''}</div>`;
}

/* ---------- paint ---------- */
let raf=0;
function render(){if(raf)return;raf=requestAnimationFrame(()=>{raf=0;paint()})}
function busy(){const a=document.activeElement;return a&&a.matches&&(a.matches('.page input,.page select,.page textarea')||((a.id==='addin'||a.id==='idaddin'||a.id==='thin'||a.id==='ltin'||a.id==='min')&&a.value))}
function paint(){
  const crumbs=[['','dot.vessels']];
  if(page&&page.t){const t=T.find(x=>x.id===page.t);if(t){crumbs.push(['v/'+view,vs(t.vessel).name||'project']);crumbs.push([null,t.title])}}
  else if(page&&page.c)crumbs.push([null,'changes']);
  else if(page&&page.a)crumbs.push([null,'access']);
  else if(page&&page.id)crumbs.push([null,'industrial design']);
  else if(page&&page.j){crumbs.push(['id','industrial design']);crumbs.push([null,(jp(page.j)||{}).name||'product'])}
  else if(page&&page.p){const a=ja(page.p);crumbs.push(['id','industrial design']);if(a){const p=jp(a.project);if(p)crumbs.push(['j/'+p.id,p.name]);crumbs.push([null,a.name])}}
  $('#path').innerHTML=crumbs.map(([h,l],i)=>i===crumbs.length-1?`<span class="crumb here">${esc(l.toLowerCase())}</span>`:`<a class="crumb" href="#${h===''?'':h}" ${h&&h.startsWith('v/')?'data-crumbback':''}>${esc(l.toLowerCase())}</a><span class="sep">/</span>`).join('');
  $('#back').hidden=!page;
  $('#who').hidden=!user;$('#who').textContent=user?(short(me)||user.email.split('@')[0])+(user.role==='viewer'?' · view only':''):'';
  $('#theme').innerHTML=document.documentElement.dataset.theme==='dark'?SUN:MOON;
  const m=$('#main');
  if(!user||!user.role){m.innerHTML=gate();return}
  if(busy())return;
  m.innerHTML=page&&page.t?renderTask(page.t):page&&page.c?renderChanges():page&&page.a?renderAccess():page&&page.id?renderID():page&&page.p?renderPart(page.p):page&&page.j?renderProject(page.j):renderList();
  if(user.role==='viewer')m.querySelectorAll('input,select,textarea').forEach(x=>{x.disabled=true});
  if(adding){const i=$('#addin');i&&i.focus()}
  if(idAdding){const i=$('#idaddin');i&&i.focus()}
}

/* ---------- input ---------- */
document.addEventListener('click',e=>{
  const g=e.target.closest.bind(e.target);
  if(!g('#menu')&&!g('#who')&&menuOpen){menuOpen=false;$('#menu').hidden=true}
  let el;
  if(el=g('[data-view]'))return setView(el.dataset.view);
  if(el=g('[data-ok]')){e.stopPropagation();const t=T.find(x=>x.id===el.dataset.ok);return t&&approve(t)}
  if(el=g('[data-back]')){e.stopPropagation();const t=T.find(x=>x.id===el.dataset.back);return t&&sendBack(t)}
  if(el=g('[data-add]')){adding=el.dataset.add;return paint()}
  if(el=g('[data-idadd]')){idAdding=el.dataset.idadd;return paint()}
  if(el=g('[data-tdel]')){const id=el.dataset.tdel;if(tdelArm!==id){tdelArm=id;setTimeout(()=>{if(tdelArm===id){tdelArm=null;render()}},4000);return paint()}
    tdelArm=null;const x=JT.find(y=>y.id===id);db&&db.collection('idthread').doc(id).delete().then(()=>{status('removed');if(x){const a=ja(x.part),p=jp(x.project);idLog('Removed from the thread: '+x.text,(p?p.name:'')+(a?' · '+a.name:''))}}).catch(()=>status("couldn't remove",1));return}
  if(el=g('[data-part]')&&!g('input'))return go('p/'+g('[data-part]').dataset.part);
  if(el=g('[data-open]'))return go('t/'+el.dataset.open);
  if(el=g('[data-undo]'))return undoLog(el.dataset.undo);
  if(el=g('[data-go]')){menuOpen=false;$('#menu').hidden=true;return go(el.dataset.go)}
  if(el=g('[data-crumbback]')){e.preventDefault();return go('')}
  if(g('#showdone')){showDone=!showDone;return render()}
  if(g('#back'))return go(page&&(page.p||page.j)?'id':'');
  if(g('#theme')){const d=document.documentElement,dark=d.dataset.theme!=='dark';if(dark)d.dataset.theme='dark';else delete d.dataset.theme;try{localStorage.setItem('vessels.theme',dark?'dark':'light')}catch(_){}return paint()}
  if(el=g('#signin')){el.disabled=true;el.textContent='Opening Google';return signIn().catch(()=>{el.disabled=false;el.textContent='Sign in with Google';status("couldn't reach google, try again",1)})}
  if(g('#signout'))return signOut().then(()=>location.reload());
  if(g('#who')){menuOpen=!menuOpen;const mm=$('#menu');mm.hidden=!menuOpen;if(menuOpen)mm.innerHTML=`<span class="h">${esc(user.email)}</span>${user.role==='admin'?'<button data-go="access">who has access</button>':''}<button id="signout">sign out</button>`;return}
  if(el=g('[data-mdel]')){const m=el.dataset.mdel;if(delArm!==m){delArm=m;setTimeout(()=>{if(delArm===m){delArm=null;render()}},4000);return paint()}
    delArm=null;return saveMember(()=>members.remove(m),'removed')}
  if(el=g('[data-do]')){const t=page&&T.find(x=>x.id===page.t);if(!t)return;const k=el.dataset.do;
    if(k==='send')return sendToReview(t);if(k==='ok')return approve(t);if(k==='back')return sendBack(t);if(k==='built')return built(t);if(k==='done')return setStatus(t,'Done');
    if(k==='del'){if(!db)return status('not connected',1);
      if(delArm!==t.id){delArm=t.id;clearTimeout(delTimer);delTimer=setTimeout(()=>{delArm=null;render()},4000);return paint()}
      delArm=null;clearTimeout(delTimer);const snap={...t};delete snap.id;
      db.collection('tasks').doc(t.id).delete().then(()=>{log(t,'Deleted the task',{kind:'delete',prev:snap});status('deleted');go('')}).catch(e=>{console.warn(e);status("couldn't delete",1)})}}
});
document.addEventListener('change',e=>{
  const mf=e.target.closest('[data-mf]');
  if(mf){const k=mf.dataset.mf,v=k==='sees_private'?!!mf.value:mf.value;mf.blur();return saveMember(()=>members.update(mf.dataset.m,{[k]:v}),'saved')}
  const pf=e.target.closest('[data-pf]'),jf=e.target.closest('[data-jf]');
  if(pf&&page&&page.p){const a=ja(page.p);if(!a)return;const k=pf.dataset.pf,val=pf.value.trim();if((a[k]??'')===val)return;if(k==='name'&&!val)return;
    const p=jp(a.project),title=(p?p.name:'')+' · '+(k==='name'?val:a.name);
    const label={name:'Renamed the part',state:'Part is '+val,owner:'Follows up: '+(pn(val)||'nobody'),nextLabel:'Next: '+(val||'nothing'),nextDate:val?'Next date '+fmt(val):'Cleared next date',waitingOn:val?'Waiting on '+val:'Not waiting'}[k]||'Edited';
    return idUpd('idparts',a,{[k]:val},label,title).then(()=>{pf.blur();render()})}
  if(jf&&page&&page.j){const p=jp(page.j);if(!p)return;const k=jf.dataset.jf,val=jf.value.trim();if((p[k]??'')===val)return;if(k==='name'&&!val)return;
    return idUpd('idprojects',p,{[k]:val},{name:'Renamed the product',manufacturer:'Manufacturer: '+(val||'none'),contact:'Contact: '+(val||'none'),state:'Product is '+val}[k]||'Edited',k==='name'?val:p.name).then(()=>{jf.blur();render()})}
  const el=e.target.closest('[data-tf]');if(!el||!page||!page.t)return;const t=T.find(x=>x.id===page.t);if(!t)return;
  const k=el.dataset.tf,val=el.value.trim();if((t[k]??'')===val)return;
  if(k==='status')return setStatus(t,val).then(render);
  const label={maker:'Owner: '+(pn(val)||'nobody'),due:val?'Due '+fmt(val):'Cleared due date',link:val?'Added link':'Removed link',blockedBy:val?'Blocked: '+val:'Unblocked',handoff:'After approval: '+val,milestone:'Milestone: '+(val||'none'),vessel:'Moved to '+(vs(val).name||'project'),title:'Renamed',notes:val?'Edited notes':'Cleared notes'}[k]||'Edited';
  if(k==='link'&&val&&!safeUrl(val))return status('links need https',1);
  if(k==='title'&&!val)return;
  upd(t,{[k]:val},label).then(()=>{el.blur();render()});
});
document.addEventListener('keydown',e=>{
  if(!user||!user.role)return;
  if(e.target.id==='min'){if(e.key==='Enter'){const i=e.target,email=i.value.trim().toLowerCase();if(!i.checkValidity()||!email)return status('not an email',1);i.value='';i.blur();saveMember(()=>members.add({email,person:'',role:'viewer',sees_private:false}),'added')}
    return}
  if(e.target.id==='idaddin'){
    if(e.key==='Enter'){const k=e.target.dataset.k,val=e.target.value;e.target.value='';if(k==='project'){idAdding=null;addProject(val)}else addPart(e.target.dataset.p,val)}
    if(e.key==='Escape'){idAdding=null;render()}
    return}
  if(e.target.id==='thin'){
    if(e.key==='Enter'){const i=e.target,val=i.value,k=($('#thkind')||{}).value||'update',ps=$('#thpart'),part=ps?ps.value:i.dataset.part;i.value='';addThread(i.dataset.project,part,k,val)}
    if(e.key==='Escape')e.target.blur();
    return}
  if(e.target.id==='ltin'){
    if(e.key==='Enter'){const i=e.target,val=i.value;i.value='';addLinkedTask(i.dataset.part,val)}
    if(e.key==='Escape')e.target.blur();
    return}
  if(e.target.id==='addin'){
    if(e.key==='Enter'){const v=e.target.dataset.v,val=e.target.value;e.target.value='';addTask(v,val)}
    if(e.key==='Escape'){adding=null;render()}
    return}
  if(e.target.matches('textarea')){if(e.key==='Escape')e.target.blur();return}
  if(e.target.matches('input,select')){if(e.key==='Enter'&&e.target.matches('input'))e.target.blur();if(e.key==='Escape')e.target.blur();return}
  if(e.metaKey||e.ctrlKey||e.altKey)return;
  if(e.key==='Escape'){if(menuOpen){menuOpen=false;$('#menu').hidden=true;return}if(page){go(page.p||page.j?'id':'');return}}
  if(page)return;
  if(e.key==='ArrowDown'||e.key==='j'){e.preventDefault();cur=Math.min(order.length-1,cur+1);paint();scrollCur()}
  else if(e.key==='ArrowUp'||e.key==='k'){e.preventDefault();cur=Math.max(0,cur-1);paint();scrollCur()}
  else if(e.key==='Enter'&&order[cur]){go('t/'+order[cur])}
  else if(isQ(view)&&(e.key==='a'||e.key==='x')&&order[cur]){const t=T.find(x=>x.id===order[cur]);if(t&&canAct(t))(e.key==='a'?approve:sendBack)(t)}
});
document.addEventListener('paste',e=>{if(e.target.id!=='imptext')return;e.preventDefault();e.target.blur();runImport(e.clipboardData.getData('text'))});
function scrollCur(){const el=document.querySelector('.ln.cur');if(!el)return;const r=el.getBoundingClientRect();if(r.top<72||r.bottom>innerHeight-24)el.scrollIntoView({block:'center'})}
document.addEventListener('focusout',e=>{if(e.target.id==='idaddin'&&!e.target.value){setTimeout(()=>{if(document.activeElement?.id!=='idaddin'){idAdding=null;render()}},120)}
  if(e.target.id==='addin'&&!e.target.value){setTimeout(()=>{if(document.activeElement?.id!=='addin'){adding=null;render()}},120)}});

/* ---------- boot ---------- */
readHash();paint();
(async()=>{
  try{user=await whoami()}catch(e){status("couldn't reach vessels, reload to try again",1);return}
  booting=false;
  if(!user||!user.role){status('');document.body.classList.add('out');sea();if(/[?&]error/.test(location.search))history.replaceState(null,'',location.pathname);return paint()}
  me=user.person||null;document.body.classList.toggle('ro',user.role==='viewer');
  try{if(!localStorage.getItem('vessels.view')&&me&&!location.hash)view=me==='noah'||me==='jeffrey'?'q-'+me:['vik','virgil','zhe'].includes(me)?me:'all'}catch(_){}
  db=store;
  const sub=(name,fn)=>db.collection(name).onSnapshot(s=>{fn(s.docs.map(d=>({id:d.id,...d.data()})));status(loaded?'live':'loading');render()},()=>status("couldn't load "+name,1));
  sub('people',x=>{P=x.sort((a,b)=>a.name<b.name?-1:1)});
  sub('vessels',x=>{V=x});
  sub('tasks',x=>{T=x;loaded=1});
  sub('idprojects',x=>{JP=x});
  sub('idparts',x=>{JA=x});
  sub('idthread',x=>{JT=x});
  db.collection('log').orderBy('at','desc').limit(600).onSnapshot(s=>{L=s.docs.map(d=>({id:d.id,...d.data()}));if(page)render()},()=>{});
  if(user.role==='admin')members.list().then(x=>{M=x;render()}).catch(()=>{});
  live_();
})();
