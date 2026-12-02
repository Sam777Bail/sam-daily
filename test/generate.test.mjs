import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as g from '../scripts/generate.mjs';

const NOW = new Date('2026-12-03T04:30:00Z'); // 05:30 à Paris (hiver)
const h = n => new Date(NOW - n * 3600000).toUTCString();

test('parseFeed: RSS, CDATA, entités, Atom', () => {
  const rss = `<rss><channel><item><title><![CDATA[Titre &amp; test]]></title><description>&lt;p&gt;Texte &eacute;l&eacute;&lt;/p&gt;</description><link>https://a.fr/1</link><pubDate>${h(2)}</pubDate></item>
  <item><title>Sans lien http</title><link>http://a.fr/2</link><pubDate>${h(2)}</pubDate></item></channel></rss>`;
  const r = g.parseFeed(rss, 'X');
  assert.equal(r.length, 1);
  assert.equal(r[0].title, 'Titre & test');
  assert.equal(r[0].link, 'https://a.fr/1');
  const atom = `<feed><entry><title>Titre atom long</title><link href="https://b.fr/9"/><updated>2026-12-03T01:00:00Z</updated><summary>Résumé</summary></entry></feed>`;
  const a = g.parseFeed(atom, 'Y');
  assert.equal(a[0].link, 'https://b.fr/9'); assert.equal(a[0].pub, '2026-12-03T01:00:00Z');
});

test('pickCandidates: fraîcheur, doublons, quotas', () => {
  const all = [
    { title: 'A', link: 'https://x/a', source: 'BFM Business', pub: h(2) },
    { title: 'A bis', link: 'https://x/a', source: 'BFM Business', pub: h(2) },
    { title: 'vieux', link: 'https://x/o', source: 'BFM Business', pub: h(24 * 30) },
    { title: 'sans date', link: 'https://x/n', source: 'Le Monde', pub: '' },
    { title: 'futur', link: 'https://x/f', source: 'Le Monde', pub: h(-9) },
    ...[1, 2, 3, 4, 5].map(i => ({ title: 'eq' + i, link: 'https://x/eq' + i, source: "L'Equipe", pub: h(i) }))
  ];
  const out = g.pickCandidates(all, NOW);
  assert.deepEqual(out.map(a => a.title).sort(), ['A', 'eq1', 'eq2']);
});

test('parisParts / shouldRun', () => {
  assert.equal(g.parisParts(NOW).date, '2026-12-03');
  assert.equal(g.parisParts(NOW).hour, 5);
  const summer = new Date('2026-07-10T03:00:00Z');
  assert.equal(g.parisParts(summer).hour, 5);
  assert.equal(g.shouldRun({ force: false, minHour: 5, latestDate: '2026-12-02', now: NOW }).run, true);
  assert.equal(g.shouldRun({ force: false, minHour: 5, latestDate: '2026-12-03', now: NOW }).run, false);
  assert.equal(g.shouldRun({ force: false, minHour: 5, latestDate: null, now: new Date('2026-12-03T03:00:00Z') }).run, false); // 04 h Paris
  assert.equal(g.shouldRun({ force: true, minHour: 5, latestDate: '2026-12-03', now: NOW }).run, true);
});

test('buildSystem: modules désactivés = null JSON, pas de "null" texte', () => {
  const p = JSON.parse(fs.readFileSync(new URL('../config/profiles.json', import.meta.url)));
  const on = g.buildSystem(p.finance, { titles: [], savais: [], stats: [] }, NOW);
  assert.match(on, /"ma":"Si une grosse transaction/);
  assert.doesNotMatch(on, /2026\)/);
  const off = g.buildSystem({ ...p.finance, modules: {}, sportMax: 0 }, { titles: ['T1'], savais: [], stats: [] }, NOW);
  assert.match(off, /"ma":null,"savais":null\}/);
  assert.match(off, /"bourse":null,"ephemeride":null,"stat":null/);
  assert.match(off, /Aucun article sport/);
  assert.match(off, /DÉJÀ COUVERTS[^\n]*T1/);
});

test('validateBrief: liens inventés et doublons retirés, source forcée', () => {
  const cands = [{ link: 'https://x/a', source: 'BFM Business', pub: h(2) }, { link: 'https://x/b', source: 'Le Monde', pub: h(3) }];
  const v = g.validateBrief({ articles: [{ titre: '1', lien: 'https://x/a', source: 'Bidon' }, { titre: '2', lien: 'https://inventé/z' }, { titre: '3', lien: 'https://x/a' }, { titre: '4', lien: 'https://x/b' }] }, cands);
  assert.deepEqual(v.articles.map(a => a.titre), ['1', '4']);
  assert.equal(v.articles[0].source, 'BFM Business');
});

test('callClaude: réessaie sur 529/500 puis réussit; ne réessaie pas sur 400', async () => {
  let n = 0;
  const f = async () => { n++; return n < 3 ? { ok: false, status: 529, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '{}' }], usage: { input_tokens: 10, output_tokens: 5 } }) }; };
  const r = await g.callClaude({ system: 's', user: 'u', maxTokens: 10 }, { fetchImpl: f, apiKey: 'k', sleep: async () => {} });
  assert.equal(n, 3); assert.equal(r.usage.output_tokens, 5);
  let m = 0;
  const bad = async () => { m++; return { ok: false, status: 400, json: async () => ({ error: { message: 'bad' } }) }; };
  await assert.rejects(g.callClaude({ system: 's', user: 'u', maxTokens: 10 }, { fetchImpl: bad, apiKey: 'k', sleep: async () => {} }), /bad/);
  assert.equal(m, 1);
});

test('generateProfile + writeBrief + loadHistory (bout en bout, modèle simulé)', async () => {
  const cands = g.pickCandidates([1, 2, 3, 4].map(i => ({ title: 'Titre article ' + i, desc: 'desc', link: 'https://x/' + i, source: i % 2 ? 'BFM Business' : 'Le Monde', pub: h(i) })), NOW);
  const calls = [];
  const claude = async ({ system, maxTokens }) => {
    calls.push(maxTokens);
    if (/4 sections/.test(system)) return { text: JSON.stringify({ articles: [{ i: 0, sections: [{ emoji: 'a', titre: 'Contexte', texte: 't' }, { emoji: 'b', titre: 'Impact', texte: 'u' }] }] }), usage: { input_tokens: 1000, output_tokens: 500 } };
    const articles = cands.map(c => ({ section: 'business', emoji: 'x', titre: 'T ' + c.title, teaser: 't', contenu: 'c', source: 'x', lien: c.link }));
    return { text: 'ok voici ' + JSON.stringify({ titre: 'Titre du jour', bourse: null, stat: null, ma: null, savais: null, articles }), usage: { input_tokens: 3000, output_tokens: 1500 } };
  };
  const profile = JSON.parse(fs.readFileSync(new URL('../config/profiles.json', import.meta.url))).finance;
  const b = await g.generateProfile('finance', profile, { now: NOW, candidates: cands, history: { titles: [], savais: [], stats: [] }, claude });
  assert.equal(b.articles.length, 4); assert.equal(b.date, '2026-12-03'); assert.equal(b.profile, 'finance');
  assert.ok(b.articles[0].comprendre.sections.length === 2 && !b.articles[1].comprendre);
  assert.ok(b.costUSD > 0 && b.costUSD < 0.05);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dn-'));
  g.writeBrief(root, 'finance', b);
  assert.ok(fs.existsSync(path.join(root, 'data/finance/latest.json')));
  assert.ok(fs.existsSync(path.join(root, 'data/finance/2026-12-03.json')));
  const hist = g.loadHistory('finance', '2026-12-04', root);
  assert.equal(hist.titles.length, 4);
  assert.equal(g.loadHistory('finance', '2026-12-03', root).titles.length, 0); // le jour même n'est pas de l'historique
});

test('generateProfile échoue si le modèle ne renvoie que des liens inventés', async () => {
  const cands = g.pickCandidates([1, 2, 3].map(i => ({ title: 'Titre article ' + i, link: 'https://x/' + i, source: 'Le Monde', pub: h(i) })), NOW);
  const claude = async () => ({ text: JSON.stringify({ articles: [{ titre: 'a', lien: 'https://faux/1' }] }), usage: { input_tokens: 1, output_tokens: 1 } });
  await assert.rejects(g.generateProfile('finance', {}, { now: NOW, candidates: cands, history: { titles: [], savais: [], stats: [] }, claude }), /invalide/);
});
