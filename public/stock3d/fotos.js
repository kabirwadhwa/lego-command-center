// Fotos de los sets sobre las cajas de la casa. Se dibujan en una sola imagen, solo las de productos con sitio
const FOTOS=(()=>{
const LADO=64,POR=25,MAX=64;let lienzo=null,x=null,filas=0,usadas=0,activas=0,tm=0;const hueco=new Map(),cola=[];
function crece(){
  const n=filas?filas*2:8;if(n>MAX)return false;const c=document.createElement('canvas');c.width=LADO*POR;c.height=LADO*n;const y=c.getContext('2d');
  y.fillStyle='#fff';y.fillRect(0,0,c.width,c.height);if(lienzo)y.drawImage(lienzo,0,0);lienzo=c;x=y;filas=n;return true;
}
const pinta=()=>{if(!tm)tm=setTimeout(()=>{tm=0;E.fotos(lienzo,filas)},700)};
function sigue(){
  while(activas<6&&cola.length){
    const[id,url]=cola.shift(),i=new Image();activas++;i.crossOrigin='anonymous';
    i.onload=()=>{activas--;if(usadas<filas*POR||crece()){const k=usadas++,e=LADO/Math.max(i.width,i.height),w=i.width*e,h=i.height*e;x.drawImage(i,k%POR*LADO+(LADO-w)/2,Math.floor(k/POR)*LADO+(LADO-h)/2,w,h);hueco.set(id,k);pinta()}sigue()};
    i.onerror=()=>{activas--;sigue()};i.src=url;
  }
}
// número de la foto en la imagen, o -1 mientras no la haya
function arte(p){
  const k=hueco.get(p);if(k!==undefined)return k;hueco.set(p,-1);const u=DB.prod(p).img||'';if(!/^https:/.test(u))return-1;
  let v=u;try{const o=new URL(u);if(o.hostname==='cdn.shopify.com')o.searchParams.set('width','128');v=o.href}catch{return-1}
  cola.push([p,v]);sigue();return-1;
}
return{arte};
})();
