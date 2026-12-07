// GeoTrilha — sistemas de referência (foco em mapas brasileiros)
// Converte EPSG / WKT / dicionário de projeção OGC (LGIDict) em definição proj4.

// Parâmetros oficiais IBGE para SIRGAS 2000
const TW = {
  zero: '+towgs84=0,0,0,0,0,0,0',
  sad69: '+towgs84=-67.35,3.88,-38.22,0,0,0,0',
  corrego: '+towgs84=-205.57,168.77,-4.12,0,0,0,0',
};
const GRS80 = '+ellps=GRS80', WGS84E = '+ellps=WGS84', SAD = '+ellps=aust_SA', INTL = '+ellps=intl';

const utm = (zone, south, ell, tw) => `+proj=utm +zone=${zone}${south ? ' +south' : ''} ${ell} ${tw} +units=m +no_defs`;
const ll = (ell, tw) => `+proj=longlat ${ell} ${tw} +no_defs`;

export function epsgDef(code) {
  code = Math.round(+code);
  if (!code) return null;
  const r = (def, label, geog = false) => ({ def, label: `${label} (EPSG:${code})`, geog });
  if (code === 4326) return r(ll(WGS84E, TW.zero), 'WGS 84', true);
  if (code === 4674) return r(ll(GRS80, TW.zero), 'SIRGAS 2000', true);
  if (code === 4618 || code === 4291) return r(ll(SAD, TW.sad69), 'SAD69', true);
  if (code === 5527) return r(ll(SAD, TW.sad69), 'SAD69(96)', true);
  if (code === 4225) return r(ll(INTL, TW.corrego), 'Córrego Alegre', true);
  if (code === 4269) return r(ll(GRS80, TW.zero), 'NAD83', true);
  if (code === 3857 || code === 900913 || code === 102100 || code === 102113)
    return r('+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs', 'Web Mercator');
  if (code >= 32601 && code <= 32660) return r(utm(code - 32600, false, WGS84E, TW.zero), `WGS 84 / UTM ${code - 32600}N`);
  if (code >= 32701 && code <= 32760) return r(utm(code - 32700, true, WGS84E, TW.zero), `WGS 84 / UTM ${code - 32700}S`);
  if (code >= 31978 && code <= 31985) return r(utm(code - 31960, true, GRS80, TW.zero), `SIRGAS 2000 / UTM ${code - 31960}S`);
  if (code >= 31972 && code <= 31977) return r(utm(code - 31955, false, GRS80, TW.zero), `SIRGAS 2000 / UTM ${code - 31955}N`);
  if (code >= 29187 && code <= 29195) return r(utm(code - 29170, true, SAD, TW.sad69), `SAD69 / UTM ${code - 29170}S`);
  if (code >= 29168 && code <= 29172) return r(utm(code - 29150, false, SAD, TW.sad69), `SAD69 / UTM ${code - 29150}N`);
  if (code >= 22521 && code <= 22525) return r(utm(code - 22500, true, INTL, TW.corrego), `Córrego Alegre / UTM ${code - 22500}S`);
  if (code === 5880) return r(`+proj=poly +lat_0=0 +lon_0=-54 +x_0=5000000 +y_0=10000000 ${GRS80} ${TW.zero} +units=m +no_defs`, 'SIRGAS 2000 / Brazil Polyconic');
  if (code === 29101) return r(`+proj=poly +lat_0=0 +lon_0=-54 +x_0=5000000 +y_0=10000000 ${SAD} ${TW.sad69} +units=m +no_defs`, 'SAD69 / Brazil Polyconic');
  return null;
}

/* ---------- WKT 1 (OGC/ESRI) ---------- */
export function parseWkt(s) {
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  function node() {
    ws();
    let name = '';
    while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) name += s[i++];
    ws();
    const args = [];
    if (s[i] === '[' || s[i] === '(') {
      const close = s[i] === '[' ? ']' : ')';
      i++;
      while (i < s.length) {
        ws();
        if (s[i] === '"') {
          i++;
          let str = '';
          while (i < s.length) {
            if (s[i] === '"') { if (s[i + 1] === '"') { str += '"'; i += 2; continue; } break; }
            str += s[i++];
          }
          i++;
          args.push(str);
        } else if (/[-+0-9.]/.test(s[i])) {
          let num = '';
          while (i < s.length && /[-+0-9.eE]/.test(s[i])) num += s[i++];
          args.push(parseFloat(num));
        } else if (/[A-Za-z]/.test(s[i])) {
          args.push(node());
        } else if (s[i] !== ',' && s[i] !== close) {
          i++; // caractere inesperado
        }
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === close) { i++; break; }
        if (i >= s.length) break;
      }
    }
    return { name: name.toUpperCase(), args };
  }
  return node();
}
const child = (n, name) => n && n.args.find((a) => a && typeof a === 'object' && a.name === name);
const children = (n, name) => (n ? n.args.filter((a) => a && typeof a === 'object' && a.name === name) : []);
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

function datumShift(datumName, geogName) {
  const n = norm(datumName) + ' ' + norm(geogName);
  if (n.includes('sirgas')) return TW.zero;
  if (n.includes('sad69') || n.includes('southamerican1969') || n.includes('southamericandatum1969')) return TW.sad69;
  if (n.includes('corregoalegre')) return TW.corrego;
  if (n.includes('wgs84') || n.includes('wgs1984') || n.includes('worldgeodeticsystem1984') || n.includes('nad83') || n.includes('northamerican1983') || n.includes('etrs') || n.includes('grs1980')) return TW.zero;
  return '';
}

export function wktToProj4(wkt) {
  let root;
  try { root = parseWkt(wkt); } catch (e) { return null; }
  if (!root || !root.name) return null;
  // EPSG da raiz (último AUTHORITY do nó principal)
  const auth = children(root, 'AUTHORITY').pop();
  if (auth && /epsg/i.test(auth.args[0])) { const d = epsgDef(auth.args[1]); if (d) return d; }
  const isGeog = root.name === 'GEOGCS';
  const geog = isGeog ? root : child(root, 'GEOGCS');
  if (!geog) return null;
  const gAuth = children(geog, 'AUTHORITY').pop();
  const datum = child(geog, 'DATUM');
  const sph = child(datum, 'SPHEROID');
  let ell = WGS84E;
  if (sph && typeof sph.args[1] === 'number') {
    const a = sph.args[1], rf = sph.args[2];
    ell = rf ? `+a=${a} +rf=${rf}` : `+a=${a} +b=${a}`;
  }
  const tw = child(datum, 'TOWGS84');
  let shift = tw ? `+towgs84=${tw.args.filter((x) => typeof x === 'number').join(',')}` : datumShift(datum && datum.args[0], geog.args[0]);
  if (!tw && gAuth && /epsg/i.test(gAuth.args[0])) {
    const gd = epsgDef(gAuth.args[1]);
    if (gd) shift = (gd.def.match(/\+towgs84=\S+/) || [shift])[0];
  }
  const label = String(root.args[0] || 'CRS do PDF');
  if (isGeog) return { def: `+proj=longlat ${ell} ${shift} +no_defs`, label, geog: true };
  if (root.name !== 'PROJCS') return null;
  const projName = norm(child(root, 'PROJECTION') && child(root, 'PROJECTION').args[0]);
  const P = {};
  for (const p of children(root, 'PARAMETER')) P[norm(p.args[0])] = p.args[1];
  const g = (...keys) => { for (const k of keys) if (P[k] != null) return P[k]; return 0; };
  const x0 = g('falseeasting'), y0 = g('falsenorthing');
  const lon0 = g('centralmeridian', 'longitudeofcenter', 'longitudeoforigin', 'longitudeofnaturalorigin');
  const lat0 = g('latitudeoforigin', 'latitudeofcenter', 'latitudeofnaturalorigin');
  const k0 = P.scalefactor != null ? P.scalefactor : P.scalefactoratnaturalorigin != null ? P.scalefactoratnaturalorigin : 1;
  const lat1 = g('standardparallel1'), lat2 = P.standardparallel2 != null ? P.standardparallel2 : lat1;
  let proj;
  if (projName.includes('mercatorauxiliarysphere') || projName.includes('pseudomercator')) return epsgDef(3857);
  if (projName.includes('transversemercator') || projName.includes('gausskruger')) proj = `+proj=tmerc +lat_0=${lat0} +lon_0=${lon0} +k=${k0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('polyconic')) proj = `+proj=poly +lat_0=${lat0} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('lambertconformalconic')) {
    proj = projName.includes('1sp') ? `+proj=lcc +lat_1=${lat0} +lat_0=${lat0} +lon_0=${lon0} +k_0=${k0} +x_0=${x0} +y_0=${y0}`
      : `+proj=lcc +lat_1=${lat1} +lat_2=${lat2} +lat_0=${lat0} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  } else if (projName.includes('albers')) proj = `+proj=aea +lat_1=${lat1} +lat_2=${lat2} +lat_0=${lat0} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('mercator')) proj = P.standardparallel1 != null ? `+proj=merc +lat_ts=${lat1} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}` : `+proj=merc +lon_0=${lon0} +k=${k0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('equirectangular') || projName.includes('platecarree') || projName.includes('equidistantcylindrical')) proj = `+proj=eqc +lat_ts=${lat1} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('sinusoidal')) proj = `+proj=sinu +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('azimuthalequidistant')) proj = `+proj=aeqd +lat_0=${lat0} +lon_0=${lon0} +x_0=${x0} +y_0=${y0}`;
  else if (projName.includes('stereographic')) proj = `+proj=stere +lat_0=${lat0} +lon_0=${lon0} +k=${k0} +x_0=${x0} +y_0=${y0}`;
  if (!proj) return null;
  return { def: `${proj} ${ell} ${shift} +units=m +no_defs`, label, geog: false };
}

/* ---------- Dicionário de projeção OGC (LGIDict) ---------- */
export function lgiProjToProj4(pd) {
  let ell = WGS84E, shift = TW.zero, dlabel = 'WGS 84';
  const d = pd.datum;
  if (typeof d === 'string') {
    const u = d.toUpperCase();
    if (u === 'WE' || u === 'WGE') { /* WGS84 */ }
    else if (u === 'NAR' || u.startsWith('NAR-')) { ell = GRS80; dlabel = 'NAD83'; }
    else if (u.startsWith('SAN') || u.startsWith('SAD')) { ell = SAD; shift = TW.sad69; dlabel = 'SAD69'; }
    else if (u.startsWith('COA') || u.startsWith('CAL')) { ell = INTL; shift = TW.corrego; dlabel = 'Córrego Alegre'; }
    else if (u.startsWith('SIR')) { ell = GRS80; dlabel = 'SIRGAS'; }
  } else if (d && typeof d === 'object') {
    if (d.ell && typeof d.ell === 'object' && d.ell.a) {
      const rf = d.ell.rf || (d.ell.b ? d.ell.a / (d.ell.a - d.ell.b) : 0);
      ell = rf ? `+a=${d.ell.a} +rf=${rf}` : `+a=${d.ell.a} +b=${d.ell.a}`;
    }
    if (d.tw && d.tw.length >= 3) shift = `+towgs84=${d.tw.map((v) => v || 0).join(',')}`;
    else shift = datumShift(d.desc, '') || TW.zero;
    dlabel = d.desc || 'datum do PDF';
  }
  const p = pd.p || {};
  const t = String(pd.type || '').toUpperCase();
  let proj = null, geog = false, plabel = '';
  if (t === 'GEOGRAPHIC' || t === 'GEO' || t === 'GEODETIC') { geog = true; proj = '+proj=longlat'; plabel = 'Geográficas'; }
  else if (t === 'UT') {
    const south = String(pd.hemisphere || '').toUpperCase().startsWith('S');
    proj = `+proj=utm +zone=${Math.round(pd.zone)}${south ? ' +south' : ''}`; plabel = `UTM ${Math.round(pd.zone)}${south ? 'S' : 'N'}`;
  } else if (t === 'TC') { proj = `+proj=tmerc +lat_0=${p.OriginLatitude || 0} +lon_0=${p.CentralMeridian || 0} +k=${p.ScaleFactor || 1} +x_0=${p.FalseEasting || 0} +y_0=${p.FalseNorthing || 0}`; plabel = 'Transversa de Mercator'; }
  else if (t === 'PH') { proj = `+proj=poly +lat_0=${p.OriginLatitude || 0} +lon_0=${p.CentralMeridian || 0} +x_0=${p.FalseEasting || 0} +y_0=${p.FalseNorthing || 0}`; plabel = 'Policônica'; }
  else if (t === 'LE') { proj = `+proj=lcc +lat_1=${p.StandardParallelOne || 0} +lat_2=${p.StandardParallelTwo || p.StandardParallelOne || 0} +lat_0=${p.OriginLatitude || 0} +lon_0=${p.CentralMeridian || 0} +x_0=${p.FalseEasting || 0} +y_0=${p.FalseNorthing || 0}`; plabel = 'Lambert'; }
  else if (t === 'AC') { proj = `+proj=aea +lat_1=${p.StandardParallelOne || 0} +lat_2=${p.StandardParallelTwo || 0} +lat_0=${p.OriginLatitude || 0} +lon_0=${p.CentralMeridian || 0} +x_0=${p.FalseEasting || 0} +y_0=${p.FalseNorthing || 0}`; plabel = 'Albers'; }
  else if (t === 'MC') { proj = `+proj=merc +lon_0=${p.CentralMeridian || 0} +k=${p.ScaleFactor || 1} +x_0=${p.FalseEasting || 0} +y_0=${p.FalseNorthing || 0}`; plabel = 'Mercator'; }
  if (!proj) return null;
  return { def: `${proj} ${ell} ${shift}${geog ? '' : ' +units=m'} +no_defs`, label: `${dlabel} / ${plabel}`, geog };
}

/** Definição geográfica (lat/lon) no mesmo datum de uma definição proj4 */
export function geogOf(def) {
  if (!def || !def.trim().startsWith('+')) return 'WGS84';
  const toks = def.match(/\+(ellps|a|b|rf|R|datum|towgs84|nadgrids)=\S+/g) || [];
  return `+proj=longlat ${toks.join(' ')} +no_defs`;
}

export function resolveCrs(epsg, wkt) {
  if (epsg) {
    const d = epsgDef(epsg);
    if (d) return d;
  }
  if (wkt) {
    const d = wktToProj4(wkt);
    if (d) return d;
    try { proj4('WGS84', wkt).forward([-45, -22]); return { def: wkt, label: 'CRS do PDF (WKT)', geog: /^\s*GEOGCS/i.test(wkt) }; } catch (e) { /* nada */ }
  }
  return null;
}
