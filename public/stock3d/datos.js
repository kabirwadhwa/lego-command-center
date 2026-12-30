// Datos: lee y guarda en la herramienta (/api/stock3d). Las cajas y sus sitios son los mismos que en Locations.
// Cada cambio tiene también su efecto aquí, para verlo al momento; el modo de ejemplo solo usa ese efecto.
const DB=(()=>{
const API='/api/stock3d',CADA=5000;
const TIPOS={STORE:'colocado',ARRIVED:'entrada',TAKE_OUT:'salida',SALE:'venta',MOVE:'traslado',SWAP:'enroque',COUNT:'recuento',LEFT:'ido',RESERVE:'reserva',CANCEL:'anulada'};
const OPS=Object.fromEntries(Object.entries(TIPOS).map(([k,v])=>[v,k]));
let modo='cargando',oy=()=>{},cola=Promise.resolve(),cat=new Map(),fecha='',etag='',turno=0,pide=null,per=null,puede=null,tn={at:0,q:{},s:{}},sku={},nombres='';
const nuevo=()=>({q:new Map(),mov:[],lug:{},ean:{},uds:{},aj:{},enStock:{},res:[],per:{},ido:[],mano:false,tnd:{on:[],open:[]}});
let real=nuevo(),S=real;
const pon=(l,p,n)=>{let m=S.q.get(l);if(!m)S.q.set(l,m=new Map());if(n>0)m.set(p,n);else m.delete(p)};
const ent=v=>Math.max(0,Math.min(99999,Math.floor(Number(v)||0)));
const de=l=>[...(S.q.get(l)||[])],cuanto=(l,p)=>S.q.get(l)?.get(p)||0;
const total=p=>{let n=0;for(const m of S.q.values())n+=m.get(p)||0;return n};
const sitios=p=>[...S.q].filter(([,m])=>m.has(p)).map(([l,m])=>[l,m.get(p)]);
// el stock lo dicen la hoja y las tiendas; «sin sitio» es la parte que nadie ha contado ni colocado todavía
const enStock=p=>S.enStock[p]||0,sin=p=>Math.max(0,enStock(p)-total(p)),tot=p=>total(p)+sin(p);
function sinLista(){const c={};for(const m of S.q.values())for(const[p,n]of m)c[p]=(c[p]||0)+n;return Object.entries(S.enStock).map(([p,n])=>[p,n-(c[p]||0)]).filter(x=>x[1]>0)}
// cajas ya descontadas (un pedido de la tienda) que aún hay que coger de su sitio
const ido=(l,p)=>S.ido.reduce((a,x)=>a+(x[0]===l&&x[1]===p?x[2]:0),0);
const paraCoger=p=>[...new Set([...sitios(p).map(x=>x[0]),...S.ido.filter(x=>x[1]===p&&E.locs[x[0]]).map(x=>x[0])])].map(l=>[l,cuanto(l,p)+ido(l,p)]);
const reservado=(p,menos)=>S.res.reduce((a,x)=>a+(x.p===p&&x.id!==menos?x.n:0),0);
// «e» + código de barras: caja contada cuyo producto aún no se conoce
const sinId=p=>/^e\d{8,14}$/.test(p)&&!S.ean[p.slice(1)],alias=p=>/^e\d{8,14}$/.test(p)&&S.ean[p.slice(1)]||p;
const prod0=p=>sinId(p)?{id:p,t:t('sinId',p.slice(1)),set:'',e:0}:cat.get(p)||{id:p,t:p,set:'',e:0},prod=q=>prod0(alias(q));
const todos=()=>[...cat.values()];
const id=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,10).padEnd(8,'0');

async function pregunta(url,o){
  let r;try{r=await fetch(url,{cache:'no-store',...o})}catch{throw{code:'red'}}
  if(r.status===401){top.location.href='/login';throw{code:'red'}}
  if(r.status===304)return null;
  const j=await r.json().catch(()=>({}));
  if(!r.ok)throw{code:j.code==='FORBIDDEN'?'invalid_argument':j.code||'red',msg:r.status===409?j.error:''};
  return{j,etag:r.headers.get('etag')||''};
}
// plano de la casa y productos
async function carga(){
  const{j}=await pregunta(API+'?part=catalog');cat=new Map(j.products.map(p=>[p.id,p]));nombres=j.names;fecha=j.shopDate;sku=Object.fromEntries(j.products.map(p=>[p.sku,p.id]));
  tn={at:fecha?+new Date(fecha):0,q:Object.fromEntries(j.products.filter(p=>p.shop!==null).map(p=>[p.id,p.shop])),s:Object.fromEntries(j.products.map(p=>[p.id,p.sku]))};
  return j.plan;
}
async function refresca(){
  const n=turno,antes=modo,r=await pregunta(API,{headers:etag?{'If-None-Match':etag}:{}});
  if(n!==turno)return; // se guardó algo mientras tanto: esta respuesta ya es antigua
  modo='listo';if(!r){if(antes!==modo)oy();return}
  etag=r.etag;const j=r.j;puede=j.canEdit;
  const vista=S;S=real;real.q=new Map();for(const[l,p,k]of j.stock)if(E.locs[l])pon(l,p,ent(k));S=vista;
  Object.assign(real,{lug:j.places,ean:j.codes,uds:j.units,enStock:j.onHand,res:j.reservations,per:j.people,ido:j.toPick,mano:j.byHand,tnd:j.shops,aj:{inventario:{desde:j.countStartedAt}},mov:j.moves.map(m=>({...m,q:String(m.q),tp:TIPOS[m.tp]||m.tp}))});
  // un set nuevo o con otro nombre: se vuelve a leer el catálogo
  if(j.names!==nombres)await carga().catch(()=>{});
  oy();
}
const pronto=(ms=250)=>{clearTimeout(pide);pide=setTimeout(vuelta,ms)};
async function vuelta(){
  if(document.visibilityState==='visible')try{await refresca()}catch(e){console.warn(e);if(modo!=='local'){modo='local';oy()}}
  pronto(CADA);
}
function conecta(){
  const lento=setTimeout(()=>{if(modo==='cargando'){modo='lento';oy()}},10000);
  document.addEventListener('visibilitychange',()=>document.visibilityState==='visible'&&pronto(0));
  return vuelta().finally(()=>clearTimeout(lento));
}

// en fila: dos toques seguidos no se pisan
const fila=f=>{const r=cola.then(f);cola=r.catch(()=>{});return r};
const vivo=()=>S===real&&modo==='listo';
// quién está trabajando en este aparato; sin nombre no se guarda nada
const espera=()=>{if(S!==real)return;if(modo==='cargando'||modo==='lento')throw{code:'espera'};if(!per&&puede!==false)throw{code:'quien'}};
const manda=(op,v,hecho,libre)=>fila(async()=>{
  if(!libre)espera();
  if(S!==real){const r=hecho?.();oy();return r}
  turno++;
  try{const{j}=await pregunta(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({person:per?+per.id:null,...v,op})});hecho?.(j.data);return j.data}
  finally{turno++;etag='';oy();pronto()}
});
const nohay=l=>e=>{throw e?.code==='NONE_LEFT'?{code:'nohay',l}:e};
const apunta=m=>{S.mov=[{id:id(),q:per?.id||'',qn:per?.n||'',a:'',b:'',at:Date.now(),...m},...S.mov].slice(0,200)};

/* Guarda una tarea entera, o nada. its: [[producto, origen, destino, unidades]]. Con la misma clave k no se guarda dos veces */
function trabaja(tp,its,k=id(),x={}){
  if(S!==real)for(const[p,a,,n]of its)if(a&&cuanto(a,p)<n)return Promise.reject({code:'nohay',l:a});
  return manda('work',{id:k,type:OPS[tp],lines:its.map(([item,from,to,quantity])=>({item,from:from||null,to:to||null,quantity})),reference:x.ref,reservation:x.r,channel:x.via,inSheet:x.hoja},()=>{
    for(const[p,a,b,n]of its){
      // lo que llega suma stock y una venta directa lo resta; un pedido de una tienda lo resta él solo, salvo en pausa (S.mano)
      const st=sinId(p)?0:tp==='entrada'&&!x.hoja?n:tp==='venta'&&(x.via==='DIRECT'||S.mano)?-Math.min(n,enStock(p)):0;if(st)S.enStock={...S.enStock,[p]:enStock(p)+st};
      let ya=0;if(tp==='venta'&&a&&x.via!=='DIRECT')S.ido=S.ido.map(o=>{const c=o[0]===a&&o[1]===p?Math.min(o[2],n-ya):0;ya+=c;return[o[0],o[1],o[2]-c]}).filter(o=>o[2]);
      if(a)pon(a,p,cuanto(a,p)-n+ya);if(b)pon(b,p,cuanto(b,p)+n);apunta({tp:x.hoja?'colocado':tp,p,a:a||'',b:b||'',n,g:k,ref:x.ref||'',via:x.via||'',st});
      const l=b||a;if(per&&l&&S.per[per.id])S.per={...S.per,[per.id]:{...S.per[per.id],at:Date.now(),l}};
    }
    if(x.r)S.res=S.res.map(o=>o.id===x.r?{...o,n:o.n-its.reduce((a,i)=>a+i[3],0)}:o).filter(o=>o.n>0);
  }).catch(nohay([...new Set(its.map(i=>i[1]).filter(Boolean))].join(' / ')));
}
const opera=(tp,p,a,b,n,x)=>trabaja(tp,[[p,a,b,n]],undefined,x);
const reserva=(its,ref,k)=>manda('reserve',{id:k,items:its,reference:ref},()=>{for(const[p,n]of its){S.res=[...S.res,{id:id(),p,n,ref,at:Date.now(),qn:per?.n||''}];apunta({tp:'reserva',p,n,ref,g:k})}});
const anula=k=>manda('cancel',{id:k},()=>{const x=S.res.find(o=>o.id===k);if(!x)return;S.res=S.res.filter(o=>o!==x);apunta({tp:'anulada',p:x.p,n:x.n,ref:x.ref})});
const pone=(l,p,n)=>{const an=cuanto(l,p);pon(l,p,n);if(an!==n)apunta({tp:'recuento',p,a:l,b:l,n,an})};
const recuento=(l,p,n)=>manda('count',{location:l,items:[[p,ent(n)]],whole:false},()=>pone(l,p,ent(n)));
// recuento de un sitio: lo contado sustituye a lo que constaba. Repetirlo da el mismo resultado
const cuenta=(l,its,x={})=>manda('count',{location:l,items:its,whole:true,...(x.q?{person:+x.q}:{})},()=>{
  const m=new Map(de(l).map(([p])=>[p,0]));for(const[p,n]of its)m.set(alias(p),(m.get(alias(p))||0)+n*(alias(p)!==p&&S.uds[p.slice(1)]||1));for(const[p,n]of m)pone(l,p,n);
  S.lug={...S.lug,[l]:{cap:0,nota:'',ver:false,...S.lug[l],inv:Date.now(),qn:x.qn||per?.n||''}}});
// une un código desconocido con su producto y pasa allí todo lo contado
// k: unidades que trae la caja (un cartón marrón lleva varias)
const identifica=(c,p,k=1)=>manda('identify',{barcode:c,item:p,units:k},()=>{for(const[l,n]of sitios('e'+c)){pon(l,p,cuanto(l,p)+n*k);pon(l,'e'+c,0)}S.ean={...S.ean,[c]:p};if(k>1)S.uds={...S.uds,[c]:k}});
// código de fábrica desconocido: la herramienta lo busca en el catálogo de LEGO y lo recuerda. Devuelve el producto, o null
// luego: el catálogo no pudo contestar; se le vuelve a preguntar solo. nadie: no lo conoce
const buscando=new Map(),luego=new Map(),nadie=new Set();
const mediaN=()=>new Date().setUTCHours(24,0,15,0);
const aplaza=(c,hoy)=>luego.set(c,{hoy,at:hoy?Math.min(Date.now()+3e5,mediaN()):Date.now()+2e4});
const porPreguntar=a=>a.filter(c=>/^\d{12,13}$/.test(c)&&!S.ean[c]&&!nadie.has(c)&&!buscando.has(c)&&(luego.get(c)?.at||0)<=Date.now());
function reconoce(c){
  if(!vivo()||!/^\d{12,13}$/.test(c))return Promise.resolve(null);if(S.ean[c])return Promise.resolve(S.ean[c]);if(buscando.has(c))return buscando.get(c);
  const r=pregunta(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'recognise',barcode:c})}).then(async({j})=>{
    const e=j.data?.status;if(e==='LATER'){aplaza(c,j.data.today);return null}luego.delete(c);if(e!=='FOUND'){nadie.add(c);return null}if(!cat.has(j.data.item))await carga();real.ean={...real.ean,[c]:j.data.item};etag='';pronto();return j.data.item;
  }).catch(e=>{console.warn(e);if(!real.ean[c])aplaza(c,false);return null}).finally(()=>buscando.delete(c));
  buscando.set(c,r);return r;
}
const deshace=m=>manda('undo',{id:m.id},()=>{
  const G=S.mov.filter(o=>!o.x&&(o.id===m.id||m.g&&o.g===m.g));
  if(S!==real)for(const o of G)if(o.tp==='recuento')pon(o.a,o.p,ent(cuanto(o.a,o.p)-o.n+o.an));else{if(o.a)pon(o.a,o.p,cuanto(o.a,o.p)+o.n);if(o.b)pon(o.b,o.p,ent(cuanto(o.b,o.p)-o.n));if(o.st)S.enStock={...S.enStock,[o.p]:Math.max(0,enStock(o.p)-o.st)}}
  S.mov=S.mov.map(o=>G.includes(o)?{...o,x:true}:o);
}).catch(nohay(m.b));

// personas: el número es el de su credencial
const persona=(k,n)=>manda('person',{id:+k,name:n||''},()=>{const o={...S.per};if(n)o[k]={n,at:Date.now(),l:''};else delete o[k];S.per=o},true);
const presente=(k,x)=>S===real&&S.per[k]?manda('presence',{id:+k,working:x.at>0},()=>{if(S.per[k])S.per={...S.per,[k]:{...S.per[k],...x}}},true).catch(e=>console.warn(e)):null;

// ejemplo: reparto inventado, solo en memoria, para practicar
function ejemplo(si){
  if(!si){S=real;return oy()}
  S=nuevo();S.ean=real.ean;S.uds=real.uds;const az=n=>Math.floor(Math.random()*n),ps=[...cat.keys()];if(!ps.length)return oy();
  for(const l in E.locs){const k=E.locs[l],suelo=k.l.tipo==='Floor zone';if(az(10)<(k.l.est==='Exceptional'?6:1))continue;
    const n=2+az(suelo?5:8);for(let i=0;i<n;i++)pon(l,ps[az(ps.length)],1+az(k.l.est==='Exceptional'?3:suelo?9:5))}
  for(const m of S.q.values())for(const[p,n]of m)S.enStock[p]=(S.enStock[p]||0)+n;
  for(let i=0;i<40;i++){const p=ps[az(ps.length)];S.enStock[p]=(S.enStock[p]||0)+1+az(6)}
  const v=[...S.q.values()].flatMap(m=>[...m]).filter(x=>x[1]>2);for(const[i,ref]of[[3,'#1042'],[40,'#1047']])if(v[i])S.res.push({id:'ej'+i,p:v[i][0],n:1,ref,at:Date.now()-864e5,qn:''});
  oy();
}
return{carga,conecta,de,cuanto,total,sin,sinLista,tot,enStock,paraCoger,reservado,sitios,prod,todos,trabaja,opera,reserva,anula,recuento,cuenta,identifica,reconoce,sinId,alias,deshace,persona,presente,ejemplo,id,vivo,
  entra:x=>{per=x},get per(){return per},get puede(){return puede},get tn(){return tn},get sku(){return sku},
  ronda:()=>manda('round',{},()=>S.aj={inventario:{desde:Date.now()}}),
  lugar:(k,v)=>manda('place',{location:k,...v},()=>S.lug={...S.lug,[k]:{inv:0,...S.lug[k],...v}}),
  trae:c=>S.uds[c]||1,buscando:c=>buscando.has(c),luego:c=>S.ean[c]?null:luego.get(c),porPreguntar,mediaN,
  ean:(k,p,u)=>p?identifica(k,p,u):manda('unlink',{barcode:k},()=>{const o={...S.ean};delete o[k];S.ean=o}),
  crea:async v=>{if(S!==real){const k='x'+id();cat.set(k,{id:k,t:v.t,set:v.set,sku:'',e:0,shop:null});return k}const k=await manda('create',{name:v.t,setNumber:v.set});await carga();return k},
  get s(){return S},get modo(){return S!==real?'ejemplo':modo},get fecha(){return fecha},alCambiar:f=>oy=f};
})();
