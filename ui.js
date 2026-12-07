// GeoTrilha — componentes de interface (painel inferior, diálogos, avisos)
import { $, esc, ICON } from './util.js';

/* ---------------- Painel (bottom sheet) ---------------- */
let sheetState = null; // { onClose }
const sheet = () => $('#sheet');

export function openSheet({ title, body, foot = '', onClose = null, wide = false, cls = '' }) {
  const s = sheet();
  const wasOpen = !!sheetState;
  if (wasOpen && sheetState.onClose) { try { sheetState.onClose('replaced'); } catch (e) { console.error(e); } }
  sheetState = { onClose };
  $('#sheetTitle').textContent = title;
  // conteúdo sempre num elemento novo: os eventos ligados a ele somem junto com o painel anterior
  const b = $('#sheetBody');
  const inner = document.createElement('div');
  inner.className = 'sheet-in';
  if (typeof body === 'string') inner.innerHTML = body; else inner.appendChild(body);
  b.replaceChildren(inner);
  const f = $('#sheetFoot');
  f.onclick = null;
  if (typeof foot === 'string') f.innerHTML = foot; else { f.innerHTML = ''; f.appendChild(foot); }
  f.hidden = !f.innerHTML.trim();
  s.className = 'sheet' + (wide ? ' wide' : '') + (cls ? ' ' + cls : '');
  s.hidden = false;
  $('#backdrop').hidden = false;
  requestAnimationFrame(() => { s.classList.add('open'); $('#backdrop').classList.add('open'); });
  b.scrollTop = 0;
  if (!wasOpen) history.pushState({ gt: 'sheet' }, '');
  document.body.classList.add('sheet-open');
  return { body: inner, foot: f };
}

export function closeSheet(fromPop = false) {
  if (!sheetState) return;
  const st = sheetState;
  sheetState = null;
  const s = sheet();
  s.classList.remove('open');
  $('#backdrop').classList.remove('open');
  document.body.classList.remove('sheet-open');
  setTimeout(() => { if (!sheetState) { s.hidden = true; $('#backdrop').hidden = true; $('#sheetBody').innerHTML = ''; } }, 220);
  if (st.onClose) { try { st.onClose('closed'); } catch (e) { console.error(e); } }
  if (!fromPop && history.state && history.state.gt === 'sheet') history.back();
}
export const sheetIsOpen = () => !!sheetState;

window.addEventListener('popstate', () => {
  if ($('#viewer') && !$('#viewer').hidden) { closeViewer(true); return; }
  if (!$('#dialog').hidden) { dialogCancel(); return; }
  if (sheetState) closeSheet(true);
});

/* ---------------- Diálogos ---------------- */
let dlgResolve = null;
function dialogCancel() { if (dlgResolve) { const r = dlgResolve; dlgResolve = null; $('#dialog').hidden = true; r(null); } }

/**
 * Diálogo genérico. buttons: [{label, value, kind:'primary'|'danger'|''}]
 * fields: [{k, label, type:'text'|'number'|'select'|'textarea', value, options}]
 */
export function dialog({ title, text = '', html = '', buttons = [{ label: 'OK', value: true, kind: 'primary' }], fields = [], cancel = 'Cancelar' }) {
  return new Promise((resolve) => {
    if (dlgResolve) dialogCancel();
    dlgResolve = resolve;
    const d = $('#dialog');
    const fieldHtml = fields.map((f) => {
      const id = 'dlg_' + f.k;
      if (f.type === 'select') return `<label class="fld"><span>${esc(f.label)}</span><select id="${id}">${f.options.map((o) => `<option value="${esc(o.value)}"${o.value === f.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
      if (f.type === 'textarea') return `<label class="fld"><span>${esc(f.label)}</span><textarea id="${id}" rows="3">${esc(f.value || '')}</textarea></label>`;
      return `<label class="fld"><span>${esc(f.label)}</span><input id="${id}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ''} ${f.type === 'number' ? 'inputmode="decimal" step="any"' : ''} autocomplete="off"></label>`;
    }).join('');
    d.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true">
      <h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ''}${html}${fieldHtml}
      <div class="dlg-btns">${cancel ? `<button class="btn ghost" data-v="__cancel">${esc(cancel)}</button>` : ''}${buttons.map((b, i) => `<button class="btn ${b.kind || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
    d.hidden = false;
    const first = d.querySelector('input,select,textarea');
    if (first) setTimeout(() => { first.focus(); first.select && first.select(); }, 60);
    const collect = () => Object.fromEntries(fields.map((f) => [f.k, d.querySelector('#dlg_' + f.k).value]));
    d.onclick = (e) => {
      const btn = e.target.closest('button');
      if (e.target === d) { dialogCancel(); return; }
      if (!btn) return;
      if (btn.dataset.v === '__cancel') { dialogCancel(); return; }
      const b = buttons[+btn.dataset.i];
      const vals = fields.length ? collect() : null;
      dlgResolve = null; d.hidden = true;
      resolve(fields.length ? { value: b.value, ...vals } : b.value);
    };
    d.onkeydown = (e) => {
      if (e.key === 'Escape') dialogCancel();
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); d.querySelector('.dlg-btns .btn:last-child').click(); }
    };
  });
}
export const confirmDlg = (title, text, okLabel = 'Confirmar', danger = false) =>
  dialog({ title, text, buttons: [{ label: okLabel, value: true, kind: danger ? 'danger' : 'primary' }] }).then((v) => v === true);
export const alertDlg = (title, text) => dialog({ title, text, buttons: [{ label: 'OK', value: true, kind: 'primary' }], cancel: '' });
export async function promptDlg(title, label, value = '', type = 'text') {
  const r = await dialog({ title, fields: [{ k: 'v', label, value, type }], buttons: [{ label: 'OK', value: true, kind: 'primary' }] });
  return r ? r.v : null;
}
/** Lista de escolhas (action sheet simples) */
export function choose(title, options, text = '') {
  return dialog({ title, text, buttons: options.map((o) => ({ label: o.label, value: o.value, kind: o.kind || '' })) });
}

/* ---------------- Aviso rápido ---------------- */
let toastT = null;
export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.classList.remove('show'); setTimeout(() => (t.hidden = true), 250); }, ms);
}

/* ---------------- Progresso ---------------- */
export function progress(title) {
  const p = $('#progress');
  const ctl = new AbortController();
  p.innerHTML = `<div class="prog"><h3>${esc(title)}</h3><div class="bar"><span></span></div><p class="msg">Iniciando…</p><button class="btn ghost">Cancelar</button></div>`;
  p.hidden = false;
  p.querySelector('button').onclick = () => ctl.abort();
  return {
    signal: ctl.signal,
    set(frac, msg) {
      p.querySelector('.bar span').style.width = Math.max(0, Math.min(100, frac * 100)).toFixed(1) + '%';
      if (msg != null) p.querySelector('.msg').textContent = msg;
    },
    close() { p.hidden = true; p.innerHTML = ''; },
  };
}

/* ---------------- Visualizador de fotos ---------------- */
let viewerClose = null;
export function openViewer(url, caption, actions = []) {
  const v = $('#viewer');
  v.innerHTML = `<img alt="" src="${url}"><div class="vbar"><span>${esc(caption || '')}</span>${actions.map((a, i) => `<button class="btn ${a.kind || 'ghost'}" data-i="${i}">${esc(a.label)}</button>`).join('')}<button class="iconbtn" data-close aria-label="Fechar">${ICON.close}</button></div>`;
  v.hidden = false;
  history.pushState({ gt: 'viewer' }, '');
  viewerClose = () => { v.hidden = true; v.innerHTML = ''; viewerClose = null; };
  v.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-close')) { closeViewer(); return; }
    const a = actions[+b.dataset.i];
    if (a && (await a.run()) !== false) closeViewer();
  };
}
export function closeViewer(fromPop = false) {
  if (viewerClose) viewerClose();
  if (!fromPop && history.state && history.state.gt === 'viewer') history.back();
}

/* ---------------- Campos de formulário ---------------- */
export function chips(name, options, value, { multi = false } = {}) {
  const vals = multi ? (Array.isArray(value) ? value : []) : [value];
  return `<div class="chips" data-chips="${esc(name)}" ${multi ? 'data-multi' : ''} role="${multi ? 'group' : 'radiogroup'}">${options
    .map((o) => {
      const v = typeof o === 'string' ? o : o.v, l = typeof o === 'string' ? o : o.l;
      return `<button type="button" class="chip${vals.includes(v) ? ' on' : ''}" data-v="${esc(v)}" aria-pressed="${vals.includes(v)}">${esc(l)}</button>`;
    })
    .join('')}</div>`;
}
export function bindChips(root, onChange) {
  root.querySelectorAll('[data-chips]').forEach((g) => {
    g.addEventListener('click', (e) => {
      const b = e.target.closest('.chip');
      if (!b) return;
      if (g.hasAttribute('data-multi')) { b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on')); }
      else {
        const was = b.classList.contains('on');
        g.querySelectorAll('.chip').forEach((c) => { c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); });
        if (!was) { b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); }
      }
      onChange && onChange(g.dataset.chips, chipValue(g));
    });
  });
}
export function chipValue(g) {
  const on = [...g.querySelectorAll('.chip.on')].map((c) => c.dataset.v);
  return g.hasAttribute('data-multi') ? on : on[0] || '';
}
