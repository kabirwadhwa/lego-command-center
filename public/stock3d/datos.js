// Datos: lee y guarda en la herramienta (/api/stock3d). Las cajas y sus sitios son los mismos que en Locations.
const DB=(()=>{
const API='/api/stock3d',CADA=10000,TIPOS={STORE:'entrada',TAKE_OUT:'salida',MOVE:'traslado',COUNT:'recuento',LEFT:'ido'};
let modo='cargando',oy=()=>{},cola=Promise.resolve(),cat=new Map(),fecha='',yo='',etag='',turno=0,pide=null;
const S={q:new Map(),mov:[],lug:{},ean:{},sku:{},aj:{},enStock:{}};
const pon=(l,p,n)=>{let m=S.q.get(l);if(!m)S.q.set(l,m=new Map());if(n>0)m.set(p,n);else m.delete(p)};
const ent=v=>Math.max(0,Math.min(99999,Math.floor(Number(v)||0)));
const de=l=>[...(S.q.get(l)||[])],cuanto=(l,p)=>S.q.get(l)?.get(p)||0;
const total=p=>{let n=0;for(const m of S.q.values())n+=m.get(p)||0;return n};
const sitios=p=>[...S.q].filter(([,m])=>m.has(p)).map(([l,m])=>[l,m.get(p)]);
// «e» + código de barras: caja contada cuyo producto aún no se conoce
const sinId=p=>/^e\d{8,14}$/.test(p)&&!S.ean[p.slice(1)],alias=p=>/^e\d{8,14}$/.test(p)&&S.ean[p.slice(1)]||p;
const prod0=p=>sinId(p)?{id:p,t:t('sinId',p.slice(1)),set:'',e:0}:cat.get(p)||{id:p,t:p,set:'',e:0},prod=q=>prod0(alias(q));
const todos=()=>[...cat.values()];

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
  const{j}=await pregunta(API+'?part=catalog');cat=new Map(j.products.map(p=>[p.id,p]));S.sku=Object.fromEntries(j.products.map(p=>[p.sku,p.id]));fecha=j.shopDate;
  return j.plan;
}
async function refresca(){
  const n=turno,r=await pregunta(API,{headers:etag?{'If-None-Match':etag}:{}});
  if(n!==turno)return; // se guardó algo mientras tanto: esta respuesta ya es antigua
  modo='listo';if(!r)return oy();etag=r.etag;const j=r.j;yo=j.me;
  S.q=new Map();for(const[l,p,k]of j.stock)if(E.locs[l])pon(l,p,ent(k));
  S.lug=j.places;S.ean=j.codes;S.enStock=j.onHand;S.aj={inventario:{desde:j.countStartedAt}};
  S.mov=j.moves.map(m=>({...m,tp:TIPOS[m.tp]||m.tp}));
  if(j.stock.some(([,p])=>!cat.has(p)&&!/^e\d/.test(p)))await carga().catch(()=>{});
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
const manda=(op,v,hecho)=>fila(async()=>{
  if(modo==='cargando'||modo==='lento')throw{code:'espera'};
  turno++;
  try{const{j}=await pregunta(API,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,...v})});hecho?.(j.data);return j.data}
  finally{turno++;etag='';oy();pronto()}
});
const opera=(tp,p,a,b,n)=>manda('move',{item:p,from:a,to:b,quantity:n},()=>{if(a)pon(a,p,cuanto(a,p)-n);if(b)pon(b,p,cuanto(b,p)+n)}).catch(e=>{throw e?.code==='NONE_LEFT'?{code:'nohay',l:a}:e});
const recuento=(l,p,n)=>manda('count',{location:l,items:[[p,ent(n)]],whole:false},()=>pon(l,p,ent(n)));
// recuento de un sitio: lo contado sustituye a lo que constaba. Repetirlo da el mismo resultado
const cuenta=(l,its)=>manda('count',{location:l,items:its,whole:true},()=>{
  S.q.set(l,new Map());for(const[p,n]of its)pon(l,alias(p),cuanto(l,alias(p))+n);S.lug={...S.lug,[l]:{cap:0,nota:'',ver:false,...S.lug[l],inv:Date.now()}}});
// une un código desconocido con su producto y pasa allí todo lo contado
const identifica=(c,p)=>manda('identify',{barcode:c,item:p},()=>{for(const[l,n]of sitios('e'+c)){pon(l,p,cuanto(l,p)+n);pon(l,'e'+c,0)}S.ean={...S.ean,[c]:p}});
const deshace=m=>manda('undo',{id:m.id},()=>S.mov=S.mov.map(o=>o.id===m.id?{...o,x:true}:o)).catch(e=>{throw e?.code==='NONE_LEFT'?{code:'nohay',l:m.b}:e});
return{carga,conecta,de,cuanto,total,sitios,prod,todos,opera,recuento,cuenta,identifica,sinId,alias,deshace,
  ronda:()=>manda('round',{},()=>S.aj={inventario:{desde:Date.now()}}),enStock:p=>S.enStock[p]||0,
  lugar:(k,v)=>manda('place',{location:k,...v},()=>S.lug={...S.lug,[k]:{inv:0,...S.lug[k],...v}}),
  ean:(k,p)=>p?identifica(k,p):manda('unlink',{barcode:k},()=>{const o={...S.ean};delete o[k];S.ean=o}),
  crea:async v=>{const id=await manda('create',{name:v.t,setNumber:v.set});await carga();return id},
  get yo(){return yo},get s(){return S},get modo(){return modo},get fecha(){return fecha},alCambiar:f=>oy=f};
})();
