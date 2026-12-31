// The optional models: a Kaiju cut into chunks and a pilot's helmet, made up here from files we have and
// handed to the page by the browser, so nothing is written into the build. With them the chunks ride the body and come
// off it; without them the stand-ins do the same work. Neither way may log an error.
//   KAIJU_ROOT=../demo/work/stage node scripts/parts-check.mjs
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './lib/browser.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), STAGE = process.env.KAIJU_ROOT;
if (!STAGE || resolve(STAGE) === REPO) throw new Error('set KAIJU_ROOT to the staged build');
const port = 8876, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = join(REPO, 'demo/work/regress/parts');
mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const ok = (c, what) => { console.log(`${c ? '  ok  ' : ' FAIL '} ${what}`); if (!c) failed++; };

const real = join(REPO, 'web/public/assets/models');
const cut = join(REPO, 'demo/work/regress/parts/cut_parts.glb'), named = join(SHOTS, 'razormaw_parts.glb');
const py = `
import importlib.util, json, struct, sys
s = importlib.util.spec_from_file_location('split', ${JSON.stringify(join(REPO, 'scripts/split_kaiju_parts.py'))}); k = importlib.util.module_from_spec(s); s.loader.exec_module(k)
doc, blob = k.read_glb(${JSON.stringify(join(real, 'meshy/razormaw_rigged.glb'))})
p = doc['meshes'][0]['primitives'][0]
def view(a):
    a = doc['accessors'][a]; v = doc['bufferViews'][a['bufferView']]; n = {'SCALAR':1,'VEC3':3}[a['type']]; f = {5126:'f',5125:'I',5123:'H'}[a['componentType']]
    w = struct.calcsize(f)*n; st = v.get('byteStride', w); o = v.get('byteOffset',0)+a.get('byteOffset',0)
    return [struct.unpack_from('<%d%s'%(n,f), blob, o+i*st) for i in range(a['count'])]
pos = view(p['attributes']['POSITION']); nor = view(p['attributes']['NORMAL']); idx = [i[0] for i in view(p['indices'])]
lo = [min(q[a] for q in pos) for a in range(3)]; hi = [max(q[a] for q in pos) for a in range(3)]
def where(t):
    c = [(sum(pos[i][a] for i in t)/3-lo[a])/(hi[a]-lo[a]) for a in range(3)]
    if c[1] > .8 and c[2] > .55: return 'x'
    if .58 < c[1] < .72 and c[2] > .62 and .38 < c[0] < .62: return 'y'
    return 'z'
sets = {}
for i in range(0, len(idx), 3): sets.setdefault(where(idx[i:i+3]), []).append(idx[i:i+3])
out = {'asset':{'version':'2.0'},'scene':0,'scenes':[{'nodes':[]}],'nodes':[],'meshes':[],'accessors':[],'bufferViews':[],'materials':[{'pbrMetallicRoughness':{'baseColorFactor':[.3,.26,.2,1],'metallicFactor':0}}]}
data = b''
def put(rows, kind, f, ct):
    global data
    b = b''.join(struct.pack('<%d%s'%(len(r),f), *r) for r in rows)
    out['bufferViews'].append({'buffer':0,'byteOffset':len(data),'byteLength':len(b)}); data += b
    a = {'bufferView':len(out['bufferViews'])-1,'componentType':ct,'count':len(rows),'type':kind}
    if kind == 'VEC3': a['min'] = [min(r[i] for r in rows) for i in range(3)]; a['max'] = [max(r[i] for r in rows) for i in range(3)]
    out['accessors'].append(a); return len(out['accessors'])-1
for n, tris in enumerate(sets.values()):
    use = sorted({i for t in tris for i in t}); at = {v:i for i,v in enumerate(use)}
    prim = {'attributes':{'POSITION':put([pos[i] for i in use],'VEC3','f',5126),'NORMAL':put([nor[i] for i in use],'VEC3','f',5126)},'indices':put([(at[i],) for t in tris for i in t],'SCALAR','I',5125),'material':0}
    out['meshes'].append({'primitives':[prim]}); out['nodes'].append({'mesh':n}); out['scenes'][0]['nodes'].append(n)
out['buffers'] = [{'byteLength':len(data)}]
k.write_glb(${JSON.stringify(cut)}, out, data)
`;
const made = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
ok(made.status === 0, `a cut body to test with ${made.stderr.trim().split('\n').at(-1)}`);
const run = (a, env = {}) => spawnSync('python3', [join(REPO, 'scripts/split_kaiju_parts.py'), ...a], { encoding: 'utf8', env: { ...process.env, MESHY_API_KEY: '', ...env } });
const lab = run(['razormaw', '--from', cut, '--out', named]);
ok(lab.status === 0 && !lab.stdout.includes('NOT FOUND'), `pieces labelled: ${lab.stdout.split('\n').filter((l) => /jaws|chest/.test(l)).map((l) => l.trim()).join(' | ')}${lab.stderr}`);
ok(run(['razormaw', '--task', 'x']).status !== 0, 'without a key nothing is asked of Meshy');
ok(run(['razormaw', '--task', 'x'], { MESHY_API_KEY: 'k' }).stderr.includes('--yes'), 'credits are only spent with --yes');
ok(run(['razormaw', '--from', cut, '--out', join(SHOTS, 'razormaw_rigged.glb')]).status !== 0 && !existsSync(join(SHOTS, 'razormaw_rigged.glb')), 'a rigged body is never written over');

const server = spawn(join(REPO, 'target/release/kaiju-server'), ['--root', STAGE, '--port', String(port)], { stdio: 'ignore' });
const browser = await launch();
try {
  await sleep(500);
  for (const mode of ['stand-ins', 'optional models', 'broken files', 'shipped files']) {
    const page = await browser.newPage(), errors = [];
    await page.setViewport({ width: 1280, height: 720 });
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    // Served by the page itself: nothing on disk in the build is touched.
    await page.setRequestInterception(true);
    const glb = mode === 'broken files' ? Buffer.from('not a model') : readFileSync(named);
    page.on('request', (q) => {
      const u = new URL(q.url()).pathname;
      if (mode !== 'shipped files' && u.endsWith('/models/optional.json')) return void q.respond({ contentType: 'application/json', body: JSON.stringify({ files: mode === 'stand-ins' ? [] : ['pilots/aegis.glb', 'kaijus/razormaw_parts.glb'] }) });
      if (mode !== 'shipped files' && /\/(pilots\/aegis|kaijus\/razormaw_parts)\.glb$/.test(u)) return void q.respond({ contentType: 'model/gltf-binary', body: glb });
      void q.continue();
    });
    await page.goto(`http://127.0.0.1:${port}/tv?demo=climax&panel=0&crew=3&stations=aegis,blade_arm,artillery`);
    const calm = () => page.waitForFunction('window.__tv && window.__demo && window.__tv.stats().kaiju && !window.__tv.stats().deploying && !window.__tv.stats().loads && !window.__tv.stats().busy && !window.__demo.busy()', { timeout: 40000 });
    await calm();
    const shipped = mode === 'shipped files' ? JSON.parse(readFileSync(join(STAGE, 'web/dist/assets/models/optional.json'), 'utf8')).files : [];
    const split = mode === 'optional models' || shipped.includes('kaijus/razormaw_parts.glb'), f = () => page.evaluate(() => window.__tv.field());
    ok((await f()).split === split, `${mode}: ${split ? 'the chunks are on the body' : 'the stand-ins are on the body'}`);
    ok((await f()).core && !(await f()).core.open && (await f()).core.light === 0, `${mode}: the Core is sealed and dark`);
    await page.screenshot({ path: join(SHOTS, `${mode.replace(' ', '-')}-body.jpg`), type: 'jpeg' });
    await page.evaluate(() => void window.__demo.run('Core Reveal'));
    await page.waitForFunction('window.__tv.field().core.open', { timeout: 20000 }).catch(() => undefined);
    await sleep(500);
    await page.screenshot({ path: join(SHOTS, `${mode.replace(' ', '-')}-core.jpg`), type: 'jpeg' });
    ok((await f()).core.open && (await f()).core.light > 0, `${mode}: and comes open with the last weak point`);
    await calm();
    await page.evaluate(() => void window.__demo.run('Lobby'));
    await page.waitForFunction('window.__tv.rack().on', { timeout: 15000 }).catch(() => undefined);
    await sleep(700);
    const rack = await page.evaluate(() => window.__tv.rack()), aegis = mode === 'optional models' || shipped.includes('pilots/aegis.glb');
    ok(rack.on && rack.busts.length === 6 && rack.busts.every((b) => b.shown), `${mode}: ${rack.busts.length} helmets in the lobby, ${rack.busts.filter((b) => b.model).length} from a model`);
    ok(rack.busts.find((b) => b.station === 'aegis')?.model === aegis, `${mode}: aegis is ${aegis ? 'the model' : 'its portrait'}`);
    await page.screenshot({ path: join(SHOTS, `${mode.replace(' ', '-')}-lobby.jpg`), type: 'jpeg' });
    const bad = [...errors, ...(await page.evaluate(() => window.__tv.errors()))];
    ok(!bad.length, `${mode}: no errors ${bad.slice(0, 2).join(' | ')}`);
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `${failed} FAILED` : 'all good');
process.exit(failed ? 1 : 0);
