// Tree from a photo: pick a picture, see what the editor found (tree, ground, crown base),
// correct it, and apply it to the tree (params.photo, see treebuilder/photo.py).
import * as THREE from 'three';

const $ = (id) => document.getElementById(id);
const MAX = 320;           // analysis size (long side), the server works on this
const SHOW = 640;          // dialog canvas size (long side)

let ctx = null;            // {viewer, getParams, apply, status, message}
const ph = {
  img: null, small: null, w: 0, h: 0, pixels: null,
  box: [0, 0, 1, 1], ground: null, crown: null, threshold: 0,
  result: null, busy: false, again: false, drag: null,
  strokes: [],             // trunk and limbs drawn by hand, [[x, y], ...] in 0..1 of the image
  pen: null,               // the stroke being drawn
};
const HINT_BOX = 'Rosa = det som räknas som träd, orange = stam och huvudgrenar som hittades. Dra en ruta runt trädet om något annat kommer med (klick = hela bilden). Dra i de gula och blå linjerna för att flytta marken och kronans början. Välj "Rita grenar" för att själv rita stam och huvudgrenar.';
const HINT_PEN = 'Rita stammen nerifrån och upp, sedan varje huvudgren från där den sitter fast och ut. Ett streck som börjar nära ett annat växer ut från det. Grönt = dina streck, orange = små grenar som hittades på dem. Högerklick på ett streck tar bort det, Ctrl+Z ångrar.';
const penMode = () => $('phtoolpen').checked;
let backdrop = null;

function b64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('Kunde inte läsa bilden')); img.src = url; });
  ph.img = img;
  const k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
  ph.w = Math.max(8, Math.round(img.naturalWidth * k));
  ph.h = Math.max(8, Math.round(img.naturalHeight * k));
  const c = document.createElement('canvas');
  c.width = ph.w; c.height = ph.h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, ph.w, ph.h);
  const rgba = g.getImageData(0, 0, ph.w, ph.h).data;
  const rgb = new Uint8Array(ph.w * ph.h * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  ph.pixels = b64(rgb);
  // a mid-size copy for the backdrop in the 3D view
  const m = document.createElement('canvas');
  const k2 = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  m.width = Math.round(img.naturalWidth * k2); m.height = Math.round(img.naturalHeight * k2);
  m.getContext('2d').drawImage(img, 0, 0, m.width, m.height);
  ph.small = m;
  ph.box = [0, 0, 1, 1]; ph.ground = null; ph.crown = null; ph.threshold = 0;
  ph.strokes = []; ph.pen = null; strokesChanged(false);
  $('phthr').value = 0;
  $('phdrop').hidden = true;
  $('phmain').hidden = false;
  await analyze();
}

async function analyze() {
  if (!ph.pixels) return;
  if (ph.busy) { ph.again = true; return; }
  ph.busy = true;
  $('phinfo').textContent = 'Letar efter trädet …';
  try {
    const res = await fetch('/api/photo', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pixels: ph.pixels, width: ph.w, height: ph.h, box: ph.box, ground: ph.ground,
                             crown_base: ph.crown, threshold: ph.threshold, limb_count: Number($('phlimbs').value),
                             strokes: ph.strokes.length ? ph.strokes : null,
                             twigs: $('phfind').checked ? Number($('phtwigs').value) : 0 }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    ph.result = data;
    const bits = Uint8Array.from(atob(data.mask), (c) => c.charCodeAt(0));
    ph.mask = bits;
    const p = data.profile;
    const cols = p.colors || {};
    $('phleafsw').style.background = cols.leaf ? hex(cols.leaf) : 'transparent';
    $('phbarksw').style.background = cols.bark ? hex(cols.bark) : 'transparent';
    const H = $('phheight').value;
    const nd = (p.limbs || []).filter((b) => b.drawn).length;
    const nf = (p.limbs || []).filter((b) => b.found).length;
    $('phinfo').textContent = (nd ? `${nd} ritade streck` + (nf ? ` och ${nf} små grenar som hittades på dem.` : '.')
                                  : `${(p.limbs || []).length} grenar hittade.`) + ` Kronan börjar på ${(p.crown_base * H).toFixed(1)} m, bredast ${((Math.max(...p.left.map((l, i) => l + p.right[i]))) * H).toFixed(1)} m, stammen ${(p.trunk_width * H * 100).toFixed(0)} cm tjock (vid ${H} m höjd).`;
    $('phapply').disabled = false;
  } catch (e) {
    ph.result = null;
    $('phinfo').textContent = e.message;
    $('phapply').disabled = true;
  }
  ph.busy = false;
  draw();
  if (ph.again) { ph.again = false; analyze(); }
}

const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');

function draw() {
  const cv = $('phcanvas');
  if (!ph.img) return;
  const k = SHOW / Math.max(ph.w, ph.h);
  cv.width = Math.round(ph.w * k); cv.height = Math.round(ph.h * k);
  const g = cv.getContext('2d');
  g.drawImage(ph.img, 0, 0, cv.width, cv.height);
  if (ph.result && $('phshowmask').checked) {
    // found tree tinted, everything else dimmed
    const m = document.createElement('canvas');
    m.width = ph.w; m.height = ph.h;
    const mg = m.getContext('2d');
    const id = mg.createImageData(ph.w, ph.h);
    for (let i = 0; i < ph.w * ph.h; i++) {
      const on = (ph.mask[i >> 3] >> (7 - (i & 7))) & 1;
      id.data[i * 4] = on ? 255 : 0; id.data[i * 4 + 1] = on ? 0 : 0; id.data[i * 4 + 2] = on ? 220 : 0;
      id.data[i * 4 + 3] = on ? 110 : 120;
    }
    mg.putImageData(id, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(m, 0, 0, cv.width, cv.height);
    g.imageSmoothingEnabled = true;
  }
  const [x0, y0, x1, y1] = ph.box;
  g.lineWidth = 2;
  g.setLineDash([6, 4]);
  g.strokeStyle = '#fff';
  g.strokeRect(x0 * cv.width, y0 * cv.height, (x1 - x0) * cv.width, (y1 - y0) * cv.height);
  g.setLineDash([]);
  if (ph.result) {
    const line = (y, color, label) => {
      g.strokeStyle = color; g.fillStyle = color;
      g.beginPath(); g.moveTo(0, y * cv.height); g.lineTo(cv.width, y * cv.height); g.stroke();
      g.font = 'bold 12px monospace';
      g.fillText(label, 6, y * cv.height - 4);
    };
    // trunk and main limbs that were found
    const p = ph.result.profile;
    const [top, gr, bx] = p.box_px;
    const H = gr - top, k = cv.width / ph.w;
    if ($('phshowlimbs').checked || ph.strokes.length) for (const b of p.limbs || []) {
      if (ph.pen && b.found) continue;          // drawing: show the strokes plainly
      g.strokeStyle = b.drawn ? '#3dff6a' : '#ff7a2e';
      g.lineWidth = b.found ? 1.5 : Math.max(2, 2.2 * Math.sqrt(b.flow));
      g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath();
      b.points.forEach(([x, z], i) => { const X = (bx + x * H) * k, Y = (gr - z * H) * k; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
      g.stroke();
    }
    g.lineWidth = 2;
    if (penMode()) g.globalAlpha = 0.5;
    line(ph.result.ground, '#ffe14d', 'MARK');
    line(ph.result.crown_base, '#4de7ff', 'KRONAN BÖRJAR');
    g.globalAlpha = 1;
  }
  // strokes not yet analysed (the one being drawn, or all before the first answer)
  const raw = ph.pen ? [ph.pen] : (ph.result ? [] : ph.strokes);
  g.strokeStyle = '#3dff6a'; g.lineWidth = 3; g.lineCap = 'round'; g.lineJoin = 'round';
  for (const st of raw) {
    g.beginPath();
    st.forEach(([x, y], i) => { if (i) g.lineTo(x * cv.width, y * cv.height); else g.moveTo(x * cv.width, y * cv.height); });
    g.stroke();
  }
}

function canvasPos(e) {
  const r = $('phcanvas').getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}

function strokesChanged(run = true) {
  $('phundo').disabled = !ph.strokes.length;
  $('phclear').disabled = !ph.strokes.length;
  if (run) analyze(); else draw();
}

// right click: the stroke nearest the pointer (within 12 px) goes
function removeNear([x, y]) {
  const r = $('phcanvas').getBoundingClientRect();
  let best = -1, bd = 12;
  ph.strokes.forEach((st, k) => {
    for (const [sx, sy] of st) {
      const d = Math.hypot((sx - x) * r.width, (sy - y) * r.height);
      if (d < bd) { bd = d; best = k; }
    }
  });
  if (best >= 0) { ph.strokes.splice(best, 1); strokesChanged(); }
}

function setTool() {
  const pen = penMode();
  $('phcanvas').classList.toggle('pen', pen);
  $('phhint').textContent = pen ? HINT_PEN : HINT_BOX;
  draw();
}

function initCanvas() {
  const cv = $('phcanvas');
  cv.addEventListener('contextmenu', (e) => {
    if (!penMode()) return;
    e.preventDefault();
    removeNear(canvasPos(e));
  });
  cv.addEventListener('pointerdown', (e) => {
    if (!ph.result) return;
    const [x, y] = canvasPos(e);
    if (penMode()) {
      if (e.button !== 0) return;
      cv.setPointerCapture(e.pointerId);
      ph.pen = [[x, y]];
      draw();
      return;
    }
    const near = (v) => v !== undefined && Math.abs(y - v) < 0.02;
    cv.setPointerCapture(e.pointerId);
    if (near(ph.result.ground)) ph.drag = { kind: 'ground' };
    else if (near(ph.result.crown_base)) ph.drag = { kind: 'crown' };
    else ph.drag = { kind: 'box', x0: x, y0: y };
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y] = canvasPos(e);
    if (ph.pen) {
      const [px, py] = ph.pen[ph.pen.length - 1];
      const r = cv.getBoundingClientRect();
      if (Math.hypot((x - px) * r.width, (y - py) * r.height) >= 3) { ph.pen.push([x, y]); draw(); }
      return;
    }
    if (penMode()) { cv.style.cursor = 'crosshair'; return; }
    if (!ph.drag) {
      const r = ph.result;
      cv.style.cursor = r && (Math.abs(y - r.ground) < 0.02 || Math.abs(y - r.crown_base) < 0.02) ? 'ns-resize' : 'crosshair';
      return;
    }
    const cy = Math.min(1, Math.max(0, y));
    if (ph.drag.kind === 'ground') { ph.result.ground = cy; }
    else if (ph.drag.kind === 'crown') { ph.result.crown_base = cy; }
    else {
      const cx = Math.min(1, Math.max(0, x));
      ph.box = [Math.min(ph.drag.x0, cx), Math.min(ph.drag.y0, cy), Math.max(ph.drag.x0, cx), Math.max(ph.drag.y0, cy)];
    }
    draw();
  });
  const up = () => {
    if (ph.pen) {
      const st = ph.pen.map(([x, y]) => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]);
      ph.pen = null;
      const r = $('phcanvas').getBoundingClientRect();
      const len = st.reduce((s, q, i) => i ? s + Math.hypot((q[0] - st[i - 1][0]) * r.width, (q[1] - st[i - 1][1]) * r.height) : 0, 0);
      if (st.length >= 2 && len > 8) { ph.strokes.push(st.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)])); strokesChanged(); }
      else draw();
      return;
    }
    if (!ph.drag) return;
    const d = ph.drag;
    ph.drag = null;
    if (d.kind === 'ground') { ph.ground = ph.result.ground; ph.crown = null; }
    else if (d.kind === 'crown') { ph.crown = ph.result.crown_base; }
    else {
      const [x0, y0, x1, y1] = ph.box;
      if (x1 - x0 < 0.03 || y1 - y0 < 0.03) ph.box = [0, 0, 1, 1];   // a click: whole picture again
      ph.ground = null; ph.crown = null;
    }
    analyze();
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
}

function open(file) {
  const p = ctx.getParams();
  $('phheight').value = p.height || 20;
  if (!ph.img) { $('phdrop').hidden = false; $('phmain').hidden = true; }
  $('phdlg').showModal();
  draw();
  if (file) loadImage(file).catch((e) => ctx.message(e.message));
}

function apply() {
  if (!ph.result) return;
  const H = Number($('phheight').value) || 20;
  const useLeaf = $('phleaf').checked, useBark = $('phbark').checked;
  const prof = ph.result.profile;
  ctx.apply((p) => {
    const old = p.photo || {};
    p.photo = { strength: old.strength ?? 1, gaps: old.gaps ?? 0, outline: old.outline ?? true, limbs: old.limbs ?? true,
                crown_base: old.crown_base ?? true, trunk: old.trunk ?? true, depth: old.depth ?? 1, profile: prof };
    p.height = H;
    const c = prof.colors || {};
    if (useLeaf && c.leaf && p.leaves) p.leaves.color = c.leaf.map((v) => Math.round(v * 0.85 * 1000) / 1000);
    if (useBark && c.bark && p.bark) p.bark.color = c.bark.map((v) => Math.round(v * 1000) / 1000);
  });
  showBackdrop();
  frontView(H);
  $('phdlg').close();
  ctx.status('Trädet följer nu bilden. Reglagen finns under "Från bild".');
}

// straight from the front, where the tree is shaped like the photo
function frontView(H) {
  const v = ctx.viewer;
  const fov = THREE.MathUtils.degToRad(v.camera.fov);
  const prof = ctx.getParams().photo.profile;
  const halfW = Math.max(...prof.left.map((l, i) => Math.max(l, prof.right[i]))) * H;
  const dist = Math.max(H * 0.6, halfW * 1.1 / v.camera.aspect) / Math.tan(fov / 2) + 4;
  v.controls.target.set(0, H * 0.5, 0);
  v.camera.position.set(0, H * 0.5, dist);
  v.controls.update();
}

// the photo as a see-through board behind the tree, at the same scale, for comparing
function showBackdrop() {
  const viewer = ctx.viewer;
  if (backdrop) { viewer.scene.remove(backdrop); backdrop.geometry.dispose(); backdrop.material.map.dispose(); backdrop.material.dispose(); backdrop = null; }
  const p = ctx.getParams();
  if (!$('phbackdrop').checked || !ph.small || !p.photo || !p.photo.profile) return;
  const [top, g, bx, h, w] = p.photo.profile.box_px;
  const H = p.height || 20;
  const s = H / Math.max(g - top, 1);         // metres per analysis pixel
  const tex = new THREE.CanvasTexture(ph.small);
  tex.colorSpace = THREE.SRGBColorSpace;
  const geo = new THREE.PlaneGeometry(w * s, h * s);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide });
  backdrop = new THREE.Mesh(geo, mat);
  // through the trunk (so it lines up exactly from the front), ground at y = 0
  backdrop.position.set((w / 2 - bx) * s, (g - h / 2) * s, 0);
  backdrop.renderOrder = -1;
  viewer.scene.add(backdrop);
}

export function initPhoto(c) {
  ctx = c;
  $('photobtn').addEventListener('click', () => open());
  $('phpick').addEventListener('click', () => $('phfile').click());
  $('phnew').addEventListener('click', () => $('phfile').click());
  $('phfile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadImage(f).catch((err) => ctx.message(err.message)); });
  $('phthr').addEventListener('change', (e) => { ph.threshold = Number(e.target.value); analyze(); });
  $('phshowmask').addEventListener('change', draw);
  $('phshowlimbs').addEventListener('change', draw);
  $('phlimbs').addEventListener('change', analyze);
  $('phheight').addEventListener('change', analyze);
  $('phcancel').addEventListener('click', () => $('phdlg').close());
  $('phapply').addEventListener('click', apply);
  $('phbackdrop').addEventListener('change', showBackdrop);
  $('phremove').addEventListener('click', () => {
    ctx.apply((p) => { delete p.photo; });
    $('phbackdrop').checked = false; showBackdrop(); $('phbackdrop').checked = true;
    $('phdlg').close();
    ctx.status('Bilden är borttagen, trädet har artens vanliga form igen.');
  });
  const dz = $('phdrop');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('over'));
  // an image dropped anywhere (in or outside the dialog) opens the photo dialog;
  // capture phase, so the editor's own drop handler (.glb/.json) doesn't see it
  window.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (!f || !/^image\//.test(f.type)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    dz.classList.remove('over');
    if (!$('phdlg').open) open(f); else loadImage(f).catch((err) => ctx.message(err.message));
  }, true);
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); }, true);
  // paste a picture from the clipboard (Ctrl+V), e.g. a screenshot of a reference
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (!item) return;
    const f = item.getAsFile();
    if (!$('phdlg').open) open(f); else loadImage(f).catch((err) => ctx.message(err.message));
  });
  initCanvas();
  $('phtoolbox').addEventListener('change', setTool);
  $('phtoolpen').addEventListener('change', setTool);
  $('phundo').addEventListener('click', () => { ph.strokes.pop(); strokesChanged(); });
  $('phclear').addEventListener('click', () => { ph.strokes = []; strokesChanged(); });
  $('phfind').addEventListener('change', () => { if (ph.strokes.length) analyze(); });
  $('phtwigs').addEventListener('change', () => { if (ph.strokes.length && $('phfind').checked) analyze(); });
  // Ctrl+Z in the dialog takes back the last stroke (not the editor's own undo)
  $('phdlg').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && ph.strokes.length) {
      e.preventDefault(); e.stopPropagation();
      ph.strokes.pop(); strokesChanged();
    }
  });
  // the board follows the height slider
  $('controls').addEventListener('change', () => { if (backdrop) showBackdrop(); });
}
