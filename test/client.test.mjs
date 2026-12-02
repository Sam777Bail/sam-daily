import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const html = fs.readFileSync(new URL('../sam-daily (28).html', import.meta.url),'utf8');
const script = html.slice(html.indexOf('<script>\n')+9, html.lastIndexOf('</script>'));
function mk(fetchImpl){
  const store = new Map(); const el = () => ({classList:{add(){},remove(){}},style:{},set innerHTML(v){this._h=v},get innerHTML(){return this._h},textContent:''});
  const ctx = { console, Date, JSON, Math, Object, Array, Set, Promise, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval, URL,
    localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
    document:{getElementById:()=>el(),querySelectorAll:()=>[]}, window:{addEventListener(){}}, DOMParser:class{}, fetch:fetchImpl, IntersectionObserver:class{observe(){}} };
  vm.createContext(ctx); vm.runInContext(script+'\n;globalThis.__api={init,fetchServerBrief,sc,gc,fmtKey,setList};', ctx); ctx.store=store; return ctx;
}
const fresh = (over={}) => ({date:'2026-12-03',generatedAt:new Date().toISOString(),articles:[{titre:'T',lien:'https://x/1',comprendre:{sections:[{emoji:'a',titre:'Contexte',texte:'t'}]}}],...over});
const ok = b => async url => { assert.match(String(url),/^data\/finance\/latest\.json$/); return {ok:true,json:async()=>b}; };

// 1. brief serveur frais -> rendu + stocké sous sa date
{ const c=mk(ok(fresh())); let rendered=null; c.renderList=b=>{rendered=b}; await c.__api.init(); assert.equal(rendered.articles.length,1); assert.ok(c.store.get('sd_2026-12-03')); console.log('1 OK serveur frais rendu et stocké'); }
// 2. brief serveur trop vieux -> rejeté
{ const c=mk(ok(fresh({generatedAt:new Date(Date.now()-40*3600000).toISOString()}))); assert.equal(await c.__api.fetchServerBrief(),null); console.log('2 OK brief >36h rejeté'); }
// 3. 404 -> null, init tombe sur la génération côté site (fetchAll simulé en échec)
{ const c=mk(async()=>({ok:false,status:404})); assert.equal(await c.__api.fetchServerBrief(),null);
  let rendered=null; c.renderList=b=>{rendered=b}; c.fetchAll=async()=>{throw new Error('pas de réseau')}; await c.__api.init(); assert.equal(rendered,null); console.log('3 OK 404 -> repli (erreur affichée, pas de crash)'); }
// 4. cache local d'un brief serveur du jour -> aucun appel réseau
{ let calls=0; const c=mk(async()=>{calls++;return{ok:false}}); const today=c.__api.fmtKey(new Date()); c.__api.sc(today,fresh({date:today})); let rendered=null; c.renderList=b=>{rendered=b}; await c.__api.init(); assert.equal(calls,0); assert.ok(rendered); console.log('4 OK cache du jour: 0 appel réseau'); }
// 5. JSON sans generatedAt / sans articles rejeté
{ for (const bad of [{articles:[]},{articles:[{}]},null]) { const c=mk(ok(bad)); assert.equal(await c.__api.fetchServerBrief(),null);} console.log('5 OK formats invalides rejetés'); }
