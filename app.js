// GeoTrilha — aplicativo principal
import * as db from './db.js';
import { state, loadSettings, saveSettings, on, emit, toMap, fromMap, metersPerScreenPx } from './state.js';
import { $, esc, ICON, fmtNum, fmtDist, fmtBytes, fmtDur, fmtDateTime, debounce, pickFile, deliverFile } from './util.js';
import { openSheet, closeSheet, dialog, confirmDlg, alertDlg, promptDlg, toast, progress } from './ui.js';
import { gps, fmtCoord, toUTM, dist, bearing, cardinal, parseCoord } from './geo.js';
import { elevationAt, createReliefLayer, DEM_ATTR } from './dem.js';
import { BASEMAPS, createTileLayer, planArea, downloadArea, deleteArea, MAX_TILES } from './tiles.js';
import { importPdf, deletePdf, makeTransform, pdfCRS, pdfLayer, GeoError } from './pdfmap.js';
import { loadAll, renderFeatures, importedToLayer, KIND_LABEL } from './features.js';
import { hooks, openPointForm, openOutcropForm, openShapeForm, openDetails, openList, makeDraft, requestPersist } from './forms.js';
import { placeMode, drawMode, editGeomMode, exitMode } from './modes.js';
import { startTrack, stopTrack, pauseTrack, resumeTrack, onFix as trackFix, elapsed } from './track.js';
import { exportData, readImport, restoreBackup, saveAsLayer, saveAsFeatures } from './io.js';

const VERSION = '1.0.0';

const LY = { base: [], relief: null, feats: null, imported: null, foot: null, me: null, acc: null, nav: null, rec: null };
let viewMemory = {};
let hiddenFeature = null;
let altTerrain = null, altTerrainAt = null;
let installEvt = null;
let autoCenter = false;

/* ======================= MAPA ======================= */
function saveViewNow() {
  const m = state.map;
  if (!m) return;
  const key = state.view.type === 'pdf' ? state.view.id : 'general';
  const c = m.getCenter();
  viewMemory[key] = { c: [c.lat, c.lng], z: m.getZoom() };
  viewMemory.__last = state.view;
}
const saveViewSoon = debounce(() => { saveViewNow(); db.kvSet('views', viewMemory).catch(() => {}); }, 800);

function createMap(view) {
  saveViewNow();
  exitMode();
  if (state.map) { state.map.remove(); state.map = null; }
  for (const k of Object.keys(LY)) LY[k] = k === 'base' ? [] : null;
  const el = $('#map');
  let map;
  if (view.type === 'pdf') {
    const rec = state.pdfmaps.find((p) => p.id === view.id);
    if (!rec) return createMap({ type: 'general' });
    state.view = view; state.pdfRec = rec; state.tr = makeTransform(rec);
    map = L.map(el, { crs: pdfCRS(rec), zoomControl: false, minZoom: 0, maxZoom: rec.Z + 3, zoomSnap: 1, bounceAtZoomLimits: false, attributionControl: true });
    state.map = map;
    map.attributionControl.setPrefix(false);
    pdfLayer(rec).addTo(map);
    const b = L.latLngBounds([0, 0], [rec.H, rec.W]);
    map.setMaxBounds(b.pad(0.6));
    const fitZ = map.getBoundsZoom(b, false);
    map.setMinZoom(Math.max(0, Math.floor(fitZ) - 1));
    const sv = viewMemory[rec.id];
    if (sv) map.setView(sv.c, sv.z, { animate: false });
    else map.fitBounds(b, { animate: false });
  } else {
    state.view = { type: 'general' }; state.pdfRec = null; state.tr = null;
    map = L.map(el, { zoomControl: false, minZoom: 2, maxZoom: 21, worldCopyJump: true, attributionControl: true });
    state.map = map;
    map.attributionControl.setPrefix(false);
    applyBase();
    applyRelief();
    const sv = viewMemory.general;
    if (sv) map.setView(sv.c, sv.z, { animate: false });
    else if (gps.fix) map.setView([gps.fix.lat, gps.fix.lon], 15, { animate: false });
    else map.setView([-15.8, -47.9], 4, { animate: false });
  }
  // créditos: uma linha; toque expande, links abrem fora do app
  const ac = map.attributionControl.getContainer();
  L.DomEvent.disableClickPropagation(ac);
  ac.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a) { e.preventDefault(); if (ac.classList.contains('open')) window.open(a.href, '_blank', 'noopener'); else ac.classList.add('open'); return; }
    ac.classList.toggle('open');
  });
  LY.foot = L.layerGroup().addTo(map);
  LY.imported = L.layerGroup().addTo(map);
  LY.feats = L.layerGroup().addTo(map);
  renderAll();
  map.on('dragstart', () => { setFollow(false); autoCenter = false; });
  map.on('zoomend', updateLabels);
  map.on('moveend zoomend', () => { updateScale(); saveViewSoon(); });
  map.on('resize', updateScale);
  updateTitle();
  updateScale();
  updateLabels();
  updateGps();
  updateNav();
  updateRecLine();
  saveViewSoon();
}

function applyBase() {
  const map = state.map;
  if (!map || state.tr) return;
  LY.base.forEach((l) => map.removeLayer(l));
  LY.base = [];
  const bm = BASEMAPS.find((b) => b.id === state.settings.base) || BASEMAPS[0];
  const online = navigator.onLine;
  bm.layers.forEach(([src, mode], i) => {
    const extra = { zIndex: 1 + i };
    // no modo Satélite, credita só a imagem que está aparecendo (Esri com internet, Sentinel-2 sem)
    if (bm.id === 'sat' && (src === 'esri') !== online) extra.attribution = '';
    const l = createTileLayer(src, mode, extra);
    l.addTo(map); LY.base.push(l);
  });
  $('#map').classList.toggle('nobase', bm.id === 'none');
}
function applyRelief() {
  const map = state.map;
  if (!map || state.tr) return;
  if (LY.relief) { map.removeLayer(LY.relief); LY.relief = null; }
  const s = state.settings;
  if (s.hillshade || s.contours) {
    LY.relief = createReliefLayer({ hillshade: s.hillshade, contours: s.contours, attribution: DEM_ATTR });
    LY.relief.addTo(map);
  }
}

function renderAll() {
  if (!state.map) return;
  renderFeatures(LY.feats, onFeatureClick, hiddenFeature ? (f) => f.id !== hiddenFeature : null);
  LY.imported.clearLayers();
  for (const l of state.layers) if (l.visible) { try { LY.imported.addLayer(importedToLayer(l, onImportedClick)); } catch (e) { console.warn(e); } }
  LY.foot.clearLayers();
  if (!state.tr && state.settings.showFootprints) {
    for (const p of state.pdfmaps) {
      if (!p.footprint) continue;
      const poly = L.polygon(p.footprint.map((c) => [c[1], c[0]]), { color: '#fbbf24', weight: 2, dashArray: '8 6', fill: true, fillOpacity: 0.04 });
      poly.bindTooltip(esc(p.name), { sticky: true, className: 'tip' });
      poly.on('click', async (e) => { L.DomEvent.stop(e); if (state.mode) return; if (await confirmDlg('Abrir mapa em PDF?', p.name, 'Abrir')) createMap({ type: 'pdf', id: p.id }); });
      LY.foot.addLayer(poly);
    }
    for (const a of state.areas) {
      const b = a.bounds;
      LY.foot.addLayer(L.rectangle([[b.s, b.w], [b.n, b.e]], { color: '#38bdf8', weight: 1.5, dashArray: '2 5', fill: false, interactive: false }));
    }
  }
}
function onFeatureClick(f) { if (!state.mode) openDetails(f); }
function onImportedClick(layer, feat) {
  if (state.mode) return;
  const props = feat.properties || {};
  const rows = Object.entries(props).filter(([, v]) => v != null && v !== '' && typeof v !== 'object').slice(0, 40).map(([k, v]) => `<div class="kv"><b>${esc(k)}</b><span>${esc(v)}</span></div>`).join('');
  openSheet({ title: props.name || props.Name || props.nome || layer.name, body: `<div class="det"><span class="badge">${esc(layer.name)}</span>${rows || '<p class="empty">Sem atributos.</p>'}</div>` });
}

function updateTitle() {
  const t = $('#mapTitle');
  if (state.pdfRec) { t.hidden = false; $('#mapTitleText').textContent = state.pdfRec.name; }
  else t.hidden = true;
  const n = $('#north');
  if (state.tr) {
    const ang = state.tr.northAngle(state.pdfRec.W / 2, state.pdfRec.H / 2);
    n.hidden = Math.abs(ang) < 1.5;
    n.style.transform = `rotate(${ang.toFixed(1)}deg)`;
  } else n.hidden = true;
  document.body.classList.toggle('on-pdf', !!state.pdfRec);
}
function updateScale() {
  const mpp = metersPerScreenPx();
  if (!(mpp > 0) || !isFinite(mpp)) return;
  const maxM = mpp * 96;
  const pow = 10 ** Math.floor(Math.log10(maxM));
  let nice = pow;
  for (const k of [5, 2, 1]) if (k * pow <= maxM) { nice = k * pow; break; }
  $('#scale').style.width = Math.round(nice / mpp) + 'px';
  $('#scale span').textContent = nice >= 1000 ? fmtNum(nice / 1000, nice < 10000 ? 1 : 0).replace(',0', '') + ' km' : nice + ' m';
}
function updateLabels() {
  const show = state.settings.showLabels && metersPerScreenPx() < 7;
  $('#map').classList.toggle('labels', show);
}

/* ======================= GPS ======================= */
function setFollow(on) {
  state.follow = on;
  $('#btnLocate').classList.toggle('on', on);
}
function gpsColor(acc) { return acc <= 10 ? 'good' : acc <= 30 ? 'mid' : 'bad'; }

function updateGps() {
  const fix = gps.fix, st = gps.status;
  const chip = $('#gpsChip');
  const l1 = $('#gpsL1'), l2 = $('#gpsL2');
  chip.dataset.q = fix && st === 'ok' ? gpsColor(fix.acc) : st;
  if (st === 'denied') { l1.textContent = 'GPS sem permissão'; l2.textContent = 'Toque para ver como liberar'; }
  else if (!fix) { l1.textContent = st === 'unavailable' ? 'GPS indisponível' : 'Procurando GPS…'; l2.textContent = 'Fique em local aberto'; }
  else {
    const alt = fix.alt != null ? `${fmtNum(fix.alt, 0)} m` : null;
    const terr = altTerrain != null ? `terreno ${fmtNum(altTerrain, 0)} m` : null;
    l1.textContent = `±${fmtNum(fix.acc, 0)} m` + (alt ? ` · alt. ${alt}` : terr ? ` · ${terr}` : '');
    l2.textContent = fmtCoord(fix.lat, fix.lon, state.settings.coordFmt);
  }
  const map = state.map;
  if (!map) return;
  if (!fix) { if (LY.me) { map.removeLayer(LY.me); map.removeLayer(LY.acc); LY.me = LY.acc = null; } return; }
  const ll = toMap(fix.lat, fix.lon);
  const head = fix.heading != null && !isNaN(fix.heading) && fix.speed > 0.6 ? fix.heading : null;
  const rot = head != null ? head + (state.tr ? state.tr.northAngle(ll.lng, ll.lat) : 0) : null;
  const icon = L.divIcon({ className: 'me', html: `${rot != null ? `<b style="transform:rotate(${rot.toFixed(0)}deg)"></b>` : ''}<i></i>`, iconSize: [26, 26], iconAnchor: [13, 13] });
  const radius = state.tr ? fix.acc / state.pdfRec.mPerPx : fix.acc;
  if (!LY.me) {
    LY.acc = L.circle(ll, { radius, color: '#1d7bf0', weight: 1, fillColor: '#1d7bf0', fillOpacity: 0.12, interactive: false }).addTo(map);
    LY.me = L.marker(ll, { icon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
  } else {
    LY.acc.setLatLng(ll); LY.acc.setRadius(radius);
    LY.me.setLatLng(ll); LY.me.setIcon(icon);
  }
  if (state.follow && !state.mode) map.panTo(ll, { animate: true, duration: 0.4 });
  // fora do PDF?
  const off = $('#offBanner');
  if (state.tr) {
    const inside = state.tr.inside(ll.lng, ll.lat);
    off.hidden = inside;
    if (!inside && state.pdfRec.center) {
      const c = state.pdfRec.center;
      off.textContent = `Você está fora deste mapa: ${fmtDist(dist(fix.lat, fix.lon, c.lat, c.lon))} do centro, rumo ${cardinal(bearing(fix.lat, fix.lon, c.lat, c.lon))}`;
    }
  } else off.hidden = true;
}

async function refreshTerrainAlt(fix) {
  if (altTerrainAt && dist(altTerrainAt.lat, altTerrainAt.lon, fix.lat, fix.lon) < 20 && Date.now() - altTerrainAt.t < 60000) return;
  altTerrainAt = { lat: fix.lat, lon: fix.lon, t: Date.now() };
  try { const e = await elevationAt(fix.lat, fix.lon); altTerrain = e != null && isFinite(e) ? Math.round(e) : null; } catch (e) { altTerrain = null; }
}

function onGps(fix) {
  if (fix) { trackFix(fix); refreshTerrainAlt(fix).then(() => {}); }
  if (fix && autoCenter && state.map && !state.tr && !state.mode) {
    autoCenter = false;
    state.map.setView([fix.lat, fix.lon], 15, { animate: false });
    setFollow(true);
  }
  updateGps();
  updateNav();
}

function locate() {
  const fix = gps.fix;
  if (gps.status === 'denied') { gpsHelp(); return; }
  if (!fix) { toast('Aguardando sinal de GPS…'); gps.start(); return; }
  if (state.follow) { setFollow(false); return; }
  setFollow(true);
  const ll = toMap(fix.lat, fix.lon);
  const m = state.map;
  m.setView(ll, state.tr ? Math.max(m.getZoom(), state.pdfRec.Z - 1) : Math.max(m.getZoom(), 16));
}

function gpsHelp() {
  openSheet({
    title: 'Permitir a localização',
    body: `<div class="help"><p>O GeoTrilha precisa da localização para mostrar onde você está.</p>
    <p><b>Android (Chrome):</b> toque no cadeado ao lado do endereço (ou em ⋮ › Informações do app, se instalado) › Permissões › Localização › Permitir. Ative também o GPS do celular.</p>
    <p><b>iPhone:</b> Ajustes › Privacidade e Segurança › Serviços de Localização › Safari (ou GeoTrilha) › Durante o Uso, com "Localização Precisa" ligada.</p>
    <button class="btn primary" id="gpsRetry">${ICON.gps}Tentar de novo</button></div>`,
  });
  $('#gpsRetry').onclick = () => { gps.status = 'searching'; gps.restart(); closeSheet(); };
}

function openPosition() {
  const fix = gps.fix;
  if (!fix) { if (gps.status === 'denied') gpsHelp(); else toast('Aguardando sinal de GPS…'); return; }
  const u = toUTM(fix.lat, fix.lon);
  const fmts = [['dd', 'Graus decimais'], ['dms', 'Graus, min, seg'], ['utm', 'UTM']];
  const txt = `${fix.lat.toFixed(6)}, ${fix.lon.toFixed(6)}`;
  const { body } = openSheet({
    title: 'Minha posição',
    body: `<div class="det">
      <div class="kv"><b>Lat, Lon</b><span>${txt}</span></div>
      <div class="kv"><b>GMS</b><span>${fmtCoord(fix.lat, fix.lon, 'dms')}</span></div>
      <div class="kv"><b>UTM (SIRGAS 2000)</b><span>Fuso ${u.zone}${u.south ? 'S' : 'N'} · ${Math.round(u.E)} E · ${Math.round(u.N)} N</span></div>
      <div class="kv"><b>Precisão</b><span>±${fmtNum(fix.acc, 0)} m</span></div>
      <div class="kv"><b>Altitude GPS</b><span>${fix.alt != null ? fmtNum(fix.alt, 0) + ' m' + (fix.altAcc ? ` (±${fmtNum(fix.altAcc, 0)} m)` : '') : 'o aparelho não informou'}</span></div>
      <div class="kv"><b>Altitude do terreno</b><span>${altTerrain != null ? fmtNum(altTerrain, 0) + ' m (modelo SRTM)' : 'sem dado (baixe a área ou conecte)'}</span></div>
      ${fix.speed != null ? `<div class="kv"><b>Velocidade</b><span>${fmtNum(fix.speed * 3.6, 1)} km/h</span></div>` : ''}
      <div class="kv"><b>Atualizado</b><span>${fmtDateTime(new Date(fix.t).toISOString(), true)}</span></div>
      <p class="hint">A altitude do GPS costuma variar ±10–20 m. A do terreno vem de um modelo de elevação (~30 m de resolução).</p>
      <div class="fld"><span>Formato no topo da tela</span><div class="chips" id="fmtChips">${fmts.map(([v, l]) => `<button class="chip${state.settings.coordFmt === v ? ' on' : ''}" data-v="${v}">${l}</button>`).join('')}</div></div>
      <div class="acts"><button class="btn" id="copyPos">Copiar coordenadas</button><button class="btn" id="markHere">${ICON.pin}Marcar ponto aqui</button></div></div>`,
  });
  body.querySelector('#fmtChips').onclick = async (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    await saveSettings({ coordFmt: b.dataset.v });
    body.querySelectorAll('#fmtChips .chip').forEach((c) => c.classList.toggle('on', c === b));
    updateGps();
  };
  body.querySelector('#copyPos').onclick = async () => { try { await navigator.clipboard.writeText(txt); toast('Copiado'); } catch (e) { toast(txt, 5000); } };
  body.querySelector('#markHere').onclick = async () => {
    const f = gps.fresh(30000);
    if (!f) return toast('Sem posição recente.');
    openPointForm(await makeDraft('point', null, { lat: f.lat, lon: f.lon, acc: Math.round(f.acc), altGps: f.alt != null ? Math.round(f.alt * 10) / 10 : null, src: 'gps', t: f.t }));
  };
}

/* ======================= NAVEGAR ATÉ ======================= */
function startNav(f) {
  state.nav = { id: f.id };
  updateNav();
  const fix = gps.fix;
  if (fix) {
    const [lon, lat] = f.geom.coordinates;
    state.map.fitBounds(L.latLngBounds([toMap(fix.lat, fix.lon), toMap(lat, lon)]).pad(0.25), { maxZoom: state.tr ? state.pdfRec.Z : 17 });
  } else hooks.focusFeature(f);
}
function updateNav() {
  const b = $('#navBanner');
  const map = state.map;
  const f = state.nav && state.features.get(state.nav.id);
  if (!f) {
    state.nav = null; b.hidden = true;
    if (LY.nav && map) { map.removeLayer(LY.nav); LY.nav = null; }
    return;
  }
  const [lon, lat] = f.geom.coordinates;
  const fix = gps.fix;
  b.hidden = false;
  if (!fix) { $('#navText').textContent = `Ir até ${f.name}: aguardando GPS…`; return; }
  const d = dist(fix.lat, fix.lon, lat, lon), br = bearing(fix.lat, fix.lon, lat, lon);
  $('#navText').innerHTML = `<b>${esc(f.name)}</b> · ${fmtDist(d)} · ${Math.round(br)}° ${cardinal(br)}${d < Math.max(10, fix.acc) ? ' · <em>você chegou</em>' : ''}`;
  const pts = [toMap(fix.lat, fix.lon), toMap(lat, lon)];
  if (!LY.nav) LY.nav = L.polyline(pts, { color: '#1d7bf0', weight: 3, dashArray: '2 8', lineCap: 'round', interactive: false }).addTo(map);
  else LY.nav.setLatLngs(pts);
}

/* ======================= TRILHA ======================= */
let recTimer = null;
function updateRecUI() {
  const r = state.recording;
  const b = $('#recBanner');
  document.body.classList.toggle('recording', !!r);
  $('[data-act=track]').classList.toggle('rec', !!r);
  if (!r) { b.hidden = true; clearInterval(recTimer); recTimer = null; updateRecLine(); return; }
  b.hidden = false;
  const c = r.f.geom.coordinates;
  let len = 0;
  for (let i = 1; i < c.length; i++) len += dist(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]);
  $('#recText').innerHTML = `${r.paused ? 'Pausado' : 'Gravando'} · <b>${fmtDur(elapsed())}</b> · ${fmtDist(len)} · ↑${fmtNum(r.f.props.gain || 0, 0)} m`;
  $('#recPause').innerHTML = r.paused ? ICON.play : ICON.pause;
  $('#recPause').setAttribute('aria-label', r.paused ? 'Continuar' : 'Pausar');
  b.classList.toggle('paused', r.paused);
  if (!recTimer) recTimer = setInterval(updateRecUI, 1000);
}
function updateRecLine() {
  const map = state.map;
  if (!map) return;
  const r = state.recording;
  if (!r) { if (LY.rec) { map.removeLayer(LY.rec); LY.rec = null; } return; }
  const ll = r.f.geom.coordinates.map((c) => toMap(c[1], c[0]));
  if (!LY.rec) LY.rec = L.polyline(ll, { color: '#e4572e', weight: 5, opacity: 0.95, interactive: false }).addTo(map);
  else LY.rec.setLatLngs(ll);
}
async function trackButton() {
  if (state.recording) { recMenu(); return; }
  const ok = await dialog({
    title: 'Gravar trilha',
    html: `<p>O caminho vai sendo salvo enquanto você anda.</p><p><b>Importante:</b> o navegador só registra o GPS com a tela ligada e o app aberto. O GeoTrilha mantém a tela acesa durante a gravação; baixe o brilho para poupar bateria.</p>`,
    buttons: [{ label: 'Começar', value: true, kind: 'primary' }],
  });
  if (!ok) return;
  if (gps.status === 'denied') { gpsHelp(); return; }
  gps.start();
  const awake = await startTrack();
  if (!awake) toast('Não consegui manter a tela ligada: deixe o celular sem bloquear.', 4500);
  else toast('Gravando trilha');
}
async function recMenu() {
  const r = state.recording;
  if (!r) return;
  const v = await dialog({
    title: 'Trilha em gravação',
    text: `${fmtDur(elapsed())} · ${r.f.geom.coordinates.length} pontos`,
    buttons: [{ label: r.paused ? 'Continuar' : 'Pausar', value: 'pause' }, { label: 'Parar e salvar', value: 'stop', kind: 'primary' }],
  });
  if (v === 'pause') pauseTrack(!r.paused);
  if (v === 'stop') {
    const f = await stopTrack();
    if (!f) { toast('Trilha muito curta: nada foi salvo.'); return; }
    openShapeForm(f, { isNew: true });
  }
}

/* ======================= DOWNLOAD DE ÁREA ======================= */
function areaSelect() {
  if (state.tr) { toast('Volte ao mapa geral para baixar uma área.'); return; }
  closeSheet();
  exitMode();
  state.mode = 'area';
  setFollow(false);
  document.body.classList.add('in-mode');
  $('#areaFrame').hidden = false;
  const p = $('#modePanel');
  p.hidden = false;
  p.innerHTML = `<div class="mp"><div class="mp-t"><b>Enquadre a área da trilha</b><span id="mpC"></span></div>
    <div class="mp-b"><button class="btn ghost" data-m="cancel">Cancelar</button><button class="btn primary" data-m="ok">${ICON.download}Baixar</button></div></div>`;
  const frameBounds = () => {
    const fr = $('#areaFrame').getBoundingClientRect(), mr = $('#map').getBoundingClientRect();
    const a = state.map.containerPointToLatLng([fr.left - mr.left, fr.top - mr.top]);
    const b = state.map.containerPointToLatLng([fr.right - mr.left, fr.bottom - mr.top]);
    return { n: Math.min(85, a.lat), w: Math.max(-180, a.lng), s: Math.max(-85, b.lat), e: Math.min(180, b.lng) };
  };
  let plan = null, bounds = null;
  const upd = () => {
    bounds = frameBounds();
    plan = planArea(bounds, 8, 14);
    const wkm = dist(bounds.n, bounds.w, bounds.n, bounds.e) / 1000, hkm = dist(bounds.n, bounds.w, bounds.s, bounds.w) / 1000;
    $('#mpC').textContent = `${fmtNum(wkm, 1)} × ${fmtNum(hkm, 1)} km · ${fmtNum(plan.jobs.length)} arquivos · ~${fmtBytes(plan.bytes)}` + (plan.jobs.length > MAX_TILES ? ' · grande demais, aproxime' : '');
  };
  state.map.on('move', upd);
  upd();
  const end = () => { state.map.off('move', upd); $('#areaFrame').hidden = true; exitMode(); };
  p.onclick = async (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    if (b.dataset.m === 'cancel') { end(); return; }
    if (plan.jobs.length > MAX_TILES) { toast('Área grande demais. Aproxime o mapa.'); return; }
    if (!navigator.onLine) { toast('Sem internet agora.'); return; }
    const d = new Date();
    const name = await promptDlg('Nome da área', 'Para identificar depois', `Área ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`);
    if (name == null) return;
    end();
    const pr = progress('Baixando área offline');
    try {
      const res = await downloadArea({ name: name || 'Área', bounds, minZ: 8, maxZ: 14, signal: pr.signal, onProgress: ({ done, total, failed, bytes }) => pr.set(done / total, `${fmtNum(done)} de ${fmtNum(total)} · ${fmtBytes(bytes)}${failed ? ` · ${failed} falhas` : ''}`) });
      pr.close();
      if (res.failed >= res.total) { alertDlg('Não consegui baixar', `Nenhum arquivo foi baixado (${res.firstError}). Confira a internet e tente de novo.`); return; }
      state.areas = (await db.all('areas')).sort((a, b) => (a.created < b.created ? 1 : -1));
      renderAll();
      requestPersist();
      toast(res.failed ? `Área salva, com ${res.failed} falhas (tente baixar de novo para completar).` : 'Área salva para uso offline', 4500);
    } catch (e) {
      pr.close();
      if (e.name !== 'AbortError') alertDlg('Erro no download', e.message);
      else toast('Download cancelado');
    }
  };
}

/* ======================= PDF ======================= */
async function addPdf() {
  const [file] = await pickFile('application/pdf,.pdf');
  if (!file) return;
  const q = await dialog({
    title: 'Qualidade do mapa offline',
    text: `${file.name} · ${fmtBytes(file.size)}`,
    fields: [{ k: 'q', label: 'Resolução', type: 'select', value: state.settings.pdfQuality, options: [{ value: 'normal', label: 'Normal (mais leve, mais rápido)' }, { value: 'alta', label: 'Alta (recomendado)' }, { value: 'maxima', label: 'Máxima (mapas grandes e detalhados)' }] }],
    buttons: [{ label: 'Importar', value: true, kind: 'primary' }],
  });
  if (!q) return;
  saveSettings({ pdfQuality: q.q });
  closeSheet();
  const pr = progress('Preparando o PDF');
  try {
    const rec = await importPdf(file, { quality: q.q, signal: pr.signal, onProgress: ({ p, msg }) => pr.set(p, msg) });
    pr.close();
    state.pdfmaps.unshift(rec);
    requestPersist();
    createMap({ type: 'pdf', id: rec.id });
    toast(`Mapa pronto · ${rec.georef.label}`, 4000);
    if (rec.georef.note) setTimeout(() => toast(rec.georef.note, 5000), 4200);
  } catch (e) {
    pr.close();
    if (e.name === 'AbortError') toast('Importação cancelada');
    else alertDlg(e instanceof GeoError ? 'PDF sem georreferência' : 'Não consegui abrir o PDF', e.message);
  }
}

/* ======================= CAMADAS ======================= */
function openLayers() {
  const s = state.settings;
  const tog = (k, label, sub = '') => `<label class="toggle"><input type="checkbox" data-set="${k}" ${s[k] ? 'checked' : ''}><span>${label}${sub ? `<small>${sub}</small>` : ''}</span></label>`;
  const pdfs = state.pdfmaps.map((p) => `<div class="row${state.pdfRec && state.pdfRec.id === p.id ? ' cur' : ''}"><button class="rowmain" data-open="${p.id}">${ICON.pdf}<span><b>${esc(p.name)}</b><small>${esc(p.georef.label)} · ${fmtBytes(p.bytes)}</small></span></button><button class="iconbtn" data-pdfdel="${p.id}" aria-label="Excluir ${esc(p.name)}">${ICON.trash}</button></div>`).join('');
  const areas = state.areas.map((a) => `<div class="row"><button class="rowmain" data-area="${a.id}">${ICON.download}<span><b>${esc(a.name)}</b><small>Sentinel-2 + relevo · ${fmtBytes(a.bytes)} · ${fmtDateTime(a.created).slice(0, 10)}</small></span></button><button class="iconbtn" data-areadel="${a.id}" aria-label="Excluir ${esc(a.name)}">${ICON.trash}</button></div>`).join('');
  const lyrs = state.layers.map((l) => `<div class="row"><label class="toggle grow"><input type="checkbox" data-lyr="${l.id}" ${l.visible ? 'checked' : ''}><span><i class="swatch" style="--c:${l.color}"></i>${esc(l.name)}<small>${l.count} elementos</small></span></label><button class="iconbtn" data-lyrdel="${l.id}" aria-label="Excluir ${esc(l.name)}">${ICON.trash}</button></div>`).join('');
  const general = !state.tr;
  const { body } = openSheet({
    title: 'Mapas e camadas',
    body: `${state.pdfRec ? `<div class="note">Você está no PDF <b>${esc(state.pdfRec.name)}</b>. <button class="btn small" id="goGeneral">${ICON.globe}Voltar ao mapa geral</button></div>` : ''}
    ${general ? `<h4 class="sec">Mapa base</h4><div class="bases">${BASEMAPS.map((b) => `<label class="base${s.base === b.id ? ' on' : ''}"><input type="radio" name="base" value="${b.id}" ${s.base === b.id ? 'checked' : ''}><span><b>${b.name}</b><small>${b.desc}</small></span></label>`).join('')}</div>
    <h4 class="sec">Relevo (funciona offline nas áreas baixadas)</h4>${tog('hillshade', 'Relevo sombreado')}${tog('contours', 'Curvas de nível', 'Do modelo SRTM; intervalo muda com o zoom')}` : ''}
    <h4 class="sec">Mapas em PDF</h4><div class="rows">${pdfs || '<p class="empty">Nenhum PDF ainda.</p>'}</div>
    <button class="btn" id="addPdf">${ICON.plus}Adicionar PDF georreferenciado</button>
    <h4 class="sec">Áreas offline</h4><div class="rows">${areas || '<p class="empty">Nenhuma área baixada. Baixe a área da trilha antes de sair de casa.</p>'}</div>
    <button class="btn" id="addArea" ${general ? '' : 'disabled'}>${ICON.download}Baixar área visível</button>
    <h4 class="sec">Camadas importadas</h4><div class="rows">${lyrs || '<p class="empty">KML, GPX, GeoJSON ou shapefile (.zip).</p>'}</div>
    <button class="btn" id="addLayer">${ICON.upload}Importar arquivo</button>
    <h4 class="sec">Exibição</h4>${tog('showLabels', 'Nomes dos pontos')}${tog('showStructures', 'Símbolo de atitude nos afloramentos')}${tog('showFootprints', 'Contorno dos PDFs e áreas no mapa geral')}`,
  });
  body.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.name === 'base') { await saveSettings({ base: t.value }); applyBase(); body.querySelectorAll('.base').forEach((x) => x.classList.toggle('on', x.contains(t))); }
    if (t.dataset.set) {
      await saveSettings({ [t.dataset.set]: t.checked });
      if (['hillshade', 'contours'].includes(t.dataset.set)) applyRelief();
      else { renderAll(); updateLabels(); }
    }
    if (t.dataset.lyr) {
      const l = state.layers.find((x) => x.id === t.dataset.lyr);
      l.visible = t.checked; await db.put('layers', l); renderAll();
    }
  });
  body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'goGeneral') { closeSheet(); createMap({ type: 'general' }); }
    if (b.id === 'addPdf') addPdf();
    if (b.id === 'addArea') areaSelect();
    if (b.id === 'addLayer') importFlow();
    if (b.dataset.open) { closeSheet(); createMap({ type: 'pdf', id: b.dataset.open }); }
    if (b.dataset.pdfdel) {
      const p = state.pdfmaps.find((x) => x.id === b.dataset.pdfdel);
      if (!(await confirmDlg('Excluir mapa PDF?', `${p.name} (${fmtBytes(p.bytes)}). Seus pontos não são apagados.`, 'Excluir', true))) return;
      await deletePdf(p.id);
      state.pdfmaps = state.pdfmaps.filter((x) => x.id !== p.id);
      if (state.pdfRec && state.pdfRec.id === p.id) createMap({ type: 'general' }); else renderAll();
      openLayers();
    }
    if (b.dataset.area) {
      const a = state.areas.find((x) => x.id === b.dataset.area);
      closeSheet();
      state.map.fitBounds([[a.bounds.s, a.bounds.w], [a.bounds.n, a.bounds.e]]);
    }
    if (b.dataset.areadel) {
      const a = state.areas.find((x) => x.id === b.dataset.areadel);
      if (!(await confirmDlg('Excluir área offline?', `${a.name} (${fmtBytes(a.bytes)})`, 'Excluir', true))) return;
      await deleteArea(a.id);
      state.areas = state.areas.filter((x) => x.id !== a.id);
      renderAll(); applyBase(); applyRelief();
      openLayers();
    }
    if (b.dataset.lyrdel) {
      const l = state.layers.find((x) => x.id === b.dataset.lyrdel);
      if (!(await confirmDlg('Excluir camada?', l.name, 'Excluir', true))) return;
      await db.del('layers', l.id);
      state.layers = state.layers.filter((x) => x.id !== l.id);
      renderAll();
      openLayers();
    }
  });
}

/* ======================= IMPORTAR / EXPORTAR ======================= */
async function importFlow() {
  const [file] = await pickFile('.zip,.kml,.kmz,.gpx,.geojson,.json,application/zip,application/json,application/gpx+xml,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz');
  if (!file) return;
  try {
    const r = await readImport(file);
    if (r.kind === 'backup') {
      const n = (r.backup.features || []).length;
      if (!(await confirmDlg('Importar dados do GeoTrilha?', `${n} elementos${r.zip ? ' com fotos' : ''}. Itens que você já tem não são duplicados.`, 'Importar'))) return;
      const res = await restoreBackup(r.backup, r.zip);
      closeSheet();
      toast(`${res.added} novos, ${res.updated} atualizados${res.skipped ? `, ${res.skipped} já existiam` : ''}`, 4500);
      return;
    }
    const v = await dialog({
      title: `Importar ${r.name}`,
      text: `${r.geojson.features.length} elementos encontrados.`,
      buttons: [{ label: 'Camada de referência', value: 'layer' }, { label: 'Adicionar aos meus dados', value: 'feat', kind: 'primary' }],
    });
    if (!v) return;
    if (v === 'layer') { await saveAsLayer(r.geojson, r.name); renderAll(); toast('Camada adicionada'); }
    else { const n = await saveAsFeatures(r.geojson, { fromGpx: r.fromGpx }); toast(`${n} elementos adicionados`); }
    closeSheet();
    const bb = L.geoJSON(r.geojson).getBounds();
    if (bb.isValid() && !state.tr) state.map.fitBounds(bb.pad(0.1));
  } catch (e) { alertDlg('Não consegui importar', e.message); }
}

function openExport() {
  const n = state.features.size;
  const fmts = [
    ['kmz', 'Google Earth (.kmz)', 'Pontos, afloramentos, trilhas e áreas, com as fotos'],
    ['zip', 'Pacote completo (.zip)', 'KMZ, GeoJSON, GPX, planilhas, fotos e backup para restaurar ou passar a outro celular'],
    ['geojson', 'QGIS (.geojson)', 'Todos os atributos das fichas'],
    ['gpx', 'GPS / outros apps (.gpx)', 'Trilhas e pontos'],
    ['csv', 'Planilhas (.csv em .zip)', 'Fichas de afloramento, medidas estruturais e pontos'],
  ];
  const { body } = openSheet({
    title: 'Exportar dados',
    body: `<p class="hint">${n} elementos. No celular, o arquivo abre direto no compartilhamento (WhatsApp, Drive, e-mail…).</p>
      <div class="rows">${fmts.map(([v, t, d]) => `<button class="rowmain big" data-fmt="${v}">${ICON.share}<span><b>${t}</b><small>${d}</small></span></button>`).join('')}</div>
      <h4 class="sec">Planilha CSV</h4><div class="chips" id="csvStyle"><button class="chip${state.settings.csvStyle !== 'intl' ? ' on' : ''}" data-v="br">Excel em português (; e vírgula)</button><button class="chip${state.settings.csvStyle === 'intl' ? ' on' : ''}" data-v="intl">Padrão internacional (, e ponto)</button></div>`,
  });
  body.querySelector('#csvStyle').onclick = (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    saveSettings({ csvStyle: b.dataset.v });
    body.querySelectorAll('#csvStyle .chip').forEach((c) => c.classList.toggle('on', c === b));
  };
  body.querySelector('.rows').onclick = async (e) => {
    const b = e.target.closest('[data-fmt]');
    if (!b) return;
    const pr = progress('Gerando arquivo');
    pr.set(0.3, 'Montando…');
    try {
      const { blob, filename } = await exportData(b.dataset.fmt);
      pr.close();
      const how = await deliverFile(blob, filename);
      if (how === 'downloaded') toast(`Arquivo salvo: ${filename}`, 4000);
      if (b.dataset.fmt === 'zip') db.kvSet('lastBackup', new Date().toISOString());
    } catch (err) { pr.close(); alertDlg('Não consegui exportar', err.message); }
  };
}

/* ======================= MENU, AJUSTES, AJUDA ======================= */
function openMenu() {
  const items = [
    ['export', ICON.share, 'Exportar dados', 'Google Earth, QGIS, GPX, planilhas, backup'],
    ['import', ICON.upload, 'Importar dados', 'Backup de um amigo, KML, GPX, GeoJSON, shapefile'],
    ['goto', ICON.search, 'Ir para coordenada', 'Graus, GMS ou UTM'],
    ['settings', ICON.gear, 'Configurações', 'Seu nome, códigos, formato de coordenadas'],
    ['storage', ICON.storage, 'Armazenamento', 'Espaço usado e proteção dos dados'],
    ['help', ICON.info, 'Ajuda e créditos', 'Como usar, PDF no QGIS, limitações'],
  ];
  if (installEvt || isIos()) items.unshift(['install', ICON.download, 'Instalar na tela inicial', 'Abre como app e funciona offline']);
  const { body } = openSheet({ title: 'GeoTrilha', body: `<div class="rows">${items.map(([k, ic, t, d]) => `<button class="rowmain big" data-m="${k}">${ic}<span><b>${t}</b><small>${d}</small></span></button>`).join('')}</div><p class="ver">GeoTrilha ${VERSION}</p>` });
  body.onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    ({ export: openExport, import: importFlow, goto: gotoCoord, settings: openSettings, storage: openStorage, help: openHelp, install: doInstall })[b.dataset.m]();
  };
}
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches && !navigator.standalone;
async function doInstall() {
  if (installEvt) { installEvt.prompt(); const r = await installEvt.userChoice; if (r.outcome === 'accepted') toast('Instalado!'); installEvt = null; closeSheet(); return; }
  alertDlg('Instalar no iPhone', 'No Safari, toque em Compartilhar (quadrado com seta) e depois em "Adicionar à Tela de Início". Abra sempre pelo ícone: assim os dados ficam protegidos e o app funciona offline.');
}

async function gotoCoord() {
  const r = await dialog({
    title: 'Ir para coordenada',
    text: 'Exemplos: -22.4123, -44.8421 · 22°24\'44"S 44°50\'31"W · 23S 412345 7523456',
    fields: [{ k: 'c', label: 'Coordenada', value: '' }],
    buttons: [{ label: 'Ir', value: 'go', kind: 'primary' }, { label: 'Ir e marcar ponto', value: 'mark' }],
  });
  if (!r) return;
  const c = parseCoord(r.c);
  if (!c) { toast('Não entendi a coordenada.'); return; }
  closeSheet();
  state.map.setView(toMap(c.lat, c.lon), state.tr ? state.pdfRec.Z - 1 : 16);
  setFollow(false);
  if (r.value === 'mark') openPointForm(await makeDraft('point', null, { lat: c.lat, lon: c.lon, acc: null, src: 'mapa', t: Date.now() }));
  else toast(fmtCoord(c.lat, c.lon, state.settings.coordFmt), 4000);
}

function openSettings() {
  const s = state.settings;
  const sel = (k, opts) => `<select name="${k}">${opts.map(([v, l]) => `<option value="${v}"${s[k] === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const { body, foot } = openSheet({
    title: 'Configurações',
    body: `<form class="form" onsubmit="return false">
      <label class="fld"><span>Seu nome (aparece em "descrito por")</span><input name="author" value="${esc(s.author)}" autocomplete="name"></label>
      <div class="grid2"><label class="fld"><span>Prefixo dos pontos</span><input name="pointPrefix" value="${esc(s.pointPrefix)}"></label><label class="fld"><span>Prefixo dos afloramentos</span><input name="outcropPrefix" value="${esc(s.outcropPrefix)}"></label></div>
      <label class="fld"><span>Coordenadas no topo</span>${sel('coordFmt', [['dd', 'Graus decimais'], ['dms', 'Graus, minutos e segundos'], ['utm', 'UTM (SIRGAS 2000)']])}</label>
      <label class="fld"><span>Notação dos planos</span>${sel('notation', [['clar', 'Direção do mergulho / mergulho (Clar)'], ['rhr', 'Strike / mergulho (regra da mão direita)']])}</label>
      <label class="fld"><span>Fotos</span>${sel('photoQuality', [['alta', 'Alta (até 2560 px, mais leve)'], ['original', 'Original (sem reduzir)']])}</label>
      <div class="grid2"><label class="fld"><span>Trilha: distância mínima entre pontos (m)</span><input name="trackMinDist" type="number" inputmode="numeric" value="${s.trackMinDist}"></label><label class="fld"><span>Trilha: ignorar precisão pior que (m)</span><input name="trackMaxAcc" type="number" inputmode="numeric" value="${s.trackMaxAcc}"></label></div>
    </form>`,
    foot: `<span class="sp"></span><button class="btn ghost" data-a="c">Cancelar</button><button class="btn primary" data-a="s">${ICON.check}Salvar</button>`,
  });
  foot.onclick = async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 's') {
      const patch = {};
      body.querySelectorAll('[name]').forEach((el) => { patch[el.name] = el.type === 'number' ? Math.max(0, +el.value || 0) : el.value; });
      if (!patch.pointPrefix) patch.pointPrefix = 'P-';
      if (!patch.outcropPrefix) patch.outcropPrefix = 'AF-';
      await saveSettings(patch);
      renderAll(); updateGps();
      toast('Configurações salvas');
    }
    closeSheet();
  };
}

async function openStorage() {
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
  const photos = await db.count('photos');
  const last = await db.kvGet('lastBackup');
  const pdfBytes = state.pdfmaps.reduce((s, p) => s + (p.bytes || 0), 0), areaBytes = state.areas.reduce((s, a) => s + (a.bytes || 0), 0);
  const { body } = openSheet({
    title: 'Armazenamento',
    body: `<div class="det">
      <div class="kv"><b>Usado</b><span>${est ? fmtBytes(est.usage) + ' de ' + fmtBytes(est.quota) + ' disponíveis' : 'não informado'}</span></div>
      <div class="kv"><b>Meus dados</b><span>${state.features.size} elementos, ${photos} fotos</span></div>
      <div class="kv"><b>Mapas PDF</b><span>${state.pdfmaps.length} · ${fmtBytes(pdfBytes)}</span></div>
      <div class="kv"><b>Áreas offline</b><span>${state.areas.length} · ${fmtBytes(areaBytes)}</span></div>
      <div class="kv"><b>Proteção</b><span>${persisted ? 'Dados protegidos contra limpeza automática' : 'Não protegido: o navegador pode apagar dados se faltar espaço'}</span></div>
      <div class="kv"><b>Último backup</b><span>${last ? fmtDateTime(last) : 'nunca'}</span></div>
      <p class="hint">Tudo fica só neste aparelho. Faça um "Pacote completo (.zip)" de vez em quando e guarde no Drive: é o seu backup.</p>
      <div class="acts">${persisted ? '' : `<button class="btn" id="persist">Proteger dados</button>`}<button class="btn primary" id="bk">${ICON.share}Fazer backup agora</button></div></div>`,
  });
  const pb = body.querySelector('#persist');
  if (pb) pb.onclick = async () => { const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; toast(ok ? 'Dados protegidos' : 'O navegador não permitiu. Instale o app na tela inicial e tente de novo.', 4500); openStorage(); };
  body.querySelector('#bk').onclick = () => { openExport(); };
}

function openHelp() {
  openSheet({
    title: 'Como usar',
    body: `<div class="help">
    <h4 class="sec">Antes de sair de casa</h4>
    <p><b>1. Instale:</b> Menu › Instalar na tela inicial. Abra sempre pelo ícone.</p>
    <p><b>2. Baixe a área:</b> Mapas › Baixar área visível. Vem a imagem Sentinel-2 (10 m) e o relevo, para usar sem sinal.</p>
    <p><b>3. Mapa em PDF (opcional):</b> Mapas › Adicionar PDF. Para imagem de alta resolução offline, monte o mapa no QGIS e exporte o layout em PDF com <i>"Criar PDF geoespacial (GeoPDF)"</i> marcado. No ArcGIS, marque "Exportar informações de georreferência". Funcionam ISO 32000 e OGC (Avenza aceita os mesmos).</p>
    <h4 class="sec">No campo</h4>
    <p><b>Ponto:</b> nome, categoria, descrição e fotos. <b>Afloramento:</b> ficha completa com tipo, intemperismo, litologia, medidas estruturais e amostra. Os dois podem ser marcados no mapa geral ou em cima do PDF, na posição do GPS ou na mira.</p>
    <p><b>Fotos:</b> saem com latitude, longitude e altitude gravadas no arquivo (EXIF), então abrem georreferenciadas no QGIS e no Google Earth.</p>
    <p><b>Trilha:</b> grava o caminho com a tela ligada (limitação de apps de navegador). Se precisar gravar com a tela apagada, use outro app de GPS e importe o .gpx depois.</p>
    <p><b>Desenhar:</b> linhas e polígonos tocando no mapa, pela mira ou caminhando (vértice no GPS). Mostra comprimento e área.</p>
    <p><b>Ir até:</b> abra um ponto e toque em "Ir até" para ver distância e rumo.</p>
    <h4 class="sec">Depois</h4>
    <p><b>Exportar:</b> KMZ para o Google Earth (com fotos), GeoJSON para o QGIS, GPX, planilhas CSV e pacote completo. O pacote completo serve de backup e para passar os pontos para os amigos (eles usam Importar).</p>
    <h4 class="sec">Altitude</h4>
    <p>O app guarda a altitude do GPS e a do terreno (modelo SRTM, ~30 m). Na ficha você escolhe qual usar; a do terreno costuma ser mais estável.</p>
    <h4 class="sec">Créditos</h4>
    <p class="small">Imagem offline: EOxCloudless 2025 (Sentinel-2), EOX IT Services GmbH, uso não comercial, contém dados Copernicus Sentinel modificados. Imagem online: Esri World Imagery (Esri, Maxar, Earthstar Geographics). Mapas: © colaboradores do OpenStreetMap, OpenTopoMap (CC-BY-SA). Elevação: Terrain Tiles (AWS Open Data; SRTM e outros). Bibliotecas: Leaflet, PDF.js, pdf-lib, proj4js, piexifjs, JSZip, togeojson, shpjs.</p>
    <p class="small">Seus dados ficam só neste aparelho; nada é enviado para servidores.</p></div>`,
  });
}

/* ======================= AÇÕES PRINCIPAIS ======================= */
async function newPoint(kind) {
  if (state.mode) exitMode();
  setFollow(false);
  const fix = gps.fresh(30000);
  placeMode({
    title: kind === 'outcrop' ? 'Novo afloramento' : 'Novo ponto',
    start: fix ? { lat: fix.lat, lon: fix.lon } : null,
    onDone: async (loc) => {
      if (!loc) return;
      const d = await makeDraft(kind, null, loc);
      kind === 'outcrop' ? openOutcropForm(d) : openPointForm(d);
    },
  });
}
async function drawButton() {
  const v = await dialog({ title: 'Desenhar', text: 'Toque no mapa, use a mira ou caminhe adicionando vértices no GPS.', buttons: [{ label: 'Linha', value: 'line' }, { label: 'Polígono (área)', value: 'polygon', kind: 'primary' }] });
  if (!v) return;
  setFollow(false);
  drawMode(v);
}

function focusFeature(f) {
  const m = state.map;
  setFollow(false);
  if (f.geom.type === 'Point') {
    const [lon, lat] = f.geom.coordinates;
    m.setView(toMap(lat, lon), state.tr ? Math.max(m.getZoom(), state.pdfRec.Z - 1) : Math.max(m.getZoom(), 16));
  } else {
    const cs = f.geom.type === 'Polygon' ? f.geom.coordinates[0] : f.geom.coordinates;
    m.fitBounds(L.latLngBounds(cs.map((c) => toMap(c[1], c[0]))).pad(0.2));
  }
}

/* ======================= INICIALIZAÇÃO ======================= */
function bindUI() {
  $('#toolbar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'point') newPoint('point');
    if (a === 'outcrop') newPoint('outcrop');
    if (a === 'track') trackButton();
    if (a === 'draw') drawButton();
    if (a === 'list') openList();
  });
  $('#btnLayers').onclick = openLayers;
  $('#btnMenu').onclick = openMenu;
  $('#btnLocate').onclick = locate;
  $('#gpsChip').onclick = () => (gps.status === 'denied' ? gpsHelp() : openPosition());
  $('#btnCloseMap').onclick = () => createMap({ type: 'general' });
  $('#backdrop').onclick = () => closeSheet();
  $('#sheetClose').onclick = () => closeSheet();
  $('#navClose').onclick = () => { state.nav = null; updateNav(); };
  $('#recPause').onclick = () => pauseTrack(!state.recording.paused);
  $('#recStop').onclick = recMenu;
  $('#btnZoomIn').onclick = () => state.map.zoomIn();
  $('#btnZoomOut').onclick = () => state.map.zoomOut();
  const net = () => { document.body.classList.toggle('offline', !navigator.onLine); if (state.map && !state.tr && state.settings.base === 'sat') applyBase(); };
  window.addEventListener('online', net);
  window.addEventListener('offline', net);
  net();
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
}

function bindEvents() {
  on('features', () => { hiddenFeature = null; renderAll(); updateNav(); });
  on('hide-feature', (id) => { hiddenFeature = id; renderAll(); });
  on('layers', renderAll);
  on('recording', () => { updateRecUI(); updateRecLine(); });
  on('trackpoint', () => { updateRecLine(); updateRecUI(); });
  on('shape-drawn', (f) => openShapeForm(f, { isNew: true }));
  hooks.placeOnMap = (o) => { setFollow(false); placeMode(o); };
  hooks.focusFeature = focusFeature;
  hooks.editGeometry = (f) => { setFollow(false); focusFeature(f); editGeomMode(f); };
  hooks.navigateTo = startNav;
}

function registerSW() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const ask = (w) => {
      const b = $('#updBanner');
      b.hidden = false;
      b.querySelector('button').onclick = () => { w.postMessage('skipWaiting'); b.hidden = true; };
    };
    if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) ask(w); });
    });
    setInterval(() => reg.update().catch(() => {}), 3600 * 1000);
  }).catch((e) => console.warn('SW', e));
  // só recarrega quando uma versão nova substitui a antiga (não na primeira instalação)
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
}

async function init() {
  try {
    await db.openDB();
  } catch (e) {
    alertDlg('Armazenamento indisponível', 'Este navegador bloqueou o armazenamento local (modo anônimo?). O app vai funcionar, mas nada será salvo.');
  }
  await loadSettings().catch(() => {});
  await loadAll().catch((e) => console.error(e));
  viewMemory = (await db.kvGet('views').catch(() => null)) || {};
  autoCenter = !viewMemory.general;
  bindUI();
  bindEvents();
  const last = viewMemory.__last;
  createMap(last && last.type === 'pdf' && state.pdfmaps.some((p) => p.id === last.id) ? last : { type: 'general' });
  gps.on(onGps);
  gps.start();
  registerSW();
  const recId = await db.kvGet('recording').catch(() => null);
  if (recId && (await resumeTrack(recId))) toast('Havia uma trilha em gravação. Toque em ▶ para continuar ou ■ para salvar.', 6000);
  if (!(await db.kvGet('welcomed').catch(() => true))) { db.kvSet('welcomed', true); openHelp(); }
  window.__gt = { state, emit };
}

init();
