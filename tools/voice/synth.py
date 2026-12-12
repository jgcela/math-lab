"""Records the natural-voice clips and packs them into banks.

    node tools/voice/collect.js > /tmp/voice-texts.json
    python3 tools/voice/synth.py /tmp/voice-texts.json --model kokoro-v1.0.onnx --voices voices-v1.0.bin

Voice: Kokoro-82M (Apache-2.0), voice af_heart, American English, run locally with kokoro-onnx.
Model files: https://github.com/thewh1teagle/kokoro-onnx/releases (model-files-v1.0).
Clips are cached by text in --cache, so a re-run only records new sentences.
Output: audio/<bank>.mp3 (clips separated by silence) and audio/manifest.js (CM.VOICE).
A bank is 'common' (numbers and engine messages), one mission id, or one grade 2 problem. A clip used by several missions
is copied into each of their banks so a mission only ever loads two files."""
import argparse, hashlib, json, os, subprocess, sys
import numpy as np, soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('texts'); ap.add_argument('--model', required=True); ap.add_argument('--voices', required=True)
ap.add_argument('--voice', default='af_heart'); ap.add_argument('--speed', type=float, default=0.92)
ap.add_argument('--cache', default=os.path.expanduser('~/.cache/catholic-math-voice'))
ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '..', '..', 'audio'))
ap.add_argument('--shard', default='0/1', help='i/n: record only every n-th clip (to run in parallel), then pack with --pack-only')
ap.add_argument('--pack-only', action='store_true')
a = ap.parse_args()
RATE = 24000
GAP = int(0.25 * RATE)

d = json.load(open(a.texts))
NUMBERS = [str(n) for n in range(100)] + [str(h * 100) for h in range(1, 10)]
banks = {'common': ['n:' + n for n in NUMBERS] + ['s:' + x for x in d['common']['sentences']] + ['f:' + x for x in d['common']['frags']]}
for mid, b in d['missions'].items():
    keys = ['s:' + x for x in b['sentences']] + ['f:' + x for x in b['frags']]
    banks[mid] = [k for k in dict.fromkeys(keys) if k not in set(banks['common'])]
# Grade 2 fixed problem sets: each problem's own sentences go in a small bank ('<mission>.p<n>'),
# loaded when that problem opens; manifest.problems maps '<mission>.<x>-<y>' to it.
# A sentence said on several problems of a mission goes to the mission's bank instead.
from collections import Counter
GROUP = 6
problems = {}
for mid, b in d['missions'].items():
    probs = b.get('problems') or {}
    if not probs: continue
    used = Counter(s for p in probs.values() for s in set(p['sentences']))
    shared = [k for k in ('s:' + s for s, c in used.items() if c > 1) if k not in set(banks['common'])]
    banks[mid] = banks[mid] + shared
    # Problems are packed 6 to a file (a site may cap its file count); a problem still loads only its file.
    for i, (pk, p) in enumerate(probs.items()):
        name = f'{mid}.p{i // GROUP}'
        banks.setdefault(name, []).extend('s:' + s for s in p['sentences'] if used[s] == 1)
        problems[f'{mid}.{pk}'] = name
for k in banks: banks[k] = list(dict.fromkeys(banks[k]))

def spoken(key):
    """The text the model reads for a key."""
    t = key[2:]
    t = t.strip(' ,;:')
    t = t.replace('"', '').replace('’', "'")
    if key.startswith('f:') and not t.endswith(('.', '?', '!')):
        t = t  # a piece in the middle of a sentence: no final period, so the pitch doesn't drop as much
    return t

def cache_path(key):
    h = hashlib.sha1(f'{a.voice}|{a.speed}|{spoken(key)}'.encode()).hexdigest()[:16]
    return os.path.join(a.cache, h + '.wav')

def trim(x, thr=0.01, pad=int(0.02 * RATE)):
    idx = np.where(np.abs(x) > thr)[0]
    if not len(idx): return x
    return x[max(0, idx[0] - pad): idx[-1] + pad]

os.makedirs(a.cache, exist_ok=True)
allkeys = list(dict.fromkeys(k for ks in banks.values() for k in ks))
if not a.pack_only:
    from kokoro_onnx import Kokoro
    k = Kokoro(a.model, a.voices)
    i, n = map(int, a.shard.split('/'))
    todo = [key for j, key in enumerate(allkeys) if j % n == i and not os.path.exists(cache_path(key))]
    print(f'shard {i}/{n}: {len(todo)} to record', file=sys.stderr)
    for j, key in enumerate(todo):
        audio, sr = k.create(spoken(key), voice=a.voice, speed=a.speed, lang='en-us')
        assert sr == RATE
        audio = trim(np.asarray(audio, dtype=np.float32))
        peak = float(np.max(np.abs(audio))) or 1.0
        audio = audio * (0.89 / peak)
        tmp = cache_path(key) + '.tmp.wav'
        sf.write(tmp, audio, RATE, subtype='PCM_16'); os.replace(tmp, cache_path(key))
        if j % 50 == 0: print(f'  {j}/{len(todo)} {key[:60]}', file=sys.stderr)
    if n > 1: sys.exit(0)

missing = [key for key in allkeys if not os.path.exists(cache_path(key))]
if missing: sys.exit(f'{len(missing)} clips not recorded yet, e.g. {missing[:3]}')
os.makedirs(a.out, exist_ok=True)
manifest = {'rate': RATE, 'path': 'audio/', 'voice': f'Kokoro-82M {a.voice}', 'problems': problems, 'banks': {}}
for name, keys in banks.items():
    if not keys: continue
    parts, clips, pos = [np.zeros(GAP, np.float32)], {}, GAP
    for key in keys:
        x, sr = sf.read(cache_path(key), dtype='float32')
        clips[key] = [pos, len(x)]
        parts += [x, np.zeros(GAP, np.float32)]; pos += len(x) + GAP
    wav = os.path.join(a.cache, f'bank-{name}.wav')
    sf.write(wav, np.concatenate(parts), RATE, subtype='PCM_16')
    mp3 = os.path.join(a.out, f'{name}.mp3')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', str(RATE), '-c:a', 'libmp3lame', '-b:a', '32k', mp3], check=True)
    manifest['banks'][name] = clips
    print(f'{name}: {len(keys)} clips, {pos / RATE:.0f} s, {os.path.getsize(mp3) // 1024} KB', file=sys.stderr)
with open(os.path.join(a.out, 'manifest.js'), 'w') as f:
    f.write('/* Generated by tools/voice/synth.py. Natural-voice clips: bank → key → [start, length] in samples. */\n')
    f.write('window.CM = window.CM || {};\nCM.VOICE = ' + json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + ';\n')
