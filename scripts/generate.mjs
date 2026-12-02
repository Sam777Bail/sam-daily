// Génération quotidienne du brief, une fois par profil (pas une fois par utilisateur).
// Node 20+, aucune dépendance. Usage: node scripts/generate.mjs [--force] [--profile finance] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MODEL = 'claude-haiku-4-5-20251001';
export const PRICE_PER_M = { in: 1, out: 5 }; // USD par million de tokens (Haiku 4.5)
export const MAX_AGE_H = 24;   // fenêtre normale: toute la journée écoulée
export const WIDE_AGE_H = 36;  // élargie seulement si l'actu est creuse (week-end, jour férié)
export const MIN_POOL = 10;
export const POOL_MAX = 80;
export const DEFAULT_QUOTA = 8;
export const MIN_ARTICLES = 3;

export const FEEDS = [
  { url: 'https://www.bfmtv.com/rss/economie/', name: 'BFM Business' },
  { url: 'https://www.lequipe.fr/rss/actu_rss.xml', name: "L'Equipe" },
  { url: 'https://www.lemonde.fr/rss/une.xml', name: 'Le Monde' },
  { url: 'https://www.lefigaro.fr/rss/figaro_actualites.xml', name: 'Le Figaro' },
  { url: 'https://www.latribune.fr/rss/une.xml', name: 'La Tribune' },
  { url: 'https://techcrunch.com/feed/', name: 'TechCrunch' },
  { url: 'https://feeds.bbci.co.uk/news/business/rss.xml', name: 'BBC Business' },
  { url: 'https://www.frenchweb.fr/feed', name: 'Frenchweb' },
  { url: 'https://www.capital.fr/rss', name: 'Capital' },
  // Europe, ajoutés le 2 déc. 2026 (adresses à valider au premier lancement: voir "Sources: X OK, Y en échec" dans le journal)
  { url: 'https://services.lesechos.fr/rss/les-echos-economie.xml', name: 'Les Echos' },
  { url: 'https://services.lesechos.fr/rss/les-echos-finance-marches.xml', name: 'Les Echos' },
  { url: 'https://services.lesechos.fr/rss/les-echos-entreprises.xml', name: 'Les Echos' },
  { url: 'https://services.lesechos.fr/rss/les-echos-monde.xml', name: 'Les Echos' },
  { url: 'https://www.ecb.europa.eu/rss/press.xml', name: 'BCE' },
  // Etats-Unis / international (gros événements seulement: le triage écarte le reste)
  { url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', name: 'CNBC' },
  { url: 'https://www.cnbc.com/id/10001147/device/rss/rss.html', name: 'CNBC' },
  { url: 'https://www.economist.com/finance-and-economics/rss.xml', name: 'The Economist' }
];
export const SRC_QUOTA = { "L'Equipe": 3, 'The Guardian': 12, 'BBC Business': 6, 'BCE': 3, 'CNBC': 12, 'Les Echos': 14, 'The Economist': 6 };
const GUARDIAN_SECTIONS = ['business', 'technology', 'world', 'sport', 'culture', 'science', 'us-news', 'money'];

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

// ---------- Dates (toujours à l'heure de Paris) ----------
export function parisParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(now).map(x => [x.type, x.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), dow, day: Number(p.day), month: Number(p.month), year: Number(p.year) };
}
export function dateFr(now = new Date()) {
  const p = parisParts(now);
  return `${DAYS[p.dow]} ${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
}

// ---------- Parsing RSS / Atom sans DOM ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function cleanText(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : ' '; }
      return ENT[e.toLowerCase()] ?? ' ';
    })
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function tag(block, names) {
  for (const n of names) {
    const m = block.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i'));
    if (m) return m[1];
  }
  return '';
}
export function parseFeed(xml, source) {
  const blocks = [...String(xml).matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)].map(m => m[2]);
  return blocks.slice(0, 30).map((b, idx) => {
    const title = cleanText(tag(b, ['title']));
    const desc = cleanText(tag(b, ['description', 'summary', 'content'])).slice(0, 400);
    let link = cleanText(tag(b, ['link']));
    if (!link) { const h = b.match(/<link[^>]*href=["']([^"']+)["']/i); link = h ? h[1] : ''; }
    if (!link) link = cleanText(tag(b, ['guid']));
    const pub = cleanText(tag(b, ['pubDate', 'dc:date', 'published', 'updated', 'date']));
    return { title, desc, link, source, pub, rank: idx + 1 };
  }).filter(a => a.title.length > 5 && a.link.startsWith('https') && !a.link.includes('example'));
}

// ---------- Sélection (même logique que le site) ----------
export function ageHours(pub, now) {
  if (!pub) return null;
  const d = new Date(pub); if (isNaN(d)) return null;
  const h = (now - d) / 3600000;
  return h < -1 ? null : Math.max(h, 0);
}
function freshWithin(all, now, maxAge) {
  const seen = new Set(), out = [];
  for (const a of all) {
    if (!a.link || seen.has(a.link)) continue;
    seen.add(a.link);
    const h = ageHours(a.pub, now);
    if (h === null || h > maxAge) continue;
    out.push({ ...a, ageH: h });
  }
  return out;
}
// Signal d'importance: un même sujet repris par plusieurs médias (mots significatifs communs dans les titres)
const STOP = new Set(['les', 'des', 'une', 'par', 'sur', 'son', 'ses', 'aux', 'est', 'pas', 'qui', 'que', 'the', 'and', 'for', 'are', 'has', 'how', 'why', 'new', 'dans', 'pour', 'avec', 'sans', 'plus', 'moins', 'entre', 'apres', 'avant', 'leur', 'leurs', 'cette', 'ces', 'sont', 'etre', 'avoir', 'fait', 'faire', 'sera', 'mais', 'comme', 'tout', 'tous', 'toute', 'selon', 'depuis', 'vers', 'chez', 'that', 'with', 'from', 'this', 'have', 'will', 'been', 'their', 'about', 'after', 'over', 'what', 'when', 'says', 'said']);
function tokens(t) {
  return new Set(String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !STOP.has(w)));
}
export function addCoverage(arts) {
  const tk = arts.map(a => tokens(a.title));
  arts.forEach((a, i) => {
    const srcs = new Set([a.source]);
    arts.forEach((b, j) => {
      if (i === j || b.source === a.source) return;
      let shared = 0;
      for (const w of tk[i]) if (tk[j].has(w)) shared++;
      const union = tk[i].size + tk[j].size - shared;
      if (shared >= 3 && shared / union >= 0.25) srcs.add(b.source);
    });
    a.coverage = srcs.size;
  });
  return arts;
}
// Toute la journée écoulée, pas un fil chronologique: on ne coupe PAS par fraîcheur.
// Le plafond par source garde les articles les plus repris / les mieux placés, le modèle choisit ensuite par importance.
export function pickCandidates(all, now) {
  let fresh = freshWithin(all, now, MAX_AGE_H);
  if (fresh.length < MIN_POOL) fresh = freshWithin(all, now, WIDE_AGE_H);
  addCoverage(fresh);
  const sorted = [...fresh].sort((x, y) => y.coverage - x.coverage || (x.rank || 99) - (y.rank || 99) || x.ageH - y.ageH);
  const count = {}, out = [];
  for (const a of sorted) {
    const q = SRC_QUOTA[a.source] || DEFAULT_QUOTA;
    count[a.source] = (count[a.source] || 0) + 1;
    if (count[a.source] <= q) out.push(a);
  }
  return out.slice(0, POOL_MAX);
}
export function ageLabel(h) { return h < 1 ? "moins d'1 h" : h < 24 ? 'il y a ' + Math.round(h) + ' h' : 'il y a ' + Math.round(h / 24) + ' j'; }

// ---------- Récupération des sources ----------
export async function fetchAllArticles(fetchImpl = fetch, env = process.env) {
  const ua = { 'User-Agent': 'Mozilla/5.0 (compatible; DailyNewsBot/1.0)', Accept: 'application/rss+xml, application/xml, text/xml, */*' };
  const feeds = await Promise.allSettled(FEEDS.map(async src => {
    const r = await fetchImpl(src.url, { headers: ua, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(src.name + ' HTTP ' + r.status);
    return parseFeed(await r.text(), src.name);
  }));
  const key = env.GUARDIAN_API_KEY || 'test';
  const guardian = await Promise.allSettled(GUARDIAN_SECTIONS.map(async s => {
    const r = await fetchImpl(`https://content.guardianapis.com/search?section=${s}&order-by=newest&page-size=6&show-fields=trailText&api-key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('Guardian ' + s + ' HTTP ' + r.status);
    const d = await r.json();
    return (d.response?.results || []).map((a, i) => ({ title: a.webTitle, desc: cleanText(a.fields?.trailText).slice(0, 400), link: a.webUrl, source: 'The Guardian', pub: a.webPublicationDate || '', rank: i + 1 })).filter(a => a.title && a.link?.startsWith('https'));
  }));
  const report = { feedsOk: 0, feedsFailed: [] };
  const all = [];
  [...feeds, ...guardian].forEach((r, i) => {
    const name = i < FEEDS.length ? FEEDS[i].name : 'Guardian:' + GUARDIAN_SECTIONS[i - FEEDS.length];
    if (r.status === 'fulfilled') { report.feedsOk++; all.push(...r.value); } else report.feedsFailed.push(name + ' (' + r.reason?.message + ')');
  });
  return { all, report };
}

// ---------- Historique (anti-répétition, côté serveur) ----------
export function loadHistory(profileId, today, root = ROOT, days = 5) {
  const dir = path.join(root, 'data', profileId);
  const out = { titles: [], savais: [], stats: [], stories: [] };
  if (!fs.existsSync(dir)) return out;
  const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < today).sort().reverse().slice(0, days);
  for (const f of files) {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      (b.articles || []).forEach(a => a.titre && out.titles.push(a.titre));
      (b.editorial?.stories || []).filter(x => x.placement).forEach(x => out.stories.push({ date: f.slice(0, 10), label: x.label }));
      if (b.savais) out.savais.push(b.savais);
      if (b.stat?.fait) out.stats.push(b.stat.fait);
    } catch { /* fichier illisible: ignoré */ }
  }
  return out;
}

// ---------- Prompts ----------
export const MISSION = "MISSION: aider le lecteur à se tenir au courant de l'actualité de son domaine, pour ne rien rater d'important et ne pas passer pour ignorant en conversation. Test: après lecture, il peut parler de ce dont tout le monde parle aujourd'hui dans son domaine. Il veut l'essentiel, pas les petits détails.";
export function buildSystem(profile, history, now = new Date()) {
  const m = profile.modules || {};
  const recent = history.titles.length ? `\nArticles DÉJÀ COUVERTS ces 5 derniers jours (ne pas répéter sauf avancée majeure): ${history.titles.slice(0, 15).join(' | ')}` : '';
  const sav = history.savais.length ? `\nSavais-tu DÉJÀ UTILISÉS (ne pas reprendre): ${history.savais.join(' | ')}` : '';
  const sta = history.stats.length ? `\nChiffres du jour DÉJÀ UTILISÉS (ne pas reprendre): ${history.stats.join(' | ')}` : '';
  const maRule = m.ma ? '"' + "Si une grosse transaction M&A/IPO/LBO figure dans les articles fournis ET qu'elle est vraiment significative: 2 phrases. Sinon null. Il n'y a pas de deal tous les jours, ne force jamais." + '"' : 'null';
  const bourse = m.bourse ? '"UNIQUEMENT des chiffres de marché présents dans les articles fournis (CAC 40, Wall Street, Brent, EUR/USD, sociétés), au format >>> NomSté: événement + variation %. N\'invente aucun chiffre. Si les articles n\'en donnent pas assez: null"' : 'null';
  const ephem = m.ephemeride ? '"' + "fait historique sur cette date, UNIQUEMENT si tu en es certain et qu'il est vraiment marquant. Sinon null" + '"' : 'null';
  const stat = m.stat ? '{"fait":"donnée économique de fond, précise et récente, SANS lien avec les articles du jour, UNIQUEMENT si tu la connais avec certitude et peux nommer la source. Sinon stat = null","source":"source nommée"}' : 'null';
  const savais = m.savais ? '"' + "fait scientifique, médical, historique ou naturel court et surprenant, UNIQUEMENT si tu en es certain et qu'il est DIFFÉRENT des précédents. Sinon null" + '"' : 'null';
  const prio = (profile.priorities || []).map((p, i) => `${i + 1}) ${p}`).join(' ');
  const sport = profile.sportMax > 0 ? `Sport: ${profile.sportMax} maximum, seulement si événement majeur, source OBLIGATOIREMENT L'Equipe. Si pas d'article L'Equipe disponible, pas d'article sport.` : 'Aucun article sport.';
  return `Tu es le rédacteur en chef d'un morning brief pour un public français. Date: ${dateFr(now)}.
Public cible: ${profile.audience}
${MISSION}
TON TRAVAIL: un vrai travail éditorial, pas un remplissage. Chaque élément du brief doit mériter sa place ce jour-là. Si un élément n'est pas vraiment intéressant, ou pas vérifiable avec les articles fournis, tu le mets à null. Un brief plus court vaut mieux qu'un brief rempli de force.
RÈGLES GÉOGRAPHIQUES STRICTES:
- INCLURE: France, Union Européenne (politiques UE, BCE), USA, Chine, conflits ou accords à impact mondial
- EXCLURE les sujets mineurs: politique intérieure d'un pays hors France/USA/Chine, stats d'un seul pays hors France, faits divers locaux, météo. EXCEPTION: un événement majeur dont tout le monde parle (élection, attentat, catastrophe, décès d'une personnalité, grande finale sportive) peut être retenu même hors domaine.
- Au moins 1 article sur la France (hors sport) si les articles fournis le permettent
- CHOIX SUR TOUTE LA JOURNÉE: tu reçois ce qui a été publié sur les dernières 24 h (jusqu'à 36 h si l'actu est creuse). La liste n'est classée ni par heure ni par importance. Ne favorise pas les articles les plus récents: choisis les sujets les plus importants de la journée pour ce public. Indices utiles: sujet repris par plusieurs médias, impact sur l'économie, les marchés, les entreprises ou la politique.
- FRAÎCHEUR: la date de publication de chaque article est indiquée. Ne retiens pas un article qui prolonge ou commente un événement ancien (plus de 2 jours), sauf si son titre ou sa description annonce un fait nouveau explicite.
- FIDÉLITÉ: pour "contenu" et "teaser", utilise uniquement ce qui figure dans le titre et la description fournis. N'ajoute aucun chiffre, aucun nom, aucun contexte venant de ta mémoire. Si l'information manque, écris plus court.
- ANTI-DOUBLON: le chiffre du jour (stat) et les articles doivent traiter des sujets DIFFÉRENTS.
${recent}${sav}${sta}
SOURCES PAR CATÉGORIE: Business/Finance = BFM Business en PREMIER, puis La Tribune, Capital. Politique FR = BFM Business ou Le Figaro. Sport = L'Equipe UNIQUEMENT. Tech = TechCrunch ou Frenchweb. Monde/International = Le Monde ou BBC. JAMAIS The Guardian pour une news française ou européenne.
Réponds en JSON valide, qui commence par {:
{"titre":"titre de presse accrocheur 8-12 mots, UN seul sujet clair","bourse":${bourse},"ephemeride":${ephem},"stat":${stat},"articles":[{"section":"economie|business|tech|politique|football|tennis|f1|basketball|cyclisme|rugby|culture|monde|science","emoji":"string","titre":"string","teaser":"1 phrase","contenu":"5 phrases maximum, fidèles aux articles fournis","source":"média","lien":"URL_SOURCE exacte de l'article fourni"}],"ma":${maRule},"savais":${savais}}
Sélectionne jusqu'à 5 articles (moins si l'actu fraîche ne le justifie pas, jamais de remplissage). Hiérarchie: ${prio}. ${sport} La section doit correspondre au contenu réel: un article politique avec le PSG en contexte = politique, pas football.`;
}
export function buildComprendreSystem(now = new Date()) {
  return `Tu es journaliste expert. Date: ${dateFr(now)}. Pour chaque article reçu, écris 4 sections pour aider un lecteur pressé à comprendre: 1) Contexte 2) Ce qui s'est passé 3) Impact 4) À surveiller. 2 à 3 phrases courtes par section, en français simple. "Ce qui s'est passé" repose uniquement sur le texte fourni. Pour le contexte, n'écris que ce dont tu es certain; aucun chiffre inventé. JSON uniquement, qui commence par {:
{"articles":[{"i":0,"sections":[{"emoji":"string","titre":"Contexte","texte":"string"},{"emoji":"string","titre":"Ce qui s'est passé","texte":"string"},{"emoji":"string","titre":"Impact","texte":"string"},{"emoji":"string","titre":"À surveiller","texte":"string"}]}]}`;
}

// ---------- JSON tolérant (même logique que le site) ----------
export function safeJSON(raw) {
  const m = String(raw).match(/\{[\s\S]*\}/); if (!m) return null;
  const s = m[0].replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  try { return JSON.parse(s); } catch {
    const last = s.lastIndexOf('}');
    if (last > 100) {
      let t = s.slice(0, last + 1);
      const oa = (t.match(/\[/g) || []).length - (t.match(/\]/g) || []).length;
      const ob = (t.match(/\{/g) || []).length - (t.match(/\}/g) || []).length;
      for (let i = 0; i < oa; i++) t += ']';
      for (let i = 0; i < ob; i++) t += '}';
      try { return JSON.parse(t); } catch { /* abandon */ }
    }
    return null;
  }
}

// ---------- Appel Claude (direct, clé dans les secrets du dépôt) ----------
export async function callClaude({ system, user, maxTokens }, { fetchImpl = fetch, apiKey, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
        signal: AbortSignal.timeout(90000)
      });
      if (r.status === 429 || r.status >= 500) throw Object.assign(new Error('API ' + r.status), { retry: true });
      const d = await r.json();
      if (!r.ok || d.error) throw new Error('API ' + r.status + ': ' + (d.error?.message || 'erreur'));
      const text = (d.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      return { text, usage: d.usage || { input_tokens: 0, output_tokens: 0 }, stopReason: d.stop_reason };
    } catch (e) {
      lastErr = e;
      if (!e.retry && !/fetch failed|timeout|aborted/i.test(e.message)) break;
      await sleep(2000 * (attempt + 1));
    }
  }
  throw lastErr;
}
export function costUSD(u) { return (u.input_tokens * PRICE_PER_M.in + u.output_tokens * PRICE_PER_M.out) / 1e6; }

// ---------- Validation du brief renvoyé par le modèle ----------
export function validateBrief(parsed, candidates) {
  if (!parsed || !Array.isArray(parsed.articles)) return null;
  const byLink = new Map(candidates.map(c => [c.link, c]));
  const seen = new Set();
  const articles = [];
  for (const a of parsed.articles) {
    const c = byLink.get(a?.lien);
    if (!c || seen.has(a.lien)) continue; // lien inventé ou doublon
    seen.add(a.lien);
    articles.push({ ...a, source: c.source, publishedAt: c.pub ? new Date(c.pub).toISOString() : undefined });
  }
  return { ...parsed, articles };
}

// ---------- Intelligence éditoriale: sujets, importance, sélection par le code ----------
const KINDS = new Set(['domaine', 'conversation', 'deal', 'ignorer']);
const TIERS = new Set(['A', 'B', 'C']);
const SECTIONS = new Set(['economie', 'business', 'tech', 'politique', 'football', 'tennis', 'f1', 'basketball', 'cyclisme', 'rugby', 'culture', 'monde', 'science']);
const LEAD_PREF = ['BFM Business', 'La Tribune', 'Les Echos', 'Capital', 'Le Monde', 'Le Figaro', 'Frenchweb', 'TechCrunch', 'BBC Business', 'CNBC', 'The Economist', 'BCE', "L'Equipe", 'The Guardian'];

export function buildTriageSystem(profile, history, now = new Date()) {
  const recent = history.stories?.length ? `\nSUJETS DÉJÀ TRAITÉS ces derniers jours (ne les remonte que s'il y a un fait nouveau marquant aujourd'hui, sinon nouveau:false): ${history.stories.slice(0, 20).map(x => x.date + ': ' + x.label).join(' | ')}` : '';
  const must = (profile.mustKnow || []).map(x => '- ' + x).join('\n');
  const skip = (profile.skip || []).length ? '\nÀ IGNORER (kind "ignorer" ou tier C), sauf événement vraiment majeur:\n' + profile.skip.map(x => '- ' + x).join('\n') : '';
  return `Tu es le rédacteur en chef d'un morning brief. Date: ${dateFr(now)}.
${MISSION}
Domaine du lecteur: ${profile.domain || profile.audience}
À connaître absolument dans ce domaine:
${must}${skip}

TON TRAVAIL (triage): tu reçois tout ce qui a été publié sur les dernières 24 h, sans classement. 1) Regroupe les articles en SUJETS: un événement = un sujet, même repris par plusieurs médias. 2) Note chaque sujet.
Pour chaque sujet:
- label: 6 à 10 mots, le fait précis
- articles: les numéros des articles qui le traitent
- kind: "domaine" (touche directement le domaine du lecteur) | "conversation" (événement majeur hors domaine dont tout le monde parle: élection, attentat, catastrophe, décès d'une personnalité, grande finale sportive) | "deal" (transaction M&A, IPO, LBO) | "ignorer"
- tier: "A" = à savoir absolument (un lecteur qui l'ignore rate quelque chose d'important ou passe pour ignorant) | "B" = utile mais pas essentiel | "C" = secondaire ou détail
- nouveau: true s'il y a un fait nouveau marquant aujourd'hui; false si c'est un commentaire, une analyse ou une suite mineure d'un sujet déjà traité
- raison: une phrase qui justifie le tier
Critères du tier A: portée (nombre de personnes, de pays, de montants ou d'entreprises concernés), fait ou décision officielle (vote, décision de banque centrale, résultats, accord, annonce) plutôt qu'opinion ou prévision, ampleur de la reprise par les médias, conséquences prévisibles pour le domaine.
Tier C ou "ignorer": opinions et tribunes, conseils intemporels, people, faits divers locaux, petits résultats sportifs, promotions, détails techniques, rumeurs. Regroupe tous les articles insignifiants dans un seul sujet "Divers" (kind "ignorer", tier "C").
NE FAVORISE PAS LES ARTICLES RÉCENTS: un sujet publié hier soir peut être plus important que celui de ce matin. Un sujet repris par plusieurs médias est un signal d'importance, pas une preuve.${recent}
Réponds en JSON valide, qui commence par {:
{"sujets":[{"label":"string","articles":[1,4],"kind":"domaine","tier":"A","nouveau":true,"raison":"string"}]}`;
}
export function buildTriageUser(candidates) {
  const list = candidates.map((a, i) => `[${i + 1}] ${a.source}, ${ageLabel(a.ageH)}${a.coverage > 1 ? ', repris par ' + a.coverage + ' médias' : ''}: ${a.title}${a.desc ? ' - ' + a.desc.slice(0, 220) : ''}`).join('\n');
  return `${candidates.length} articles publiés sur les dernières 24 h (non classés):\n\n${list}\n\nJSON:`;
}
export function parseTriage(parsed, candidates) {
  return (parsed?.sujets || []).map(s => {
    const idx = [...new Set((s?.articles || []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= candidates.length))];
    if (!idx.length || !s.label) return null;
    const arts = idx.map(n => candidates[n - 1]);
    return { label: String(s.label).slice(0, 120), kind: KINDS.has(s.kind) ? s.kind : 'ignorer', tier: TIERS.has(s.tier) ? s.tier : 'C', nouveau: s.nouveau !== false, raison: String(s.raison || '').slice(0, 200), articles: arts, coverage: Math.max(...arts.map(a => a.coverage || 1)) };
  }).filter(Boolean);
}
// Décision finale prise par le code (pas par le modèle): règles lisibles, testables, réglables par profil.
export function selectStories(stories, profile, opts = {}) {
  const maxMain = opts.maxMain ?? 5, maxBrief = opts.maxBrief ?? 4, minMain = opts.minMain ?? 3;
  const slots = profile.conversationSlots ?? 2;
  const live = stories.filter(s => s.kind !== 'ignorer' && s.nouveau !== false && s.tier !== 'C');
  live.sort((a, b) => (a.tier === b.tier ? 0 : a.tier === 'A' ? -1 : 1) || b.coverage - a.coverage || (a.kind === 'domaine' ? 0 : 1) - (b.kind === 'domaine' ? 0 : 1));
  const deal = profile.modules?.ma ? live.find(s => s.kind === 'deal' && s.tier === 'A') || null : null;
  const pool = live.filter(s => s !== deal && s.kind !== 'deal');
  const main = [], rest = [];
  let conv = 0;
  for (const s of pool.filter(x => x.tier === 'A')) {
    if (main.length < maxMain && (s.kind !== 'conversation' || conv < slots)) { main.push(s); if (s.kind === 'conversation') conv++; } else rest.push(s);
  }
  const bs = pool.filter(x => x.tier === 'B');
  while (main.length < minMain && bs.length) main.push(bs.shift()); // plancher: un brief de moins de 3 sujets n'a pas de sens
  const leftovers = [...rest, ...bs.filter(x => x.kind === 'domaine'), ...live.filter(x => x.kind === 'deal' && x !== deal)];
  return { main, brief: leftovers.slice(0, maxBrief), deal };
}
export function leadArticle(arts, used = new Set()) {
  const pref = a => { const i = LEAD_PREF.indexOf(a.source); return i < 0 ? 99 : i; };
  return [...arts].filter(a => !used.has(a.link)).sort((a, b) => pref(a) - pref(b) || (b.desc || '').length - (a.desc || '').length)[0] || null;
}

export function buildWriterSystem(profile, now = new Date(), hasDeal = false) {
  const m = profile.modules || {};
  const q = (on, text) => (on ? '"' + text + '"' : 'null');
  return `Tu es le rédacteur d'un morning brief pour un public français. Date: ${dateFr(now)}.
Public cible: ${profile.audience}
${MISSION}
Les sujets ont DÉJÀ été choisis par la rédaction: tu ne choisis rien, tu rédiges, dans l'ordre donné, un article par SUJET et une phrase par BREF.
RÈGLES:
- FIDÉLITÉ: n'utilise que ce qui figure dans les articles fournis pour le sujet. N'ajoute aucun chiffre, aucun nom, aucun contexte venant de ta mémoire. Si l'information manque, écris plus court.
- Style: clair, factuel, direct. Va à l'essentiel: ce qui s'est passé et pourquoi c'est important. Pas de détails secondaires.
- "contenu": 5 phrases maximum. "teaser": 1 phrase. "titre": titre de presse, fait précis.
- "section" = le type exact du sujet: economie|business|tech|politique|football|tennis|f1|basketball|cyclisme|rugby|culture|monde|science. Elle doit correspondre au contenu réel.
- BREF: UNE phrase factuelle, le fait et son enjeu.
Champs optionnels (null si rien de solide):
- "bourse": ${m.bourse ? 'chiffres de marché présents dans les articles fournis uniquement, au format >>> NomSté: événement + variation %. N\'invente aucun chiffre. Sinon null' : 'null'}
- "ephemeride": ${m.ephemeride ? "fait historique sur cette date, UNIQUEMENT si tu en es certain et qu'il est vraiment marquant. Sinon null" : 'null'}
- "stat": ${m.stat ? 'donnée économique de fond précise et récente, sans lien avec les sujets du jour, UNIQUEMENT si tu la connais avec certitude et peux nommer la source. Sinon null' : 'null'}
- "savais": ${m.savais ? "fait scientifique, médical, historique ou naturel court et surprenant, UNIQUEMENT si tu en es certain. Sinon null" : 'null'}
- "ma": ${hasDeal ? '2 phrases sur la transaction du SUJET DEAL fourni' : 'null'}
Réponds en JSON valide, qui commence par {:
{"titre":"titre de presse accrocheur 8-12 mots, UN seul sujet","bourse":${q(m.bourse, 'string')},"ephemeride":${q(m.ephemeride, 'string')},"stat":${m.stat ? '{"fait":"string","source":"string"}' : 'null'},"ma":${q(hasDeal, 'string')},"savais":${q(m.savais, 'string')},"articles":[{"i":0,"section":"string","emoji":"string","titre":"string","teaser":"string","contenu":"string"}],"enbref":[{"i":0,"texte":"string"}]}`;
}
function storyBlock(label, s) {
  return `${label}: ${s.label}\n` + s.articles.slice(0, 3).map(a => `  - ${a.source}, ${ageLabel(a.ageH)}: ${a.title}${a.desc ? '. ' + a.desc : ''}`).join('\n');
}

// ---------- Génération d'un profil ----------
async function singleStage(profileId, profile, ctx, call) {
  const { now, candidates, history } = ctx;
  const list = candidates.map((a, i) => `[${i + 1}] ${a.source} - publié ${ageLabel(a.ageH)}${a.coverage > 1 ? ' - sujet repris par ' + a.coverage + ' médias' : ''}\nTitre: ${a.title}${a.desc ? '\nDesc: ' + a.desc : ''}\nURL_SOURCE: ${a.link}`).join('\n\n');
  const user = `${candidates.length} articles du ${dateFr(now)}:\n\n${list}\n\nJSON:`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await call({ system: buildSystem(profile, history, now), user, maxTokens: 3500 });
    const v = validateBrief(safeJSON(r.text), candidates);
    if (v && v.articles.length >= MIN_ARTICLES) return v;
  }
  throw new Error(`Profil ${profileId}: brief invalide ou moins de ${MIN_ARTICLES} articles exploitables`);
}

async function twoStage(profileId, profile, ctx, call) {
  const { now, candidates, history } = ctx;
  let stories = null;
  for (let attempt = 0; attempt < 2 && !stories; attempt++) {
    const r = await call({ system: buildTriageSystem(profile, history, now), user: buildTriageUser(candidates), maxTokens: 4000 });
    const st = parseTriage(safeJSON(r.text), candidates);
    if (st.length >= 3) stories = st;
  }
  if (!stories) throw new Error('triage invalide');
  const sel = selectStories(stories, profile);

  // Le code attribue l'article de référence (lien, source): le modèle ne peut plus inventer un lien.
  const used = new Set();
  const main = [];
  for (const s of sel.main) { const lead = leadArticle(s.articles, used); if (lead) { used.add(lead.link); main.push({ story: s, lead }); } }
  if (main.length < MIN_ARTICLES) throw new Error('moins de ' + MIN_ARTICLES + ' sujets retenus');
  const brief = [];
  for (const s of sel.brief) { const lead = leadArticle(s.articles, used); if (lead) { used.add(lead.link); brief.push({ story: s, lead }); } }

  const blocks = [
    'SUJETS À RÉDIGER (dans cet ordre):', ...main.map((m, i) => storyBlock('SUJET ' + i, m.story)),
    ...(brief.length ? ['', 'BREFS (une phrase chacun):', ...brief.map((m, i) => storyBlock('BREF ' + i, m.story))] : []),
    ...(sel.deal ? ['', storyBlock('SUJET DEAL (pour le champ ma)', sel.deal)] : [])
  ].join('\n');
  let parsed = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
    const r = await call({ system: buildWriterSystem(profile, now, !!sel.deal), user: blocks + '\n\nJSON:', maxTokens: 3500 });
    const p = safeJSON(r.text);
    if (p && Array.isArray(p.articles) && p.articles.length) parsed = p;
  }
  if (!parsed) throw new Error('rédaction invalide');

  const byI = (arr, i) => (arr || []).find(x => Number(x?.i) === i);
  const articles = main.map((m, i) => {
    const w = byI(parsed.articles, i) || {};
    const desc = m.lead.desc || '';
    return {
      section: SECTIONS.has(w.section) ? w.section : 'monde', emoji: w.emoji || '📰',
      titre: w.titre || m.lead.title, teaser: w.teaser || desc.slice(0, 140), contenu: w.contenu || desc,
      source: m.lead.source, lien: m.lead.link, publishedAt: m.lead.pub ? new Date(m.lead.pub).toISOString() : undefined, sujet: m.story.label
    };
  });
  const enbref = brief.map((m, i) => ({ texte: byI(parsed.enbref, i)?.texte, source: m.lead.source, lien: m.lead.link })).filter(x => x.texte);

  const placed = new Map();
  main.forEach(m => placed.set(m.story, 'principal'));
  brief.forEach(m => placed.set(m.story, 'bref'));
  if (sel.deal) placed.set(sel.deal, 'deal');
  const covered = new Set([...placed.keys()].flatMap(s => s.articles.map(a => a.link)));
  const warnings = candidates.filter(a => a.coverage >= 3 && !covered.has(a.link)).sort((x, y) => y.coverage - x.coverage).slice(0, 5)
    .map(a => `Sujet très repris non retenu (${a.coverage} médias): ${a.title}`);
  warnings.forEach(w => console.warn(`[${profileId}] ${w}`));

  return {
    titre: parsed.titre, bourse: parsed.bourse ?? null, ephemeride: parsed.ephemeride ?? null, stat: parsed.stat ?? null, ma: sel.deal ? parsed.ma ?? null : null, savais: parsed.savais ?? null,
    articles, enbref,
    editorial: { mode: 'deux-etapes', stories: stories.map(s => ({ label: s.label, kind: s.kind, tier: s.tier, nouveau: s.nouveau, coverage: s.coverage, raison: s.raison, placement: placed.get(s) || null })), warnings }
  };
}

async function addComprendre(brief, profileId, now, call) {
  try {
    const items = brief.articles.map((a, i) => `[${i}] "${a.titre}" (${a.source}). ${a.contenu}`).join('\n');
    const r = await call({ system: buildComprendreSystem(now), user: items + '\n\nJSON:', maxTokens: 4500 });
    const parsed = safeJSON(r.text);
    for (const x of parsed?.articles || []) {
      const a = brief.articles[x.i];
      if (a && Array.isArray(x.sections) && x.sections.length) a.comprendre = { sections: x.sections.slice(0, 4).map(s => ({ emoji: s.emoji || '•', titre: String(s.titre || ''), texte: String(s.texte || '') })) };
    }
  } catch (e) { console.warn(`[${profileId}] Comprendre non généré: ${e.message}`); }
}

export async function generateProfile(profileId, profile, ctx) {
  const { now, claude } = ctx;
  const usage = { input_tokens: 0, output_tokens: 0 };
  const call = async a => { const r = await claude(a); usage.input_tokens += r.usage?.input_tokens || 0; usage.output_tokens += r.usage?.output_tokens || 0; return r; };
  let brief;
  try { brief = await twoStage(profileId, profile, ctx, call); }
  catch (e) {
    console.warn(`[${profileId}] Sélection en deux étapes impossible (${e.message}): repli sur une seule étape`);
    brief = await singleStage(profileId, profile, ctx, call);
    brief.editorial = { mode: 'repli-une-etape', reason: e.message };
  }
  await addComprendre(brief, profileId, now, call);
  const p = parisParts(now);
  return { ...brief, profile: profileId, date: p.date, _date: p.date, generatedAt: now.toISOString(), sourceCount: ctx.candidates.length, costUSD: Number(costUSD(usage).toFixed(4)) };
}

// ---------- Écriture + purge ----------
export function writeBrief(root, profileId, brief) {
  const dir = path.join(root, 'data', profileId);
  fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify(brief, null, 1);
  for (const name of [`${brief.date}.json`, 'latest.json']) {
    const tmp = path.join(dir, name + '.tmp');
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, path.join(dir, name));
  }
  const old = fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().slice(0, -60);
  old.forEach(f => fs.unlinkSync(path.join(dir, f)));
}
export function shouldRun({ force, minHour, latestDate, now }) {
  if (force) return { run: true, why: 'forcé' };
  const p = parisParts(now);
  if (p.hour < minHour) return { run: false, why: `il est ${p.hour} h à Paris, avant ${minHour} h` };
  if (latestDate === p.date) return { run: false, why: 'brief du jour déjà généré' };
  return { run: true, why: 'ok' };
}

// ---------- Main ----------
async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force') || process.env.FORCE === '1';
  const dry = args.includes('--dry');
  const only = args.includes('--profile') ? args[args.indexOf('--profile') + 1] : null;
  const minHour = Number(process.env.MIN_HOUR_PARIS ?? 5);
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) { console.error('ANTHROPIC_API_KEY manquante'); process.exit(1); }
  const profiles = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'profiles.json'), 'utf8'));
  const now = new Date();
  const todo = Object.entries(profiles).filter(([id]) => !only || id === only).filter(([id]) => {
    let latestDate = null;
    try { latestDate = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', id, 'latest.json'), 'utf8')).date; } catch { /* pas encore de brief */ }
    const s = shouldRun({ force, minHour, latestDate, now });
    console.log(`[${id}] ${s.run ? 'génération' : 'ignoré'}: ${s.why}`);
    return s.run;
  });
  if (!todo.length) return;
  const { all, report } = await fetchAllArticles();
  console.log(`Sources: ${report.feedsOk} OK, ${report.feedsFailed.length} en échec${report.feedsFailed.length ? ' -> ' + report.feedsFailed.join('; ') : ''}`);
  const candidates = pickCandidates(all, now);
  console.log(`${all.length} articles lus, ${candidates.length} candidats frais`);
  if (candidates.length < MIN_ARTICLES) { console.error('Pas assez d\'articles frais: brief non régénéré (le précédent reste en ligne)'); process.exit(1); }
  let failed = 0, total = 0;
  for (const [id, profile] of todo) {
    try {
      const history = loadHistory(id, parisParts(now).date);
      const brief = await generateProfile(id, profile, { now, candidates, history, claude: a => callClaude(a, { apiKey }) });
      total += brief.costUSD;
      console.log(`[${id}] OK: ${brief.articles.length} articles, ${brief.costUSD} USD`);
      if (!dry) writeBrief(ROOT, id, brief);
    } catch (e) { failed++; console.error(`[${id}] ÉCHEC: ${e.message}`); }
  }
  console.log(`Coût total du jour: ${total.toFixed(4)} USD`);
  if (failed) process.exit(1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
