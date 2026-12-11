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

let seed = 11; const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
CM.MISSIONS.forEach(m => {
  const b = out.missions[m.id] = { sentences: new Set(), frags: new Set() };
  const T = CM.TYPES[m.type];
  const items = m.items.slice();
  if (m.random) [1, 2, 3, 4].forEach(t => { for (let n = 0; n < 400; n++) items.push(CM.genItem(m, t, null, rng)); });
  items.forEach(item => {
    const whole = !m.random;
    const r = { mission: m, item, tier: item.tier, attempts: 0, hint: 0, solved: false };
    T.init(r);
    addText(b, S.prompt(T.view(r)), whole);
    const res = T.check(r) || {};
    if (res.nudge) addText(b, res.nudge, whole);
    if (res.err) r.err = res.err;
    [1, 2].forEach(lv => { const h = T.hint(r, lv); addText(b, lv === 1 ? 'Not yet. ' + h : h, whole); });
    T.show(r);
    const done = T.check(r) || {};
    if (done.note) addText(b, done.note, whole);
    addText(b, T.explain(r), whole);
  });
});

/* Templates: quoted and backtick strings that read like sentences. A type file's strings go to the missions
 * of that type; the engine's strings (finish messages) go to the common bank. */
function harvest(text, bucket) {
  const re = /(['`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
  let mm;
  while ((mm = re.exec(text))) {
    let s = mm[2];
    if (/<|=>|data-|class=|\.js|^[a-z#\[]/.test(s) || !/ /.test(s) || !/[.?!]$/.test(s.trim())) continue;
    s = s.replace(/\$\{[^}]*\}/g, '7').replace(/\\u2019/g, '\u2019').replace(/\\u2014/g, '\u2014').replace(/\\'/g, "'");
    if (/[${}]|''/.test(s)) continue;
    addText(bucket, s, false);
  }
}
harvest(fs.readFileSync(path.join(root, 'js/engine.js'), 'utf8'), out.common);
CM.MISSIONS.forEach(m => { const f = typeOf[m.type]; if (f) harvest(fs.readFileSync(path.join(root, f), 'utf8'), out.missions[m.id]); else console.error('no source file for type', m.type); });
/* Messages from taps whose words change (not only their numbers). Counting taps say numbers only: always recorded. */
const ONE = ['one', 'ten', 'hundred'], NAMES = ['ones', 'tens', 'hundreds'];
[1, 2].forEach(i => addText(out.missions['g2-sub-column'], `1 ${ONE[i]} became 10 ${NAMES[i - 1]}.`, true));
[1, 2].forEach(i => addText(out.missions['g3-sub-regroup'], `1 ${ONE[i]} became 10 ${NAMES[i - 1]}.`, true));
['flowers', 'vegetables'].forEach(n => addText(out.missions['g5-garden'], `That plot already has ${n}.`, true));

const json = { missions: {}, common: { sentences: [...out.common.sentences].sort(), frags: [...out.common.frags].sort() } };
for (const [id, b] of Object.entries(out.missions)) json.missions[id] = { sentences: [...b.sentences].sort(), frags: [...b.frags].sort() };
process.stdout.write(JSON.stringify(json, null, 1));
