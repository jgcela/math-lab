/* Lists every clip the natural voice should have: `node tools/voice/collect.js > /tmp/voice-texts.json`
 * For each mission it runs the items (fixed items, plus many random ones for grade 2) through the same
 * steps the engine speaks: instruction, nudge, hints 1 and 2, worked solution, explanation.
 * Fixed missions get whole sentences (best rhythm). Every sentence is also cut into pieces at its numbers,
 * so random problems and messages from interactions can be played from pieces.
 * Message templates in the source files are harvested too, with a sample number in each ${...}. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..', '..');
const ctx = { window: {}, console };
ctx.global = ctx; ctx.window = ctx;
vm.createContext(ctx);
const files = ['data/standards.js', 'data/scope.js', 'data/curriculum.js', 'js/core.js', 'js/speech.js', 'js/stage.js', 'js/kid.js', 'js/types/shared.js', 'js/types/fractions.js', 'js/types/arith.js', 'js/types/grade2.js', 'js/types/tenframe.js', 'js/types/visual.js', 'js/types/garden.js', 'js/types/balance.js'];
const typeOf = {};   // mission type → the file that defines it
for (const f of files) {
  const before = new Set(Object.keys((ctx.CM && ctx.CM.TYPES) || {}));
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  Object.keys((ctx.CM && ctx.CM.TYPES) || {}).forEach(t => { if (!before.has(t)) typeOf[t] = f; });
}
const CM = ctx.CM, S = CM.Speech;
CM.store.load(null);

const out = { missions: {}, common: { sentences: new Set(), frags: new Set() } };
const addText = (bucket, text, whole) => {
  for (const sen of S.sentences(S.plain(text))) {
    if (whole || !/\d/.test(sen)) bucket.sentences.add(sen);
    const p = S.pieces(sen);
    if (p) p.forEach(k => { if (k.startsWith('f:') && !/[${}]/.test(k)) bucket.frags.add(k.slice(2)); });
  }
};

/* What a child can hear on one problem: instruction, nudges, hint 1 after each kind of mistake, hint 2,
 * the same before and after the trades or regroupings, the worked solution and its explanation. */
// Every mistake tag the mission types use (r.err), read from their source.
const ERRS = [null, ...new Set(files.filter(f => f.startsWith('js/types/')).flatMap(f => (fs.readFileSync(path.join(root, f), 'utf8').match(/(?:err: |r\.err === )'([a-z]+)'/g) || []).map(x => x.match(/'([a-z]+)'/)[1])))];
function problemTexts(m, item, add) {
  const T = CM.TYPES[m.type];
  const fresh = () => { const r = { mission: m, item, tier: item.tier, attempts: 0, hint: 0, solved: false }; T.init(r); return r; };
  const states = [fresh()];
  const mid = fresh(); T.show(mid); mid.answer = ''; ['d0', 'd1', 'd2', 'd3'].forEach(k => { mid[k] = ''; }); states.push(mid);
  const r0 = fresh();
  add(S.prompt(T.view(r0)));
  states.forEach(r => {
    add(S.prompt(T.view(r)));
    const res = T.check(r) || {};
    if (res.nudge) add(res.nudge);
    ERRS.forEach(e => { r.err = e; try { add('Not yet. ' + T.hint(r, 1)); } catch (x) { } });
    r.err = res.err || null;
    add(T.hint(r, 2));
  });
  const done = fresh(); T.show(done);
  const res = T.check(done) || {};
  if (res.note) add(res.note);
  add(T.explain(done));
}

CM.MISSIONS.forEach(m => {
  const b = out.missions[m.id] = { sentences: new Set(), frags: new Set(), problems: {} };
  if (m.random) {
    // Each problem of the fixed set gets its own small bank of whole sentences.
    [1, 2, 3, 4].forEach(t => CM.g2Pool(m.type, t).forEach(item => {
      const pb = b.problems[item.x + '-' + item.y] = { sentences: new Set(), frags: new Set() };
      problemTexts(m, item, text => addText(pb, text, true));
    }));
    // Pieces too, for the fixed examples and any message the problem banks miss.
    m.items.forEach(item => problemTexts(m, item, text => addText(b, text, false)));
    return;
  }
  m.items.forEach(item => problemTexts(m, item, text => addText(b, text, true)));
});

/* Templates: quoted and backtick strings that read like sentences. A type file's strings go to the missions
 * of that type; the engine's strings (finish messages) go to the common bank. */
function harvest(text, bucket) {
  const re = /(['`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
  let mm;
  while ((mm = re.exec(text))) {
    let s = mm[2];
    if (/<|=>|data-|class=|\.js|^[a-z#\[]/.test(s) || !/ /.test(s) || !/[.?!]$/.test(s.trim())) continue;
    const fixed = !/\$\{/.test(s);   // no interpolation: the sentence is always said exactly like this
    s = s.replace(/\$\{[^}]*\}/g, '7').replace(/\\u2019/g, '\u2019').replace(/\\u2014/g, '\u2014').replace(/\\'/g, "'");
    if (/[${}]|''/.test(s)) continue;
    addText(bucket, s, fixed);
  }
}
harvest(fs.readFileSync(path.join(root, 'js/engine.js'), 'utf8'), out.common);
CM.MISSIONS.forEach(m => { const f = typeOf[m.type]; if (f) harvest(fs.readFileSync(path.join(root, f), 'utf8'), out.missions[m.id]); else console.error('no source file for type', m.type); });
/* Messages from taps whose words change (not only their numbers). Counting taps say numbers only: always recorded. */
const ONE = ['one', 'ten', 'hundred'], NAMES = ['ones', 'tens', 'hundreds'];
[1, 2].forEach(i => addText(out.missions['g2-sub-column'], `1 ${ONE[i]} became 10 ${NAMES[i - 1]}.`, true));
[1, 2].forEach(i => addText(out.missions['g3-sub-regroup'], `1 ${ONE[i]} became 10 ${NAMES[i - 1]}.`, true));
CM.MISSIONS.filter(m => m.type === 'tenframe').forEach(m => { for (let n = 0; n <= 20; n++) addText(out.missions[m.id], `You have ${n}.`, true); });
['flowers', 'vegetables'].forEach(n => addText(out.missions['g5-garden'], `That plot already has ${n}.`, true));

const set = b => ({ sentences: [...b.sentences].sort(), frags: [...b.frags].sort() });
const json = { missions: {}, common: set(out.common) };
for (const [id, b] of Object.entries(out.missions)) {
  json.missions[id] = set(b);
  if (b.problems) { json.missions[id].problems = {}; for (const [k, pb] of Object.entries(b.problems)) json.missions[id].problems[k] = set(pb); }
}
process.stdout.write(JSON.stringify(json, null, 1));
