/* Past champions on the Tournament page: bowler search, titles by association, host sites.
   Reads window.GUSSIE_CHAMPIONS from champions-data.js. */
(function(){
const data=window.GUSSIE_CHAMPIONS;if(!data||!document.getElementById('tourney-champions'))return;
const EVENTS={singles:'Singles',doubles:'Doubles',team:'Team',ae_scratch:'All Events Scratch',ae_hdcp:'All Events Handicap'};
const ORDER=['singles','doubles','team','ae_scratch','ae_hdcp'];
const ordinal=n=>n+(['th','st','nd','rd'][(n%100-20)%10]||['th','st','nd','rd'][n%100]||'th');
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const norm=s=>s.toLocaleLowerCase().replace(/[’']/g,'').replace(/\s+/g,' ').trim();

const titles=data.titles.slice().sort((a,b)=>b.year-a.year||ORDER.indexOf(a.event)-ORDER.indexOf(b.event)||a.div-b.div);
const assocOf=(t,i)=>t.assocs.length===t.names.length?t.assocs[i]:t.assocs[0];
const winnerText=t=>t.team||(t.names.length===2&&t.event!=='doubles'?t.names.join(' & '):t.names.join(' / '));
const detailText=t=>[EVENTS[t.event],'Division '+t.div,[...new Set(t.assocs)].join(' / '),t.tie?'Tie':null].filter(Boolean).join(' · ');
titles.forEach(t=>{t.haystack=norm([t.year,winnerText(t),t.assocs.join(' '),EVENTS[t.event],'division '+t.div].join(' '))});

/* Bowlers with more than one title. Doubles are recorded with first initials, so "L. Edwards" counts
   toward "Laura Edwards" only when the initial, last name and association all match. */
const people=new Map();
titles.forEach(t=>(t.names||[]).forEach((name,i)=>{if(name.includes('.'))return;const p=people.get(name)||{name,assoc:assocOf(t,i),titles:[]};p.titles.push(t);people.set(name,p)}));
titles.forEach(t=>{if(t.event!=='doubles')return;t.names.forEach((short,i)=>{const m=short.match(/^(\p{L})\.\s*(.+)$/u);if(!m)return;const matches=[...people.values()].filter(p=>p.assoc===assocOf(t,i)&&p.name.startsWith(m[1])&&p.name.endsWith(' '+m[2]));if(matches.length===1&&!matches[0].titles.includes(t))matches[0].titles.push(t)})});
const repeat=[...people.values()].filter(p=>p.titles.length>1).sort((a,b)=>b.titles.length-a.titles.length||b.titles[0].year-a.titles[0].year||a.name.localeCompare(b.name));

const input=document.getElementById('champ-search'),clear=document.getElementById('champ-clear'),results=document.getElementById('champ-results'),count=document.getElementById('champ-count');
const years=new Set(titles.map(t=>t.year));
document.getElementById('champ-summary').textContent=`${titles.length} titles from ${years.size} tournaments, ${Math.min(...years)}–${Math.max(...years)}.`;

function titleRow(t){const li=el('li','champ-row');li.append(el('span','champ-year',t.year));const body=el('div');body.append(el('strong',null,winnerText(t)),el('small',null,detailText(t)));li.append(body,el('span','champ-score',t.score));li.lastChild.setAttribute('aria-label','Score '+t.score);return li}

function showRepeat(){const head=el('h3','champ-list-heading','Bowlers with more than one title');const ul=el('ul','champ-people');repeat.forEach((p,i)=>{const li=el('li');if(i>=8)li.hidden=true;const b=el('button','champ-person');b.type='button';const yrs=[...new Set(p.titles.map(t=>t.year))].sort();b.append(el('strong',null,p.name),el('small',null,p.assoc+' · '+yrs.join(', ')),el('span','champ-count-badge',p.titles.length+' titles'));b.addEventListener('click',()=>search(p.name));li.append(b);ul.append(li)});const all=el('button','text-link champ-more',`Show all ${repeat.length} bowlers`);all.type='button';all.addEventListener('click',()=>{ul.querySelectorAll('li').forEach(li=>li.hidden=false);all.remove()});results.replaceChildren(head,ul,...(repeat.length>8?[all]:[]),el('p','champ-footnote','Doubles results list bowlers by first initial. They count here when the initial, last name, and association match.'));count.textContent=`${repeat.length} bowlers have won more than once. Tap a name to see her titles.`}

function filter(){const q=norm(input.value);clear.hidden=!q;if(!q){showRepeat();return}
 const words=q.split(' '),m=q.match(/^(\p{L})\p{L}+ (.+)$/u),initial=m?m[1]+'. '+m[2]:null;
 const found=titles.filter(t=>words.every(w=>t.haystack.includes(w))||(initial&&t.event==='doubles'&&t.haystack.includes(initial)));
 if(!found.length){results.replaceChildren(el('p','champ-empty','No matching champions. Try a last name, team, association, or year from 2012 on.'));count.textContent='No matches';return}
 const ul=el('ul','champ-list');found.forEach(t=>ul.append(titleRow(t)));results.replaceChildren(ul);
 const yrs=new Set(found.map(t=>t.year)).size;count.textContent=`${found.length} ${found.length===1?'title':'titles'} across ${yrs} ${yrs===1?'tournament':'tournaments'}`}
function search(q){input.value=q;filter();if(location.hash!=='#tourney-champions')location.hash='#tourney-champions';else document.getElementById('tourney-champions').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})}
input.addEventListener('input',filter);clear.addEventListener('click',()=>{input.value='';filter();input.focus()});filter();

/* Titles by association: a title shared by two associations counts once for each. */
const tally=new Map();titles.forEach(t=>new Set(t.assocs).forEach(a=>tally.set(a,(tally.get(a)||0)+1)));
const ranked=[...tally].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])),top=ranked[0][1];
const bars=document.getElementById('champ-assoc'),more=document.getElementById('champ-assoc-more'),SHOW=10;
ranked.forEach(([name,n],i)=>{const li=el('li');if(i>=SHOW)li.hidden=true;const b=el('button','champ-bar');b.type='button';b.setAttribute('aria-label',`${name}: ${n} titles. Show these champions.`);const label=el('span','champ-bar-label');label.append(el('strong',null,name),el('span',null,n));const track=el('span','champ-bar-track');const fill=el('span','champ-bar-fill');fill.style.width=(n/top*100)+'%';track.append(fill);b.append(label,track);b.addEventListener('click',()=>search(name));li.append(b);bars.append(li)});
if(ranked.length<=SHOW)more.hidden=true;
more.addEventListener('click',()=>{const open=more.getAttribute('aria-expanded')!=='true';more.setAttribute('aria-expanded',open);bars.querySelectorAll('li').forEach((li,i)=>{if(i>=SHOW)li.hidden=!open});more.textContent=open?'Show top 10':`Show all ${ranked.length} associations`});
more.textContent=`Show all ${ranked.length} associations`;

/* Host sites, newest first. Years after the latest results are marked upcoming. */
const latest=Math.max(...years),hosts=document.getElementById('champ-hosts');
data.years.slice().sort((a,b)=>b.year-a.year).forEach(y=>{const li=el('li','champ-host'+(y.year>latest?' upcoming':'')+(y.note?' cancelled':''));li.append(el('span','champ-year',y.year));const body=el('div');
 if(y.note){body.append(el('strong',null,'No tournament'),el('small',null,y.note.replace(/^No tournament /,'').replace(/^due to/,'Cancelled due to')))}
 else{body.append(el('strong',null,y.host),el('small',null,[ordinal(y.annual)+' annual',y.entries?y.entries+' entries':null].filter(Boolean).join(' · ')))}
 li.append(body);
 if(y.year>latest)li.append(el('span','champ-tag','Upcoming'));
 else if(years.has(y.year)){const b=el('button','champ-host-link','Champions →');b.type='button';b.setAttribute('aria-label',`See the ${y.year} champions`);b.addEventListener('click',()=>search(String(y.year)));li.append(b)}
 hosts.append(li)});
const next=data.years.filter(y=>y.year>latest&&y.host).sort((a,b)=>a.year-b.year)[0];if(next)document.getElementById('next-tourney').textContent=`The ${ordinal(next.annual)} annual tournament is in ${next.host} in ${next.year}. Dates, fees, and entry details will be posted when available.`;
const past=data.years.filter(y=>y.year<=latest&&y.host);document.getElementById('champ-host-summary').textContent=`${past.length} tournaments in ${new Set(past.map(y=>y.host)).size} communities since ${Math.min(...past.map(y=>y.year))}.`;
})();
