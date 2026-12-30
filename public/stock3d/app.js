// Interfaz
{
const $=i=>document.getElementById(i),h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=n=>Number(n).toLocaleString(LOC()),PL=['baja','primera','atico'];
const lee=(k,d)=>{try{return JSON.parse(localStorage[k])??d}catch{return d}},graba=(k,v)=>{try{localStorage[k]=JSON.stringify(v)}catch{}};
const MODOS=['menu','inv','con','ing','col','ven','res','mov','enr'];
let tab='casa',sel=null,vuelta=null,filtro='todos',busca='',fMov=null,fSug='',filLoc='',pega=null;
let son=lee('bwSon',true);
let ped=lee('bwPedido',{}),modoE=lee('bwModo','menu'),inv=lee('bwInv',null),colaI=lee('bwCola',[]),falloI=false,segura=0,eco=null,desconocido=null,ext=false,elige=null,cam=null;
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
const fallo=e=>e?.code==='quien'?(setTimeout(quien),t('quienEres')):e?.code==='nohay'?t('noHay',e.l):e?.code==='espera'?t('modoLento'):e?.code==='invalid_argument'?t('ePermiso'):e?.code==='SHOP_BARCODE'?t('eTienda'):e?.msg||t('eGuardar');
async function haz(f,ok){try{await f();if(ok)avisa(ok);return true}catch(e){console.warn(e);avisa(fallo(e));return false}}

/* ---------- escena ---------- */
let pins=[];
function hacePins(){
  const sug=sugG();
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
let conG=lee('bwFiguras',true);FIGURAS.ver(conG);$('gentes').onclick=()=>{conG=!conG;graba('bwFiguras',conG);FIGURAS.ver(conG);$('gentes').textContent=t(conG?'figNo':'figSi');E.toca()};
$('corte').onclick=()=>corte(!E.st.corte);
$('inicio').onclick=()=>{E.st.loc=E.st.prod=null;corte(true);E.separar(.5,true);planta(-1);E.cajas();if(tab==='casa'||tab==='productos'){sel=null;filLoc='';pinta()}};
function mira(id){E.st.loc=id;E.st.corte=true;E.st.planta=L(id).f;marca();E.aplicar();E.irA(id);hacePins()}
function abreLoc(id){vuelta=tab==='productos'&&sel?{tab,sel}:null;if(E.st.prod){E.st.prod=null;E.cajas()}tab='casa';sel=id;fSug='';E.st.planta=L(id).f;pinta();mira(id);$('cuerpo').scrollTop=0}
function abreProd(p){vuelta=tab==='casa'&&sel?{tab,sel}:null;tab='productos';sel=p;fMov=null;E.st.prod=p;E.st.loc=null;E.st.planta=-1;corte(true);marca();E.separar(.75,true);E.cajas();E.encuadrar();pinta();hacePins();$('cuerpo').scrollTop=0}
// al escanear, tocar un sitio de la casa equivale a leer su código
const toca=id=>enInv()&&inv?mira(inv.l):enInv()||enG()?codigo(id):abreLoc(id);
E.onPulsar(toca);E.onPintar(ponPins);E.contenido(DB.de);

/* ---------- vistas ---------- */
const V={
casa(){
  if(sel)return fichaLoc(sel);
  const ids=Object.keys(locs()).filter(i=>E.st.planta<0||L(i).f===E.st.planta),n=ids.reduce((a,i)=>a+uds(i),0),ps=new Set(ids.flatMap(i=>DB.de(i).map(x=>x[0])));
  let o=`<h2>${E.st.planta<0?t('enCasa'):t(PL[E.st.planta])}</h2>`;
  const sn=E.st.planta<0?DB.sinLista():[],nsn=sn.reduce((a,x)=>a+x[1],0);sn.forEach(x=>ps.add(x[0]));
  if(!n&&!nsn&&E.st.planta<0)o+=`<div class="nota"><h3 style="margin:0 0 6px">${t('vacioT')}</h3><p>${t('vacio')}</p><div class="acc"><button class="bt" data-a="escanear">${t('empezar')}</button><button class="sec" data-a="pegar">${t('pegar')}</button><button class="sec" data-a="ejemplo">${t('verEj')}</button></div></div>`;
  else{
    o+=`<div class="tres"><div class="lad ro"><b>${num(n+nsn)}</b>${t('unidades')}</div><div class="lad am"><b>${num(ps.size)}</b>${t('distintos')}</div><div class="lad az"><b>${ids.filter(uds).length}</b>${t('usados',ids.length)}</div></div>`;
    const s=(f)=>ids.filter(f),su=a=>a.reduce((x,i)=>x+uds(i),0),ex=s(i=>L(i).est==='Exceptional'&&uds(i)),tm=s(i=>L(i).est==='Temporary'&&uds(i)),fu=s(lleno),ve=s(verif);
    const al=[[ex,'aExc',num(su(ex)),'Exceptional'],[tm,'aTmp',num(su(tm)),'Temporary'],[fu,'aFull',fu.length,'lleno'],[ve,'aVer',ve.length,'verif']].filter(a=>a[0].length);
    if((al.length||nsn)&&!filLoc)o+=`<h3>${t('revisar')}</h3>`+(nsn?`<button class="fila" data-a="sinub"><i class="pto" style="background:#0072ce"></i><span><b>${t('aSin',num(nsn))}</b><small>${t('aSinS')}</small></span><em>›</em></button>`:'')+al.map(([,k,c,f])=>`<button class="fila" data-fl="*${f}"><i class="pto ${f}" ${ESTN[f]?'':'style="background:var(--soft)"'}></i><span><b>${t(k,c)}</b><small>${t(k+'S')}</small></span><em>›</em></button>`).join('');
  }
  const pasa=i=>!filLoc||(filLoc[0]==='*'?({lleno,verif}[filLoc.slice(1)]?.(i)??(L(i).est===filLoc.slice(1)&&uds(i)>0)):L(i).room===filLoc);
  if(filLoc)o+=`<button class="volver" style="margin-top:8px" data-fl="">${t('volver')}</button>`;
  for(const f of[0,1,2]){const g={};ids.filter(i=>L(i).f===f&&pasa(i)).forEach(i=>(g[L(i).room]=g[L(i).room]||[]).push(i));
    for(const r in g)o+=`<h3>${hab(r)} <span class="pl f${f}">${t(PL[f])}</span></h3>`+g[r].map(filaLoc).join('')}
  $('cuerpo').innerHTML=o;
},
productos(){
  if(sel)return sel==='+'?nuevoProd():fichaProd(sel);
  $('cuerpo').innerHTML=`<h2>${t('productos')}</h2><input type="search" id="bp" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" value="${h(busca)}" autocomplete="off"><div class="chips">${[['todos','pTodos'],['casa','pLista'],['dif','pDif'],...(DB.sinLista().length?[['sinu','pSinu']]:[]),...(sinIds().length?[['sin','pSin']]:[])].map(([k,n])=>`<button data-f="${k}" aria-pressed="${filtro===k}">${t(n)}</button>`).join('')}</div><div id="lp"></div>`;
  listaP();$('bp').oninput=e=>{busca=e.target.value;listaP()};
},
escanear(){
  if(!MODOS.includes(modoE))modoE='menu';document.body.classList.toggle('trabaja',modoE!=='menu');
  if(modoE==='menu'){$('cuerpo').innerHTML=menu()+`<div class="eco${eco?.mal?' mal':''}" role="status">${eco?h(eco.s):''}</div>`;return}
  const espReF=enG()&&g?.t==='res'&&g.s===2;
  $('cuerpo').innerHTML=`${enG()?guia():`<button class="volver" type="button" data-m="menu">${t('otraTarea')}</button><h2>${t('m_'+modoE)}</h2>${modoE==='inv'?(inv?'':`<p class="s">${t('sInv')}</p>`)+conteo():`<p class="orden1">${t('g_con')}</p>`}`}
    <form id="fcod"><label class="l" for="cod">${t(enInv()&&(!inv||inv.cam)||enG()&&g&&g.s!==pasoCajas()?'codS':'codN')}<input type="text" id="cod" placeholder="${t('codH')}" autocomplete="off" autocapitalize="characters" enterkeyhint="done" spellcheck="false"></label><div class="sug" id="scod">${sugN?filaN(sugN):''}</div></form>
  <div class="eco${eco?.mal?' mal':''}" role="status">${eco&&!(enInv()&&inv?.al&&eco.s===t('mira1'))?h(eco.s)+(eco.mas?` <button type="button" class="sec" data-mas="${h(eco.mas)}" style="margin-left:8px">${t('masUna')}</button>`:''):''}</div>
  ${elige?`<div class="nota"><b>${t('cualDe')}</b>${elige.map(i=>filaP(DB.prod(i),'data-el')).join('')}</div>`:''}
  ${porUnir()?`<div class="nota" id="ncod"><b>${t(ext&&desconocido?'extC':'nuevoC',h(porUnir()))}</b><p>${t(ext&&desconocido?'extCS':'nuevoCS')}</p><div class="cual"><input type="search" id="bv" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" autocomplete="off"><label class="l">${t('cajaDe')}<input type="number" id="bu" min="1" max="200" value="1"></label></div><div class="sug" id="sv"></div></div>`:''}
  ${notaL()}<div class="acc">${navigator.mediaDevices?.getUserMedia?`<button class="sec" id="bcam" type="button">${t(cam?'camOff':'camara')}</button>`:''}<button class="sec" type="button" data-son="1" aria-pressed="${son}">${t(son?'sonSi':'sonNo')}</button></div><div id="vcam"></div>`;
  if($('aqui')){$('aqui').append($('fcod'));const e=document.querySelector('#cuerpo .eco[role]');if(e)$('aqui').append(e);if($('ncod'))$('aqui').append($('ncod'));if($('nluego'))$('aqui').append($('nluego'))}
  if(espReF||g?.fin&&enG())$('fcod').hidden=true;
  $('fcod').onsubmit=e=>{e.preventDefault();clearTimeout(tcod);const v=$('cod').value;$('cod').value='';codigo(v)};
  $('cod').oninput=e=>{clearTimeout(tcod);tcod=setTimeout(()=>{const v=e.target.value.trim();if($('scod'))$('scod').innerHTML=/[a-zÀ-ÿ]{3}|^\d{3,7}$/i.test(v)&&!/^\d-|^CMD/i.test(v)?(encuentra(v).slice(0,8).map(p=>filaP(p,'data-el')).join('')||(enInv()||enG()?filaN(v):'')):''},280)};trasG();
  if($('bcam'))$('bcam').onclick=()=>cam?camCierra():camAbre();if(cam)$('vcam').append(cam.v),cam.v.play();
  if($('bv')){$('bv').oninput=cualVe;$('bv').onkeydown=cualEntra}
  if(desconocido&&!(ext&&(cam||TACTIL)))$('bv').focus();else if(!cam&&!TACTIL&&!espReF)$('cod').focus({preventScroll:true});
},
pedidos(){
  const ls=Object.keys(ped);let o=`<h2>${t('pedT')}</h2><p class="s">${t('pedS')}</p><input type="search" id="bo" placeholder="${t('buscaP')}" aria-label="${t('buscaP')}" autocomplete="off"><div class="sug" id="so"></div>`;
  if(!ls.length)o+=`<div class="nota">${t('pedV')}</div>`;
  else{
    o+=ls.map(p=>{const q=DB.prod(p),f=ped[p].n-(ped[p].ya||0)-DB.paraCoger(p).reduce((a,x)=>a+x[1],0);return`<div class="lin">${foto(q)}<button type="button" data-p="${h(p)}"><b>${nomP(q)}</b>${f>0?`<small class="mal2">${t(DB.sin(p)?'aSin':'falta',f)}</small>`:''}</button>${paso(ped[p].n,'o',p)}</div>`}).join('');
    const R=ruta();o+=R.length||hechos.length?`<h3>${t('ruta')}</h3>`:'';if(R.length)o+=vias(pedVia);let f=-1;
    for(const r of R){if(L(r.l).f!==f){f=L(r.l).f;o+=`<p style="margin:16px 0 0"><span class="pl f${f}" style="margin:0">${t(PL[f])}</span></p>`}o+=`<div class="pic"><button type="button" data-rec="${r.l}|${h(r.p)}|${r.n}" aria-label="${t('recogido')}">✓</button><button type="button" data-l="${r.l}" style="all:unset;cursor:pointer"><b>${r.l} · ${hab(L(r.l).room)}</b><small>${nomP(DB.prod(r.p))}</small></button><em>${r.n}</em></div>`}
    o+=hechos.map(r=>`<div class="pic ya"><button type="button" disabled aria-label="${t('recogido')}">✓</button><span><b>${r.l}</b><small>${nomP(DB.prod(r.p))}</small></span><em>${r.n}</em></div>`).join('')+`<div class="acc"><button class="sec" data-a="vaciar">${t('vaciar')}</button></div>`;
  }
  const V3=DB.s.ido.filter(([l])=>locs()[l]);
  if(V3.length)o+=`<h3>${t('salio')}</h3><p class="s">${t('salioS')}</p>`+V3.map(([l,p,n])=>{const q=DB.prod(p);return`<div class="pic"><button type="button" data-rec="${l}|${h(p)}|${n}|ONLINE" aria-label="${t('recogido')}">✓</button><button type="button" data-l="${l}" style="all:unset;cursor:pointer"><b>${l} · ${hab(L(l).room)}</b><small>${nomP(q)}</small></button><em>${num(n)}</em></div>`}).join('');
  $('cuerpo').innerHTML=o;$('bo').oninput=e=>$('so').innerHTML=e.target.value.trim()?encuentra(e.target.value).slice(0,12).map(p=>filaP(p,'data-pe')).join(''):'';
},
historial(){
  if(pega!==null)return importar();
  const MT=DB.s.mov,quienes=[...new Set(MT.filter(m=>m.tp!=='ido').map(m=>m.qn).filter(Boolean))],M=filQ&&quienes.includes(filQ)?MT.filter(m=>m.qn===filQ):MT;$('cuerpo').innerHTML=`<h2>${t('historial')}</h2><div class="acc"><button class="sec" data-a="pegar">${t('pegar')}</button>${desc?`<button class="sec" data-a="csv">${t('exportar')}</button>`:''}<button class="sec" data-a="copiar">${t('copiar')}</button>${DB.modo==='ejemplo'?'':`<button class="sec" data-a="ejemplo">${t('verEj')}</button>`}</div>${quienes.length>1?`<div class="chips"><button data-fq="" aria-pressed="${!filQ}">${t('todos')}</button>${quienes.map(n=>`<button data-fq="${h(n)}" aria-pressed="${filQ===n}">${h(n)}</button>`).join('')}</div>`:''}`+
  (M.length?M.map(m=>{const p=DB.prod(String(m.p)),v=m.tp==='recuento'?`${m.a}: ${m.an} → ${m.n}`:[m.a,m.b].filter(Boolean).join(' → ')+(m.via&&m.via!=='ONLINE'?` · ${t(VIAS.find(x=>x[0]===m.via)[1])}`:'')+(m.ref?` · ${m.ref}`:''),d=new Date(m.at);
    return`<div class="lin"${m.x?' style="opacity:.55"':''}>${foto(p)}<span><b>${TX[m.tp]?t(m.tp):''}${m.tp==='recuento'?'':' '+num(m.n)} · ${nomP(p)}</b><small>${h(v)}</small><small>${isNaN(d)?'':diaH(d)}${m.qn&&m.tp!=='ido'?` · <b class="qn">${h(m.qn)}</b>`:''}</small></span>${m.x?`<small>${t('deshecho')}</small>`:['reserva','anulada','ido'].includes(m.tp)?'<span></span>':`<button class="sec" data-un="${h(m.id)}">${t('deshacer')}</button>`}</div>`}).join(''):`<div class="nota">${t('hisV')}</div>`);
}};
let tcod;const filaLoc=i=>{const n=uds(i),c=cap(i);return`<button class="fila" data-l="${i}"><i class="pto ${L(i).est}"></i><span><b>${i}</b><small>${tipo(L(i).tipo)} · ${t(ESTN[L(i).est])}${verif(i)?' · ?':''}</small></span><em${lleno(i)?' class="mal2"':''}>${n?num(n)+(c?' / '+num(c):''):`<span class="s" style="font-weight:400">${t('vacioS')}</span>`}</em></button>`};
const filaP=(p,at='data-p')=>{const n=DB.tot(p.id);return`<button type="button" class="fila" ${at}="${h(p.id)}">${foto(p)}<span><b>${nomP(p)}</b><small>${p.e?p.e.toLocaleString(LOC(),{style:'currency',currency:'EUR'}):''}</small></span><em>${n?num(n)+' '+t('ud'):''}</em></button>`};
const filaN=v=>`<button type="button" class="fila" data-cn="${h(v)}"><span class="foto">+</span><span><b>${t('creaN',h(v))}</b><small>${t('creaS')}</small></span><em></em></button>`;
let sugN='';const paso=(n,k,id)=>`<span class="paso"><button type="button" data-s="-1" data-k="${k}" data-id="${h(id)}" aria-label="−1">−</button><input type="number" min="0" inputmode="numeric" value="${n}" data-k="${k}" data-id="${h(id)}" aria-label="${t('unidades')}"><button type="button" data-s="1" data-k="${k}" data-id="${h(id)}" aria-label="+1">+</button></span>`;
const sinIds=()=>[...new Set([...DB.s.q.values()].flatMap(m=>[...m.keys()]))].filter(DB.sinId);
function listaP(){
  let o='';const q=busca.trim(),T=DB.todos();
  const pon=(L,max=80)=>L.slice(0,max).map(p=>filaP(p)).join('')+(L.length>max?`<p class="s" style="margin-top:12px">${t('mas',num(L.length-max))}</p>`:'');
  const F=l=>q?encuentra(q,l):l;
  if(filtro==='sinu'){const l=F(DB.sinLista().sort((a,b)=>b[1]-a[1]).map(x=>DB.prod(x[0])));o=`<p class="s">${t('sSinu')}</p>`+l.slice(0,80).map(p=>filaP(p).replace(/<em>.*?<\/em>/,`<em>${num(DB.sin(p.id))} ${t('ud')}</em>`)).join('')+(l.length>80?`<p class="s" style="margin-top:12px">${t('mas',num(l.length-80))}</p>`:'')}
  else if(filtro==='sin')o=`<p class="s">${t('sSin')}</p>`+pon(sinIds().map(DB.prod));
  else if(filtro==='dif'&&DB.tn.at){
    const D=F(T.filter(p=>Object.hasOwn(DB.tn.q,p.id))).map(p=>({p,d:DB.tot(p.id)-Math.max(0,DB.tn.q[p.id])})),H=Object.keys(locs()),k=H.filter(hecho).length;
    const li=(a,max)=>a.slice(0,max).map(({p})=>filaP(p).replace(/<em>.*?<\/em>/,`<em>${num(DB.tot(p.id))} / ${num(Math.max(0,DB.tn.q[p.id]))}</em>`)).join('')+(a.length>max?`<p class="s" style="margin-top:12px">${t('mas',num(a.length-max))}</p>`:'');
    const me=D.filter(x=>x.d<0).sort((a,b)=>a.d-b.d),ma=D.filter(x=>x.d>0).sort((a,b)=>b.d-a.d);
    o=`<p class="s">${t('fechaT',diaH(new Date(DB.tn.at)))}</p>${k<H.length?`<div class="nota">${t('difEn',k,H.length)}</div>`:''}<h3>${t('difMenos')} (${num(me.length)})</h3>${li(me,40)}<h3>${t('difMas')} (${num(ma.length)})</h3>${li(ma,40)}`;
  }else if(filtro==='dif'){
    const a=F(T.filter(p=>p.shop&&!DB.total(p.id))),b=F(T.filter(p=>p.shop===0&&DB.total(p.id)));
    o=`<p class="s">${t('fechaT',dia(new Date(DB.fecha||Date.now())))}</p><h3>${t('difA')} (${b.length})</h3>${pon(b,30)}<h3>${t('difT')} (${a.length})</h3>${pon(a,40)}`;
  }else{const l=F(filtro==='casa'?T.filter(p=>DB.total(p.id)):T);o=l.length?pon(l):`<div class="nota">${t('nada')}</div>`}
  $('lp').innerHTML=o+`<div class="acc"><button class="sec" data-a="nuevo">${t('nuevoP')}</button></div>`;
}
const atras=()=>`<button class="volver" data-a="volver">${t('volver')}</button>`;
function fichaLoc(id){
  const l=L(id),c=DB.de(id).sort((a,b)=>b[1]-a[1]),a=DB.s.lug[id]||{};
  $('cuerpo').innerHTML=atras()+`<h2>${id}</h2><p class="s"><i class="pto ${l.est}" style="display:inline-block;vertical-align:-2px;margin-right:6px"></i>${t(ESTN[l.est])} · ${tipo(l.tipo)} · ${donde(id)}</p>${a.nota?`<p>${h(a.nota)}</p>`:''}${a.inv?`<p class="s">${t('contadoP',dia(new Date(a.inv)))}${a.qn?' · '+h(a.qn):''}</p>`:''}
  <p class="big">${num(uds(id))} <small>${a.cap?'/ '+num(a.cap)+' ':''}${t('unidades')}</small></p>
  ${c.map(([p,n])=>{const q=DB.prod(p);return`<div class="lin">${foto(q)}<button type="button" data-p="${h(p)}"><b>${nomP(q)}</b></button>${paso(n,'l',id+'~'+p)}</div>`}).join('')||`<div class="nota">${t('vacioS')}</div>`}
  <label class="l" for="ba">${t('anadir')}<input type="search" id="ba" placeholder="${t('buscaP')}" autocomplete="off" value="${h(fSug)}"></label><div class="sug" id="sa"></div>
  <details style="margin-top:22px"><summary style="min-height:44px;font-weight:600;cursor:pointer">${t('ajustes')}</summary><form id="fl"><label class="l">${t('maximo')}<input type="number" min="0" id="lcap" value="${a.cap||''}"></label><label class="l">${t('nota')}<input type="text" id="lnota" maxlength="200" value="${h(a.nota)}"></label>${l.ver?`<label class="chk"><input type="checkbox" id="lver" ${a.ver?'checked':''}>${t('comprobado')}</label>`:''}<div class="acc"><button class="bt">${t('guardar')}</button></div></form></details>`;
  const su=()=>$('sa').innerHTML=fSug.trim()?encuentra(fSug).slice(0,12).map(p=>filaP(p,'data-ad')).join('')||`<p class="s" style="margin:12px 0">${t('nada')}</p>`:'';su();
  $('ba').oninput=e=>{fSug=e.target.value;su()};
  $('fl').onsubmit=e=>{e.preventDefault();const v={cap:Math.max(0,Math.floor(+$('lcap').value||0)),nota:$('lnota').value.trim(),ver:l.ver?$('lver').checked:false};document.activeElement?.blur();haz(()=>DB.lugar(id,v),t('listo'))};
}
function fichaProd(p){
  const q=DB.prod(p),s=DB.sitios(p).sort((a,b)=>b[1]-a[1]),n=DB.tot(p),sn=DB.sin(p),rs=DB.s.res.filter(x=>x.p===p),cs=Object.keys(DB.s.ean).filter(c=>DB.s.ean[c]===p),op=x=>[0,1,2].map(f=>`<optgroup label="${t(PL[f])}">${Object.keys(locs()).filter(i=>L(i).f===f&&i!==x).map(i=>`<option value="${i}">${i} · ${hab(L(i).room)}</option>`).join('')}</optgroup>`).join('');
  $('cuerpo').innerHTML=atras()+`<div style="display:flex;gap:14px;align-items:start">${foto(q)}<h2>${nomP(q)}</h2></div><p class="big">${num(n)} <small>${t('unidades')}</small></p>
  ${DB.sinId(p)?'':`<p class="s">${t('enTool',num(DB.enStock(p)))}${n>DB.enStock(p)?` · <span class="mal2">${t('deMas',num(n-DB.enStock(p)))}</span>`:''}</p>`}
  ${Object.hasOwn(DB.tn.q,q.id)?`<p><b class="${DB.tn.q[q.id]===n?'':'mal2'}">${t('segunS',num(DB.tn.q[q.id]))}</b>${DB.tn.s[q.id]?` <span class="s">· ${t('skuV',h(DB.tn.s[q.id]))}</span>`:''}</p>`:''}
  ${q.e?`<p class="s">${q.e.toLocaleString(LOC(),{style:'currency',currency:'EUR'})}${/^https:/.test(q.url||'')?` · <a href="${h(q.url)}" target="_blank" rel="noopener">${t('verT')}</a>`:''}</p>`:''}
  ${DB.sinId(p)?`<div class="nota"><label class="l" for="bi" style="margin-top:0">${t('cualEs')}<input type="search" id="bi" placeholder="${t('buscaP')}" autocomplete="off"></label><label class="l">${t('cajaDe')}<input type="number" id="bu" min="1" max="200" value="1"></label><div class="sug" id="si"></div></div>`:''}
  <h3>${t('donde')}</h3>${s.map(([l,k])=>`<div class="lin" style="grid-template-columns:14px minmax(0,1fr) auto auto"><i class="pto ${L(l).est}"></i><button type="button" data-l="${l}"><b>${l}</b><small>${donde(l)}</small></button><em style="font-style:normal;font-weight:700">${num(k)}</em><button class="sec" data-mv="${l}" aria-expanded="${fMov===l}">${t('mover')}</button></div>${fMov===l?`<form class="nota" id="fm"><label class="l">${t('cuantos')}<input type="number" id="mn" min="1" max="${k}" value="${k}" required></label><label class="l">${t('aDonde')}<select id="md">${op(l)}</select></label><button class="bt">${t('mover')}</button></form>`:''}`).join('')||(sn?'':`<p class="s">${t('noEsta')}</p>`)}${sn?`<div class="lin" style="grid-template-columns:14px minmax(0,1fr) auto"><i class="pto" style="background:#0072ce"></i><span><b>${t('aSin',num(sn))}</b><small>${t('sinS')}</small></span><button type="button" class="sec" data-gp="col">${t('m_col')}</button></div>`:''}${rs.map(x=>`<p class="nota" style="margin:10px 0 0"><b>${t('reservadas',num(x.n))}</b> · ${h(x.ref)}</p>`).join('')}
  <div class="acc"><button type="button" class="bt lad ro" data-gp="ven">${t('m_ven')}</button><button type="button" class="bt lad f2" data-gp="res">${t('m_res')}</button><button type="button" class="bt lad ve" data-gp="ing">${t('m_ing')}</button></div>
  <label class="l">${t('guardarEn')}<select id="gn"><option value=""></option>${op()}</select></label>
  <div class="acc"><button class="sec" data-pe="${h(p)}">${t('aPed')}</button></div>
  ${cs.length?`<h3>${t('codigos')}</h3>${cs.map(c=>`<p style="margin:0">${h(c)} <button class="volver" style="margin:0 0 0 10px" data-de="${h(c)}">${t('quitar')}</button></p>`).join('')}`:''}`;
  if($('bi'))$('bi').oninput=e=>$('si').innerHTML=e.target.value.trim()?encuentra(e.target.value).slice(0,12).map(p=>filaP(p,'data-ide')).join('')||`<p class="s" style="margin:12px 0">${t('nada')}</p>`:'';
  $('gn').onchange=e=>{const l=e.target.value;if(l)haz(()=>DB.opera('colocado',p,null,l,1),t('okG',q.set||q.t,l))};
  if($('fm'))$('fm').onsubmit=e=>{e.preventDefault();const k=Math.floor(+$('mn').value),d=$('md').value,o=fMov;if(k<1)return;fMov=null;document.activeElement?.blur();haz(()=>DB.opera('traslado',p,o,d,k),t('okM',q.set||q.t,o,d))};
}
function nuevoProd(){
  $('cuerpo').innerHTML=atras()+`<h2>${t('nuevoP')}</h2><form id="fn"><label class="l">${t('nombre')}<input type="text" id="nn" required maxlength="120" value="${h(/^\d+$/.test(busca.trim())?'':busca)}"></label><label class="l">${t('numset')}<input type="text" id="ns" required maxlength="20" value="${h(/^\d+$/.test(busca.trim())?busca.trim():'')}"></label><p class="s">${t('sinStock')}</p><button class="bt">${t('guardar')}</button></form>`;
  $('fn').onsubmit=e=>{e.preventDefault();let k;const v={t:$('nn').value.trim(),set:$('ns').value.trim()};if(!v.t)return;document.activeElement?.blur();haz(async()=>{k=await DB.crea(v)},t('listo')).then(ok=>ok&&abreProd(k))};
}

/* ---------- escáner ---------- */
// un lector configurado en QWERTY escribe esto en un teclado belga AZERTY
const BE={'$':']','&':1,'é':2,'"':3,"'":4,'(':5,'§':6,'è':7,'!':8,'ç':9,'à':0,')':'-','°':'_','?':'M',',':'M',Q:'A',A:'Q',Z:'W',W:'Z'};
const azerty=s=>[...s].map(c=>BE[c.toLowerCase()]??BE[c.toUpperCase()]??c).join('').toUpperCase();
/* Etiquetas de las cajas exteriores. La de abajo lleva 02 + código del set + 37 + cantidad; la de arriba, solo el
   número de la propia caja (14 cifras). Cada lector añade lo suyo: ]C1 delante (al que puede faltarle el corchete,
   porque en muchos teclados sale con AltGr), separadores invisibles o los paréntesis impresos.
   Devuelve c: código; k: cuántos sets; cx: caja exterior (2 la de abajo, 1 la de arriba) */
function cuantos(r){ // lo que sigue al código del set
  for(let m;r;r=r.slice(m[0].length)){if(m=/^37(\d{1,8})(?=\x1d|$)/.exec(r))return+m[1]<=2000?+m[1]:0;if(!(m=/^(?:\x1d|1[1-7]\d{6}|20\d\d|(?:10|21|24[01])[^\x1d]*\x1d)/.exec(r)))break}return 0;
}
function gtin(c){
  let s=c;if(/^\D*\(0[12]\)/.test(s))s=s.replace(/[()\s]/g,'');
  const m=/^(?:[^\dA-Z]{0,3}[A-Z]\d)?[^\dA-Z]{0,3}0([12])(\d{14})(.*)$/is.exec(s);
  let k=0,cx=0;if(m&&digito(m[2])){c=m[2];k=cuantos(m[3]);cx=m[1]==='2'?2:0}
  else{const x=/^(?:[^\dA-Z]{0,3}[A-Z]\d)?[^\dA-Z]{0,2}(\d{8}|\d{12,14})$/i.exec(s);if(x&&x[1]!==c&&digito(x[1]))c=x[1];if(/^\d{14}$/.test(c)&&digito(c))cx=1}
  return{c:c.replace(/^0(?=\d{13}$)/,'').replace(/^0(?=\d{12}$)/,''),k,cx};
}
function resuelve(c0){
  const g=gtin(c0.trim()),g2=gtin(azerty(c0.trim())),b=/^\d{8,14}$/.test(g2.c)?g2:g,c=b.c,o=resuelve1(c);if(!o.l&&b.k>1)o.k=b.k;else if(o.p&&DB.trae(c)>1)o.k=DB.trae(c);if(!o.l&&!b.k)o.cx=b.cx;return o;
}
function resuelve1(c){
  for(const s of[c.trim().toUpperCase(),azerty(c.trim())]){
    if(locs()[s])return{l:s};if(DB.s.ean[s])return{p:DB.s.ean[s]};if(Object.hasOwn(DB.sku,s))return{p:DB.sku[s]};
    // un set puede estar nuevo y usado: si solo uno está en stock, es ese
    if(/^[\dA-Z-]{3,20}$/.test(s)){const T=DB.todos().filter(p=>p.set.toUpperCase()===s),y=T.filter(p=>DB.tot(p.id)),x=y.length?y:T;if(x.length===1)return{p:x[0].id};if(x.length)return{el:x.map(p=>p.id)}}
  }
  const s=azerty(c.trim()).replace(/^0(?=\d{12}$)/,'');if(DB.s.ean[s])return{p:DB.s.ean[s]};return{no:/^\d{8,14}$/.test(s)?s:c.trim().toUpperCase()};
}
// tarjetas de mando impresas
const MANDO={'CMD-IN':'ing','CMD-OUT':'ven','CMD-MOVE':'mov','CMD-RESERVE':'res','CMD-SWAP':'enr','CMD-PLACE':'col','CMD-FIND':'con','CMD-UNDO':'des','CMD-COUNT':'inv','CMD-DONE':'fin'};
/* ---------- inventario ----------
   sitio, cajas, sitio siguiente… Leer otro sitio cierra el anterior; lo contado sustituye a lo que había */
const enInv=()=>tab==='escanear'&&modoE==='inv',hecho=l=>(DB.s.lug[l]?.inv||0)>(DB.s.aj.inventario?.desde||0)||colaI.some(c=>c.l===l);
const grabaI=()=>{graba('bwInv',inv);graba('bwCola',colaI)},sumaI=()=>inv.it.reduce((a,x)=>a+x[1],0);
function proximo(l){const o=Object.keys(locs()),i=o.indexOf(l);return[...o.slice(i+1),...o.slice(0,Math.max(i,0))].find(x=>!hecho(x)&&x!==l)}
// lo guardado de un sitio, también si aún espera la red en este aparato
const guardado=l=>(colaI.find(c=>c.l===l)?.it||DB.de(l)).filter(x=>x[1]).map(x=>[...x]),uI=a=>a.reduce((n,x)=>n+x[1],0);
const enSets=(a,p)=>a.reduce((n,[k,m])=>n+(DB.alias(k)===DB.alias(p)?m*(DB.alias(k)!==k&&DB.trae(k.slice(1))||1):0),0);
// lo que bajaría si lo contado sustituye a lo guardado: [producto, guardado, contado]
const bajaI=()=>guardado(inv.l).map(([p])=>[p,enSets(guardado(inv.l),p),enSets(inv.it,p)]).filter(([,a,b])=>b<a);
/* Un sitio ya contado se abre con lo guardado puesto (inv.s): lo que se lee se suma. "Contar de cero" lo quita y deja solo lo leído */
const masI=()=>inv.s?inv.it.map(([p,n])=>[p,n-enSets(inv.s,p)]).filter(x=>x[1]>0):inv.it;
function sumaS(){const s=guardado(inv.l),o=s.map(x=>[...x]);
  for(const[p,n]of inv.it){const i=o.findIndex(x=>x[0]===p),y=i<0?0:o.splice(i,1)[0][1];o.push([p,y+n]);if(p===inv.ult)inv.base+=y}
  inv.it=o;inv.s=s;for(const[k]of[...o])if(DB.alias(k)!==k)nombra(k.slice(1),DB.alias(k),DB.trae(k.slice(1)))}
function deCero(){const u=inv.ult;inv.it=masI();if(u)inv.base=Math.max(0,inv.base-enSets(inv.s,u));if(!inv.it.some(x=>x[0]===u))inv.ult=null;inv.s=null}
function conteo(){
  const T=Object.keys(locs()),k=T.filter(hecho).length,sg=proximo(inv?.l||ultL);
  let o=colaI.length&&falloI?`<div class="eco mal">${t('porGuardar',colaI.length)} <button type="button" class="sec" data-in="reint" style="margin-left:8px">${t('reintenta')}</button></div>`:'';
  const tope=(l,b,sub,x='')=>`<div class="fijo${l?'':' libre'}"><span><small>${t(l?'sitioF':'sitio')}</small><b>${b}</b><small>${sub}</small></span>${x}</div>`;
  if(!inv){
    o+=sg?tope(0,t('faltaS'),`${t('siguiente')}: <strong>${sg}</strong> · ${donde(sg)}`,`<button class="sec" type="button" data-sl="${sg}">${t('empezarI')}</button>`):`<div class="eco">${t('completo')}</div>`;
    if(ultC)o+=`<button type="button" class="volver" style="margin:0 0 8px" data-in="reabre">${t('reabre',ultC)}</button>`;
  }else if(inv.cam){
    o+=tope(0,t('escaneaB'),t('escaneaBS',inv.l,num(uI(masI()))),`<button class="sec" type="button" data-in="nocam">${t('dejar')}</button>`);
  }else if(inv.al){
    o+=tope(1,inv.l,donde(inv.l))+(()=>{const a=uI(guardado(inv.l)),n=sumaI(),B=bajaI();return`<div class="eco mal"><b>${t('yaHabia',inv.l,num(a),num(n))}</b><p style="font-weight:400;margin:8px 0 12px">${t('queSon')}</p>
    <div class="opI"><button type="button" class="bt" data-in="mas">${n?t('masS',num(a+n)):t('quedaS',num(a))}</button><small>${t(n?'masSS':'quedaSS')}</small>
    <button type="button" class="sec" data-in="si">${t('soloS',num(n))}</button><small>${t('soloSS')}</small>
    <button type="button" class="sec" data-in="no">${t('sigueC')}</button></div>
    <b>${t('bajaS')}</b>${B.map(([p,x,y])=>`<div style="font-weight:400;margin-top:4px">${nomP(DB.prod(p))}: ${num(x)} → ${num(y)}</div>`).join('')}</div>`})();
  }else{
    const v=new Map(DB.de(inv.l)),n=sumaI();
    o+=tope(1,inv.l,donde(inv.l),`<button class="sec" type="button" data-in="cam">${t('cambiar')}</button>`)
    +(inv.s?`<div class="nota avI"><p>${t('sumaN',num(uI(inv.s)))}</p><button type="button" class="sec" data-in="cero">${t('deCero')}</button></div>`:guardado(inv.l).length?`<div class="nota avI"><p>${t('ceroN',num(uI(guardado(inv.l))))}</p><button type="button" class="sec" data-in="suma">${t('soloSumo')}</button></div>`:'')
    +`<div id="aqui"></div><div class="cajas">${inv.it.slice().reverse().map(([p,n])=>{const a=v.get(DB.alias(p));return`<div class="lin${p===inv.ult?' nueva':''}">${foto(DB.prod(p))}<span><b>${nomP(DB.prod(p))}</b>${a!==undefined&&a!==n?`<small>${t('habia',num(a))}</small>`:''}</span>${paso(n,'c',p)}</div>`}).join('')||`<p class="s" style="margin:14px 0">${t('sinCajas')}</p>`}</div>${inv.it.length?`<p class="s" style="margin:8px 0">${t('varias')}</p>`:''}
    <div class="conf"><button class="bt" type="button" data-in="fin">${inv.it.length?t('confirmaN',num(n)):t('confirmaV')}</button></div>`;
  }
  return o+`<div class="prog"><i><u style="width:${k/T.length*100}%"></u></i><small>${t('contados',k,T.length)}${DB.sinLista().length?` · ${t('udsDe',num([...DB.s.q.values()].reduce((a,m)=>{for(const n of m.values())a+=n;return a},0)),num(DB.sinLista().reduce((a,x)=>a+x[1],0)))}`:''}</small></div>${k&&!inv?`<button type="button" class="volver" style="margin:0" data-in="ronda">${t(Date.now()-segura<5000?'seguro':'nuevaR')}</button>`:''}`;
}
let filQ='',ultL='',ultC=null;function abreI(l){inv={l,it:[],ult:null,base:0};if(hecho(l)&&guardado(l).length)sumaS();grabaI();eco=null;suena('sitio');if(tab==='escanear')V.escanear();mira(l)}
function cierraI(sig,seguro){ // sig: sitio que se acaba de leer
  if(inv.s){ // lo que otra persona ha dejado aquí mientras tanto se queda
    if(!colaI.some(c=>c.l===inv.l))for(const[p,n]of DB.de(inv.l))if(n&&!enSets(inv.s,p)&&!enSets(inv.it,p))inv.it.push([p,n]);
  }else if(!seguro&&bajaI().length){inv.al=true;inv.sig=sig||null;grabaI();return di(t('mira1'),1)}
  const l=ultL=inv.l,n=sumaI();ultC=l;colaI=[...colaI.filter(c=>c.l!==l),{l,it:inv.it,q:DB.per?.id||'',qn:DB.per?.n||''}];sig=sig||inv.sig;inv=null;grabaI();envia();
  if(sig)abreI(sig);else{E.st.loc=null;E.aplicar()}
  eco={s:t('okC',l,num(n))};suena('sitio');if(tab==='escanear')V.escanear();hacePins();
}
// los sitios contados se guardan en segundo plano; si falla la red, esperan en este aparato
let enviando=false;async function envia(){
  if(enviando)return;enviando=true;falloI=false;
  while(colaI.length){const c=colaI[0];try{await DB.cuenta(c.l,c.it,{q:c.q||'',qn:c.qn||''})}catch(e){if(e?.code==='quien'){enviando=false;return quien()}console.warn(e);falloI=true;break}colaI=colaI.filter(x=>x!==c);grabaI()}
  enviando=false;if(falloI){suena('mal');setTimeout(envia,20000)}refresca();
}
addEventListener('online',()=>setTimeout(envia,300));
function cajaI(p){
  if(!inv)return di(t('primeroS'),1);if(inv.al)return di(t('decide'),1);if(inv.cam)return di(t('escaneaB'),1);const otra=p===inv.ult;
  const i=inv.it.findIndex(x=>x[0]===p),n=i<0?0:inv.it[i][1];if(i>=0)inv.it.splice(i,1);
  inv.it.push([p,n+1]);inv.ult=p;inv.base=n;grabaI();eco=null;suena(otra?'otra':DB.sinId(p)?'nuevo':'ok');if(tab==='escanear')V.escanear();
}
function cantidadI(k){ // la última caja leída vale por k
  if(!inv?.ult||inv.al)return di(t(inv?.al?'decide':'sinCaja'),1);const x=inv.it.find(x=>x[0]===inv.ult);if(!x)return di(t('sinCaja'),1);
  x[1]=inv.base+k;grabaI();suena('ok');eco={s:`${DB.prod(x[0]).t} × ${x[1]}`};if(tab==='escanear')V.escanear();
}
/* ---------- guías paso a paso ----------
   g: guía en marcha. t tipo, s paso, it cajas [producto, unidades], a/b sitios, ref pedido, r reserva que se entrega */
const TACTIL=matchMedia('(pointer:coarse)').matches;
let g=lee('bwGuia',null),nueva=0;
const PASOS={ing:['pCajas','pSitio'],col:['pCajas','pSitio'],ven:['pCajas','pCoger'],res:['pCajas','pRef'],mov:['pOrigen','pCajas','pDestino'],enr:['pSitioA','pSitioB','pCambio']},COLG={inv:'ne',ing:'ve',col:'az',ven:'ro',res:'f2',mov:'am',enr:'f0',con:'gr'};
const enG=()=>tab==='escanear'&&!!PASOS[modoE],grabaG=()=>graba('bwGuia',g),pasoCajas=()=>g.t==='mov'?2:g.t==='enr'?0:1,sumaG=()=>g.it.reduce((a,x)=>a+x[1],0);
function empieza(k,mas){modoE=k;graba('bwModo',k);eco=desconocido=elige=null;g=PASOS[k]?{t:k,s:1,it:[],ult:null,base:0,...mas}:null;grabaG();const c=E.st.prod;E.st.loc=E.st.prod=null;if(c)E.cajas();if(tab!=='escanear')tab='escanear',sel=vuelta=null;general();pinta();$('cuerpo').scrollTop=0}
function general(){const F=[...new Set(sugG().map(l=>L(l).f))];E.st.planta=F.length===1?F[0]:-1;E.st.loc=null;corte(true);E.encuadrar();hacePins()}
const pinG=()=>{grabaG();if(tab==='escanear')V.escanear();hacePins()};
function fin(txt){g={t:g.t,s:9,it:[],fin:txt};eco=null;suena('sitio');pinG()}
// sitios que se iluminan en la casa según el paso
const PRI={Exceptional:0,Temporary:1,Fixed:2};
function sugiere(p){ // dónde guardar: junto a los iguales y, si faltan, en huecos fijos vacíos
  const a=DB.sitios(p).filter(([l])=>L(l).est!=='Exceptional'&&!lleno(l)).sort((x,y)=>PRI[L(y[0]).est]-PRI[L(x[0]).est]||y[1]-x[1]).slice(0,3);
  for(const l in locs()){if(a.length>2)break;if(L(l).est==='Fixed'&&!uds(l)&&!lleno(l))a.push([l,0])}return a;
}
const coger=p=>DB.paraCoger(p).sort((a,b)=>PRI[L(a[0]).est]-PRI[L(b[0]).est]||a[1]-b[1]);
function sugG(){
  if(!enG()||!g||g.fin)return[];const p=g.it[0]?.[0];
  if((g.t==='ing'||g.t==='col')&&p)return sugiere(g.s===2?p:g.it.at(-1)[0]).map(x=>x[0]);
  if(g.t==='ven'&&g.s===2&&p)return coger(p).map(x=>x[0]);
  return[g.a,g.b].filter(Boolean);
}
const botonL=(l,sub)=>`<button type="button" class="lad f${L(l).f}" data-sl="${l}"><b>${l}</b><small>${hab(L(l).room)}${sub?' · '+sub:''}</small></button>`;
const cajaSitio=(l,k)=>`<div class="sitio"><span><small>${t(k)}</small><b>${l}</b><small>${donde(l)} · ${num(uds(l))} ${t('ud')}</small></span></div>`;
function avisoVenta(p,n){ // la venta deja sin género una reserva, o no hay bastante
  const T=DB.sin(p)+DB.paraCoger(p).reduce((a,x)=>a+x[1],0),R=DB.reservado(p,g.r);
  return n>T?`<small class="mal2">${t('soloHay',num(T))}</small>`:n>T-R?`<small class="mal2">${t('hayRes',num(R),h(DB.s.res.filter(x=>x.p===p&&x.id!==g.r).map(x=>x.ref).filter(Boolean).join(', ')))}</small>`:'';
}
function lineasG(){return g.it.slice().reverse().map(([p,n])=>`<div class="lin">${foto(DB.prod(p))}<span><b>${nomP(DB.prod(p))}</b>${g.t==='ven'||g.t==='res'?avisoVenta(p,n):g.t==='col'&&n>DB.sin(p)&&!DB.sinId(p)?`<small class="mal2">${t('soloSin',num(DB.sin(p)))}</small>`:''}</span>${paso(n,'g',p)}</div>`).join('')}
// dónde se vendió: decide quién descuenta la caja. Un pedido de una tienda ya baja el stock él solo
const VIAS=[['DIRECT','vDir'],['SHOPIFY','vSho'],['BOL','vBol'],['CATAWIKI','vCat']];
const vias=v=>`<p class="s" style="margin:14px 0 0"><b>${t('dondeV')}</b></p><div class="chips">${VIAS.map(([k,x])=>`<button type="button" data-via="${k}" aria-pressed="${v===k}">${t(x)}</button>`).join('')}</div>${v?`<p class="s">${txVia(v)}</p>`:''}`;
const aTiendas=menos=>['SHOPIFY','BOL'].filter(k=>k!==menos&&DB.s.tnd.on.includes(k)).map(k=>k==='BOL'?'bol':'Shopify');
const txVia=v=>{const T=aTiendas(v).join(' / ');return v==='DIRECT'?t('vDirS')+(T?' '+t('yTiendas',T):''):t(DB.s.mano?'vManS':'vOnS',v==='BOL'?'bol':v==='SHOPIFY'?'Shopify':'Catawiki')+(T?' '+t('yTiendas',T):'')};
const deHoja=()=>`<p class="s" style="margin:14px 0 0"><b>${t('yaHoja')}</b></p><div class="chips">${[[0,'hNo'],[1,'hSi']].map(([k,x])=>`<button type="button" data-ho="${k}" aria-pressed="${!!g.ho===!!k}">${t(x)}</button>`).join('')}</div><p class="s">${g.ho?t('hSiS'):t('hNoS')+(aTiendas().length?' '+t('yTiendas',aTiendas().join(' / ')):'')}</p>`;
function porTiendas(){const O=DB.s.tnd.open;if(!O.length)return'';const T=[...new Set(O.map(x=>x.s))];
  return`<div class="eco mal">${T.map(s=>{const o=O.filter(x=>x.s===s);return`<div><b>${t('sinTienda',num(o.length),s)}</b><small style="display:block;font-weight:400;margin-top:4px">${h(o[0].note)}</small></div>`}).join('')}</div>`}
let pedVia='';
function menu(){
  const T=(k,ancho)=>`<button type="button" class="tarea ${COLG[k]}${ancho?' ancho':''}" data-m="${k}"><b>${t('m_'+k)}</b><small>${t('d_'+k)}</small></button>`,sn=DB.sinLista().reduce((a,x)=>a+x[1],0),R=DB.s.res;
  return`<h2>${t('queHacer')}</h2>${porTiendas()}<div class="tareas">${T('ing')}${T('ven')}${T('res')}${T('mov')}${T('enr')}${T('con')}${T('inv',1)}${sn?T('col',1):''}</div>
  ${R.length?`<h3>${t('resAct')} (${num(R.length)})</h3>${R.map(x=>`<div class="lin">${foto(DB.prod(x.p))}<span><b>${num(x.n)} × ${nomP(DB.prod(x.p))}</b><small>${h(x.ref)}${x.qn?' · '+h(x.qn):''}${x.at?' · '+dia(new Date(x.at)):''}</small></span><span class="dos"><button type="button" class="bt" data-re="${h(x.id)}">${t('entregar')}</button><button type="button" class="sec" data-ra="${h(x.id)}">${t(nueva===x.id?'seguroC':'anular')}</button></span></div>`).join('')}`:''}`;
}
function guia(){
  const cab=`<button class="volver" type="button" data-m="menu">${t('otraTarea')}</button><h2>${t('m_'+modoE)}</h2>`;
  if(!g||g.t!==modoE)g={t:modoE,s:1,it:[],ult:null,base:0};
  if(g.fin)return cab+`<div class="hecho"><b>✓</b><p>${h(g.fin)}</p></div><div class="acc"><button type="button" class="bt" data-m="${g.t}">${t('otraVez')}</button><button type="button" class="sec" data-m="menu">${t('otraTarea')}</button>${g.t==='res'?'':`<button type="button" class="sec" data-g="des">${t('deshacer')}</button>`}</div>`; // una reserva se anula desde la lista
  let o=cab+`<ol class="pasos ${COLG[g.t]}">${PASOS[g.t].map((k,i)=>`<li class="${i+1<g.s?'ya':i+1===g.s?'es':''}">${t(k)}</li>`).join('')}</ol>`,p=g.it[0]?.[0],n=g.it[0]?.[1];
  const dice=(k,...a)=>`<p class="orden1">${t(k,...a)}</p>`,sig=(k,x)=>`<div class="acc"><button type="button" class="bt" data-g="${x||'sig'}">${t(k)}</button></div>`,actual=()=>`<div class="bandeja"><div class="lin">${foto(DB.prod(p))}<span><b>${nomP(DB.prod(p))}</b>${g.it.length>1?`<small>${t('quedan',num(g.it.length))}</small>`:''}</span><em class="cu">${num(n)}</em></div></div>`,sugs=(a,f)=>a.length?`<div class="sugs">${a.map(([l,k])=>botonL(l,f(k))).join('')}</div>`:'';
  if(g.s===pasoCajas()){
    o+=dice({ing:'g_ing1',col:'g_col1',ven:'g_ven1',res:'g_res1',mov:'g_mov2'}[g.t]);
    if(g.t==='mov')o+=cajaSitio(g.a,'origen');
    if(g.it.length)o+=`<div class="bandeja"><small>${num(sumaG())} ${t('ud')}</small>${lineasG()}<p class="s" style="margin:8px 0">${t('varias')}</p></div>`+sig(g.t==='ven'?'aCoger':g.t==='res'?'sigue':g.t==='mov'?'aDonde2':'aGuardar');
    if(g.t==='ven')o+=vias(g.via);if(g.t==='ing')o+=deHoja();
    if(g.t==='mov'){const Q=DB.de(g.a).filter(([p])=>!g.it.some(x=>x[0]===p));if(Q.length)o+=`<h3>${t('hayAqui')}</h3>${Q.length>1||!g.it.length?`<button type="button" class="sec" data-g="todo">${t('todoEsto')}</button>`:''}${Q.map(([p])=>filaP(DB.prod(p),'data-el').replace(/<em>.*?<\/em>/,`<em>${num(DB.cuanto(g.a,p))} ${t('ud')}</em>`)).join('')}`}
  }else if((g.t==='ing'||g.t==='col')&&p)o+=dice('g_sitio')+actual()+sugs(sugiere(p),k=>k?t('yaHay',num(k)):t('libre'))+`<p class="s" style="margin-top:12px">${t('oTocar')}</p>`;
  else if(g.t==='ven'&&p){
    const C=coger(p),sn=DB.sin(p);o+=dice(C.length?'g_ven2':sn?'g_ven2s':'g_ven2n')+actual()+sugs(C.slice(0,6),k=>num(k)+' '+t('ud'))+(sn?`<button type="button" class="sec" data-g="sin" style="margin-top:12px">${t('cogidoSin',num(sn))}</button> `:'')+`<button type="button" class="sec" data-g="salta" style="margin-top:12px">${t('noAparece')}</button>`+vias(g.via);
  }else if(g.t==='res')o+=dice('g_res2')+`<form id="fref"><label class="l" for="ref">${t('refP')}<input type="text" id="ref" maxlength="80" autocomplete="off" value="${h(g.ref)}"></label><button class="bt">${t('reservar')}</button></form>`;
  else if(g.t==='mov')o+=g.s===1?dice('g_mov1'):cajaSitio(g.a,'origen')+`<div class="bandeja">${g.it.map(([p,n])=>`<div class="lin">${foto(DB.prod(p))}<b>${nomP(DB.prod(p))}</b><em class="cu">${num(n)}</em></div>`).join('')}</div>`+dice('g_mov3');
  else if(g.t==='enr'){
    if(g.s<3)o+=(g.a?cajaSitio(g.a,'pSitioA'):'')+dice(g.s===1?'g_enr1':'g_enr2');
    else{const col=(k,de,a)=>`<h3>${de} → ${a}</h3>${g[k].length?g[k].map(([p,n,no],i)=>`<label class="lin chk2">${foto(DB.prod(p))}<b>${num(n)} × ${nomP(DB.prod(p))}</b><input type="checkbox" data-ck="${k}${i}" ${no?'':'checked'}></label>`).join(''):`<p class="s">${t('vacioS')}</p>`}`;
      o+=dice('g_enr3')+`<ol class="como"><li>${t('c1',g.a)}</li><li>${t('c2',g.b,g.a)}</li><li>${t('c3',g.b)}</li></ol>`+col('la',g.a,g.b)+col('lb',g.b,g.a)+sig('hechoE')}
  }
  return o+(g.s>1?`<button type="button" class="volver" style="margin:10px 0 0" data-g="atras">${t('pasoAtras')}</button>`:'');
}
function trasG(){ // enlaza lo que solo existe en algunos pasos
  if($('fref')){$('fref').onsubmit=e=>{e.preventDefault();const v=$('ref').value.trim();if(!v){$('ref').focus();return di(t('faltaRef'),1)}g.ref=v;document.activeElement?.blur();reservaG()};$('ref').oninput=e=>{g.ref=e.target.value;grabaG()};if(!TACTIL)$('ref').focus()}
  for(const c of $('cuerpo').querySelectorAll('[data-ck]'))c.onchange=()=>{g[c.dataset.ck.slice(0,2)][+c.dataset.ck.slice(2)][2]=!c.checked;grabaG()};
}
function sumaCaja(p){const i=g.it.findIndex(x=>x[0]===p),n=i<0?0:g.it[i][1];if(i>=0)g.it.splice(i,1);g.it.push([p,n+1]);g.ult=p;g.base=n}
function cajaG(p){
  if(g.fin)empieza(g.t);
  if(g.t==='enr')return di(t(g.s<3?'ahoraSitio':'confirmaE'),1);
  if(g.t==='mov'&&g.s===1){const s=DB.sitios(p);if(s.length!==1)return di(t(s.length?'variosS':DB.sin(p)?'estaSin':'noEsta'),1);g.a=s[0][0];g.s=2}
  if(g.t==='mov'){const hay=DB.cuanto(g.a,p),ya=g.it.find(x=>x[0]===p)?.[1]||0;if(ya+1>hay)return di(t('noHay',g.a),1);g.s=2}
  else if(g.s===2&&g.t==='ven'&&g.it.some(x=>x[0]===p))return di(t('ahoraSitio'),1);else g.s=1;
  sumaCaja(p);eco=null;suena(DB.sinId(p)?'nuevo':'ok');pinG();
}
function cantidadG(k){
  const x=g.it.find(y=>y[0]===g.ult);if(!x||g.s!==pasoCajas())return di(t('sinCaja'),1);let n=g.base+k,mal='';
  if(g.t==='mov'){const m=DB.cuanto(g.a,x[0]);if(n>m){n=m;mal=t('soloHay',num(m))}}
  x[1]=n;eco=mal?{s:mal,mal:1}:{s:`${DB.prod(x[0]).t} × ${n}`};suena(mal?'mal':'ok');pinG();
}
// la misma clave al repetir: si la red falló después de guardar, no se guarda dos veces
const clave=()=>{if(!g.k){g.k=DB.id();grabaG()}return g.k};
let ocupG=false;const una=async f=>{if(ocupG)return;ocupG=true;try{await f();if(g)g.k=null}catch(e){console.warn(e);if(g&&e?.code!=='red')g.k=null;di(fallo(e),1)}finally{ocupG=false;grabaG();hacePins()}};
function sitioG(l){
  if(g.fin)return abreLoc(l);
  if(g.t==='ing'||g.t==='col')return una(async()=>{
    if(!g.it.length)return di(t('sinCaja'),1);const lote=g.it.slice(0,g.s===2?1:g.it.length),u=lote.reduce((a,x)=>a+x[1],0),de=lote.reduce((a,[p,n])=>a+(DB.sinId(p)||g.t==='ing'&&!g.ho?0:Math.max(0,n-DB.sin(p))),0);
    await DB.trabaja(g.t==='col'?'colocado':'entrada',lote.map(([p,n])=>[p,null,l,n]),clave(),g.t==='ing'?{hoja:!!g.ho}:{});g.it=g.it.slice(lote.length);g.n=(g.n||0)+u;g.de=(g.de||0)+de;grabaG();
    if(g.it.length){di(t('okLG',num(u),l));mira(l)}else{mira(l);fin(t('finG',num(g.n))+(g.t==='ing'&&!g.ho?' '+t('sumado')+(aTiendas().length?' '+t('yTiendas',aTiendas().join(' / ')):''):'')+(g.de?' '+t('sobra',num(g.de)):''))}
  });
  if(g.t==='ven'){if(!g.it.length)return di(t('sinCaja'),1);if(!g.via)return faltaVia();if(g.s===1)ordenaV();return una(()=>coge(l))}
  if(g.t==='res')return di(t('resSitio'),1);
  if(g.t==='mov'){
    if(g.s===1||(g.s===2&&!g.it.length)){if(!uds(l))return di(t('estaVacio',l),1);g.a=l;g.s=2;eco=null;suena('sitio');mira(l);return pinG()}
    if(l===g.a)return di(t('mismo'),1);
    return una(async()=>{const a=g.a,n=sumaG();await DB.trabaja('traslado',g.it.map(([p,n])=>[p,a,l,n]),clave());g.it=[];mira(l);fin(t('finM',num(n),a,l))});
  }
  if(g.t==='enr'){
    if(g.s===3)return di(t('confirmaE'),1);if(g.s===2&&l===g.a)return di(t('mismo'),1);
    if(g.s===1){g.a=l;g.s=2}else{if(!uds(l)&&!uds(g.a))return di(t('estaVacio',l),1);g.b=l;g.s=3;g.la=DB.de(g.a).map(x=>[...x]);g.lb=DB.de(l).map(x=>[...x])}
    eco=null;suena('sitio');mira(l);pinG();
  }
}
function ordenaV(){const o=Object.keys(locs()),k=p=>{const c=coger(p)[0];return c?o.indexOf(c[0]):999};g.it.sort((a,b)=>k(a[0])-k(b[0]));g.s=2} // recorrido por la casa
async function coge(l){ // sin l: aún no tenía sitio
  const[p,n]=g.it[0],hay=l?DB.paraCoger(p).find(x=>x[0]===l)?.[1]||0:DB.sin(p);if(!hay)return di(t('noHay',l||t('sinUbi')),1);const k=Math.min(n,hay);
  await DB.trabaja('venta',[[p,l,null,k]],clave(),{ref:g.ref,r:g.r,via:g.via});g.n=(g.n||0)+k;if(k===n)g.it.shift();else g.it[0][1]=n-k;g.k=null;grabaG();
  if(g.it.length){eco={s:t('okLS',num(k),l||t('sinUbi'))};suena('sitio');general();pinG()}else finV();
}
const faltaVia=()=>di(t('eligeV'),1);
const finV=()=>fin(t('finV',num(g.n))+' '+txVia(g.via)+(g.via==='DIRECT'?' '+t('precioH'):''));
const reservaG=()=>una(async()=>{const n=sumaG(),ref=g.ref;await DB.reserva(g.it.map(x=>x.slice(0,2)),ref,clave());g.it=[];fin(t('finR',num(n),ref))});
const enroqueG=()=>una(async()=>{
  await DB.trabaja('enroque',[['la',g.a,g.b],['lb',g.b,g.a]].flatMap(([k,de,a])=>g[k].filter(x=>!x[2]).map(([p,n])=>[p,de,a,n])),clave());
  general();fin(t('finE',g.a,g.b));
});
const ultimo=()=>una(async()=>{const u=DB.s.mov.find(o=>!o.x&&(!DB.per||o.q===DB.per.id)&&!['reserva','anulada','ido'].includes(o.tp));if(!u)return di(t('hisV'),1);await DB.deshace(u);if(g?.fin){g=null;modoE='menu'}di(`${t('deshecho')}: ${DB.prod(u.p).t}`)});
function botonG(k){
  if(k==='des')return ultimo();if(!g)return;eco=null;
  if(k==='atras'){if(g.t==='ven'||g.s===3&&g.t==='mov')g.s--;else if(g.t==='enr'){g.s--;if(g.s===1)g.a=null;g.b=null}else if(g.t==='mov'){g.s=1;g.a=null;g.it=[]}else g.s=1;general();return pinG()}
  if(k==='todo'){g.it=DB.de(g.a).map(x=>[...x]);g.ult=null;suena('ok');return pinG()}
  if(k==='sin')return g.via?una(()=>coge(null)):faltaVia();
  if(k==='salta'){g.it.shift();if(!g.it.length)return g.n?finV():empieza('menu');return pinG()}
  if(g.t==='enr')return g.s===3&&(g.la.some(x=>!x[2])||g.lb.some(x=>!x[2]))?enroqueG():di(t('nadaM'),1);
  if(!g.it.length)return di(t('sinCaja'),1);
  if(g.t==='ven'){if(!g.via)return faltaVia();ordenaV()}else g.s++;general();pinG();$('cuerpo').scrollTop=0;
}
function deshaceG(){ // tarjeta «deshacer»: primero la última caja leída; después, un paso atrás
  if(g.fin)return ultimo();
  if(g.s===pasoCajas()&&g.ult){const i=g.it.findIndex(y=>y[0]===g.ult);if(i>=0){if(g.base)g.it[i][1]=g.base;else g.it.splice(i,1)}g.ult=null;grabaG();return di(t('deshecho'))}
  if(g.s>1)return botonG('atras');return ultimo();
}
// sonidos: se trabaja mirando el libro, no la pantalla
let au;function suena(k){if(!son)return;try{au=au||new AudioContext();au.resume();const T=au.currentTime;({ok:[[1050,0,.09]],otra:[[1050,0,.06],[1050,.09,.06]],doble:[[420,0,.07]],nuevo:[[1050,0,.07],[1400,.1,.07]],sitio:[[660,0,.08],[990,.09,.12]],mal:[[210,0,.18],[170,.22,.26]]}[k]).forEach(([f,a,d])=>{const o=au.createOscillator(),g=au.createGain();o.type=k==='mal'?'square':'sine';o.frequency.value=f;g.gain.setValueAtTime(k==='mal'?.09:.2,T+a);g.gain.exponentialRampToValueAtTime(.001,T+a+d);o.connect(g).connect(au.destination);o.start(T+a);o.stop(T+a+d)})}catch{}}
const di=(s,mal,sn)=>{suena(mal?'mal':sn||'sitio');eco={s,mal};if(tab==='escanear')V.escanear()};
/* código nuevo: se escribe el número de set y Enter, una sola vez. Un cartón marrón tiene código propio y dice además cuántos trae.
   En el inventario la caja ya está contada: se puede seguir escaneando y ponerle nombre después */
const porUnir=()=>desconocido||(enInv()&&inv&&!inv.al&&!inv.cam&&inv.ult&&DB.sinId(inv.ult)&&!DB.buscando(inv.ult.slice(1))?inv.ult.slice(1):'');
// el catálogo no contesta ahora: la caja queda contada con su código y el nombre llega solo
const notaL=()=>{const k=enInv()&&inv&&!inv.al&&!inv.cam?inv.ult:enG()?g?.ult:'',x=k&&DB.sinId(k)?DB.luego(k.slice(1)):null;return x?`<div class="nota" id="nluego">${t(x.hoy?'luegoH':'luegoP',new Date(DB.mediaN()).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}))}</div>`:''};
/* Lo que está abierto en este aparato se pone al día solo: los códigos que ya tienen producto pasan a él
   y los que esperan respuesta se vuelven a preguntar */
function repasa(){
  if(!DB.vivo()||document.visibilityState!=='visible')return;
  const C=[...new Set([inv,g].flatMap(x=>(x?.it||[]).map(y=>y[0])).filter(k=>/^e\d{8,14}$/.test(k)))];if(!C.length)return;
  const ya=C.filter(k=>DB.alias(k)!==k);for(const k of ya)nombra(k.slice(1),DB.alias(k),DB.trae(k.slice(1)));if(ya.length)refresca();
  for(const c of DB.porPreguntar(C.map(k=>k.slice(1))).slice(0,2))DB.reconoce(c).then(p=>{if(p)nombra(c,p,DB.trae(c));refresca()});
}
setInterval(repasa,5000);
function cualVe(){const v=$('bv').value.trim();$('sv').innerHTML=v?encuentra(v).slice(0,12).map(p=>filaP(p,'data-vi')).join('')||(v.length>2?`<button type="button" class="fila" data-vn="${h(v)}"><span class="foto">+</span><span><b>${t('creaN',h(v))}</b><small>${t('creaS')}</small></span><em></em></button>`:''):''}
function cualEntra(e){
  if(e.key!=='Enter')return;e.preventDefault();const v=$('bv').value.trim();if(!v)return;
  if([v,azerty(v)].some(x=>/^(CMD|USR)-|\d{8}/i.test(x)||locs()[x.toUpperCase()])){$('bv').value='';return codigo(v)} // era el lector
  const T=DB.todos().filter(p=>p.set===v),y=T.filter(p=>DB.tot(p.id)),x=y.length?y:T;if(x.length===1)une(x[0].id);else cualVe();
}
function une(p){
  const c=porUnir(),u=Math.max(1,Math.min(200,Math.floor(+$('bu').value)||1));if(!c)return;
  haz(()=>DB.ean(c,p,u)).then(ok=>{if(!ok)return;if(desconocido){desconocido=null;ulC='';return codigo(c)}nombra(c,p,u);suena('ok');V.escanear()});
}
// lo ya leído con un código desconocido pasa a su producto; u: cuántos trae cada caja
function nombra(c,p,u=1){
  const k='e'+c;for(const x of[inv,g]){const it=x?.it,a=it?.find(y=>y[0]===k);if(!a)continue;a[1]*=u;
    const b=it.find(y=>y[0]===p),n=b?.[1]||0;if(b){b[1]+=a[1];it.splice(it.indexOf(a),1)}else a[0]=p;if(x.ult===k)x.ult=p,x.base=x.base*u+n}
  grabaI();grabaG();
}
// el cuadrado de LEGO (DataMatrix) es un código interno, distinto en cada caja: ni se cuenta ni se une a un set
const digito=c=>[...c].reverse().reduce((a,d,i)=>a+d*(i%2?3:1),0)%10===0;
const interno=s=>/^\d+$/.test(s)?s.length>14||s.length>8&&s.length<12||s.length>11&&!digito(s):s.length>4&&/\d/.test(s)&&!/[A-ZÀ-Ý]{3}/.test(s);
// un lector puede leer dos veces la misma etiqueta: lo repetido en menos de 1 s no cuenta y se avisa
const REPE=1000;let ulC='',ulT=0;
function repetido(c){const k=c.trim().toUpperCase(),n=Date.now(),si=k===ulC&&n-ulT<REPE;ulC=k;ulT=n;return si&&!/^(CMD-|USR-)/.test(azerty(k))&&!/^(CMD-|USR-)/.test(k)&&!/^\d{1,2}$/.test(k)}
async function codigo(c){
  if(!c.trim()||credencial(c))return;sugN='';
  if(tab==='escanear'&&repetido(c)){const p=resuelve(c).p||(inv?.ult&&DB.sinId(inv.ult)?inv.ult:'');suena('doble');eco={s:t('repe'),mas:p&&(enInv()&&inv?.ult===p||enG()&&g?.ult===p)?p:''};if(modoE==='menu'||modoE==='con')return;return V.escanear()}const m=MANDO[c.trim().toUpperCase()]||MANDO[azerty(c.trim())];desconocido=null;ext=false;
  if(enInv()||enG()){
    const x=/^(?:CMD-X)?(\d{1,2})$/.exec(c.trim().toUpperCase())||/^CMD-X(\d{1,2})$/.exec(azerty(c.trim()));if(x&&+x[1])return enG()?cantidadG(+x[1]):cantidadI(+x[1]);
    if(m==='des'&&enG()&&g)return deshaceG();
    if(m==='des'&&inv&&enInv()){if(inv.cam)inv.cam=false;else if(inv.al){inv.al=false;inv.sig=null}else if(inv.ult){const i=inv.it.findIndex(y=>y[0]===inv.ult);if(i>=0){if(inv.base)inv.it[i][1]=inv.base;else inv.it.splice(i,1)}inv.ult=null}grabaI();return di(t('deshecho'))}
  }
  if(m==='fin'&&enG())return botonG('sig');
  if(m==='fin')return inv?.al?di(t('decide'),1):inv?cierraI(null):di(t('primeroS'),1);
  if(m==='des')return ultimo();
  if(m){suena('ok');return empieza(m)}
  const r=resuelve(c);
  if(r.l){
    if(modoE==='inv'){if(!inv)return abreI(r.l);if(inv.al)return di(t('decide'),1);
      if(inv.cam){const v=inv.l;if(inv.s)deCero();inv.l=r.l;inv.cam=false;if(hecho(r.l)&&guardado(r.l).length)sumaS();grabaI();mira(r.l);return di(t('cambiado',v,r.l))}
      if(r.l===inv.l)return di(t('yaSitio',r.l));return cierraI(r.l)}
    return enG()?sitioG(r.l):abreLoc(r.l);
  }
  elige=r.el||null;if(r.el){eco=null;suena('nuevo');return V.escanear()}
  if(r.no&&interno(r.no))return di(t('internoL'),1);
  // el código de arriba de una caja exterior no dice qué set trae: no se cuenta, se pide el de abajo
  if(r.no&&r.cx===1&&(enInv()||enG())){desconocido=r.no;ext=true;eco=null;suena('mal');return V.escanear()}
  if(r.no&&(enInv()||enG()&&g.t==='col')&&/^\d{8,14}$/.test(r.no)){
    // se cuenta ya; el nombre llega en cuanto se encuentra
    const k='e'+r.no;DB.reconoce(r.no).then(p=>{if(p)nombra(r.no,p);if(tab==='escanear'&&!$('cod')?.value&&!$('bv')?.value)V.escanear()});
    enInv()?cajaI(k):cajaG(k);if(r.k)enInv()?cantidadI(r.k):cantidadG(r.k);return}
  if(r.no&&/[A-ZÀ-Ý]{3}/.test(r.no)){const x=encuentra(c).slice(0,12);if(x.length){elige=x.map(p=>p.id);eco=null;suena('nuevo');return V.escanear()}}
  // un número de set que la herramienta no tiene: se ofrece añadirlo ahí mismo
  if(r.no&&(enInv()||enG())&&/^\d{4,7}$/.test(r.no)){sugN=r.no;return di(t('noTengo',r.no),1)}
  if(r.no&&(enInv()||!/^\d{8,14}$/.test(r.no)))return di(t('nada'),1);
  if(r.no&&/^\d{12,13}$/.test(r.no)){eco={s:t('buscandoC')};if(tab==='escanear')V.escanear();const p=await DB.reconoce(r.no);if(p){await conProd(p);if(r.k)enG()&&cantidadG(r.k);return}}
  if(r.no){if(!/^[\w-]{3,40}$/.test(r.no)||/^\d-[A-Z]/.test(r.no))return di(t('nada'),1);desconocido=r.no;eco=null;suena('mal');return V.escanear()}
  await conProd(r.p);if(r.k)enInv()?cantidadI(r.k):enG()&&cantidadG(r.k);
  else if(r.cx&&enInv()&&inv?.ult===r.p){eco={s:t('extUno')};V.escanear()}
}
async function conProd(p){return enInv()?cajaI(p):enG()?cajaG(p):abreProd(p)}
// el lector escribe como un teclado: vale desde cualquier pantalla
let buf='',ult=0; // con Bluetooth hay pausas dentro de un código largo
addEventListener('keydown',e=>{
  if(/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)||e.ctrlKey||e.metaKey||e.altKey)return;const n=e.timeStamp;if(n-ult>500)buf='';ult=n;
  if(e.key==='Enter'){if(buf.length>4){e.preventDefault();const c=buf;buf='';if(credencial(c)||!$('quien').hidden)return;if(tab!=='escanear')ir('escanear');codigo(c)}}else if(e.key.length===1)buf+=e.key});
function camCierra(){if(!cam)return;clearTimeout(cam.i);cam.s.getTracks().forEach(x=>x.stop());cam=null;if(tab==='escanear')V.escanear()}
async function camAbre(){
  let s;try{s=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment',width:{ideal:1920},height:{ideal:1080}}})}catch{return di(t('camNo'),1)}
  const v=document.createElement('video');v.muted=v.playsInline=true;v.srcObject=s;const yo=cam={v,s};V.escanear();
  // una etiqueta cuenta una vez mientras siga a la vista
  const vi=new Map();let arr='',arrT=0;
  const visto=c=>{const n=Date.now(),a=vi.get(c)||0;vi.set(c,n);if(n-a<1500)return;navigator.vibrate?.(40);codigo(c)};
  // con las dos etiquetas de una caja exterior a la vista vale la de abajo; la de arriba sola espera un momento
  // la cámara a veces lee rayas a medias: un número con el dígito de control mal, o corto y desconocido, no vale
  const fiable=c=>{const x=gtin(c).c;return!/^\d{7,}$/.test(x)||(x.length>11&&x.length<15?digito(x):!!resuelve(c).p)};
  const elegido=T=>{
    const n=Date.now(),L=T.filter(fiable),G=L.map(c=>[c,gtin(c)]),b=G.find(x=>x[1].cx===2||x[1].k);if(b){arr='';arrT=n;return visto(b[0])}
    const o=G.find(x=>x[1].cx!==1);if(o)return visto(o[0]);if(!G.length)return;
    if(n-(vi.get(G[0][0])||0)<1500)return visto(G[0][0]);if(!arr&&n-arrT<1500){arrT=n;return}if(arr!==G[0][0]){arr=G[0][0];arrT=n}else if(n-arrT>1500){arr='';arrT=0;visto(G[0][0])}
  };
  let lee1;
  if('BarcodeDetector'in window){const d=new BarcodeDetector();lee1=async()=>(await d.detect(v)).map(x=>x.rawValue)}
  else{
    try{if(!window.ZXing)await new Promise((ok,no)=>{const x=document.createElement('script');x.src='vendor/zxing.min.js';x.onload=ok;x.onerror=no;document.head.append(x)})}catch{camCierra();return di(t('camNo'),1)}
    // este lector da un solo código por imagen: se mira entera y luego por franjas, para ver también el de abajo
    const Z=ZXing,l=new Z.MultiFormatReader(),z=document.createElement('canvas'),x=z.getContext('2d',{willReadFrequently:true});
    const FR=[[0,1],...Array.from({length:12},(_,i)=>[i*.075,.175])];
    lee1=async()=>{const w=v.videoWidth,a=v.videoHeight,R=new Set();if(!w)return[];
      for(const[y,k]of FR){z.width=w;z.height=Math.round(a*k);x.drawImage(v,0,a*y,w,z.height,0,0,w,z.height);
        try{R.add(l.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(z)))).getText())}catch{}
        await new Promise(r=>setTimeout(r));if(cam!==yo)return[]}
      return[...R]};
  }
  const sigue=async()=>{if(cam!==yo)return;try{const r=await lee1();if(cam===yo&&r.length)elegido(r)}catch{}yo.i=setTimeout(sigue,150)};sigue();
}

/* ---------- pedidos ---------- */
let hechos=lee('bwHechos',[]);
function ruta(){ // primero se vacían emergencia y temporal; después, por planta y habitación
  const P={Exceptional:0,Temporary:1,Fixed:2},R=[];
  for(const p in ped){let q=ped[p].n-(ped[p].ya||0);for(const[l,n]of DB.paraCoger(p).sort((a,b)=>P[L(a[0]).est]-P[L(b[0]).est]||a[1]-b[1])){if(q<=0)break;const k=Math.min(n,q);R.push({l,p,n:k});q-=k}}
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
const csv=()=>{const c=v=>{v=String(v);if(/^[=+\-@]/.test(v)&&isNaN(v))v="'"+v;return/[";\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v};return'\ufeff'+['location;floor;room;set;product;units',...Object.keys(locs()).flatMap(l=>DB.de(l).map(([p,n])=>{const q=DB.prod(p);return[l,L(l).f,L(l).room,q.set,q.t,n].map(c).join(';')})),...DB.sinLista().map(([p,n])=>{const q=DB.prod(p);return['?','','',q.set,q.t,n].map(c).join(';')})].join('\r\n')};
const desc={save:async({filename,data})=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/csv'}));a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}};

/* ---------- navegación ---------- */
function ir(k){if(cam&&k!=='escanear')camCierra();tab=k;sel=vuelta=null;filLoc='';if(k!=='historial')pega=null;const c=E.st.prod,m=c||E.st.loc;E.st.loc=E.st.prod=null;if(c)E.cajas();if(m)E.st.planta=-1;E.aplicar();if(m)E.encuadrar();hacePins();pinta();$('cuerpo').scrollTop=0}
function pinta(){
  document.documentElement.lang=IDI;$('tabs').innerHTML=['casa','productos','escanear','pedidos','historial'].map(k=>`<button role="tab" class="${{casa:'ro',productos:'am',escanear:'ve',pedidos:'az',historial:'f2'}[k]}" data-t="${k}" aria-selected="${k===tab}">${t(k)}</button>`).join('');
  $('pista').textContent=t('sub');$('septxt').innerHTML=`${t('separar')}<span class="lg"> ${t('plantas')}</span>`;$('corte').textContent=t('dentro');$('inicio').textContent=t('inicio');$('gentes').textContent=t(conG?'figNo':'figSi');
  $('plantas').innerHTML=[[-1,'todo'],[2,'atico'],[1,'primera'],[0,'baja']].map(([f,k])=>`<button type="button" class="lad ${f<0?'az':'f'+f}" data-f="${f}">${t(k)}</button>`).join('');marca();
  const m={ejemplo:'modoEj',local:'modoNo',lento:'modoLento'}[DB.modo]||(DB.puede===false?'modoVer':'');$('modo').hidden=!m;if(m)$('modot').textContent=t(m);$('modob').hidden=DB.modo!=='ejemplo';$('modob').textContent=t('salir');
  yoP();if(tab!=='escanear')document.body.classList.remove('trabaja');V[tab]();
}
$('tabs').onclick=e=>{const k=e.target.dataset.t;if(k)ir(k)};
$('modob').onclick=()=>{DB.ejemplo(false);inv=null;colaI=[];grabaI();g=null;grabaG();modoE='menu';ped={};hechos=[];grabaP();ir('casa')};
$('idioma').value=IDI;$('idioma').onchange=e=>{IDI=e.target.value;try{localStorage.bwIdioma=IDI}catch{}pinta();hacePins()};
const A={
  escanear:()=>{ir('escanear');empieza('inv')},sinub:()=>{ir('productos');filtro='sinu';pinta()},pegar:()=>{ir('historial');pega='';pinta()},ejemplo:()=>{if(colaI.length||inv?.it.length||g?.it?.length)return avisa(t('antesAcaba'));inv=null;colaI=[];grabaI();g=null;grabaG();modoE='menu';DB.ejemplo(true);ir('casa')},nuevo:()=>{sel='+';pinta()},
  volver:()=>{if(pega!==null){pega=null;return pinta()}const v=vuelta;vuelta=null;if(v)return v.tab==='casa'?abreLoc(v.sel):abreProd(v.sel);sel=null;const c=E.st.prod;E.st.prod=E.st.loc=null;if(c)E.cajas();E.aplicar();E.encuadrar();hacePins();pinta()},
  vaciar:()=>{ped={};hechos=[];grabaP();pinta()},csv:()=>desc.save({filename:'brickworld-stock.csv',data:csv()}).catch(()=>{}),copiar:()=>navigator.clipboard.writeText(csv().slice(1)).then(()=>avisa(t('copiado')),()=>{})};
$('cuerpo').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.a)A[d.a]();else if(d.l)abreLoc(d.l);else if(d.p)abreProd(d.p);else if('fl'in d){filLoc=d.fl;pinta();$('cuerpo').scrollTop=0}
  else if('fq'in d){filQ=d.fq;pinta()}
  else if(d.f){filtro=d.f;pinta()}else if(d.in){if(d.in==='fin')cierraI(null);else if(d.in==='si')cierraI(null,true);else if(d.in==='cam'){inv.cam=true;eco=null;grabaI();pinta()}else if(d.in==='nocam'){inv.cam=false;grabaI();pinta()}else if(d.in==='reabre'){const l=ultC;ultC=null;abreI(l)}else if(d.in==='suma'||d.in==='cero'){d.in==='suma'?sumaS():deCero();eco=null;grabaI();pinta()}else if(d.in==='mas'){inv.al=false;sumaS();cierraI(null)}else if(d.in==='no'){inv.al=false;inv.sig=null;eco=null;grabaI();pinta()}else if(d.in==='reint')envia();else if(Date.now()-segura<5000){segura=0;haz(()=>DB.ronda()).then(()=>pinta())}else{segura=Date.now();pinta()}}
  else if(d.ide)haz(()=>DB.identifica(sel.slice(1),d.ide,Math.max(1,Math.min(200,Math.floor(+$('bu').value)||1))),t('listo')).then(ok=>ok&&abreProd(d.ide));
  else if(d.m)empieza(d.m);else if(d.g)botonG(d.g);else if(d.gp)empieza(d.gp,d.gp==='mov'?{}:{it:[[sel,1]],ult:sel});
  else if(d.re){const x=DB.s.res.find(o=>o.id===d.re);if(x)empieza('ven',{s:2,it:[[x.p,x.n]],r:x.id,ref:x.ref})}
  else if(d.ra){if(nueva!==d.ra){nueva=d.ra;pinta()}else{nueva=0;const x=DB.s.res.find(o=>o.id===d.ra);if(x)haz(()=>DB.anula(x.id),t('anulada'))}}
  else if(d.son){son=!son;graba('bwSon',son);suena('ok');pinta()}
  else if(d.mas){const c=ulC;eco=null;ulC='';codigo(c)}
  else if(d.sl)codigo(d.sl);
  else if(d.ad){fSug='';$('ba').value='';b.blur();haz(()=>DB.opera('colocado',d.ad,null,sel,1),t('okG',DB.prod(d.ad).t,sel))}
  else if(d.cn){sugN='';const v=d.cn.trim(),m=/(?:^|\s)(\d{3,7})$/.exec(v);let k;haz(async()=>{k=await DB.crea({t:v,set:m?m[1]:'',e:0})}).then(ok=>ok&&conProd(k))}
  else if(d.el){elige=null;conProd(d.el)}
  else if(d.vi)une(d.vi);
  else if(d.vn){const v=d.vn.trim(),m=/(?:^|\s)(\d{3,7})$/.exec(v);let k;haz(async()=>{k=await DB.crea({t:v,set:m?m[1]:'',e:0})}).then(ok=>ok&&une(k))}
  else if(d.pe){aPed(d.pe);if(tab==='pedidos')pinta();else avisa(t('listo'))}
  else if(d.mv){fMov=fMov===d.mv?null:d.mv;pinta()}else if(d.de)haz(()=>DB.ean(d.de,''));
  else if(d.un){b.disabled=true;haz(()=>DB.deshace(DB.s.mov.find(m=>m.id===d.un))).then(()=>b.disabled=false)}
  else if(d.via){if(tab==='pedidos')pedVia=d.via;else if(g){g.via=d.via;eco=null;grabaG()}pinta()}
  else if(d.ho){if(g){g.ho=+d.ho;grabaG()}pinta()}
  else if(d.rec){const[l,p,n,on]=d.rec.split('|'),via=on||pedVia;if(!via){suena('mal');return avisa(t('eligeV'))}b.disabled=true;haz(()=>DB.opera('venta',p,l,null,+n,{via})).then(ok=>{if(ok&&ped[p]){ped[p].ya=(ped[p].ya||0)+ +n;hechos.push({l,p,n:+n});grabaP()}if(tab==='pedidos')pinta()})}
  else if(d.s){const i=b.parentNode.querySelector('input');i.value=Math.max(0,+i.value+ +d.s);cambia(i,500)}
};
$('cuerpo').addEventListener('change',e=>{if(e.target.matches('.paso input'))cambia(e.target,0)});
// los toques seguidos en + y − se juntan en un solo recuento
const pend={};
function cambia(i,ms){
  // el lector ha escrito en una casilla de cantidad: es una etiqueta, no un número
  if(i.validity?.badInput){pinta();return di(t('internoL'),1)}if(/^\d{8,}$/.test(i.value)){const c=i.value;i.blur();pinta();return tab==='escanear'?codigo(c):di(t('internoL'),1)}
  const{k,id}=i.dataset,n=Math.max(0,Math.floor(+i.value||0));
  if(k==='g'){const x=g?.it.find(y=>y[0]===id);if(x){const m=g.t==='mov'?DB.cuanto(g.a,id):1e5;if(n)x[1]=Math.min(n,m);else g.it=g.it.filter(y=>y!==x);g.ult=null;grabaG()}return ms?pinta():setTimeout(pinta)}
  if(k==='c'){const x=inv?.it.find(y=>y[0]===id);if(x){if(n)x[1]=n;else inv.it=inv.it.filter(y=>y!==x);inv.ult=null;grabaI()}return ms?pinta():setTimeout(pinta)}
  if(k==='o'){if(n>(ped[id]?.ya||0))ped[id]={...ped[id],n};else delete ped[id];grabaP();return pinta()}
  clearTimeout(pend[id]);pend[id]=setTimeout(()=>{const[l,p]=id.split('~');haz(()=>DB.recuento(l,p,n)).finally(()=>{delete pend[id];refresca()});},ms)}
function ocupado(){const a=document.activeElement;return Object.keys(pend).length||(a&&$('cuerpo').contains(a)&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)&&a.id!=='cod')}
let rt;function refresca(){cancelAnimationFrame(rt);rt=requestAnimationFrame(()=>{E.cajas();hacePins();
  if(ocupado()){if($('lp'))listaP();else ocu=true;return}ocu=false;const y=$('cuerpo').scrollTop,det=$('cuerpo').querySelector('details')?.open,cv=$('cod')?.value;pinta();if(det&&$('cuerpo').querySelector('details'))$('cuerpo').querySelector('details').open=true;if(cv&&$('cod')){$('cod').value=cv;$('cod').oninput({target:$('cod')})}$('cuerpo').scrollTop=y})}
let ocu=false;$('cuerpo').addEventListener('focusout',()=>setTimeout(()=>ocu&&!ocupado()&&refresca(),60));

/* ---------- quién trabaja ----------
   el acceso lo da la cuenta de la herramienta; el nombre dice quién hace cada cosa en un aparato compartido */
const COLP=['ro','az','ve','am','f0','f2','ne','gr'],OCIO=30*6e4;let mira1=false,alta=null,editaP=false,visto=Date.now(),grabado=0;
const ini=n=>[...n.trim()][0]?.toUpperCase()||'?';
function entra(k){const x=DB.s.per[k];if(!x)return;DB.entra({id:k,n:x.n});mira1=false;alta=null;editaP=false;visto=Date.now();graba('bwPersona',{id:k,n:x.n,at:visto});$('quien').hidden=true;suena('sitio');yoP();DB.presente(k,{at:visto});avisa(t('hola',x.n));if(colaI.length)envia();refresca()}
function sal(){if(DB.per)DB.presente(DB.per.id,{at:0});DB.entra(null);graba('bwPersona',null);mira1=false;yoP();quien()}
function yoP(){const b=$('yo'),p=DB.per,v=DB.vivo()&&DB.puede!==false;b.hidden=!v&&!p;b.textContent=p?p.n:t('entrar');b.title=t('cambiaP')}
function quien(){
  const P=Object.entries(DB.s.per).sort((a,b)=>a[0]-b[0]),libre=[...Array(20).keys()].map(i=>String(i+1)).find(i=>!DB.s.per[i]);
  if(!P.length&&!alta)alta=libre;
  $('quien').innerHTML=`<div class="qc"><img src="logo.png" alt="Brickworld"><h2 id="qt">${t(alta?'nuevaP':'quienEres')}</h2>
  ${alta?`<form id="falta2"><label class="l" for="pn">${t('tuNombre')}<input type="text" id="pn" maxlength="40" autocomplete="off" required></label><p class="s">${t('credN',alta)}</p><div class="acc"><button class="bt">${t('entrar')}</button>${P.length?`<button type="button" class="sec" data-qx="volver">${t('volver')}</button>`:''}</div></form>`
  :`<div class="gente">${P.map(([k,x])=>`<button type="button" class="${COLP[(k-1)%COLP.length]}" data-qk="${h(k)}"><i>${editaP?'×':h(ini(x.n))}</i><b>${h(x.n)}</b></button>`).join('')}</div><p class="s">${t(editaP?'borraP':'oCred')}</p><div class="acc">${libre?`<button type="button" class="sec" data-qx="alta">${t('anadeP')}</button>`:''}<button type="button" class="sec" data-qx="edita">${t(editaP?'listoP':'quitar')}</button></div>`}
  <button type="button" class="volver" data-qx="mirar">${t('soloMirar')}</button></div>`;
  $('quien').hidden=false;
  if($('falta2')){$('falta2').onsubmit=e=>{e.preventDefault();const n=$('pn').value.trim(),k=alta;if(credencial(n))return; // el lector escribe la credencial en el campo del nombre
    if(/^CMD-/i.test(n)||/^CMD-/i.test(azerty(n))||locs()[n.toUpperCase()]){$('pn').value='';return}if(n)haz(()=>DB.persona(k,n)).then(ok=>ok&&entra(k))};$('pn').focus()}
}
let seguroP='';$('quien').onclick=e=>{const b=e.target.closest('button');if(!b)return;const d=b.dataset;
  if(d.qk){if(!editaP)return entra(d.qk);if(seguroP!==d.qk){seguroP=d.qk;b.querySelector('b').textContent=t('seguroC');return}seguroP='';haz(()=>DB.persona(d.qk,'')).then(quien)}
  else if(d.qx==='alta'){alta=[...Array(20).keys()].map(i=>String(i+1)).find(i=>!DB.s.per[i]);quien()}
  else if(d.qx==='volver'){alta=null;quien()}else if(d.qx==='edita'){editaP=!editaP;seguroP='';quien()}
  else if(d.qx==='mirar'){mira1=true;alta=null;$('quien').hidden=true}};
$('yo').onclick=()=>{alta=null;editaP=false;quien()};
function credencial(c){const m=/^USR-(\d{1,2})$/.exec(c.trim().toUpperCase())||/^USR-(\d{1,2})$/.exec(azerty(c.trim()));if(!m)return false;const k=String(+m[1]);if(DB.s.per[k])entra(k);else if(+k>0&&+k<=20){alta=k;quien()}return true}
// recuerda a la persona en este aparato y la olvida tras media hora sin uso
function vigila(){
  if(!DB.vivo()||DB.modo!=='listo'||DB.puede===false)return yoP();
  if(!DB.per&&!vigila.hecho){const p=lee('bwPersona',null);if(p?.id&&Date.now()-p.at<OCIO&&DB.s.per[p.id])DB.entra({id:p.id,n:DB.s.per[p.id].n})}
  vigila.hecho=true;yoP();if(!DB.per&&!mira1&&$('quien').hidden)quien();
}
for(const x of['pointerdown','keydown'])addEventListener(x,()=>{const n=Date.now();if(DB.per&&DB.vivo()&&n-visto>OCIO){visto=n;return sal()}visto=n;if(DB.per&&n-grabado>6e4){grabado=n;graba('bwPersona',{...DB.per,at:n});if(DB.vivo()&&n-(DB.s.per[DB.per.id]?.at||0)>4*6e4)DB.presente(DB.per.id,{at:n})}},true);
// una figura por persona con la sesión abierta; si no hay nadie, pasea el reparto completo
function equipo(){const n=Date.now();FIGURAS.equipo(Object.entries(DB.s.per).filter(([k,x])=>k===DB.per?.id&&DB.vivo()||x.at&&n-x.at<OCIO).map(([k,x])=>({id:k,n:x.n,l:x.l,yo:k===DB.per?.id})));E.toca()}
setInterval(()=>FIGURAS.lista&&equipo(),30000);
let perOk=0;const cambio=()=>{repasa();refresca();equipo();clearTimeout(perOk);perOk=setTimeout(vigila,vigila.hecho?0:700)};DB.alCambiar(cambio);

/* ---------- arranque ---------- */
async function arranca(){
  $('cargax').textContent=t('cargando');
  try{
    const c=await DB.carga();if(!c){top.location.href='/house';return}
    Object.assign(HAB,c.hab);E.init();E.separar(.5);E.montar(c);E.encuadrar();E.arte(FOTOS.arte);
    pinta();hacePins();$('carga').hidden=true;
  }catch(e){console.error(e);$('cargax').textContent=t('fallo');return}
  if(colaI.length)setTimeout(envia,4000);
  DB.conecta().catch(e=>console.warn(e));
}
arranca();
}
