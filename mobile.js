// TreeBuilder mobile: the desktop editor's generator (Python + numpy) runs in a worker with
// Pyodide, and the same 3D viewer (viewer.js) shows the tree. Sliders are built from the same
// schema as on the computer, sized for touch.
import { Viewer, wind } from './viewer.js';
import { initPhoto } from './photo.js';

{
const $ = (id) => document.getElementById(id);
const viewer = new Viewer($('canvas'));
viewer.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));   // phones: sharp enough, much less fill
viewer.resize();
const state = { params: null, schema: [], presets: [], repeatTab: {}, report: null, baked: null, dragPath: null, version: '' };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* no storage */ } },
};

// ------------------------------------------------------------ helpers
const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => { if (o[k] == null || typeof o[k] !== 'object') o[k] = {}; o = o[k]; });
  o[keys[keys.length - 1]] = value;
}
function delPath(obj, path) {
  const keys = path.split('.');
  const parent = keys.length === 1 ? obj : getPath(obj, keys.slice(0, -1).join('.'));
  if (parent) delete parent[keys[keys.length - 1]];
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const toHex = (c) => '#' + (c || [0.5, 0.5, 0.5]).slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
const fromHex = (h) => [1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) / 255 * 1000) / 1000);
const decimals = (step) => (String(step).split('.')[1] || '').length;
const fmt = (v, step) => (v === undefined ? 'auto' : Number(v).toFixed(decimals(step)).replace('.', ','));
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

function status(text, kind) { const p = $('pill'); p.textContent = text || ''; p.className = kind || ''; }

// dialogs of our own: alert/confirm/prompt are blocked in the page's frame
function ask(text, { input, ok = 'OK', cancel = 'Avbryt' } = {}) {
  const d = $('dlg');
  $('dlgtext').textContent = text;
  $('dlginput').hidden = input === undefined;
  $('dlginput').value = input ?? '';
  $('dlgok').textContent = ok;
  $('dlgcancel').hidden = !cancel;
  $('dlgcancel').textContent = cancel || '';
  return new Promise((resolve) => {
    d.onclose = () => resolve(d.returnValue === 'ok' ? (input === undefined ? true : $('dlginput').value.trim()) : null);
    d.returnValue = '';
    d.showModal();
    if (input !== undefined) setTimeout(() => $('dlginput').focus(), 50);
  });
}
const message = (text) => ask(text, { cancel: null });

// ------------------------------------------------------------ the Python worker
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const waiting = new Map();
const BOOT_STEPS = ['Startar Python …', 'Laddar numpy …', 'Laddar TreeBuilder …'];
worker.onmessage = (e) => {
  const d = e.data;
  if (d.boot) {
    $('boottext').textContent = d.boot;
    $('bootbar').style.width = `${(BOOT_STEPS.indexOf(d.boot) + 1) * 30}%`;
    return;
  }
  const w = waiting.get(d.id);
  waiting.delete(d.id);
  if (w) d.ok ? w.resolve(d.out) : w.reject(new Error(d.error));
};
worker.onerror = (e) => { status('Fel i Python-arbetaren: ' + (e.message || e), 'err'); };
const call = (op, body) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); worker.postMessage({ id, op, body }); });

// ------------------------------------------------------------ controls
const UNSET = { 'leaves.shape': 'cluster', 'leaves.texture.arrangement': 'alternate', 'leaves.texture.form': 'formula', 'bark.style': 'furrowed' };
const visible = (f) => !f.when || Object.entries(f.when).every(([p, allowed]) => allowed.includes(getPath(state.params, p) ?? UNSET[p] ?? allowed[0]));
const PLANT_LODS = [{ res: 1.0 }, { res: 0.65 }, { res: 0.45, details: false }, { res: 0.3, details: false }];
const DEFAULT_LODS = [{ radial: 10, length_step: 1, leaf_ratio: 1.0 }, { radial: 6, length_step: 2, min_radius: 0.012, leaf_ratio: 0.6 }, { radial: 5, length_step: 2, max_level: 2, min_radius: 0.02, leaf_ratio: 0.35 }, { radial: 4, length_step: 3, max_level: 1, min_radius: 0.04, leaf_ratio: 0.2 }];
const VIEW_ONLY = new Set(['leaves.color_var', 'leaves.yellow_var']);

function instantChange(path, final) {
  if (!viewer.instant(path, state.params, state.baked)) return false;
  if (VIEW_ONLY.has(path)) { if (final) remember(); return true; }
  if (final) released();
  return true;
}

function fieldRow(field, base, onChange) {
  const path = base ? `${base}.${field.path}` : field.path;
  const row = el('div', 'row');
  const lab = el('div', 'lab');
  const name = el('span', '', field.label);
  const val = el('b');
  lab.append(name, val);
  row.appendChild(lab);
  if (field.tip) {
    // tap the label to read what the setting does
    const tip = el('div', 'tip', field.tip);
    tip.hidden = true;
    name.addEventListener('click', () => { tip.hidden = !tip.hidden; });
    row.appendChild(tip);
  }
  const value = getPath(state.params, path);
  if (value === undefined) row.classList.add('unset');

  if (field.type === 'range') {
    const lo = Number(field.min), hi = Number(field.max), st = Number(field.step) || 0.01;
    const snap = (v) => Number(Math.min(hi, Math.max(lo, Math.round(v / st) * st)).toFixed(decimals(field.step)));
    const ctl = el('div', 'ctl');
    const minus = el('button', '', '−'), plus = el('button', '', '+');
    minus.setAttribute('aria-label', 'Mindre'); plus.setAttribute('aria-label', 'Större');
    const slider = el('input');
    Object.assign(slider, { type: 'range', min: field.min, max: field.max, step: field.step });
    slider.setAttribute('aria-label', field.label);
    slider.value = value ?? field.min;
    val.textContent = fmt(value, field.step);
    const commit = (v, final) => {
      v = Number(v);
      if (Number.isNaN(v)) return;
      state.dragPath = path;
      v = field.step === 1 ? Math.round(v) : v;
      setPath(state.params, path, v);
      row.classList.remove('unset');
      val.textContent = fmt(v, field.step);
      if (instantChange(path, final)) return;
      onChange(final);
    };
    slider.addEventListener('input', () => commit(slider.value, false));
    slider.addEventListener('change', () => commit(slider.value, true));
    // one notch per tap; a quick series of taps builds once at the end
    let tapEnd = null;
    const nudge = (d) => {
      const v = snap(Number(slider.value) + d * st);
      slider.value = v;
      commit(v, false);
      clearTimeout(tapEnd);
      tapEnd = setTimeout(() => commit(v, true), 450);
    };
    minus.addEventListener('click', () => nudge(-1));
    plus.addEventListener('click', () => nudge(1));
    // tap the number to type an exact value
    val.addEventListener('click', async () => {
      const t = await ask(`${field.label}\n(${fmt(lo, field.step)} till ${fmt(hi, field.step)})`, { input: val.textContent === 'auto' ? '' : val.textContent });
      if (t === null || t === '') return;
      const v = Number(t.replace(',', '.'));
      if (Number.isNaN(v)) return;
      slider.value = v;
      commit(v, true);
    });
    ctl.append(minus, slider, plus);
    row.appendChild(ctl);
  } else if (field.type === 'select') {
    const sel = el('select');
    sel.setAttribute('aria-label', field.label);
    field.options.forEach((o) => sel.add(new Option(o, o)));
    sel.value = value ?? field.options[0];
    sel.addEventListener('change', () => {
      setPath(state.params, path, sel.value);
      if (path === 'mode') refitNext = true;
      onChange(true, true);
    });
    row.appendChild(sel);
  } else if (field.type === 'check') {
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = value !== false;
    cb.setAttribute('aria-label', field.label);
    cb.addEventListener('change', () => { setPath(state.params, path, cb.checked); row.classList.remove('unset'); onChange(true); });
    val.appendChild(cb);
  } else if (field.type === 'color') {
    const inp = el('input');
    inp.type = 'color';
    inp.value = toHex(value);
    inp.setAttribute('aria-label', field.label);
    inp.addEventListener('input', () => { setPath(state.params, path, fromHex(inp.value)); if (!instantChange(path, false)) onChange(false); });
    inp.addEventListener('change', () => { if (!instantChange(path, true)) onChange(true); });
    val.appendChild(inp);
  }
  return row;
}

// groups that start open on a new species
const OPEN = ['Träd', 'Jordgubbe', 'Broccoli', 'Sten', 'Enskild sten', 'Stenröse', 'Stenmur'];
function buildControls() {
  const root = $('controls');
  const scroller = root.closest('.sheetbody');
  const scroll = scroller.scrollTop;
  const open = new Set([...root.querySelectorAll('details[open]')].map((d) => d.dataset.group));
  if (!root.children.length || state.typeChanged) { OPEN.forEach((g) => open.add(g)); state.typeChanged = false; }
  root.innerHTML = '';
  const type = state.params.type || 'tree';
  for (const group of state.schema) {
    if (group.types && !group.types.includes(type)) continue;
    if (group.when && !visible(group)) continue;
    const det = el('details');
    det.dataset.group = group.group;
    det.open = open.has(group.group);
    const sum = el('summary', '', group.group);
    det.appendChild(sum);
    const body = el('div', 'grp');
    const changed = (final, rebuild) => { if (rebuild) buildControls(); if (final) released(); else schedule(false); };

    if (group.optional) {
      const on = getPath(state.params, group.optional) !== undefined;
      const lab = el('label', 'opt');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = on;
      cb.setAttribute('aria-label', group.group + ' på');
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => {
        if (cb.checked) {
          setPath(state.params, group.optional, clone(group.default));
          Object.entries(group.extra_defaults || {}).forEach(([p, v]) => { if (getPath(state.params, p) === undefined) setPath(state.params, p, v); });
          det.open = true;
        } else delPath(state.params, group.optional);
        buildControls();
        schedule(true);
      });
      lab.append(cb, document.createTextNode('på'));
      sum.appendChild(lab);
      if (!on) { root.appendChild(det); continue; }
    }

    if (group.repeat) {
      if (group.repeat === 'lods' && !getPath(state.params, 'lods')) setPath(state.params, 'lods', clone(type === 'tree' ? DEFAULT_LODS : PLANT_LODS));
      const items = getPath(state.params, group.repeat) || [];
      const idx = Math.min(state.repeatTab[group.repeat] ?? 0, Math.max(items.length - 1, 0));
      const tabs = el('div', 'reptabs');
      items.forEach((_, i) => {
        const b = el('button', i === idx ? 'active' : '', group.repeat === 'lods' ? `${group.label}${i}` : `${group.label} ${i + 1}`);
        b.addEventListener('click', () => { state.repeatTab[group.repeat] = i; buildControls(); });
        tabs.appendChild(b);
      });
      if (group.repeat === 'levels') {
        const add = el('button', '', '+');
        add.setAttribute('aria-label', 'Lägg till en grennivå');
        add.addEventListener('click', () => {
          const last = items[items.length - 1] || { count: 8, angle: 45, length: 0.4, segments: 3 };
          items.push(Object.assign(clone(last), { count: Math.max(2, Math.round((last.count || 8) * 0.6)), segments: Math.max(2, (last.segments || 4) - 1) }));
          state.repeatTab.levels = items.length - 1;
          buildControls(); schedule(true);
        });
        const del = el('button', '', '−');
        del.setAttribute('aria-label', 'Ta bort vald nivå');
        del.addEventListener('click', () => {
          if (items.length <= 1) return;
          items.splice(idx, 1);
          state.repeatTab.levels = Math.max(0, idx - 1);
          buildControls(); schedule(true);
        });
        tabs.append(add, del);
      }
      body.appendChild(tabs);
      if (items.length) for (const f of group.fields) if (visible(f)) body.appendChild(fieldRow(f, `${group.repeat}.${idx}`, changed));
    } else {
      for (const f of group.fields) if (visible(f)) body.appendChild(fieldRow(f, '', changed));
    }
    det.appendChild(body);
    root.appendChild(det);
  }
  scroller.scrollTop = scroll;
  $('name').value = state.params.name || '';
}

// ------------------------------------------------------------ building
// Like the desktop editor: while a slider moves a quick draft (or the branch centre lines) is
// built, one after the other as fast as they come back; letting go builds the whole tree.
let timer = null, later = null, busy = false, pending = null, refitNext = true;
const STRUCTURE = /^(trunk|levels|shape|height)(\.|$)/;
const splineDrag = () => { const t = state.params.type; return $('splines').checked && STRUCTURE.test(state.dragPath || '') && (!t || t === 'tree'); };

// A slider was let go. With "Bygg hela trädet direkt" off the draft stays while more sliders are
// tried, and the whole tree follows after a short rest: the draft's coarse leaves never remain.
function released() {
  if ($('final').checked) return schedule(true);
  schedule(false);
  remember();
  later = setTimeout(() => schedule(true), 2500);
}

function schedule(final) {
  clearTimeout(later);
  toolUi();
  if (final) remember();
  if (!final && timer) return;
  if (final) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; run(final ? false : splineDrag() ? 'skel' : true); }, final ? 10 : 0);
}

async function run(draft) {
  if (busy) { pending = pending === false ? false : draft; return; }
  busy = true;
  const t0 = performance.now();
  try {
    if (draft === 'skel') {
      status('Grenlinjer …', 'busy');
      const r = await call('skeleton', { params: clone(state.params) });
      if (r.buf) { viewer.showSkeleton(r.buf); status(`Grenlinjer ${Math.round(performance.now() - t0)} ms`); return; }
      draft = true;
    }
    status(draft ? 'Förhandsvisning …' : 'Bygger trädet …', 'busy');
    const sent = clone(state.params);
    const r = await call('generate', {
      params: sent, draft: !!draft, match: !draft && $('match').checked, remesh: $('remesh').checked,
      lods: viewer.lod === 'all' ? 'all' : [Number(viewer.lod)], have: [...viewer.texCache.keys()],
    });
    await viewer.load(r.buf, refitNext, r.report.textures || {});
    state.baked = sent;
    for (const p of ['leaves.color', 'bark.color']) {
      if (JSON.stringify(getPath(sent, p)) !== JSON.stringify(getPath(state.params, p))) viewer.instant(p, state.params, sent);
    }
    refitNext = false;
    if (!draft) { state.report = r.report; showStats(); }
    const ms = performance.now() - t0;
    status(`${draft ? 'Förhandsvisning' : 'Klart'} ${ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1).replace('.', ',') + ' s'}`);
  } catch (e) {
    status('Fel: ' + e.message, 'err');
  } finally {
    busy = false;
    if (pending !== null) { const d = pending; pending = null; run(d); }
  }
}

// ------------------------------------------------------------ brushes on the 3D view
// Same as the desktop editor. Trees: pruning shears (params.prune, treebuilder/prune.py) and the
// moss brush (params.moss.paint, treebuilder/moss.py). Strawberry and broccoli: Forma, the soft
// selection brush (params.sculpt, plants/sculpt.py). One tool at a time; a finger that starts on
// the model draws, one that starts beside it turns the camera.
const TOOLS = {
  prune: { label: 'Sax', types: ['tree'], count: (p) => (p.prune || []).length, unit: 'klipp' },
  moss: { label: 'Mossa', types: ['tree', 'stone'], count: (p) => ((p.moss || {}).paint || []).length, unit: 'drag' },
  sculpt: { label: 'Forma', types: ['strawberry', 'broccoli'], count: (p) => (p.sculpt || []).length, unit: 'drag' },
};
let tool = null;
const isTree = () => !state.params.type || state.params.type === 'tree';

function toolUi() {
  const type = state.params.type || 'tree';
  for (const [name, t] of Object.entries(TOOLS)) $('t-' + name).hidden = !t.types.includes(type);
  if (tool && !TOOLS[tool].types.includes(type)) setTool(null);
  const n = tool ? TOOLS[tool].count(state.params) : 0;
  $('tcount').textContent = n ? `${n} ${TOOLS[tool].unit}` : '';
  $('tundo').hidden = !n;
}
function setTool(name) {
  tool = name;
  viewer.setPrune(name === 'prune');
  viewer.setMoss(name === 'moss');
  viewer.setSculpt(name === 'sculpt');
  if (name) viewer.brushPx = Number($({ prune: 'pradius', moss: 'mradius', sculpt: 'sradius' }[name]).value);
  for (const n of Object.keys(TOOLS)) {
    const b = $('t-' + n);
    b.setAttribute('aria-pressed', String(n === name));
    b.textContent = TOOLS[n].label + (n === name ? ' på' : '');
  }
  if (name && viewer.lod === 'all') status('Verktygen fungerar bara när en enskild LOD visas. Välj LOD0–3.', 'err');
  toolUi();
}

function initTools() {
  for (const n of Object.keys(TOOLS)) $('t-' + n).addEventListener('click', () => setTool(tool === n ? null : n));
  // a finger leaves no hover: hide the brush circle when it lifts
  window.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') viewer.cursor.style.display = 'none'; });
  viewer.onPruneHint = () => status('Verktygen fungerar bara när en enskild LOD visas. Välj LOD0–3.', 'err');
  const changed = () => { viewer.clearPruneMarks(); toolUi(); remember(); run(true); schedule(true); };   // quick look first, then the full tree

  // shears
  const pr = () => { viewer.prunePx = Number($('pradius').value); if (tool === 'prune') viewer.brushPx = viewer.prunePx; };
  pr();
  $('pradius').addEventListener('input', pr);
  $('pmode').addEventListener('change', (e) => { viewer.pruneMode = e.target.value; });
  $('pstem').addEventListener('change', (e) => { viewer.pruneStem = e.target.checked; });
  viewer.onPrune = (st) => {
    if (state.params.height) st.h = state.params.height;
    state.params.prune = [...(state.params.prune || []), st];
    changed();
  };

  // moss
  const mr = () => { viewer.mossPx = Number($('mradius').value); if (tool === 'moss') viewer.brushPx = viewer.mossPx; };
  mr();
  $('mradius').addEventListener('input', mr);
  $('mmode').addEventListener('change', (e) => { viewer.mossErase = e.target.value === 'erase'; });
  const setPaint = (paint) => {
    const moss = { ...(state.params.moss || {}) };
    if (paint.length) moss.paint = paint; else delete moss.paint;
    state.params.moss = moss;
    changed();
  };
  viewer.onMoss = (st) => {
    if (state.params.height) st.h = state.params.height;
    if (!state.params.moss) state.params.moss = { top: 0, foot: 0, length: state.params.type === 'stone' ? 0.03 : 0.045 };
    setPaint([...(state.params.moss.paint || []), st]);
  };

  // Forma (plants)
  const sr = () => { if (tool === 'sculpt') viewer.brushPx = Number($('sradius').value); };
  $('sradius').addEventListener('input', sr);
  $('smode').addEventListener('change', (e) => { viewer.brushMode = e.target.value; $('sstrengthrow').hidden = e.target.value !== 'relax'; });
  const ss = () => { viewer.brushStrength = Number($('sstrength').value); };
  ss();
  $('sstrength').addEventListener('input', ss);
  $('spart').addEventListener('change', (e) => { viewer.brushPart = e.target.value; });
  viewer.onStroke = (st) => {
    state.params.sculpt = [...(state.params.sculpt || []), st];
    toolUi(); remember(); schedule(true);
  };

  $('tundo').addEventListener('click', () => {
    const p = state.params;
    if (tool === 'prune' && (p.prune || []).length) { p.prune = p.prune.slice(0, -1); if (!p.prune.length) delete p.prune; changed(); }
    if (tool === 'moss') { const paint = (p.moss || {}).paint || []; if (paint.length) setPaint(paint.slice(0, -1)); }
    if (tool === 'sculpt' && (p.sculpt || []).length) { p.sculpt = p.sculpt.slice(0, -1); if (!p.sculpt.length) delete p.sculpt; toolUi(); remember(); schedule(true); }
  });
  const clear = async (what, text, fn) => {
    if (!(await ask(text, { ok: 'Ta bort' }))) return;
    fn(state.params);
    changed();
  };
  $('pclear').addEventListener('click', () => (state.params.prune || []).length && clear('prune', 'Ta bort alla klipp?', (p) => { delete p.prune; }));
  $('mclear').addEventListener('click', () => ((state.params.moss || {}).paint || []).length && clear('moss', 'Ta bort all målad mossa?', (p) => { delete p.moss.paint; }));
  $('sreset').addEventListener('click', () => (state.params.sculpt || []).length && clear('sculpt', 'Nollställ formen?', (p) => { delete p.sculpt; }));
}

function showStats() {
  const r = state.report;
  if (!r) return;
  const cm = (m) => (m < 1 ? `${Math.round(m * 1000) / 10} cm` : `${m} m`).replace('.', ',');
  const stone = r.stones !== undefined;
  const rows = r.lods.map((l) => `<tr><td>LOD${l.lod}</td><td>${l.total_tris.toLocaleString('sv')}</td><td>${l.bark_tris.toLocaleString('sv')}</td><td>${stone ? 'ingår' : l.leaf_tris.toLocaleString('sv')}</td></tr>`).join('');
  const extra = stone ? ` ${r.stones} ${r.stones === 1 ? 'sten' : 'stenar'}${r.dims ? `, ${cm(r.dims.below_m)} under mark` : ''}.` : '';
  $('stats').innerHTML = `Höjd ${cm(r.height_m)}, bredd ${cm(r.width_m)}. Figuren är 1,8 m.${extra}` +
    `<table><tr><th></th><th>Trianglar</th><th>${stone ? 'Sten' : 'Bark'}</th><th>${stone ? 'Mossa' : 'Löv'}</th></tr>${rows}</table>`;
}

// the tree being edited survives a reload of the page
function remember() { store.set('tbm_last', { id: $('preset').value, params: state.params }); }

// ------------------------------------------------------------ presets
const mine = () => store.get('tbm_presets', []);

function fillPresets(selectId) {
  const sel = $('preset');
  sel.innerHTML = '';
  const all = [...state.presets, ...mine().map((p) => ({ id: 'egen/' + p.name, name: p.name, kind: 'egen', params: p.params }))];
  for (const [kind, label] of [['art', 'Träd'], ['bgpal', 'BgPal'], ['gront', 'Frukt och grönsaker'], ['sten', 'Stenar'], ['egen', 'Egna'], ['fil', 'Öppnade filer']]) {
    const items = all.filter((p) => p.kind === kind);
    if (!items.length) continue;
    const og = document.createElement('optgroup');
    og.label = label;
    items.forEach((p) => og.appendChild(new Option(p.latin ? `${p.name} (${p.latin})` : p.name, p.id)));
    sel.appendChild(og);
  }
  state.all = all;
  if (selectId) sel.value = selectId;
  showMine();
}

function loadPreset(id, params) {
  const p = state.all.find((x) => x.id === id);
  if (!p && !params) return;
  state.params = clone(params || p.params);
  state.repeatTab = {};
  state.typeChanged = true;
  state.report = null;
  $('stats').textContent = '';
  refitNext = true;
  buildControls();
  schedule(true);
}

function showMine() {
  const box = $('mine');
  box.innerHTML = '';
  for (const p of mine()) {
    const row = el('div', 'item');
    const del = el('button', '', 'Ta bort');
    del.addEventListener('click', async () => {
      if (!(await ask(`Ta bort presetet ${p.name}?`, { ok: 'Ta bort' }))) return;
      store.set('tbm_presets', mine().filter((x) => x.name !== p.name));
      fillPresets($('preset').value);
    });
    row.append(el('span', '', p.name), del);
    box.appendChild(row);
  }
}

async function readParams(file) {
  const buf = await file.arrayBuffer();
  if (/\.json$/i.test(file.name)) return JSON.parse(new TextDecoder().decode(buf));
  const dv = new DataView(buf);
  if (buf.byteLength < 20 || dv.getUint32(0, true) !== 0x46546c67) throw new Error(`${file.name} är ingen .glb-fil`);
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, dv.getUint32(12, true))));
  const params = gltf.asset && gltf.asset.extras && gltf.asset.extras.treebuilder && gltf.asset.extras.treebuilder.params;
  if (!params) throw new Error(`${file.name} saknar inställningar (exporterad med 0.12.0 eller äldre).`);
  const m = /_v\d+_\d+\.glb$/i.test(file.name) && /^(.*)_\d\d$/.exec(params.name || '');
  if (m) params.name = m[1];
  return params;
}

// ------------------------------------------------------------ saving files
let downloads = null;
window.claude?.use?.('downloads').then((d) => { downloads = d; }).catch(() => {});
async function saveFile(filename, data) {
  if (downloads) {
    try { await downloads.save({ filename, data }); return true; } catch (e) {
      if (e && e.code === 'declined') return false;
      if (e && e.code === 'host_unavailable') throw new Error('Appen kan inte spara filer här. Öppna sidan i Safari i stället.');
      throw new Error(e && e.message || String(e));
    }
  }
  // outside Claude (local test): an ordinary download link
  const a = el('a');
  a.href = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  return true;
}

// ------------------------------------------------------------ sheets and buttons
// the 3D view changes size with the sheet: frame the tree again once it has
function refitSoon() {
  requestAnimationFrame(() => requestAnimationFrame(() => { viewer.resize(); if (viewer.tree) viewer.fit(viewer.bounds(viewer.tree)); }));
}
function openPane(name) {
  const sheet = $('sheet');
  const same = !sheet.hidden && sheet.dataset.pane === name;
  document.querySelectorAll('#dock button').forEach((b) => b.classList.toggle('active', !same && b.dataset.pane === name));
  sheet.hidden = same;
  document.body.classList.toggle('open', !same);
  refitSoon();
  if (same) return;
  sheet.dataset.pane = name;
  for (const p of ['controls', 'view', 'wind', 'save']) $('pane-' + p).hidden = p !== name;
  $('sheettitle').textContent = { controls: 'Reglage', view: 'Vy och kvalitet', wind: 'Vind', save: 'Spara och exportera' }[name];
}

// Tree from a photo: the desktop editor's dialog (photo.js) as it is. Its one server call,
// /api/photo, goes to the Python worker instead.
function initPhotoTool() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    if (url !== '/api/photo') return realFetch(url, opts);
    try {
      const out = await call('photo', JSON.parse(opts.body));
      return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: e.message }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
  initPhoto({ viewer, getParams: () => state.params, apply: (fn) => { fn(state.params); buildControls(); schedule(true); }, status, message });
  // the dialog opens from the Reglage sheet; close the sheet so the photo gets the screen
  $('photobtn').addEventListener('click', () => { if (!$('sheet').hidden) openPane($('sheet').dataset.pane); }, true);
}

function initUi() {
  initTools();
  initPhotoTool();
  document.querySelectorAll('#dock button').forEach((b) => b.addEventListener('click', () => openPane(b.dataset.pane)));
  $('sheetclose').addEventListener('click', () => openPane($('sheet').dataset.pane));
  // drag the sheet's header up for a taller sheet, down to close it
  let y0 = null;
  const head = document.querySelector('.sheethead');
  head.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; y0 = e.clientY; head.setPointerCapture(e.pointerId); });
  head.addEventListener('pointerup', (e) => {
    if (y0 === null) return;
    const dy = e.clientY - y0;
    y0 = null;
    const sheet = $('sheet');
    if (dy < -30) sheet.classList.add('tall');
    else if (dy > 30) { if (sheet.classList.contains('tall')) sheet.classList.remove('tall'); else openPane(sheet.dataset.pane); }
    document.body.classList.toggle('tall', sheet.classList.contains('tall'));
    refitSoon();
  });

  $('preset').addEventListener('change', (e) => loadPreset(e.target.value));
  $('dice').addEventListener('click', () => { state.params.seed = 1 + Math.floor(Math.random() * 9999); buildControls(); schedule(true); });
  $('name').addEventListener('change', (e) => { state.params.name = e.target.value; remember(); });

  const lodButtons = document.querySelectorAll('#lods button');
  const setLod = (lod) => {
    lodButtons.forEach((x) => x.classList.toggle('active', x.dataset.lod === lod));
    viewer.setLod(lod, true);
    const want = lod === 'all' ? [...(state.params.lods || DEFAULT_LODS).keys()] : [Number(lod)];
    if (!want.every((i) => viewer.lodNodes && viewer.lodNodes[i])) { refitNext = true; schedule(true); }
  };
  lodButtons.forEach((b) => b.addEventListener('click', () => setLod(b.dataset.lod)));
  $('allLods').addEventListener('click', () => setLod('all'));
  $('wire').addEventListener('change', (e) => viewer.setWire(e.target.checked));
  $('eye').addEventListener('click', () => viewer.eyeLevel());
  $('refit').addEventListener('click', () => { if (viewer.tree) viewer.fit(viewer.bounds(viewer.tree)); });
  for (const id of ['splines', 'final', 'remesh', 'match']) {
    const saved = store.get('tbm_' + id, null);
    if (saved !== null) $(id).checked = saved;
    $(id).addEventListener('change', (e) => { store.set('tbm_' + id, e.target.checked); if (id !== 'splines') schedule(true); });
  }
  $('windon').addEventListener('change', (e) => { viewer.windOn = e.target.checked; });
  const bindWind = (id, key, f = (v) => v) => {
    const inp = $(id);
    const apply = () => { wind[key].value = f(Number(inp.value)); };
    inp.addEventListener('input', apply);
    apply();
  };
  bindWind('wstrength', 'uStrength');
  bindWind('wdir', 'uDir', (v) => (v * Math.PI) / 180);
  bindWind('wspeed', 'uSpeed');
  bindWind('wgust', 'uGust');
  bindWind('wgustfreq', 'uGustFreq');
  bindWind('wtwig', 'uTwig');

  const sun = () => viewer.setSun({ on: $('sunon').checked, az: Number($('sunaz').value), el: Number($('sunel').value) });
  ['sunon', 'sunaz', 'sunel'].forEach((id) => $(id).addEventListener('input', sun));
  $('sunon').addEventListener('change', sun);
  sun();
  viewer.setSky({ top: '#7fa6cf', bottom: '#dfe8ef', gradient: true });
  const setTheme = (t) => {
    document.documentElement.dataset.theme = t;
    $('theme').value = t;
    viewer.setTheme(t);
    store.set('tbm_theme', t);
  };
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  $('theme').addEventListener('change', (e) => setTheme(e.target.value));

  $('savepreset').addEventListener('click', async () => {
    const name = await ask('Namn på presetet:', { input: state.params.name || 'Mitt träd' });
    if (!name) return;
    const list = mine();
    if (list.some((p) => p.name === name) && !(await ask(`Det finns redan ett preset som heter ${name}. Skriva över det?`, { ok: 'Skriv över' }))) return;
    state.params.name = name;
    store.set('tbm_presets', [...list.filter((p) => p.name !== name), { name, params: clone(state.params) }]);
    fillPresets('egen/' + name);
    $('name').value = name;
    status('Sparat: ' + name);
  });
  $('savejson').addEventListener('click', async () => {
    const name = (state.params.name || 'Trad').replace(/[^\wåäöÅÄÖ\- ]+/g, '').trim().replace(/ /g, '_') || 'Trad';
    try { if (await saveFile(name + '.json', JSON.stringify(state.params, null, 2) + '\n')) status('Sparade ' + name + '.json'); }
    catch (e) { message('Kunde inte spara: ' + e.message); }
  });
  $('open').addEventListener('click', () => $('openfile').click());
  $('openfile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const params = await readParams(file);
      if (!params || typeof params !== 'object' || !(params.trunk || params.type)) throw new Error(`${file.name} innehåller inga TreeBuilder-inställningar`);
      const id = 'fil/' + file.name;
      state.presets = state.presets.filter((p) => p.id !== id).concat({ id, name: file.name, latin: '', kind: 'fil', params });
      fillPresets(id);
      loadPreset(id);
      status('Öppnade ' + file.name);
    } catch (err) { message('Kunde inte öppna filen: ' + err.message); }
  });

  $('export').addEventListener('click', async () => {
    const variants = Math.max(1, Math.min(10, Number($('variants').value) || 1));
    const version = Number($('version').value) || 1;
    $('export').disabled = true;
    status(`Exporterar ${variants > 1 ? variants + ' träd' : 'trädet'} …`, 'busy');
    const t0 = performance.now();
    try {
      const r = await call('export', { params: clone(state.params), name: state.params.name, variants, version });
      const secs = ((performance.now() - t0) / 1000).toFixed(0);
      const lines = r.info.reports.map((rep, i) => `${r.info.files[i]}: ` + rep.lods.map((l) => `LOD${l.lod} ${l.total_tris.toLocaleString('sv')}`).join(', '));
      status(`Export klar på ${secs} s`);
      // the save prompt needs a tap of its own: the build took too long to count as the first tap
      if (await ask(`Klart på ${secs} s, ${(r.buf.byteLength / 1e6).toFixed(1).replace('.', ',')} MB.\n\n${lines.join('\n')}`, { ok: 'Spara zip', cancel: 'Avbryt' })) {
        if (await saveFile(r.info.zip, new Blob([r.buf], { type: 'application/zip' }))) {
          $('version').value = version + 1;
          status('Sparade ' + r.info.zip);
        }
      }
    } catch (e) { status('Exporten misslyckades', 'err'); message('Exporten misslyckades: ' + e.message); }
    $('export').disabled = false;
  });
}

async function init() {
  initUi();
  const t0 = performance.now();
  let boot;
  try { boot = await call('boot'); } catch (e) {
    $('boottext').textContent = 'Kunde inte starta Python: ' + e.message;
    return;
  }
  state.schema = boot.schema;
  state.presets = boot.presets;
  state.version = boot.version;
  $('brand').innerHTML = `TB <small>${boot.version}</small>`;
  document.title = 'TreeBuilder mobil ' + boot.version;
  fillPresets();
  const last = store.get('tbm_last', null);
  const first = (last && state.all.find((p) => p.id === last.id)) || state.all.find((p) => p.id === 'art/ek') || state.all[0];
  $('preset').value = first.id;
  $('boot').hidden = true;
  status(`Python klart på ${((performance.now() - t0) / 1000).toFixed(1).replace('.', ',')} s`);
  loadPreset(first.id, last && last.id === first.id ? last.params : null);
}

init();
}
