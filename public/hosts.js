/* Tournament page → Host sites: Idaho map with every host community pinned, most-visited towns,
   and a decade-by-decade list. Host towns come from the Director Portal (Tournaments) through /api/public/hosts,
   so they're kept in one place. Also fills the "next tournament" lines on the home and Tournament pages.
   To add a town to the map, give it a [longitude, latitude] in PLACES and a label side in SIDE. */
(async function(){
const data=window.GUSSIE_CHAMPIONS,root=document.getElementById('tourney-hosts');if(!data||!root)return;
let hosts;
try{const res=await fetch('/api/public/hosts');if(!res.ok)throw 0;hosts=(await res.json()).years}
catch{document.getElementById('host-summary').textContent='Host sites are not available right now. Please try again later.';return}

const PLACES={"Ada County":[-116.39,43.61],"Bear Lake":[-111.33,42.32],"Blackfoot":[-112.34,43.19],"Buhl":[-114.76,42.6],"Caldwell":[-116.69,43.66],"Challis":[-114.23,44.5],"Emmett":[-116.5,43.87],"Filer":[-114.5,42.5],"Gooding":[-114.71,42.94],"Grangeville":[-116.12,45.93],"Homedale":[-116.94,43.62],"Jerome":[-114.52,42.72],"Lincoln County":[-114.41,42.94],"Lost River":[-113.3,43.63],"Malad":[-112.25,42.19],"McCall":[-116.1,44.91],"Mini-Cassia":[-113.79,42.54],"Mountain Home":[-115.69,43.13],"Nyssa":[-116.99,43.88],"Power County":[-112.86,42.78],"Preston":[-111.88,42.1],"Salmon":[-113.92,45.18],"Soda Springs":[-111.6,42.65],"Weiser":[-116.97,44.25],"Wood River":[-114.32,43.52]};
/* Filer is nudged slightly southeast so its pin does not cover Buhl's. */
/* Idaho's outline and the Snake River, simplified. The map shows southern and central Idaho; the panhandle runs off the top. */
const IDAHO=[[-117.04,49],[-116.05,49],[-116.05,47.98],[-115.7,47.42],[-115.32,47.26],[-114.93,46.92],[-114.55,46.64],[-114.33,46.66],[-114.47,46.15],[-114.49,45.56],[-114.01,45.7],[-113.8,45.6],[-113.44,45.06],[-113.1,44.81],[-112.83,44.4],[-112.39,44.45],[-111.6,44.55],[-111.38,44.75],[-111.05,44.48],[-111.05,42],[-117.03,42],[-117.03,43.68],[-116.98,43.88],[-116.93,44.1],[-117.04,44.23],[-117.2,44.3],[-117.14,44.5],[-117,44.75],[-116.83,44.95],[-116.65,45.1],[-116.53,45.47],[-116.46,45.6],[-116.7,45.85],[-116.92,46],[-117.04,46.42]];
/* Which side of its pin each town's name sits on (r, l, t, b). New towns without one are placed automatically. */
const SIDE={"Grangeville":"r","McCall":"r","Salmon":"r","Challis":"r","Weiser":"r","Nyssa":"l","Emmett":"r","Homedale":"l","Caldwell":"b","Ada County":"r","Mountain Home":"l","Wood River":"l","Lost River":"r","Gooding":"l","Lincoln County":"r","Jerome":"r","Buhl":"l","Filer":"b","Mini-Cassia":"b","Power County":"b","Blackfoot":"r","Soda Springs":"r","Bear Lake":"r","Malad":"l","Preston":"b"};
/* Shorter map labels for phones. */
const SHORT={"Lincoln County":"Lincoln Co.","Power County":"Power Co.","Ada County":"Ada Co.","Mountain Home":"Mtn. Home"};
const SNAKE=[[-111.05,43.32],[-111.6,43.53],[-112.03,43.49],[-112.35,43.2],[-112.6,43.02],[-112.87,42.78],[-113.3,42.63],[-113.79,42.53],[-114.2,42.62],[-114.46,42.62],[-114.85,42.75],[-114.95,42.9],[-115.4,42.95],[-115.75,42.94],[-116.1,42.98],[-116.4,43.2],[-116.81,43.55],[-116.98,43.88]];

const ordinal=n=>n+(['th','st','nd','rd'][(n%100-20)%10]||['th','st','nd','rd'][n%100]||'th');
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const SVG='http://www.w3.org/2000/svg',svgEl=(tag,attrs)=>{const e=document.createElementNS(SVG,tag);for(const k in attrs)e.setAttribute(k,attrs[k]);return e};
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;

/* "Ada County (Meridian Lanes)" → place "Ada County", venue "Meridian Lanes". */
const champYears=new Set(data.titles.map(t=>t.year)),latest=Math.max(...champYears);
const rows=hosts.slice().sort((a,b)=>a.year-b.year).map(y=>({year:y.year,annual:y.annual,label:y.label||String(y.year),
 place:y.cancelled?null:y.host||null,venue:null,confirm:!!y.to_confirm,upcoming:y.year>latest,
 note:y.cancelled?(y.note||'Cancelled'):'',detail:y.cancelled?'':y.note||''}));

/* "Next tournament" lines on the home and Tournament pages. */
const nextUp=rows.find(r=>r.upcoming&&r.place);
if(nextUp){const h=document.getElementById('home-next');if(h)h.textContent=`Next up: ${nextUp.place}, ${nextUp.year}`;
 const t=document.getElementById('next-tourney');if(t)t.textContent=`The ${nextUp.annual?ordinal(nextUp.annual)+' annual ':''}tournament is in ${nextUp.place} in ${nextUp.year}. Dates, fees, and entry details will be posted when available.`}
const visits={};rows.forEach(r=>{if(r.place)(visits[r.place]=visits[r.place]||[]).push(r)});
const pastCount=p=>visits[p].filter(r=>!r.upcoming).length;
const RESULTS=new Set([...document.querySelectorAll('[data-results-pick]')].map(b=>+b.dataset.resultsPick));

/* Summary line. */
const pastPlaces=Object.keys(visits).filter(p=>pastCount(p)),next=rows.find(r=>r.upcoming&&r.place);
const firstNew=rows.find(r=>r.upcoming&&r.place&&!pastCount(r.place));
document.getElementById('host-summary').textContent=`${pastPlaces.length} communities have hosted the state tournament`+(firstNew?`, and ${firstNew.place} will be the ${ordinal(pastPlaces.length+1)} in ${firstNew.year}.`:'.');
if(next){const card=document.getElementById('host-next');card.querySelector('strong').textContent=`${next.place}, ${next.year}`;card.querySelector('small').textContent=[next.annual?ordinal(next.annual)+' annual tournament':null,next.venue].filter(Boolean).join(' · ')||'Upcoming';card.hidden=false}

/* Most visits. */
const top=Object.keys(visits).map(p=>[p,pastCount(p)]).filter(([,n])=>n>=3).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
const freq=document.getElementById('host-frequent');
top.forEach(([p,n])=>{const b=el('button','host-chip');b.type='button';b.dataset.place=p;b.append(el('strong',null,p),el('span',null,n+'×'));b.setAttribute('aria-label',`${p}, hosted ${n} times`);freq.append(b)});
if(!top.length)freq.closest('.host-side-block').hidden=true;

/* Decade list. */
const list=document.getElementById('host-timeline'),decades=new Map();
rows.forEach(r=>{const d=Math.floor(r.year/10)*10+'s';if(!decades.has(d))decades.set(d,[]);decades.get(d).push(r)});
decades.forEach((rs,d)=>{const sec=el('div','host-decade');sec.append(el('h3',null,d));const ul=el('ul','host-rows');
 rs.forEach(r=>{const li=el('li','host-row'+(r.upcoming?' upcoming':'')+(!r.place?' quiet':''));
  const body=[el('span','host-year',r.label)],name=el('span','host-name');
  if(r.place){name.append(el('strong',null,r.place));const sub=[r.annual?ordinal(r.annual)+' annual':null,r.venue,r.detail].filter(Boolean).join(' · ');if(sub)name.append(el('small',null,sub))}
  else{name.append(el('strong',null,r.note?'No tournament':'Host not yet confirmed'),el('small',null,r.note||r.detail||''))}
  body.push(name);
  if(r.place){const pick=el('button','host-pick');pick.type='button';pick.dataset.place=r.place;pick.setAttribute('aria-label',`${r.label}, ${r.place}. Show on the map.`);pick.append(...body);li.append(pick)}else li.append(...body);
  const links=el('span','host-links');
  if(r.upcoming)links.append(el('span','champ-tag','Upcoming'));
  if(r.confirm)links.append(el('span','champ-tag host-confirm','To confirm'));
  if(RESULTS.has(r.year)){const a=el('a','host-link','Results');a.href='#tourney-results';a.addEventListener('click',()=>{const t=document.querySelector(`[data-results-pick="${r.year}"]`);if(t)setTimeout(()=>t.click())});links.append(a)}
  if(champYears.has(r.year)){const b=el('button','host-link','Champions');b.type='button';b.addEventListener('click',()=>window.gussieShowChampions&&window.gussieShowChampions(String(r.year)));links.append(b)}
  if(links.childNodes.length)li.append(links);
  ul.append(li)});
 sec.append(ul);list.append(sec)});

/* Map. Pins are sized by how often a town has hosted; towns that have only an upcoming tournament are hollow. */
const box=document.getElementById('host-map'),svg=box.querySelector('svg'),detail=document.getElementById('host-detail');
let sel=null;
/* On phones the map keeps a readable size and scrolls sideways inside its box. */
const MIN_W=620;
function draw(){const W=Math.max(box.clientWidth,MIN_W),H=box.clientHeight;if(!box.clientWidth||!H)return;svg.style.width=W+'px';svg.setAttribute('viewBox',`0 0 ${W} ${H}`);svg.replaceChildren();
 const x0=-117.55,x1=-110.45,y0=41.9,y1=46.12,k=Math.cos(43.8*Math.PI/180),pad=W<480?10:18,sc=Math.min((W-pad*2)/((x1-x0)*k),(H-pad*2)/(y1-y0));
 const ox=(W-(x1-x0)*k*sc)/2,oy=(H-(y1-y0)*sc)/2,pr=([lo,la])=>[ox+(lo-x0)*k*sc,oy+(y1-la)*sc],line=pts=>pts.map(p=>pr(p).map(v=>v.toFixed(1)).join(',')).join('L');
 svg.append(svgEl('path',{d:'M'+line(IDAHO)+'Z',class:'host-state'}),svgEl('path',{d:'M'+line(SNAKE),class:'host-river'}));
 const [rx,ry]=pr([-116.0,42.78]),river=svgEl('text',{x:rx,y:ry+18,class:'host-river-label'});river.textContent='Snake River';svg.append(river);
 const [nx]=pr([-115.6,46.25]),north=svgEl('text',{x:nx,y:oy-pad+16,class:'host-river-label','text-anchor':'middle'});north.textContent='↑ North Idaho';svg.append(north);
 const small=W<520,fs=small?12:14,cw=fs*.52,pins=[],boxes=[];
 Object.keys(visits).filter(p=>PLACES[p]).forEach(p=>{const [x,y]=pr(PLACES[p]),n=pastCount(p);pins.push({p,x,y,n,r:n?(small?6:7.5)+n*(small?1.6:2):(small?6:7.5)})});
 pins.forEach(q=>boxes.push({x:q.x-q.r-2,y:q.y-q.r-2,w:q.r*2+4,h:q.r*2+4,pin:q.p}));
 const hit=(b,own)=>boxes.some(o=>o.pin!==own&&b.x<o.x+o.w&&o.x<b.x+b.w&&b.y<o.y+o.h&&o.y<b.y+b.h),inside=b=>b.x>2&&b.y>2&&b.x+b.w<W-2&&b.y+b.h<H-2;
 const labels=[];
 /* Upcoming first-time hosts, then the busiest towns, choose label spots first; each tries eight spots around its pin, then the same spots further out (twice) with a short leader line. */
 pins.slice().sort((a,b)=>(b.p===sel)-(a.p===sel)||(!b.n)-(!a.n)||b.n-a.n).forEach(q=>{q.name=small&&SHORT[q.p]||q.p;const w=q.name.length*cw+6,h=fs+4;let done=false;
  const side=SIDE[q.p];if(side){const d=q.r+4,cx=side==='r'?q.x+d:side==='l'?q.x-d:q.x,cy=side==='t'?q.y-d-h*.4:side==='b'?q.y+d+h*.45:q.y,bx=side==='r'?cx:side==='l'?cx-w:cx-w/2,b={x:bx,y:cy-h/2,w,h};boxes.push(b);labels.push({q,b,far:0,lx:side==='r'?bx:side==='l'?bx+w:bx+w/2,anchor:side==='r'?'start':side==='l'?'end':'middle',cy});return}
  for(const far of [0,1,2])for(const [dx,dy] of [[1,0],[-1,0],[.75,-.9],[.75,.9],[-.75,-.9],[-.75,.9],[0,-1],[0,1]]){if(done)break;
   const d=q.r+4+far*15,cx=q.x+dx*d,cy=q.y+dy*(d*.85+h*.25);const bx=dx>0?cx:dx<0?cx-w:cx-w/2,b={x:bx,y:cy-h/2,w,h};
   if(inside(b)&&!hit(b,q.p)){boxes.push(b);labels.push({q,b,far,lx:dx>0?bx:dx<0?bx+w:bx+w/2,anchor:dx>0?'start':dx<0?'end':'middle',cy});done=true}}
  if(!done)labels.push({q,miss:true})});
 labels.forEach(l=>{if(l.miss||!l.far)return;const ex=Math.max(l.b.x,Math.min(l.q.x,l.b.x+l.b.w)),ey=Math.max(l.b.y,Math.min(l.q.y,l.b.y+l.b.h));svg.append(svgEl('line',{x1:l.q.x,y1:l.q.y,x2:ex,y2:ey,class:'host-leader'+(sel&&l.q.p!==sel?' dim':'')}))});
 pins.sort((a,b)=>(a.p===sel)-(b.p===sel)||b.n-a.n).forEach(q=>{const on=q.p===sel,g=svgEl('g',{class:'host-pin'+(on?' on':'')+(q.n?'':' new')+(sel&&!on?' dim':''),tabindex:0,role:'button','aria-pressed':on,'aria-label':`${q.p}: ${visits[q.p].map(r=>r.label).join(', ')}`,'data-place':q.p});
  g.append(svgEl('circle',{cx:q.x,cy:q.y,r:Math.max(q.r,12),class:'host-hit'}),svgEl('circle',{cx:q.x,cy:q.y,r:q.r,class:'host-dot'}));
  if(q.n>1){const t=svgEl('text',{x:q.x,y:q.y+q.r*.36,class:'host-count','font-size':Math.round(q.r*1.05)});t.textContent=q.n;g.append(t)}
  svg.append(g)});
 labels.forEach(l=>{if(l.miss)return;const on=l.q.p===sel,t=svgEl('text',{x:l.lx,y:l.cy+fs*.36,'text-anchor':l.anchor,class:'host-label'+(on?' on':'')+(sel&&!on?' dim':'')});t.textContent=l.q.name;svg.append(t)});
 box.dataset.unlabeled=labels.filter(l=>l.miss).map(l=>l.q.p).join(',');
}
new ResizeObserver(draw).observe(box);

function show(p){sel=sel===p?null:p;draw();
 document.querySelectorAll('#tourney-hosts [data-place]').forEach(e=>{if(e.closest('svg'))return;const on=e.dataset.place===sel;e.classList.toggle('on',on);const row=e.closest('.host-row');if(row)row.classList.toggle('on',on);if(e.classList.contains('host-chip'))e.setAttribute('aria-pressed',on)});
 if(!sel){detail.hidden=true;return}
 const v=visits[sel],n=pastCount(sel);detail.querySelector('strong').textContent=sel;
 detail.querySelector('span').textContent=(n?`Hosted ${n===1?'once':n+' times'}: `+v.filter(r=>!r.upcoming).map(r=>r.label).join(', '):'First time hosting')+(v.some(r=>r.upcoming)?(n?'. Next: ':' in ')+v.filter(r=>r.upcoming).map(r=>r.label).join(', '):'')+'.';
 detail.hidden=false}
svg.addEventListener('click',e=>{const g=e.target.closest('.host-pin');if(g)show(g.dataset.place)});
svg.addEventListener('keydown',e=>{const g=e.target.closest('.host-pin');if(g&&(e.key==='Enter'||e.key===' ')){e.preventDefault();show(g.dataset.place);const again=svg.querySelector(`[data-place="${CSS.escape(g.dataset.place)}"]`);if(again)again.focus()}});
detail.querySelector('button').addEventListener('click',()=>show(sel));
root.addEventListener('click',e=>{const b=e.target.closest('.host-pick,.host-chip');if(!b)return;show(b.dataset.place);
 if(sel&&b.classList.contains('host-pick')){const r=box.getBoundingClientRect();if(r.bottom<90||r.top>innerHeight)box.scrollIntoView({behavior:reduced?'auto':'smooth',block:'center'})}});
})();
