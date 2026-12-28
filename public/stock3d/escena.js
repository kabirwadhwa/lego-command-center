// Casa en 3D a partir de casa.json (metros). Expone E.*
const E=(()=>{
const T=THREE,$=i=>document.getElementById(i),quieto=matchMedia('(prefers-reduced-motion:reduce)').matches;
const caja=$('escena'),lz=$('lienzo'),ALTO=2.75,NAR=0x0072ce;
const EST={Fixed:0x9cc9e6,Temporary:0xffcd00,Exceptional:0xda1e28};
// colores de ladrillo; el azul se reserva para lo seleccionado
const LAD=['#da1e28','#ffcd00','#2b2b2b','#2b8a4b','#f4f1e8','#f08a24','#8a5a3c','#a5c53b','#5b6470','#d98cb3','#7a57a5','#e3c48f'].map(c=>new T.Color(c));
const st={planta:-1,sep:0,dest:.5,corte:true,loc:null,prod:null};
let tf=0,ren,cam,ctl,esc,C,F=[],L={},sucio=1,tw=null,si=0,sa,sb,alPintar=()=>{},alPulsar=()=>{},cont=()=>[];
const alto=f=>f*(ALTO+st.sep*5);

function prisma(P,N,x1,z1,x2,z2,g,y0,h1,h2){ // muro con remate recto o inclinado
  const l=Math.hypot(x2-x1,z2-z1)||1,nx=-(z2-z1)/l*g/2,nz=(x2-x1)/l*g/2;
  const v=[[x1+nx,y0,z1+nz],[x2+nx,y0,z2+nz],[x2-nx,y0,z2-nz],[x1-nx,y0,z1-nz],[x1+nx,h1,z1+nz],[x2+nx,h2,z2+nz],[x2-nx,h2,z2-nz],[x1-nx,h1,z1-nz]];
  for(const[a,b,c,d]of[[0,1,5,4],[2,3,7,6],[1,2,6,5],[3,0,4,7],[4,5,6,7],[3,2,1,0]]){
    const A=v[a],B=v[b],D=v[d],u=[B[0]-A[0],B[1]-A[1],B[2]-A[2]],w=[D[0]-A[0],D[1]-A[1],D[2]-A[2]];
    let n=[u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]];const m=Math.hypot(...n)||1;n=n.map(q=>q/m);
    for(const i of[a,b,c,a,c,d]){P.push(...v[i]);N.push(...n)}
  }
}
const caj=(o,x1,z1,x2,z2,y0,y1)=>prisma(o.P,o.N,x1,(z1+z2)/2,x2,(z1+z2)/2,z2-z1,y0,y1,y1);
const lote=()=>({P:[],N:[]});
function malla(o,color,op=1,pl,bordes){
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(o.P,3));g.setAttribute('normal',new T.Float32BufferAttribute(o.N,3));
  const cp=pl?[pl]:[],m=new T.Mesh(g,new T.MeshLambertMaterial({color,side:T.DoubleSide,transparent:op<1,opacity:op,depthWrite:op===1,clippingPlanes:cp}));
  if(bordes)m.add(new T.LineSegments(new T.EdgesGeometry(g,30),new T.LineBasicMaterial({color:0x3b4a45,transparent:true,opacity:bordes,clippingPlanes:cp})));
  return m;
}
// altura libre bajo la cubierta a dos aguas
const bajo=z=>.4+Math.min(z-C.cuerpo[1],C.cuerpo[3]-z)*.93;

function init(){
  ren=new T.WebGLRenderer({canvas:lz,antialias:true,alpha:true});ren.setPixelRatio(Math.min(devicePixelRatio,2));ren.localClippingEnabled=true;
  esc=new T.Scene();cam=new T.PerspectiveCamera(38,1,.3,300);
  ctl=new T.OrbitControls(cam,lz);ctl.enableDamping=true;ctl.dampingFactor=.12;ctl.maxPolarAngle=1.5;ctl.minDistance=3;ctl.maxDistance=95;ctl.addEventListener('change',()=>sucio=1);
  esc.add(new T.HemisphereLight(0xffffff,0xb8b2a4,.72));
  const s=new T.DirectionalLight(0xfff3dc,.4);s.position.set(-20,40,25);esc.add(s);
  const r=new T.DirectionalLight(0xdfeaff,.16);r.position.set(30,20,-40);esc.add(r);
  new ResizeObserver(()=>{const w=caja.clientWidth,h=caja.clientHeight;if(!w||!h)return;ren.setSize(w,h,false);cam.aspect=w/h;cam.updateProjectionMatrix();sucio=1}).observe(caja);
  let px=0,py=0;lz.addEventListener('pointerdown',e=>{tw=null;px=e.clientX;py=e.clientY});
  lz.addEventListener('pointerup',e=>{if(Math.hypot(e.clientX-px,e.clientY-py)<6)pulsar(e)});
  requestAnimationFrame(bucle);
}
function mueble(l,o){ // devuelve alturas de balda y hueco entre ellas
  const[x1,z1,x2,z2]=l.r,t=l.tipo,e=.035;
  if(t==='Floor zone'){caj(o.zona[l.est],x1,z1,x2,z2,.02,.05);return{y:[.05,.31,.57,.83,1.09],h:.25,top:1.35}}
  if(t==='Countertop'){caj(o.made,x1,z1,x2,z2,.86,.9);for(const x of[x1+.05,x2-.05])caj(o.made,x-e,z1+.04,x+e,z2-.04,0,.86);return{y:[.9],h:.26,top:1.2}}
  const bajoT=t==='Low cabinet'||t==='Built-in cabinet',H=bajoT?.8:2.05,n=bajoT?2:5,paso=(H-.08)/n,ys=[];
  for(let i=0;i<=n;i++){const y=.06+i*paso;caj(t==='Rack'?o.metal:o.blanco,x1,z1,x2,z2,y-.025,y);if(i<n)ys.push(y)}
  if(t==='Rack')for(const x of[x1+e,x2-e])for(const z of[z1+e,z2-e])caj(o.metal,x-e,z-e,x+e,z+e,0,H+.05);
  else{const lx=x2-x1>=z2-z1;for(const k of[0,1]){const x=k?x2-e:x1,z=k?z2-e:z1;lx?caj(o.blanco,x,z1,x+e,z2,0,H):caj(o.blanco,x1,z,x2,z+e,0,H)}}
  return{y:ys,h:Math.min(paso-.05,.3),top:H+.1};
}
function montar(casa){
  C=casa;
  const[a,b,c,d]=C.cuerpo,G=C.garaje;
  for(let f=0;f<3;f++){
    const g=new T.Group();esc.add(g);const pl=new T.Plane(new T.Vector3(0,-1,0),1e3),ex=lote(),it=lote(),vi=lote(),ma=lote(),su=lote(),fo=lote(),es=lote();
    for(const[x1,z1,x2,z2,gr,t,ext]of C.pl[f].w){
      const o=ext?ex:it,H=f<2?ALTO-.2:0,tr=f===2?8:1;
      for(let i=0;i<tr;i++){
        const p=i/tr,q=(i+1)/tr,X1=x1+(x2-x1)*p,Z1=z1+(z2-z1)*p,X2=x1+(x2-x1)*q,Z2=z1+(z2-z1)*q;
        if(f===2){prisma(o.P,o.N,X1,Z1,X2,Z2,gr,0,Math.min(2.5,bajo(Z1)-.06),Math.min(2.5,bajo(Z2)-.06));continue}
        if(!t)prisma(o.P,o.N,X1,Z1,X2,Z2,gr,0,H,H);
        else if(t==='p')prisma(o.P,o.N,X1,Z1,X2,Z2,gr,2.1,H,H);
        else if(t==='g'){prisma(o.P,o.N,X1,Z1,X2,Z2,gr,2.15,H,H);prisma(ma.P,ma.N,X1,Z1,X2,Z2,.06,0,2.15,2.15)}
        else{prisma(o.P,o.N,X1,Z1,X2,Z2,gr,0,.85,.85);prisma(o.P,o.N,X1,Z1,X2,Z2,gr,2.15,H,H);prisma(vi.P,vi.N,X1,Z1,X2,Z2,.03,.85,2.15,2.15);prisma(ma.P,ma.N,X1,Z1,X2,Z2,gr*.5,.85,.91,.91);prisma(ma.P,ma.N,X1,Z1,X2,Z2,gr*.5,2.09,2.15,2.15)}
      }
    }
    caj(fo,a,b,c,d,-.2,-.01);caj(su,a+.1,b+.1,c-.1,d-.1,-.01,.01);
    if(!f){caj(fo,G[0],G[1],G[2],G[3],-.2,-.012);caj(su,G[0]+.1,G[1]+.1,a+.1,G[3]-.1,-.012,.008)}
    for(const[p,x1,z1,x2,z2]of C.esc)if(p===f)for(let i=0;i<8;i++)caj(es,x1,z1+(z2-z1)*i/8,x2,z1+(z2-z1)*(i+1)/8,0,.1+i*.09);
    const M={zona:{Fixed:lote(),Temporary:lote(),Exceptional:lote()},made:lote(),metal:lote(),blanco:lote()};
    const hits=[];
    for(const l of C.loc)if(l.f===f){
      const m=mueble(l,M),[x1,z1,x2,z2]=l.r,h=new T.Mesh(new T.BoxGeometry(x2-x1+.05,m.top,z2-z1+.05),new T.MeshBasicMaterial({color:NAR,transparent:true,opacity:0,depthWrite:false}));
      h.position.set((x1+x2)/2,m.top/2,(z1+z2)/2);h.userData.id=l.id;h.renderOrder=3;
      const ar=new T.LineSegments(new T.EdgesGeometry(h.geometry),new T.LineBasicMaterial({color:NAR}));ar.visible=false;h.add(ar);g.add(h);hits.push(h);
      const nx=Math.max(1,Math.floor((x2-x1)/.37)),nz=Math.max(1,Math.floor((z2-z1)/.31));
      L[l.id]={l,m,h,ar,nx,nz,cab:nx*nz*m.y.length,c:[(x1+x2)/2,m.top,(z1+z2)/2]};
    }
    g.add(malla(fo,[0x7d4fb3,0x00963f,0xf57d20][f],1,null,.3),malla(su,f===0?0xcdb995:f===1?0xd0bf9f:0xc2a880),malla(ex,0xf3efe6,1,pl,f<2?.38:0),malla(it,0xf5f0e4,1,pl,f<2?.3:0),malla(ma,0xb98a4e,1,pl),malla(vi,0xa9d3dc,.45,pl),malla(es,0xc2a77c,1,null,.25));
    for(const k in M.zona)if(M.zona[k].P.length)g.add(malla(M.zona[k],EST[k],1,null,.5));
    if(M.made.P.length)g.add(malla(M.made,0xb98a4e,1,null,.3));if(M.metal.P.length)g.add(malla(M.metal,0x7c8a92,1,null,.2));if(M.blanco.P.length)g.add(malla(M.blanco,0xfbfaf6,1,null,.35));
    F.push({g,pl,hits,box:null});
  }
  // cubierta: solo con la casa cerrada
  const te=lote(),zm=(b+d)/2,yr=.4+(d-b)/2*.93,v=.25;
  const cara=(p,q,r,s)=>{const u=new T.Vector3(...q).sub(new T.Vector3(...p)),w=new T.Vector3(...s).sub(new T.Vector3(...p)),n=u.cross(w).normalize();if(n.y<0)n.negate();for(const k of[p,q,r,p,r,s]){te.P.push(...k);te.N.push(n.x,n.y,n.z)}};
  cara([a-v,.4,b-v],[c+v,.4,b-v],[c+v,yr,zm],[a-v,yr,zm]);cara([a-v,.4,d+v],[c+v,.4,d+v],[c+v,yr,zm],[a-v,yr,zm]);
  const pi=lote();for(const x of[a+.05,c-.05])for(const k of[[[x,0,b],[x,0,d],[x,.4,d]],[[x,0,b],[x,.4,d],[x,.4,b]],[[x,.4,b],[x,.4,d],[x,yr-.03,zm]]])for(const q of k){pi.P.push(...q);pi.N.push(x<0?-1:1,0,0)}
  F[2].cub=new T.Group();F[2].cub.add(malla(te,0xd2342f,1,null,.4),malla(pi,0xf3efe6));F[2].g.add(F[2].cub);
  const tg=lote();caj(tg,G[0]-.1,G[1]-.1,a,G[3]+.1,ALTO-.2,ALTO);F[0].cub=malla(tg,0x8f8878,1,null,.4);F[0].g.add(F[0].cub);
  FIGURAS.monta(C,F.map(o=>o.g));aplicar();
}
const semilla=s=>{let h=7;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return Math.abs(h)};
const colorDe=p=>LAD[semilla(p)%LAD.length];
// cada caja lleva la foto de su set delante y arriba, con el borde de su color. Las fotos salen de fotos.js (25 por fila)
let arte=()=>-1,atlas=null,FILAS=1;const uAtlas={value:null},uFilas={value:1};
function fotos(lienzo,filas){if(!atlas||FILAS!==filas){atlas?.dispose();atlas=new T.CanvasTexture(lienzo);atlas.minFilter=T.LinearMipmapLinearFilter;atlas.anisotropy=Math.min(8,ren.capabilities.getMaxAnisotropy())}atlas.needsUpdate=true;uAtlas.value=atlas;uFilas.value=FILAS=filas;cajas()}
function materialCaja(){
  const m=new T.MeshLambertMaterial({color:0xffffff});if(!atlas)return m;
  m.onBeforeCompile=s=>{s.uniforms.uAtlas=uAtlas;s.uniforms.uFilas=uFilas;
    s.vertexShader=s.vertexShader.replace('#include <common>','#include <common>\nattribute vec3 aArte;attribute float aCara;varying vec2 vU;varying vec2 vC;varying float vA;').replace('#include <begin_vertex>','#include <begin_vertex>\nvU=uv;vC=vec2(aArte.x,aCara>1.5?aArte.z:aArte.y);vA=aCara;');
    s.fragmentShader=s.fragmentShader.replace('#include <common>','#include <common>\nuniform sampler2D uAtlas;uniform float uFilas;varying vec2 vU;varying vec2 vC;varying float vA;').replace('#include <color_fragment>',`#include <color_fragment>
if(vA>.5&&vC.x>-.5){vec2 e=min(vU,1.-vU);vec2 b=vC.y>1.?vec2(.07/vC.y,.07):vec2(.07,.07*vC.y);
 if(e.x>b.x&&e.y>b.y){vec2 q=(vU-.5)*(vC.y>1.?vec2(vC.y,1.):vec2(1.,1./vC.y))*1.12+.5;vec3 c=vec3(1.);
  float i=floor(vC.x+.5);vec2 k=vec2(mod(i,25.),floor(i/25.));vec2 z=clamp(q,.03,.97);vec3 f=texture2D(uAtlas,vec2((k.x+z.x)/25.,1.-(k.y+1.-z.y)/uFilas)).rgb;
  if(q.x>0.&&q.x<1.&&q.y>0.&&q.y<1.)c=f;diffuseColor.rgb=c;}}`)};
  return m;
}
// una caja por unidad guardada, hasta llenar el hueco dibujado
function cajas(){
  const g=new T.BoxGeometry(1,1,1);g.setAttribute('aCara',new T.Float32BufferAttribute([0,0,2,0,1,1].flatMap(v=>[v,v,v,v]),1)); // caras: x+ x- arriba abajo delante detrás
  const o=new T.Object3D(),gris=new T.Color(0xbdbdb8),nar=new T.Color(NAR);
  F.forEach((q,f)=>{
    if(q.box){q.g.remove(q.box);q.box.material.dispose();q.box.geometry.dispose();q.box=null}
    const it=[];for(const id in L){const k=L[id];if(k.l.f!==f)continue;let i=0;for(const[p,n]of cont(id))for(let j=0;j<n&&i<k.cab;j++,i++)it.push([k,i,p])}
    if(!it.length)return;
    const m=new T.InstancedMesh(g.clone(),materialCaja(),it.length),ar=new Float32Array(it.length*3);
    it.forEach(([k,i,p],n)=>{
      const[x1,z1,x2,z2]=k.l.r,cx=(x2-x1)/k.nx,cz=(z2-z1)/k.nz,pl=k.nx*k.nz,y=k.m.y[Math.floor(i/pl)],r=i%pl,h=k.m.h*(.72+(semilla(p)%5)*.06);
      o.position.set(x1+cx*(r%k.nx+.5),y+h/2,z1+cz*(Math.floor(r/k.nx)+.5));o.scale.set(Math.min(cx*.9,.46),h,Math.min(cz*.88,.4));o.updateMatrix();m.setMatrixAt(n,o.matrix);ar[n*3]=st.prod&&p!==st.prod?-1:arte(p);ar[n*3+1]=o.scale.x/o.scale.y;ar[n*3+2]=o.scale.x/o.scale.z;
      m.setColorAt(n,st.prod?(p===st.prod?nar:gris):colorDe(p));
    });
    m.geometry.setAttribute('aArte',new T.InstancedBufferAttribute(ar,3));m.userData.f=f;q.box=m;q.g.add(m);
  });
  sucio=1;
}
function aplicar(){
  const cerr=st.planta<0&&!st.corte&&st.sep<.03;
  F.forEach((o,f)=>{o.g.position.y=alto(f);o.g.visible=st.planta<0||st.planta===f;o.pl.constant=st.corte?alto(f)+1.15:1e3;if(o.cub)o.cub.visible=cerr});
  for(const id in L){const s=st.loc===id;L[id].h.material.opacity=s?.24:0;L[id].ar.visible=s}
  caja.classList.toggle('foco',st.planta>=0||!!st.loc);sucio=1;
}
const pos=id=>{const k=L[id];return new T.Vector3(k.c[0],alto(k.l.f)+k.c[1]+.15,k.c[2])};
function volar(tg,dir,dist){
  const d=new T.Vector3(...dir).normalize().multiplyScalar(dist*Math.max(1,1.2/cam.aspect)),b={t:tg,c:tg.clone().add(d)};
  if(quieto||!cam.position.length()){ctl.target.copy(b.t);cam.position.copy(b.c);sucio=1;return}
  tw={a:{t:ctl.target.clone(),c:cam.position.clone()},b,i:performance.now()};
}
function encuadrar(){
  const f=st.planta,s=st.dest;
  if(f<0)volar(new T.Vector3(-.3,(ALTO+s*5)*.95,.3),[.42,.72,1],36+s*7);
  else volar(new T.Vector3(f?4.5:0,alto(f)-.5,f?3.3:.6),[.12,1.25,.8],f?21:29);
}
function irA(id){const k=L[id];volar(new T.Vector3(k.c[0],alto(k.l.f)+.6,k.c[2]),[.25,1.05,.85],9)}
function separar(v,suave){st.dest=v;if(!suave||quieto){si=0;st.sep=v;$('separar').value=v*100;aplicar();return}sa=st.sep;sb=v;si=performance.now()}
const ease=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2,lim=v=>Math.max(0,Math.min(v,1));
function bucle(t){
  requestAnimationFrame(bucle);
  if(si){const k=lim((t-si)/800);st.sep=sa+(sb-sa)*ease(k);if(k>=1)si=0;aplicar();$('separar').value=st.sep*100}
  if(tw){const k=ease(lim((t-tw.i)/800));ctl.target.lerpVectors(tw.a.t,tw.b.t,k);cam.position.lerpVectors(tw.a.c,tw.b.c,k);sucio=1;if(k>=1)tw=null}
  ctl.update();if(!F.length)return;
  // las figuras se mueven a unos 30 fotogramas; las etiquetas solo se recolocan si cambia la vista
  let anda=false;if(t-tf>32){anda=!document.hidden&&FIGURAS.paso((t-tf)/1000);tf=t}
  if(!sucio&&!anda)return;const et=sucio;sucio=0;ren.render(esc,cam);if(et)alPintar();
}
function pantalla(v){const p=v.clone().project(cam);return{x:(p.x+1)/2*caja.clientWidth,y:(1-p.y)/2*caja.clientHeight,ok:p.z<1}}
function pulsar(e){
  const b=lz.getBoundingClientRect(),rc=new T.Raycaster();rc.setFromCamera(new T.Vector2((e.clientX-b.left)/b.width*2-1,1-(e.clientY-b.top)/b.height*2),cam);
  const h=rc.intersectObjects(F.filter(o=>o.g.visible).flatMap(o=>o.hits),false)[0];if(h)alPulsar(h.object.userData.id);
}
return{fotos,arte:f=>arte=f,init,montar,cajas,aplicar,encuadrar,irA,separar,pos,pantalla,st,colorDe,get locs(){return L},contenido:f=>cont=f,onPintar:f=>alPintar=f,onPulsar:f=>alPulsar=f,toca:()=>sucio=1};
})();
