// GeoTrilha — fichas: ponto simples, afloramento, linhas/polígonos/trilhas; detalhes e lista
import { state, saveSettings, emit } from './state.js';
import { esc, ICON, fmtDateTime, fmtNum, fmtDist, fmtArea, pickFile, $, $$ } from './util.js';
import { openSheet, closeSheet, chips, bindChips, chipValue, toast, confirmDlg, openViewer, dialog } from './ui.js';
import { gps, fmtCoord, toUTM, PLANAR, LINEAR, isLinear, fmtMeasure, dist, bearing, cardinal } from './geo.js';
import { elevationAt } from './dem.js';
import { newFeature, saveFeature, deleteFeature, nextCode, KIND_LABEL, POINT_CATS, catColor, featureMetrics } from './features.js';
import { processPhoto, thumbURL, getPhoto, savePhoto, deletePhoto, photosOf } from './photos.js';

// Ganchos fornecidos pelo app (evita importação circular)
export const hooks = { placeOnMap: null, focusFeature: null, editGeometry: null, navigateTo: null };

export const OUTCROP_TYPES = ['Lajedo', 'Bloco rolado', 'Matacão', 'Barranco', 'Corte de estrada', 'Drenagem', 'Escarpa / paredão', 'Cava / pedreira', 'Outro'];
export const WEATHERING = [
  { v: 'W1', l: 'W1 · Rocha sã' }, { v: 'W2', l: 'W2 · Levemente alterada' }, { v: 'W3', l: 'W3 · Moderadamente alterada' },
  { v: 'W4', l: 'W4 · Muito alterada' }, { v: 'W5', l: 'W5 · Saprolito' }, { v: 'W6', l: 'W6 · Solo residual' },
];
export const EXPOSURE = ['Boa', 'Regular', 'Ruim'];
export const LIT_GROUPS = ['Ígnea plutônica', 'Ígnea vulcânica', 'Metamórfica', 'Sedimentar', 'Sedimento inconsolidado', 'Veio / hidrotermal', 'Indeterminada'];
export const GRAIN = ['Afanítica', 'Fina', 'Média', 'Grossa', 'Muito grossa'];
export const SAMPLE_TYPES = ['Rocha', 'Solo', 'Sedimento de corrente', 'Concentrado de bateia', 'Outro'];
const ROCKS = ['granito', 'granodiorito', 'tonalito', 'diorito', 'gabro', 'sienito', 'monzonito', 'charnockito', 'pegmatito', 'aplito', 'basalto', 'diabásio', 'andesito', 'riolito', 'dacito', 'tufo', 'gnaisse', 'ortognaisse', 'paragnaisse', 'migmatito', 'granulito', 'xisto', 'micaxisto', 'filito', 'ardósia', 'quartzito', 'mármore', 'anfibolito', 'milonito', 'metabasito', 'itabirito', 'formação ferrífera bandada', 'serpentinito', 'metaconglomerado', 'arenito', 'siltito', 'argilito', 'folhelho', 'conglomerado', 'calcário', 'dolomito', 'laterita', 'canga', 'colúvio', 'aluvião', 'saprolito', 'veio de quartzo'];
const STRUCTS = ['maciça', 'foliada', 'xistosa', 'gnáissica', 'bandada', 'migmatítica', 'milonítica', 'acamadada', 'laminada', 'estratificação cruzada', 'brechada', 'vesicular', 'amigdaloidal', 'fraturada', 'dobrada'];
const TEXTURES = ['equigranular', 'inequigranular', 'porfirítica', 'porfiroblástica', 'granoblástica', 'lepidoblástica', 'nematoblástica', 'granolepidoblástica', 'ofítica', 'afírica', 'clástica', 'cataclástica', 'oolítica'];
const COLORS = ['#f59e0b', '#ef4444', '#22c55e', '#3b82f6', '#a855f7', '#e4572e', '#111827', '#ffffff'];

const datalist = (id, arr) => `<datalist id="${id}">${arr.map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`;
const fld = (label, inner, cls = '') => `<label class="fld ${cls}"><span>${label}</span>${inner}</label>`;
const inp = (name, val, attrs = '') => `<input name="${name}" value="${esc(val ?? '')}" ${attrs} autocomplete="off">`;
const area = (name, val, rows = 3, ph = '') => `<textarea name="${name}" rows="${rows}" ${ph ? `placeholder="${esc(ph)}"` : ''}>${esc(val ?? '')}</textarea>`;
const sec = (t) => `<h4 class="sec">${t}</h4>`;

/* ---------------- localização ---------------- */
export function locFromGps(fix) {
  return { lat: fix.lat, lon: fix.lon, altGps: fix.alt != null ? Math.round(fix.alt * 10) / 10 : null, acc: Math.round(fix.acc * 10) / 10, src: 'gps', t: fix.t };
}
async function fillDem(loc) {
  try { const e = await elevationAt(loc.lat, loc.lon); loc.altDem = e != null && isFinite(e) ? Math.round(e) : null; } catch (e) { loc.altDem = null; }
  if (loc.alt == null || loc.alt === '') loc.alt = loc.altDem != null ? loc.altDem : loc.altGps;
  return loc;
}
function locBox(d) {
  const L = d.loc;
  const utm = toUTM(L.lat, L.lon);
  const srcTxt = L.src === 'gps' ? `GPS (±${fmtNum(L.acc, 0)} m)` : L.src === 'pdf' ? 'marcado no PDF' : L.src === 'mapa' ? 'marcado no mapa' : L.src || '';
  return `<div class="locbox">
    <div class="lc"><b>Lat, Lon</b><span>${L.lat.toFixed(6)}, ${L.lon.toFixed(6)}</span></div>
    <div class="lc"><b>UTM</b><span>${utm.zone}${utm.south ? 'S' : 'N'} · ${Math.round(utm.E)} E · ${Math.round(utm.N)} N</span></div>
    <div class="lc"><b>Origem</b><span>${esc(srcTxt)}${L.t ? ' · ' + fmtDateTime(new Date(L.t).toISOString()) : ''}</span></div>
    <div class="altrow">${fld('Altitude (m)', `<input name="alt" type="number" inputmode="decimal" step="any" value="${L.alt ?? ''}">`, 'alt')}
      <div class="altsrc">
        ${L.altGps != null ? `<button type="button" class="mini" data-alt="${L.altGps}">GPS ${fmtNum(L.altGps, 0)} m</button>` : ''}
        ${L.altDem != null ? `<button type="button" class="mini" data-alt="${L.altDem}">Terreno ${fmtNum(L.altDem, 0)} m</button>` : ''}
      </div></div>
    <div class="locbtns"><button type="button" class="btn small" data-loc="gps">${ICON.gps}Usar GPS agora</button><button type="button" class="btn small" data-loc="map">${ICON.target}Ajustar no mapa</button></div>
  </div>`;
}
function bindLoc(root, d, reopen) {
  root.querySelectorAll('[data-alt]').forEach((b) => b.addEventListener('click', () => { root.querySelector('[name=alt]').value = b.dataset.alt; }));
  root.querySelector('[data-loc=gps]').addEventListener('click', async () => {
    const fix = gps.fresh(30000);
    if (!fix) { toast('Sem posição de GPS recente.'); return; }
    collect(root, d);
    d.loc = await fillDem({ ...locFromGps(fix), alt: null });
    reopen(d);
  });
  root.querySelector('[data-loc=map]').addEventListener('click', () => {
    collect(root, d);
    d.keepOnClose = true;
    d.rendered = false;
    closeSheet();
    hooks.placeOnMap({
      title: 'Ajuste a posição',
      start: d.loc,
      onDone: async (loc) => {
        if (loc) d.loc = await fillDem({ ...loc, alt: null });
        reopen(d);
      },
    });
  });
}

/* ---------------- fotos no formulário ---------------- */
function photoGrid(d) {
  return `<div class="photos">${d.photos.map((p, i) => `<figure class="ph" data-i="${i}">
      <img src="${thumbURL(p)}" alt="Foto ${i + 1}" data-view="${i}">
      <input name="cap_${i}" value="${esc(p.caption || '')}" placeholder="Legenda" autocomplete="off">
      <button type="button" class="iconbtn danger" data-del="${i}" aria-label="Remover foto">${ICON.trash}</button>
    </figure>`).join('')}
    <div class="phadd"><button type="button" class="btn small" data-ph="cam">${ICON.camera}Câmera</button><button type="button" class="btn small" data-ph="gal">${ICON.image}Galeria</button></div>
    ${d.photos.length ? '<p class="hint">As fotos são salvas com a coordenada GPS gravada no próprio arquivo (EXIF).</p>' : ''}</div>`;
}
function bindPhotos(root, d, reopen) {
  root.querySelectorAll('[data-ph]').forEach((b) => b.addEventListener('click', async () => {
    const files = await pickFile('image/*', b.dataset.ph === 'cam' ? { capture: 'environment' } : { multiple: true });
    if (!files.length) return;
    collect(root, d);
    toast(files.length > 1 ? `Processando ${files.length} fotos…` : 'Processando foto…', 1500);
    const fix = gps.fresh(30000);
    const formAlt = d.loc.alt != null && d.loc.alt !== '' ? +d.loc.alt : null;
    const loc = fix && fix.acc <= 50 ? { lat: fix.lat, lon: fix.lon, alt: fix.alt != null ? fix.alt : formAlt, acc: fix.acc, src: 'gps' } : { lat: d.loc.lat, lon: d.loc.lon, alt: formAlt, acc: d.loc.acc, src: 'ponto' };
    for (const file of files) {
      try { const p = await processPhoto(file, loc, state.settings.photoQuality); d.photos.push(p); d.newPhotos.add(p.id); }
      catch (e) { toast('Erro na foto: ' + e.message); }
    }
    reopen(d);
  }));
  root.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDlg('Remover foto?', 'A foto será apagada ao salvar.', 'Remover', true))) return;
    collect(root, d);
    const [p] = d.photos.splice(+b.dataset.del, 1);
    if (!d.newPhotos.has(p.id)) d.removedPhotos.add(p.id);
    reopen(d);
  }));
  root.querySelectorAll('[data-view]').forEach((im) => im.addEventListener('click', () => viewPhoto(d.photos[+im.dataset.view])));
}
async function viewPhoto(p) {
  const full = p.data ? p : await getPhoto(p.id);
  const url = URL.createObjectURL(new Blob([full.data], { type: 'image/jpeg' }));
  const where = full.lat != null ? `${full.lat.toFixed(6)}, ${full.lon.toFixed(6)}${full.alt != null ? ' · ' + fmtNum(full.alt, 0) + ' m' : ''}` : 'sem coordenada';
  openViewer(url, `${full.caption ? full.caption + ' — ' : ''}${where}`);
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

/* ---------------- coleta dos campos ---------------- */
function collect(root, d) {
  const f = d.f;
  root.querySelectorAll('input[name],textarea[name],select[name]').forEach((el) => {
    const n = el.name;
    if (n.startsWith('cap_')) { const p = d.photos[+n.slice(4)]; if (p) p.caption = el.value; return; }
    if (n.startsWith('m_')) return;
    if (n === 'alt') { d.loc.alt = el.value === '' ? null : +el.value; return; }
    if (n === 'name' || n === 'desc') { f[n] = el.value; return; }
    f.props[n] = el.type === 'checkbox' ? el.checked : el.value;
  });
  root.querySelectorAll('[data-chips]').forEach((g) => { f.props[g.dataset.chips] = chipValue(g); });
  const ms = [];
  root.querySelectorAll('.mrow').forEach((r) => {
    const t = r.querySelector('[name=m_t]').value, a = r.querySelector('[name=m_a]').value, b = r.querySelector('[name=m_b]').value, o = r.querySelector('[name=m_o]').value;
    let A = a === '' ? '' : +a;
    if (A !== '' && !isLinear(t) && state.settings.notation === 'rhr') A = (A + 90) % 360;
    ms.push({ t, a: A, b: b === '' ? '' : +b, obs: o });
  });
  if (root.querySelector('.measures')) f.props.measures = ms;
}

/* ---------------- medidas estruturais ---------------- */
function measureRow(m, i) {
  const lin = isLinear(m.t);
  const rhr = state.settings.notation === 'rhr' && !lin;
  const aVal = m.a === '' || m.a == null ? '' : rhr ? (+m.a + 270) % 360 : m.a;
  const opts = `<optgroup label="Planos">${PLANAR.map((t) => `<option${t === m.t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</optgroup><optgroup label="Linhas">${LINEAR.map((t) => `<option${t === m.t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</optgroup>`;
  const la = lin ? 'Rumo (°)' : rhr ? 'Strike RHR (°)' : 'Dir. mergulho (°)';
  const lb = lin ? 'Caimento (°)' : 'Mergulho (°)';
  return `<div class="mrow" data-i="${i}">
    <select name="m_t" aria-label="Tipo de estrutura">${opts}</select>
    <label class="fld num"><span>${la}</span><input name="m_a" type="number" inputmode="numeric" min="0" max="360" value="${aVal}"></label>
    <label class="fld num"><span>${lb}</span><input name="m_b" type="number" inputmode="numeric" min="0" max="90" value="${m.b ?? ''}"></label>
    <input name="m_o" class="mobs" placeholder="Obs." value="${esc(m.obs || '')}" autocomplete="off">
    <button type="button" class="iconbtn danger" data-mdel="${i}" aria-label="Remover medida">${ICON.trash}</button></div>`;
}

/* ---------------- abertura dos formulários ---------------- */
export async function makeDraft(kind, feature, loc) {
  const f = feature ? JSON.parse(JSON.stringify(feature)) : newFeature(kind, { type: 'Point', coordinates: [loc.lon, loc.lat] });
  let L;
  if (feature && feature.geom.type === 'Point') {
    const p = feature.props;
    L = { lat: feature.geom.coordinates[1], lon: feature.geom.coordinates[0], alt: p.alt ?? null, altGps: p.altGps ?? null, altDem: p.altDem ?? null, acc: p.acc ?? null, src: p.locSrc || 'gps', t: p.locTime || null };
  } else L = await fillDem({ ...loc, alt: null });
  const photos = feature ? await photosOf(feature) : [];
  return { kind, f, loc: L, photos, newPhotos: new Set(), removedPhotos: new Set(), isNew: !feature };
}

function sheetFoot(d) {
  return `${d.isNew ? '' : `<button class="btn ghost danger" data-act="delete">${ICON.trash}Excluir</button>`}<span class="sp"></span><button class="btn ghost" data-act="cancel">Cancelar</button><button class="btn primary" data-act="save">${ICON.check}Salvar</button>`;
}

export function openPointForm(d) {
  const f = d.f;
  if (d.isNew && !f.name) f.name = nextCode(state.settings.pointPrefix);
  if (!f.props.category) f.props.category = 'Geral';
  const body = `<form class="form" autocomplete="off" onsubmit="return false">
    ${fld('Nome', inp('name', f.name, 'required'))}
    ${fld('Categoria', chips('category', POINT_CATS.map((c) => c.v), f.props.category))}
    ${fld('Descrição', area('desc', f.desc, 3, 'O que tem aqui?'))}
    ${sec('Localização')}${locBox(d)}
    ${sec('Fotos')}${photoGrid(d)}
  </form>`;
  showForm(d, d.isNew ? 'Novo ponto' : 'Editar ponto', body, openPointForm);
}

export function openOutcropForm(d) {
  const f = d.f, p = f.props;
  if (d.isNew) {
    if (!f.name) f.name = nextCode(state.settings.outcropPrefix);
    if (p.author == null) p.author = state.settings.author || '';
    if (p.project == null) p.project = state.settings.lastProject || '';
    if (!p.measures) p.measures = [];
    if (!p.datetime) p.datetime = new Date().toISOString();
  }
  const last = d.isNew ? [...state.features.values()].filter((x) => x.kind === 'outcrop' && x.id !== f.id).sort((a, b) => (a.created < b.created ? 1 : -1))[0] : null;
  d.repeatFrom = last ? last.id : null;
  const body = `<form class="form" autocomplete="off" onsubmit="return false">
    ${last ? `<button type="button" class="btn small repeat" data-repeat>${ICON.undo}Repetir tipo e litologia do ${esc(last.name)}</button>` : ''}
    ${sec('Identificação')}
    <div class="grid2">${fld('Código', inp('name', f.name, 'required'))}${fld('Descrito por', inp('author', p.author))}</div>
    ${fld('Projeto / trilha', inp('project', p.project, 'list="dl-proj"'))}
    <p class="hint">Registrado em ${fmtDateTime(p.datetime || f.created)}</p>
    ${sec('Localização')}${locBox(d)}
    ${fld('Referência de localização / acesso', area('locRef', p.locRef, 2, 'ex.: margem esquerda do córrego, 200 m após a ponte'))}
    ${sec('Afloramento')}
    ${fld('Tipo', chips('otype', OUTCROP_TYPES, p.otype))}
    ${fld('Outro tipo', inp('otypeOther', p.otypeOther), 'if-other' + (p.otype === 'Outro' ? '' : ' hide'))}
    <div class="grid2">${fld('Dimensões (m)', inp('dims', p.dims, 'placeholder="ex.: 20 × 4"'))}${fld('Exposição', chips('exposure', EXPOSURE, p.exposure))}</div>
    ${fld('Grau de intemperismo', chips('weathering', WEATHERING, p.weathering))}
    ${sec('Litologia')}
    ${fld('Grupo', chips('litGroup', LIT_GROUPS, p.litGroup))}
    <div class="grid2">${fld('Rocha', inp('rock', p.rock, 'list="dl-rock"'))}${fld('Cor', inp('color', p.color))}</div>
    ${fld('Granulação', chips('grain', GRAIN, p.grain))}
    <div class="grid2">${fld('Estrutura', inp('structure', p.structure, 'list="dl-struct"'))}${fld('Textura', inp('texture', p.texture, 'list="dl-text"'))}</div>
    ${fld('Mineralogia', area('mineralogy', p.mineralogy, 2, 'ex.: qz 30%, fk 35%, pl 25%, bt 10%'))}
    ${fld('Descrição', area('desc', f.desc, 4, 'Descrição da rocha e do afloramento'))}
    ${sec('Medidas estruturais')}
    <p class="hint">${state.settings.notation === 'rhr' ? 'Planos em strike/mergulho (regra da mão direita).' : 'Planos em direção do mergulho/mergulho (notação Clar).'} Linhas em rumo/caimento.</p>
    <div class="measures">${(p.measures || []).map(measureRow).join('')}</div>
    <button type="button" class="btn small" data-madd>${ICON.plus}Adicionar medida</button>
    ${sec('Amostra')}
    <label class="toggle"><input type="checkbox" name="sample" ${p.sample ? 'checked' : ''}><span>Amostra coletada</span></label>
    <div class="if-sample${p.sample ? '' : ' hide'}">
      <div class="grid2">${fld('Código da amostra', inp('sampleCode', p.sampleCode || (f.name ? f.name + '-A' : '')))}${fld('Observação', inp('sampleNote', p.sampleNote))}</div>
      ${fld('Tipo de amostra', chips('sampleType', SAMPLE_TYPES, p.sampleType))}
    </div>
    ${sec('Fotos')}${photoGrid(d)}
    ${sec('Observações')}
    ${fld('Observações gerais', area('notes', p.notes, 3))}
    ${datalist('dl-rock', ROCKS)}${datalist('dl-struct', STRUCTS)}${datalist('dl-text', TEXTURES)}${datalist('dl-proj', [...new Set([...state.features.values()].map((x) => x.props && x.props.project).filter(Boolean))])}
  </form>`;
  showForm(d, d.isNew ? 'Ficha de afloramento' : 'Editar afloramento', body, openOutcropForm);
}

function showForm(d, title, body, reopen) {
  d.keepOnClose = false;
  const prevScroll = d.rendered ? $('#sheetBody').scrollTop : 0;
  d.rendered = true;
  const { body: root, foot } = openSheet({
    title, body, foot: sheetFoot(d), wide: true,
    onClose: (why) => {
      if (d.keepOnClose || why === 'replaced') return;
      // descartou: nada a fazer (fotos novas ainda não foram gravadas)
    },
  });
  if (prevScroll) $('#sheetBody').scrollTop = prevScroll;
  bindChips(root, (name, val) => {
    if (name === 'otype') root.querySelector('.if-other').classList.toggle('hide', val !== 'Outro');
  });
  if (d.loc) bindLoc(root, d, reopen);
  bindPhotos(root, d, reopen);
  const rep = root.querySelector('[data-repeat]');
  if (rep) rep.addEventListener('click', () => {
    const src = state.features.get(d.repeatFrom);
    if (!src) return;
    collect(root, d);
    for (const k of ['project', 'author', 'otype', 'otypeOther', 'exposure', 'weathering', 'litGroup', 'rock', 'color', 'grain', 'structure', 'texture', 'mineralogy']) {
      if (src.props[k] != null && src.props[k] !== '') d.f.props[k] = src.props[k];
    }
    reopen(d);
    toast(`Dados copiados do ${src.name}`);
  });
  const smp = root.querySelector('[name=sample]');
  if (smp) smp.addEventListener('change', () => root.querySelector('.if-sample').classList.toggle('hide', !smp.checked));
  const madd = root.querySelector('[data-madd]');
  if (madd) {
    madd.addEventListener('click', () => {
      collect(root, d);
      const last = (d.f.props.measures || []).slice(-1)[0];
      d.f.props.measures.push({ t: last ? last.t : PLANAR[0], a: '', b: '', obs: '' });
      reopen(d);
      setTimeout(() => { const r = $$('.mrow input[name=m_a]').pop(); r && r.focus(); }, 80);
    });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-mdel]');
      if (!b) return;
      collect(root, d);
      d.f.props.measures.splice(+b.dataset.mdel, 1);
      reopen(d);
    });
    root.addEventListener('change', (e) => { if (e.target.name === 'm_t') { collect(root, d); reopen(d); } });
  }
  foot.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'cancel') closeSheet();
    if (b.dataset.act === 'delete') { if (await removeFeature(d.f)) closeSheet(); }
    if (b.dataset.act === 'save') { collect(root, d); if (await saveDraft(d)) closeSheet(); }
  };
}

async function saveDraft(d) {
  const f = d.f;
  f.name = (f.name || '').trim();
  if (!f.name) { toast('Dê um nome/código ao ponto.'); return false; }
  for (const m of f.props.measures || []) {
    if ((m.a !== '' && (m.a < 0 || m.a > 360)) || (m.b !== '' && (m.b < 0 || m.b > 90))) { toast('Confira as medidas: azimute 0–360°, mergulho 0–90°.'); return false; }
  }
  if (f.kind === 'outcrop') f.props.measures = (f.props.measures || []).filter((m) => m.a !== '' || m.b !== '' || m.obs);
  const L = d.loc;
  if (L) {
    f.geom = { type: 'Point', coordinates: [+L.lon.toFixed(7), +L.lat.toFixed(7)] };
    Object.assign(f.props, { alt: L.alt === '' ? null : L.alt, altGps: L.altGps ?? null, altDem: L.altDem ?? null, acc: L.acc ?? null, locSrc: L.src, locTime: L.t || null });
  }
  for (const id of d.removedPhotos) await deletePhoto(id);
  f.photos = [];
  for (const p of d.photos) { p.featureId = f.id; await savePhoto(p); f.photos.push(p.id); }
  await saveFeature(f);
  if (f.kind === 'outcrop' && f.props.project) saveSettings({ lastProject: f.props.project });
  requestPersist();
  toast(d.isNew ? `${f.name} salvo` : 'Alterações salvas');
  return true;
}

export async function requestPersist() {
  try { if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist(); } catch (e) { /* ok */ }
}

async function removeFeature(f) {
  if (!(await confirmDlg(`Excluir ${f.name || KIND_LABEL[f.kind]}?`, 'Isso apaga o elemento e as fotos dele. Não dá para desfazer.', 'Excluir', true))) return false;
  await deleteFeature(f.id);
  toast('Excluído');
  return true;
}

/* ---------------- linhas, polígonos, trilhas ---------------- */
export function openShapeForm(f, { isNew = false } = {}) {
  const m = featureMetrics(f);
  const metr = f.geom.type === 'Polygon' ? `Área ${fmtArea(m.area)} · perímetro ${fmtDist(m.perimeter)}` : `Comprimento ${fmtDist(m.length)}`;
  const color = f.color || (f.kind === 'track' ? '#e4572e' : f.kind === 'polygon' ? '#22c55e' : '#f59e0b');
  const body = `<form class="form" autocomplete="off" onsubmit="return false">
    ${fld('Nome', inp('name', f.name, 'required'))}
    ${fld('Descrição', area('desc', f.desc, 3))}
    <div class="fld"><span>Cor</span><div class="colors">${COLORS.map((c) => `<button type="button" class="sw${c === color ? ' on' : ''}" data-c="${c}" style="--c:${c}" aria-label="Cor ${c}"></button>`).join('')}</div></div>
    <p class="hint">${metr}${f.kind === 'track' && f.props.duration ? ' · duração ' + fmtDurShort(f.props.duration) : ''}</p>
  </form>`;
  let col = color;
  const d = { isNew };
  const { body: root, foot } = openSheet({ title: isNew ? `Salvar ${KIND_LABEL[f.kind].toLowerCase()}` : `Editar ${KIND_LABEL[f.kind].toLowerCase()}`, body, foot: sheetFoot(d) });
  root.querySelector('.colors').addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]');
    if (!b) return;
    col = b.dataset.c;
    root.querySelectorAll('.sw').forEach((s) => s.classList.toggle('on', s === b));
  });
  foot.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'cancel') closeSheet();
    if (b.dataset.act === 'delete') { if (await removeFeature(f)) closeSheet(); }
    if (b.dataset.act === 'save') {
      f.name = root.querySelector('[name=name]').value.trim() || KIND_LABEL[f.kind];
      f.desc = root.querySelector('[name=desc]').value;
      f.color = col;
      await saveFeature(f);
      requestPersist();
      toast('Salvo');
      closeSheet();
    }
  };
}
const fmtDurShort = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; };

/* ---------------- detalhes ---------------- */
const row = (k, v) => (v == null || v === '' || (Array.isArray(v) && !v.length) ? '' : `<div class="kv"><b>${esc(k)}</b><span>${esc(Array.isArray(v) ? v.join(', ') : v)}</span></div>`);

export async function openDetails(f) {
  const p = f.props || {};
  const photos = await photosOf(f);
  let info = '';
  if (f.geom.type === 'Point') {
    const [lon, lat] = f.geom.coordinates;
    const utm = toUTM(lat, lon);
    const fix = gps.fresh(60000);
    const dd = fix ? `${fmtDist(dist(fix.lat, fix.lon, lat, lon))} a ${Math.round(bearing(fix.lat, fix.lon, lat, lon))}° (${cardinal(bearing(fix.lat, fix.lon, lat, lon))}) de você` : '';
    info += row('Lat, Lon', `${lat.toFixed(6)}, ${lon.toFixed(6)}`) + row('UTM', `${utm.zone}${utm.south ? 'S' : 'N'} · ${Math.round(utm.E)} E · ${Math.round(utm.N)} N`) +
      row('Altitude', p.alt != null && p.alt !== '' ? `${fmtNum(+p.alt, 0)} m` : '') + row('Precisão GPS', p.acc != null && p.locSrc === 'gps' ? `±${fmtNum(p.acc, 0)} m` : '') + row('Distância', dd);
  }
  if (f.kind === 'point') info = row('Categoria', p.category) + row('Descrição', f.desc) + info;
  if (f.kind === 'outcrop') {
    info = row('Projeto / trilha', p.project) + row('Descrito por', p.author) + row('Data', fmtDateTime(p.datetime || f.created)) + info +
      row('Acesso', p.locRef) + row('Tipo', p.otype === 'Outro' ? p.otypeOther || 'Outro' : p.otype) + row('Dimensões', p.dims) + row('Exposição', p.exposure) +
      row('Intemperismo', (WEATHERING.find((w) => w.v === p.weathering) || {}).l || p.weathering) + row('Grupo', p.litGroup) + row('Rocha', p.rock) + row('Cor', p.color) +
      row('Granulação', p.grain) + row('Estrutura', p.structure) + row('Textura', p.texture) + row('Mineralogia', p.mineralogy) + row('Descrição', f.desc) +
      ((p.measures || []).length ? `<div class="kv"><b>Medidas</b><span>${p.measures.map((m) => `${esc(m.t)}: <strong>${fmtMeasure(m, state.settings.notation)}</strong>${m.obs ? ' (' + esc(m.obs) + ')' : ''}`).join('<br>')}</span></div>` : '') +
      (p.sample ? row('Amostra', [p.sampleCode, p.sampleType, p.sampleNote].filter(Boolean).join(' · ')) : '') + row('Observações', p.notes);
  }
  if (f.geom.type !== 'Point') {
    const m = featureMetrics(f);
    info += row('Descrição', f.desc) + (f.geom.type === 'Polygon' ? row('Área', fmtArea(m.area)) + row('Perímetro', fmtDist(m.perimeter)) : row('Comprimento', fmtDist(m.length)));
    if (f.kind === 'track') info += row('Duração', p.duration ? fmtDurShort(p.duration) : '') + row('Subida acumulada', p.gain != null ? fmtNum(p.gain, 0) + ' m' : '') + row('Descida acumulada', p.loss != null ? fmtNum(p.loss, 0) + ' m' : '') + row('Pontos', f.geom.coordinates.length);
    info += row('Criado em', fmtDateTime(f.created));
  }
  const ph = photos.length ? `<div class="strip">${photos.map((x, i) => `<img src="${thumbURL(x)}" alt="Foto ${i + 1}" data-pv="${i}">`).join('')}</div>` : '';
  const isPt = f.geom.type === 'Point';
  const acts = `<div class="acts">
    <button class="btn" data-a="edit">${ICON.edit}Editar</button>
    ${isPt ? `<button class="btn" data-a="nav">${ICON.nav}Ir até</button><button class="btn" data-a="move">${ICON.move}Mover</button>` : f.kind !== 'track' ? `<button class="btn" data-a="geom">${ICON.draw}Geometria</button>` : ''}
    <button class="btn" data-a="center">${ICON.target}Centralizar</button>
    <button class="btn danger ghost" data-a="del">${ICON.trash}Excluir</button></div>`;
  const { body } = openSheet({ title: `${f.name || KIND_LABEL[f.kind]}`, body: `<div class="det"><span class="badge k-${f.kind}">${KIND_LABEL[f.kind]}</span>${ph}${info}</div>${acts}` });
  body.querySelectorAll('[data-pv]').forEach((im) => im.addEventListener('click', () => viewPhoto(photos[+im.dataset.pv])));
  body.querySelector('.acts').onclick = async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (a === 'edit') {
      if (f.kind === 'point') openPointForm(await makeDraft('point', f));
      else if (f.kind === 'outcrop') openOutcropForm(await makeDraft('outcrop', f));
      else openShapeForm(f);
    }
    if (a === 'del') { if (await removeFeature(f)) closeSheet(); }
    if (a === 'center') { closeSheet(); hooks.focusFeature(f); }
    if (a === 'nav') { closeSheet(); hooks.navigateTo(f); }
    if (a === 'geom') { closeSheet(); hooks.editGeometry(f); }
    if (a === 'move') {
      closeSheet();
      hooks.placeOnMap({
        title: `Mover ${f.name}`,
        start: { lat: f.geom.coordinates[1], lon: f.geom.coordinates[0] },
        onDone: async (loc) => {
          if (!loc) return;
          const dd = await makeDraft(f.kind, f);
          dd.loc = await fillDem({ ...loc, alt: null });
          dd.isNew = false;
          (f.kind === 'outcrop' ? openOutcropForm : openPointForm)(dd);
        },
      });
    }
  };
}

/* ---------------- lista ---------------- */
let listFilter = 'all', listQuery = '';
export function openList() {
  const render = () => {
    const fix = gps.fresh(120000);
    const q = listQuery.trim().toLowerCase();
    const items = [...state.features.values()]
      .filter((f) => listFilter === 'all' || f.kind === listFilter)
      .filter((f) => !q || [f.name, f.desc, f.props.rock, f.props.project, f.props.category, f.props.otype].some((v) => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => (a.created < b.created ? 1 : -1));
    const el = $('#listItems');
    if (!el) return;
    el.innerHTML = items.length ? items.map((f) => {
      let sub = '';
      if (f.kind === 'outcrop') sub = [f.props.rock, f.props.otype].filter(Boolean).join(' · ');
      else if (f.kind === 'point') sub = f.props.category || '';
      else { const m = featureMetrics(f); sub = f.geom.type === 'Polygon' ? fmtArea(m.area) : fmtDist(m.length); }
      let dd = '';
      if (fix && f.geom.type === 'Point') dd = fmtDist(dist(fix.lat, fix.lon, f.geom.coordinates[1], f.geom.coordinates[0]));
      const color = f.kind === 'point' ? catColor(f.props.category) : f.kind === 'outcrop' ? '#8a4b1f' : f.color || '#e4572e';
      return `<button class="li" data-id="${f.id}"><i style="--c:${color}" class="dot k-${f.kind}"></i><span class="lt"><b>${esc(f.name || KIND_LABEL[f.kind])}</b><small>${esc(KIND_LABEL[f.kind])}${sub ? ' · ' + esc(sub) : ''} · ${fmtDateTime(f.created)}</small></span><span class="ld">${dd}${(f.photos || []).length ? ` <em>${f.photos.length} foto${f.photos.length > 1 ? 's' : ''}</em>` : ''}</span></button>`;
    }).join('') : `<p class="empty">${state.features.size ? 'Nada encontrado com esse filtro.' : 'Nenhum dado ainda. Use os botões Ponto, Afloramento, Trilha ou Desenhar.'}</p>`;
  };
  const filters = [['all', 'Todos'], ['point', 'Pontos'], ['outcrop', 'Afloramentos'], ['track', 'Trilhas'], ['line', 'Linhas'], ['polygon', 'Polígonos']];
  const { body } = openSheet({
    title: `Meus dados (${state.features.size})`,
    body: `<div class="listtop"><label class="search">${ICON.search}<input id="listQ" type="search" placeholder="Buscar por nome, rocha, projeto…" value="${esc(listQuery)}"></label>
      <div class="chips filt">${filters.map(([v, l]) => `<button type="button" class="chip${listFilter === v ? ' on' : ''}" data-f="${v}">${l}</button>`).join('')}</div></div><div id="listItems" class="list"></div>`,
  });
  render();
  body.querySelector('#listQ').addEventListener('input', (e) => { listQuery = e.target.value; render(); });
  body.querySelector('.filt').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    listFilter = b.dataset.f;
    body.querySelectorAll('.filt .chip').forEach((c) => c.classList.toggle('on', c === b));
    render();
  });
  body.querySelector('#listItems').addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const f = state.features.get(b.dataset.id);
    if (f) { hooks.focusFeature(f, true); openDetails(f); }
  });
}
