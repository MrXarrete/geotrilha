// GeoTrilha — modos de interação: posicionar ponto, desenhar, editar geometria
import { state, toMap, fromMap, emit } from './state.js';
import { $, esc, ICON, fmtDist, fmtArea, fmtNum } from './util.js';
import { gps, fmtCoord, lineLength, ringArea } from './geo.js';
import { newFeature, saveFeature } from './features.js';
import { toast, confirmDlg } from './ui.js';

let cleanup = null;
function enter(name, panelHtml, { crosshair = true } = {}) {
  exitMode();
  state.mode = name;
  document.body.classList.add('in-mode');
  $('#crosshair').hidden = !crosshair;
  const p = $('#modePanel');
  p.innerHTML = panelHtml;
  p.hidden = false;
  return p;
}
export function exitMode() {
  if (cleanup) { const c = cleanup; cleanup = null; c(); }
  state.mode = null;
  document.body.classList.remove('in-mode');
  $('#crosshair').hidden = true;
  const p = $('#modePanel');
  p.hidden = true;
  p.innerHTML = '';
}
const coordTxt = (ll) => fmtCoord(ll.lat, ll.lon, state.settings.coordFmt);

/* ---------------- posicionar ---------------- */
export function placeMode({ title, start, onDone }) {
  const map = state.map;
  const fix = gps.fresh(30000);
  const p = enter('place', `<div class="mp">
    <div class="mp-t"><b>${esc(title)}</b><span id="mpC"></span></div>
    <div class="mp-b">
      <button class="btn ghost" data-m="cancel">Cancelar</button>
      <button class="btn" data-m="gps" ${fix ? '' : 'disabled'}>${ICON.gps}${fix ? `GPS ±${fmtNum(fix.acc, 0)} m` : 'Sem GPS'}</button>
      <button class="btn primary" data-m="ok">${ICON.target}Usar a mira</button>
    </div></div>`);
  if (start) map.setView(toMap(start.lat, start.lon), Math.max(map.getZoom(), state.tr ? map.getZoom() : 16), { animate: false });
  const upd = () => { const c = fromMap(map.getCenter()); $('#mpC').textContent = coordTxt(c); };
  const gpsUpd = gps.on((f) => {
    const b = p.querySelector('[data-m=gps]');
    if (b && f) { b.disabled = false; b.innerHTML = `${ICON.gps}GPS ±${fmtNum(f.acc, 0)} m`; }
  });
  map.on('move', upd);
  upd();
  let finished = false;
  const finish = (loc) => { if (finished) return; finished = true; exitMode(); onDone(loc); };
  cleanup = () => { map.off('move', upd); gpsUpd(); if (!finished) { finished = true; onDone(null); } };
  p.onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    if (b.dataset.m === 'cancel') finish(null);
    if (b.dataset.m === 'ok') { const c = fromMap(map.getCenter()); finish({ lat: c.lat, lon: c.lon, acc: null, altGps: null, src: state.tr ? 'pdf' : 'mapa', t: Date.now() }); }
    if (b.dataset.m === 'gps') {
      const f = gps.fresh(30000);
      if (!f) { toast('Sem posição de GPS recente.'); return; }
      finish({ lat: f.lat, lon: f.lon, acc: Math.round(f.acc * 10) / 10, altGps: f.alt != null ? Math.round(f.alt * 10) / 10 : null, src: 'gps', t: f.t });
    }
  };
}

/* ---------------- desenhar ---------------- */
const vIcon = (cls = '') => L.divIcon({ className: 'vtx ' + cls, iconSize: [22, 22], iconAnchor: [11, 11] });

export function drawMode(kind) {
  const map = state.map;
  const verts = []; // [{lat,lon}]
  const color = kind === 'polygon' ? '#22c55e' : '#f59e0b';
  const grp = L.layerGroup().addTo(map);
  const shape = kind === 'polygon' ? L.polygon([], { color, weight: 3, fillOpacity: 0.15 }) : L.polyline([], { color, weight: 4 });
  const rubber = L.polyline([], { color, weight: 2, dashArray: '6 6', interactive: false });
  grp.addLayer(shape); grp.addLayer(rubber);
  const p = enter('draw', `<div class="mp">
    <div class="mp-t"><b>${kind === 'polygon' ? 'Novo polígono' : 'Nova linha'}</b><span id="mpC">Toque no mapa ou use a mira para adicionar vértices</span></div>
    <div class="mp-b">
      <button class="btn" data-m="undo">${ICON.undo}Desfazer</button>
      <button class="btn" data-m="gps">${ICON.gps}No GPS</button>
      <button class="btn primary" data-m="add">${ICON.plus}Na mira</button>
    </div>
    <div class="mp-b"><button class="btn ghost" data-m="cancel">Cancelar</button><button class="btn primary" data-m="done">${ICON.check}Concluir</button></div></div>`);
  const redraw = () => {
    const ll = verts.map((v) => toMap(v.lat, v.lon));
    shape.setLatLngs(ll);
    grp.eachLayer((l) => { if (l.options && l.options.vtx) grp.removeLayer(l); });
    ll.forEach((x) => grp.addLayer(L.marker(x, { icon: vIcon(), interactive: false, vtx: true })));
    const c = map.getCenter();
    rubber.setLatLngs(ll.length ? (kind === 'polygon' && ll.length > 1 ? [ll[ll.length - 1], c, ll[0]] : [ll[ll.length - 1], c]) : []);
    const coords = verts.map((v) => [v.lon, v.lat]);
    let txt = `${verts.length} vértice${verts.length === 1 ? '' : 's'}`;
    if (kind === 'polygon' && verts.length >= 3) txt += ` · ${fmtArea(ringArea(coords))} · perímetro ${fmtDist(lineLength([...coords, coords[0]]))}`;
    else if (verts.length >= 2) txt += ` · ${fmtDist(lineLength(coords))}`;
    $('#mpC').textContent = txt;
  };
  const add = (v) => { verts.push(v); redraw(); };
  const onClick = (e) => add(fromMap(e.latlng));
  const onMove = () => { if (verts.length) { const ll = verts.map((v) => toMap(v.lat, v.lon)); const c = map.getCenter(); rubber.setLatLngs(kind === 'polygon' && ll.length > 1 ? [ll[ll.length - 1], c, ll[0]] : [ll[ll.length - 1], c]); } };
  map.on('click', onClick);
  map.on('move', onMove);
  cleanup = () => { map.off('click', onClick); map.off('move', onMove); map.removeLayer(grp); };
  p.onclick = async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    const m = b.dataset.m;
    if (m === 'undo') { verts.pop(); redraw(); }
    if (m === 'add') add(fromMap(map.getCenter()));
    if (m === 'gps') { const f = gps.fresh(30000); if (!f) { toast('Sem posição de GPS recente.'); return; } add({ lat: f.lat, lon: f.lon }); }
    if (m === 'cancel') { if (verts.length < 2 || (await confirmDlg('Descartar desenho?', '', 'Descartar', true))) exitMode(); }
    if (m === 'done') {
      const min = kind === 'polygon' ? 3 : 2;
      if (verts.length < min) { toast(`Adicione pelo menos ${min} vértices.`); return; }
      const coords = verts.map((v) => [+v.lon.toFixed(7), +v.lat.toFixed(7)]);
      const geom = kind === 'polygon' ? { type: 'Polygon', coordinates: [[...coords, coords[0]]] } : { type: 'LineString', coordinates: coords };
      const f = newFeature(kind, geom, { name: kind === 'polygon' ? 'Polígono' : 'Linha', color });
      exitMode();
      emit('shape-drawn', f);
    }
  };
  redraw();
}

/* ---------------- editar geometria ---------------- */
export function editGeomMode(f) {
  const map = state.map;
  const isPoly = f.geom.type === 'Polygon';
  let coords = (isPoly ? f.geom.coordinates[0].slice(0, -1) : f.geom.coordinates).map((c) => [c[0], c[1]]);
  const grp = L.layerGroup().addTo(map);
  const shape = isPoly ? L.polygon([], { color: f.color || '#22c55e', weight: 3, fillOpacity: 0.15, interactive: false }) : L.polyline([], { color: f.color || '#f59e0b', weight: 4, interactive: false });
  grp.addLayer(shape);
  const p = enter('edit', `<div class="mp">
    <div class="mp-t"><b>Editar ${esc(f.name)}</b><span id="mpC">Arraste os vértices. Toque num vértice para remover; toque num ponto do meio para criar um vértice.</span></div>
    <div class="mp-b"><button class="btn ghost" data-m="cancel">Cancelar</button><button class="btn primary" data-m="save">${ICON.check}Salvar</button></div></div>`, { crosshair: false });
  let handles = [];
  const render = () => {
    handles.forEach((h) => grp.removeLayer(h));
    handles = [];
    const ll = coords.map((c) => toMap(c[1], c[0]));
    shape.setLatLngs(ll);
    coords.forEach((c, i) => {
      const m = L.marker(ll[i], { icon: vIcon('big'), draggable: true });
      m.on('drag', (e) => { const g = fromMap(e.target.getLatLng()); coords[i] = [g.lon, g.lat]; shape.setLatLngs(coords.map((q) => toMap(q[1], q[0]))); });
      m.on('dragend', render);
      m.on('click', async () => {
        if (coords.length <= (isPoly ? 3 : 2)) { toast('Mínimo de vértices atingido.'); return; }
        coords.splice(i, 1); render();
      });
      handles.push(m); grp.addLayer(m);
    });
    const n = isPoly ? coords.length : coords.length - 1;
    for (let i = 0; i < n; i++) {
      const a = coords[i], b = coords[(i + 1) % coords.length];
      const mid = toMap((a[1] + b[1]) / 2, (a[0] + b[0]) / 2);
      const m = L.marker(mid, { icon: vIcon('mid') });
      m.on('click', () => { coords.splice(i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); render(); });
      handles.push(m); grp.addLayer(m);
    }
  };
  render();
  cleanup = () => { map.removeLayer(grp); emit('features', null); };
  emit('hide-feature', f.id);
  p.onclick = async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    if (b.dataset.m === 'cancel') exitMode();
    if (b.dataset.m === 'save') {
      const c = coords.map((q) => [+q[0].toFixed(7), +q[1].toFixed(7)]);
      f.geom = isPoly ? { type: 'Polygon', coordinates: [[...c, c[0]]] } : { type: 'LineString', coordinates: c };
      await saveFeature(f, { silent: true });
      exitMode();
      toast('Geometria salva');
    }
  };
}
