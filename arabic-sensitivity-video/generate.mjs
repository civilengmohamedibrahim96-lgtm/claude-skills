import fs from 'fs';
const G=1060, CREAM='#f1e4c8', GOLD='#e9b84f', STEEL='#6b7399';
const ln=(a,b,c,d,col=CREAM,w=24,extra='')=>`<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" stroke="${col}" stroke-width="${w}" stroke-linecap="round" ${extra}/>`;
const stand=(id,x,bend=0)=>`<g id="${id}">${ln(x,G-100,x-4,G)}${ln(x,G-190,x,G-100,CREAM,30)}${ln(x,G-180,x-26,G-110,CREAM,18)}${ln(x,G-180,x+26,G-110,CREAM,18)}<circle cx="${x}" cy="${G-236}" r="36" fill="${CREAM}"/></g>`;
const seat=(id,x)=>`<g id="${id}">${ln(x-40,G-90,x-40,G-200,STEEL,6)}${ln(x-40,G-70,x+10,G-70,STEEL,6)}${ln(x-34,G-70,x-34,G,STEEL,6)}${ln(x,G-90,x,G-190,CREAM,30)}${ln(x,G-90,x+80,G-90)}${ln(x+80,G-90,x+78,G)}${ln(x,G-170,x+60,G-140,CREAM,18)}<circle cx="${x}" cy="${G-238}" r="36" fill="${CREAM}"/></g>`;
const heart=(id,cx,cy,s,col=GOLD)=>`<g id="${id}"><path transform="translate(${cx} ${cy}) scale(${s})" d="M0 40 C-90 -20 -50 -90 0 -45 C50 -90 90 -20 0 40Z" fill="${col}"/></g>`;
const ground=`<line x1="140" y1="${G+14}" x2="940" y2="${G+14}" stroke="${STEEL}" stroke-width="5" stroke-linecap="round"/>`;
const bubble=(id,x,y,w,h,col='#e0675e')=>`<g id="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="22" fill="#14141e" stroke="${STEEL}" stroke-width="5"/><polyline points="${x+30},${y+h/2} ${x+w*.3},${y+h/2-18} ${x+w*.5},${y+h/2+18} ${x+w*.7},${y+h/2-18} ${x+w-30},${y+h/2}" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const stars=`<g fill="#cdd3ff" opacity=".6">${[[120,300],[300,220],[520,340],[760,260],[940,380],[220,520],[860,560],[640,180]].map(p=>`<circle cx="${p[0]}" cy="${p[1]}" r="3"/>`).join('')}</g>`;
const moon=`<circle cx="840" cy="330" r="46" fill="#f3e9c6"/><circle cx="840" cy="330" r="90" fill="#f3e9c6" opacity=".08"/>`;
const night='linear-gradient(#0a0e22,#101428 55%,#07080f)', dusk='linear-gradient(#5b3a3a,#b0715a 45%,#2a1a22 46%,#0c0a10)', dark='linear-gradient(#0b0d1c,#0b0b12)';
// [bg, svg, chunks[[text,goldIdx,dur]], anim js using S prefix]
const S=[
[night,`${stars}${moon}${ground}${seat('a',470)}${heart('h',500,G-420,.9)}`,[["انا للاسف شخص حساس",3,2.4],["مع الناس الي بحبها",3,2.2]],
 `tl.fromTo('#h',{opacity:.4,scale:.9,svgOrigin:'500 ${G-420}'},{opacity:1,scale:1.12,duration:.9,yoyo:true,repeat:4,ease:'sine.inOut'},T);`],
[dark,`${ground}${seat('a',470)}`,[["الموضوع دا صعب جدا",2,2.0],["لو انت كمان",-1,1.5],["مش شخص كويس اجتماعيا",3,2.5]],
 ``],
[dark,`${ground}${stand('a',540)}<rect id="b" x="480" y="${G-380}" width="120" height="90" rx="10" fill="#3a3e57" stroke="${STEEL}" stroke-width="5"/>`,[["انا مش بحب",-1,1.5],["ابقي عبئ علي حد",1,2.3]],
 `tl.fromTo('#b',{y:-300,opacity:0},{y:0,opacity:1,duration:.6,ease:'bounce.out'},T+.8);tl.to('#a',{y:14,duration:.5},T+1.4);`],
[dark,`${ground}${stand('a',360)}${stand('c',720)}${bubble('bb',300,G-560,300,110)}`,[["فا لو حد قالي",-1,1.8],["انه مش عايز يكمل",1,2.2]],
 `tl.from('#bb',{scale:0,svgOrigin:'400 ${G-500}',opacity:0,duration:.4,ease:'back.out'},T+.4);tl.to('#c',{x:200,opacity:0,duration:1.6,ease:'power1.in'},T+2.0);`],
[dark,`${ground}${seat('a',470)}<g id="lamp">${ln(800,G,800,G-420,STEEL,8)}<path d="M740 ${G-420} L860 ${G-420} L835 ${G-480} L765 ${G-480}Z" fill="${GOLD}"/><circle cx="800" cy="${G-400}" r="200" fill="${GOLD}" opacity=".07"/></g>`,[["حرفيا انا اسهل شخص",-1,2.2],["بختفي من حياتك",0,2.4]],
 `tl.to('#a',{opacity:.05,duration:2.4,ease:'power1.inOut'},T+1.2);`],
[dark,`${ground}${stand('a',540)}<circle id="r1" cx="540" cy="${G-700}" r="30" fill="none" stroke="${GOLD}" stroke-width="5"/><circle id="r2" cx="540" cy="${G-700}" r="30" fill="none" stroke="${GOLD}" stroke-width="5"/>${bubble('bb',410,G-780,260,110,GOLD)}`,[["كلمة واحدة كفاية",2,2.0],["انها تطلعني من حياتك تماما",1,2.8]],
 `tl.from('#bb',{opacity:0,y:20,duration:.5},T+.3);tl.fromTo('#r1',{scale:1,opacity:.8,svgOrigin:'540 ${G-725}'},{scale:9,opacity:0,duration:1.6,ease:'power2.out'},T+1.8);tl.fromTo('#r2',{scale:1,opacity:.8,svgOrigin:'540 ${G-725}'},{scale:9,opacity:0,duration:1.6,ease:'power2.out'},T+2.2);`],
[dark,`${ground}${stand('a',540)}${heart('h',540,G-420,1.6,'#2a2f4a')}<path id="cr" d="M540 ${G-480} L525 ${G-430} L555 ${G-400} L535 ${G-350}" fill="none" stroke="${GOLD}" stroke-width="6" stroke-linecap="round" stroke-dasharray="200" stroke-dashoffset="200"/>`,[["فكرة اني اكون مرفوض",3,2.4],["من شخص بحبه",2,1.8]],
 `tl.to('#cr',{strokeDashoffset:0,duration:1,ease:'power2.in'},T+2.6);tl.to('#a',{y:10,duration:.8},T+2.4);`],
[dark,`<g id="hl">${heart('h1',540,G-500,2.2)}</g><g id="hr"></g>`,[["دي قاتله بالنسبالي",1,2.6]],
 `tl.fromTo('#hl',{opacity:0,scale:.6,svgOrigin:'540 ${G-500}'},{opacity:1,scale:1,duration:.5},T);tl.to('#hl',{rotation:-8,x:-30,y:30,opacity:.4,duration:1.2,ease:'power2.in'},T+1);`],
[dusk,`${ground}${stand('a',540)}<circle id="ring" cx="540" cy="${G-236}" r="150" fill="none" stroke="${GOLD}" stroke-width="6" opacity=".9"/>`,[["انا بالتاكيد هحترم الرفض دا",3,3.0]],
 `tl.from('#ring',{scale:.2,opacity:0,svgOrigin:'540 ${G-236}',duration:1.2,ease:'power2.out'},T+.4);`],
[dark,`${ground}${stand('a',540)}${bubble('b1',150,G-650,250,100)}${bubble('b2',660,G-700,250,100)}${bubble('b3',380,G-820,250,100)}`,[["و مش باخد الموضوع بشكل شخص",-1,2.8],["و بجد فعلا مش بكون زعلان",-1,2.6],["و لا مثلا بعاقب الشخص دا",-1,2.4],["و لا بكره",1,1.6]],
 `tl.from('#b1',{opacity:0,duration:.4},T+.2);tl.to('#b1',{opacity:0,duration:.5},T+2.8);tl.from('#b2',{opacity:0,duration:.4},T+3.2);tl.to('#b2',{opacity:0,duration:.5},T+5.5);tl.from('#b3',{opacity:0,duration:.4},T+5.8);tl.to('#b3',{opacity:0,duration:.5},T+8.2);`],
[dark,`${ground}${stand('a',540)}<text id="q" x="540" y="${G-480}" font-size="220" font-weight="900" fill="${GOLD}" text-anchor="middle">؟</text>`,[["و انا و حتي مش هسأل ليه",6,2.8]],
 `tl.fromTo('#q',{opacity:0,y:40},{opacity:1,y:0,duration:.6},T+.3);tl.to('#q',{opacity:0,y:-60,duration:1.2},T+1.6);`],
[dusk,`<circle cx="700" cy="${G-330}" r="120" fill="#f1c97a"/><circle cx="700" cy="${G-330}" r="220" fill="#f1c97a" opacity=".12"/><path d="M0 ${G-40} Q300 ${G-120} 600 ${G-60} T1080 ${G-50} V1300 H0Z" fill="#150f16"/><g id="a">${ln(260,G-60,256,G+40)}${ln(260,G-150,260,G-60,CREAM,28)}<circle cx="260" cy="${G-196}" r="34" fill="${CREAM}"/></g>`,[["بس اكيد هختفي",2,2.4]],
 `tl.to('#a',{x:480,duration:2.6,ease:'none'},T+.2);tl.to('#a',{opacity:0,duration:.6},T+2.2);`],
[dark,`<circle id="ring" cx="540" cy="${G-300}" r="300" fill="none" stroke="${GOLD}" stroke-width="8" stroke-dasharray="1885" stroke-dashoffset="1885" transform="rotate(-90 540 ${G-300})"/>${heart('h',540,G-300,1.5)}`,[["حتي لو كنت بحبك",3,3.2]],
 `tl.to('#ring',{strokeDashoffset:0,duration:2.2,ease:'power2.inOut'},T);tl.fromTo('#h',{scale:.85,svgOrigin:'540 ${G-300}'},{scale:1.1,duration:.9,yoyo:true,repeat:3,ease:'sine.inOut'},T+.2);`],
];
let t=0,html='',js='';
S.forEach((s,i)=>{
 let [bg,svg,ch,an]=s; const id='s'+(i+1); svg=svg.replace(/id="(\w+)"/g,`id="${id}_$1"`); an=an.replace(/'#(\w+)'/g,`'#${id}_$1'`); const d=ch.reduce((a,c)=>a+c[2],0); const dur=+(d+(i<S.length-1?.3:0)).toFixed(2);
 let sub='',ct=0;
 ch.forEach((c,k)=>{
  const ws=c[0].split(' ').map((w,j)=>j===c[1]?`<span class="g">${w}</span>`:w).join(' ');
  sub+=`<div class="sub" id="${id}c${k}">${ws}</div>`;
  js+=`tl.fromTo('#${id}c${k}',{opacity:0,y:14},{opacity:1,y:0,duration:.3,ease:'power2.out'},${(t+ct).toFixed(2)});`;
  if(k<ch.length-1) js+=`tl.to('#${id}c${k}',{opacity:0,duration:.2},${(t+ct+c[2]-.2).toFixed(2)});`;
  if(k===ch.length-1&&i<S.length-1) js+=`tl.to('#${id}c${k}',{opacity:0,duration:.25},${(t+ct+c[2]).toFixed(2)});`;
  ct+=c[2];
 });
 html+=`<div id="${id}" class="clip scene" data-start="${t.toFixed(2)}" data-duration="${dur}" data-track-index="0" style="background:${bg}"><svg viewBox="0 0 1080 1920" width="1080" height="1920">${svg}</svg>${sub}</div>\n`;
 js+=`tl.fromTo('#${id}',{opacity:0},{opacity:1,duration:.3},${t.toFixed(2)});\n`+an.replace(/\bT\b/g,t.toFixed(2))+'\n';
 t+=d;
});
t=+t.toFixed(2);
fs.writeFileSync('index.html',`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8"/><meta name="viewport" content="width=1080, height=1920"/>
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>
@font-face{font-family:"Cairo";src:url('assets/fonts/Cairo.ttf');font-weight:200 1000}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1080px;height:1920px;overflow:hidden;background:#07080f}
#root{position:relative;width:1080px;height:1920px;font-family:"Cairo",sans-serif;background:#07080f}
.scene{position:absolute;left:0;top:0;width:1080px;height:1920px}
.scene svg{position:absolute;left:0;top:0}
.sub{position:absolute;left:90px;width:900px;top:1160px;text-align:center;color:#f4efe6;font-size:58px;font-weight:600;line-height:1.5;text-shadow:0 2px 12px rgba(0,0,0,.6);opacity:0}
.g{color:#e9b84f;font-weight:900}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${t}" data-width="1080" data-height="1920">
${html}</div>
<script>
const tl=gsap.timeline({paused:true});
${js}
window.__timelines["main"]=tl;tl.seek(0);
</script></body></html>`);
console.log(t);
