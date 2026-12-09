/* Tournament page → Host sites: Idaho map with every host community pinned, most-visited towns,
   and a decade-by-decade list. Reads window.GUSSIE_CHAMPIONS.years from champions-data.js.
   To add a town, give it a [longitude, latitude] in PLACES (the town or lanes it stands for). */
(function(){
const data=window.GUSSIE_CHAMPIONS,root=document.getElementById('tourney-hosts');if(!data||!root)return;

const PLACES={"Ada County":[-116.39,43.61],"Bear Lake":[-111.33,42.32],"Blackfoot":[-112.34,43.19],"Buhl":[-114.76,42.6],"Caldwell":[-116.69,43.66],"Challis":[-114.23,44.5],"Emmett":[-116.5,43.87],"Filer":[-114.61,42.57],"Gooding":[-114.71,42.94],"Grangeville":[-116.12,45.93],"Homedale":[-116.94,43.62],"Jerome":[-114.52,42.72],"Lincoln County":[-114.41,42.94],"Lost River":[-113.3,43.63],"Malad":[-112.25,42.19],"McCall":[-116.1,44.91],"Mini-Cassia":[-113.79,42.54],"Mountain Home":[-115.69,43.13],"Nyssa":[-116.99,43.88],"Power County":[-112.86,42.78],"Preston":[-111.88,42.1],"Salmon":[-113.92,45.18],"Soda Springs":[-111.6,42.65],"Weiser":[-116.97,44.25],"Wood River":[-114.32,43.52]};
/* Idaho's outline, simplified. */
const IDAHO=[[-117.04,49],[-116.05,49],[-116.05,47.98],[-115.7,47.42],[-115.32,47.26],[-114.93,46.92],[-114.55,46.64],[-114.33,46.66],[-114.47,46.15],[-114.49,45.56],[-114.01,45.7],[-113.8,45.6],[-113.44,45.06],[-113.1,44.81],[-112.83,44.4],[-112.39,44.45],[-111.6,44.55],[-111.38,44.75],[-111.05,44.48],[-111.05,42],[-117.03,42],[-117.03,43.83],[-116.92,44.1],[-117.2,44.3],[-117.05,44.75],[-116.7,45.1],[-116.47,45.58],[-116.92,46],[-117.04,46.43]];

const ordinal=n=>n+(['th','st','nd','rd'][(n%100-20)%10]||['th','st','nd','rd'][n%100]||'th');
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const SVG='http://www.w3.org/2000/svg',svgEl=(tag,attrs)=>{const e=document.createElementNS(SVG,tag);for(const k in attrs)e.setAttribute(k,attrs[k]);return e};
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;

/* "Ada County (Meridian Lanes)" → place "Ada County", venue "Meridian Lanes". */
const champYears=new Set(data.titles.map(t=>t.year)),latest=Math.max(...champYears);
const rows=data.years.slice().sort((a,b)=>a.year-b.year).map(y=>{const m=(y.host||'').match(/^(.*?)\s*\((.+)\)$/);
 return {...y,label:y.span||String(y.year),place:m?m[1]:y.host||null,venue:m?m[2]:null,upcoming:y.year>latest}});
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
  else{name.append(el('strong',null,r.note?'No tournament':'Host not yet confirmed'),el('small',null,r.note?r.note.replace(/^No tournament due to/,'Cancelled due to').replace(/COVID$/,'COVID-19'):r.detail||''))}
  body.push(name);
  if(r.place){const pick=el('button','host-pick');pick.type='button';pick.dataset.place=r.place;pick.setAttribute('aria-label',`${r.label}, ${r.place}. Show on the map.`);pick.append(...body);li.append(pick)}else li.append(...body);
  const links=el('span','host-links');
  if(r.upcoming)links.append(el('span','champ-tag','Upcoming'));
  if(RESULTS.has(r.year)){const a=el('a','host-link','Results');a.href='#tourney-results';a.addEventListener('click',()=>{const t=document.querySelector(`[data-results-pick="${r.year}"]`);if(t)setTimeout(()=>t.click())});links.append(a)}
  if(champYears.has(r.year)){const b=el('button','host-link','Champions');b.type='button';b.addEventListener('click',()=>window.gussieShowChampions&&window.gussieShowChampions(String(r.year)));links.append(b)}
  if(links.childNodes.length)li.append(links);
  ul.append(li)});
 sec.append(ul);list.append(sec)});

/* Map. Pins are sized by how often a town has hosted; towns that have only an upcoming tournament are hollow. */
const box=document.getElementById('host-map'),svg=box.querySelector('svg'),detail=document.getElementById('host-detail');
let sel=null;
function draw(){const W=box.clientWidth,H=box.clientHeight;if(!W||!H)return;svg.setAttribute('viewBox',`0 0 ${W} ${H}`);svg.replaceChildren();
 const x0=-117.4,x1=-110.8,y0=41.85,y1=49.15,k=Math.cos(44*Math.PI/180),sc=Math.min((W-16)/((x1-x0)*k),(H-16)/(y1-y0));
 const ox=(W-(x1-x0)*k*sc)/2,oy=(H-(y1-y0)*sc)/2,pr=([lo,la])=>[ox+(lo-x0)*k*sc,oy+(y1-la)*sc];
 svg.append(svgEl('path',{d:'M'+IDAHO.map(p=>pr(p).map(v=>v.toFixed(1)).join(',')).join('L')+'Z',class:'host-state'}));
 const small=W<480,fs=small?13:15,cw=fs*.53,pins=[],boxes=[];
 Object.keys(visits).filter(p=>PLACES[p]).forEach(p=>{const [x,y]=pr(PLACES[p]),n=pastCount(p);pins.push({p,x,y,n,r:n?(small?4:5)+n*(small?1.8:2.3):(small?6:7)})});
 pins.sort((a,b)=>(a.p===sel)-(b.p===sel)||b.n-a.n).forEach(q=>{const on=q.p===sel,g=svgEl('g',{class:'host-pin'+(on?' on':'')+(q.n?'':' new')+(sel&&!on?' dim':''),tabindex:0,role:'button','aria-pressed':on,'aria-label':`${q.p}: ${visits[q.p].map(r=>r.label).join(', ')}`,'data-place':q.p});
  g.append(svgEl('circle',{cx:q.x,cy:q.y,r:Math.max(q.r,small?11:12),class:'host-hit'}),svgEl('circle',{cx:q.x,cy:q.y,r:q.r,class:'host-dot'}));svg.append(g)});
 const hit=b=>boxes.some(o=>b.x<o.x+o.w&&o.x<b.x+b.w&&b.y<o.y+o.h&&o.y<b.y+b.h);
 pins.forEach(q=>boxes.push({x:q.x-q.r,y:q.y-q.r,w:q.r*2,h:q.r*2}));
 pins.slice().sort((a,b)=>(b.p===sel)-(a.p===sel)||b.n-a.n).forEach(q=>{const on=q.p===sel,w=q.p.length*cw+4,h=fs+2;
  for(const side of [1,-1]){const bx=side>0?q.x+q.r+5:q.x-q.r-5-w,b={x:bx,y:q.y-h/2,w,h};
   if(bx>2&&bx+w<W-2&&(on||!hit(b))){boxes.push(b);const t=svgEl('text',{x:side>0?bx:bx+w,y:q.y+fs*.36,'text-anchor':side>0?'start':'end',class:'host-label'+(on?' on':'')+(sel&&!on?' dim':'')});t.textContent=q.p;svg.append(t);break}}});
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
