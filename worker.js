// Runs the TreeBuilder Python code (numpy) in the phone's browser with Pyodide, off the main
// thread so the 3D view keeps turning while a tree is built.
// Pyodide 314.0.8 (Python 3.14) and its numpy come from the Pyodide CDN, which the page may load from
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
import { loadPyodide } from 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/pyodide.mjs';

const here = (f) => new URL(f, self.location.href).href;
let api = null;

async function boot() {
  const step = (text) => postMessage({ boot: text });
  step('Startar Python …');
  const py = await loadPyodide({ indexURL: PYODIDE, stdout: () => {}, stderr: (t) => console.warn(t) });
  step('Laddar numpy …');
  await py.loadPackage('numpy');
  step('Laddar TreeBuilder …');
  const zip = await fetch(here('./treebuilder.zip')).then((r) => { if (!r.ok) throw new Error('treebuilder.zip ' + r.status); return r.arrayBuffer(); });
  py.unpackArchive(zip, 'zip', { extractDir: '/home/pyodide' });
  py.runPython("import sys; sys.path.insert(0, '/home/pyodide')");
  api = py.pyimport('mobile_api');
  return { version: api.version(), schema: JSON.parse(api.schema()), presets: JSON.parse(api.presets()) };
}

// bytes from Python -> a transferable ArrayBuffer
const bytes = (b) => { const u = b.toJs(); b.destroy(); return u.buffer.byteLength === u.byteLength ? u.buffer : u.slice().buffer; };

const ops = {
  boot,
  generate(body) {
    const r = api.generate(JSON.stringify(body));
    const report = JSON.parse(r.get(0));
    const buf = bytes(r.get(1));
    r.destroy();
    return [{ report, buf }, [buf]];
  },
  skeleton(body) {
    const r = api.skeleton(JSON.stringify(body));
    if (r === undefined || r === null) return { buf: null };
    const buf = bytes(r);
    return [{ buf }, [buf]];
  },
  photo(body) { return JSON.parse(api.photo(JSON.stringify(body))); },
  export(body) {
    const r = api.export(JSON.stringify(body));
    const info = JSON.parse(r.get(0));
    const buf = bytes(r.get(1));
    r.destroy();
    return [{ info, buf }, [buf]];
  },
};

self.onmessage = async (e) => {
  const { id, op, body } = e.data;
  try {
    let out = await ops[op](body);
    let transfer = [];
    if (Array.isArray(out)) [out, transfer] = out;
    postMessage({ id, ok: true, out }, transfer);
  } catch (err) {
    const msg = String(err && err.message || err);
    // Python tracebacks are long; the last line says what went wrong
    postMessage({ id, ok: false, error: msg.trim().split('\n').pop() || msg });
  }
};
