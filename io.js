// GeoTrilha — exportar (KMZ, GeoJSON, GPX, CSV, ZIP completo) e importar (GeoJSON, KML/KMZ, GPX, Shapefile, backup)
import * as db from './db.js';
import { state, emit } from './state.js';
import { loadScript, safeName, localStamp, uid, canvasToBlob, fmtDateTime } from './util.js';
import { KIND_LABEL, catColor, OUTCROP_COLOR, TRACK_COLOR, featureMetrics, newFeature, saveFeature } from './features.js';
import { WEATHERING } from './forms.js';
import { fmtMeasure, isLinear, toUTM } from './geo.js';

const getZip = () => loadScript('./jszip.min.js', 'JSZip');
const xe = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const kmlColor = (hex, a = 'ff') => { const h = (hex || '#ff0000').replace('#', ''); return a + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2); };

async function collectPhotos(feats) {
  const out = new Map(); // photoId -> {p, file}
  const used = new Set();
  for (const f of feats) {
    let i = 0;
    for (const id of f.photos || []) {
      const p = await db.get('photos', id);
      if (!p) continue;
      i++;
      let base = `${safeName(f.name || f.kind)}_${i}`;
      while (used.has(base)) base += '_' + p.id.slice(-4);
      used.add(base);
      out.set(id, { p, file: `fotos/${base}.jpg` });
    }
  }
  return out;
}

/* ---------------- atributos legíveis ---------------- */
function attrs(f, photoMap) {
  const p = f.props || {};
  const a = { tipo: KIND_LABEL[f.kind], nome: f.name || '', descricao: f.desc || '' };
  if (f.geom.type === 'Point') {
    const [lon, lat] = f.geom.coordinates;
    const u = toUTM(lat, lon);
    Object.assign(a, { latitude: +lat.toFixed(7), longitude: +lon.toFixed(7), utm_fuso: `${u.zone}${u.south ? 'S' : 'N'}`, utm_e: Math.round(u.E), utm_n: Math.round(u.N), altitude_m: p.alt ?? null, alt_gps_m: p.altGps ?? null, alt_terreno_m: p.altDem ?? null, precisao_m: p.acc ?? null, origem_posicao: p.locSrc || '' });
  }
  if (f.kind === 'point') a.categoria = p.category || '';
  if (f.kind === 'outcrop') {
    Object.assign(a, {
      projeto: p.project || '', descrito_por: p.author || '', data: p.datetime || f.created, acesso: p.locRef || '',
      tipo_afloramento: p.otype === 'Outro' ? p.otypeOther || 'Outro' : p.otype || '', dimensoes: p.dims || '', exposicao: p.exposure || '',
      intemperismo: p.weathering || '', intemperismo_desc: (WEATHERING.find((w) => w.v === p.weathering) || {}).l || '',
      grupo_litologico: p.litGroup || '', rocha: p.rock || '', cor: p.color || '', granulacao: p.grain || '', estrutura: p.structure || '',
      textura: p.texture || '', mineralogia: p.mineralogy || '',
      medidas: (p.measures || []).map((m) => `${m.t} ${fmtMeasure(m, 'clar')}${m.obs ? ' (' + m.obs + ')' : ''}`).join('; '),
      amostra: p.sample ? 'sim' : 'não', amostra_codigo: p.sample ? p.sampleCode || '' : '', amostra_tipo: p.sample ? p.sampleType || '' : '', amostra_obs: p.sample ? p.sampleNote || '' : '',
      observacoes: p.notes || '',
    });
  }
  if (f.geom.type !== 'Point') {
    const m = featureMetrics(f);
    if (m.length != null) a.comprimento_m = Math.round(m.length);
    if (m.area != null) { a.area_m2 = Math.round(m.area); a.area_ha = +(m.area / 10000).toFixed(4); a.perimetro_m = Math.round(m.perimeter); }
    if (f.kind === 'track') Object.assign(a, { inicio: p.start || '', fim: p.end || '', duracao_min: p.duration ? Math.round(p.duration / 60000) : null, subida_m: Math.round(p.gain || 0), descida_m: Math.round(p.loss || 0) });
  }
  if (photoMap) a.fotos = (f.photos || []).map((id) => (photoMap.get(id) || {}).file).filter(Boolean).join('; ');
  a.criado = f.created; a.atualizado = f.updated; a.id = f.id;
  return a;
}

/* ---------------- GeoJSON ---------------- */
export function buildGeoJSON(feats, photoMap) {
  return {
    type: 'FeatureCollection',
    name: 'GeoTrilha',
    features: feats.map((f) => {
      let geom = f.geom;
      if (geom.type === 'Point' && f.props.alt != null && f.props.alt !== '') geom = { type: 'Point', coordinates: [geom.coordinates[0], geom.coordinates[1], +f.props.alt] };
      return { type: 'Feature', geometry: geom, properties: attrs(f, photoMap) };
    }),
  };
}

/* ---------------- KML ---------------- */
function descHtml(f, photoMap, withImgs) {
  const a = attrs(f, photoMap);
  const skip = new Set(['id', 'nome', 'tipo', 'fotos', 'atualizado']);
  const rows = Object.entries(a).filter(([k, v]) => !skip.has(k) && v !== '' && v != null).map(([k, v]) => `<tr><td><b>${xe(k.replace(/_/g, ' '))}</b></td><td>${xe(v)}</td></tr>`).join('');
  const imgs = withImgs ? (f.photos || []).map((id) => photoMap.get(id)).filter(Boolean).map((x) => `<p><img src="${x.file}" width="480"><br>${xe(x.p.caption || '')}</p>`).join('') : '';
  return `<![CDATA[<table>${rows}</table>${imgs}]]>`;
}
export function buildKML(feats, photoMap, withImgs = true) {
  const groups = { outcrop: 'Afloramentos', point: 'Pontos', track: 'Trilhas', line: 'Linhas', polygon: 'Polígonos' };
  const styles = new Map();
  const styleFor = (f) => {
    let id, xml;
    if (f.kind === 'outcrop') { id = 'aflor'; xml = `<IconStyle><color>${kmlColor(OUTCROP_COLOR)}</color><scale>1.1</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle>`; }
    else if (f.kind === 'point') { const c = f.color || catColor(f.props.category); id = 'pt' + c.slice(1); xml = `<IconStyle><color>${kmlColor(c)}</color><Icon><href>http://maps.google.com/mapfiles/kml/paddle/wht-blank.png</href></Icon></IconStyle>`; }
    else if (f.kind === 'polygon') { const c = f.color || '#22c55e'; id = 'pg' + c.slice(1); xml = `<LineStyle><color>${kmlColor(c)}</color><width>3</width></LineStyle><PolyStyle><color>${kmlColor(c, '40')}</color></PolyStyle>`; }
    else { const c = f.color || (f.kind === 'track' ? TRACK_COLOR : '#f59e0b'); id = 'ln' + c.slice(1); xml = `<LineStyle><color>${kmlColor(c)}</color><width>4</width></LineStyle>`; }
    styles.set(id, xml);
    return id;
  };
  const coordStr = (cs) => cs.map((c) => `${c[0]},${c[1]}${c[2] != null ? ',' + c[2] : ''}`).join(' ');
  let body = '';
  for (const [kind, label] of Object.entries(groups)) {
    const list = feats.filter((f) => f.kind === kind);
    if (!list.length) continue;
    body += `<Folder><name>${label}</name>`;
    for (const f of list) {
      const sid = styleFor(f);
      let g = '';
      if (f.geom.type === 'Point') { const [lon, lat] = f.geom.coordinates; g = `<Point><coordinates>${lon},${lat}${f.props.alt != null && f.props.alt !== '' ? ',' + f.props.alt : ''}</coordinates></Point>`; }
      else if (f.geom.type === 'LineString') g = `<LineString><tessellate>1</tessellate><coordinates>${coordStr(f.geom.coordinates.map((c) => [c[0], c[1]]))}</coordinates></LineString>`;
      else if (f.geom.type === 'Polygon') g = `<Polygon><tessellate>1</tessellate><outerBoundaryIs><LinearRing><coordinates>${coordStr(f.geom.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
      body += `<Placemark><name>${xe(f.name || KIND_LABEL[f.kind])}</name><description>${descHtml(f, photoMap, withImgs)}</description><styleUrl>#${sid}</styleUrl>${g}</Placemark>`;
    }
    body += '</Folder>';
  }
  const st = [...styles].map(([id, x]) => `<Style id="${id}">${x}</Style>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>GeoTrilha ${localStamp()}</name>${st}${body}</Document></kml>`;
}

/* ---------------- GPX ---------------- */
export function buildGPX(feats) {
  const t = (iso) => (iso ? `<time>${new Date(iso).toISOString()}</time>` : '');
  let w = '', tr = '', rt = '';
  for (const f of feats) {
    if (f.geom.type === 'Point') {
      const [lon, lat] = f.geom.coordinates;
      const alt = f.props.alt != null && f.props.alt !== '' ? `<ele>${f.props.alt}</ele>` : '';
      w += `<wpt lat="${lat}" lon="${lon}">${alt}${t(f.created)}<name>${xe(f.name)}</name><desc>${xe(f.desc || '')}</desc><type>${xe(KIND_LABEL[f.kind])}</type></wpt>\n`;
    } else if (f.kind === 'track') {
      const times = f.props.times || [];
      tr += `<trk><name>${xe(f.name)}</name><trkseg>${f.geom.coordinates.map((c, i) => `<trkpt lat="${c[1]}" lon="${c[0]}">${c[2] != null ? `<ele>${c[2]}</ele>` : ''}${times[i] ? `<time>${new Date(times[i]).toISOString()}</time>` : ''}</trkpt>`).join('')}</trkseg></trk>\n`;
    } else if (f.geom.type === 'LineString') {
      rt += `<rte><name>${xe(f.name)}</name>${f.geom.coordinates.map((c) => `<rtept lat="${c[1]}" lon="${c[0]}"/>`).join('')}</rte>\n`;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="GeoTrilha" xmlns="http://www.topografix.com/GPX/1/1">\n${w}${rt}${tr}</gpx>`;
}

/* ---------------- CSV ---------------- */
function csv(rows, cols) {
  const br = state.settings.csvStyle !== 'intl';
  const sep = br ? ';' : ',';
  const cell = (v) => {
    if (v == null) return '';
    if (typeof v === 'number') return br ? String(v).replace('.', ',') : String(v);
    let s = String(v);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) s = fmtDateTime(s, true);
    return /[;,"\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '﻿' + [cols.join(sep), ...rows.map((r) => cols.map((c) => cell(r[c])).join(sep))].join('\r\n');
}
export function buildCSVs(feats, photoMap) {
  const files = {};
  const outs = feats.filter((f) => f.kind === 'outcrop').map((f) => attrs(f, photoMap));
  if (outs.length) files['afloramentos.csv'] = csv(outs, Object.keys(outs[0]));
  const ms = [];
  for (const f of feats.filter((x) => x.kind === 'outcrop')) {
    (f.props.measures || []).forEach((m) => {
      const lin = isLinear(m.t);
      ms.push({ codigo: f.name, estrutura: m.t, classe: lin ? 'linear' : 'planar', notacao: lin ? 'caimento→rumo' : 'dir. mergulho/mergulho', dir_mergulho_ou_rumo: m.a === '' ? null : +m.a, mergulho_ou_caimento: m.b === '' ? null : +m.b, strike_rhr: lin || m.a === '' ? null : (+m.a + 270) % 360, observacao: m.obs || '', latitude: f.geom.coordinates[1], longitude: f.geom.coordinates[0] });
    });
  }
  if (ms.length) files['medidas_estruturais.csv'] = csv(ms, Object.keys(ms[0]));
  const pts = feats.filter((f) => f.kind === 'point').map((f) => attrs(f, photoMap));
  if (pts.length) files['pontos.csv'] = csv(pts, Object.keys(pts[0]));
  return files;
}

/* ---------------- montagem dos arquivos ---------------- */
export async function exportData(format, feats = [...state.features.values()]) {
  const stamp = localStamp();
  if (!feats.length) throw new Error('Não há dados para exportar.');
  if (format === 'geojson') {
    const pm = await collectPhotos(feats);
    return { blob: new Blob([JSON.stringify(buildGeoJSON(feats, pm), null, 1)], { type: 'application/geo+json' }), filename: `GeoTrilha_${stamp}.geojson` };
  }
  if (format === 'gpx') return { blob: new Blob([buildGPX(feats)], { type: 'application/gpx+xml' }), filename: `GeoTrilha_${stamp}.gpx` };
  const JSZip = await getZip();
  const pm = await collectPhotos(feats);
  if (format === 'kmz') {
    const z = new JSZip();
    z.file('doc.kml', buildKML(feats, pm, true));
    for (const { p, file } of pm.values()) z.file(file, p.data);
    return { blob: await z.generateAsync({ type: 'blob', mimeType: 'application/vnd.google-earth.kmz' }), filename: `GeoTrilha_${stamp}.kmz` };
  }
  if (format === 'csv') {
    const z = new JSZip();
    const files = buildCSVs(feats, pm);
    if (!Object.keys(files).length) throw new Error('Não há pontos ou afloramentos para a planilha.');
    for (const [n, c] of Object.entries(files)) z.file(n, c);
    return { blob: await z.generateAsync({ type: 'blob' }), filename: `GeoTrilha_planilhas_${stamp}.zip` };
  }
  if (format === 'zip') {
    const z = new JSZip();
    const kz = new JSZip();
    kz.file('doc.kml', buildKML(feats, pm, true));
    for (const { p, file } of pm.values()) { z.file(file, p.data); kz.file(file, p.data); }
    z.file(`GeoTrilha_${stamp}.kmz`, await kz.generateAsync({ type: 'uint8array' }));
    z.file(`GeoTrilha_${stamp}.geojson`, JSON.stringify(buildGeoJSON(feats, pm), null, 1));
    z.file(`GeoTrilha_${stamp}.gpx`, buildGPX(feats));
    for (const [n, c] of Object.entries(buildCSVs(feats, pm))) z.file(n, c);
    const backup = {
      app: 'GeoTrilha', version: 1, exported: new Date().toISOString(),
      features: feats,
      photos: [...pm.values()].map(({ p, file }) => ({ id: p.id, featureId: p.featureId, file, caption: p.caption, lat: p.lat, lon: p.lon, alt: p.alt, acc: p.acc, time: p.time, w: p.w, h: p.h, gpsSrc: p.gpsSrc })),
    };
    z.file('backup_geotrilha.json', JSON.stringify(backup));
    z.file('LEIA-ME.txt', 'Exportado pelo GeoTrilha.\r\n\r\n- .kmz: abre no Google Earth (com fotos)\r\n- .geojson: abre no QGIS\r\n- .gpx: trilhas e pontos para GPS e outros apps\r\n- .csv: fichas de afloramento, medidas estruturais e pontos (planilha)\r\n- fotos/: fotos com a coordenada gravada (EXIF GPS)\r\n- backup_geotrilha.json: use "Importar" no GeoTrilha para restaurar ou passar os dados para outro celular.\r\n');
    return { blob: await z.generateAsync({ type: 'blob' }), filename: `GeoTrilha_completo_${stamp}.zip` };
  }
  throw new Error('Formato desconhecido');
}

/* ---------------- importação ---------------- */
async function makeThumb(buf) {
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
  const s = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const b = await canvasToBlob(c, 'image/jpeg', 0.75);
  return { thumb: await b.arrayBuffer(), w: bmp.width, h: bmp.height };
}

/** Restaura um backup (JSON + fotos do zip). Retorna {added, updated, skipped} */
export async function restoreBackup(backup, zip) {
  let added = 0, updated = 0, skipped = 0;
  const photoMeta = new Map((backup.photos || []).map((p) => [p.id, p]));
  for (const f of backup.features || []) {
    if (!f || !f.id || !f.geom) continue;
    const cur = state.features.get(f.id);
    if (cur && cur.updated >= f.updated) { skipped++; continue; }
    const keep = [];
    for (const pid of f.photos || []) {
      const meta = photoMeta.get(pid);
      if (!meta || !zip) continue;
      const entry = zip.file(meta.file);
      if (!entry) continue;
      const data = await entry.async('arraybuffer');
      let th = { thumb: null, w: meta.w, h: meta.h };
      try { th = await makeThumb(data); } catch (e) { /* sem miniatura */ }
      await db.put('photos', { ...meta, featureId: f.id, mime: 'image/jpeg', data, thumb: th.thumb, w: th.w, h: th.h });
      keep.push(pid);
    }
    f.photos = keep;
    await db.put('features', f);
    state.features.set(f.id, f);
    cur ? updated++ : added++;
  }
  emit('features', null);
  return { added, updated, skipped };
}

/** Lê um arquivo e devolve {kind:'backup', backup, zip} ou {kind:'geojson', geojson, name, fromGpx} */
export async function readImport(file) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
  const parseXml = (txt) => new DOMParser().parseFromString(txt, 'text/xml');
  if (ext === 'geojson' || ext === 'json') {
    const j = JSON.parse(await file.text());
    if (j && j.app === 'GeoTrilha' && Array.isArray(j.features)) return { kind: 'backup', backup: j, zip: null };
    return { kind: 'geojson', geojson: normalizeGeoJSON(j), name };
  }
  if (ext === 'gpx') {
    const tg = await loadScript('./togeojson.umd.js', 'toGeoJSON');
    return { kind: 'geojson', geojson: normalizeGeoJSON(tg.gpx(parseXml(await file.text()))), name, fromGpx: true };
  }
  if (ext === 'kml') {
    const tg = await loadScript('./togeojson.umd.js', 'toGeoJSON');
    return { kind: 'geojson', geojson: normalizeGeoJSON(tg.kml(parseXml(await file.text()))), name };
  }
  if (ext === 'kmz' || ext === 'zip') {
    const JSZip = await getZip();
    const buf = await file.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    const names = Object.keys(zip.files);
    const bk = names.find((n) => /(^|\/)backup_geotrilha\.json$/i.test(n));
    if (bk) {
      const backup = JSON.parse(await zip.file(bk).async('string'));
      const base = bk.replace(/backup_geotrilha\.json$/i, '');
      if (base) for (const p of backup.photos || []) p.file = base + p.file;
      return { kind: 'backup', backup, zip };
    }
    const kml = names.find((n) => /\.kml$/i.test(n));
    if (kml) {
      const tg = await loadScript('./togeojson.umd.js', 'toGeoJSON');
      return { kind: 'geojson', geojson: normalizeGeoJSON(tg.kml(parseXml(await zip.file(kml).async('string')))), name };
    }
    if (names.some((n) => /\.shp$/i.test(n))) {
      const shp = await loadScript('./shp.min.js', 'shp');
      let g = await shp(buf);
      if (Array.isArray(g)) g = { type: 'FeatureCollection', features: g.flatMap((x) => x.features || []) };
      return { kind: 'geojson', geojson: normalizeGeoJSON(g), name };
    }
    throw new Error('O .zip não tem backup do GeoTrilha, KML nem shapefile.');
  }
  if (ext === 'shp') throw new Error('Envie o shapefile compactado em .zip (com .shp, .dbf, .shx e .prj).');
  throw new Error('Formato não suportado: .' + ext);
}

function normalizeGeoJSON(g) {
  if (!g) throw new Error('Arquivo vazio.');
  if (g.type === 'Feature') g = { type: 'FeatureCollection', features: [g] };
  if (g.type !== 'FeatureCollection') g = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: g, properties: {} }] };
  g.features = (g.features || []).filter((f) => f && f.geometry);
  if (!g.features.length) throw new Error('Nenhuma geometria encontrada no arquivo.');
  // checagem simples: coordenadas parecem lat/lon?
  const first = JSON.stringify(g.features[0].geometry.coordinates).match(/-?\d+(\.\d+)?/g) || [];
  if (first.length >= 2 && (Math.abs(+first[0]) > 180 || Math.abs(+first[1]) > 90)) throw new Error('As coordenadas não estão em graus (WGS 84). Reprojete para EPSG:4326 antes de importar.');
  return g;
}

export async function saveAsLayer(geojson, name) {
  const palette = ['#0ea5e9', '#d946ef', '#f97316', '#84cc16', '#14b8a6', '#eab308'];
  const rec = { id: uid('lyr_'), name, geojson, color: palette[state.layers.length % palette.length], visible: true, created: new Date().toISOString(), count: geojson.features.length };
  await db.put('layers', rec);
  state.layers.push(rec);
  emit('layers', null);
  return rec;
}

const pick = (props, keys) => { for (const k of keys) { const v = props && props[k]; if (v != null && v !== '') return String(v); } return ''; };
export async function saveAsFeatures(geojson, { fromGpx = false } = {}) {
  let n = 0;
  for (const ft of geojson.features) {
    const pr = ft.properties || {};
    const name = pick(pr, ['name', 'Name', 'NOME', 'nome', 'title', 'id']);
    const desc = pick(pr, ['desc', 'description', 'descricao', 'Description']);
    const geoms = ft.geometry.type.startsWith('Multi') ? ft.geometry.coordinates.map((c) => ({ type: ft.geometry.type.slice(5), coordinates: c })) : ft.geometry.type === 'GeometryCollection' ? ft.geometry.geometries : [ft.geometry];
    for (const g of geoms) {
      let f = null;
      if (g.type === 'Point') f = newFeature('point', { type: 'Point', coordinates: [g.coordinates[0], g.coordinates[1]] }, { props: { category: 'Geral', alt: g.coordinates[2] ?? null, locSrc: 'importado' } });
      else if (g.type === 'LineString' && g.coordinates.length >= 2) f = newFeature(fromGpx ? 'track' : 'line', { type: 'LineString', coordinates: g.coordinates }, { props: fromGpx ? { times: [] } : {} });
      else if (g.type === 'Polygon' && g.coordinates[0] && g.coordinates[0].length >= 4) f = newFeature('polygon', { type: 'Polygon', coordinates: [g.coordinates[0]] });
      if (!f) continue;
      f.name = name || KIND_LABEL[f.kind];
      f.desc = desc;
      await saveFeature(f, { silent: true });
      n++;
    }
  }
  emit('features', null);
  return n;
}
