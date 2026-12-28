// Figuras de ladrillo que pasean al azar. Buscan camino en una cuadrícula que evita muros, muebles y zonas de cajas
const FIGURAS=(()=>{
const T=THREE,P=.1,MARGEN=.24,quieto=matchMedia('(prefers-reduced-motion:reduce)').matches;
// diez figuras de coleccionista: t torso, p piernas, b brazos, m manos, c cabeza, k cara, x complementos
const ORO=0xd9b13b,PIEL=0xffcf1f,ELENCO=[
 {t:0xcc1f2a,p:0x1f4fa8,b:0xcc1f2a,m:0xcc1f2a,c:0xcc1f2a,k:'antifaz',faja:0x1f4fa8},
 {t:ORO,p:ORO,b:ORO,m:ORO,c:ORO,k:'monoculo',x:['chistera'],pelo:ORO},
 {t:0x1d1d1f,p:0x1d1d1f,b:0x1d1d1f,m:0xf2c79b,c:0xf2c79b,k:'normal',x:['pelo','capa'],pelo:0x17171a,capa:0x111114,pecho:0xc9ced3},
 {t:0x1c7a3e,p:0x14572d,b:0x1c7a3e,m:0x2b2b2b,c:0xf2c79b,k:'ojos',x:['capucha','carcaj'],pelo:0x125a2c,faja:0x5a3b1e},
 {t:0xd8232a,p:0xf2c21a,b:0xd8232a,m:0xf2c21a,c:0xf2c79b,k:'antifazr',x:['melena'],pelo:0x1b1512,pecho:0xf2c21a},
 {t:0xf4f1e8,p:0xcdb98a,b:0x86b24a,m:0x86b24a,c:0x86b24a,k:'sabio',x:['orejas'],corto:true},
 {t:0x8fa39a,p:0x9aa0a3,b:0x9aa0a3,m:0x6e2a24,c:0x3f8f57,k:'visor',x:['casco','mochila'],pelo:0x3f8f57,pecho:0x2f7a48,faja:0x7a4a2b},
 {t:0x19191c,p:0x19191c,b:0x19191c,m:0xb51f28,c:0x19191c,k:'antifaz',pecho:0xb51f28,faja:0xb51f28},
 {t:0xb9a15a,p:0xb9a15a,b:0xb9a15a,m:0xb9a15a,c:0xb9a15a,k:'droide',faja:0x5b5a50},
 {t:0xb8202a,p:0x2b2b2b,b:0xb8202a,m:0x2b2b2b,c:0xb8202a,k:'antifazn',x:['vaquero','chaleco'],pelo:0xc9a36b,faja:0x6b4423}];
let red=[],gente=[],activo=true,Gr=null,Ca=null,firma=null,lista=false;
const azar=n=>Math.floor(Math.random()*n);
const css=c=>'#'+c.toString(16).padStart(6,'0');
function cara(color,k){
  const c=document.createElement('canvas');c.width=512;c.height=128;const x=c.getContext('2d'),el=(X,Y,a,b,f,r=0)=>{x.fillStyle=f;x.beginPath();x.ellipse(X,Y,a,b,r,0,7);x.fill()},li=(w,f,...p)=>{x.strokeStyle=f;x.lineWidth=w;x.beginPath();p.forEach((q,i)=>i?x.lineTo(...q):x.moveTo(...q));x.stroke()},boca=(f='#2a1a12')=>{x.strokeStyle=f;x.lineWidth=5;x.beginPath();x.arc(256,72,22,.5,Math.PI-.5);x.stroke()};
  x.fillStyle=css(color);x.fillRect(0,0,512,128);const O=[234,278];
  if(k==='normal'||k==='ojos'){if(k==='ojos'){x.fillStyle='#14572d';x.fillRect(206,40,100,24)}for(const o of O){if(k==='ojos')el(o,52,9,7,'#fff');el(o,52,6,6,'#1c1c1c')}boca()}
  if(k==='monoculo'){for(const o of O)el(o,50,6,6,'#5b4510');x.strokeStyle='#5b4510';x.lineWidth=4;x.beginPath();x.arc(278,50,15,0,7);x.stroke();li(6,'#5b4510',[236,80],[256,74],[276,80])}
  if(k==='antifaz'){el(232,52,19,13,'#111',.35);el(280,52,19,13,'#111',-.35);el(232,52,14,9,'#fff',.35);el(280,52,14,9,'#fff',-.35)}
  if(k==='antifazr'){x.fillStyle='#d8232a';x.fillRect(196,28,120,40);el(234,50,14,9,'#fff',.25);el(278,50,14,9,'#fff',-.25);boca('#a3161c')}
  if(k==='antifazn'){el(232,54,24,21,'#161616');el(280,54,24,21,'#161616');el(233,54,11,7,'#fff',.2);el(279,54,11,7,'#fff',-.2)}
  if(k==='sabio'){for(const o of O){el(o,54,12,9,'#e9e4c8');el(o,54,6,7,'#3a2a12')}li(4,'#5f8432',[222,32],[290,32]);li(4,'#5f8432',[228,24],[284,24]);li(5,'#4b6b26',[238,88],[274,88])}
  if(k==='visor'){x.fillStyle='#141618';x.fillRect(208,42,96,20);x.fillRect(248,42,16,62)}
  if(k==='droide'){for(const o of O){el(o,50,15,15,'#6d5c28');el(o,50,10,10,'#fff3b0');el(o,50,4,4,'#3a2e10')}li(5,'#6d5c28',[238,90],[274,90])}
  return new T.CanvasTexture(c);
}
function figura(d,carga){
  const g=new T.Group(),m=c=>new T.MeshLambertMaterial({color:c,side:T.DoubleSide}),pon=(o,x,y,z,pa=g)=>{o.position.set(x,y,z);pa.add(o);return o};
  const caja=(w,h,p,c,x,y,z,pa)=>pon(new T.Mesh(new T.BoxGeometry(w,h,p),m(c)),x,y,z,pa),cil=(r,h,mat,x,y,z,pa,r2=r)=>pon(new T.Mesh(new T.CylinderGeometry(r2,r,h,24),mat),x,y,z,pa);
  const al=d.corto?.26:.48,k=al/.48; // piernas cortas para la figura pequeña
  const pata=x=>{const q=new T.Group();q.position.set(x,al,0);g.add(q);caja(.195,.4*k,.2,d.p,0,-.2*k,0,q);caja(.195,.1*k,.28,d.p,0,-.42*k,.04,q);return q},I=pata(-.107),D=pata(.107),u=new T.Group();u.position.y=al-.48;g.add(u);
  caja(.42,.09,.22,d.faja||d.p,0,.5,0,u);
  const s=new T.Shape();s.moveTo(-.22,0);s.lineTo(.22,0);s.lineTo(.16,.44);s.lineTo(-.16,.44);pon(new T.Mesh(new T.ExtrudeGeometry(s,{depth:.21,bevelEnabled:false}),m(d.t)),0,.545,-.105,u);
  if(d.pecho)caja(.15,.2,.02,d.pecho,0,.8,.11,u);
  const brazo=x=>{const q=new T.Group();q.position.set(x,.93,0);q.rotation.z=x<0?-.09:.09;u.add(q);caja(.1,.34,.13,d.b,0,-.15,0,q);cil(.06,.11,m(d.m),0,-.36,.02,q);return q},A=brazo(-.225),B=brazo(.225);
  const c=m(d.c),cab=cil(.158,.24,[new T.MeshLambertMaterial({map:cara(d.c,d.k)}),c,c],0,1.12,0,u);cab.rotation.y=Math.PI;const X=d.x||[],P=d.pelo;
  if(!X.length)cil(.07,.05,c,0,1.265,0,u);
  if(X.includes('pelo')){cil(.178,.11,m(P),0,1.25,-.01,u);caja(.34,.17,.1,P,0,1.15,-.13,u);caja(.13,.07,.07,P,.05,1.23,.14,u)}
  if(X.includes('chistera')){cil(.25,.03,m(P),0,1.245,0,u);cil(.165,.26,m(P),0,1.39,0,u,.18);cil(.17,.045,m(0x8a6a1c),0,1.285,0,u)}
  if(X.includes('capucha')){const h=pon(new T.Mesh(new T.SphereGeometry(.205,20,14,0,Math.PI*2,0,Math.PI*.62),m(P)),0,1.13,-.045,u);h.scale.set(1,1.15,1);h.rotation.x=-.72;caja(.36,.12,.1,P,0,.99,-.13,u)}
  if(X.includes('carcaj')){const q=cil(.05,.36,m(0x5a3b1e),.06,.86,-.17,u);q.rotation.z=-.35;for(const e of[-.02,.03])caja(.015,.1,.015,0xf4f1e8,.14+e,1.05,-.17,u)}
  if(X.includes('melena')){cil(.182,.1,m(P),0,1.25,-.01,u);caja(.37,.44,.11,P,0,1.03,-.15,u);for(const e of[-1,1])caja(.07,.36,.14,P,e*.175,1.06,-.05,u)}
  if(X.includes('orejas'))for(const e of[-1,1]){const o=pon(new T.Mesh(new T.ConeGeometry(.065,.3,12),m(d.c)),e*.27,1.14,-.01,u);o.rotation.z=-e*1.62;o.scale.z=.45}
  if(X.includes('casco')){cil(.182,.13,m(P),0,1.25,0,u);const q=pon(new T.Mesh(new T.SphereGeometry(.182,20,10,0,Math.PI*2,0,Math.PI/2),m(P)),0,1.31,0,u);q.scale.y=.45;caja(.02,.24,.02,0x9aa0a3,.19,1.36,0,u);caja(.33,.2,.04,P,0,1.1,-.16,u)}
  if(X.includes('mochila')){caja(.24,.28,.1,0x7f8a86,0,.79,-.16,u);const q=pon(new T.Mesh(new T.ConeGeometry(.06,.16,12),m(0xb8412f)),0,1.0,-.17,u);q.scale.z=.8}
  if(X.includes('vaquero')){const a=cil(.3,.03,m(P),0,1.25,0,u);a.scale.z=.8;cil(.17,.17,m(P),0,1.34,0,u,.135);cil(.172,.035,m(0x4a2d16),0,1.275,0,u);for(const e of[-1,1]){const v=caja(.05,.03,.4,P,e*.285,1.275,0,u);v.rotation.z=e*.5}}
  if(X.includes('chaleco'))for(const e of[-1,1])caja(.12,.4,.24,0x3a2a1e,e*.13,.77,0,u);
  let capa=null;if(X.includes('capa')){capa=new T.Group();capa.position.set(0,.98,-.13);u.add(capa);const f=new T.Shape();f.moveTo(-.17,0);f.lineTo(.17,0);f.lineTo(.3,-.82);f.lineTo(-.3,-.82);const q=new T.Mesh(new T.ShapeGeometry(f),m(d.capa));capa.add(q);capa.rotation.x=.14}
  if(carga){caja(.4,.26,.3,carga,0,.83,.32,u);for(const e of[-.1,.1])cil(.05,.04,m(carga),e,.98,.32,u);A.rotation.x=B.rotation.x=-1.1}
  g.scale.setScalar(.88);return{g,I,D,A,B,capa,carga:!!carga};
}
// cuadrícula libre de cada planta
function cuadricula(C,f){
  const[a,b,c,d]=C.cuerpo,G=C.garaje,x0=f?a:G[0],z0=f?b:G[1],x1=c,z1=d,nx=Math.ceil((x1-x0)/P),nz=Math.ceil((z1-z0)/P),lib=new Uint8Array(nx*nz);
  const M=C.pl[f].w.filter(w=>w[5]!=='p'),L=C.loc.filter(l=>l.f===f).map(l=>[l.r,l.tipo==='Floor zone'?.12:MARGEN]),S=C.esc.filter(e=>e[0]===f).map(e=>e.slice(1));
  for(let i=0;i<nx;i++)for(let k=0;k<nz;k++){
    const x=x0+(i+.5)*P,z=z0+(k+.5)*P,en=(r,m)=>x>r[0]-m&&x<r[2]+m&&z>r[1]-m&&z<r[3]+m;
    if(!(en(C.cuerpo,-.3)||!f&&en(G,-.3)))continue;
    if(M.some(w=>{const dx=w[2]-w[0],dz=w[3]-w[1],l=dx*dx+dz*dz||1,t=Math.max(0,Math.min(1,((x-w[0])*dx+(z-w[1])*dz)/l));return Math.hypot(x-w[0]-dx*t,z-w[1]-dz*t)<w[4]/2+MARGEN}))continue;
    if(L.some(r=>en(r[0],r[1]))||S.some(r=>en(r,.1)))continue;
    if(f===2&&Math.min(z-b,d-z)<1.1)continue; // bajo la cubierta no caben de pie
    lib[i+k*nx]=1;
  }
  // zonas conectadas de más de 2,5 m²; cada figura pasea por la suya
  const zona=new Int32Array(nx*nz),zonas=[];let n=0;
  for(let s=0;s<lib.length;s++)if(lib[s]&&!zona[s]){n++;const q=[s];zona[s]=n;for(let h=0;h<q.length;h++)for(const v of vecinos(q[h],nx,nz))if(lib[v]&&!zona[v]){zona[v]=n;q.push(v)}if(q.length*P*P>2.5)zonas.push(q)}
  zonas.sort((a,b)=>b.length-a.length);return{x0,z0,nx,nz,ok:lib,zonas,n:zonas.map(()=>0)};
}
const vecinos=(s,nx,nz)=>{const i=s%nx,k=(s-i)/nx,o=[];if(i)o.push(s-1);if(i<nx-1)o.push(s+1);if(k)o.push(s-nx);if(k<nz-1)o.push(s+nx);return o};
const xy=(R,s)=>[R.x0+(s%R.nx+.5)*P,R.z0+(Math.floor(s/R.nx)+.5)*P];
function recto(R,a,b){const[x,z]=xy(R,a),[u,v]=xy(R,b),n=Math.ceil(Math.hypot(u-x,v-z)/.04);for(let i=1;i<n;i++){const q=Math.floor((x+(u-x)*i/n-R.x0)/P)+Math.floor((z+(v-z)*i/n-R.z0)/P)*R.nx;if(!R.ok[q])return false}return true}
function camino(R,a,b){
  const de=new Int32Array(R.ok.length).fill(-1),q=[a];de[a]=a;for(let h=0;h<q.length&&de[b]<0;h++)for(const v of vecinos(q[h],R.nx,R.nz))if(R.ok[v]&&de[v]<0){de[v]=q[h];q.push(v)}
  if(de[b]<0)return[];const c=[b];while(c[0]!==a)c.unshift(de[c[0]]);
  const o=[];let i=0;while(i<c.length-1){let j=c.length-1;while(j>i+1&&!recto(R,c[i],c[j]))j--;o.push(c[j]);i=j}return o;
}
// de varios puntos al azar, el más apartado de las demás figuras y de adonde van
function lejos(q,n){
  const R=red[q.f],o=gente.filter(p=>p!==q&&p.f===q.f).flatMap(p=>[[p.g.position.x,p.g.position.z],...(p.ruta.length?[xy(R,p.ruta.at(-1))]:[])]);let m=q.celdas[azar(q.celdas.length)],d=-1;
  for(let i=0;i<n;i++){const D=q.cerca||q.celdas,c=D[azar(D.length)],[x,z]=xy(R,c),k=Math.min(9,...o.map(p=>Math.hypot(p[0]-x,p[1]-z)))*(.75+Math.random()*.25);if(k>d){d=k;m=c}}return m;
}
function letrero(n,yo){
  const c=document.createElement('canvas'),x=c.getContext('2d'),f='500 44px Rubik,Arial,sans-serif';x.font=f;const w=Math.min(420,x.measureText(n).width+44);c.width=w;c.height=72;x.font=f;
  x.fillStyle=yo?'#0072ce':'#2b2b2b';x.beginPath();x.roundRect?x.roundRect(0,0,w,64,12):x.rect(0,0,w,64);x.fill();x.fillStyle='#fff';x.textAlign='center';x.textBaseline='middle';x.fillText(n,w/2,33,w-24);
  const s=new T.Sprite(new T.SpriteMaterial({map:new T.CanvasTexture(c),depthTest:false,transparent:true}));s.scale.set(w/72*.35,.35,1);s.position.y=1.94;s.renderOrder=6;return s;
}
function nace(d,carga,f,x={}){
  const R=red[f];if(!R?.zonas.length)return;let z=0;R.zonas.forEach((c,k)=>{if(c.length/(R.n[k]+1)>R.zonas[z].length/(R.n[z]+1))z=k});R.n[z]++; // reparte por metros libres
  const q=figura(d,carga);Object.assign(q,{f,celdas:R.zonas[z],ruta:[],pausa:Math.random()*2,v:.45+Math.random()*.3,fase:Math.random()*6,espera:0},x);
  if(q.nombre){q.tag=letrero(q.nombre,q.yo);q.g.add(q.tag)}Gr[f].add(q.g);gente.push(q);pon(q,lejos(q,40));q.g.visible=activo;return q;
}
const pon=(q,s)=>{const[x,z]=xy(red[q.f],s);q.s=s;q.g.position.set(x,.01,z);q.g.rotation.y=Math.random()*6.28};
// lleva la figura junto a un sitio; si es de otra planta, aparece allí
function junto(q,l){
  const o=Ca.loc.find(x=>x.id===l);if(!o)return;const R=red[o.f],cx=(o.r[0]+o.r[2])/2,cz=(o.r[1]+o.r[3])/2,d=s=>{const[x,z]=xy(R,s);return Math.hypot(x-cx,z-cz)};
  let zo=null,m=1e9;for(const Z of R.zonas)for(let i=0;i<Z.length;i+=3){const k=d(Z[i]);if(k<m){m=k;zo=Z}}if(!zo)return;
  const cerca=zo.filter(s=>d(s)<m+1.6),mismo=q.f===o.f&&q.celdas===zo;q.celdas=zo;q.cerca=cerca.length>20?cerca:null;q.l=l;q.ruta=[];q.pausa=0;
  if(!mismo){q.f=o.f;Gr[o.f].add(q.g);pon(q,cerca[azar(cerca.length)])}else{const x=Math.floor((q.g.position.x-R.x0)/P)+Math.floor((q.g.position.z-R.z0)/P)*R.nx;if(R.ok[x])q.s=x}
}
function limpia(q){q.g.parent?.remove(q.g);q.g.traverse(o=>{o.geometry?.dispose();for(const m of[].concat(o.material||[])){m.map?.dispose();m.dispose()}})}
function vacia(){gente.forEach(limpia);gente=[];red.forEach(R=>R.n.fill(0))}
function reparto(){vacia();[0,1,2,0,1,2,0,1,2,0].forEach((f,i)=>nace(ELENCO[i],{3:0xffcd00,7:0x00853a,8:0xda1e28}[i]||0,f))}
// personas con la sesión abierta: [{id, n nombre, l último sitio, yo}]. Cada credencial tiene siempre la misma figura
function equipo(P){
  if(!lista)return;const f=P.map(p=>p.id+p.n+!!p.yo).join('|');
  if(f!==firma){
    if(!P.length)reparto();
    else{if(!gente.some(q=>q.per))vacia();gente=gente.filter(q=>{const p=P.find(p=>p.id===q.per);if(p&&p.n===q.nombre&&!!p.yo===!!q.yo)return true;limpia(q);return false});
      for(const p of P)if(!gente.some(q=>q.per===p.id))nace(ELENCO[(p.id-1)%ELENCO.length],0,0,{per:p.id,nombre:p.n,yo:!!p.yo})}
    firma=f;
  }
  for(const p of P){const q=gente.find(q=>q.per===p.id);if(q&&p.l&&p.l!==q.l)junto(q,p.l)}
}
function monta(C,grupos){Ca=C;Gr=grupos;red=[0,1,2].map(f=>cuadricula(C,f));lista=true;firma='';reparto()}
function paso(dt){ // devuelve si algo se ha movido
  if(!activo||quieto)return false;let mueve=false;dt=Math.min(dt,.1);
  for(const q of gente){
    if(!q.g.parent.visible)continue;const R=red[q.f];
    if(q.pausa>0){q.pausa-=dt;for(const k of['I','D'])if(Math.abs(q[k].rotation.x)>.01){q[k].rotation.x*=.8;mueve=true}continue}
    if(!q.ruta.length){q.ruta=camino(R,q.s,lejos(q,10));if(!q.ruta.length){q.pausa=1;continue}}
    const[x,z]=xy(R,q.ruta[0]),dx=x-q.g.position.x,dz=z-q.g.position.z,l=Math.hypot(dx,dz);let g=Math.atan2(dx,dz)-q.g.rotation.y;g=Math.atan2(Math.sin(g),Math.cos(g));q.g.rotation.y+=g*Math.min(1,dt*7);
    // si hay otra figura justo delante, espera; si dura, cambia de rumbo
    if(gente.some(p=>{if(p===q||p.f!==q.f)return false;const a=p.g.position.x-q.g.position.x,b=p.g.position.z-q.g.position.z,h=Math.hypot(a,b);return h<.75&&(a*dx+b*dz)/(h*l||1)>.5})){q.espera+=dt;if(q.espera<.8+q.v){mueve=true;continue}if(q.espera<3){q.espera=3;q.vuelve=true}}else q.espera=0;
    if(q.vuelve){q.vuelve=false;const c=Math.floor((q.g.position.x-R.x0)/P)+Math.floor((q.g.position.z-R.z0)/P)*R.nx;if(R.ok[c]){q.s=c;q.ruta=camino(R,c,lejos(q,14));continue}}
    const av=q.v*dt*(Math.abs(g)>1?.15:1);mueve=true;
    if(l<=av||l<.04){q.g.position.x=x;q.g.position.z=z;q.s=q.ruta.shift();if(!q.ruta.length)q.pausa=1+Math.random()*4}else{q.g.position.x+=dx/l*av;q.g.position.z+=dz/l*av}
    q.fase+=dt*q.v*9;const b=Math.sin(q.fase)*.55;q.I.rotation.x=b;q.D.rotation.x=-b;if(!q.carga){q.A.rotation.x=-b*.8;q.B.rotation.x=b*.8}q.g.position.y=.01+Math.abs(Math.cos(q.fase))*.025;if(q.capa)q.capa.rotation.x=.26+Math.sin(q.fase*2)*.07;
  }
  return mueve;
}
function ver(v){activo=v;for(const q of gente)q.g.visible=v}
return{monta,paso,ver,equipo,get lista(){return lista},get gente(){return gente},get red(){return red}};
})();
