/* Read-aloud for pre-readers (K\u20132 band) and stage missions.
 * Natural voice: clips recorded ahead of time with an open neural voice (tools/voice), played with Web Audio.
 * Anything without clips is read by the browser's built-in voice (Web Speech API). Nothing leaves the device.
 * The text helpers are pure so they can be tested under Node. */
(function (CM) {
  'use strict';
  const S = CM.Speech = {};
  const g = typeof window !== 'undefined' ? window : {};
  const synth = g.speechSynthesis || null;
  const Utter = g.SpeechSynthesisUtterance || null;

  /* ---------- text ---------- */
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: '\u2013', mdash: '\u2014', times: '\u00d7', divide: '\u00f7', minus: '\u2212' };
  /* Turns the HTML the app renders into a sentence a voice can read. */
  S.plain = function (html) {
    let s = String(html == null ? '' : html);
    // A fraction is drawn as two stacked numbers; read its label ("1 out of 2") instead.
    s = s.replace(/<span class="frac"[^>]*aria-label="([^"]*)"[^>]*>(?:<span[^>]*>[^<]*<\/span>)*<\/span>/g, ' $1 ');
    s = s.replace(/<(br|\/p|\/li|\/div)\b[^>]*>/gi, '. ');
    s = s.replace(/<[^>]*>/g, '');
    s = s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isNaN(n) ? '' : String.fromCharCode(n); }
      return ENT[e.toLowerCase()] !== undefined ? ENT[e.toLowerCase()] : '';
    });
    s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
    s = s.replace(/(\d)\s*\u2013\s*(\d)/g, '$1 to $2');
    s = s.replace(/\s*\u2212\s*/g, ' minus ').replace(/\s*\u00d7\s*/g, ' times ').replace(/\s*\u00f7\s*/g, ' divided by ').replace(/\s+=\s+/g, ' equals ').replace(/(\d)\s*\+\s*(?=\d)/g, '$1 plus ');
    s = s.replace(/[\u2013\u2014]/g, ', ').replace(/\u2192/g, ' ');
    s = s.replace(/\s+/g, ' ').replace(/\s+([.,!?])/g, '$1').replace(/([.!?])(\s*[.])+/g, '$1').replace(/^[\s.,]+/, '').trim();
    return s;
  };
  /* The instructions of a problem: the type's .prompt and .sub paragraphs, in order. */
  S.prompt = function (html) {
    const out = [], re = /<p class="(?:prompt|sub)"[^>]*>([\s\S]*?)<\/p>/g;
    let m;
    while ((m = re.exec(String(html)))) { const t = S.plain(m[1]); if (t) out.push(/[.!?]$/.test(t) ? t : t + '.'); }
    return out.join(' ');
  };

  /* ---------- settings ---------- */
  /* Read-aloud is offered where children may not read yet: the K\u20132 band. */
  /* and on every full-screen stage mission, where the speaker sits next to the instruction. */
  S.offered = mission => !!mission && (!!mission.stage || (CM.grade(mission.grade) || {}).band === 'k2');
  /* Per child, on by default. Stored with the child's progress. */
  S.on = () => CM.store.state.audio !== false;
  S.setOn = v => { CM.store.state.audio = !!v; if (!v) S.stop(); CM.store.save(); };

  /* ---------- pieces ----------
   * The natural voice plays recorded clips. A sentence is played whole when it was recorded whole;
   * otherwise it is cut at its numbers ("You have | 12 | ones.") and each piece is played in turn.
   * Numbers 0\u201399 and the hundreds are recorded once, so 747 = "seven hundred" + "forty-seven". */
  S.sentences = text => String(text || '').split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean);
  S.numKeys = function (n) {
    n = +n;
    if (!(n >= 0 && n < 1000) || n !== Math.floor(n)) return null;
    if (n < 100) return ['n:' + n];
    const h = Math.floor(n / 100) * 100, rest = n % 100;
    return rest ? ['n:' + h, 'n:' + rest] : ['n:' + h];
  };
  /* The keys a sentence needs, or null when it has a number the clips can't say. */
  S.pieces = function (sentence) {
    const out = [];
    for (const part of String(sentence).split(/(\d+)/)) {
      if (/^\d+$/.test(part)) { const k = S.numKeys(part); if (!k) return null; out.push(...k); continue; }
      const f = S.fragKey(part);
      if (f) out.push(f);
    }
    return out;
  };
  /* A text piece without its edge spaces; pure punctuation is just a pause. */
  S.fragKey = function (part) {
    const t = String(part).replace(/\s+/g, ' ').trim();
    return /[a-z]/i.test(t) ? 'f:' + t : null;
  };
  /* The clips an utterance needs, in order ('_' marks a pause between sentences), or null if any sentence can't be played with clips. */
  S.plan = function (text, has) {
    const keys = [];
    for (const sen of S.sentences(text)) {
      if (keys.length) keys.push('_');   // a breath between sentences
      if (has('s:' + sen)) { keys.push('s:' + sen); continue; }
      const p = S.pieces(sen);
      if (!p || !p.length || !p.every(has)) return null;
      if (S.natural && S.natural.stitched && p.length > 1) S.natural.stitched.push(sen);
      keys.push(...p);
    }
    return keys.length ? keys : null;
  };

  /* ---------- natural voice (recorded clips) ----------
   * audio/manifest.js (CM.VOICE) lists the clips of each bank: key \u2192 [start, length] in samples.
   * A bank is one MP3 with many clips separated by silence: 'common' (numbers, messages) and one per mission.
   * The two a mission uses are fetched and decoded when it opens. Nothing is generated on the device
   * and no service is called. */
  const N = S.natural = {};
  const AC = g.AudioContext || g.webkitAudioContext || null;
  let ctx = null, playing = [], token = 0, current = null, problem = null;
  const banks = {};               // bank \u2192 Promise<AudioBuffer>
  N.manifest = () => CM.VOICE || null;
  /* Where a clip is: the common bank, the open mission's bank, then the open problem's bank (grade 2). */
  N.find = function (key) {
    const m = N.manifest();
    if (!m) return null;
    for (const b of ['common', current, problem]) if (b && m.banks[b] && m.banks[b][key]) return [b, ...m.banks[b][key]];
    return null;
  };
  N.has = key => !!N.find(key);
  /* To compare: ?voice=device, or opening #voice-device once (#voice-natural switches back), uses the built-in voice. */
  const PREF = 'catholic-math-voice';
  const pref = () => { try { return g.localStorage && g.localStorage.getItem(PREF); } catch (e) { return null; } };
  N.wanted = () => !(g.location && /[?&]voice=device\b/.test(g.location.search)) && pref() !== 'device';
  function voiceRoute() {
    const m = g.location && /^#voice-(device|natural)$/.exec(g.location.hash);
    if (!m) return;
    try { g.localStorage.setItem(PREF, m[1]); } catch (e) { }
    g.location.replace('#');
  }
  if (g.addEventListener) { voiceRoute(); g.addEventListener('hashchange', voiceRoute); }
  N.supported = () => !!(AC && N.manifest() && typeof fetch === 'function' && N.wanted());
  function context() {
    // The clips are 24 kHz; a context at that rate decodes them at half the memory. Not every browser allows it.
    if (!ctx && AC) { try { ctx = new AC({ sampleRate: N.manifest().rate }); } catch (e) { try { ctx = new AC(); } catch (e2) { ctx = null; } } }
    return ctx;
  }
  function bank(name) {
    if (!banks[name]) {
      const m = N.manifest();
      banks[name] = fetch(m.path + name + '.mp3').then(res => { if (!res.ok) throw new Error(res.status); return res.arrayBuffer(); })
        .then(buf => new Promise((ok, no) => { const p = context().decodeAudioData(buf, ok, no); if (p && p.then) p.then(ok, no); }));
      banks[name].catch(() => { delete banks[name]; });
    }
    return banks[name];
  }
  /* Starts loading the banks a problem will use, so the first sentence plays without a wait.
   * Grade 2 problems come from fixed sets; each has a bank '<mission>.<x>-<y>' with its own sentences. */
  N.preload = function (missionId, item) {
    const m = N.manifest();
    current = missionId;
    problem = m && item && item.x != null && m.banks[`${missionId}.${item.x}-${item.y}`] ? `${missionId}.${item.x}-${item.y}` : null;
    // Decoded audio is large: keep only the banks in use.
    Object.keys(banks).forEach(b => { if (b !== 'common' && b !== current && b !== problem) delete banks[b]; });
    if (!N.supported() || !context()) return;
    ['common', current, problem].forEach(b => { if (b && m.banks[b]) bank(b); });
  };
  /* Sentences that had to be played from pieces since the page opened (to find what is still stitched). */
  N.stitched = [];
  N.stop = function () { token++; playing.forEach(src => { try { src.stop(); } catch (e) { } }); playing = []; };
  /* Plays the keys back to back. Resolves false if a bank can't load (then the built-in voice speaks). */
  N.play = function (keys) {
    const my = ++token, sr = N.manifest().rate;
    playing.forEach(src => { try { src.stop(); } catch (e) { } }); playing = [];
    const where = keys.map(k => k === '_' ? null : N.find(k));
    const need = [...new Set(where.filter(Boolean).map(w => w[0]))];
    return Promise.all(need.map(bank)).then(bufs => {
      if (my !== token) return true;
      const ac = context(), by = {};
      need.forEach((b, i) => { by[b] = bufs[i]; });
      if (ac.state === 'suspended' && ac.resume) ac.resume();
      let t = ac.currentTime + 0.05;
      where.forEach(w => {
        if (!w) { t += 0.3; return; }
        const [b, start, len] = w;
        const src = ac.createBufferSource();
        src.buffer = by[b]; src.connect(ac.destination);
        src.start(t, start / sr, len / sr);
        playing.push(src);
        t += len / sr + 0.03;   // pieces of one sentence follow each other closely
      });
      return true;
    }, () => false);
  };

  /* ---------- built-in voice (fallback) ---------- */
  // Prefer the high-quality voices a device may have installed (Natural, Premium, Enhanced), then known good ones.
  // The old compact voices (Samantha, Fred, Zira) sound robotic, so they come last.
  const PREFERRED = ['Ava', 'Zoe', 'Evan', 'Nathan', 'Allison', 'Susan', 'Microsoft Ava', 'Microsoft Jenny', 'Microsoft Aria', 'Microsoft Emma', 'Google US English', 'Samantha', 'Microsoft Zira'];
  let voice = null;
  S.pickVoice = function (voices) {
    const en = (voices || []).filter(v => /^en[-_]US/i.test(v.lang));
    const pool = en.length ? en : (voices || []).filter(v => /^en/i.test(v.lang));
    const score = v => {
      const i = PREFERRED.findIndex(p => v.name.indexOf(p) > -1);
      return (i > -1 ? 40 - i : 0) + (/natural|neural|premium/i.test(v.name) ? 100 : /enhanced/i.test(v.name) ? 80 : 0) + (v.localService ? 2 : 0) - (/novelty|whisper|bad news|bells|boing|bubbles|cellos|zarvox|trinoids|organ|jester|albert|fred|junior|ralph|kathy|superstar|wobble|grandpa|grandma|eddy|flo|reed|rocko|sandy|shelley/i.test(v.name) ? 200 : 0);
    };
    return pool.slice().sort((a, b) => score(b) - score(a))[0] || null;
  };
  function loadVoice() { if (synth) voice = S.pickVoice(synth.getVoices()); }
  if (synth) { loadVoice(); if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoice); }

  function device(t) {
    if (!synth || !Utter) return false;
    synth.cancel();
    const u = new Utter(t);
    if (!voice) loadVoice();
    if (voice) u.voice = voice;
    u.lang = voice ? voice.lang : 'en-US';
    u.rate = 0.95; u.pitch = 1;
    try { synth.speak(u); } catch (e) { return false; }
    return true;
  }
  S.supported = () => !!(synth && Utter) || N.supported();
  S.active = mission => S.supported() && S.offered(mission) && S.on();

  /* Speaks with the natural voice when every sentence has clips, otherwise with the device's voice. */
  S.say = function (text) {
    if (!S.supported()) return false;
    const t = S.plain(text);
    if (!t) return false;
    S.stop();
    const keys = N.supported() && context() ? S.plan(t, N.has) : null;
    if (!keys) {
      if (N.supported() && g.console && console.debug) console.debug('[voice] no clips for:', t);
      return device(t);
    }
    N.play(keys).then(ok => { if (!ok) device(t); });
    return true;
  };
  S.stop = () => { N.stop(); if (synth) synth.cancel(); };

  /* iPad and iPhone only allow speech that starts from a tap. Opening a mission goes through a page change,
   * so an empty utterance on the first tap unlocks the voice for the rest of the visit. */
  if ((synth && Utter || AC) && typeof document !== 'undefined') {
    const unlock = () => {
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
      if (synth && Utter) try { const u = new Utter(' '); u.volume = 0; synth.speak(u); } catch (e) { }
      // Web Audio also starts suspended on iPad: resume it and play one silent sample inside the tap.
      if (N.supported() && context()) try {
        if (ctx.resume) ctx.resume();
        const src = ctx.createBufferSource(); src.buffer = ctx.createBuffer(1, 1, 22050); src.connect(ctx.destination); src.start(0);
      } catch (e) { }
    };
    document.addEventListener('pointerdown', unlock, true);
    document.addEventListener('keydown', unlock, true);
  }
})(typeof window !== 'undefined' ? window.CM : global.CM);
