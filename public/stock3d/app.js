// Interfaz
{
const $=i=>document.getElementById(i),h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number(n).toLocaleString(LOC()),PL=['baja','primera','atico'];
const lee=(k,d)=>{try{return JSON.parse(localStorage[k])??d}catch{return d}},graba=(k,v)=>{try{localStorage[k]=JSON.stringify(v)}catch{}};
let tab='casa',sel=null,vuelta=null,filtro='todos',busca='',fMov=null,fSug='',filLoc='',pega=null;
let mano=lee('bwMano',[]).filter(x=>typeof x==='string'),orden=lee('bwOrden','caja'),son=lee('bwSon',true);
let ped=lee('bwPedido',{}),modoE=lee('bwModo','inv'),inv=lee('bwInv',null),colaI=lee('bwCola',[]),falloI=false,segura=0,sA=null,sB=null,eco=null,desconocido=null,cam=null;
const locs=()=>E.locs,L=id=>E.locs[id].l,corto=id=>id.slice(2),uds=id=>DB.de(id).reduce((a,[,n])=>a+n,0);
const ESTN={Fixed:'fijo',Temporary:'temporal',Exceptional:'emergencia'};
const donde=id=>`${hab(L(id).room)} · ${t(PL[L(id).f])}`;
const cap=id=>DB.s.lug[id]?.cap||0,lleno=id=>cap(id)&&uds(id)>=cap(id);
const verif=id=>L(id).ver&&!DB.s.lug[id]?.ver;
const foto=p=>/^https:/.test(p.img||'')?`<span class="foto"><img src="${h(p.img)}" alt="" loading="lazy"></span>`:`<span class="foto" aria-hidden="true"><i class="pto" style="background:#${E.colorDe(p.id).getHexString()}"></i></span>`;
const nomP=p=>h(p.t)+(p.set&&!p.t.includes(p.set)?` - ${h(p.set)}`:'');
const plano=s=>String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
function encuentra(q,lista=DB.todos()){const ps=plano(q).trim().split(/\s+/).filter(Boolean);return lista.filter(p=>{const s=plano(p.t+' '+p.set);return ps.every(w=>s.includes(w))}).sort((a,b)=>(b.set===q.trim())-(a.set===q.trim()))}
let tt;function avisa(s){const o=$('toast');o.textContent=s;o.hidden=false;clearTimeout(tt);tt=setTimeout(()=>o.hidden=true,3200)}
const fallo=e=>e?.code==='nohay'?t('noHay',e.l):e?.code==='espera'?t('modoLento'):e?.code==='invalid_argument'?t('ePermiso'):e?.code==='NO_UNPLACED_STOCK'?t('eStock'):e?.code==='SHOP_BARCODE'?t('eTienda'):e?.msg||t('eGuardar');
async function haz(f,ok){try{await f();if(ok)avisa(ok);return true}catch(e){console.warn(e);avisa(fallo(e));return false}}

/* ---------- escena ---------- */
let pins=[];
function hacePins(){
  const sug=tab==='escanear'&&porCaja()&&mano.length?sugiere().map(x=>x[0]):[];
  const box=$('pins');box.textContent='';pins=[];const mete=(txt,n,c,id,fn)=>{const b=document.createElement('button');b.type='button';b.append(txt);const u=document.createElement('u');u.textContent=n;b.append(u);b.className=c;b.title=`${txt}: ${n}`;b.onclick=fn;box.append(b);pins.push({b,id,c})};
  if(E.st.prod)for(const[l,n]of DB.sitios(E.st.prod))mete(corto(l),num(n),'on',l,()=>abreLoc(l));
  else if(E.st.planta>=0)for(const id in locs()){if(L(id).f===E.st.planta){const n=uds(id);mete(corto(id),enInv()&&hecho(id)&&inv?.l!==id?num(n)+' ✓':num(n),id===E.st.loc||sug.includes(id)?'on':enInv()?hecho(id)?'lp ve':'cero':n?'':'cero',id,()=>toca(id))}}
  else if(sug.length)for(const id of sug)mete(corto(id),num(uds(id)),'on',id,()=>toca(id));
  else if(E.st.loc)mete(corto(E.st.loc),num(uds(E.st.loc)),'on',E.st.loc,()=>{});
  else{const g={};for(const id in locs()){const k=L(id).f+L(id).room;(g[k]=g[k]||[]).push(id)}for(const k in g){const n=g[k].reduce((a,i)=>a+uds(i),0),m=g[k].slice().sort((a,b)=>area(b)-area(a))[0];if(n)mete(hab(L(m).room),num(n),'lp f'+L(m).f,m,()=>{planta(L(m).f);if(tab==='escanear')return;filLoc=L(m).room;tab='casa';sel=null;pinta()})}}
  pins.sort((a,b)=>b.c.includes('on')-a.c.includes('on'));ponPins();
}
const area=id=>{const r=L(id).r;return(r[2]-r[0])*(r[3]-r[1])};
function ponPins(){const ya=[],W=$('escena').clientWidth;for(const q of pins){const v=E.st.planta<0||E.st.planta===L(q.id).f;let s;if(v)s=E.pantalla(E.pos(q.id));const ok=v&&s.ok;q.b.style.display=ok?'':'none';if(!ok)continue;
  q.w=q.w||q.b.offsetWidth||60;const j=!q.c.includes('on')&&ya.some(o=>Math.abs(o.x-s.x)<(o.w+q.w)/2+2&&Math.abs(o.y-s.y)<30);q.b.classList.toggle('mini',j);if(!j)ya.push({x:s.x,y:s.y,w:q.w});q.b.style.transform=`translate(${s.x}px,${s.y}px) translate(-50%,-50%)`}}
function planta(f,enc=true){E.st.planta=f;marca();E.aplicar();if(enc)E.encuadrar();hacePins()}
function marca(){[...$('plantas').children].forEach(b=>b.setAttribute('aria-pressed',+b.dataset.f===E.st.planta));$('corte').setAttribute('aria-pressed',E.st.corte)}
function corte(v){E.st.corte=v;marca();E.aplicar()}
$('plantas').onclick=e=>{const f=e.target.dataset.f;if(f===undefined)return;E.st.loc=null;if(+f>=0)corte(true);planta(+f);if(tab==='casa'){sel=null;filLoc='';pinta()}};
$('separar').oninput=e=>{E.separar(e.target.value/100);if(E.st.planta>=0){planta(-1,false);if(tab==='casa'&&!sel)pinta()}};$('separar').onchange=()=>E.encuadrar();
$('corte').onclick=()=>corte(!E.st.corte);
$('inicio').onclick=()=>{E.st.loc=E.st.prod=null;corte(true);E.separar(.5,true);planta(-1);E.cajas();if(tab==='casa'||tab==='productos'){sel=null;filLoc='';pinta()}};
function mira(id){E.st.loc=id;E.st.corte=true;E.st.planta=L(id).f;marca();E.aplicar();E.irA(id);hacePins()}
function abreLoc(id){vuelta=tab==='productos'&&sel?{tab,sel}:null;if(E.st.prod){E.st.prod=null;E.cajas()}tab='casa';sel=id;fSug='';E.st.planta=L(id).f;pinta();mira(id);$('cuerpo').scrollTop=0}
function abreProd(p){vuelta=tab==='casa'&&sel?{tab,sel}:null;tab='productos';sel=p;fMov=null;E.st.prod=p;E.st.loc=null;E.st.planta=-1;corte(true);marca();E.separar(.75,true);E.cajas();E.encuadrar();pinta();hacePins();$('cuerpo').scrollTop=0}
// al escanear, tocar un sitio de la casa equivale a leer su código
const toca=id=>enInv()&&inv?mira(inv.l):tab==='escanear'&&modoE!=='con'?codigo(id):abreLoc(id);
E.onPulsar(toca);E.onPintar(ponPins);E.contenido(DB.de);

/* ---------- vistas ---------- */
const V={
casa(){
  if(sel)return fichaLoc(sel);
  const ids=Object.keys(locs()).filter(i=>E.st.planta<0||L(i).f===E.st.planta),n=ids.reduce((a,i)=>a+uds(i),0),ps=new Set(ids.flatMap(i=>DB.de(i).map(x=>x[0])));
  let o=`<h2>${E.st.planta<0?t('enCasa'):t(PL[E.st.planta])}</h2>`;
  if(!n&&E.st.planta<0)o+=`<div class="nota"><h3 style="margin:0 0 6px">${t('vacioT')}</h3><p>${t('vacio')}</p><div class="acc"><button class="bt" data-a="escanear">${t('empezar')}</button><button class="sec" data-a="pegar">${t('pegar')}</button></div></div>`;
  else{
    o+=`<div class="tres"><div class="lad ro"><b>${num(n)}</b>${t('unidades')}</div><div class="lad am"><b>${num(ps.size)}</b>${t('distintos')}</div><div class="lad az"><b>${ids.filter(uds).length}</b>${t('usados',ids.length)}</div></div>`;
    const s=(f)=>ids.filter(f),su=a=>a.reduce((x,i)=>x+uds(i),0),ex=s(i=>L(i).est==='Exceptional'&&uds(i)),tm=s(i=>L(i).est==='Temporary'&&uds(i)),fu=s(lleno),ve=s(verif);
    const al=[[ex,'aExc',num(su(ex)),'Exceptional'],[tm,'aTmp',num(su(tm)),'Temporary'],[fu,'aFull',fu.length,'lleno'],[ve,'aVer',ve.length,'verif']].filter(a=>a[0].length);
    if(al.length&&!filLoc)o+=`<h3>${t('revisar')}</h3>`+al.map(([,k,c,f])=>`<button class="fila" data-fl="*${f}"><i class="pto ${f}" ${ESTN[f]?'':'style="background:var(--soft)"'}></i><span><b>${t(k,c)}</b><small>${t(k+'S')}</small></span><em>›</em></button>`).join('');
  }
  const pasa=i=>!filLoc||(filLoc[0]==='*'?({lleno,verif}[filLoc.slice(1)]?.(i)??(L(i).est===filLoc.slice(1)&&uds(i)>0)):L(i).room===filLoc);
  if(filLoc)o+=`<button class="volver" style="margin-top:8px" data-fl="">${t('volver')}</button>`;
  for(const f of[0,1,2]){const g={};ids.filter(i=>L(i).f===f&&pasa(i)).forEach(i=>(g[L(i).room]=g[L(i).room]||[]).push(i));
    for(const r in g)o+=`<h3>${hab(r)} <span class="pl f${f}">${t(PL[f])}</span></h3>`+g[r].map(filaLoc).join('')}
  $('cuerpo').innerHTML=o;
},
productos(){
  if(sel)return sel==='+'?nuevoProd():fichaProd(sel);
  $('cuerpo').innerHTML=`<h2>${t('productos')}</h2><input type="search" id="bp" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" value="${h(busca)}" autocomplete="off"><div class="chips">${[['todos','pTodos'],['casa','pLista'],['dif','pDif'],...(sinIds().length?[['sin','pSin']]:[])].map(([k,n])=>`<button data-f="${k}" aria-pressed="${filtro===k}">${t(n)}</button>`).join('')}</div><div id="lp"></div>`;
  listaP();$('bp').oninput=e=>{busca=e.target.value;listaP()};
},
escanear(){
  const mv=modoE==='mov',pc=porCaja(),caja=(id,tit,k)=>id?`<div class="sitio"><span><small>${tit}</small><b>${id}</b><small>${donde(id)}</small></span><button class="sec" data-q="${k}">${t('cambiar')}</button></div>`:`<div class="sitio falta"><span><small>${tit}</small><b>${t('faltaS')}</b></span></div>`;
  $('cuerpo').innerHTML=`<h2>${t('escanear')}</h2><p class="s">${t(modoE==='inv'?'sInv':pc?modoE==='sac'?'sSacar':'sCaja':'sEsc')}</p><div class="modos">${['inv','gua','sac','mov','con'].map(k=>`<button class="lad ${{inv:'ne',gua:'ve',sac:'ro',mov:'am',con:'az'}[k]}" data-m="${k}" aria-pressed="${modoE===k}">${t(k)}</button>`).join('')}</div>
  ${modoE==='gua'||modoE==='sac'?`<div class="orden">${[['caja','oCaja'],['sitio','oSitio']].map(([k,n])=>`<button type="button" data-or="${k}" aria-pressed="${orden===k}">${t(n)}</button>`).join('')}</div>`:''}
  ${modoE==='inv'?conteo():pc?bandeja():modoE==='con'?'':caja(sA,mv?t('origen'):t('sitio'),'A')+(mv?caja(sB,t('destino'),'B'):'')}
  <form id="fcod"><label class="l" for="cod">${t('codP')}<input type="text" id="cod" autocomplete="off" autocapitalize="characters" enterkeyhint="done" spellcheck="false"></label></form>
  <div class="eco${eco?.mal?' mal':''}" role="status">${eco&&!(enInv()&&inv?.al&&eco.s===t('faltan',inv.l))?h(eco.s):''}</div>
  ${desconocido?`<div class="nota"><b>${t('nuevoC',h(desconocido))}</b><p>${t('nuevoCS')}</p><input type="search" id="bv" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" autocomplete="off"><div class="sug" id="sv"></div></div>`:''}
  <div class="acc">${navigator.mediaDevices?.getUserMedia?`<button class="sec" id="bcam" type="button">${t(cam?'camOff':'camara')}</button>`:''}<button class="sec" type="button" data-son="1" aria-pressed="${son}">${t(son?'sonSi':'sonNo')}</button></div><div id="vcam"></div>`;
  $('fcod').onsubmit=e=>{e.preventDefault();const v=$('cod').value;$('cod').value='';codigo(v)};
  if($('bcam'))$('bcam').onclick=()=>cam?camCierra():camAbre();if(cam)$('vcam').append(cam.v),cam.v.play();
  if(desconocido){$('bv').oninput=e=>$('sv').innerHTML=e.target.value.trim()?encuentra(e.target.value).slice(0,12).map(p=>filaP(p,'data-vi')).join(''):'';$('bv').focus()}else if(!cam&&!TACTIL)$('cod').focus({preventScroll:true});
},
pedidos(){
  const ls=Object.keys(ped);let o=`<h2>${t('pedT')}</h2><p class="s">${t('pedS')}</p><input type="search" id="bo" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" autocomplete="off"><div class="sug" id="so"></div>`;
  const V3=DB.s.mov.filter(m=>m.tp==='ido'&&Date.now()-m.at<3*864e5&&locs()[m.a]);
  if(V3.length)o+=`<h3>${t('salio')}</h3><p class="s">${t('salioS')}</p>`+V3.map(m=>{const q=DB.prod(m.p);return`<div class="lin">${foto(q)}<button type="button" data-l="${m.a}"><b>${m.a} · ${hab(L(m.a).room)}</b><small>${nomP(q)}</small></button><em style="font-style:normal;font-weight:700">${num(m.n)}</em></div>`}).join('');
  if(!ls.length)o+=`<div class="nota">${t('pedV')}</div>`;
  else{
    o+=ls.map(p=>{const q=DB.prod(p),f=ped[p].n-(ped[p].ya||0)-DB.total(p);return`<div class="lin">${foto(q)}<button type="button" data-p="${h(p)}"><b>${nomP(q)}</b>${f>0?`<small class="mal2">${t('falta',f)}</small>`:''}</button>${paso(ped[p].n,'o',p)}</div>`}).join('');
    const R=ruta();o+=R.length||hechos.length?`<h3>${t('ruta')}</h3>`:'';let f=-1;
    for(const r of R){if(L(r.l).f!==f){f=L(r.l).f;o+=`<p style="margin:16px 0 0"><span class="pl f${f}" style="margin:0">${t(PL[f])}</span></p>`}o+=`<div class="pic"><button type="button" data-rec="${r.l}|${h(r.p)}|${r.n}" aria-label="${t('recogido')}">✓</button><button type="button" data-l="${r.l}" style="all:unset;cursor:pointer"><b>${r.l} · ${hab(L(r.l).room)}</b><small>${nomP(DB.prod(r.p))}</small></button><em>${r.n}</em></div>`}
    o+=hechos.map(r=>`<div class="pic ya"><button type="button" disabled aria-label="${t('recogido')}">✓</button><span><b>${r.l}</b><small>${nomP(DB.prod(r.p))}</small></span><em>${r.n}</em></div>`).join('')+`<div class="acc"><button class="sec" data-a="vaciar">${t('vaciar')}</button></div>`;
  }
  $('cuerpo').innerHTML=o;$('bo').oninput=e=>$('so').innerHTML=e.target.value.trim()?encuentra(e.target.value).slice(0,12).map(p=>filaP(p,'data-pe')).join(''):'';
},
historial(){
  if(pega!==null)return importar();
  const M=DB.s.mov;$('cuerpo').innerHTML=`<h2>${t('historial')}</h2><div class="acc"><button class="sec" data-a="pegar">${t('pegar')}</button>${desc?`<button class="sec" data-a="csv">${t('exportar')}</button>`:''}<button class="sec" data-a="copiar">${t('copiar')}</button></div>`+
  (M.length?M.map(m=>{const p=DB.prod(String(m.p)),v=m.tp==='recuento'?`${m.a}: ${m.an} → ${m.n}`:[m.a,m.b].filter(Boolean).join(' → '),d=new Date(m.at);
    return`<div class="lin"${m.x?' style="opacity:.55"':''}>${foto(p)}<span><b>${TX[m.tp]?t(m.tp):''}${m.tp==='recuento'?'':' '+num(m.n)} · ${nomP(p)}</b><small>${h(v)}</small><small>${isNaN(d)?'':d.toLocaleString(LOC(),{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}${m.tp==='ido'?'':` · ${h(m.un||t('alguien'))}`}</small></span>${m.x?`<small>${t('deshecho')}</small>`:m.tp==='ido'?'':`<button class="sec" data-un="${h(m.id)}">${t('deshacer')}</button>`}</div>`}).join(''):`<div class="nota">${t('hisV')}</div>`);
}};
const filaLoc=i=>{const n=uds(i),c=cap(i);return`<button class="fila" data-l="${i}"><i class="pto ${L(i).est}"></i><span><b>${i}</b><small>${tipo(L(i).tipo)} · ${t(ESTN[L(i).est])}${verif(i)?' · ?':''}</small></span><em${lleno(i)?' class="mal2"':''}>${n?num(n)+(c?' / '+num(c):''):`<span class="s" style="font-weight:400">${t('vacioS')}</span>`}</em></button>`};
const filaP=(p,at='data-p')=>{const n=DB.total(p.id);return`<button type="button" class="fila" ${at}="${h(p.id)}">${foto(p)}<span><b>${nomP(p)}</b><small>${p.e?p.e.toLocaleString(LOC(),{style:'currency',currency:'EUR'}):''}</small></span><em>${n?num(n)+' '+t('ud'):''}</em></button>`};
const paso=(n,k,id)=>`<span class="paso"><button type="button" data-s="-1" data-k="${k}" data-id="${h(id)}" aria-label="−1">−</button><input type="number" min="0" inputmode="numeric" value="${n}" data-k="${k}" data-id="${h(id)}" aria-label="${t('unidades')}"><button type="button" data-s="1" data-k="${k}" data-id="${h(id)}" aria-label="+1">+</button></span>`;
const sinIds=()=>[...new Set([...DB.s.q.values()].flatMap(m=>[...m.keys()]))].filter(DB.sinId);
function listaP(){
  let o='';const q=busca.trim(),T=DB.todos();
  const pon=(L,max=80)=>L.slice(0,max).map(p=>filaP(p)).join('')+(L.length>max?`<p class="s" style="margin-top:12px">${t('mas',num(L.length-max))}</p>`:'');
  const F=l=>q?encuentra(q,l):l;
  if(filtro==='sin')o=`<p class="s">${t('sSin')}</p>`+pon(sinIds().map(DB.prod));
  else if(filtro==='dif'){
    const a=F(T.filter(p=>p.d&&!DB.total(p.id))),b=F(T.filter(p=>p.d===0&&DB.total(p.id)));
    o=`<p class="s">${t('fechaT',new Date(DB.fecha||Date.now()).toLocaleDateString(LOC(),{day:'numeric',month:'long',year:'numeric'}))}</p><h3>${t('difA')} (${b.length})</h3>${pon(b,30)}<h3>${t('difT')} (${a.length})</h3>${pon(a,40)}`;
  }else{const l=F(filtro==='casa'?T.filter(p=>DB.total(p.id)):T);o=l.length?pon(l):`<div class="nota">${t('nada')}</div>`}
  $('lp').innerHTML=o+`<div class="acc"><button class="sec" data-a="nuevo">${t('nuevoP')}</button></div>`;
}
const atras=()=>`<button class="volver" data-a="volver">${t('volver')}</button>`;
function fichaLoc(id){
  const l=L(id),c=DB.de(id).sort((a,b)=>b[1]-a[1]),a=DB.s.lug[id]||{};
  $('cuerpo').innerHTML=atras()+`<h2>${id}</h2><p class="s"><i class="pto ${l.est}" style="display:inline-block;vertical-align:-2px;margin-right:6px"></i>${t(ESTN[l.est])} · ${tipo(l.tipo)} · ${donde(id)}</p>${a.nota?`<p>${h(a.nota)}</p>`:''}
  <p class="big">${num(uds(id))} <small>${a.cap?'/ '+num(a.cap)+' ':''}${t('unidades')}</small></p>
  ${c.map(([p,n])=>{const q=DB.prod(p);return`<div class="lin">${foto(q)}<button type="button" data-p="${h(p)}"><b>${nomP(q)}</b></button>${paso(n,'l',id+'~'+p)}</div>`}).join('')||`<div class="nota">${t('vacioS')}</div>`}
  <label class="l" for="ba">${t('anadir')}<input type="search" id="ba" placeholder="${t('buscaP')}" autocomplete="off" value="${h(fSug)}"></label><div class="sug" id="sa"></div>
  <details style="margin-top:22px"><summary style="min-height:44px;font-weight:600;cursor:pointer">${t('ajustes')}</summary><form id="fl"><label class="l">${t('maximo')}<input type="number" min="0" id="lcap" value="${a.cap||''}"></label><label class="l">${t('nota')}<input type="text" id="lnota" maxlength="200" value="${h(a.nota)}"></label>${l.ver?`<label class="chk"><input type="checkbox" id="lver" ${a.ver?'checked':''}>${t('comprobado')}</label>`:''}<div class="acc"><button class="bt">${t('guardar')}</button></div></form></details>`;
  const su=()=>$('sa').innerHTML=fSug.trim()?encuentra(fSug).slice(0,12).map(p=>filaP(p,'data-ad')).join('')||`<p class="s" style="margin:12px 0">${t('nada')}</p>`:'';su();
  $('ba').oninput=e=>{fSug=e.target.value;su()};
  $('fl').onsubmit=e=>{e.preventDefault();const v={cap:Math.max(0,Math.floor(+$('lcap').value||0)),nota:$('lnota').value.trim(),ver:l.ver?$('lver').checked:false};document.activeElement?.blur();haz(()=>DB.lugar(id,v),t('listo'))};
}
const enTool=(p,n)=>{const s=DB.enStock(p),d=s-n;return t('enTool',num(s))+(d>0?' · '+t('sinSitio',num(d)):d<0?` · <span class="mal2">${t('deMas',num(-d))}</span>`:'')};
function fichaProd(p){
  const q=DB.prod(p),s=DB.sitios(p).sort((a,b)=>b[1]-a[1]),n=DB.total(p),cs=Object.keys(DB.s.ean).filter(c=>DB.s.ean[c]===p),op=x=>[0,1,2].map(f=>`<optgroup label="${t(PL[f])}">${Object.keys(locs()).filter(i=>L(i).f===f&&i!==x).map(i=>`<option value="${i}">${i} · ${hab(L(i).room)}</option>`).join('')}</optgroup>`).join('');
  $('cuerpo').innerHTML=atras()+`<div style="display:flex;gap:14px;align-items:start">${foto(q)}<h2>${nomP(q)}</h2></div><p class="big">${num(n)} <small>${t('conSitio')}</small></p>
  ${DB.sinId(p)?'':`<p class="s">${enTool(p,n)}</p>`}
  ${q.e?`<p class="s">${q.e.toLocaleString(LOC(),{style:'currency',currency:'EUR'})}${/^https:/.test(q.url||'')?` · <a href="${h(q.url)}" target="_blank" rel="noopener">${t('verT')}</a>`:''}</p>`:''}
  ${DB.sinId(p)?`<div class="nota"><label class="l" for="bi" style="margin-top:0">${t('cualEs')}<input type="search" id="bi" placeholder="${t('buscaP')}" autocomplete="off"></label><div class="sug" id="si"></div></div>`:''}
  <h3>${t('donde')}</h3>${s.map(([l,k])=>`<div class="lin" style="grid-template-columns:14px minmax(0,1fr) auto auto"><i class="pto ${L(l).est}"></i><button type="button" data-l="${l}"><b>${l}</b><small>${donde(l)}</small></button><em style="font-style:normal;font-weight:700">${num(k)}</em><button class="sec" data-mv="${l}" aria-expanded="${fMov===l}">${t('mover')}</button></div>${fMov===l?`<form class="nota" id="fm"><label class="l">${t('cuantos')}<input type="number" id="mn" min="1" max="${k}" value="${k}" required></label><label class="l">${t('aDonde')}<select id="md">${op(l)}</select></label><button class="bt">${t('mover')}</button></form>`:''}`).join('')||`<p class="s">${t('noEsta')}</p>`}
  <label class="l">${t('guardarEn')}<select id="gn"><option value=""></option>${op()}</select></label>
  <div class="acc"><button class="bt" data-pe="${h(p)}">${t('aPed')}</button></div>
  ${cs.length?`<h3>${t('codigos')}</h3>${cs.map(c=>`<p style="margin:0">${h(c)} <button class="volver" style="margin:0 0 0 10px" data-de="${h(c)}">${t('quitar')}</button></p>`).join('')}`:''}`;
  if($('bi'))$('bi').oninput=e=>$('si').innerHTML=e.target.value.trim()?encuentra(e.target.value).slice(0,12).map(p=>filaP(p,'data-ide')).join('')||`<p class="s" style="margin:12px 0">${t('nada')}</p>`:'';
  $('gn').onchange=e=>{const l=e.target.value;if(l)haz(()=>DB.opera('entrada',p,null,l,1),t('okG',q.set||q.t,l))};
  if($('fm'))$('fm').onsubmit=e=>{e.preventDefault();const k=Math.floor(+$('mn').value),d=$('md').value,o=fMov;if(k<1)return;fMov=null;document.activeElement?.blur();haz(()=>DB.opera('traslado',p,o,d,k),t('okM',q.set||q.t,o,d))};
}
function nuevoProd(){
  $('cuerpo').innerHTML=atras()+`<h2>${t('nuevoP')}</h2><form id="fn"><label class="l">${t('nombre')}<input type="text" id="nn" required maxlength="120" value="${h(/^\d+$/.test(busca.trim())?'':busca)}"></label><label class="l">${t('numset')}<input type="text" id="ns" required maxlength="20" value="${h(/^\d+$/.test(busca.trim())?busca.trim():'')}"></label><p class="s">${t('sinStock')}</p><button class="bt">${t('guardar')}</button></form>`;
  $('fn').onsubmit=e=>{e.preventDefault();let k;const v={t:$('nn').value.trim(),set:$('ns').value.trim()};if(!v.t)return;document.activeElement?.blur();haz(async()=>{k=await DB.crea(v)},t('listo')).then(ok=>ok&&abreProd(k))};
}

/* ---------- escáner ---------- */
// un lector configurado en QWERTY escribe esto en un teclado belga AZERTY
const BE={'&':1,'é':2,'"':3,"'":4,'(':5,'§':6,'è':7,'!':8,'ç':9,'à':0,')':'-','°':'_','?':'M',',':'M',Q:'A',A:'Q',Z:'W',W:'Z'};
const azerty=s=>[...s].map(c=>BE[c.toLowerCase()]??BE[c.toUpperCase()]??c).join('').toUpperCase();
function resuelve(c){
  for(const s of[c.trim().toUpperCase(),azerty(c.trim())]){
    if(locs()[s])return{l:s};if(DB.s.ean[s])return{p:DB.s.ean[s]};
    if(DB.s.sku[s])return{p:DB.s.sku[s]};
    // un set puede estar nuevo y usado: primero el que hay en stock, después el nuevo
    const x=DB.todos().filter(p=>p.set.toUpperCase()===s);if(x.length)return{p:(x.find(p=>DB.enStock(p.id))||x.find(p=>!p.t.endsWith(')'))||x[0]).id}
  }
  const s=azerty(c.trim()).replace(/^0(?=\d{12}$)/,'');if(DB.s.ean[s])return{p:DB.s.ean[s]};return{no:/^\d{8,14}$/.test(s)?s:c.trim().toUpperCase()};
}
// tarjetas de mando impresas
const MANDO={'CMD-IN':'gua','CMD-OUT':'sac','CMD-MOVE':'mov','CMD-FIND':'con','CMD-UNDO':'des','CMD-COUNT':'inv','CMD-DONE':'fin'};
/* ---------- inventario ----------
   sitio, cajas, sitio siguiente… Leer otro sitio cierra el anterior; lo contado sustituye a lo que había */
const enInv=()=>tab==='escanear'&&modoE==='inv',hecho=l=>(DB.s.lug[l]?.inv||0)>(DB.s.aj.inventario?.desde||0)||colaI.some(c=>c.l===l);
const grabaI=()=>{graba('bwInv',inv);graba('bwCola',colaI)},sumaI=()=>inv.it.reduce((a,x)=>a+x[1],0);
function proximo(l){const o=Object.keys(locs()),i=o.indexOf(l);return[...o.slice(i+1),...o.slice(0,Math.max(i,0))].find(x=>!hecho(x)&&x!==l)}
const faltaI=()=>DB.de(inv.l).filter(([p])=>!inv.it.some(x=>DB.alias(x[0])===p));
function conteo(){
  const T=Object.keys(locs()),k=T.filter(hecho).length,sg=proximo(inv?.l||ultL);
  let o=colaI.length&&falloI?`<div class="eco mal">${t('porGuardar',colaI.length)} <button type="button" class="sec" data-in="reint" style="margin-left:8px">${t('reintenta')}</button></div>`:'';
  if(!inv){
    o+=sg?`<div class="sitio falta"><span><small>${t('siguiente')}</small><b>${sg}</b><small>${donde(sg)}</small></span><button class="sec" type="button" data-sl="${sg}">${t('empezarI')}</button></div>`:`<div class="eco">${t('completo')}</div>`;
  }else if(inv.al){
    o+=`<div class="eco mal"><b>${t('faltan',inv.l)}</b>${faltaI().map(([p,n])=>`<div style="font-weight:400;margin-top:4px">${num(n)} × ${nomP(DB.prod(p))}</div>`).join('')}<p style="font-weight:400;margin:8px 0 10px">${t('faltanS')}</p><button type="button" class="bt" data-in="si">${t('guardaC')}</button> <button type="button" class="sec" data-in="no" style="margin-left:6px">${t('sigueC')}</button></div>`;
  }else{
    const v=new Map(DB.de(inv.l));
    o+=`<div class="bandeja"><small>${t('contando')} · ${donde(inv.l)}</small><div class="cab"><b>${inv.l}</b><em>${num(sumaI())}</em></div>${inv.it.slice().reverse().map(([p,n])=>{const a=v.get(DB.alias(p));return`<div class="lin">${foto(DB.prod(p))}<span><b>${nomP(DB.prod(p))}</b>${a!==undefined&&a!==n?`<small>${t('habia',num(a))}</small>`:''}</span>${paso(n,'c',p)}</div>`}).join('')}<p class="s" style="margin:8px 0">${t('varias')}</p></div>
    <div class="acc"><button class="bt" type="button" data-in="fin">${t(inv.it.length?'fin':'esVacio')}</button></div>${sg?`<p class="s">${t('siguiente')}: <b>${sg}</b> · ${donde(sg)}</p>`:''}`;
  }
  return o+`<div class="prog"><i><u style="width:${k/T.length*100}%"></u></i><small>${t('contados',k,T.length)}</small></div>${k&&!inv?`<button type="button" class="volver" style="margin:0" data-in="ronda">${t(Date.now()-segura<5000?'seguro':'nuevaR')}</button>`:''}`;
}
let ultL='';function abreI(l){inv={l,it:[],ult:null,base:0};grabaI();eco=null;suena('sitio');if(tab==='escanear')V.escanear();mira(l)}
function cierraI(sig,seguro){ // sig: sitio que se acaba de leer
  if(!seguro&&faltaI().length){inv.al=true;inv.sig=sig||null;grabaI();return di(t('faltan',inv.l),1)}
  const l=ultL=inv.l,n=sumaI();colaI=[...colaI.filter(c=>c.l!==l),{l,it:inv.it}];sig=sig||inv.sig;inv=null;grabaI();envia();
  if(sig)abreI(sig);else{E.st.loc=null;E.aplicar()}
  eco={s:t('okC',l,num(n))};suena('sitio');if(tab==='escanear')V.escanear();hacePins();
}
// los sitios contados se guardan en segundo plano; si falla la red, esperan en este aparato
let enviando=false;async function envia(){
  if(enviando)return;enviando=true;falloI=false;
  while(colaI.length){const c=colaI[0];try{if(DB.modo==='local')throw{code:'local'};await DB.cuenta(c.l,c.it)}catch(e){console.warn(e);falloI=true;break}colaI=colaI.filter(x=>x!==c);grabaI()}
  enviando=false;if(falloI){suena('mal');setTimeout(envia,20000)}refresca();
}
function cajaI(p){
  if(!inv)return di(t('primeroS'),1);if(inv.al)return di(t('decide'),1);
  const i=inv.it.findIndex(x=>x[0]===p),n=i<0?0:inv.it[i][1];if(i>=0)inv.it.splice(i,1);
  inv.it.push([p,n+1]);inv.ult=p;inv.base=n;grabaI();eco=null;suena(DB.sinId(p)?'nuevo':'ok');if(tab==='escanear')V.escanear();
}
function cantidadI(k){ // la última caja leída vale por k
  if(!inv?.ult||inv.al)return di(t(inv?.al?'decide':'sinCaja'),1);const x=inv.it.find(x=>x[0]===inv.ult);if(!x)return di(t('sinCaja'),1);
  x[1]=inv.base+k;grabaI();suena('ok');eco={s:`${DB.prod(x[0]).t} × ${x[1]}`};if(tab==='escanear')V.escanear();
}
/* orden «caja, luego sitio»: las cajas leídas esperan en la mano hasta saber dónde van */
const TACTIL=matchMedia('(pointer:coarse)').matches,porCaja=()=>orden==='caja'&&(modoE==='gua'||modoE==='sac'),grabaM=()=>graba('bwMano',mano);
const cuenta=a=>[...a.reduce((m,p)=>m.set(p,(m.get(p)||0)+1),new Map())];
function sugiere(){ // guardar: donde ya hay iguales y, si faltan, huecos fijos vacíos. sacar: donde está
  const ps=[...new Set(mano)],P=modoE==='sac'?{Exceptional:0,Temporary:1,Fixed:2}:{Fixed:0,Temporary:1,Exceptional:9},m=new Map();
  for(const p of ps)for(const[l,n]of DB.sitios(p))m.set(l,(m.get(l)||0)+n);
  let a=[...m].filter(([l])=>modoE==='sac'||(P[L(l).est]<9&&!lleno(l))).sort((x,y)=>P[L(x[0]).est]-P[L(y[0]).est]||y[1]-x[1]).slice(0,3);
  if(modoE==='gua')for(const l in locs()){if(a.length>2)break;if(L(l).est==='Fixed'&&!uds(l)&&!lleno(l))a.push([l,0])}
  return a;
}
function bandeja(){
  if(!mano.length)return`<div class="sitio falta"><span><small>${t('mano')}</small><b>${t('manoV')}</b></span></div>`;
  const s=sugiere();return`<div class="bandeja"><small>${t('mano')} · ${num(mano.length)} ${t('ud')}</small>${cuenta(mano).reverse().map(([p,n])=>`<div class="lin">${foto(DB.prod(p))}<b>${nomP(DB.prod(p))}${n>1?` × ${n}`:''}</b><button class="sec" type="button" data-qm="${h(p)}">${t('quitar')}</button></div>`).join('')}</div>
  ${s.length?`<p style="margin:14px 0 8px;font-weight:700">${t(modoE==='sac'?'sugS':'sugG')}</p><div class="sugs">${s.map(([l,n])=>`<button type="button" class="lad f${L(l).f}" data-sl="${l}"><b>${l}</b><small>${hab(L(l).room)} · ${n?modoE==='sac'?num(n)+' '+t('ud'):t('yaHay',num(n)):t('libre')}</small></button>`).join('')}</div>`:''}`;
}
async function suelta(l){
  if(!mano.length){mira(l);return di(t('manoP'),1)}
  const lote=cuenta(mano),n=mano.length,sac=modoE==='sac';mano=[];grabaM();let i=0;
  try{for(;i<lote.length;i++)await DB.opera(sac?'salida':'entrada',lote[i][0],sac?l:null,sac?null:l,lote[i][1])}
  catch(e){mano=[...lote.slice(i).flatMap(([p,k])=>Array(k).fill(p)),...mano];grabaM();mira(l);return di(fallo(e),1)}
  if(tab==='escanear')mira(l);di(lote.length===1?t(sac?'okS':'okG',DB.prod(lote[0][0]).t,l).replace('1',n):t(sac?'okLS':'okLG',n,l));
}
// sonidos: se trabaja mirando el libro, no la pantalla
let au;function suena(k){if(!son)return;try{au=au||new AudioContext();au.resume();const T=au.currentTime;({ok:[[1050,0,.09]],nuevo:[[1050,0,.07],[1400,.1,.07]],sitio:[[660,0,.08],[990,.09,.12]],mal:[[210,0,.18],[170,.22,.26]]}[k]).forEach(([f,a,d])=>{const o=au.createOscillator(),g=au.createGain();o.type=k==='mal'?'square':'sine';o.frequency.value=f;g.gain.setValueAtTime(k==='mal'?.09:.2,T+a);g.gain.exponentialRampToValueAtTime(.001,T+a+d);o.connect(g).connect(au.destination);o.start(T+a);o.stop(T+a+d)})}catch{}}
const di=(s,mal,sn)=>{suena(mal?'mal':sn||'sitio');eco={s,mal};if(tab==='escanear')V.escanear()};
async function codigo(c){
  if(!c.trim())return;const m=MANDO[c.trim().toUpperCase()]||MANDO[azerty(c.trim())];desconocido=null;
  if(enInv()){
    const x=/^(?:CMD-X)?(\d{1,2})$/.exec(MANDO[c]?'':c.trim().toUpperCase())||/^CMD-X(\d{1,2})$/.exec(azerty(c.trim()));if(x&&+x[1])return cantidadI(+x[1]);
    if(m==='des'&&inv){if(inv.al){inv.al=false;inv.sig=null}else if(inv.ult){const i=inv.it.findIndex(y=>y[0]===inv.ult);if(i>=0){if(inv.base)inv.it[i][1]=inv.base;else inv.it.splice(i,1)}inv.ult=null}grabaI();return di(t('deshecho'))}
  }
  if(m==='fin')return inv?cierraI(null,inv.al):di(t('primeroS'),1);
  if(m==='des'&&!enInv()&&mano.length){const p=mano.pop();grabaM();di(`${t('deshecho')}: ${DB.prod(p).t}`);return hacePins()}
  if(m==='des'){const u=DB.s.mov.find(o=>!o.x&&o.u===DB.yo);if(!u)return di(t('hisV'),1);try{await DB.deshace(u);di(`${t('deshecho')}: ${DB.prod(u.p).t}`)}catch(e){di(fallo(e),1)}return}
  if(m){modoE=m;graba('bwModo',m);eco=null;sB=null;suena('ok');V.escanear();return hacePins()}
  const r=resuelve(c);
  if(r.l){
    if(modoE==='inv'){if(!inv)return abreI(r.l);if(inv.al)return di(t('decide'),1);return cierraI(r.l===inv.l?null:r.l)}
    if(modoE==='con')return abreLoc(r.l);if(porCaja())return suelta(r.l);suena('sitio');
    if(modoE==='mov'&&sA&&!sB){if(r.l===sA)return di(t('mismo'),1);sB=r.l}else{sA=r.l;if(modoE==='mov')sB=null}
    eco=null;mira(r.l);return V.escanear();
  }
  if(r.no&&modoE==='inv')return/^\d{8,14}$/.test(r.no)?cajaI('e'+r.no):di(t('nada'),1);
  if(r.no){if(!/^[\w-]{3,40}$/.test(r.no))return di(t('nada'),1);desconocido=r.no;eco=null;suena('mal');return V.escanear()}
  await conProd(r.p);
}
async function conProd(p){
  const q=DB.prod(p),n=q.set||q.t;if(modoE==='inv')return cajaI(p);if(modoE==='con')return abreProd(p);
  if(porCaja()&&modoE==='sac'&&!mano.length){const s=DB.sitios(p);if(s.length===1)try{const l=s[0][0];await DB.opera('salida',p,l,null,1);return di(t('okS',q.t,l))}catch(e){return di(fallo(e),1)}}
  if(porCaja()){const ini=!mano.length;mano.push(p);grabaM();eco=null;suena('ok');if(ini){E.st.loc=null;E.st.planta=-1;marca();E.aplicar();E.encuadrar()}if(tab==='escanear')V.escanear();return hacePins()}
  if(!sA||(modoE==='mov'&&!sB))return di(t('primeroS'),1);const a=sA,b=sB;
  try{if(modoE==='gua'){await DB.opera('entrada',p,null,a,1);di(t('okG',q.t,a))}else if(modoE==='sac'){await DB.opera('salida',p,a,null,1);di(t('okS',q.t,a))}else{await DB.opera('traslado',p,a,b,1);di(t('okM',q.t,a,b))}}catch(e){di(fallo(e),1)}
}
// el lector escribe como un teclado: vale desde cualquier pantalla
let buf='',ult=0;addEventListener('keydown',e=>{
  if(/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)||e.ctrlKey||e.metaKey||e.altKey)return;const n=performance.now();if(n-ult>120)buf='';ult=n;
  if(e.key==='Enter'){if(buf.length>4){e.preventDefault();const c=buf;buf='';if(tab!=='escanear')ir('escanear');codigo(c)}}else if(e.key.length===1)buf+=e.key});
function camCierra(){if(!cam)return;clearInterval(cam.i);cam.z?.reset();cam.s.getTracks().forEach(x=>x.stop());cam=null;if(tab==='escanear')V.escanear()}
async function camAbre(){
  let s;try{s=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})}catch{return di(t('camNo'),1)}
  const v=document.createElement('video');v.muted=v.playsInline=true;v.srcObject=s;cam={v,s};V.escanear();let u='',cu=0;
  const visto=c=>{const n=Date.now();if(c===u&&n-cu<2500)return;u=c;cu=n;navigator.vibrate?.(40);codigo(c)};
  if('BarcodeDetector'in window){const d=new BarcodeDetector();cam.i=setInterval(async()=>{try{const r=await d.detect(v);if(r[0])visto(r[0].rawValue)}catch{}},220)}
  else{try{if(!window.ZXing)await new Promise((ok,no)=>{const x=document.createElement('script');x.src='vendor/zxing.min.js';x.onload=ok;x.onerror=no;document.head.append(x)});if(!cam)return;cam.z=new ZXing.BrowserMultiFormatReader();cam.z.decodeFromStream(s,v,r=>r&&visto(r.getText()))}catch{camCierra();di(t('camNo'),1)}}
}

/* ---------- pedidos ---------- */
let hechos=lee('bwHechos',[]);
function ruta(){ // primero se vacían emergencia y temporal; después, por planta y habitación
  const P={Exceptional:0,Temporary:1,Fixed:2},R=[];
  for(const p in ped){let q=ped[p].n-(ped[p].ya||0);for(const[l,n]of DB.sitios(p).sort((a,b)=>P[L(a[0]).est]-P[L(b[0]).est]||a[1]-b[1])){if(q<=0)break;const k=Math.min(n,q);R.push({l,p,n:k});q-=k}}
  const or=Object.keys(locs());return R.sort((a,b)=>or.indexOf(a.l)-or.indexOf(b.l));
}
const grabaP=()=>{graba('bwPedido',ped);graba('bwHechos',hechos)};
const aPed=p=>{ped[p]={...ped[p],n:(ped[p]?.n||0)+1};grabaP()};

/* ---------- lista pegada y exportación ---------- */
function importar(){
  $('cuerpo').innerHTML=atras()+`<h2>${t('pegar')}</h2><p class="s">${t('impS')}</p><textarea id="tx" placeholder="${h(Object.keys(locs())[0])}; 10316; 2" aria-label="${t('pegar')}">${h(pega)}</textarea><div class="acc"><button class="bt" id="ir1">${t('impR')}</button></div><div id="ires"></div>`;
  $('tx').oninput=e=>pega=e.target.value;
  $('ir1').onclick=()=>{
    const ok=new Map(),mal=[];pega.split(/\r?\n/).forEach((x,i)=>{if(!x.trim())return;const c=x.split(/[;\t,]/).map(s=>s.trim()),r=resuelve(c[1]||''),l=(c[0]||'').toUpperCase(),n=Number(c[2]);if(locs()[l]&&r.p&&/^\d+$/.test(c[2]||''))ok.set(l+'~'+r.p,[l,r.p,n]);else mal.push(i+1)});
    const F=[...ok.values()];$('ires').innerHTML=(mal.length?`<div class="eco mal">${t('impMal',mal.join(', '))}</div>`:'')+F.slice(0,60).map(([l,p,n])=>`<div class="pic" style="grid-template-columns:minmax(0,1fr) auto"><span><b>${nomP(DB.prod(p))}</b><small>${l}</small></span><em>${n}</em></div>`).join('')+(F.length?`<div class="acc"><button class="bt" id="ir2">${t('impOk',F.length)}</button></div>`:'');
    if(F.length)$('ir2').onclick=async e=>{e.target.disabled=true;let i=0;const b=e.target;const bien=await haz(async()=>{for(const[l,p,n]of F){await DB.recuento(l,p,n);b.textContent=t('guardando',++i,F.length)}},t('listo'));if(bien){pega=null;ir('casa')}else b.disabled=false};
  };
}
const csv=()=>{const c=v=>{v=String(v);if(/^[=+\-@]/.test(v)&&isNaN(v))v="'"+v;return/[";\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v};return'\ufeff'+['location;floor;room;set;product;units',...Object.keys(locs()).flatMap(l=>DB.de(l).map(([p,n])=>{const q=DB.prod(p);return[l,L(l).f,L(l).room,q.set,q.t,n].map(c).join(';')}))].join('\r\n')};
const desc={save:async({filename,data})=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/csv'}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}};

/* ---------- navegación ---------- */
function ir(k){if(cam&&k!=='escanear')camCierra();tab=k;sel=vuelta=null;filLoc='';if(k!=='historial')pega=null;const c=E.st.prod,m=c||E.st.loc;E.st.loc=E.st.prod=null;if(c)E.cajas();if(m)E.st.planta=-1;E.aplicar();if(m)E.encuadrar();hacePins();pinta();$('cuerpo').scrollTop=0}
function pinta(){
  document.documentElement.lang=IDI;$('tabs').innerHTML=['casa','productos','escanear','pedidos','historial'].map(k=>`<button role="tab" class="${{casa:'ro',productos:'am',escanear:'ve',pedidos:'az',historial:'f2'}[k]}" data-t="${k}" aria-selected="${k===tab}">${t(k)}</button>`).join('');
  $('pista').textContent=t('sub');$('septxt').innerHTML=`${t('separar')}<span class="lg"> ${t('plantas')}</span>`;$('corte').textContent=t('dentro');$('inicio').textContent=t('inicio');
  $('plantas').innerHTML=[[-1,'todo'],[2,'atico'],[1,'primera'],[0,'baja']].map(([f,k])=>`<button type="button" class="lad ${f<0?'az':'f'+f}" data-f="${f}">${t(k)}</button>`).join('');marca();
  const m={local:'modoNo',lento:'modoLento'}[DB.modo];$('modo').hidden=!m;if(m)$('modot').textContent=t(m);
  V[tab]();
}
$('tabs').onclick=e=>{const k=e.target.dataset.t;if(k)ir(k)};
$('idioma').value=IDI;$('idioma').onchange=e=>{IDI=e.target.value;try{localStorage.bwIdioma=IDI}catch{}pinta();hacePins()};
const A={
  escanear:()=>ir('escanear'),pegar:()=>{ir('historial');pega='';pinta()},nuevo:()=>{sel='+';pinta()},
  volver:()=>{if(pega!==null){pega=null;return pinta()}const v=vuelta;vuelta=null;if(v)return v.tab==='casa'?abreLoc(v.sel):abreProd(v.sel);sel=null;const c=E.st.prod;E.st.prod=E.st.loc=null;if(c)E.cajas();E.aplicar();E.encuadrar();hacePins();pinta()},
  vaciar:()=>{ped={};hechos=[];grabaP();pinta()},csv:()=>desc.save({filename:'brickworld-stock.csv',data:csv()}).catch(()=>{}),copiar:()=>navigator.clipboard.writeText(csv().slice(1)).then(()=>avisa(t('copiado')),()=>{})};
$('cuerpo').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.a)A[d.a]();else if(d.l)abreLoc(d.l);else if(d.p)abreProd(d.p);else if('fl'in d){filLoc=d.fl;pinta();$('cuerpo').scrollTop=0}
  else if(d.f){filtro=d.f;pinta()}else if(d.in){if(d.in==='fin')cierraI(null);else if(d.in==='si')cierraI(null,true);else if(d.in==='no'){inv.al=false;inv.sig=null;grabaI();pinta()}else if(d.in==='reint')envia();else if(Date.now()-segura<5000){segura=0;haz(()=>DB.ronda()).then(()=>pinta())}else{segura=Date.now();pinta()}}
  else if(d.ide)haz(()=>DB.identifica(sel.slice(1),d.ide),t('listo')).then(ok=>ok&&abreProd(d.ide));
  else if(d.m){modoE=d.m;graba('bwModo',modoE);eco=null;desconocido=null;sB=null;pinta();hacePins()}else if(d.or){orden=d.or;graba('bwOrden',orden);eco=null;pinta();hacePins()}else if(d.son){son=!son;graba('bwSon',son);suena('ok');pinta()}
  else if(d.sl)codigo(d.sl);else if(d.qm){mano.splice(mano.lastIndexOf(d.qm),1);grabaM();pinta();hacePins()}else if(d.q){if(d.q==='A')sA=sB=null;else sB=null;eco=null;pinta()}
  else if(d.ad){fSug='';$('ba').value='';b.blur();haz(()=>DB.opera('entrada',d.ad,null,sel,1),t('okG',DB.prod(d.ad).t,sel))}
  else if(d.vi){const c=desconocido;haz(()=>DB.ean(c,d.vi)).then(ok=>{if(ok){desconocido=null;conProd(d.vi)}})}
  else if(d.pe){aPed(d.pe);if(tab==='pedidos')pinta();else avisa(t('listo'))}
  else if(d.mv){fMov=fMov===d.mv?null:d.mv;pinta()}else if(d.de)haz(()=>DB.ean(d.de,''));
  else if(d.un){b.disabled=true;haz(()=>DB.deshace(DB.s.mov.find(m=>m.id===d.un))).then(()=>b.disabled=false)}
  else if(d.rec){const[l,p,n]=d.rec.split('|');b.disabled=true;haz(()=>DB.opera('salida',p,l,null,+n)).then(ok=>{if(ok&&ped[p]){ped[p].ya=(ped[p].ya||0)+ +n;hechos.push({l,p,n:+n});grabaP()}if(tab==='pedidos')pinta()})}
  else if(d.s){const i=b.parentNode.querySelector('input');i.value=Math.max(0,+i.value+ +d.s);cambia(i,500)}
};
$('cuerpo').addEventListener('change',e=>{if(e.target.matches('.paso input'))cambia(e.target,0)});
// los toques seguidos en + y − se juntan en un solo recuento
const pend={};
function cambia(i,ms){const{k,id}=i.dataset,n=Math.max(0,Math.floor(+i.value||0));
  if(k==='c'){const x=inv?.it.find(y=>y[0]===id);if(x){if(n)x[1]=n;else inv.it=inv.it.filter(y=>y!==x);inv.ult=null;grabaI()}return ms?pinta():setTimeout(pinta)}
  if(k==='o'){if(n>(ped[id]?.ya||0))ped[id]={...ped[id],n};else delete ped[id];grabaP();return pinta()}
  clearTimeout(pend[id]);pend[id]=setTimeout(()=>{const[l,p]=id.split('~');haz(()=>DB.recuento(l,p,n)).finally(()=>{delete pend[id];refresca()});},ms)}
function ocupado(){const a=document.activeElement;return Object.keys(pend).length||(a&&$('cuerpo').contains(a)&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)&&a.id!=='cod')}
let rt;function refresca(){cancelAnimationFrame(rt);rt=requestAnimationFrame(()=>{E.cajas();hacePins();
  if(ocupado()){if($('lp'))listaP();else ocu=true;return}ocu=false;const y=$('cuerpo').scrollTop,det=$('cuerpo').querySelector('details')?.open,cv=$('cod')?.value;pinta();if(det&&$('cuerpo').querySelector('details'))$('cuerpo').querySelector('details').open=true;if(cv&&$('cod'))$('cod').value=cv;$('cuerpo').scrollTop=y})}
let ocu=false;$('cuerpo').addEventListener('focusout',()=>setTimeout(()=>ocu&&!ocupado()&&refresca(),60));
DB.alCambiar(refresca);

/* ---------- arranque ---------- */
async function arranca(){
  $('cargax').textContent=t('cargando');
  try{
    const c=await DB.carga();if(!c){top.location.href='/house';return}
    Object.assign(HAB,c.hab);E.init();E.separar(.5);E.montar(c);E.encuadrar();
    pinta();hacePins();$('carga').hidden=true;
  }catch(e){console.error(e);$('cargax').textContent=t('fallo');return}
  if(colaI.length)setTimeout(envia,4000);
  DB.conecta().catch(e=>console.warn(e));
}
arranca();
}
