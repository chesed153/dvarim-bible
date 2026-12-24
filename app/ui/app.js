'use strict';
/* 드바림 성경 — 화면 전체. 데이터는 q(sql, params)로만 읽고 쓴다(성경 데이터: 기본 DB, 내 기록: u.*). */
const TAURI = window.__TAURI__ && window.__TAURI__.core;
async function q(sql, params = []) {
  if (TAURI) return TAURI.invoke('q', { sql, params });
  const r = await fetch('/q', { method: 'POST', body: JSON.stringify({ sql, params }) });
  const j = await r.json(); if (j.error) throw new Error(j.error); return j.rows;
}
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/* ---------- 기기 알아보기: 터치 화면·운영체제·화면 배치 (마우스 PC는 아무 표시도 달리지 않아 예전 그대로) ---------- */
const QS = new URLSearchParams(location.search), ROOT = document.documentElement;
const TOUCH = QS.has('touch') ? QS.get('touch') !== '0'   // ?touch=1 은 브라우저 시험용
  : matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints > 0 || matchMedia('(hover: none)').matches);
if (TOUCH) ROOT.dataset.touch = '';
let OS = QS.get('os') || (/Android/i.test(navigator.userAgent) ? 'android' : /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'ios' : TAURI ? 'windows' : 'web');   // Tauri에서는 prep이 알려 준 값으로 바뀐다
const setOS = os => { if (os) OS = os; ROOT.dataset.os = OS; };
const ANDROID = () => OS === 'android';
const MOBILE = () => OS === 'android' || OS === 'ios';   // 휴대폰·탭 앱(아이폰·아이패드 포함)
const MAC = () => OS === 'macos';
setOS();
const KS = s => TOUCH ? '' : MAC() ? s.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥') : s;   // 단축키 안내는 터치 화면에서 감춘다. 맥은 Ctrl 대신 ⌘
/* 화면 배치: phone 휴대폰(폭 768 미만, 또는 짧은 변이 600 미만인 터치 기기 — 가로로 눕혀도), tabp 탭 세로(1100 이하 터치), 그 밖은 PC 배치 */
function layout() {
  const lay = innerWidth < 768 || (TOUCH && Math.min(screen.width, screen.height) < 600) ? 'phone' : TOUCH && innerWidth <= 1100 ? 'tabp' : '';
  if ((ROOT.dataset.lay || '') === lay) return false;
  if (lay) ROOT.dataset.lay = lay; else delete ROOT.dataset.lay;
  return true;
}
layout();
/* 손가락으로 누른 것인가: 터치 뒤에 따라오는 흉내 마우스 사건(mouseover·mousedown)을 가려낸다 */
let LT = 0;
document.addEventListener('touchstart', () => { LT = Date.now(); }, { capture: true, passive: true });
const byTouch = () => Date.now() - LT < 1000;
/* 안드로이드 "뒤로" 단추: 겹쳐 뜨는 것(겹침 창·풀이 판·다른 화면)을 열 때 history에 한 칸 쌓고, 뒤로 오면 닫는다.
   단추로 닫았을 때는 쌓은 칸을 한꺼번에 걷어 낸다(history.back을 잇달아 부르면 한 칸만 물러나서). */
const LY = []; let LYB = 0, LYSKIP = 0;
const histOn = () => TOUCH || ANDROID();
function lyOpen(k, close) { if (!histOn() || LY.some(x => x.k === k)) return; LY.push({ k, close }); history.pushState({ dv: LY.length }, ''); }
function lyClosed(k) {
  const i = LY.findIndex(x => x.k === k); if (i < 0) return; LY.splice(i, 1);
  if (LYB++) return;
  setTimeout(() => { const n = LYB; LYB = 0; LYSKIP++; history.go(-n); }, 0);
}
window.addEventListener('popstate', () => { if (LYSKIP) { LYSKIP--; return; } const x = LY.pop(); if (x) x.close(); });
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const now = () => new Date().toISOString();
const day = iso => { const d = new Date(iso); return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`; };

const S = { view: 'read', b: 43, c: 1, v: 1, base: 0, cmp: [], study: false, sel: null, open: new Set(), cur: 0,
  tab: 'word', lexLang: 'ko', comm: 0, fs: 18.5, theme: 'system', sw: 500, lh: 1.95, os: 1, search: { text: '', vid: 0, range: 'all' },
  split: ROOT.dataset.lay !== 'phone' && !ANDROID(), splitW: {}, splitSide: false, splitSync: true, splitTint: {}, tapOpen: false, rng: null, anc: 0, pick: false, copyRef: true, xrefShow: true, quick: true, quickKeys: ['ctrl+13'], quickCustom: '', quickFmt: fmtFix(), pres: null, updAuto: true, updSkip: '', font: 'batang', cmpTag: true, vline: true, vjOn: false };
S.grandMode = 'scroll';   // 그랜드 주석 보기: scroll 이어서 보기(기본) | page 한 쪽씩 넘기기
/* 본문 글꼴: 앱에 든 글꼴과 기기 글꼴 가운데 고른다(영어 대조 본문과 원어는 제 글꼴 그대로) */
const FONTS = { batang: ['명조', ''], gothic: ['고딕', '"Wanted Sans Variable","Malgun Gothic","Apple SD Gothic Neo",sans-serif'], pretendard: ['프리텐다드', '"Pretendard Variable","Malgun Gothic","Apple SD Gothic Neo",sans-serif'], system: ['기기 글꼴', 'system-ui,sans-serif'] };
const T = { books: [], bk: {}, versions: [], ver: {}, alias: {}, rev: {} };
let CH = null;   // 지금 화면에 올린 장의 데이터

/* ---------- 시작 ---------- */
async function init() {
  for (const s of [
    'CREATE TABLE IF NOT EXISTS u.settings(k TEXT PRIMARY KEY, v TEXT)',
    'CREATE TABLE IF NOT EXISTS u.bookmarks(id INTEGER PRIMARY KEY, b INTEGER, c INTEGER, v INTEGER, at TEXT, UNIQUE(b,c,v))',
    'CREATE TABLE IF NOT EXISTS u.highlights(b INTEGER, c INTEGER, v INTEGER, PRIMARY KEY(b,c,v))',
    'CREATE TABLE IF NOT EXISTS u.readlog(b INTEGER, c INTEGER, at TEXT, PRIMARY KEY(b,c))',
    'CREATE TABLE IF NOT EXISTS u.notes(id INTEGER PRIMARY KEY, b INTEGER, c INTEGER, v INTEGER, title TEXT, body TEXT, at TEXT, up TEXT)',
    'CREATE TABLE IF NOT EXISTS u.history(q TEXT PRIMARY KEY, at TEXT)'
  ]) await q(s);
  try { await q('ALTER TABLE u.readlog ADD COLUMN n INTEGER NOT NULL DEFAULT 1'); } catch (e) { /* 이미 있음 */ }
  try { await q('ALTER TABLE u.notes ADD COLUMN tags TEXT'); } catch (e) { /* 이미 있음 */ }   // 태그: 쉼표로 이은 글
  try { T.bn = bnParse(await (await fetch('booknames.tsv')).text()); } catch (e) { T.bn = {}; }   // 다른 언어 책 이름(몽골어 등)
  T.books = (await q('select b,name,abbr,en,section,chapters from books order by b')).map(([b, name, abbr, en, section, chapters]) => ({ b, name, abbr, en, section, chapters }));
  T.books.forEach(x => T.bk[x.b] = x);
  T.versions = (await q('select vid,name,lang,kind from versions order by ord,name')).map(([vid, name, lang, kind]) => ({ vid, name, lang, kind }));
  T.versions.forEach(x => T.ver[x.vid] = x);
  T.versions.forEach(x => { if (x.kind === 'text') { const t = T.versions.find(y => y.kind === 'tagged' && y.name === x.name + ' (원어 번호)'); if (t) x.tagged = t.vid; } });
  for (const [code, canon] of await q('select code,canon from alias')) { T.alias[code] = canon; (T.rev[canon] = T.rev[canon] || []).push(code); }
  const texts = T.versions.filter(x => x.kind === 'text');
  S.base = (texts.find(x => x.name === '개역한글') || texts[0]).vid;
  S.cmp = [texts.find(x => x.name === 'KJV' || x.name === 'KJV1769'), texts.find(x => x.lang === 'orig')].filter(Boolean).map(x => x.vid);
  S.comm = (T.versions.find(x => x.kind === 'commentary') || {}).vid || 0;
  for (const [k, v] of await q('select k,v from u.settings')) {
    try { const x = JSON.parse(v);
      if (k === 'updAuto') S.updAuto = !!x; if (k === 'updSkip') S.updSkip = String(x || '');
      if (k === 'ref') [S.b, S.c, S.v] = x;
      if (k === 'base' && T.ver[x]) S.base = x;
      if (k === 'cmp') S.cmp = x.filter(i => T.ver[i]);
      if (k === 'font' && FONTS[x]) S.font = x; if (k === 'cmpTag') S.cmpTag = !!x; if (k === 'vline') S.vline = !!x; if (k === 'vjOn') S.vjOn = !!x;
      if (k === 'fs') S.fs = x; if (k === 'theme') S.theme = x; if (k === 'sw') S.sw = x; if (k === 'lh') S.lh = x; if (k === 'os') S.os = x; if (k === 'lexLang') S.lexLang = x; if (k === 'sideW') S.sideW = x; if (k === 'grandW') S.grandW = x; if (k === 'study' && ROOT.dataset.lay !== 'phone') S.study = x;
      if (k === 'split2' && ROOT.dataset.lay !== 'phone') S.split = !!x;   /* 휴대폰은 언제나 [함께 읽기]로 연다(1.3.9, 에이레 결정). 안드로이드 탭은 처음만 [함께 읽기], 그 뒤로는 쓰던 방식. 1.3.8에서 첫 화면이 바뀌어 전의 split 값은 쓰지 않는다. 고른 뒤에는 그대로 기억 */ if (k === 'splitSide') S.splitSide = !!x; if (k === 'splitSync') S.splitSync = !!x; if (k === 'splitW' && x && typeof x === 'object') S.splitW = x; if (k === 'splitTint' && x && typeof x === 'object') S.splitTint = x; if (k === 'copyRef') S.copyRef = !!x; if (k === 'tapOpen') S.tapOpen = !!x; if (k === 'planTab') PLN.tab = x === 'sched' ? 'sched' : 'chart'; if (k === 'planStart' && /^\d{4}-\d\d-\d\d$/.test(x)) PLN.start = x; if (k === 'planKind') PLN.kind = x === 'two' ? 'two' : 'book'; if (k === 'planStart2' && /^\d{4}-\d\d-\d\d$/.test(x)) PLN.start2 = x; if (k === 'xrefShow') S.xrefShow = !!x; if (k === 'quick') S.quick = !!x; if (k === 'quickKeys' && Array.isArray(x)) S.quickKeys = qkClean(x); if (k === 'quickCustom' && typeof x === 'string') S.quickCustom = qkOk(x) ? x : ''; if (k === 'quickFmt') S.quickFmt = fmtFix(x); if (k === 'pres') S.pres = x;
      if (k === 'grandMode') S.grandMode = x === 'page' ? 'page' : 'scroll';
      if (k === 'sideFold') S.sideFold = !!x;   // 오른쪽 칸 접기(분할 보기 밖)
    } catch (e) {}
  }
  S.pres = presFix(S.pres);
  try { T.grand = (await q('select count(*) from g.pages'))[0][0] > 0; } catch (e) { T.grand = false; }
  try { await q('select 1 from xref limit 1'); T.xref = true; } catch (e) { T.xref = false; }   // 관주 표는 있을 때만 쓴다
  S.search.vid = S.base;
  applyLook();
  HIST.list = [[S.b, S.c, S.v]]; HIST.i = 0;
  show('read');
}
/* 글자와 화면 모양을 지금 설정대로 입힌다 */
const DARKMQ = window.matchMedia('(prefers-color-scheme: dark)');
function applyLook() {
  const r = document.documentElement;
  r.style.setProperty('--fs', S.fs + 'px'); r.style.setProperty('--sw', S.sw); r.style.setProperty('--lh', S.lh); r.style.setProperty('--os', S.os);
  FONTS[S.font][1] ? r.style.setProperty('--scripture', FONTS[S.font][1]) : r.style.removeProperty('--scripture');
  r.toggleAttribute('data-novline', !S.vline); r.toggleAttribute('data-vjon', !!S.vjOn);
  r.dataset.theme = S.theme === 'system' ? (DARKMQ.matches ? 'dark' : 'light') : S.theme;
  applySide();
}
DARKMQ.addEventListener('change', applyLook);
/* 오른쪽 칸(낱말 풀이·주석) 너비: 왼쪽 가장자리를 끌어서 조절하고, 두 번 누르면 처음 크기로 돌아간다. */
function applySide() {
  const a = $('.app');
  S.sideW ? a.style.setProperty('--sidew', S.sideW + 'px') : a.style.removeProperty('--sidew');
  S.grandW ? a.style.setProperty('--gw', S.grandW + 'px') : a.style.removeProperty('--gw');
}
function initGrip() {
  const g = $('#grip'), app = $('.app'); let on = false;
  const key = () => app.classList.contains('grand') ? 'grandW' : 'sideW';
  const set = w => { S[key()] = Math.round(Math.max(300, Math.min(innerWidth - 456, w))); applySide(); };
  const done = () => { save(key(), S[key()] || null); if (app.classList.contains('grand') && $('#gwrap .gpg')) drawGrand(true); };
  const unwide = () => { if (app.classList.contains('gwide')) { G.wide = false; app.classList.remove('gwide'); } };
  g.addEventListener('pointerdown', e => { if (e.button) return; on = true; g.setPointerCapture(e.pointerId); document.body.classList.add('resizing'); unwide(); e.preventDefault(); });
  g.addEventListener('pointermove', e => { if (on) set(innerWidth - e.clientX); });
  const end = () => { if (!on) return; on = false; document.body.classList.remove('resizing'); done(); };
  g.addEventListener('pointerup', end); g.addEventListener('pointercancel', end);
  g.addEventListener('dblclick', () => { S[key()] = null; applySide(); done(); });
  g.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); e.stopPropagation(); unwide();
    set($('#side').getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 24 : -24)); done();
  });
}
const save = (k, v) => q('insert into u.settings(k,v) values(?,?) on conflict(k) do update set v=excluded.v', [k, JSON.stringify(v)]);
const canon = c => T.alias[c] || c;
const refStr = (b, c, v) => `${T.bk[b].abbr} ${c}${v ? ':' + v : ''}`;
/* ---------- 움직임 (시트러스 가안 1~11번, 2026-12-12). 모양은 motion.css, 여기는 붙였다 떼는 도우미 ---------- */
const RMO = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/* 한 번만 움직이기: 클래스를 붙였다가 ms 뒤 뗀다(같은 것을 잇달아 눌러도 처음부터 다시) */
function anim(el, cls, ms = 600) {
  if (!el || RMO()) return;
  el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  clearTimeout(el['_m' + cls]); el['_m' + cls] = setTimeout(() => el.classList.remove(cls), ms);
}
const arrive = el => anim(el, 'm-arrive', 560);
/* 북마크·형광펜이 켜진 순간 그 단추가 톡 튄다(꺼질 때는 가만히) */
const popOn = (v, act) => { const b = $(`#v${v} [data-act="${act}"]`); if (b && b.getAttribute('aria-pressed') === 'true') anim(b, 'm-pop', 450); };   // 3. 새 내용이 아래에서 올라오며 또렷해진다
const TYPING = '<span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>';   // 2. 작업 중 점
const SMARK_OK = '<span class="smark is-ok is-fresh" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>';   // 11. 그려지는 체크
const SMARK_RUN = `<span class="smark is-run" aria-hidden="true"><svg viewBox="0 0 24 24">${[0, 45, 90, 135, 180, 225, 270, 315].map((a, i) => `<path d="M12 3.5v3.2" transform="rotate(${a} 12 12)" opacity="${(1 - i * .11).toFixed(2)}"/>`).join('')}</svg></span>`;
/* 기다리는 단추: 글자를 투명하게 두어 너비는 그대로, 그 자리에 점 세 개 */
function busy(btn, on) { if (!btn) return; btn.classList.toggle('is-busy', !!on); if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy'); }
/* 10. 굴러 올라가는 한 줄: el 안의 글이 old 에서 지금 글로 바뀐 순간 */
function rollLine(el, oldHtml) {
  if (!el || !oldHtml || RMO() || el.innerHTML === oldHtml) return;
  $$('.roll-out', el.parentElement).forEach(x => x.remove());
  const o = document.createElement('span'); o.className = 'roll-out'; o.setAttribute('aria-hidden', 'true'); o.innerHTML = oldHtml;
  (el.classList.contains('wt') ? el : el.parentElement).appendChild(o);
  anim(el, 'roll-in', 450); setTimeout(() => o.remove(), 450);
}

/* 7. 쌓이는 알림: 세 개까지 겹쳐 쌓이고, 마우스를 올리거나 누르거나 초점을 주면 펼쳐진다.
   kind: ok 체크, fail 빨간 표시, info 표시 없음(주지 않으면 글에서 알아본다) */
const TST = { list: [], open: false };
function toastKind(msg) {
  if (/못했|않았/.test(msg)) return 'fail';
  if (/주세요|없습니다|알아보지|누르면|다시 알리지|같은 역본|하나 이상|정했습니다/.test(msg)) return 'info';
  return 'ok';
}
function toastLay() {
  const box = $('#toast'); let y = 0;
  TST.list.forEach((t, i) => { t.style.setProperty('--i', Math.min(i, 3)); t.style.setProperty('--y', y + 'px'); y += t.offsetHeight + 8; });
  box.classList.toggle('is-open', TST.open && TST.list.length > 1);
}
function toastGone(t) {
  const i = TST.list.indexOf(t); if (i < 0) return;
  TST.list.splice(i, 1); clearTimeout(t._t); t.classList.add('is-gone'); setTimeout(() => t.remove(), 360);
  if (!TST.list.length) TST.open = false;
  toastLay();
}
function toastTimer(t) { clearTimeout(t._t); t._t = setTimeout(() => { if (TST.open) return toastTimer(t); toastGone(t); }, 2400); }
function toast(msg, kind) {
  const box = $('#toast'); kind = kind || toastKind(msg);
  const t = document.createElement('div'); t.className = 'toast is-new' + (kind === 'fail' ? ' is-fail' : ''); t.tabIndex = -1;
  t.innerHTML = (kind === 'info' ? '' : `<svg class="toast-ic" viewBox="0 0 20 20" aria-hidden="true"><circle class="tr" cx="10" cy="10" r="8"/><circle class="pr" cx="10" cy="10" r="8"/>${kind === 'fail' ? '<path d="M7.3 7.3l5.4 5.4M12.7 7.3l-5.4 5.4"/>' : '<path d="M6.2 10.3l2.6 2.6 5-5.2"/>'}</svg>`) + `<span>${esc(msg)}</span>`;
  box.appendChild(t); TST.list.unshift(t);
  while (TST.list.length > 4) toastGone(TST.list[TST.list.length - 1]);
  toastLay(); toastTimer(t);
  void t.offsetWidth; t.classList.remove('is-new');   // 아래에서 올라오며 나타난다
}
(function toastWire() {
  const box = $('#toast'); if (!box) return;
  const set = on => { if (TST.open === on) return; TST.open = on; toastLay(); if (!on) TST.list.forEach(toastTimer); };
  box.addEventListener('mouseenter', () => set(true));
  box.addEventListener('mouseleave', () => { if (!box.contains(document.activeElement)) set(false); });
  box.addEventListener('focusin', () => set(true));
  box.addEventListener('focusout', () => setTimeout(() => { if (!box.contains(document.activeElement)) set(false); }, 0));
  box.addEventListener('click', e => { e.stopPropagation(); set(!TST.open); });   // 손가락: 눌러서 펼치고 접는다
})();

/* 5. 길게 눌러 확정하기: 1.4초 누르는 동안 단추 안이 왼쪽부터 차오르고, 다 차면 그 단추를 누른 것으로 친다.
   짧게 누르면 "길게 눌러 주세요"가 1.5초 보이고 단추가 살짝 흔들린다. 단추 html은 holdHtml()로 만든다 */
const HOLD_MS = 1400;
const holdHtml = (attr, label, soft = true) => `<button class="btn${soft ? ' soft' : ''} hold" ${attr}><span class="hold-fill"></span><span class="hold-text">${label}</span></button>`;
(function holdWire() {
  let H = null;
  const stop = (ok) => {
    if (!H) return; const { b, t0 } = H; clearTimeout(H.done); H = null; b.classList.remove('is-holding');
    if (ok) { b.dataset.held = '1'; b.style.setProperty('--p', 0); b.click(); return; }
    b.classList.add('is-release'); b.style.setProperty('--p', 0); setTimeout(() => b.classList.remove('is-release'), 320);
    if (Date.now() - t0 < 350) { b.classList.remove('is-hint'); void b.offsetWidth; b.classList.add('is-hint'); clearTimeout(b._h); b._h = setTimeout(() => b.classList.remove('is-hint'), 1500); }
  };
  const start = b => {
    if (H || b.disabled) return;
    b.classList.remove('is-release', 'is-hint');
    H = { b, t0: Date.now(), done: setTimeout(() => stop(true), HOLD_MS) };
    void b.offsetWidth; b.classList.add('is-holding'); b.style.setProperty('--p', 1);   // 차오르는 것은 motion.css 의 1.4초 전환
  };
  document.addEventListener('pointerdown', e => { const b = e.target.closest('.btn.hold'); if (!b || e.button) return; e.preventDefault(); b.setPointerCapture && b.setPointerCapture(e.pointerId); start(b); });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => stop(false));
  document.addEventListener('pointerleave', e => { if (H && e.target === H.b) stop(false); }, true);
  document.addEventListener('contextmenu', e => { if (e.target.closest('.btn.hold')) e.preventDefault(); });
  document.addEventListener('keydown', e => { const b = e.target.closest && e.target.closest('.btn.hold'); if (!b || (e.key !== 'Enter' && e.key !== ' ')) return; e.preventDefault(); if (!e.repeat) start(b); });
  document.addEventListener('keyup', e => { if (H && (e.key === 'Enter' || e.key === ' ')) stop(false); });
})();
/* 길게 눌러 확정된 누름인가(짧은 누름·자판의 Enter 한 번은 아니다) */
const held = b => { if (!b || !b.dataset.held) return false; delete b.dataset.held; return true; };

/* 6. 되돌릴 수 있는 삭제: 줄이 "되돌리기" 단추(고리가 4초 동안 줄어듦)와 결과 문구로 바뀌고, 4초 뒤에 실제로 지운다.
   다른 화면으로 가거나 프로그램을 닫으면 기다리지 않고 바로 지운다 */
const UNDO_MS = 4000, UNDO = new Map();
function undoable(row, text, run, after) {
  if (!row || UNDO.has(row)) return;
  const keep = { html: row.innerHTML, go: row.dataset.go };
  delete row.dataset.go; row.classList.add('is-undo');
  row.innerHTML = `<div class="undo-row" role="status"><button class="undo-btn" data-undo style="--undo-ms:${UNDO_MS}ms"><svg viewBox="0 0 24 24" aria-hidden="true"><circle class="ring" cx="12" cy="12" r="10"/><path d="M9.5 9 7 11.5 9.5 14"/><path d="M7.5 11.5H14a2.5 2.5 0 0 1 0 5h-1"/></svg>되돌리기</button><span class="undo-text">${esc(text)}</span></div>`;
  const job = { row, keep, run, after, t: setTimeout(() => undoFire(row), UNDO_MS) };
  UNDO.set(row, job);
}
async function undoFire(row, quiet) {
  const j = UNDO.get(row); if (!j) return; UNDO.delete(row); clearTimeout(j.t);
  try { await j.run(); } catch (e) { if (!quiet) toast('지우지 못했습니다'); }
  if (quiet || !row.isConnected) return;
  row.classList.add('is-gone-row'); setTimeout(() => { row.remove(); if (j.after) j.after(); }, 300);
}
function undoCancel(row) {
  const j = UNDO.get(row); if (!j) return; UNDO.delete(row); clearTimeout(j.t);
  row.innerHTML = j.keep.html; if (j.keep.go) row.dataset.go = j.keep.go; row.classList.remove('is-undo'); anim(row, 'm-arrive', 560);
}
const undoFlush = () => { for (const row of [...UNDO.keys()]) undoFire(row, true); };
document.addEventListener('visibilitychange', () => { if (document.hidden) undoFlush(); });
window.addEventListener('pagehide', undoFlush);

/* 1. 누르면 아이콘이 뜻에 맞게 한 번 움직인다(다시 그려지지 않는 단추만. 다시 그려지는 것은 그린 뒤에 붙인다) */
const MO = { nav: 0, where: '', ch: '', planIn: false };
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('button'); if (!b) return;
  if (b.matches('.rail [data-settings]')) return anim($('svg', b), 'm-spin', 750);
  if (b.matches('.rail button, .mlist button')) return anim($('svg', b), 'm-pop', 450);
  if (b.matches('[data-nav]')) { MO.nav = +b.dataset.nav; return; }   // 장이 바뀌어 머리 줄을 다시 그린 뒤에 움직인다
  if (b.matches('[data-back], [data-padd], [data-sheetsize], [data-gp]')) return anim($('svg', b), b.dataset.gp ? (+b.dataset.gp < 0 ? 'm-go-l' : 'm-go-r') : 'm-pop', 480);
}, true);

/* ---------- 화면 전환 ---------- */
async function show(view) {
  undoFlush(); MO.planIn = view === 'plan';   // 되돌리기를 기다리던 삭제는 화면을 떠날 때 바로 한다
  const back = S.view === 'read' && view !== 'read' && !S.split ? { k: S.b + ':' + S.c, y: $('#scroll').scrollTop } : show.back;   // 읽던 자리: 다른 화면에 다녀와도 그대로
  S.view = view; bmHide(); $('#bmtab').hidden = view !== 'read'; if (view !== 'read') $('#vjtab').hidden = true;
  $$('.rail button').forEach(b => b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (view === 'plan' || view === 'notes' || view === 'present') $('[data-more]').setAttribute('aria-current', 'page');   // 휴대폰 아래 막대: 더보기 안에 든 화면
  if (view === 'read') lyClosed('view'); else lyOpen('view', () => show('read'));   // 뒤로 단추로 성경 화면에 돌아온다
  sheetSet(0);
  $('.app').classList.toggle('noside', view !== 'read' && view !== 'dict'); $('.app').classList.remove('grand', 'fold'); $('#scroll').classList.remove('splitv');
  foldApply();
  $('#scroll').scrollTop = 0;
  await ({ read: viewRead, dict: viewDict, search: viewSearch, marks: viewMarks, plan: viewPlan, notes: viewNotes, present: viewPresent })[view]();
  show.back = view === 'read' ? null : back;
  if (view === 'read' && back && back.k === S.b + ':' + S.c && !S.split) $('#scroll').scrollTop = back.y;
}
/* 지나온 자리: 직전에 보던 장절로 돌아가고 다시 앞으로 간다 */
const seenV = () => S.view === 'read' && S.split && $('#verses .pb') ? splitSeen() : S.cur;   // 분할 보기는 넘겨 보던 절
const HIST = { list: [], i: -1 };
function histPush(b, c, v) {
  const cur = HIST.list[HIST.i];
  if (cur) { if (cur[0] === S.b && cur[1] === S.c) cur[2] = seenV() || cur[2]; if (cur[0] === b && cur[1] === c && cur[2] === v) return; }
  HIST.list.length = HIST.i + 1; HIST.list.push([b, c, v]);
  if (HIST.list.length > 200) HIST.list.shift();
  HIST.i = HIST.list.length - 1;
}
function histMove(d) {
  const cur = HIST.list[HIST.i]; if (cur && cur[0] === S.b && cur[1] === S.c) cur[2] = seenV() || cur[2];
  const to = HIST.list[HIST.i + d];
  if (!to) return toast(d < 0 ? '더 돌아갈 자리가 없습니다' : '더 앞으로 갈 자리가 없습니다');
  HIST.i += d; go(to[0], to[1], to[2], false, true);
}
async function go(b, c, v = 1, keepView, fromHist) {
  if (!T.bk[b]) return;
  xpHide(); bmHide();
  c = Math.max(1, Math.min(c, T.bk[b].chapters));
  if (!fromHist) histPush(b, c, v);
  S.b = b; S.c = c; S.v = v; S.cur = v; S.rng = null; S.anc = v; S.pick = false; S.open.clear(); S.sel = null;
  save('ref', [b, c, v]);
  if (S.view !== 'read' && !keepView) { await show('read'); } else await viewRead();
  if (S.split && S.view === 'read') return splitTo(v);
  const el = $('#v' + v); if (el) el.scrollIntoView({ block: v > 1 ? 'center' : 'start' });
  if (v <= 1) $('#scroll').scrollTop = 0;
}

/* ---------- 성경 읽기 ---------- */
const scriptOf = (ver, b) => ver.lang !== 'orig' ? '' : /Vulg/i.test(ver.name) ? '' : /^LXX/i.test(ver.name) ? 'g' : (b < 40 ? 'h' : 'g');
/* 원문 줄: 원전분해의 낱말 순서와 맞춰 낱말마다 원어 번호를 붙인다. 글자가 정확히 같은 낱말만 잇는다. */
const bare = x => x.normalize('NFD').replace(/[^\u05d0-\u05ea\u0370-\u03ff]/g, '').toLowerCase().replace(/ς/g, 'σ');
function origHtml(t, ws) {
  if (!ws || !ws.length) return esc(t);
  let j = 0, out = '';
  for (const tok of t.split(/(\s+|(?<=\u05be))/)) {
    const n = tok ? bare(tok) : '';
    if (!n) { out += esc(tok || ''); continue; }
    let k = -1; for (let d = 0; d < 4 && j + d < ws.length; d++) if (bare(ws[j + d].form) === n) { k = j + d; break; }
    if (k < 0) { out += esc(tok); continue; }
    j = k + 1; out += `<span class="w" data-c="${canon(ws[k].code)}">${esc(tok)}</span>`;
  }
  return out;
}
/* 원어 번호가 없는 한글 역본: 같은 절의 번호 달린 역본에 똑같은 어절이 있고 그 번호가 하나뿐일 때만 잇는다. */
function borrowHtml(t, tagged) {
  if (!tagged) return esc(t);
  const map = {}, key = x => x.replace(/[^가-힣]/g, '');
  for (const { text, codes } of chunks(tagged, CH.b)) {
    const w = key(text.trim());
    if (!codes.length || w.length < 2) continue;
    map[w] = w in map && map[w] !== codes[0] ? null : codes[0];
  }
  return t.split(/(\s+)/).map(tok => { const c = map[key(tok)]; return c ? `<span class="w" data-c="${c}">${esc(tok)}</span>` : esc(tok); }).join('');
}
/* 원어 번호가 달린 본문을 [글, 번호들] 토막으로 나눈다. 글자는 한 자도 버리지 않는다.
   번호 꼴: <WG3056> <WH430> <WG1160b>(글자가 붙은 번호) <376>(언어 표시가 빠진 번호). 그 밖의 꺾쇠 표시는 지운다. */
function chunks(t, b) {
  const out = []; let text = '', codes = [], tagged = false;
  const flush = () => { if (text || codes.length) out.push({ text, codes }); text = ''; codes = []; tagged = false; };
  for (const p of t.split(/(<[^<>]*>)/)) {
    if (!p) continue;
    if (p[0] === '<' && p[p.length - 1] === '>') {
      const m = p.match(/^<W?([HG])?0*(\d+[a-z]?)(?![\d])/);
      if (m && m[2] !== '' && !/^0*$/.test(m[2])) { codes.push(canon((m[1] || (b < 40 ? 'H' : 'G')) + m[2])); tagged = true; }
      continue;
    }
    if (tagged) flush();
    text += p;
  }
  flush();
  return out;
}
/* 본문 다듬기: 원본 파일에 섞여 있는 조판 표시(<J>, <t>, <pb/>, <FONT …> 따위)와 깨진 제어 문자만 걷어 낸다. 본문 글자는 건드리지 않는다. */
const CTRL = { '\u0085': '…', '\u0091': '‘', '\u0092': '’', '\u0093': '“', '\u0094': '”', '\u0096': '–', '\u0097': '—' };
function tidy(t, html) {
  if (!t) return '';
  t = t.replace(/\s>\s*$/, '').replace(/(^|\s)>From\b/g, '$1From');
  let out = ''; const open = [];
  for (const p of t.split(/(<[^<>]*>)/)) {
    if (!p) continue;
    if (p[0] === '<' && p[p.length - 1] === '>') {
      if (/^<\/?[A-Za-z%][^<>]*>$|^<\/>$/.test(p)) {
        const n = (p.match(/^<\/?([A-Za-z-]*)/) || [])[1] || '', close = p[1] === '/' || n === 'Fi' || n === 'Fo';
        if (/^(pb|br|CM|div|end-paragraph|t|p)$/.test(n)) { out += ' '; continue; }
        if (!html) continue;
        if (close) { if (open.length && /^(e|FO|FONT|SUP)$/i.test(n)) out += open.pop(); continue; }
        if (/^SUP$/i.test(n)) { out += '<sup>'; open.push('</sup>'); }
        else if (/^(FO|FONT)$/i.test(n) || (n === 'e' && !out.trim())) { out += '<span class="hd">'; open.push('</span>'); }
        else if (/^e$/i.test(n)) open.push('');
        continue;
      }
      out += html ? `<span class="hd">${esc(p)}</span>` : p; continue;
    }
    const x = p.replace(/­/g, '').replace(/[\t\n\r]/g, ' ').replace(/[\u0085\u0091-\u0097]/g, c => CTRL[c] || '');
    out += html ? esc(x) : x;
  }
  while (open.length) out += open.pop();
  return out.replace(/ {2,}/g, ' ').replace(/(<span class="hd">) /g, '$1').replace(/ (<span class="hd">)$/, '$1').trim();
}
/* 원어 번호판을 일반판 글자에 맞춰 잇는다. 화면에 나오는 글자는 언제나 일반판 그대로이고(번호판은 띄어쓰기·맞춤법·문장 부호가 다르고 빠진 말도 있다),
   번호판에서는 "어느 글자가 어느 원어 번호인가"만 빌려 온다. */
function lcsMap(A, P) {
  const n = A.length, m = P.length, map = new Int32Array(m).fill(-1);
  let s = 0; while (s < n && s < m && A[s] === P[s]) { map[s] = s; s++; }
  let e = 0; while (e < n - s && e < m - s && A[n - 1 - e] === P[m - 1 - e]) { map[m - 1 - e] = n - 1 - e; e++; }
  const a = n - s - e, b = m - s - e;
  if (!a || !b) return map;
  const w = b + 1, d = new Uint16Array((a + 1) * w);
  for (let i = a - 1; i >= 0; i--) for (let j = b - 1; j >= 0; j--)
    d[i * w + j] = A[s + i] === P[s + j] ? d[(i + 1) * w + j + 1] + 1 : Math.max(d[(i + 1) * w + j], d[i * w + j + 1]);
  for (let i = 0, j = 0; i < a && j < b;) {
    if (A[s + i] === P[s + j]) { map[s + j] = s + i; i++; j++; }
    else if (d[(i + 1) * w + j] >= d[i * w + j + 1]) i++; else j++;
  }
  return map;
}
function alignHtml(plain, tagged, b = CH.b) {
  const P = tidy(plain);
  if (!tagged || !P) return esc(P);
  const cs = chunks(tagged, b), A = [], own = [], notes = {};
  cs.forEach((ch, i) => {
    const txt = ch.text.replace(/\(\*([^)]*)\)/g, (_, n) => { notes[i] = n; return ''; });
    for (const x of txt) if (!/\s/.test(x)) { A.push(x.toLowerCase()); own.push(ch.codes.length ? i : -1); }
  });
  const pos = [], Pc = [];
  for (let i = 0; i < P.length; i++) if (!/\s/.test(P[i])) { pos.push(i); Pc.push(P[i].toLowerCase()); }
  const map = lcsMap(A, Pc);
  let hit = 0; for (const x of map) if (x >= 0) hit++;
  if (hit < Pc.length * 0.5) return esc(P);
  const owner = new Array(P.length).fill(null);          // null: 빈칸, -1: 번호 없음, 그 밖: 번호판 토막 번호
  const punct = /[\p{P}\p{S}]/u;
  for (let k = 0; k < Pc.length; k++) owner[pos[k]] = map[k] >= 0 ? own[map[k]] : -2;
  for (let k = 0; k < Pc.length; k++) if (owner[pos[k]] === -2)   // 번호판에 없는 글자: 같은 어절 안의 앞 글자를 따른다
    owner[pos[k]] = !punct.test(P[pos[k]]) && k && pos[k - 1] === pos[k] - 1 && owner[pos[k - 1]] >= 0 ? owner[pos[k - 1]] : -2;
  for (let k = Pc.length - 1; k >= 0; k--) if (owner[pos[k]] === -2)   // 어절 첫머리라면 뒤 글자를 따른다
    owner[pos[k]] = !punct.test(P[pos[k]]) && k + 1 < Pc.length && pos[k + 1] === pos[k] + 1 && owner[pos[k + 1]] >= 0 ? owner[pos[k + 1]] : -1;
  let out = '', buf = '', cur = -1;
  const flush = () => {
    if (buf) out += cur >= 0 ? `<span class="w" data-c="${cs[cur].codes[0]}"${notes[cur] ? ` title="원어 번호판의 표시: ${esc(notes[cur])}"` : ''}>${buf}</span>` : buf;
    buf = '';
  };
  for (let i = 0; i < P.length; i++) {
    const o = owner[i];
    if (o === null) {
      let j = i; while (j < P.length && owner[j] === null) j++;
      if (cur >= 0 && j < P.length && owner[j] === cur) buf += P[i]; else { flush(); cur = -1; out += P[i]; }
      continue;
    }
    if (o !== cur) { flush(); cur = o; }
    buf += esc(P[i]);
  }
  flush();
  return out;
}
function tagHtml(t, b = CH.b) {
  return chunks(t, b).map(({ text, codes }) => {
    let note = ''; text = text.replace(/\(\*([^)]*)\)/g, (_, n) => { note = n; return ''; });
    if (!codes.length) return esc(text);
    // "(*18절)"은 원어 번호판 편집자가 붙인 표시(이 낱말의 원어가 다른 절에 놓임)라 본문에서는 감추고 풍선말로만 보인다
    const lead = text.match(/^\s*/)[0], word = text.slice(lead.length);
    return word ? `${esc(lead)}<span class="w" data-c="${codes[0]}"${note ? ` title="원어 번호판의 표시: ${esc(note)}"` : ''}>${esc(word)}</span>` : esc(text);
  }).join('');
}
async function loadChapter() {
  const { b, c } = S, base = T.ver[S.base];
  const get = async vid => Object.fromEntries(await q('select v,t from verses where vid=? and b=? and c=? order by v', [vid, b, c]));
  const [plain, tagged, words, marks, hls, notes, read, xrs] = await Promise.all([
    get(S.base), base.tagged ? get(base.tagged) : {},
    q('select v,i,form,code,lemma,pron,morph,gloss from words where b=? and c=? order by v,i', [b, c]),
    q('select v from u.bookmarks where b=? and c=?', [b, c]), q('select v from u.highlights where b=? and c=?', [b, c]),
    q('select v,count(*),group_concat(tags) from u.notes where b=? and c=? group by v', [b, c]), q('select at,n from u.readlog where b=? and c=?', [b, c]),
    T.xref ? q('select v,tb,tc,tv,te from xref where b=? and c=? order by v,i', [b, c]).catch(() => []) : []]);
  const xr = {}; for (const [v, tb, tc, tv, te] of xrs) if (T.bk[tb]) (xr[v] = xr[v] || []).push([tb, tc, tv, te || 0]);
  const koT = T.versions.find(x => x.kind === 'tagged' && x.lang === 'ko');
  const koTag = base.tagged && T.ver[base.tagged].lang === 'ko' ? tagged : koT ? await get(koT.vid) : {};
  const cmp = [];
  for (const vid of S.cmp) { const ver = T.ver[vid]; if (!ver || vid === S.base) continue; cmp.push({ ver, plain: await get(vid), tagged: ver.tagged ? await get(ver.tagged) : {} }); }
  const ws = {}; for (const [v, i, form, code, lemma, pron, morph, gloss] of words) (ws[v] = ws[v] || []).push({ i, form, code, lemma, pron, morph, gloss });
  const vs = [...new Set([...Object.keys(plain), ...Object.keys(ws)].map(Number))].sort((x, y) => x - y);
  CH = { b, c, vs, plain, tagged, koTag, cmp, ws, marks: new Set(marks.map(x => x[0])), hls: new Set(hls.map(x => x[0])), notes: Object.fromEntries(notes), tags: Object.fromEntries(notes.map(([v, , t]) => [v, tagList(t)])), read: read[0] && read[0][0], readN: read[0] ? read[0][1] : 0, xr };
}
/* 기준 역본 한 절, 대조 역본 한 절의 본문 html (원어 번호가 있으면 낱말마다 잇는다) */
function baseHtml(v) {
  const pl = CH.plain[v] || '';
  return CH.tagged[v] ? (pl ? alignHtml(pl, CH.tagged[v]) : tagHtml(CH.tagged[v])) : T.ver[S.base].lang === 'ko' ? borrowHtml(tidy(pl), CH.koTag[v]) : tidy(pl, true);
}
function cmpHtml(x, v) {
  const sc = scriptOf(x.ver, CH.b), p = x.plain[v] || '';
  return x.tagged[v] ? (p ? alignHtml(p, x.tagged[v]) : tagHtml(x.tagged[v])) : sc && x.ver.lang === 'orig' && !/^LXX/i.test(x.ver.name) ? origHtml(tidy(p), CH.ws[v]) : x.ver.lang === 'ko' ? borrowHtml(tidy(p), CH.koTag[v]) : tidy(p, true);
}
/* 절 끝의 작은 표시: 연구기록 수첩, 관주 개수. 복사할 때는 빠진다(nc). 북마크 표는 절 번호 아래에 있다. */
const tagList = s => [...new Set(String(s || '').split(',').map(x => x.trim()).filter(Boolean))];
const IC_BM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v16l-5-3.5L7 20z"/></svg>', IC_MEMO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V13"/><path d="m17.2 4.3 2.5 2.5L12 14.5l-3 .5.5-3z"/></svg>';
function badgesHtml(v) {
  const n = S.xrefShow && CH.xr[v] ? CH.xr[v].length : 0;
  return `<span class="badges nc"><button class="memo" data-memo aria-pressed="${!!CH.notes[v]}" title="${CH.notes[v] ? '적어 둔 연구기록 보기' : '연구기록 적기'}" aria-label="${v}절 연구기록">${IC_MEMO}</button>${n ? `<button class="xn" data-xopen title="관주 ${n}곳 보기">관주 ${n}</button>` : ''}</span>`;
}
const xrefLabel = ([tb, tc, tv, te]) => refStr(tb, tc, tv) + (te > tv ? '-' + te : '');
/* 지금 절 아래: 할 일 단추와 관주 단추 */
const rngVs = () => S.rng ? CH.vs.filter(k => k >= S.rng[0] && k <= S.rng[1]) : S.cur ? [S.cur] : [];   // 지금 고른 절들
const inCur = v => S.rng ? v >= S.rng[0] && v <= S.rng[1] : S.cur === v;
function actsHtml(v) {
  if (S.rng) {   // 여러 절을 함께 골랐을 때: 고른 절 모두에 한 번에
    const vs = rngVs();
    return `<div class="acts nc rng"><span class="rl">${S.c}:${S.rng[0]}-${S.rng[1]} · ${vs.length}절 선택</span>
      <button data-act="mark" aria-pressed="${vs.every(k => CH.marks.has(k))}">북마크</button>
      <button data-act="hl" aria-pressed="${vs.every(k => CH.hls.has(k))}">형광펜</button>
      <button data-act="note">기록 남기기</button><button data-act="copy">복사</button><button data-act="unsel">선택 풀기</button></div>`;
  }
  let h = `<div class="acts nc">
      <button data-act="mark" aria-pressed="${CH.marks.has(v)}">북마크</button>
      <button data-act="hl" aria-pressed="${CH.hls.has(v)}">형광펜</button>
      <button data-act="note">기록 남기기</button><button data-act="comm">주석 보기</button><button data-act="copy">복사</button>
      <button data-act="range" aria-pressed="${!!S.pick}" title="끝 절을 누르면 그 사이의 절이 함께 선택됩니다${KS(' (Shift를 누른 채 절을 눌러도 됩니다)')}">여러 절 선택</button></div>`;
  const xs = S.xrefShow && CH.xr[v];
  if (xs && xs.length) h += `<div class="xr nc"><span class="xl">관주</span>${xs.slice(0, 12).map(r => `<button class="xchip" data-go="${r[0]},${r[1]},${r[2]}" data-xp="${r.join(',')}">${esc(xrefLabel(r))}</button>`).join('')}${xs.length > 12 ? `<button class="xchip more" data-xopen>모두 보기 ${xs.length}곳</button>` : ''}</div>`;
  return h;
}
function verseHtml(v) {
  const open = S.study || S.open.has(v), L = CH.b < 40 ? 'h' : 'g', cur = inCur(v);
  let h = `<section class="verse${open ? ' open' : ''}${cur ? ' cur' : ''}${CH.hls.has(v) ? ' hl' : ''}" id="v${v}" data-v="${v}">
    <button class="num" data-num="${v}" title="원어 분해 ${open ? '접기' : '펼치기'}">${v}</button><button class="bm" data-bm aria-pressed="${CH.marks.has(v)}" title="북마크" aria-label="${v}절 북마크">${IC_BM}</button><div class="vbody"><p class="ko" data-col="0">${baseHtml(v)}${badgesHtml(v)}</p>`;
  if (CH.tags[v] && CH.tags[v].length) h += `<p class="vtags nc">${CH.tags[v].map(t => `<button class="vtag" data-tag="${esc(t)}" title="이 태그의 연구기록 모아 보기">${esc(t)}</button>`).join('')}</p>`;
  CH.cmp.forEach((x, i) => {
    const sc = scriptOf(x.ver, CH.b), t = cmpHtml(x, v);
    if (!t || (sc && open && x.ver.lang === 'orig' && CH.ws[v])) return;
    h += `<p class="cmp ${sc ? 'orig ' + sc : x.ver.lang === 'en' ? 'en' : ''}" data-col="${i + 1}"><span>${S.cmpTag ? `<span class="tag">${esc(x.ver.name)}</span>` : ''}${t}</span></p>`;
  });
  if (S.cur === v) h += actsHtml(v);
  h += '</div>';
  if (open && CH.ws[v]) h += `<div class="inter ${L}">${CH.ws[v].map(w => `<button class="card" data-c="${canon(w.code)}" data-i="${w.i}">
      <span class="o ${L}">${esc(w.form)}</span><span class="gl">${w.gloss === '_' ? '&nbsp;' : esc(w.gloss)}</span>
      <span class="mo">${esc(w.morph)}</span><span class="co">${esc(w.code)}</span></button>`).join('')}</div>`;
  return h + '</section>';
}
/* 절 빠른 이동 줄: 본문 왼쪽에 1·5·10… 긴 장은 화면 높이에 맞춰 간격을 넓힌다 */
function vrailHtml() {
  const vs = CH.vs, last = vs[vs.length - 1] || 0; if (last < 10) return '';
  const room = ROOT.dataset.lay === 'phone' ? 7 : Math.max(6, Math.floor(($('#scroll').clientHeight - 30) / (TOUCH ? 49 : 39)));   // 휴대폰: 화면 아래 왼쪽에 뜨는 둥근 단추라 일곱 개까지
  const step = [5, 10, 20, 25, 50].find(s => Math.floor(last / s) + 2 <= room) || 50;
  const ns = [1]; for (let k = step; k <= last; k += step) ns.push(k);
  if (last - ns[ns.length - 1] >= Math.max(2, step / 2)) ns.push(last);
  return `<nav class="vrail nc" aria-label="절 바로 가기">${ns.filter(k => vs.includes(k)).map(k => `<button data-vj="${k}" title="${k}절로">${k}</button>`).join('')}</nav>`;
}
function verseJump(v) {
  if ($('#vsBox')) closeOverlay();
  const n = $('#v' + v); if (!n) return;
  n.scrollIntoView({ block: 'start', behavior: 'smooth' });
  n.classList.remove('flash'); void n.offsetWidth; n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 1500);
}
async function viewRead() {
  await loadChapter(); tpHide();
  const bk = T.bk[S.b], base = T.ver[S.base];
  $('#bar').innerHTML = `
    <button class="icon" data-nav="-1" title="이전 장${KS(' (Alt+Y)')}"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
    <button class="where" id="where" title="책과 장 고르기${KS(' (Alt+K)')}"><span class="wt">${bk.name} ${S.c}장</span> <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button>
    <button class="icon" data-nav="1" title="다음 장${KS(' (Alt+U)')}"><svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg></button>
    <span class="pair"><button class="icon" data-back="-1" title="직전에 보던 곳으로${KS(' (Ctrl+←, 마우스 뒤로 버튼)')}"${HIST.i > 0 ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg></button><button class="icon" data-back="1" title="다시 앞으로${KS(' (Ctrl+→, 마우스 앞으로 버튼)')}"${HIST.i < HIST.list.length - 1 ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/></svg></button></span>
    <input class="go" id="goto" placeholder="창 5:3 또는 5:3" title="성경절 바로 가기 · 행 2:14, 36-47처럼 여러 구절을 적으면 한 화면에 모아 봅니다${KS(' (Alt+D)')}" autocomplete="off" enterkeyhint="go">
    <div class="seg">${modeBtns()}</div>
    <span class="spacer"></span>
    <div class="chips">${S.split ? `<button class="chip" data-sync aria-pressed="${S.splitSync}" title="한 칸을 넘기면 다른 칸도 같은 절로 따라갑니다">함께 넘기기</button>`   // 분할 보기: 역본은 칸 머리에서 바꾼다
        : `<button class="chip" id="pickBase" aria-pressed="true">${esc(base.name)}</button>
      <button class="chip" id="pickCmp">대조 ${S.cmp.length}개</button>`}
      <div class="fsz" role="group" aria-label="본문 글자 크기"><button data-fs="-1" title="본문 글자를 작게">글자 작게 <b>−</b></button><button data-fs="1" title="본문 글자를 크게">글자 크게 <b>+</b></button></div>${S.split ? foldBtnHtml() : ''}</div>
    <button class="vbtn" data-viewsheet aria-haspopup="dialog"><svg viewBox="0 0 24 24"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>보기</button>`;   // 휴대폰·탭 세로에서만 보인다(touch.css)
  const fold = S.split && !S.splitSide;
  $('.app').classList.toggle('fold', fold); $('#scroll').classList.toggle('splitv', S.split);
  foldApply();   // 분할 보기 ↔ 읽기를 오가면 접힘 표시도 그 방식의 것으로
  if (S.split) {
    const cols = splitCols(), n = cols.length;
    $('#view').innerHTML = `<div id="verses" class="panes" style="--n:${n};grid-template-columns:${splitTpl(n)}">${cols.map(paneHtml).join('')}
      ${cols.slice(1).map((x, i) => `<div class="sdiv" data-i="${i}" role="separator" aria-orientation="vertical" tabindex="0" aria-label="${esc(cols[i].ver.name)} 칸과 ${esc(x.ver.name)} 칸의 너비 조절" title="끌어서 칸 너비 조절 · 두 번 누르면 같은 너비로"></div>`).join('')}</div>`;
    splitWire();
  } else {
    SRO.disconnect(); AR.on = false;
    $('#view').innerHTML = `<div class="readwrap">${vrailHtml()}<article class="sheet"><h1>${bk.name} ${S.c}장</h1>
    <p class="lead">낱말을 누르면 같은 원어가 쓰인 자리가 함께 밝혀집니다. 절 번호를 누르면 원어 분해가 펼쳐집니다.</p>
    <div id="verses">${CH.vs.length ? CH.vs.map(verseHtml).join('') : '<p class="blank">이 역본에는 이 장의 본문이 없습니다.</p>'}</div>
    <div class="foot">${readBtnHtml()}
      <span class="spacer"></span><button class="btn soft" data-nav="-1">이전 장</button><button class="btn soft" data-nav="1">다음 장</button></div></article></div>`;
  }
  $('#vjtab').hidden = S.split || !$('.vrail'); $('#vjtab').setAttribute('aria-pressed', !!S.vjOn);
  mark(); if (!fold) side();
  /* 움직임: 장이 바뀐 순간에만(역본·보기 방식을 바꿔 다시 그릴 때는 가만히) */
  const chKey = S.b + ':' + S.c, wt = $('#where .wt'), wtNow = wt ? wt.innerHTML : '';
  if (MO.ch && MO.ch !== chKey) { rollLine(wt, MO.where); arrive($('#verses')); if (MO.nav) anim($(`#bar [data-nav="${MO.nav}"] svg`), MO.nav < 0 ? 'm-go-l' : 'm-go-r', 500); }
  MO.ch = chKey; MO.where = wtNow; MO.nav = 0;
}

/* ---------- 분할 보기(베들레헴처럼): 역본마다 따로 넘기는 칸. 절은 이어지는 글로, 절 번호는 내어쓰기 ---------- */
const SMIN = 200;   // 칸의 가장 좁은 너비(px). app.css의 .panes min-width와 같이 바꾼다
const splitCols = () => [{ base: true, ver: T.ver[S.base] }, ...CH.cmp];
/* 오른쪽 칸 접기: 분할 보기는 전부터 있던 S.splitSide(따로 기억), 그 밖의 읽기·사전은 S.sideFold. 휴대폰·탭 세로는 아래 판이라 접지 않는다 */
const foldSplit = () => S.view === 'read' && S.split;
const sideFolded = () => foldSplit() ? !S.splitSide : !!S.sideFold && (S.view === 'read' || S.view === 'dict') && !sheetMode();
let SIDE_STALE = false;   // 접힌 동안 건너뛴 그리기가 있으면 펼 때 다시 그린다
/* 분할 보기 밖의 접힘 표시(.sfold — 묶음 접기 .fold와 겹치지 않게 다른 이름)와 손잡이·단추 안내 */
function foldApply() {
  const on = sideFolded(), app = $('.app'), k = KS(' (Ctrl+\\)'); app.classList.toggle('sfold', on && !foldSplit());
  $('#unfold').hidden = !on || sheetMode(); $('#sfoldbtn').hidden = on || sheetMode();
  $('#unfold').title = '낱말 풀이·주석 펴기' + k; $('#sfoldbtn').title = '낱말 풀이·주석 칸 접기' + k;
}
/* 본문 너비가 바뀌어도 보던 절이 같은 자리에: 바꾸기 전에 부르고, 돌려받은 함수를 바꾼 뒤에 부른다 */
function readAnchor() {
  const sc = $('#scroll'), top = sc.getBoundingClientRect().top, v = $$('#verses .verse').find(x => x.getBoundingClientRect().bottom > top);
  if (!v) return null; const r = v.getBoundingClientRect(), f = (top - r.top) / (r.height || 1);
  return () => { const n = v.getBoundingClientRect(); sc.scrollTop += n.top + f * n.height - top; };
}
/* 접기·펴기. soon: 곧이어 칸을 그리는 동작(주석 보기·관주 열기·사전 낱말)이라 여기서는 그리지 않는다 */
function sideFold(on, soon) {
  if (sideFolded() === on || (sheetMode() && !foldSplit()) || (S.view !== 'read' && S.view !== 'dict')) return;   // 아래 판 배치에서는 분할 보기의 접기만
  const pb = $('#verses .pb'), at = pb && paneAt(pb), keep = !at && S.view === 'read' && readAnchor();
  if (foldSplit()) { S.splitSide = !on; save('splitSide', S.splitSide); $('.app').classList.toggle('fold', on); $$('[data-sidefold]').forEach(b => { b.outerHTML = foldBtnHtml(); }); }
  else { S.sideFold = on; save('sideFold', on ? 1 : null); }
  foldApply();
  if (at) requestAnimationFrame(() => splitTo(...at)); else if (keep) keep();   // 칸 너비가 바뀌어도 보던 절 그대로
  if (on) return;
  if (!sheetMode()) anim($('#side'), 'm-unfold', 360);
  if (soon) return;
  if (foldSplit() || SIDE_STALE || !$('#gwrap')) side(); else drawGrand(true);   // 그랜드 주석은 다시 받지 않고 넓어진 폭에 맞춰 다시 그린다
}
/* 보는 방식 세 가지. 이름은 1.3.8부터: 읽기(= 전의 분할 보기, S.split), 함께 읽기(= 전의 읽기), 원어 펼쳐 보기(S.study) */
const modeBtns = () => [['split', '읽기', '역본마다 칸을 나누어 나란히 읽습니다 (베들레헴처럼)'], ['read', '함께 읽기', '한 절 아래에 대조 역본과 원어를 함께 보입니다'], ['study', '원어 펼쳐 보기', '절마다 원어 분해를 펼쳐 보입니다']]
  .map(([m, name, tip]) => `<button data-mode="${m}" aria-pressed="${m === (S.split ? 'split' : S.study ? 'study' : 'read')}" title="${tip}">${name}</button>`).join('');
const foldBtnHtml = () => `<button class="btn soft sidefold" data-sidefold aria-pressed="${!!S.splitSide}" title="오른쪽 낱말 풀이·주석·관주 칸을 ${S.splitSide ? '접습니다' : '폅니다'}"><svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/>${S.splitSide ? '<path d="m9 10 2 2-2 2"/>' : '<path d="m11 10-2 2 2 2"/>'}</svg>${S.splitSide ? '풀이 칸 접기' : '풀이 칸 펴기'}</button>`;
function splitTpl(n) {
  const w = S.splitW[n], ok = Array.isArray(w) && w.length === n && w.every(x => x > 0);
  return (ok ? w : Array(n).fill(1 / n)).map(f => `minmax(${SMIN}px,${+(f * 100).toFixed(2)}fr)`).join(' ');   // 합이 1보다 작으면 크롬이 칸을 가장 좁게 줄여 버려서 100을 곱한다
}
/* 칸 바탕색: 베들레헴처럼 칸마다 옅은 색. 고른 색은 역본마다 기억하고, 고르지 않았으면 자리마다 정해진 색 */
const TINTS = { sky: '하늘', white: '흰색', cream: '크림', green: '연두', pink: '연분홍', lilac: '연보라', apricot: '살구', gray: '회색' };
const tintOf = (vid, i) => TINTS[S.splitTint[vid]] ? S.splitTint[vid] : Object.keys(TINTS)[i % 8];
const TP = { el: null, btn: null };
window.addEventListener('resize', () => tpHide());
function tpHide(back) { if (!TP.el) return; TP.el.remove(); TP.btn.setAttribute('aria-expanded', 'false'); if (back) TP.btn.focus(); TP.el = TP.btn = null; }
function tpOpen(btn) {
  const same = TP.btn === btn; tpHide(); if (same) return;
  const vid = +btn.dataset.tintopen, pane = btn.closest('.vpane'), now = pane.dataset.tint;
  const el = document.createElement('div'); el.className = 'tpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', `${T.ver[vid].name} 칸 바탕색`);
  el.innerHTML = `<div class="tsws" role="radiogroup">${Object.entries(TINTS).map(([k, nm]) => `<button class="tsw" data-tint="${k}" data-tintset="${k}" role="radio" aria-checked="${k === now}" title="${nm}" tabindex="${k === now ? 0 : -1}"><i></i>${nm}</button>`).join('')}</div>
    <button class="treset" data-tintset="">처음 색으로</button>`;
  document.body.append(el); TP.el = el; TP.btn = btn; btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;   // 단추 밑에. 화면 끝에 걸리면 안쪽으로
  el.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  el.style.top = (r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
  $('[aria-checked="true"]', el).focus();
  el.onkeydown = e => {
    const bs = $$('[data-tintset]', el), i = bs.indexOf(document.activeElement), d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (d && i >= 0) { e.preventDefault(); e.stopPropagation(); bs[(i + d + bs.length) % bs.length].focus(); }   // 화살표가 장 넘기기로 가지 않게
    else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); bs[i === bs.length - 1 ? 0 : bs.length - 1].focus(); }   // 색과 [처음 색으로] 사이만 오간다
  };
}
function tpSet(k) {
  const btn = TP.btn, vid = +btn.dataset.tintopen, pane = btn.closest('.vpane');
  if (k) S.splitTint[vid] = k; else delete S.splitTint[vid];
  save('splitTint', S.splitTint);
  const tn = tintOf(vid, +pane.dataset.pane); pane.dataset.tint = tn; btn.setAttribute('aria-label', `칸 바탕색: ${TINTS[tn]}`);
  tpHide(true);
}
function paneHtml(x, i, cols) {
  const sc = scriptOf(x.ver, CH.b), id = x.base ? 'base' : x.ver.vid, n = cols.length;
  const vs = x.base ? CH.vs : [...new Set([...Object.keys(x.plain), ...Object.keys(x.tagged)].map(Number))].sort((a, b) => a - b);
  const body = vs.map(v => { const t = x.base ? baseHtml(v) : cmpHtml(x, v);
    return t ? `<p class="pv${S.cur === v ? ' cur' : ''}" data-v="${v}" data-col="${i}"><span class="pn">${v}</span><span class="t">${t}</span></p>` : ''; }).join('');
  const tn = tintOf(x.ver.vid, i);
  return `<section class="vpane" data-pane="${i}" data-tint="${tn}">
    <div class="ph"><button class="shb" data-slot="${id}" title="이 칸의 역본 바꾸기"><span>${esc(x.ver.name)}</span><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button>
      <span class="spacer"></span><button class="tsw" data-tintopen="${x.ver.vid}" title="칸 바탕색" aria-label="칸 바탕색: ${TINTS[tn]}" aria-haspopup="dialog" aria-expanded="false"><i></i></button>${i === n - 1 && n < 8 ? '<button class="icon sm" data-padd title="칸 더하기 (역본 하나 더 보기)"><svg viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button>' : ''}${n > 1 ? `<button class="icon sm" data-pdel="${id}" title="이 칸 닫기"><svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg></button>` : ''}</div>
    <div class="pb${sc ? ' orig ' + sc : x.ver.lang === 'en' ? ' en' : ''}"${sc === 'h' ? ' dir="rtl"' : ''}>${body || '<p class="blank">이 역본에는 이 장의 본문이 없습니다.</p>'}</div></section>`;
}
/* 칸 경계선 자리 맞추기: 창 크기나 오른쪽 칸 너비가 바뀌어도 따라간다 */
function splitPlace() {
  const g = $('#verses.panes'); if (!g) return;
  const ps = $$('.vpane', g), gap = ps[1] ? ps[1].offsetLeft - ps[0].offsetLeft - ps[0].offsetWidth : 0;
  $$('.sdiv', g).forEach(d => { const p = ps[+d.dataset.i + 1]; if (p) d.style.left = (p.offsetLeft - gap / 2 - (d.offsetWidth || 11) / 2) + 'px'; });   // 터치에서는 잡는 자리가 넓다
}
const SRO = new ResizeObserver(() => splitPlace());
function splitWire() {
  const g = $('#verses.panes'); SRO.disconnect(); if (!g) return;
  SRO.observe(g); splitPlace();
  const n = splitCols().length, widths = () => $$('.vpane', g).map(p => p.getBoundingClientRect().width);
  const apply = () => { g.style.gridTemplateColumns = splitTpl(n); splitPlace(); };
  const setW = (ws, i, dx) => {           // i번 경계선을 dx만큼 옮긴다. 두 칸의 너비 합은 그대로.
    const a = ws[i] + ws[i + 1], l = a < 2 * SMIN ? a / 2 : Math.max(SMIN, Math.min(a - SMIN, ws[i] + dx)), w = ws.slice();
    w[i] = l; w[i + 1] = a - l;
    const s = w.reduce((p, x) => p + x, 0); S.splitW[n] = w.map(x => Math.round(x / s * 1e4) / 1e4); apply();
  };
  $$('.sdiv', g).forEach(d => {
    const i = +d.dataset.i; let st = null;
    d.onpointerdown = e => { if (e.button) return; st = { x: e.clientX, ws: widths() }; d.setPointerCapture(e.pointerId); d.classList.add('on'); document.body.classList.add('resizing'); e.preventDefault(); };
    d.onpointermove = e => { if (st) setW(st.ws, i, e.clientX - st.x); };
    d.onpointerup = d.onpointercancel = () => { if (!st) return; st = null; d.classList.remove('on'); document.body.classList.remove('resizing'); save('splitW', S.splitW); };
    d.ondblclick = () => { delete S.splitW[n]; apply(); save('splitW', S.splitW); };
    d.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); return d.ondblclick(); }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); e.stopPropagation(); setW(widths(), i, e.key === 'ArrowLeft' ? -24 : 24); save('splitW', S.splitW);
    };
  });
  $$('.pb', g).forEach(pb => { pb._pv = $$('.pv', pb); pb._vs = pb._pv.map(p => +p.dataset.v); pb.onscroll = () => paneScrolled(pb); });
  if (S.cur > 1) splitTo(S.cur);
  arWire(g);
}
/* 함께 넘기기: 한 칸을 넘기면 다른 칸도 같은 절(절 안의 같은 비율)이 맨 위에 오게 한다 */
const PTOP = 6;   // 맨 위 절 위에 남기는 틈(px)
function paneAt(pb) {   // 이 칸 맨 위에 걸린 절과 그 절 안에서 내려간 비율
  const ps = pb._pv; if (!ps || !ps.length) return null;
  const y = pb.scrollTop + PTOP; let lo = 0, hi = ps.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ps[m].offsetTop <= y) lo = m; else hi = m - 1; }
  const p = ps[lo], f = Math.max(0, Math.min(1, (y - p.offsetTop) / Math.max(1, p.offsetHeight)));
  return [pb._vs[lo], f];
}
function paneSet(pb, v, f) {
  const vs = pb._vs; if (!vs || !vs.length) return;
  let k = 0; for (let i = 0; i < vs.length; i++) { if (vs[i] <= v) k = i; else break; }
  const p = pb._pv[k], t = v < vs[0] || (k === 0 && vs[0] === v && !f) ? 0 : vs[k] === v ? p.offsetTop - PTOP + f * p.offsetHeight : p.offsetTop - PTOP + p.offsetHeight;   // 이 역본에 없는 절이면 바로 앞 절의 끝
  const e = Math.max(0, Math.min(pb.scrollHeight - pb.clientHeight, Math.round(t)));
  if (Math.abs(pb.scrollTop - e) < 1) return;
  pb._exp = e; pb.scrollTop = e;
}
function paneScrolled(pb) {
  if (pb._exp != null && Math.abs(pb.scrollTop - pb._exp) < 2) { pb._exp = null; return; }   // 따라 넘긴 것: 되받아 넘기지 않는다
  pb._exp = null; xpHide();
  const at = paneAt(pb); if (!at) return;
  if (!S.splitSync) return;
  const end = pb.scrollTop >= pb.scrollHeight - pb.clientHeight - 1;   // 장 끝까지 넘겼으면 다른 칸도 끝까지
  $$('#verses .pb').forEach(o => { if (o === pb) return; if (end) { const e = o.scrollHeight - o.clientHeight; if (Math.abs(o.scrollTop - e) >= 1) { o._exp = e; o.scrollTop = e; } } else paneSet(o, at[0], at[1]); });
}
/* 모든 칸을 v절이 맨 위에 오게 */
function splitTo(v, f = 0) { $$('#verses .pb').forEach(pb => paneSet(pb, v, f)); }
/* 분할 보기에서 보던 절: 누른 절이 첫 칸에 보이면 그 절, 아니면 맨 위 절 */
function splitSeen() {
  const pb = $('#verses .pb'); if (!pb) return S.cur;
  const c = pb._pv && pb._pv[pb._vs.indexOf(S.cur)];
  if (c && c.offsetTop + c.offsetHeight > pb.scrollTop && c.offsetTop < pb.scrollTop + pb.clientHeight) return S.cur;
  const at = paneAt(pb); return at ? at[0] : S.cur;
}
/* ---------- 칸 옮기기(1.3.9, 에이레 요청): [읽기]에서 칸 머리를 길게 누르면 휴대폰 홈 화면처럼 칸들이 살짝 작아져 흔들리고,
   잡은 칸이 떠올라 손(마우스)을 따라온다. 다른 칸은 비켜서고, 놓으면 그 자리에 내려앉는다. 흔들리는 동안에는 칸 어디를 잡아도 옮길 수 있고
   [완료]·Esc·칸 밖 누르기로 끝낸다. 맨 앞 칸이 기준 역본이다. 칸의 너비와 바탕색은 역본을 따라간다. 움직임 모양은 app.css '칸 옮기기' ---------- */
const AR = { on: false, hold: null, drag: null, eat: false };
const AR_HOLD = 450;   // 길게 누르기(ms)
function arWire(g) {
  if (!g) return;
  g.classList.toggle('arrange', AR.on);
  $$('.vpane', g).forEach((p, i) => p.style.setProperty('--jd', -(i * 0.11 + (i % 2) * 0.13).toFixed(2) + 's'));   // 흔들림이 칸마다 엇갈리게
  const bar = $('.arbar', g);
  if (!AR.on) { if (bar) bar.remove(); return; }
  const msg = `끌어서 칸 자리를 바꿉니다 · 기준 역본은 맨 앞 칸(${esc(T.ver[S.base].name)})`;
  if (bar) $('span', bar).innerHTML = msg; else g.insertAdjacentHTML('beforeend', `<div class="arbar" role="status"><span>${msg}</span><button data-ardone>완료</button></div>`);
}
function arEnter() {
  const g = $('#verses.panes'); if (!g || AR.on) return;
  AR.on = true; arWire(g); if (navigator.vibrate) navigator.vibrate(12);
}
function arEnd() {
  const g = $('#verses.panes'); AR.on = false; arCancelHold(); if (g) arWire(g);
}
function arCancelHold() { if (!AR.hold) return; clearTimeout(AR.hold.t); AR.hold.pane.classList.remove('holding'); AR.hold = null; }
function arStart(pane, e) {
  const g = pane.parentElement, ps = $$('.vpane', g);
  const gap = ps[1] ? ps[1].offsetLeft - ps[0].offsetLeft - ps[0].offsetWidth : 0;
  AR.drag = { g, ps, gap, i: ps.indexOf(pane), to: ps.indexOf(pane), x0: e.clientX, y0: e.clientY, dx: 0, id: e.pointerId, pane, go: false };
  try { pane.setPointerCapture(e.pointerId); } catch (err) {}
}
function arLift() {
  const d = AR.drag; d.go = true; AR.eat = true;
  d.pane.classList.add('lift'); d.g.classList.add('dragging'); document.body.classList.add('resizing');
}
const arOrder = d => { const o = d.ps.map((_, k) => k).filter(k => k !== d.i); o.splice(d.to, 0, d.i); return o; };
function arLayout(d) {   // 새 차례대로 놓일 자리까지 다른 칸들을 밀어 둔다(잡은 칸이 내려앉을 자리는 home)
  let x = d.ps[0].offsetLeft;
  arOrder(d).forEach(k => { const p = d.ps[k], sh = x - p.offsetLeft; if (k === d.i) d.home = sh; else p.style.translate = Math.abs(sh) < 1.5 ? '' : sh + 'px 0'; x += p.offsetWidth + d.gap; });
}
function arMove(e) {
  const d = AR.drag; if (!d || e.pointerId !== d.id) return;
  if (!d.go) { if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return; arLift(); }
  const g0 = d.ps[0].offsetLeft, last = d.ps[d.ps.length - 1], p = d.pane;
  d.dx = Math.max(g0 - p.offsetLeft - 40, Math.min(last.offsetLeft + last.offsetWidth - p.offsetLeft - p.offsetWidth + 40, e.clientX - d.x0));   // 칸 줄 밖으로 멀리 나가지 않게
  const cx = p.offsetLeft + p.offsetWidth / 2 + d.dx;
  const to = d.ps.reduce((n, q, k) => n + (k !== d.i && q.offsetLeft + q.offsetWidth / 2 < cx ? 1 : 0), 0);
  if (to !== d.to) { d.to = to; arLayout(d); if (navigator.vibrate) navigator.vibrate(6); }
  p.style.translate = d.dx + 'px -4px';
}
function arDrop(e) {
  const d = AR.drag; if (!d || (e && e.pointerId !== d.id)) return;
  AR.drag = null; document.body.classList.remove('resizing'); d.g.classList.remove('dragging');
  if (!d.go) return;
  arLayout(d);
  const p = d.pane; p.classList.remove('lift'); p.classList.add('settle'); p.style.translate = d.home ? d.home + 'px 0' : '';
  const done = () => { p.classList.remove('settle'); if (d.to === d.i) { d.ps.forEach(x => x.style.translate = ''); return; } arCommit(arOrder(d)); };
  if (RMO()) done(); else setTimeout(done, 320);
}
/* 정한 차례(지금 칸 번호들의 새 차례)대로 기준·대조 역본을 바꾸고 다시 그린다. 칸마다 보던 자리는 그대로 */
async function arCommit(o) {
  const cols = splitCols(), n = cols.length, pbs = $$('#verses .vpane .pb');
  if (o.length !== n) return;
  const vids = o.map(k => cols[k].ver.vid), tops = new Map(cols.map((x, k) => [x.ver.vid, pbs[k] ? pbs[k].scrollTop : 0]));
  cols.forEach((x, k) => { const v = x.ver.vid; if (!TINTS[S.splitTint[v]]) S.splitTint[v] = tintOf(v, k); });   // 처음 색은 자리마다 정해지므로 옮기는 칸의 색을 붙박는다
  const w = S.splitW[n]; if (Array.isArray(w) && w.length === n) S.splitW[n] = o.map(k => w[k]);
  S.base = vids[0]; S.cmp = [...vids.slice(1), ...S.cmp.filter(v => !vids.includes(v))].slice(0, 8);
  save('splitTint', S.splitTint); save('splitW', S.splitW); save('base', S.base); save('cmp', S.cmp);
  S.sel = null;
  await viewRead();
  $$('#verses .vpane .pb').forEach((pb, k) => { const t = tops.get(vids[k]); if (t != null) { pb._exp = t; pb.scrollTop = t; } });
}
document.addEventListener('pointerdown', e => {
  AR.eat = false;
  if (e.button || S.view !== 'read' || !S.split) return;
  const g = $('#verses.panes'); if (!g) return;
  const pane = e.target.closest && e.target.closest('#verses.panes .vpane');
  if (AR.on) {
    if (e.target.closest('.arbar')) return;
    if (!pane) return arEnd();   // 칸 밖을 누르면 끝
    e.preventDefault(); arStart(pane, e); return;
  }
  if (!pane || !e.target.closest('.ph') || e.target.closest('.tsw, [data-padd], [data-pdel]')) return;
  arCancelHold();
  const h = AR.hold = { pane, x: e.clientX, y: e.clientY, id: e.pointerId };
  pane.classList.add('holding');
  h.t = setTimeout(() => {
    if (AR.hold !== h) return; arCancelHold(); AR.eat = true;   // 손을 떼면 오는 누르기(역본 고르기)는 먹는다
    arEnter(); pane.querySelector('.shb')?.focus({ preventScroll: true });   // 사파리는 눌러도 초점을 주지 않아 ←→가 칸을 못 찾는다
    arStart(pane, { clientX: h.x, clientY: h.y, pointerId: h.id }); arLift();   // 휴대폰처럼 누른 채로 바로 끌 수 있다
    pane.style.translate = '0 -4px';
  }, AR_HOLD);
});
document.addEventListener('pointermove', e => {
  if (AR.hold && e.pointerId === AR.hold.id && Math.hypot(e.clientX - AR.hold.x, e.clientY - AR.hold.y) > 8) arCancelHold();
  if (AR.drag) arMove(e);
});
document.addEventListener('pointerup', e => { if (AR.hold && e.pointerId === AR.hold.id) arCancelHold(); arDrop(e); });
document.addEventListener('pointercancel', e => { arCancelHold(); arDrop(e); });
document.addEventListener('click', e => {
  if (e.target.closest && e.target.closest('[data-ardone]')) { e.stopPropagation(); return arEnd(); }
  if (AR.eat || (AR.on && e.target.closest && e.target.closest('#verses.panes .vpane'))) { AR.eat = false; e.stopPropagation(); e.preventDefault(); }
}, true);
document.addEventListener('contextmenu', e => { if (AR.on || AR.hold) e.preventDefault(); }, true);
/* 흔들리는 동안 키보드: ←→ 지금 칸을 한 칸씩 옮김, Esc·Enter 끝 */
window.addEventListener('keydown', e => {
  if (!AR.on) return;
  if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); return arEnd(); }
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const p = document.activeElement && document.activeElement.closest && document.activeElement.closest('#verses.panes .vpane');
  e.preventDefault(); e.stopPropagation(); if (!p) return;
  const ps = $$('#verses.panes .vpane'), i = ps.indexOf(p), j = i + (e.key === 'ArrowLeft' ? -1 : 1); if (j < 0 || j >= ps.length) return;
  const o = ps.map((_, k) => k); o.splice(i, 1); o.splice(j, 0, i);
  arCommit(o).then(() => { const b = $$('#verses.panes .vpane')[j]; if (b) $('.shb', b).focus(); });
}, true);
function redraw(v) {
  if (S.split) return mark();   // 분할 보기에는 절마다 붙는 것이 없다
  const el = $('#v' + v); if (el) { el.outerHTML = verseHtml(v); mark(); }
}
/* 지금 절 바꾸기: 본문 글자는 다시 그리지 않고 표시와 단추만 옮긴다(끌어 고른 글자, 세 번 누름이 깨지지 않게) */
function paintCur() {   // 읽기 화면: 고른 절의 표시와 단추 줄만 다시 놓는다
  $$('#verses .verse.cur').forEach(o => o.classList.remove('cur'));
  $$('#verses .acts, #verses .xr').forEach(x => x.remove());
  if (S.rng) $$('#verses .verse').forEach(n => { if (inCur(+n.dataset.v)) n.classList.add('cur'); });
  const n = S.cur && $('#v' + S.cur); if (n) { n.classList.add('cur'); $('.vbody', n).insertAdjacentHTML('beforeend', actsHtml(S.cur)); }
}
/* 선택 풀기: 푸른 띠와 단추 줄을 접는다(같은 절을 다시 누르거나 빈 곳을 누를 때) */
function clearCur() {
  if (!S.cur && !S.rng) { S.pick = false; return false; }
  S.cur = 0; S.rng = null; S.pick = false;
  if (S.split) $$('#verses .pv.cur').forEach(x => x.classList.remove('cur')); else paintCur();
  return true;
}
/* 여러 절 선택: 처음 고른 절(S.anc)부터 v까지 */
function setRange(v) {
  const a = S.anc || S.cur || v, pin = $('#v' + v), y0 = pin && pin.getBoundingClientRect().top;
  S.rng = a === v ? null : [Math.min(a, v), Math.max(a, v)]; S.cur = v; S.v = v; S.pick = false;
  if (S.sel) { S.sel = null; mark(); side(); }
  paintCur();
  if (pin) { const d = pin.getBoundingClientRect().top - y0; if (Math.abs(d) > 1) $('#scroll').scrollTop += d; }
  save('ref', [S.b, S.c, v]);
}
function setCur(v) {
  if (S.cur === v && !S.rng) return; const old = S.cur; S.cur = v; S.v = v; S.rng = null; S.anc = v; S.pick = false;
  const pin = $('#v' + v), y0 = pin && pin.getBoundingClientRect().top;   // 누른 절이 마우스 밑에서 움직이지 않게
  if (S.split) {   // 분할 보기: 칸마다 절 번호만 조용히 표시
    $$(`#verses .pv[data-v="${old}"]`).forEach(x => x.classList.remove('cur'));
    $$(`#verses .pv[data-v="${v}"]`).forEach(x => x.classList.add('cur'));
  } else {
    paintCur();
  }
  if (pin) { const d = pin.getBoundingClientRect().top - y0; if (Math.abs(d) > 1) $('#scroll').scrollTop += d; }
  save('ref', [S.b, S.c, v]); if (S.tab === 'comm' || S.tab === 'xref') side();   // 접혀 있으면 side()가 '펼 때 그릴 것'으로만 적어 둔다
}
const keyOf = e => { const s = e.closest('.pv'); if (s) return [e.dataset.c, 'p' + s.dataset.v, s.dataset.col, $$('[data-c]', s).indexOf(e)].join('|');
  return [e.dataset.c, e.closest('.verse').id, e.className.split(' ')[0], e.dataset.i || $$('[data-c]', e.closest('p') || e.parentNode).indexOf(e), (e.closest('p') || e.parentNode).className, $$('p', e.closest('.vbody') || document.body).indexOf(e.closest('p'))].join('|'); };
function mark() {
  $$('#verses [data-c]').forEach(e => { const me = S.sel && S.sel.key === keyOf(e);
    e.classList.toggle('sel', !!me); e.classList.toggle('same', !!S.sel && !me && e.dataset.c === S.sel.code); });
}
function nav(d) {
  let b = S.b, c = S.c + d;
  if (c < 1) { if (b === 1) return; b--; c = T.bk[b].chapters; } else if (c > T.bk[b].chapters) { if (b === 66) return; b++; c = 1; }
  go(b, c, 1);
}

/* ---------- 오른쪽: 낱말 풀이와 주석 ---------- */
function clean(html) {
  const tpl = document.createElement('template'); tpl.innerHTML = html;
  const walk = n => [...n.childNodes].map(x => {
    if (x.nodeType === 3) return esc(x.textContent);
    if (x.nodeType !== 1) return '';
    const tag = x.tagName, inner = walk(x);
    if (tag === 'BR') return '<br>';
    if (tag === 'B' || tag === 'STRONG') return `<b>${inner}</b>`;
    if (tag === 'SUP') return `<sup>${inner}</sup>`;
    if (tag === 'A') { const m = (x.getAttribute('href') || '').match(/#b(\d+)\.(\d+)\.(\d+)/); return m ? `<span class="ref" data-go="${m[1]},${m[2]},${m[3]}">${inner}</span>` : inner; }
    if (tag === 'SCRIPT' || tag === 'STYLE') return '';
    return inner;
  }).join('');
  return walk(tpl.content).replace(/(<br>\s*){3,}/g, '<br><br>');
}
let SJ = 0;   // 오른쪽 칸을 그린 차례(늦게 온 결과가 새 화면을 덮지 않게)
async function side() {
  if (sideFolded()) { SIDE_STALE = true; return; }   // 접힌 칸은 그리지 않는다(고른 낱말·절은 S에 남아 펼 때 그린다)
  SIDE_STALE = false;
  const el = $('#side'), dict = S.view === 'dict', job = ++SJ;
  if (S.tab === 'xref' && !T.xref) S.tab = 'word';
  sheetLabel();
  if (dict && !D.code) { el.innerHTML = `<div class="pane"><p class="empty">${sheetMode() ? '목록' : '왼쪽'}에서 낱말을 고르면<br>원어와 사전 풀이, 쓰인 절이 여기에 나타납니다.</p></div>`; return; }
  const tabs = dict ? '' : `<div class="tabs" role="tablist"><button role="tab" data-tab="word" aria-selected="${S.tab === 'word'}">낱말 풀이</button>
    <button role="tab" data-tab="comm" aria-selected="${S.tab === 'comm'}">주석</button>${T.xref ? `<button role="tab" data-tab="xref" aria-selected="${S.tab === 'xref'}">관주</button>` : ''}</div>`;
  if (S.tab === 'xref' && !dict) return sideXref(el, tabs, job);
  if (S.tab === 'comm' && !dict) {
    const comms = T.versions.filter(x => x.kind === 'commentary'), v = S.cur || S.v || 1;
    const chips = `<div class="langsw">${comms.map(x => `<button class="chip" data-comm="${x.vid}" aria-pressed="${x.vid === S.comm}">${esc(x.name)}</button>`).join('')}${T.grand ? `<button class="chip" data-comm="grand" aria-pressed="${S.comm === 'grand'}">그랜드 종합</button>` : ''}</div>`;
    $('.app').classList.toggle('grand', S.comm === 'grand');
    if (S.comm === 'grand') return sideGrand(el, tabs, chips, v, job);
    if (!comms.length) { el.innerHTML = tabs + '<div class="pane"><p class="empty">주석 데이터가 없습니다.</p></div>'; return; }
    const r = await q('select t from verses where vid=? and b=? and c=? and v=?', [S.comm, S.b, S.c, v]);
    if (job !== SJ) return;   // 그 사이에 다른 절이나 다른 주석을 골랐다
    el.innerHTML = tabs + `<div class="pane">${chips}
      <h3 style="margin-top:6px">${refStr(S.b, S.c, v)}</h3>
      ${r.length && r[0][0] ? `<div class="body">${clean(r[0][0])}</div>` : '<p class="empty" style="margin-top:12vh">이 절에는 주석이 없습니다.<br>다른 절을 눌러 보세요.</p>'}</div>`;
    arrive($('.pane > h3', el)); arrive($('.pane > .body, .pane > .empty', el));
    el.scrollTop = 0; return;
  }
  $('.app').classList.remove('grand');
  if (!S.sel && !dict) { el.innerHTML = tabs + '<div class="pane"><p class="empty">본문의 낱말을 누르면<br>원어의 뜻과 쓰임이 여기에 나타납니다.</p></div>'; return; }
  const code = dict ? D.code : S.sel.code, L = code[0] === 'H' ? 'h' : 'g', codes = [code, ...(T.rev[code] || [])], ph = codes.map(() => '?').join(',');
  const base = T.ver[S.base], tv = base.tagged || (T.versions.find(x => x.kind === 'tagged' && x.lang === 'ko') || T.versions.find(x => x.kind === 'tagged') || {}).vid;
  const plainV = base.tagged ? S.base : (T.versions.find(x => x.tagged === tv) || base).vid;
  const [lex, w, cnt, occ, wcnt] = await Promise.all([
    q('select lang,head,body from lexicon where code=?', [code]),
    q('select lemma,pron from words where code=? limit 1', [code]),
    tv ? q(`select count(*) from (select 1 from occ where code in (${ph}) and vid=? group by b,c,v)`, [...codes, tv]) : [[0]],
    tv ? q(`select o.b,o.c,o.v,(select t from verses where vid=? and b=o.b and c=o.c and v=o.v) from occ o where o.code in (${ph}) and o.vid=? group by o.b,o.c,o.v order by o.b,o.c,o.v limit 60`, [plainV, ...codes, tv]) : [],
    q('select count(*) from words where code=?', [code])]);
  const lx = Object.fromEntries(lex.map(([lang, head, body]) => [lang, { head, body }]));
  const cur = lx[S.lexLang] || lx.ko || lx.en;
  const forms = []; if (!dict) CH.vs.forEach(v => (CH.ws[v] || []).forEach(x => { if (canon(x.code) === code) forms.push([v, x]); }));
  const lemma = (w[0] && w[0][0]) || (cur && cur.head) || code;
  if (job !== SJ) return;   // 그 사이에 다른 낱말을 골랐다
  if (!dict) { const me = forms.find(([v, x]) => v === S.cur) || forms[0]; sheetPeek(L, lemma, w[0] && w[0][1], me && me[1].gloss); }
  el.innerHTML = tabs + `<div class="pane">
    <div class="lemma ${L}">${esc(lemma)}</div><p class="say">${esc((w[0] && w[0][1]) || '')} <span style="color:var(--faint);font-weight:500;font-size:13px">${code}</span></p>
    <div class="facts">${wcnt[0][0] ? `<div class="fact"><b>${wcnt[0][0].toLocaleString()}번</b><span>원문 전체에서 쓰인 횟수</span></div>` : ''}
      <div class="fact"><b>${(cnt[0][0] || 0).toLocaleString()}절</b><span>${esc(T.ver[plainV].name)}에서 쓰인 절</span></div></div>
    ${forms.length ? `<details class="fold" id="formsFold"${S.formsOpen ? ' open' : ''}><summary>이 장에서 쓰인 꼴 <small>${forms.length}곳</small><span class="hint"></span></summary><div class="rows">${forms.map(([v, x]) => `<button data-go="${S.b},${S.c},${v}"><span class="ref">${v}절</span><span><span class="f ${L}">${esc(x.form)}</span><small>${esc(x.morph)}</small></span></button>`).join('')}</div></details>` : ''}
    <h3>사전 풀이</h3>${lx.ko && lx.en ? `<div class="langsw"><button class="chip" data-lex="ko" aria-pressed="${cur === lx.ko}">한글</button><button class="chip" data-lex="en" aria-pressed="${cur === lx.en}">영문</button></div>` : ''}
    ${cur ? `<div class="body">${clean(cur.body)}</div>` : '<p class="body">사전에 이 번호의 풀이가 없습니다.</p>'}
    ${occ.length ? `<h3>이 원어가 쓰인 절${cnt[0][0] > occ.length ? ` (처음 ${occ.length}절)` : ''}</h3><div class="rows">${occ.map(([b, c, v, t]) => `<button data-go="${b},${c},${v}"><span class="ref">${refStr(b, c, v)}</span><span>${esc(tidy(t))}</span></button>`).join('')}</div>
      ${cnt[0][0] > occ.length ? `<button class="btn soft" style="margin-top:10px" data-codesearch="${code}">모두 보기</button>` : ''}` : ''}</div>`;
  arrive($('.pane', el));
  el.scrollTop = 0;
}

/* ---------- 관주: 지금 절과 이어진 구절들 ---------- */
const XP = { t: 0, el: null, on: null, cache: {} };
/* 관주가 가리키는 절(범위면 처음 10절까지)을 기준 역본으로 읽는다 */
function xrefRows(b, c, v, e) {
  const k = [S.base, b, c, v, e].join(',');
  if (!XP.cache[k]) XP.cache[k] = q('select v,t from verses where vid=? and b=? and c=? and v between ? and ? order by v limit 10', [S.base, b, c, v, Math.max(v, e || 0)]).catch(err => { delete XP.cache[k]; throw err; });
  return XP.cache[k];
}
const xrefText = (rows, r) => rows.length ? rows.map(([n, t]) => (rows.length > 1 ? `<sup>${n}</sup>` : '') + esc(tidy(t))).join(' ') + (r[3] - r[2] >= 10 ? ' …' : '') : '';
async function sideXref(el, tabs, job) {
  $('.app').classList.remove('grand');
  const v = S.cur || S.v || 1, list = (CH && CH.b === S.b && CH.c === S.c && CH.xr[v]) || [];
  const head = `<h3 style="margin-top:6px">${refStr(S.b, S.c, v)}의 관주${list.length ? ` · ${list.length}곳` : ''}</h3>`;
  if (!list.length) { el.innerHTML = tabs + `<div class="pane">${head}<p class="empty" style="margin-top:12vh">이 절에는 관주가 없습니다.<br>다른 절을 눌러 보세요.</p></div>`; return; }
  const texts = await Promise.all(list.map(r => xrefRows(...r).catch(() => [])));
  if (job !== SJ) return;
  el.innerHTML = tabs + `<div class="pane">${head}<div class="rows xrows">${list.map((r, i) => `<button data-go="${r[0]},${r[1]},${r[2]}"><span class="ref">${esc(xrefLabel(r))}</span><span>${xrefText(texts[i], r) || '<small>이 역본에는 없는 절입니다</small>'}</span></button>`).join('')}</div></div>`;
  arrive($('.pane', el));
  el.scrollTop = 0;
}
/* 관주 단추에 마우스를 올리거나 자판으로 옮기면 그 절 본문을 풍선으로 보인다 */
function xpHide() { clearTimeout(XP.t); XP.on = null; if (XP.el) XP.el.hidden = true; }
function xpArm(chip, tap) {   // tap: 손가락으로 누름 → 바로 띄우고 [이 절로 가기] 단추를 단다(바깥을 누르면 닫힘)
  clearTimeout(XP.t); XP.on = chip;
  XP.t = setTimeout(async () => {
    const r = chip.dataset.xp.split(',').map(Number);
    let rows = []; try { rows = await xrefRows(...r); } catch (e) {}
    if (XP.on !== chip || !chip.isConnected) return;
    if (!XP.el) { XP.el = document.createElement('div'); XP.el.className = 'xpop'; XP.el.id = 'xpop'; XP.el.setAttribute('role', 'tooltip'); document.body.appendChild(XP.el); }
    XP.el.innerHTML = `<b>${esc(xrefLabel(r))}</b><p>${xrefText(rows, r) || '이 역본에는 이 절이 없습니다.'}</p>${tap ? `<button class="btn soft xgo" data-go="${esc(chip.dataset.go)}">이 절로 가기</button>` : ''}`;
    XP.el.classList.toggle('tap', !!tap);
    XP.el.hidden = false;
    const a = chip.getBoundingClientRect(), p = XP.el.getBoundingClientRect();
    let top = a.bottom + 8; if (top + p.height > innerHeight - 8) top = Math.max(8, a.top - p.height - 8);
    XP.el.style.top = top + 'px'; XP.el.style.left = Math.max(8, Math.min(a.left, innerWidth - p.width - 12)) + 'px';
  }, tap ? 0 : 220);
}
document.addEventListener('mouseover', e => { if (byTouch()) return; const c = e.target.closest && e.target.closest('[data-xp]'); if (c) { if (XP.on !== c) xpArm(c); } else if (XP.on) xpHide(); });
document.addEventListener('focusin', e => { if (byTouch()) return; const c = e.target.closest && e.target.closest('[data-xp]'); if (c) xpArm(c); else if (XP.on) xpHide(); });
document.addEventListener('scroll', () => { if (XP.on) xpHide(); }, true);

/* ---------- 끌어 고르기와 복사: 한 칸(한 역본) 안에서만 고르고, 깨끗한 글로 복사한다 ---------- */
/* 누른 칸만 고를 수 있게 표시한다(나머지 칸·절 번호·역본 이름은 끌어도 잡히지 않는다) */
document.addEventListener('pointerdown', e => {
  if (!(XP.el && XP.el.contains(e.target))) xpHide();   // 손가락으로 띄운 관주 풍선 안([이 절로 가기])을 누를 때는 그대로
  if (TP.el && !TP.el.contains(e.target) && !TP.btn.contains(e.target)) tpHide();   // 칸 바탕색 고르기 밖을 누르면 닫는다
  if (e.button) return;
  const box = $('#verses'); if (!box) return;
  const c = e.target.closest && e.target.closest('#verses [data-col]');
  if (c) box.dataset.pick = c.dataset.col; else delete box.dataset.pick;
});
/* 끌어 고르기: 마우스가 옆 칸·절 번호·대조 줄로 나가도 고른 끝은 처음 누른 칸(같은 역본) 안에서만 움직인다.
   세 번 누르면 그 절(그 칸) 하나만 고른다. */
let SD = null;
const sdEnd = () => { if (SD && SD.t) clearInterval(SD.t); SD = null; };
const caretAt = (x, y) => { if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r && [r.startContainer, r.startOffset]; }
  const p = document.caretPositionFromPoint && document.caretPositionFromPoint(x, y); return p && [p.offsetNode, p.offset]; };
const unitBox = u => $('.t', u) || u;
function dragTo() {
  const { x } = SD, b0 = SD.sc.getBoundingClientRect(), y = SD.sc.id === 'scroll' ? SD.y : Math.max(b0.top + 1, Math.min(b0.bottom - 1, SD.y));   // 분할 보기: 그 칸의 보이는 높이 안에서
  let hit = null, prev = null, next = null;
  for (const u of $$(`#verses [data-col="${SD.col}"]`)) { const r = u.getBoundingClientRect(); if (y < r.top) { next = u; break; } if (y <= r.bottom) { hit = u; break; } prev = u; }
  let f = null;
  if (hit) {
    const r = hit.getBoundingClientRect(), p = caretAt(Math.max(r.left + 1, Math.min(r.right - 1, x)), Math.max(r.top + 1, Math.min(r.bottom - 1, y)));
    if (p && hit.contains(p[0])) f = p; else { const b = unitBox(hit); f = y < r.top + r.height / 2 ? [b, 0] : [b, b.childNodes.length]; }
  } else if (prev) { const b = unitBox(prev); f = [b, b.childNodes.length]; }   // 칸 사이 빈자리: 위 절의 끝
  else if (next) f = [unitBox(next), 0];
  if (f) try { getSelection().setBaseAndExtent(SD.a[0], SD.a[1], f[0], f[1]); } catch (e) {}
}
document.addEventListener('mousedown', e => {
  sdEnd(); if (e.button || byTouch()) return;   // 손가락: 길게 눌러 고르는 기본 글자 고르기를 그대로 쓴다
  const c = e.target.closest && e.target.closest('#verses [data-col]'); if (!c) return;
  if (e.detail === 3) {
    e.preventDefault();
    const r = document.createRange(); r.selectNodeContents(unitBox(c));
    const s = getSelection(); s.removeAllRanges(); s.addRange(r); return;
  }
  if (e.shiftKey && !S.split && S.view === 'read' && !e.target.closest('button')) { e.preventDefault(); return; }   // Shift+누름은 여러 절 선택
  if (e.detail !== 1 || e.shiftKey || e.target.closest('button')) return;
  const a = caretAt(e.clientX, e.clientY); if (!a || !c.contains(a[0])) return;
  e.preventDefault(); getSelection().removeAllRanges();   // 브라우저 스스로 고르기는 막는다: 칸 밖으로 나가면 장 끝까지 잡아 버린다
  SD = { col: c.dataset.col, a, x: e.clientX, y: e.clientY, moved: false, sc: c.closest('.pb') || $('#scroll') };
});
document.addEventListener('mousemove', e => {
  if (!SD) return; if (!(e.buttons & 1)) return sdEnd();
  if (!SD.moved && Math.abs(e.clientX - SD.x) + Math.abs(e.clientY - SD.y) < 4) return;   // 작은 떨림은 그냥 누름
  e.preventDefault(); SD.moved = true; SD.x = e.clientX; SD.y = e.clientY; dragTo();
  if (!SD.t) SD.t = setInterval(() => {   // 위아래 끝에 대고 있으면 천천히 넘겨 준다
    if (!SD) return; const r = SD.sc.getBoundingClientRect(), d = SD.y < r.top + 28 ? -14 : SD.y > r.bottom - 28 ? 14 : 0;
    if (d) { SD.sc.scrollTop += d; dragTo(); }
  }, 40);
});
document.addEventListener('mouseup', sdEnd); window.addEventListener('blur', sdEnd);
/* 고른 글을 다른 프로그램으로 끌어다 놓을 때도 깨끗한 글로 */
document.addEventListener('dragstart', e => {
  if (SD) return e.preventDefault();   // 지금 끌어 고르는 중: 고른 글을 끌어 옮기기로 바뀌지 않게
  const t = selText(); if (t != null && e.dataTransfer) e.dataTransfer.setData('text/plain', t);
});
/* 본문 안에 끌어 고른 글자가 있는가 */
function selIn(box) { const s = getSelection(); return !!(box && s.rangeCount && !s.isCollapsed && s.getRangeAt(0).intersectsNode(box)); }
const dragged = () => selIn($('#verses')) && getSelection().toString().trim().length > 1;   // 손이 떨려 한 글자쯤 잡힌 것은 그냥 누름으로
/* 고른 범위를 복사할 글로: 절마다 한 줄, 절 번호·표시 없이. 한 역본의 절이면 끝에 (창 1:1-3)을 붙인다. */
function selText() {
  const box = $('#verses'); if (!selIn(box)) return null;
  const r = getSelection().getRangeAt(0), pick = box.dataset.pick;
  const units = $$('[data-col]', box).filter(u => (pick == null || u.dataset.col === pick) && r.intersectsNode(u)).map(u => {
    const x = document.createRange(); x.selectNodeContents(u);
    if (u.contains(r.startContainer) && x.comparePoint(r.startContainer, r.startOffset) >= 0) x.setStart(r.startContainer, r.startOffset);
    if (u.contains(r.endContainer) && x.comparePoint(r.endContainer, r.endOffset) <= 0) x.setEnd(r.endContainer, r.endOffset);
    const f = x.cloneContents(); f.querySelectorAll('.nc,.pn,.tag,.badges').forEach(n => n.remove());
    return { col: u.dataset.col, v: +(u.dataset.v || u.closest('[data-v]').dataset.v), text: f.textContent.replace(/\s+/g, ' ').trim() };
  }).filter(u => u.text);
  if (!units.length) return null;
  if (new Set(units.map(u => u.col)).size > 1) return units.map(u => u.text).join('\n');   // 여러 칸에 걸침: 절 표시 없이 줄마다
  const a = units[0].v, z = units[units.length - 1].v, word = units.length === 1 && !/\s/.test(units[0].text);   // 낱말 하나만 고른 때는 절 표시를 붙이지 않는다
  const body = units.map(u => u.text).join('\n'), col = +units[0].col, vid = col === 0 || !CH.cmp[col - 1] ? S.base : CH.cmp[col - 1].ver.vid;   // 화면의 칸 차례(CH.cmp)대로: S.cmp에는 기준 역본과 겹쳐 건너뛴 것이 섞여 있을 수 있다
  return S.copyRef && !word ? fmtAttach(body, fmtRef(S.b, `${S.c}:${a}${z !== a ? '-' + z : ''}`, vid)) : body;
}
document.addEventListener('copy', e => {
  const t = selText(); if (t == null) return;
  e.preventDefault(); e.clipboardData.setData('text/plain', t);
});

/* ---------- 그랜드 종합 주석: 원본 쪽을 그대로 보여 준다 ----------
   이어서 보기(기본): 쪽이 세로로 이어 붙고, 화면 가까이 온 쪽만 만들고 그린다. 한 쪽씩 넘기기(S.grandMode='page'): 쪽 하나만 둔다.
   #gwrap > .gpg[data-p] > canvas (+ 찾은 절이 있는 쪽에 i#gmark). 쪽 높이는 aspect-ratio로 그리기 전에도 자리를 차지한다. */
const G = { p: 0, max: 0, hit: null, hp: 0, wide: false, lib: null, job: 0, ref: '', zoom: 1,   // p: 지금 보는 쪽, hp: 찾은 절이 있는 쪽, zoom: 확대 배율(1~4, PC·터치 공용)
  lo: 0, hi: 0, ar: {}, ar0: 1.43, cw: 0, mode: '', head: '', jt: null, busy: false, pt: 0, raf: 0, ro: null, rt: 0, on: false,
  cap: TOUCH ? 32e6 : 64e6 };   // cap: 한꺼번에 살아 있는 그림 점 수 상한(휴대폰 메모리)
const gScroll = () => S.grandMode !== 'page';
const gPgs = () => { const w = $('#gwrap'); return w ? [...w.children] : []; };
const gPg = p => $(`#gwrap > .gpg[data-p="${p}"]`);
const gW = () => Math.round($('#gwrap').clientWidth * (G.zoom || 1));
const gTop = pg => { const s = $('#side'); return pg.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop; };   // #side 안에서 쪽의 윗자리
function gNew(p) {   // 쪽 자리 하나(그림은 아직 비어 있다)
  const pg = document.createElement('div'); pg.className = 'gpg'; pg.dataset.p = p;
  pg.style.width = gW() + 'px'; pg.style.aspectRatio = `1 / ${G.ar[p] || G.ar0}`;
  pg.innerHTML = '<canvas width="0" height="0"></canvas>'; if (p === G.hp) gMark(pg);
  return pg;
}
function gMark(pg) {   // 찾은 절 표시를 그 절이 있는 쪽 안에 둔다
  const old = $('#gmark'); if (old) old.remove();
  pg = pg || gPg(G.hp); if (!pg || !G.hit || G.hit.yf == null) return;
  const mk = document.createElement('i'); mk.id = 'gmark';
  mk.style.top = `calc(${G.hit.yf * 100}% - 4px)`; mk.style.left = `max(0px, calc(${G.hit.xf * 100}% - 14px))`;
  pg.append(mk);
}
function gFree(pg) { const cv = pg.querySelector('canvas'); if (cv) cv.width = cv.height = 0; pg._w = 0; }   // 그림을 비워 메모리를 돌려준다
/* 화면 위쪽 1/3 지점을 붙잡고 fn을 한 뒤 그 자리로 되돌린다(위에 쪽을 붙이거나 크기가 바뀌어도 보던 자리가 튀지 않게) */
function gHold(fn) {
  const s = $('#side'), line = s.clientHeight / 3, y = s.scrollTop + line, pgs = gPgs(); let a = null;
  for (const pg of pgs) { const t = gTop(pg), h = pg.offsetHeight; if (y < t + h) { a = y < t ? { pg, d: y - t } : { pg, f: (y - t) / h }; break; } }
  if (!a && pgs.length) { const pg = pgs[pgs.length - 1]; a = { pg, d: y - gTop(pg) }; }
  const jt = G.jt != null && Math.abs(s.scrollTop - G.jt) < 1;
  fn();
  if (a && a.pg.isConnected) { const t = gTop(a.pg); s.scrollTop = (a.f != null ? t + a.f * a.pg.offsetHeight : t + a.d) - line; }
  if (jt) G.jt = s.scrollTop;
}
function gSize() {   // 쪽 폭 = #gwrap 폭 × 배율. 바뀌었으면 true
  const w = gW(), pgs = gPgs(), ch = pgs.some(pg => pg.style.width !== w + 'px');
  G.cw = $('#gwrap').clientWidth; pgs.forEach(pg => pg.style.width = w + 'px'); return ch;
}
function gBuild(p) {   // p 쪽(이어서 보기면 그 이웃까지)으로 쪽 자리를 새로 만든다
  clearTimeout(GZ.t); GZ.live = false; GZ.a = null;
  G.job++; G.lo = gScroll() ? Math.max(1, p - 1) : p; G.hi = gScroll() ? Math.min(G.max, p + 1) : p;
  const w = $('#gwrap'); w.textContent = ''; G.cw = w.clientWidth;
  for (let i = G.lo; i <= G.hi; i++) w.append(gNew(i));
}
function gJump(top) {   // 찾은 절 자리(없거나 top이면 쪽 머리)로 곧장 간다
  const s = $('#side'), pg = gPg(G.p); if (!pg) return;
  const bar = $('.gbar'), off = bar ? (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight + 4 : 0;   // 붙어 있는 쪽 머리 띠 밑
  if (!top && G.hit && G.hit.yf != null && G.p === G.hp) {
    s.scrollTop = Math.max(0, gTop(pg) + G.hit.yf * pg.offsetHeight - Math.max(s.clientHeight * 0.3, off + 24));   // 판이 닫혀 낮을 때도 머리 띠에 가리지 않게
    const w = $('#gwrap'), x = G.hit.xf * pg.offsetWidth; if (x < w.scrollLeft + 14 || x > w.scrollLeft + w.clientWidth * 0.6) w.scrollLeft = x - 24;   // 크게 보는 중이면 가로로도 그 절이 보이게
  }
  else s.scrollTop = gScroll() ? Math.max(0, gTop(pg) - off) : 0;
  G.jt = s.scrollTop;
}
function gGo(p) {   // 이어서 보기의 앞·뒤 쪽 단추: 그 쪽 머리로 스크롤
  p = Math.max(1, Math.min(G.max, p)); if (!$('#gwrap')) return;
  if (!gPg(p)) gBuild(p);
  G.p = p; gJump(true); G.jt = null; gUpdate();
}
function gVis(pgs) {   // 화면에 걸친 쪽들의 번호 범위(차례)
  const s = $('#side'), a = s.scrollTop, b = a + s.clientHeight; let i0 = -1, i1 = -1;
  pgs.forEach((pg, i) => { const t = gTop(pg); if (t < b && t + pg.offsetHeight > a) { if (i0 < 0) i0 = i; i1 = i; } });
  return [i0, i1];
}
const gLive = () => gPgs().reduce((n, pg) => { const cv = pg.querySelector('canvas'); return n + (cv ? cv.width * cv.height : 0); }, 0);
function gExtend() {   // 끝에 가까워지면 위·아래로 쪽 자리를 더 붙이고, 너무 멀어진 쪽은 뗀다
  const s = $('#side'), w = $('#gwrap'), vh = s.clientHeight || 800;
  for (let n = 0; n < 8 && G.hi < G.max; n++) { const l = w.lastElementChild; if (gTop(l) + l.offsetHeight - (s.scrollTop + vh) > vh * 1.5) break; w.append(gNew(++G.hi)); }
  for (let n = 0; n < 8 && G.lo > 1; n++) { const f = w.firstElementChild; if (s.scrollTop - gTop(f) > vh * 1.5) break; gHold(() => w.prepend(gNew(--G.lo))); }
  while (w.children.length > 24) {
    const f = w.firstElementChild, l = w.lastElementChild, y = s.scrollTop + vh / 3;
    if (y - gTop(f) > gTop(l) + l.offsetHeight - y) gHold(() => { gFree(f); f.remove(); G.lo++; }); else { gFree(l); l.remove(); G.hi--; }
  }
}
function gWhere() {   // 지금 보는 쪽(화면 위쪽 1/3 지점에 걸친 쪽)과 절 안내
  const s = $('#side'), y = s.scrollTop + s.clientHeight / 3, el = $('#gwhere'); if (!el) return;
  if (gScroll()) for (const pg of gPgs()) if (gTop(pg) + pg.offsetHeight > y) { G.p = +pg.dataset.p; break; }
  const h = G.hit && G.p === G.hp ? G.hit : null;
  el.textContent = `${G.p.toLocaleString()} / ${G.max.toLocaleString()}쪽` + (h ? (h.exact ? ` · ${refStr(S.b, S.c, S.cur || S.v || 1)}` : h.v ? ` · ${refStr(S.b, h.c, h.v)}부터` : ` · ${T.bk[S.b].name} ${h.c}장 첫 쪽`) : '');
}
function gEvict() {   // 보이는 쪽과 바로 이웃만 그림을 남기고, 점 수가 상한을 넘으면 먼 이웃부터 비운다
  const pgs = gPgs(), [a, b] = gVis(pgs); if (a < 0) return;
  pgs.forEach((pg, i) => { if ((i < a - 1 || i > b + 1) && pg._w) gFree(pg); });
  if (gLive() > G.cap) [pgs[a - 1], pgs[b + 1]].forEach(pg => { if (pg && pg._w && gLive() > G.cap) gFree(pg); });
}
function gNext() {   // 다음에 그릴 쪽: 보이는 쪽(1/3 지점에 가까운 차례) → 바로 이웃(점 수에 여유가 있을 때)
  if (GZ.live) return null;   // 배율을 바꾸는 중에는 폭만 따라가고, 멎으면 한 번에 그린다
  const pgs = gPgs(), [a, b] = gVis(pgs); if (a < 0) return null;
  const w = gW(), s = $('#side'), y = s.scrollTop + s.clientHeight / 3, dist = pg => Math.abs(gTop(pg) + pg.offsetHeight / 2 - y);
  for (const pg of pgs.slice(a, b + 1).sort((x, z) => dist(x) - dist(z))) if (!pg._err && pg._w !== w) return pg;
  if (gLive() > G.cap * 0.6) return null;
  for (const pg of [pgs[b + 1], pgs[a - 1]]) if (pg && !pg._err && pg._w !== w) return pg;
  return null;
}
async function gPump() {   // 한 번에 한 쪽씩 차례로 그린다(빠르게 넘기면 지나간 쪽은 건너뛴다)
  if (G.busy) return; G.busy = true;
  try { for (let pg, n = 0; n < 40 && (pg = gNext()); n++) await gDraw(pg); } finally { G.busy = false; }
  gEvict();
}
async function gDraw(pg) {
  const job = G.job, p = +pg.dataset.p, w = gW();
  const waitT = setTimeout(() => pg.classList.add('is-wait'), 150);   // 쪽 그림을 그리는 동안 점
  try {
    if (!G.lib) { await import('./vendor/poly.mjs'); G.lib = await import('./vendor/pdf.min.mjs'); G.lib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.entry.mjs'; }
    const buf = TAURI ? await TAURI.invoke('blob', { sql: 'select pdf from g.pages where p=?', params: [p] }) : await (await fetch('/blob?p=' + p)).arrayBuffer();
    const doc = await G.lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise, page = await doc.getPage(1);   // eval 없이(곧 걸 CSP 대비)
    if (job !== G.job || !pg.isConnected) return doc.destroy();   // 그사이 다른 쪽으로 옮겨 갔으면 버린다
    const v0 = page.getViewport({ scale: 1 }), ar = v0.height / v0.width;
    const k = Math.min(w * Math.min(2, window.devicePixelRatio || 1) * 1.5 / v0.width, Math.sqrt(16e6 / (v0.width * v0.height)));   // 크게 확대해도 그림 한 장이 1,600만 점을 넘지 않게(휴대폰 메모리)
    const vp = page.getViewport({ scale: k }), cv = document.createElement('canvas');
    cv.width = vp.width; cv.height = vp.height;
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; doc.destroy();
    if (job !== G.job || !pg.isConnected) { cv.width = cv.height = 0; return; }
    const old = pg.querySelector('canvas'); pg.replaceChild(cv, old); old.width = old.height = 0; pg._w = w;   // 다 그린 뒤 바꿔 끼워 깜박이지 않게
    if (Math.abs(ar - (G.ar[p] || G.ar0)) > 1e-4) {   // 실제 쪽 비율로 높이를 고친다
      const s = $('#side'), re = p === G.hp && G.jt != null && Math.abs(s.scrollTop - G.jt) < 1;
      G.ar[p] = G.ar0 = ar;
      if (re) { pg.style.aspectRatio = `1 / ${ar}`; gJump(); } else gHold(() => pg.style.aspectRatio = `1 / ${ar}`);
    } else G.ar[p] = ar;
    if (p === G.hp) G.jt = null;
  } catch (e) { pg._err = 1; pg.insertAdjacentHTML('beforeend', `<p class="empty gerr">이 쪽을 열지 못했습니다.<br>${esc(e.message || e)}</p>`); }
  finally { clearTimeout(waitT); pg.classList.remove('is-wait'); }
}
function gUpdate() {   // 스크롤할 때마다: 쪽 자리 붙이기, 쪽 번호, 그리기 예약
  const w = $('#gwrap'); if (!w || !w.clientWidth) return;   // 접혀서 보이지 않는 동안은 그대로 둔다
  if (gScroll()) gExtend();
  gWhere(); gEvict();
  clearTimeout(G.pt); G.pt = setTimeout(gPump, 60);
}
function gWatch(w) {   // 칸 너비가 바뀌면(넓게 보기, 칸 끌기, 창 크기) 보던 자리를 지키며 다시 그린다
  if (!G.on) { G.on = true; $('#side').addEventListener('scroll', () => { if (!G.raf) G.raf = requestAnimationFrame(() => { G.raf = 0; gUpdate(); }); }, { passive: true }); }
  if (G.ro) G.ro.disconnect();
  if (!window.ResizeObserver) return;
  G.ro = new ResizeObserver(() => { clearTimeout(G.rt); G.rt = setTimeout(() => { if (w.isConnected && w.clientWidth && Math.abs(w.clientWidth - G.cw) > 1) drawGrand(true); }, 150); });
  G.ro.observe(w);
}
async function sideGrand(el, tabs, chips, v, job) {
  if (!G.max) G.max = (await q('select max(p) from g.pages'))[0][0];
  const ref = [S.b, S.c, v].join(','), mode = gScroll() ? 'scroll' : 'page', head = tabs + chips; let moved = false;
  if (G.ref !== ref || !G.p) {   // 절이 바뀌면 그 절을 다루는 쪽으로
    let r = [];
    try { r = await q('select p,xf,yf,c,v from g.gidx where b=? and (c<? or (c=? and v<=?)) order by c desc, v desc, p limit 1', [S.b, S.c, S.c, v]);
      if (!r.length) r = await q('select p,xf,yf,c,v from g.gidx where b=? order by c,v limit 1', [S.b]); } catch (e) {}
    if (job !== SJ) return;   // 그 사이에 다른 절을 골랐다(늦게 온 자리로 덮지 않는다)
    G.ref = ref; G.hit = null; G.hp = 0; moved = true;
    if (r.length) { G.p = G.hp = r[0][0]; G.hit = { xf: r[0][1], yf: r[0][2], exact: r[0][3] === S.c && r[0][4] === v, c: r[0][3], v: r[0][4] }; }
    else if (!G.p) G.p = 1;
  }
  if (job !== SJ) return;
  const w = $('#gwrap');
  if (w && el.contains(w) && w.firstElementChild && G.head === head && G.mode === mode && G.p >= G.lo && G.p <= G.hi) {   // 이미 만든 쪽 안이면 다시 만들지 않고 그 자리로만
    if (moved) { gSize(); gMark(); gJump(); gUpdate(); }
    return;
  }
  G.head = head; G.mode = mode;
  el.innerHTML = tabs + `<div class="pane gpane">${chips}
    <div class="gbar"><button class="icon" data-gp="-1" title="앞 쪽"><svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg></button>
      <span id="gwhere"></span><button class="icon" data-gp="1" title="뒤 쪽"><svg viewBox="0 0 24 24"><path d="m9 5 7 7-7 7"/></svg></button>
      <span class="spacer"></span><button class="btn soft gfit" data-gfit hidden title="원래 크기로(두 번 눌러도 됩니다)">원래 크기</button><button class="btn soft" data-gwide>${G.wide ? '좁게 보기' : '넓게 보기'}</button></div>
    ${TOUCH ? `<p class="tip gtip">${gTip()}</p>` : ''}<div class="gwrap" id="gwrap"></div></div>`;
  if (sheetMode() && SH.n === 1) sheetSet(2);   // 휴대폰·탭 세로: 쪽 그림은 판을 크게 올려 본다
  pzWire($('#gwrap')); gWatch($('#gwrap'));
  drawGrand();
}
/* 터치 화면의 쪽 그림 위 안내 한 줄(보기 방식에 맞춰) */
const gTip = () => S.grandMode === 'page' ? '두 손가락으로 벌리면 크게 볼 수 있습니다.' : '두 손가락으로 벌리면 크게, 위로 밀면 다음 쪽이 이어집니다.';
/* 보기 방식(이어서 보기 scroll | 한 쪽씩 page)을 바꾼다. 기본값은 저장하지 않고 지운다(null).
   주석이 열려 있으면 곧바로 다시 그린다 — 절이 그대로면 sideGrand가 G.p(보던 쪽)를 지킨다 */
function grandModeSet(m) {
  m = m === 'page' ? 'page' : 'scroll'; if (S.grandMode === m) return;
  S.grandMode = m; save('grandMode', m === 'page' ? 'page' : null);
  if ($('#gwrap')) side();
}
/* keep: 보던 자리를 지키며 지금 배율·칸 너비로 다시 선명하게 그린다. 없으면 G.p 쪽으로 새로 만들어 찾은 절(없으면 쪽 머리)로 간다 */
function drawGrand(keep) {
  const w = $('#gwrap'); if (!w || !w.clientWidth) return;
  $('[data-gwide]').textContent = G.wide ? '좁게 보기' : '넓게 보기';
  gZoomUi();
  if (keep && w.firstElementChild) {
    const fx = w.scrollWidth > w.clientWidth + 1 ? (w.scrollLeft + w.clientWidth / 2) / w.scrollWidth : 0.5; let ch = false;
    gHold(() => ch = gSize());
    if (ch) w.scrollLeft = fx * w.scrollWidth - w.clientWidth / 2;
  } else { gBuild(G.p); gJump(); }
  gUpdate();
}

/* ---------- 색인: 책과 장 고르기 ---------- */
const CHO = ['ㄱ', 'ㄱ', 'ㄴ', 'ㄷ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅂ', 'ㅅ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const choOf = s => [...s].map(ch => { const k = ch.charCodeAt(0) - 0xAC00; return k >= 0 && k < 11172 ? CHO[Math.floor(k / 588)] : ch; }).join('');
const QW = { r: 'ㄱ', s: 'ㄴ', e: 'ㄷ', f: 'ㄹ', a: 'ㅁ', q: 'ㅂ', t: 'ㅅ', d: 'ㅇ', w: 'ㅈ', c: 'ㅊ', z: 'ㅋ', x: 'ㅌ', v: 'ㅍ', g: 'ㅎ' };
let PK = null;
/* ---------- 사전: 원어 낱말을 우리말 뜻의 가나다순으로 ---------- */
const D = { all: null, cho: 'ㄱ', lang: 'all', text: '', code: null, hits: null, n: 150 };
async function loadDict() {
  if (D.all) return;
  const strip = x => x.replace(/<[^>]*>/g, '').trim();
  D.all = (await q("select code,head,substr(body,1,400) from lexicon where lang='ko'")).map(([code, head, body]) => {
    const p = [...body.matchAll(/<font[^>]*>(.*?)<\/font>/g)].slice(0, 2).map(m => strip(m[1]));
    const pron = (p[0] || '').replace(/[A-Za-z\-\s'`^.,()]+$/, '').trim();
    const mean = (p[1] || '').replace(/\s*[A-Za-z][A-Za-z\s,.'\-();:]*\.?$/, '').replace(/^[\s.,]+|[\s.,]+$/g, '');
    const key = (mean.replace(/^[^가-힣]+/, '') || pron).replace(/\s/g, '');
    const k0 = key.charCodeAt(0) - 0xAC00;
    return { code, head, pron, mean: mean || '(뜻풀이 없음)', key, cho: k0 >= 0 && k0 < 11172 ? CHO[Math.floor(k0 / 588)] : '기타' };
  }).filter(x => /^[가-힣]/.test(x.key) || x.pron).sort((a, b) => a.key.localeCompare(b.key, 'ko') || a.code.localeCompare(b.code));
}
async function viewDict() {
  $('#bar').innerHTML = '<h2>사전</h2>';
  $('#view').innerHTML = `<article class="sheet"><p class="blank">사전을 여는 중입니다${TYPING}</p></article>`;
  await loadDict();
  $('#view').innerHTML = `<article class="sheet"><div class="field">
      <input type="search" id="dq" enterkeyhint="search" placeholder="뜻, 음역, 원어, 번호 (예: 사랑, G26)" title="우리말 뜻, 음역, 원어, 번호로 찾기 (예: 사랑, 로고스, G26)" value="${esc(D.text)}" autocomplete="off">
      <div class="seg">${[['all', '전체'], ['H', '히브리어'], ['G', '헬라어']].map(([k, l]) => `<button data-dlang="${k}" aria-pressed="${D.lang === k}">${l}</button>`).join('')}</div></div>
    <div class="chobar" id="chobar"></div><div id="dlist"></div></article>`;
  drawDict(); side(); if (!TOUCH) $('#dq').focus();   // 터치: 화면 자판이 목록을 가리지 않게
}
async function drawDict() {
  const text = D.text.trim(), byLang = x => D.lang === 'all' || x.code[0] === D.lang;
  let list, title;
  if (text) {
    const t = text.replace(/\s/g, '').toLowerCase(), code = /^[hg]\d+$/i.test(t) ? canon(t.toUpperCase()) : '';
    const viaGloss = new Set(code ? [] : (await q('select distinct code from words where gloss like ? limit 400', ['%' + text + '%'])).map(x => canon(x[0])));
    if (text !== D.text.trim()) return;                    // 그 사이 다른 글자가 입력됨
    const bt = bare(text);
    const rank = x => x.code === code ? 0 : x.key === t ? 1 : x.key.startsWith(t) ? 2 : x.mean.replace(/\s/g, '').includes(t) ? 3 : x.pron.replace(/\s/g, '').startsWith(t) || (bt && bare(x.head) === bt) ? 4 : viaGloss.has(x.code) ? 5 : 9;
    list = D.all.filter(byLang).map(x => [rank(x), x]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    title = `"${esc(text)}" ${list.length.toLocaleString()}개`;
  } else { list = D.all.filter(x => byLang(x) && x.cho === D.cho); title = `${D.cho} ${list.length.toLocaleString()}개`; }
  D.hits = list;
  const chos = [...new Set(CHO), '기타'];
  $('#chobar').innerHTML = chos.map(c => `<button data-cho="${c}" aria-pressed="${!text && c === D.cho}">${c}</button>`).join('');
  $('#dlist').innerHTML = `<p class="sec">${title}</p>` + (list.length ? list.slice(0, D.n).map(x => `<button class="item dic${x.code === D.code ? ' on' : ''}" data-dcode="${x.code}">
      <span class="txt"><b>${esc(x.mean)}</b></span><span class="o ${x.code[0] === 'H' ? 'h' : 'g'}">${esc(x.head)}</span><span class="meta">${esc(x.pron)} · ${x.code}</span></button>`).join('')
    + (list.length > D.n ? `<button class="btn soft" style="margin-top:12px" data-dmore>${(list.length - D.n).toLocaleString()}개 더 보기</button>` : '')
    : '<p class="blank">찾는 낱말이 사전에 없습니다.<br>다른 표현이나 원어 번호로 찾아보세요.</p>');
}

/* ---------- 설정 ---------- */
/* 어디서나 구절 넣기(다른 프로그램에서 "창 1:1" + Ctrl+Enter): 켜고 끄기는 프로그램 쪽에 바로 알린다 */
function quickSet(on) {
  if (!TAURI || OS !== 'windows') return;   // 윈도우 전용
  TAURI.invoke('quick_set', { on }).then(r => { if (on && r === false) toast('어디서나 구절 넣기를 켜지 못했습니다'); }).catch(() => {});
}
/* 구절 넣기 글 모양(quickFmt): 베들레헴 [환경설정]의 성경절 찾기 설정(장절·절·본문 괄호, 출력 형식, 장절을 앞에, 판명 추가)을 본보기로.
   quick.rs의 Fmt·compose와 같은 규칙. 처음 값은 1.2.0과 같은 "본문 (창세기 1:1)". */
const FMT_BR = ['', '()', '[]', '{}', '<>', '『』', '「」', '“”'];
function fmtFix(x) {
  const d = { name: 'full', before: false, refBr: '()', vnum: 'none', vBr: '', bodyBr: '', ver: false, bookLang: 'ver' };
  if (!x || typeof x !== 'object') return d;
  return { name: x.name === 'abbr' ? 'abbr' : 'full', before: x.before === true, refBr: FMT_BR.includes(x.refBr) ? x.refBr : '()',
    vnum: ['none', 'inline', 'lines', 'each'].includes(x.vnum) ? x.vnum : 'none', vBr: FMT_BR.includes(x.vBr) ? x.vBr : '', bodyBr: FMT_BR.includes(x.bodyBr) ? x.bodyBr : '', ver: x.ver === true, bookLang: x.bookLang === 'ko' ? 'ko' : 'ver' };
}
const fmtWrap = (s, br) => br && [...br].length === 2 ? [...br][0] + s + [...br][1] : s;
/* verses: [[장, 절, 본문], …], book: 고른 꼴의 책 이름, label: "1:1-3" 꼴, ver: 역본 이름 */
function fmtCompose(f, book, label, ver, verses) {
  const refs = l => fmtWrap(`${book} ${l}` + (f.ver && ver ? `, ${ver}` : ''), f.refBr);
  const join = (body, r, sep) => f.before ? r + sep + body : body + sep + r;
  const c0 = verses.length ? verses[0][0] : 0, num = (c, v) => fmtWrap(c === c0 ? String(v) : `${c}:${v}`, f.vBr), many = verses.length > 1;
  if (many && f.vnum === 'each') return verses.map(([c, v, t]) => join(fmtWrap(t, f.bodyBr), refs(`${c}:${v}`), ' ')).join('\n');
  if (many && f.vnum === 'lines') return join(fmtWrap(verses.map(([c, v, t]) => `${num(c, v)} ${t}`).join('\n'), f.bodyBr), refs(label), '\n');
  if (many && f.vnum === 'inline') return join(fmtWrap(verses.map(([c, v, t]) => `${num(c, v)} ${t}`).join(' '), f.bodyBr), refs(label), ' ');
  return join(fmtWrap(verses.map(x => x[2]).join(' '), f.bodyBr), refs(label), ' ');
}
/* 앱 안 복사에 쓰는 장절 표시: 책 이름 꼴·괄호·역본 이름은 같은 설정을 따른다 */
/* booknames.tsv: 책번호·언어·이름·약어(탭으로). 약어가 비면 긴 이름을 쓴다. quick.rs도 같은 파일을 읽는다. */
function bnParse(txt) {
  const out = {};
  for (const line of txt.split(/\r?\n/)) {
    if (!line || line[0] === '#') continue;
    const [b, lang, name, abbr] = line.split('\t');
    if (!+b || !lang || !name) continue;
    (out[lang] = out[lang] || {})[+b] = [name.trim(), (abbr || '').trim()];
  }
  return out;
}
/* 역본의 언어(책 이름용): 몽골어 역본은 mn, 영어 역본은 en, 나머지는 한국어. quick.rs의 book_lang과 같게. */
function bnLang(vid) { const x = T.ver[vid]; if (!x) return 'ko'; if (/^몽골/.test(x.name)) return 'mn'; return x.lang === 'en' ? 'en' : 'ko'; }
/* 장절 표시에 쓸 책 이름 */
function bookName(b, vid, abbr) {
  const x = T.bk[b], lang = S.quickFmt.bookLang === 'ko' ? 'ko' : bnLang(vid);
  if (lang === 'en' && x.en) return x.en;   // 영어 약어는 자료에 없어 긴 이름
  const m = lang !== 'ko' && T.bn && T.bn[lang] && T.bn[lang][b];
  if (m) return abbr && m[1] ? m[1] : m[0];
  return abbr ? x.abbr : x.name;
}
function fmtRef(b, label, vid) { const f = S.quickFmt; return fmtWrap(`${bookName(b, vid, f.name === 'abbr')} ${label}` + (f.ver && T.ver[vid] ? `, ${T.ver[vid].name}` : ''), f.refBr); }
function fmtAttach(body, ref) { const f = S.quickFmt, t = fmtWrap(body, f.bodyBr), sep = f.before && body.includes('\n') ? '\n' : ' '; return f.before ? ref + sep + t : t + sep + ref; }
/* 설정 창의 형식 보기: 실제 본문(창 1:1-3)으로 */
async function fmtPreview() {
  const box = $('#fmtPrev'); if (!box) return;
  if (!fmtPreview.vs) {
    const vid = T.ver[S.base] ? S.base : (T.versions.find(x => x.kind === 'text') || {}).vid;
    try { fmtPreview.vid = vid; fmtPreview.vs = (await q('select c,v,t from verses where vid=? and b=1 and c=1 and v<=3 order by v', [vid])).map(([c, v, t]) => [c, v, tidy(t)]); } catch (e) { fmtPreview.vs = []; }
  }
  const vs = fmtPreview.vs; if (!vs.length) { box.hidden = true; return; }
  const f = S.quickFmt, x = T.bk[1], book = f.name === 'abbr' ? x.abbr : x.name, ver = (T.ver[fmtPreview.vid] || {}).name || '';
  const one = fmtCompose(f, book, '1:1', ver, vs.slice(0, 1)), many = fmtCompose(f, book, '1:1-3', ver, vs);
  box.innerHTML = `<div><span class="in">창 1:1</span>${esc(one)}</div><div><span class="in">창 1:1-3</span>${esc(many)}</div>`;
}
/* 구절 넣기 단축키: "ctrl+shift+13"처럼 수식키 + 윈도우 가상 키 번호. 판정은 quick.rs의 combo_ok와 같게 맞춘다(프로그램 쪽이 최종 판정). */
const QK_PRESET = ['ctrl+13', 'shift+13', 'ctrl+shift+13', 'alt+13'];
const QK_MODS = [['ctrl', 'Ctrl'], ['shift', 'Shift'], ['alt', 'Alt'], ['win', 'Win']];
const QK_NAMES = { 8: 'Backspace', 9: 'Tab', 13: 'Enter', 32: 'Space', 33: 'PgUp', 34: 'PgDn', 35: 'End', 36: 'Home', 37: '←', 38: '↑', 39: '→', 40: '↓', 45: 'Insert', 46: 'Delete',
  186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'" };
function qkParse(s) {   // → [수식키 배열, 키 번호] 또는 null
  const p = String(s).toLowerCase().split('+').map(x => x.trim()), last = p.pop(), mods = [];
  for (const m of p) { if (!QK_MODS.some(([k]) => k === m) || mods.includes(m)) return null; mods.push(m); }
  const vk = last === 'enter' ? 13 : /^\d+$/.test(last) ? +last : NaN;
  return Number.isInteger(vk) && vk > 0 && vk <= 255 ? [QK_MODS.map(([k]) => k).filter(k => mods.includes(k)), vk] : null;
}
function qkStr(mods, vk) { return [...QK_MODS.map(([k]) => k).filter(k => mods.includes(k)), vk].join('+'); }
/* 쓸 수 없으면 그 까닭, 쓸 수 있으면 '' */
function qkWhy(mods, vk) {
  if (!mods.length) return 'Ctrl, Shift, Alt 가운데 하나 이상을 함께 눌러 주세요';
  if ([16, 17, 18, 20, 21, 25, 27, 91, 92, 93, 144, 145, 229, 231, 232].includes(vk) || (vk >= 160 && vk <= 165) || vk > 254) return '이 키는 단축키로 쓸 수 없습니다';
  const only = m => mods.length === m.length && m.every(x => mods.includes(x));
  if (only(['shift']) && !(vk === 13 || vk === 45 || (vk >= 112 && vk <= 135))) return 'Shift와 글자 키는 글을 쓸 때 쓰여서 고를 수 없습니다';
  if (only(['ctrl']) && [65, 67, 86, 88, 89, 90].includes(vk)) return '복사·붙여넣기처럼 자주 쓰는 단축키라 고를 수 없습니다';
  if ((mods.includes('alt') && [9, 115, 32].includes(vk)) || (mods.includes('win') && vk === 76) || (only(['ctrl', 'alt']) && vk === 46)) return '윈도우가 쓰는 단축키라 고를 수 없습니다';
  return '';
}
function qkOk(s) { const p = qkParse(s); return !!p && !qkWhy(...p); }
function qkNorm(s) { const p = qkParse(s); return p ? qkStr(...p) : ''; }
function qkClean(list) { const out = []; for (const s of list) { const n = qkNorm(s); if (n && qkOk(n) && !out.includes(n) && out.length < 8) out.push(n); } return out.length ? out : ['ctrl+13']; }
function qkKeyName(vk) {
  if ((vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90)) return String.fromCharCode(vk);
  if (vk >= 96 && vk <= 105) return '숫자판 ' + (vk - 96);
  if (vk >= 112 && vk <= 135) return 'F' + (vk - 111);
  return QK_NAMES[vk] || '키 ' + vk;
}
function qkLabel(s, kbd) {
  const p = qkParse(s); if (!p) return s;
  const parts = [...QK_MODS.filter(([k]) => p[0].includes(k)).map(([, l]) => l), qkKeyName(p[1])];
  return kbd ? parts.map(x => `<kbd>${esc(x)}</kbd>`).join('+') : parts.join('+');
}
function quickKeysSet() {
  if (!TAURI || OS !== 'windows') return;
  TAURI.invoke('quick_keys_set', { keys: S.quickKeys }).catch(() => {});
}
/* 직접 정하기: 누른 조합을 기록한다. Esc는 취소. */
let QK_REC = false;
function qkRecord(on) {
  QK_REC = on;
  if (on) window.addEventListener('keydown', qkCatch, true); else window.removeEventListener('keydown', qkCatch, true);
  if ($('#setBox')) openSettings();
}
function qkCatch(e) {
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return qkRecord(false);
  const vk = e.keyCode;
  if ([16, 17, 18, 91, 92, 93].includes(vk) || e.repeat) return;   // 수식키만 누른 동안은 기다린다
  const mods = []; if (e.ctrlKey) mods.push('ctrl'); if (e.shiftKey) mods.push('shift'); if (e.altKey) mods.push('alt'); if (e.metaKey) mods.push('win');
  const why = qkWhy(mods, vk); if (why) return toast(why);
  const k = qkStr(mods, vk);
  if (!QK_PRESET.includes(k)) { S.quickCustom = k; save('quickCustom', k); }
  if (!S.quickKeys.includes(k)) { S.quickKeys = [...S.quickKeys, k].slice(-8); save('quickKeys', S.quickKeys); quickKeysSet(); }
  toast(qkLabel(k) + ' 단축키를 정했습니다');
  qkRecord(false);
}
/* 설정 창을 다시 그리되 보던 자리를 지킨다 */
function setKeep() { const sc = [$('#setBox'), $('#overlay')].filter(Boolean).map(e => [e, e.scrollTop]); openSettings(); sc.forEach(([e, y]) => { const n = e.id ? $('#' + e.id) : null; if (n) n.scrollTop = y; }); }
function openSettings() {
  const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-set="${k}" data-v="${v}" aria-pressed="${String(S[k]) === String(v)}">${l}</button>`).join('')}</div>`;
  const tog = (k, yes, no) => `<div class="seg"><button data-tog="${k}" data-v="1" aria-pressed="${!!S[k]}">${yes}</button><button data-tog="${k}" data-v="0" aria-pressed="${!S[k]}">${no}</button></div>`;
  const pc = !MOBILE(), qk = pc && !MAC(), sys = OS === 'windows' || OS === 'web' ? '윈도우 설정대로' : '기기 설정대로';
  if (TAURI && qk && !$('#setBox')) TAURI.invoke('quick_keys_get').then(ks => {   // 프로그램이 실제로 쓰는 단축키에 맞춘다
    if (!Array.isArray(ks) || !ks.length || ks.join() === S.quickKeys.join() || !$('#setBox')) return;
    S.quickKeys = qkClean(ks); openSettings();
  }).catch(() => {});
  if (TAURI && qk && !$('#setBox')) TAURI.invoke('quick_get').then(on => {   // 실제로 켜져 있는지 프로그램에 물어 맞춘다
    if (typeof on !== 'boolean' || on === S.quick || !$('#setBox')) return;
    S.quick = on; $$('[data-tog="quick"]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.v === '1') === on)));
  }).catch(() => {});
  $('#overlay').innerHTML = `<div class="dialog" id="setBox" role="dialog" aria-label="설정" style="width:min(620px,92vw)"><h2>설정</h2>
    <div class="set">
      <label>화면 밝기</label>${seg('theme', [['light', '밝게'], ['dark', '어둡게'], ['system', sys]])}
      <label>본문 글꼴</label>${seg('font', Object.entries(FONTS).map(([k, f]) => [k, f[0]]))}
      <label>본문 글자 크기</label><div class="step"><button data-fs="-1" title="작게">−</button><b>${S.fs}px</b><button data-fs="1" title="크게">+</button></div>
      <label>본문 글자 굵기</label>${seg('sw', [[300, '가늘게'], [500, '보통'], [700, '굵게']])}
      <label>줄 간격</label>${seg('lh', [[1.7, '좁게'], [1.95, '보통'], [2.25, '넓게']])}
      <label>원어 글자 크기<small>히브리어와 헬라어</small></label>${seg('os', [[1, '보통'], [1.15, '크게'], [1.3, '아주 크게']])}
    </div>
    <div class="sample"><p class="ko">태초에 하나님이 천지를 창조하시니라</p><p class="cmp en">${S.cmpTag ? '<span class="tag">KJV</span>' : ''}In the beginning God created the heaven and the earth.</p>
      <p class="o"><span class="h" dir="rtl">בְּרֵאשִׁית בָּרָא אֱלֹהִים</span> &nbsp; <span class="g">Ἐν ἀρχῇ ἦν ὁ λόγος</span></p></div>
    <div class="set more">
      <label>대조 역본 이름<small>본문 앞의 KJV 같은 이름표</small></label>${tog('cmpTag', '보이기', '감추기')}
      <label>절 사이 구분선<small>절과 절 사이의 가는 줄</small></label>${tog('vline', '보이기', '감추기')}
      <label>복사할 때 절 표시<small>끌어 고른 본문을 복사할 때</small></label>${tog('copyRef', '붙이기', '붙이지 않기')}
      <p class="tip">예: ${esc(fmtAttach('태초에 하나님이 천지를 창조하시니라', fmtRef(1, '1:1', S.base)))}</p>
      ${TOUCH || sheetMode() ? `<label>낱말을 눌렀을 때<small>휴대폰과 탭 세로 화면</small></label>${tog('tapOpen', '풀이 판 바로 열기', '아래 줄에 뜻만')}
      <p class="tip">"아래 줄에 뜻만"으로 두면 본문을 읽다가 낱말이 눌려도 화면을 가리지 않습니다. 아래 줄을 누르면 풀이 판이 열립니다.</p>` : ''}
      ${T.xref ? `<label>절 아래에 관주<small>지금 읽는 절의 관련 구절</small></label>${tog('xrefShow', '보이기', '감추기')}` : ''}
      ${T.grand ? `<label>그랜드 주석 보기<small>주석의 쪽을 넘기는 방식</small></label>${seg('grandMode', [['scroll', '이어서 보기'], ['page', '한 쪽씩 넘기기']])}
      <p class="tip">${S.grandMode === 'page' ? '한 쪽씩 넘기기: 화살표를 눌러 앞뒤 쪽으로 넘깁니다.' : `이어서 보기: ${TOUCH ? '밀어 올리면' : '아래로 내리면'} 다음 쪽이 이어서 나옵니다.`}</p>` : ''}
      ${qk ? `<label>어디서나 구절 넣기<small>다른 프로그램에서</small></label>${tog('quick', '켜기', '끄기')}
      <label>구절 넣기 단축키<small>여러 개 골라도 됩니다</small></label><div class="qkeys${S.quick ? '' : ' off'}" role="group" aria-label="구절 넣기 단축키">
        ${[...QK_PRESET, ...(S.quickCustom && !QK_PRESET.includes(S.quickCustom) ? [S.quickCustom] : [])].map(k => `<button data-qk="${k}" aria-pressed="${S.quickKeys.includes(k)}">${qkLabel(k)}</button>`).join('')}
        <button class="rec" data-qkrec aria-pressed="${QK_REC}">${QK_REC ? '누를 조합을 지금 누르세요 · Esc 취소' : '직접 정하기'}</button></div>
      <p class="tip">드바림 성경이 켜져 있으면 메모장, 한글, 메신저 어디서든 성경절을 적고 ${S.quickKeys.map(k => qkLabel(k, true)).join(' 또는 ')}를 누를 때 본문으로 바뀝니다. 성경절이 아닌 줄에서는 누른 키가 원래대로 프로그램에 전해집니다.<br>
        <span class="qex"><kbd>창 1:1</kbd> → ${esc(fmtCompose(S.quickFmt, S.quickFmt.name === 'abbr' ? '창' : '창세기', '1:1', '개역한글', [[1, 1, '태초에 하나님이 천지를 창조하시니라']]))}</span></p>` : ''}
      ${pc ? (() => { const F = S.quickFmt, fseg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-qf="${k}" data-v="${v}" aria-pressed="${String(F[k]) === String(v)}">${l}</button>`).join('')}</div>`,
        fsel = k => `<select data-qfsel="${k}" aria-label="괄호">${FMT_BR.map(b => `<option value="${b}"${F[k] === b ? ' selected' : ''}>${b ? esc([...b].join(' ')) : '없음'}</option>`).join('')}</select>`;
        return `<label>넣을 글 모양<small>${qk ? '구절 넣기와 복사에 함께 씁니다' : '본문을 복사할 때 씁니다'}</small></label><div class="fmtbox">
        <div class="fr"><span>책 이름</span>${fseg('name', [['full', '창세기 1:1'], ['abbr', '창 1:1']])}</div>
        <div class="fr"><span>책 이름 언어</span>${fseg('bookLang', [['ver', '역본 언어대로'], ['ko', '언제나 한국어']])}</div>
        <div class="fr"><span>장절 자리</span>${fseg('before', [['false', '본문 뒤에'], ['true', '본문 앞에']])}</div>
        <div class="fr"><span>괄호</span><span class="brs"><em>장절</em>${fsel('refBr')}<em>절 번호</em>${fsel('vBr')}<em>본문</em>${fsel('bodyBr')}</span></div>
        <div class="fr"><span>여러 절일 때</span>${fseg('vnum', [['none', '번호 없이'], ['inline', '절 번호 포함'], ['lines', '절마다 줄 바꾸어'], ['each', '절마다 장절']])}</div>
        <div class="fr"><span>역본 이름</span>${fseg('ver', [['false', '붙이지 않기'], ['true', '붙이기']])}</div>
        <div class="fmtprev" id="fmtPrev" aria-live="polite"></div></div>`; })() : ''}
    </div>
    <div class="bk"><h3>내 기록 백업과 복구</h3><p class="tip">북마크, 형광펜, 성경읽기표, 연구기록, 화면 설정을 파일 하나에 담아 둡니다. ${pc ? '컴퓨터' : '기기'}를 바꿀 때 이 파일로 그대로 옮길 수 있습니다.</p>
      <div class="bkrow"><button class="btn" data-backup>백업 파일 만들기</button><button class="btn soft" data-restore>백업 파일에서 복구</button><input type="file" id="bkfile" accept=".json,application/json" hidden></div><div id="bkmsg" aria-live="polite"></div></div>
    ${updCan() ? `<div class="bk upd"><h3>업데이트</h3><p class="tip">지금 버전은 <b id="updcur">${esc(UPD.cur || '…')}</b>입니다. 인터넷에 연결되어 있으면 새 버전이 나왔을 때 알려 드리고, [지금 업데이트]를 누르실 때에만 내려받습니다. 확인하면서 밖으로 보내는 정보는 없습니다.</p>
      <div class="bkrow"><span class="updlab">${pc ? '프로그램' : '앱'}을 켤 때 새 버전 확인</span>${tog('updAuto', '켜기', '끄기')}<button class="btn soft" data-updnow>지금 확인</button></div><div id="updset" aria-live="polite">${updSetMsg()}</div></div>` : ''}
    <div class="foot"><button class="btn soft" data-setreset>처음 값으로</button><button class="btn" data-close>닫기</button></div></div>`;
  ovShow(); fmtPreview();
}
/* 온라인 업데이트
   PC: 프로그램(update.rs)이 인터넷의 안내문을 받아 서명을 확인하고 { current, version, date, notes, size, newer }를 준다.
   화면은 알리기만 하고, [지금 업데이트]를 눌러야 내려받는다. 내려받은 뒤에는 프로그램이 스스로 다시 켜진다.
   안드로이드: 앱(MainActivity.kt의 updFetch·updInstall)이 안내문과 작은 업데이트 apk를 받아 오고, 서명 확인은 같은 Rust 코드(update_verify)가 한다.
   다 받으면 안드로이드의 설치 화면이 뜨고, 거기서 [업데이트]를 눌러야 바뀐다.
   설정: updAuto(켤 때 확인, 기본 켬), updSkip(알리지 않기로 한 버전). 브라우저 시험: ?upd=new|same|err|fail */
const UPD = { cur: '', info: null, checking: false, busy: false, pct: 0, msg: '', err: '', hide: false, wait: null, sent: false };
const updMock = () => (!TAURI && QS.get('upd')) || '';
const updDroid = () => { const d = TAURI && ANDROID() && window.DvarimAndroid; return d && d.updFetch ? d : null; };
const updCan = () => (!!TAURI && (OS === 'windows' || MAC())) || !!updDroid() || !!updMock();   // 아이폰은 TestFlight·App Store가 한다
/* 안드로이드 앱이 일을 마치면 window.updAndroid(종류, 내용)을 부른다: manifest·ready(끝), none·error(실패), progress(받은 양/전체) */
const updAsk = (start, ms) => new Promise((res, rej) => {
  if (UPD.wait) UPD.wait.rej('다시 시도해 주세요');
  const t = ms && setTimeout(() => { if (UPD.wait === w) { UPD.wait = null; rej('응답이 없습니다. 인터넷 연결을 확인해 주세요'); } }, ms);
  const w = UPD.wait = { res: v => { clearTimeout(t); res(v); }, rej: e => { clearTimeout(t); rej(e); } };
  try { start(); } catch (e) { UPD.wait = null; clearTimeout(t); rej('업데이트 기능을 부르지 못했습니다'); }
});
window.updAndroid = (kind, data) => {
  if (kind === 'progress') { const [g, t] = String(data).split('/'); return updProgress(+g, +t); }
  const w = UPD.wait; if (!w) return; UPD.wait = null;
  if (kind === 'manifest' || kind === 'ready') w.res(data); else w.rej(kind === 'none' ? '업데이트 안내문이 아직 올라와 있지 않습니다' : String(data || '업데이트하지 못했습니다'));
};
const updSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
const updWait = ms => new Promise(res => setTimeout(res, ms));
async function updCall(cmd) {
  const d = updDroid();
  if (d && cmd === 'update_check') {
    const url = await TAURI.invoke('update_source');
    const text = await updAsk(() => d.updFetch(url), 45000);
    return TAURI.invoke('update_verify', { text });
  }
  if (d) { const r = UPD.info; return updAsk(() => d.updInstall(r.url, r.sha256, r.size), 0); }
  if (TAURI) return TAURI.invoke(cmd);
  const m = updMock(); await updWait(250);   // 아래는 브라우저 시험용 가짜 응답
  if (cmd === 'update_check') {
    if (m === 'err') throw '인터넷에 연결하지 못했습니다';
    return { current: '1.3.2', version: m === 'same' ? '1.3.2' : '1.3.3', date: '2026-12-12', size: 22240768, newer: m !== 'same',
      notes: '새 버전이 나오면 알려 주는 온라인 업데이트를 넣었습니다.\n<b>굵게</b> 같은 표시는 글자 그대로 보입니다.' };
  }
  for (let i = 1; i <= 10; i++) { await updWait(80); updProgress(i * 2224076.8, 22240768); if (m === 'fail' && i === 4) throw '내려받다가 연결이 끊겼습니다'; }
  window.UPD_DONE = true;
}
function updProgress(got, total) { UPD.pct = total ? Math.min(100, Math.floor(got / total * 100)) : 0; updPaint(); }
const updSetMsg = () => UPD.checking ? '새 버전이 있는지 확인하고 있습니다…' : UPD.err ? `<span class="err">${esc(UPD.err)}</span>` : UPD.info ? (UPD.info.newer
  ? `새 버전 ${esc(UPD.info.version)}이 나와 있습니다. <button class="btn" data-updopen>내용 보기</button>` : '가장 새 버전을 쓰고 계십니다.') : '';
/* 지금 보이는 것(알림 줄, 업데이트 창, 설정 창의 한 줄)을 상태대로 다시 그린다 */
function updPaint() {
  let bar = $('#updbar');
  const show = UPD.info && UPD.info.newer && !UPD.hide && (UPD.busy || $('#overlay').hidden);
  if (!show) { if (bar) bar.hidden = true; }
  else {
    if (!bar) { bar = document.createElement('div'); bar.id = 'updbar'; bar.className = 'updbar'; bar.setAttribute('role', 'status'); document.body.appendChild(bar); }
    const h = UPD.busy ? `<span>새 버전 ${esc(UPD.info.version)}을 내려받고 있습니다 · ${UPD.pct}%</span>`
      : `<span>드바림 성경 <b>${esc(UPD.info.version)}</b>이 나왔습니다</span><button class="btn" data-updopen>자세히</button><button class="icon" data-updx aria-label="알림 닫기" title="나중에"><svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg></button>`;
    if (bar.dataset.h !== h) { bar.innerHTML = h; bar.dataset.h = h; }
    bar.hidden = false;
  }
  const box = $('#updBox');
  if (box) {
    $('#updprog').hidden = !UPD.busy; $('#updprog i').style.width = UPD.pct + '%';
    $('#updmsg').innerHTML = UPD.busy ? '' : UPD.err ? `<span class="err">${esc(UPD.err)}</span>` : UPD.sent ? '설치 화면에서 [업데이트]를 눌러 주세요. 설치 화면이 보이지 않으면 [지금 업데이트]를 한 번 더 눌러 주세요.' : '';
    $$('#updBox [data-updgo], #updBox [data-updskip]').forEach(b => b.disabled = UPD.busy);
    busy($('#updBox [data-updgo]'), UPD.busy);
    updSteps();
  }
  const set = $('#updset'); if (set) set.innerHTML = updSetMsg();
  const cur = $('#updcur'); if (cur && UPD.cur) cur.textContent = UPD.cur;
}
/* 4, 11. 업데이트 창의 쌓이는 단계: 내려받는 중(도는 표시) → 받았습니다(체크가 그려짐) → 설치 화면을 띄웠습니다.
   진행률이 바뀔 때마다 불리므로 줄 수가 바뀔 때만 새로 그리고, 나머지는 글만 바꾼다(움직임이 되풀이되지 않게) */
function updSteps() {
  const box = $('#updsteps'); if (!box) return;
  const rows = UPD.busy ? [['run', `내려받는 중 · ${UPD.pct}%`]] : UPD.sent ? [['ok', '내려받았습니다'], ['ok', '설치 화면을 띄웠습니다']] : [];
  const key = rows.map(r => r[0]).join(',');
  if (box.dataset.k === key) { const last = box.lastElementChild; if (last && rows.length) $('.ut', last).textContent = rows[rows.length - 1][1]; return; }
  box.dataset.k = key;
  box.innerHTML = rows.map(([k, t], i) => `<div class="ustep is-new" style="animation-delay:${i * 120}ms">${k === 'run' ? SMARK_RUN : SMARK_OK}<span class="ut">${esc(t)}</span></div>`).join('');
}
/* manual: [지금 확인]을 누른 경우. 저절로 확인할 때는 실패해도 조용히 넘어간다. */
async function updCheck(manual) {
  if (!updCan() || UPD.checking || UPD.busy) return;
  UPD.checking = true; UPD.err = ''; updPaint();
  try {
    const r = await updCall('update_check');
    UPD.info = r; UPD.cur = r.current || UPD.cur;
    if (manual) UPD.hide = false;
    else if (r.newer && S.updSkip === r.version) UPD.hide = true;   // 알리지 않기로 한 버전은 저절로는 띄우지 않는다
  } catch (e) { UPD.info = null; if (manual) UPD.err = String((e && e.message) || e); }
  UPD.checking = false; updPaint();
}
function updOpen() {
  const r = UPD.info; if (!r || !r.newer) return;
  $('#overlay').innerHTML = `<div class="dialog" id="updBox" role="dialog" aria-label="새 버전" style="width:min(560px,92vw)"><h2>드바림 성경 ${esc(r.version)}</h2>
    <p class="lead">지금 버전 ${esc(r.current)}${r.date ? ' · ' + esc(r.date) : ''}${r.size ? ' · ' + updSize(r.size) : ''}</p>
    ${r.notes ? `<div class="updnotes">${esc(r.notes)}</div>` : ''}
    <p class="tip">성경 자료와 내 기록(북마크, 형광펜, 성경읽기표, 연구기록, 설정)은 그대로 둡니다. ${ANDROID() ? '다 받으면 설치 화면이 뜹니다. 거기서 [업데이트]를 누르면 바뀝니다. 처음에는 "이 출처의 앱 설치"를 허용해 달라고 물을 수 있습니다.' : '다 받으면 프로그램이 저절로 다시 켜집니다.'}</p>
    <div class="updprog" id="updprog" hidden><i></i></div><div class="usteps" id="updsteps"></div><div id="updmsg" aria-live="polite"></div>
    <div class="foot"><button class="btn soft" data-updskip>이 버전은 알리지 않기</button><span class="updbtns"><button class="btn soft" data-close>나중에</button><button class="btn" data-updgo>지금 업데이트</button></span></div></div>`;
  ovShow(); updPaint();
}
async function updApply() {
  if (UPD.busy || !UPD.info) return;
  UPD.busy = true; UPD.pct = 0; UPD.err = ''; UPD.hide = false; UPD.sent = false; updPaint();
  let off = null;
  try {
    if (TAURI && window.__TAURI__.event) off = await window.__TAURI__.event.listen('update-progress', ev => updProgress(ev.payload.got, ev.payload.total));
    await updCall('update_apply');   // PC: 잘되면 프로그램이 꺼졌다가 새 버전으로 다시 켜진다. 안드로이드: 설치 화면이 떴다
    UPD.sent = ANDROID();
  } catch (e) {
    UPD.err = String((e && e.message) || e);
    if (!$('#updBox')) toast('업데이트하지 못했습니다: ' + UPD.err);
  }
  if (off) off();
  UPD.busy = false; updPaint();
}
function updStart() {
  if (!updCan()) return;
  if (TAURI && window.__TAURI__.app) window.__TAURI__.app.getVersion().then(v => { UPD.cur = UPD.cur || v; updPaint(); }).catch(() => {});
  else if (updMock()) UPD.cur = '1.3.2';
  setTimeout(() => { if (S.updAuto) updCheck(false); }, updMock() ? 300 : 4000);
  setInterval(() => { if (S.updAuto && !(UPD.info && UPD.info.newer)) updCheck(false); }, 6 * 3600 * 1000);   // 켜 둔 채 오래 쓰는 경우
}
/* 겹침 창 열기·닫기: 터치 기기에서는 안드로이드 뒤로 단추로도 닫힌다. pop: 뒤로 단추로 닫힘 */
function ovShow() {
  const ov = $('#overlay');
  if (ov.hidden) { ov.classList.add('ovin'); clearTimeout(ovShow.t); ovShow.t = setTimeout(() => ov.classList.remove('ovin'), 320); }   // 올라오는 움직임은 처음 열 때만
  ov.hidden = false; lyOpen('ov', () => closeOverlay(true)); updPaint();
}
function closeOverlay(pop) { if (QK_REC) { QK_REC = false; window.removeEventListener('keydown', qkCatch, true); } $('#overlay').hidden = true; $('#overlay').innerHTML = ''; PK = null; if (!pop) lyClosed('ov'); updPaint(); }
function openPicker() { PK = { typed: '', b: 0 }; drawPicker(); ovShow(); const on = $('.pk .grid .on'); if (on) on.scrollIntoView({ block: 'nearest' }); }   // 지금 읽는 책이 보이게
/* 책과 장 고르기. 휴대폰에서는 화면 전체 목록 + 아래쪽 초성 자판(토브성경처럼). 감싼 칸(pklist·pkkeys)은 PC 모양을 바꾸지 않는다. */
function drawPicker() {
  const list = T.books.filter(x => choOf(x.name).startsWith(PK.typed));
  if (PK.typed && list.length === 1 && !PK.b) PK.b = list[0].b;
  let h = `<div class="dialog pk" role="dialog" aria-label="책과 장 고르기"><h2>${PK.b ? T.bk[PK.b].name + ' 몇 장으로 갈까요?' : '어느 책으로 갈까요?'}</h2>`;
  if (PK.b) h += `<div class="pklist"><div class="grid nums">${Array.from({ length: T.bk[PK.b].chapters }, (_, i) => `<button data-pc="${i + 1}" class="${PK.b === S.b && i + 1 === S.c ? 'on' : ''}">${i + 1}</button>`).join('')}</div></div>
      <div class="pkfoot"><button class="btn soft" data-pback>다른 책 고르기</button><button class="btn pkx" data-close>닫기</button></div>`;
  else {
    h += `<div class="pkkeys"><div class="keys">${'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ'.split('').map(k => `<button data-key="${k}">${k}</button>`).join('')}<button data-key="del" title="지우기" aria-label="지우기">←</button><span class="typed">${PK.typed}</span><button class="pkx" data-close>닫기</button></div>
      <p class="lead" style="margin:0">책 이름의 첫소리를 차례로 누르세요. ${TOUCH ? '' : '자판으로도 됩니다. '}예: ㅊㅅ 창세기</p></div><div class="pklist">`;
    let sec = '';
    for (const x of list) { if (x.section !== sec || x.b === 40) { if (sec) h += '</div>'; sec = x.section; h += `<div class="sec">${x.b < 40 ? '구약' : '신약'} · ${sec}</div><div class="grid">`; } h += `<button data-pb="${x.b}" class="${x.b === S.b ? 'on' : ''}">${x.name}<small>${x.chapters}장</small></button>`; }
    h += (list.length ? '</div>' : '<p class="blank">맞는 책이 없습니다. ← 로 지워 보세요.</p>') + '</div>';
  }
  $('#overlay').innerHTML = h + '</div>';
}
/* 베들레헴의 직접입력 규칙: "24" 절, "5:" 장, "5:3" 장절, "창", "창 5", "창 5:3" */
function parseRef(text) {
  const s = text.trim().replace(/\s+/g, ''); if (!s) return null;
  let b = S.b, rest = s;
  const names = T.books.flatMap(x => [[x.name, x.b], [x.abbr, x.b]]).sort((x, y) => y[0].length - x[0].length);
  const hit = names.find(([n]) => s.startsWith(n));
  if (hit) { b = hit[1]; rest = s.slice(hit[0].length); if (!rest) return [b, 1, 1]; }
  let m;
  if ((m = rest.match(/^(\d+)\D+(\d+)$/))) return [b, +m[1], +m[2]];
  if ((m = rest.match(/^(\d+)\D+$/))) return [b, +m[1], 1];
  if ((m = rest.match(/^(\d+)$/))) return hit ? [b, +m[1], 1] : [b, S.c, +m[1]];
  return null;
}

/* ---------- 역본 고르기 ---------- */
function openVersions(mode, slot) {   // mode: base 기준 역본, cmp 대조 역본들, slot 분할 보기의 한 칸(slot = 그 칸의 역본)
  const groups = [['ko', '한국어'], ['orig', '원문'], ['en', '영어'], ['etc', '그 밖의 언어']];
  const list = T.versions.filter(x => x.kind === 'text' && (mode !== 'add' || (x.vid !== S.base && !S.cmp.includes(x.vid)))), one = mode !== 'cmp', on = x => mode === 'base' ? x.vid === S.base : mode === 'slot' ? x.vid === slot : mode === 'add' ? false : S.cmp.includes(x.vid);
  $('#overlay').innerHTML = `<div class="dialog vers"><h2>${mode === 'base' ? '기준 역본을 고르세요' : mode === 'slot' ? `"${esc(T.ver[slot].name)}" 칸에 볼 역본을 고르세요` : mode === 'add' ? '새 칸에 볼 역본을 고르세요' : '함께 볼 역본을 고르세요 (최대 8개)'}</h2>
    ${groups.map(([g, label]) => { const xs = list.filter(x => x.lang === g); return xs.length ? `<div class="sec">${label}</div><div class="vlist">${xs.map(x => `<label><input type="${one ? 'radio' : 'checkbox'}" name="ver" value="${x.vid}" ${on(x) ? 'checked' : ''}>${esc(x.name)}${x.tagged ? ' <small style="color:var(--faint)">원어 연결</small>' : ''}</label>`).join('')}</div>` : ''; }).join('')}
    <div class="form"><div class="row">${mode === 'slot' ? `<button class="btn soft" data-slotdel="${slot}" style="margin-right:auto">이 칸 빼기</button>` : ''}<button class="btn soft" data-close>닫기</button><button class="btn" data-versave="${mode}"${mode === 'slot' ? ` data-slotv="${slot}"` : ''}>적용</button></div></div></div>`;
  ovShow();
}

/* ---------- 검색 ---------- */
async function viewSearch() {
  const hist = await q('select q from u.history order by at desc limit 8');
  $('#bar').innerHTML = '<h2>검색</h2>';
  $('#view').innerHTML = `<article class="sheet wide"><div class="field">
      <input type="search" id="sq" enterkeyhint="search" placeholder="낱말, 구절(행 2:14), 원어 번호(G26)" title="낱말, 여러 구절(행 2:14, 36-47), 원어 번호(G3056)로 찾기" value="${esc(S.search.text)}" autocomplete="off">
      <select id="sv">${T.versions.filter(x => x.kind === 'text').map(x => `<option value="${x.vid}" ${x.vid === S.search.vid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <select id="sr">${[['all', '성경 전체'], ['ot', '구약'], ['nt', '신약'], ['book', T.bk[S.b].name]].map(([k, l]) => `<option value="${k}" ${k === S.search.range ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="btn" id="sgo">찾기</button></div>
    <div class="chips" id="shist">${hist.map(([x]) => `<button class="chip" data-hist="${esc(x)}">${esc(x)}</button>`).join('')}</div>
    <div id="sres"></div></article>`;
  if (!TOUCH || !S.search.text) $('#sq').focus(); if (S.search.text) runSearch();
}
/* 여러 구절 모아 보기: "행 2:14, 36-47"처럼 적으면 그 절들을 한 화면에 모은다 */
function gatherRefs(text) {
  const s = String(text).trim(); if (!/\d/.test(s) || /^[gh]\d+[a-z]?$/i.test(s)) return null;
  return presParse(s) || (/^[\d\s:.,;~∼～–—-]+$/.test(s) && /[:.]/.test(s) ? presParse(T.bk[S.b].abbr + ' ' + s) : null);
}
let GA = null;
async function gatherShow(box, text, refs, vid) {
  const groups = [];
  for (const e of refs) {
    const rows = (await q('select v,t from verses where vid=? and b=? and c=? and v>=? and v<=? order by v', [vid, e.b, e.c, e.v, e.e || 9999])).map(([v, t]) => [v, tidy(t)]).filter(x => x[1]);
    const a = rows.length ? rows[0][0] : e.v, z = rows.length ? rows[rows.length - 1][0] : e.v;
    groups.push({ b: e.b, c: e.c, rows, label: `${e.c}:${a}${z > a ? '-' + z : ''}` });
  }
  const n = groups.reduce((s, g) => s + g.rows.length, 0); GA = { groups, vid };
  box.innerHTML = `<div class="gath"><div class="ghead"><p class="count">구절 모아 보기 · ${groups.length > 1 ? groups.length + '곳, ' : ''}${n.toLocaleString()}절 · ${esc(T.ver[vid].name)}</p>${n ? '<button class="btn soft" data-gcopy>모두 복사</button>' : ''}</div>
    ${groups.map(g => `<section class="gg"><h3><button data-go="${g.b},${g.c},${g.rows.length ? g.rows[0][0] : 1}" title="읽기 화면에서 이 자리 보기">${T.bk[g.b].name} ${g.label}</button></h3>
      ${g.rows.length ? g.rows.map(([v, t]) => `<p class="gv" data-go="${g.b},${g.c},${v}"><b>${v}</b>${esc(t)}</p>`).join('') : '<p class="blank" style="padding:8px 0;text-align:left">이 역본에는 이 구절의 본문이 없습니다.</p>'}</section>`).join('')}
    <p class="tip">절을 누르면 읽기 화면의 그 자리로 갑니다.</p></div>`;
  arrive(box);
}
async function runSearch() {
  const text = $('#sq').value.trim(); S.search = { text, vid: +$('#sv').value, range: $('#sr').value };
  const box = $('#sres'); if (!text) { box.innerHTML = ''; return; }
  q('insert into u.history(q,at) values(?,?) on conflict(q) do update set at=excluded.at', [text, now()]);
  const refs = gatherRefs(text); if (refs) return gatherShow(box, text, refs, S.search.vid);
  const waitT = setTimeout(() => { box.innerHTML = `<div class="mwait">${TYPING}</div>`; }, 250);   // 오래 걸리면 점
  const [lo, hi] = { all: [1, 66], ot: [1, 39], nt: [40, 66], book: [S.b, S.b] }[S.search.range], vid = S.search.vid;
  let rows, total, words = [], note = '';
  if (/^[HG]\d+$/i.test(text)) {
    const code = canon(text.toUpperCase()), codes = [code, ...(T.rev[code] || [])], ph = codes.map(() => '?').join(',');
    const tv = T.ver[vid].tagged || (T.versions.find(x => x.kind === 'tagged' && x.lang === 'ko') || T.versions.find(x => x.kind === 'tagged')).vid;
    const from = `from occ o where o.code in (${ph}) and o.vid=? and o.b between ? and ? group by o.b,o.c,o.v`;
    total = (await q(`select count(*) from (select 1 ${from})`, [...codes, tv, lo, hi]))[0][0];
    rows = await q(`select o.b,o.c,o.v,(select t from verses where vid=? and b=o.b and c=o.c and v=o.v) ${from} order by o.b,o.c,o.v limit 500`, [vid, ...codes, tv, lo, hi]);
    note = `원어 번호 ${code}가 쓰인 절`;
  } else {
    words = text.split(/\s+/).filter(Boolean);
    const run = async (where, ps) => [(await q(`select count(*) from verses where vid=? and b between ? and ? and ${where}`, [vid, lo, hi, ...ps]))[0][0],
      await q(`select b,c,v,t from verses where vid=? and b between ? and ? and ${where} order by b,c,v limit 500`, [vid, lo, hi, ...ps])];
    [total, rows] = await run(words.map(() => 't like ?').join(' and '), words.map(w => `%${w}%`));
    if (!total) { [total, rows] = await run("replace(t,' ','') like ?", [`%${words.join('')}%`]); if (total) { note = '띄어쓰기를 무시하고 찾은 결과'; words = []; } }
  }
  const hl = t => { let s = esc(tidy(t)); for (const w of words) s = s.split(esc(w)).join(`<mark>${esc(w)}</mark>`); return s; };
  let hits = 0; if (words.length) for (const r of rows) for (const w of words) hits += (r[3] || '').split(w).length - 1;
  clearTimeout(waitT); arrive(box);
  box.innerHTML = total ? `<p class="count">${note ? note + ' · ' : ''}${total.toLocaleString()}절${words.length && total <= 500 ? `, 찾은 말 ${hits.toLocaleString()}번` : ''}${total > rows.length ? ` (처음 ${rows.length}절만 표시)` : ''}</p>
    ${rows.map(([b, c, v, t]) => `<button class="item" data-go="${b},${c},${v}"><span class="ref">${refStr(b, c, v)}</span><span class="txt">${hl(t)}</span><span></span></button>`).join('')}`
    : `<p class="blank">"${esc(text)}"에 맞는 절이 없습니다.<br>낱말을 줄이거나 다른 역본에서 찾아보세요.</p>`;
}

/* ---------- 북마크 ---------- */
async function viewMarks() {
  const rows = await q('select m.id,m.b,m.c,m.v,m.at,(select t from verses where vid=? and b=m.b and c=m.c and v=m.v) from u.bookmarks m order by m.at desc', [S.base]);
  $('#bar').innerHTML = '<h2>북마크</h2>';
  $('#view').innerHTML = `<article class="sheet wide">${rows.length ? `<p class="count">${rows.length}절</p>` + rows.map(([id, b, c, v, at, t]) =>
    `<div class="item" style="cursor:pointer" data-go="${b},${c},${v}"><span class="ref">${refStr(b, c, v)}</span><span class="txt">${esc(tidy(t))}</span><span class="meta">${day(at)} <button class="del" data-delmark="${id}">삭제</button></span></div>`).join('')
    : '<p class="blank">아직 북마크가 없습니다.<br>성경을 읽다가 절 번호 아래의 북마크 표를 눌러 보세요.</p>'}</article>`;
}
/* 절 복사: 손가락 화면에서 대조 역본이 있으면 어느 역본을 복사할지 먼저 묻는다(한국어만·영어만·모두) */
let CP = null;
function copyAsk(vv, label, ref) {
  const cols = [{ vid: S.base, t: CH.plain }, ...CH.cmp.map(x => ({ vid: x.ver.vid, t: x.plain }))].filter(c => vv.some(k => c.t[k]));
  const text = c => { const body = vv.map(k => tidy(c.t[k] || '')).filter(Boolean).join('\n'); return ref ? fmtAttach(body, fmtRef(S.b, label, c.vid)) : body; };
  CP = { cols, text, n: vv.length };
  if (!(TOUCH || sheetMode()) || cols.length < 2) return copyDo('0');
  $('#overlay').innerHTML = `<div class="dialog bs" role="dialog" aria-label="복사할 본문"><h2>복사할 본문</h2><p class="tip">${esc(T.bk[S.b].name)} ${label}</p>
    <div class="cplist">${cols.map((c, i) => `<button class="btn soft" data-copysel="${i}">${esc(T.ver[c.vid].name)}</button>`).join('')}<button class="btn" data-copysel="all">모두 함께</button></div>
    <div class="foot"><span></span><button class="btn soft" data-close>닫기</button></div></div>`;
  ovShow();
}
async function copyDo(sel) {
  if (!CP || !CP.cols.length) return; const { cols, text, n } = CP; CP = null;
  const t = sel === 'all' ? cols.map(text).join('\n\n') : text(cols[+sel] || cols[0]);
  if (!$('#overlay').hidden) closeOverlay();
  try { await navigator.clipboard.writeText(t); toast(n > 1 ? `${n}절을 복사했습니다` : '복사했습니다'); } catch (err) { toast('복사하지 못했습니다'); }
}
/* 북마크 표와 목록(토브성경처럼): 절 번호 아래의 표로 담고, 본문 왼쪽 가장자리의 표를 누르면 담아 둔 절이 뜬다 */
async function toggleMark(v) {
  if (CH.marks.has(v)) { await q('delete from u.bookmarks where b=? and c=? and v=?', [S.b, S.c, v]); CH.marks.delete(v); toast('북마크를 지웠습니다'); }
  else { await q('insert or ignore into u.bookmarks(b,c,v,at) values(?,?,?,?)', [S.b, S.c, v, now()]); CH.marks.add(v); toast('북마크에 담았습니다'); }
  redraw(v);
  if ($('#bmpop') && !$('#bmpop').hidden) bmOpen();
}
async function bmOpen() {
  const rows = await q('select id,b,c,v from u.bookmarks order by at desc');
  let p = $('#bmpop'); if (!p) { p = document.createElement('div'); p.id = 'bmpop'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', '북마크 목록'); $('#bmwrap').append(p); }
  p.innerHTML = `<div class="bmhead">북마크${rows.length ? `<span>${rows.length}절</span>` : ''}<button class="bmclose" data-bmclose aria-label="북마크 목록 닫기" title="닫기"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button></div>` + (rows.length ? `<div class="bmlist">${rows.map(([id, b, c, v]) => `<div class="bmrow"><button data-go="${b},${c},${v}">${refStr(b, c, v)}</button><button class="bmx" data-bmdel="${id}" aria-label="${refStr(b, c, v)} 북마크 지우기" title="지우기"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 8 8 8M16 8l-8 8"/></svg></button></div>`).join('')}</div>
    <div class="bmfoot">${holdHtml('data-bmclear title="북마크를 모두 지웁니다. 길게 눌러 주세요"', '모두 지우기')}</div>` : `<p class="bmnone">아직 담아 둔 절이 없습니다.<br>${S.split ? '[함께 읽기]에서 절' : '절'} 번호 아래의 ${IC_BM} 표를 누르면 여기에 모입니다.</p>`);
  const was = !p.hidden && p.classList.contains('m-bm'), kb = document.activeElement === $('#bmtab'); p.hidden = false; p.classList.add('m-bm'); if (!was && kb) $('.bmclose', p).focus({ preventScroll: true });   // 표가 사라지니 초점은 닫기로
  $('#bmtab').setAttribute('aria-expanded', 'true'); lyOpen('bm', () => bmHide(true));
}
function bmHide(pop) { const p = $('#bmpop'); if (!p || p.hidden) return; const back = p.contains(document.activeElement); p.hidden = true; if (back) $('#bmtab').focus({ preventScroll: true }); $('#bmtab').setAttribute('aria-expanded', 'false'); if (!pop) lyClosed('bm'); }

/* ---------- 성경읽기표 ---------- */
const RMAX = 6, RNAME = ['', '한 번', '두 번', '세 번', '네 번', '다섯 번', '여섯 번 이상'];
let RMODE = 1;   // 읽기표에서 누를 때: 1 한 번 더 읽음, -1 하나 줄이기
/* 읽기 일정: 책순(1,189장을 365일에, 하루 분량은 절 수가 고르게)과 두 갈래(PLAN2) 두 가지 */
const PLN = { tab: 'chart', start: '', days: null, jump: true, kind: 'book', start2: '', days2: null };
const planTabs = () => `<div class="seg"><button data-ptab="chart" aria-pressed="${PLN.tab !== 'sched'}">읽기표</button><button data-ptab="sched" aria-pressed="${PLN.tab === 'sched'}">읽기 일정</button></div>`;
async function planDays() {
  if (PLN.days) return PLN.days;
  const ko = T.versions.find(x => x.kind === 'text' && x.name === '개역한글') || T.ver[S.base], n = {};
  for (const [b, c, k] of await q('select b,c,count(*) from verses where vid=? group by b,c', [ko.vid])) n[b + ':' + c] = k;
  const chs = []; for (const x of T.books) for (let c = 1; c <= x.chapters; c++) chs.push([x.b, c, n[x.b + ':' + c] || 26]);
  let left = chs.reduce((s, x) => s + x[2], 0), i = 0; const days = [];
  for (let d = 365; d >= 1; d--) {
    const quota = left / d, one = []; let sum = 0;
    while (i < chs.length && chs.length - i > d - 1 && (!one.length || sum + chs[i][2] / 2 <= quota)) { one.push([chs[i][0], chs[i][1]]); sum += chs[i][2]; i++; }
    left -= sum; days.push(one);
  }
  return PLN.days = days;
}
/* 1년 2독 도전(두 갈래 일정): 에이레가 준 "2027 대학선교부 임원 성경읽기표"를 그대로 옮김(2026-12-06 ~ 2027-11-30, 360일).
   구약은 책순으로 한 줄, 신약(행·계·서신·복음서)과 시편이 다른 한 줄. ';'는 날, '|'는 갈래, ','는 한 갈래 안의 여러 책. */
const PLAN2 = { start: '2026-12-06', name: '2027 대학선교부 임원 성경읽기표',
  data: '창 1-2|행 1-2;창 3-4|행 3-4;창 5-6|행 5-6;창 7-8|행 7-8;창 9-10|행 9-10;창 11-12|행 11-12;창 13-14|행 13-14;창 15-16|행 15-16;창 17-18|행 17-18;창 19-20|행 19-20;창 21-22|행 21-22;창 23-24|행 23-24;창 25-26|행 25-26;창 27-28|행 27-28;창 29-30|계 1-2;창 31-32|계 3-4;창 33-34|계 5-6;창 35-36|계 7-8;창 37-38|계 9-10;창 39-40|계 11-12;창 41-42|계 13-14;창 43-44|계 15-16;창 45-46|계 17-18;창 47-48|계 19-20;창 49-50|계 21-22;출 1-4|;출 5-8|;출 9-12|;출 13-16|;출 17-18|롬 1-2;출 19-20|롬 3-4;출 21-22|롬 5-6;출 23-24|롬 7-8;출 25-26|롬 9-10;출 27-28|롬 11-12;출 29-30|롬 13-14;출 31-32|롬 15-16;출 33-34|고전 1-2;출 35-36|고전 3-4;출 37-38|고전 5-6;출 39-40|고전 7-8;레 1-2|고전 9-10;레 3-4|고전 11-12;레 5-6|고전 13-14;레 7-8|고전 15-16;레 9-10|고후 1-2;레 11-12|고후 3-4;레 13-14|고후 5-6;레 15-16|고후 7-8;레 17-18|고후 9-10;레 19|고후 11-13;레 20-21|갈 1-2;레 22-23|갈 3-4;레 24-25|갈 5-6;레 26|엡 1-3;레 27|엡 4-6;민 1-2|빌 1-2;민 3-4|빌 3-4;민 5-6|골 1-2;민 7-8|골 3-4;민 9-10|살전 1-2;민 11|살전 3-5;민 12|살후 1-3;민 13|딤전 1-3;민 14|딤전 4-6;민 15-16|딤후 1-2;민 17-18|딤후 3-4;민 19|딛 1-3;민 20-22|몬 1;민 23-24|히 1-2;민 25-26|히 3-4;민 27|히 5-7;민 28|히 8-10;민 29|히 11-13;민 30-31|약 1-2;민 32|약 3-5;민 33-34|벧전 1-2;민 35|벧전 3-5;민 36|벧후 1-3;신 1-2|요일 1-2;신 3|요일 3-5;신 4-6|요이 1;신 7-9|요삼 1;신 10-12|유 1;신 13-15|마 1;신 16-18|마 2;신 19-21|마 3;신 22-24|마 4;신 25-27|마 5;신 28-30|마 6;신 31-33|마 7;신 34, 수 1-2|마 8;수 3-4|마 9;수 5-6|마 10;수 7-8|마 11;수 9-10|마 12;수 11-12|마 13;수 13-14|마 14;수 15-16|마 15;수 17-18|마 16;수 19-20|마 17;수 21-22|마 18;수 23-24|마 19;삿 1-2|마 20;삿 3-4|마 21;삿 5-6|마 22;삿 7-8|마 23;삿 9-10|마 24;삿 11-12|마 25;삿 13-14|마 26;삿 15-16|마 27;삿 17-18|마 28;삿 19-21|막 1;룻 1-2|막 2;룻 3-4|막 3;삼상 1-2|막 4;삼상 3-4|막 5;삼상 5-6|막 6;삼상 7-8|막 7;삼상 9-10|막 8;삼상 11-12|막 9;삼상 13-14|막 10;삼상 15-16|막 11;삼상 17-18|막 12;삼상 19-20|막 13;삼상 21-22|막 14;삼상 23-24|막 15;삼상 25-26|막 16;삼상 27-28|눅 1;삼상 29-31|눅 2;삼하 1-2|눅 3;삼하 3-4|눅 4;삼하 5-6|눅 5;삼하 7-8|눅 6;삼하 9-10|눅 7;삼하 11-12|눅 8;삼하 13-14|눅 9;삼하 15-16|눅 10;삼하 17-18|눅 11-12;삼하 19-20|눅 13-14;삼하 21-22|눅 15-16;삼하 23-24|눅 17-18;왕상 1-2|눅 19-20;왕상 3-4|눅 21-22;왕상 5-6|눅 23-24;왕상 7-8|요 1;왕상 9-10|요 2;왕상 11-12|요 3;왕상 13-14|요 4;왕상 15-16|요 5;왕상 17-18|요 6;왕상 19-20|요 7;왕상 21-22|요 8;왕하 1-2|요 9;왕하 3-4|요 10;왕하 5-6|요 11;왕하 7-8|요 12;왕하 9-10|요 13;왕하 11-12|요 14;왕하 13-14|요 15;왕하 15-16|요 16;왕하 17-18|요 17;왕하 19-20|요 18;왕하 21-22|요 19;왕하 23-25|요 20;대상 1-2|요 21;대상 3-4|시 1;대상 5-6|시 2;대상 7-8|시 3;대상 9-10|시 4;대상 11-12|시 5;대상 13-14|시 6;대상 15-16|시 7;대상 17-18|시 8;대상 19-20|시 9;대상 21-22|시 10;대상 23-24|시 11;대상 25-26|시 12;대상 27-29|시 13;대하 1-2|시 14;대하 3-4|시 15;대하 5-6|시 16;대하 7-8|시 17;대하 9-10|시 18;대하 11-12|시 19;대하 13-14|시 20;대하 15-16|시 21;대하 17-18|시 22;대하 19-20|시 23;대하 21-22|시 24;대하 23-24|시 25;대하 25-26|시 26;대하 27-28|시 27;대하 29-30|시 28;대하 31-32|시 29;대하 33-34|시 30;대하 35-36|시 31;스 1-2|시 32;스 3-4|시 33;스 5-6|시 34;스 7-8|시 35;스 9-10|시 36;느 1-2|시 37;느 3-4|시 38;느 5-6|시 39;느 7-8|시 40;느 9-11|시 41;느 12-13|시 42;에 1-2|시 43;에 3-4|시 44;에 5-6|시 45;에 7-8|시 46;에 9-10|시 47;욥 1-2|시 48;욥 3-4|시 49;욥 5-6|시 50;욥 7-8|시 51;욥 9-10|시 52;욥 11-12|시 53;욥 13-14|시 54;욥 15-16|시 55;욥 17-18|시 56;욥 19-20|시 57;욥 21-22|시 58;욥 23-24|시 59;욥 25-26|시 60;욥 27-28|시 61;욥 29-30|시 62;욥 31-32|시 63;욥 33-34|시 64;욥 35-36|시 65;욥 37-38|시 66;욥 39-40|시 67;욥 41-42|시 68;잠 1-2|시 69;잠 3-4|시 70;잠 5-6|시 71;잠 7-8|시 72;잠 9-10|시 73;잠 11-12|시 74;잠 13-14|시 75;잠 15-16|시 76;잠 17-18|시 77;잠 19-20|시 78;잠 21-22|시 79;잠 23-24|시 80;잠 25-27|시 81;잠 28-29|시 82;잠 30-31|시 83;전 1-2|시 84;전 3-4|시 85;전 5-6|시 86;전 7-8|시 87;전 9-10|시 88;전 11-12|시 89;아 1-2|시 90;아 3-4|시 91;아 5-6|시 92;아 7-8|시 93;사 1-2|시 94;사 3-4|시 95;사 5-6|시 96;사 7-8|시 97;사 9-10|시 98;사 11-12|시 99;사 13-14|시 100;사 15-16|시 101;사 17-18|시 102;사 19-20|시 103;사 21-22|시 104;사 23-24|시 105;사 25-26|시 106;사 27-28|시 107;사 29-30|시 108;사 31-32|시 109;사 33-34|시 110;사 35-36|시 111;사 37-38|시 112;사 39-40|시 113;사 41-42|시 114;사 43-44|시 115;사 45-46|시 116;사 47-48|시 117;사 49-50|시 118;사 51-52|시 119;사 53-54|시 120;사 55-56|시 121;사 57-58|시 122;사 59-60|시 123;사 61-62|시 124;사 63-64|시 125;사 65-66|시 126;렘 1-2|시 127;렘 3-4|시 128;렘 5-6|시 129;렘 7-8|시 130;렘 9-10|시 131;렘 11-12|시 132;렘 13-14|시 133;렘 15-16|시 134;렘 17-18|시 135;렘 19-20|시 136;렘 21-22|시 137;렘 23-24|시 138;렘 25-26|시 139;렘 27-28|시 140;렘 29-30|시 141;렘 31-32|시 142;렘 33-34|시 143;렘 35-36|시 144;렘 37-38|시 145;렘 39-40|시 146;렘 41-42|시 147;렘 43-44|시 148;렘 45-46|시 149;렘 47-48|시 150;렘 49-51|;렘 52, 애 1-2|;애 3-5|;겔 1-3|;겔 4-6|;겔 7-9|;겔 10-12|;겔 13-15|;겔 16-18|;겔 19-21|;겔 22-24|;겔 25-27|;겔 28-30|;겔 31-33|;겔 34-36|;겔 37-39|;겔 40-42|;겔 43-45|;겔 46-48|;단 1-3|;단 4-6|;단 7-9|;단 10-12|;호 1-3|;호 4-7|;호 8-11|;호 12-14|;욜 1-3|;암 1-3|;암 4-6|;암 7-9, 옵 1|;욘 1-4|;미 1-3|;미 4-7|;나 1-3|;합 1-3|;습 1-3|;학 1-2, 슥 1|;슥 2-4|;슥 5-7|;슥 8-10|;슥 11-14|;말 1-4|;|' };
const BKKO = '창 출 레 민 신 수 삿 룻 삼상 삼하 왕상 왕하 대상 대하 스 느 에 욥 시 잠 전 아 사 렘 애 겔 단 호 욜 암 옵 욘 미 나 합 습 학 슥 말 마 막 눅 요 행 롬 고전 고후 갈 엡 빌 골 살전 살후 딤전 딤후 딛 몬 히 약 벧전 벧후 요일 요이 요삼 유 계'.split(' ');
function plan2Days() {
  if (PLN.days2) return PLN.days2;
  return PLN.days2 = PLAN2.data.split(';').map(day => day.split('|').map(g => g.split(',').flatMap(p => {
    const m = p.trim().match(/^(\S+?) ?(\d+)(?:-(\d+))?$/); if (!m) return [];
    const b = BKKO.indexOf(m[1]) + 1, out = []; for (let c = +m[2]; c <= +(m[3] || m[2]); c++) out.push([b, c]); return out;
  })).filter(g => g.length));
}
const planStart = () => PLN.kind === 'two' ? (PLN.start2 || PLAN2.start) : (PLN.start || `${new Date().getFullYear()}-01-01`);
const setPlanStart = v => { if (PLN.kind === 'two') { PLN.start2 = v; save('planStart2', v); } else { PLN.start = v; save('planStart', v); } };
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
async function viewSched() {
  const two = PLN.kind === 'two', days = two ? plan2Days() : (await planDays()).map(one => [one]), N = days.length;
  const cnt = {}; for (const [b, c, n] of await q('select b,c,n from u.readlog')) cnt[b + ':' + c] = n;
  const [y, m, d] = planStart().split('-').map(Number), t0 = Date.UTC(y, m - 1, d), td = new Date();
  const ti = Math.round((Date.UTC(td.getFullYear(), td.getMonth(), td.getDate()) - t0) / 864e5), WD = '일월화수목금토';
  const chip = ([b, c]) => { const n = cnt[b + ':' + c] || 0; return `<button class="${n ? 'r' + Math.min(n, RMAX) : ''}" data-go="${b},${c},1" title="${T.bk[b].name} ${c}장 · ${n ? n + '번 읽음' : '아직 읽지 않음'}">${T.bk[b].abbr} ${c}</button>`; };
  const cells = gs => gs.length ? gs.map(g => g.map(chip).join('')).join('<i class="sgap"></i>') : '<span class="srest">쉬는 날</span>';
  const dateOf = i => new Date(t0 + i * 864e5), dstr = i => { const x = dateOf(i); return `${x.getUTCMonth() + 1}월 ${x.getUTCDate()}일 (${WD[x.getUTCDay()]})`; };
  const on = ti >= 0 && ti < N, today = on ? days[ti].flat() : [], behind = on ? days.slice(0, ti).flat(2).filter(([b, c]) => !cnt[b + ':' + c]).length : 0;
  const todo = today.find(([b, c]) => !cnt[b + ':' + c]);
  const head = on ? `<div class="stoday"><div><small>오늘 읽을 분량 · ${ti + 1}일째 · ${dstr(ti)}</small><div class="cells sc">${cells(days[ti])}</div></div>
        ${today.length ? `<button class="btn" data-go="${(todo || today[0]).join(',')},1">${todo ? '읽기 시작' : '다시 읽기'}</button>` : ''}</div>
      <p class="tip">${today.length && !todo ? '오늘 분량을 모두 읽었습니다. ' : ''}${behind ? `지난 날짜의 분량 가운데 ${behind.toLocaleString()}장이 아직 남아 있습니다.` : ti ? '지난 날짜의 분량은 모두 읽었습니다.' : ''}</p>`
    : `<div class="stoday"><div><small>${ti < 0 ? `일정은 ${dstr(0)}에 시작합니다.` : `${N}일 일정이 끝났습니다.`}</small><div>시작하는 날을 새로 정하면 그날부터 1일째로 다시 셉니다.</div></div><button class="btn" data-pstartnow>오늘부터 시작</button></div>`;
  const kinds = `<div class="seg"><button data-pkind="book" aria-pressed="${!two}">책순 365일</button><button data-pkind="two" aria-pressed="${two}">1년 2독 도전!</button></div>`;
  const tip = two ? `${PLAN2.name}을 옮긴 일정입니다. 구약을 책순으로 읽으면서, 다른 한 갈래로 신약과 시편을 읽습니다. 표의 첫날은 ${(([y, m, d]) => `${y}년 ${+m}월 ${+d}일`)(PLAN2.start.split('-'))}입니다.`
    : '성경책순으로 365일에 나눈 일정입니다.';
  $('#bar').innerHTML = `<h2>성경읽기표</h2>${planTabs()}`;
  $('#view').innerHTML = `<article class="sheet wide">${head}
    <div class="ptools">${kinds}<label class="pst">시작하는 날 <input type="date" id="pstart" value="${planStart()}"></label>${two && planStart() !== PLAN2.start ? '<button class="btn soft" data-pstartorig>표의 날짜로</button>' : ''}${on ? '<button class="btn soft" data-ptoday>오늘 자리로</button>' : ''}
      <span class="tip">${tip} 장을 누르면 그 장으로 가고, 읽은 장은 읽기표와 같은 색으로 칠해집니다.</span></div>
    <div class="sdays${two ? ' two' : ''}">${days.map((gs, i) => `<div class="sday${i === ti ? ' today' : i < ti ? ' past' : ''}" id="sd${i}"><span class="sd"><b>${i + 1}일</b>${dstr(i)}</span><div class="cells sc">${cells(gs)}</div></div>`).join('')}</div></article>`;
  if (PLN.jump && on) { const el = $('#sd' + ti); if (el && ti > 3) el.scrollIntoView({ block: 'center' }); }
  PLN.jump = false;
}
async function viewPlan() {
  if (PLN.tab === 'sched') { MO.planIn = false; return viewSched(); }
  const rows = await q('select b,c,n from u.readlog'); const cnt = {}; let top = 0;
  for (const [b, c, n] of rows) { cnt[b + ':' + c] = n; if (n > top) top = n; }
  const total = T.books.reduce((s, x) => s + x.chapters, 0), sum = k => rows.filter(r => r[2] >= k).length;
  const pct = n => Math.round(n / total * 1000) / 10, one = sum(1), enter = MO.planIn; MO.planIn = false;   // 진행 막대는 화면에 들어올 때만 차오른다
  const rounds = Array.from({ length: Math.max(1, Math.min(top, 12)) }, (_, i) => i + 1);
  $('#bar').innerHTML = `<h2>성경읽기표</h2>${planTabs()}`;
  $('#view').innerHTML = `<article class="sheet wide${enter ? ' m-enter' : ''}"><h1>${pct(one)}%</h1><p class="lead" style="margin-bottom:14px">${total.toLocaleString()}장 가운데 ${one.toLocaleString()}장을 한 번 이상 읽었습니다.</p>
    <div class="rounds">${rounds.map(k => { const n = sum(k); return `<div class="round"><b>${k}독</b><div class="prog"><i class="r${Math.min(k, RMAX)}" style="width:${pct(n)}%"></i></div><span>${pct(n)}% · ${n.toLocaleString()}장</span></div>`; }).join('')}</div>
    <div class="ptools"><div class="seg"><button data-rmode="1" aria-pressed="${RMODE === 1}">누르면 한 번 더 읽음</button><button data-rmode="-1" aria-pressed="${RMODE === -1}">누르면 하나 줄이기</button></div>
      ${holdHtml('data-rall title="1,189장 모두 바뀝니다. 길게 눌러 주세요"', RMODE === 1 ? '성경 전체를 한 번 더 읽음으로' : '성경 전체에서 하나씩 줄이기')}</div>
    <div class="legend">${RNAME.slice(1).map((t, i) => `<span><i class="r${i + 1}"></i>${t}</span>`).join('')}<span class="tip">장 번호를 누를 때마다 읽은 횟수가 바뀝니다. ${TOUCH ? '길게 누르면' : '마우스 오른쪽 단추로는'} 하나 줄어듭니다.</span></div>
    ${T.books.map(x => { let k = 0; const cells = Array.from({ length: x.chapters }, (_, i) => { const n = cnt[x.b + ':' + (i + 1)] || 0; if (n) k++;
        return `<button class="${n ? 'r' + Math.min(n, RMAX) : ''}" data-rb="${x.b}" data-rc="${i + 1}" title="${x.name} ${i + 1}장 · ${n ? n + '번 읽음' : '아직 읽지 않음'}">${i + 1}</button>`; }).join('');
      return `<div class="pbook"><div class="nm">${x.name}<small>${k}/${x.chapters}</small><button class="ball" data-rbook="${x.b}" title="${x.name} 전체를 ${RMODE === 1 ? '한 번 더 읽음으로' : '하나씩 줄이기'}">책 전체 ${RMODE === 1 ? '+1' : '−1'}</button></div><div class="cells">${cells}</div></div>`; }).join('')}</article>`;
}
/* 읽은 횟수를 d만큼 바꾸고 새 횟수를 돌려준다. 0이 되면 줄을 지운다. */
async function addRead(b, c, d) {
  const r = await q('select n from u.readlog where b=? and c=?', [b, c]), n = Math.max(0, ((r[0] && r[0][0]) || 0) + d);
  if (!n) await q('delete from u.readlog where b=? and c=?', [b, c]);
  else if (r.length) await q(d > 0 ? 'update u.readlog set n=?, at=? where b=? and c=?' : 'update u.readlog set n=? where b=? and c=?', d > 0 ? [n, now(), b, c] : [n, b, c]);
  else await q('insert into u.readlog(b,c,at,n) values(?,?,?,?)', [b, c, now(), n]);
  return n;
}
async function addReadBook(b, d) {
  if (d > 0) await q('with recursive s(c) as (select 1 union all select c+1 from s where c<?) insert into u.readlog(b,c,at,n) select ?,c,?,1 from s where true on conflict(b,c) do update set n=n+1, at=excluded.at', [T.bk[b].chapters, b, now()]);
  else { await q('update u.readlog set n=n-1 where b=?', [b]); await q('delete from u.readlog where n<=0'); }
}
function readBtnHtml() {
  return CH.readN ? `<span class="rstat" id="readStat"><i class="r${Math.min(CH.readN, RMAX)}"></i>${CH.readN}번 읽음 · ${day(CH.read)}</span><button class="btn soft" id="readBtn">한 번 더 읽었습니다</button><button class="btn soft" id="readUndo">하나 줄이기</button>` : '<button class="btn" id="readBtn">이 장을 읽었습니다</button>';
}

/* ---------- 내 기록 백업과 복구 ---------- */
let BK = null;
const BKT = { bookmarks: ['b', 'c', 'v', 'at'], highlights: ['b', 'c', 'v'], readlog: ['b', 'c', 'at', 'n'], notes: ['b', 'c', 'v', 'title', 'body', 'at', 'up', 'tags'], settings: ['k', 'v'], history: ['q', 'at'] };
const bkCount = x => `북마크 ${x.bookmarks.length.toLocaleString()}개, 형광펜 ${x.highlights.length.toLocaleString()}절, 읽은 장 ${x.readlog.length.toLocaleString()}장, 연구기록 ${x.notes.length.toLocaleString()}편`;
async function bkCollect() {
  const out = { app: 'dvarim', format: 2, at: now() };   // 2: 연구기록에 태그(1.3.6)
  for (const [t, cols] of Object.entries(BKT)) out[t] = await q(`select ${cols.join(',')} from u.${t}`);
  return out;
}
async function makeBackup() {
  const data = await bkCollect(), d = new Date(), p2 = n => String(n).padStart(2, '0');
  const name = `드바림-백업-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.json`, text = JSON.stringify(data);
  const box = $('#bkmsg'), btn = $('[data-backup]');
  busy(btn, true);
  try {
    if (TAURI) {
      const path = await TAURI.invoke('save_backup', { name, text });   // 안드로이드: 저장 위치 고르는 창이 뜨고, 고른 곳을 알리는 글이 온다
      box.innerHTML = MOBILE() ? `<p>${SMARK_OK}<b>백업했습니다.</b> ${bkCount(data)}</p><p class="path">${esc(OS === 'ios' ? '파일 앱 › 드바림 성경 › 드바림 성경 백업 › ' + name : path)}</p>
        <p class="tip">이 파일을 새 기기로 옮긴 뒤, 그 기기의 드바림 성경에서 [백업 파일에서 복구]를 누르세요.</p>`
        : `<p>${SMARK_OK}<b>백업했습니다.</b> ${bkCount(data)}</p><p class="path">${esc(path)}</p><button class="btn soft" data-reveal="${esc(path)}">저장된 폴더 열기</button>
        <p class="tip">이 파일을 USB나 메일로 새 컴퓨터에 옮긴 뒤, 그 컴퓨터의 드바림 성경에서 [백업 파일에서 복구]를 누르세요.</p>`;
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click();
      box.innerHTML = `<p>${SMARK_OK}<b>백업했습니다.</b> ${bkCount(data)}</p>`;
    }
  } catch (e) {
    if (/^cancell?ed$/i.test(String((e && e.message) || e).trim())) { box.innerHTML = ''; return; }   // 저장 위치 고르기를 그만둠: 조용히
    box.innerHTML = `<p class="err">백업 파일을 만들지 못했습니다. ${esc(e.message || e)}</p>`;
  } finally { busy(btn, false); }
}
function bkRead(text) {
  let x; try { x = JSON.parse(text); } catch (e) { throw new Error('드바림 성경의 백업 파일이 아닙니다.'); }
  if (!x || x.app !== 'dvarim' || !Array.isArray(x.bookmarks) || !Array.isArray(x.readlog) || !Array.isArray(x.notes) || !Array.isArray(x.highlights)) throw new Error('드바림 성경의 백업 파일이 아닙니다.');
  x.notes = x.notes.map(r => Array.isArray(r) && r.length === 7 ? [...r, ''] : r);   // 태그가 없던 때의 백업
  if (x.format > 2) throw new Error('더 새로운 드바림 성경에서 만든 백업입니다. 프로그램을 먼저 새 판으로 바꿔 주세요.');
  for (const [t, cols] of Object.entries(BKT)) { x[t] = (x[t] || []).filter(r => Array.isArray(r) && r.length === cols.length); }
  const okRef = r => Number.isInteger(r[0]) && r[0] >= 1 && r[0] <= 66 && Number.isInteger(r[1]) && r[1] >= 1;
  for (const t of ['bookmarks', 'highlights', 'readlog', 'notes']) x[t] = x[t].filter(okRef);
  x.readlog = x.readlog.filter(r => Number.isInteger(r[3]) && r[3] >= 1);
  return x;
}
async function bkPicked(file) {
  const box = $('#bkmsg');
  try {
    BK = { data: bkRead(await file.text()), armed: false, name: file.name };
    const mine = await bkCollect();
    box.innerHTML = `<p><b>${esc(file.name)}</b>${BK.data.at ? ' · ' + day(BK.data.at) + ' 백업' : ''}</p><p>이 파일에는 ${bkCount(BK.data)}이 들어 있습니다.</p><p class="tip">지금 이 컴퓨터에는 ${bkCount(mine)}이 있습니다.</p>
      <div class="bkrow"><button class="btn" data-bkgo="merge">지금 기록에 합치기</button>${holdHtml('data-bkgo="replace" title="지금 기록은 지워집니다. 길게 눌러 주세요"', '지금 기록을 지우고 백업으로 바꾸기')}<button class="btn soft" data-bkgo="cancel">그만두기</button></div>
      <p class="tip">합치기는 지금 기록을 그대로 두고 백업에만 있는 것을 더합니다. 읽은 횟수는 둘 중 큰 쪽을 따릅니다. 바꾸기는 화면 설정까지 백업 그대로 되돌립니다.</p>`;
  } catch (e) { BK = null; box.innerHTML = `<p class="err">${esc(e.message || e)}</p>`; }
}
async function bkApply(mode) {
  const x = BK.data, J = t => JSON.stringify(x[t]), col = (i, n) => `json_extract(value,'$[${i}]') as ${n}`;
  await q('begin');
  try {
    if (mode === 'replace') for (const t of Object.keys(BKT)) await q(`delete from u.${t}`);
    await q(`insert or ignore into u.bookmarks(b,c,v,at) select ${['b', 'c', 'v', 'at'].map((n, i) => col(i, n)).join(',')} from json_each(?)`, [J('bookmarks')]);
    await q(`insert or ignore into u.highlights(b,c,v) select ${['b', 'c', 'v'].map((n, i) => col(i, n)).join(',')} from json_each(?)`, [J('highlights')]);
    await q(`insert into u.readlog(b,c,at,n) select ${['b', 'c', 'at', 'n'].map((n, i) => col(i, n)).join(',')} from json_each(?) where true on conflict(b,c) do update set at=case when excluded.n>n then excluded.at else at end, n=max(n,excluded.n)`, [J('readlog')]);
    await q(`insert into u.notes(b,c,v,title,body,at,up,tags) select * from (select ${BKT.notes.map((n, i) => col(i, n)).join(',')} from json_each(?)) x where not exists (select 1 from u.notes m where m.b=x.b and m.c=x.c and m.v is x.v and m.title is x.title and m.body is x.body)`, [J('notes')]);
    if (mode === 'replace') {
      await q(`insert or replace into u.settings(k,v) select ${col(0, 'k')},${col(1, 'v')} from json_each(?)`, [J('settings')]);
      await q(`insert or replace into u.history(q,at) select ${col(0, 'q')},${col(1, 'at')} from json_each(?)`, [J('history')]);
    }
    await q('commit');
  } catch (e) { try { await q('rollback'); } catch (e2) {} $('#bkmsg').innerHTML = `<p class="err">복구하지 못했습니다. 지금 기록은 그대로입니다. ${esc(e.message || e)}</p>`; BK = null; return; }
  const mine = await bkCollect(); BK = null;
  $('#bkmsg').innerHTML = `<p>${SMARK_OK}<b>복구했습니다.</b> 지금 ${bkCount(mine)}이 있습니다.</p>`;
  toast('복구했습니다');
  if (mode === 'replace') setTimeout(() => location.reload(), 1200); else if (S.view === 'read') { await loadChapter(); await viewRead(); } else if (S.view === 'plan') await viewPlan(); else if (S.view === 'marks') await viewMarks(); else if (S.view === 'notes') await viewNotes();
}

/* ---------- 성경연구기록 ---------- */
const NT = { tag: '' };   // 태그로 걸러 보기
const tagChip = t => `<span class="tg" data-t="${esc(t)}">${esc(t)}<button type="button" data-tagdel aria-label="${esc(t)} 태그 지우기">×</button></span>`;
function tagAdd() { const i = $('#ntag'), t = i.value.replace(/[,\s]+/g, ' ').trim(); i.value = ''; if (t && !$$('#ntags [data-t]').some(x => x.dataset.t === t)) $('#ntags').insertAdjacentHTML('beforeend', tagChip(t)); }
async function noteDone(r) {   // 저장·삭제 뒤 보던 화면을 새로 그린다
  if (S.view === 'notes') return viewNotes();
  if (S.view === 'read' && r && r[0] === S.b && r[1] === S.c) { const y = $('#scroll').scrollTop; await viewRead(); $('#scroll').scrollTop = y; }
}
async function viewNotes() {
  let rows = await q('select id,b,c,v,title,body,up,tags from u.notes order by up desc');
  if (NT.tag) rows = rows.filter(r => tagList(r[7]).includes(NT.tag));
  $('#bar').innerHTML = `<h2>성경연구기록</h2>${NT.tag ? `<button class="chip" data-tag="" aria-pressed="true" title="모든 기록 보기">태그: ${esc(NT.tag)} ✕</button>` : ''}<span class="spacer"></span><button class="btn" data-newnote>새 기록</button>`;
  $('#view').innerHTML = `<article class="sheet wide">${rows.length ? rows.map(([id, b, c, v, title, body, up, tags]) => `<div class="note">
      <h4>${esc(title || `${T.bk[b].name} ${c}${v ? ':' + v : '장'}`)}</h4><button class="ref" data-go="${b},${c},${v || 1}">${refStr(b, c, v)}</button><p>${esc(body)}</p>
      ${tagList(tags).length ? `<p class="vtags">${tagList(tags).map(t => `<button class="vtag" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</p>` : ''}
      <div class="meta">${day(up)} <button class="del" data-editnote="${id}">고치기</button><button class="del" data-delnote="${id}">삭제</button></div></div>`).join('')
    : NT.tag ? '<p class="blank">이 태그를 단 기록이 없습니다.</p>' : '<p class="blank">아직 기록이 없습니다.<br>성경을 읽다가 절 끝의 수첩을 누르거나, 위의 새 기록을 눌러 보세요.</p>'}</article>`;
}
async function openNote(id, b = S.b, c = S.c, v = S.cur || S.v) {
  let title = '', body = '', tags = '';
  if (id) { const r = (await q('select b,c,v,title,body,tags from u.notes where id=?', [id]))[0]; [b, c, v, title, body, tags] = r; }
  /* 성구: 기준 역본과 대조 역본(원어는 빼고)의 그 절을 위에 보여 준다 */
  const vids = [S.base, ...S.cmp.filter(i => i !== S.base && T.ver[i] && T.ver[i].lang !== 'orig')];
  const tx = v ? Object.fromEntries(await q(`select vid,t from verses where b=? and c=? and v=? and vid in (${vids.map(() => '?').join(',')})`, [b, c, v, ...vids])) : {};
  $('#overlay').innerHTML = `<div class="dialog nform" role="dialog" aria-label="${id ? '기록 고치기' : '기록 남기기'}"><form class="form" id="noteForm" data-id="${id || ''}">
    <div class="nverse"><small>성구</small><input id="nref" value="${refStr(b, c, v)}" enterkeyhint="next" placeholder="성경절 (예: 요 3:16)" aria-label="성경절">
      ${vids.map(i => tx[i] ? `<p${T.ver[i].lang === 'en' ? ' class="en"' : ''}>${esc(tidy(tx[i]))}</p>` : '').join('')}</div>
    <input id="ntitle" value="${esc(title)}" enterkeyhint="next" placeholder="제목 (적지 않아도 됩니다)" aria-label="제목">
    <textarea id="nbody" placeholder="묵상, 관찰, 원어에서 발견한 것을 적어 두세요." aria-label="내용">${esc(body)}</textarea>
    <label class="nlab" for="ntag">태그</label><div class="ntags" id="ntags">${tagList(tags).map(tagChip).join('')}</div>
    <input id="ntag" placeholder="입력 후 엔터" enterkeyhint="done" autocomplete="off">
    <div class="row"><button class="btn">저장</button>${id ? holdHtml(`data-notedel="${id}" type="button"`, '삭제') : ''}<button type="button" class="btn soft" data-close>닫기</button></div></form></div>`;
  ovShow(); if (!TOUCH) $('#nbody').focus();   // 터치: 화면 자판이 저절로 올라와 창을 가리지 않게
}

/* ---------- 프레젠테이션: 말씀을 화면 가득 크게(예배·설교용). 미리보기·전체 화면·그림 내보내기가 모두 같은 그리기(presDraw)를 쓴다 ----------
   길이는 모두 화면 높이를 1080으로 본 단위(u)라서 어떤 크기로 그려도 배치가 같다. 설정은 u.settings의 pres, 바탕 사진은 presBg. */
const PRES_TH = {
  navy: { name: '남색', bg: '#0B1020', ink: '#FFFFFF', dark: true },
  black: { name: '검정', bg: '#000000', ink: '#FFFFFF', dark: true },
  white: { name: '흰색', bg: '#FFFFFF', ink: '#191F28', dark: false },
  cream: { name: '크림', bg: '#F6F1E6', ink: '#2A251E', dark: false },
  photo: { name: '사진', bg: '#0B1020', ink: '#FFFFFF', dark: true } };
const PRES_HI = { dark: ['#FFE58A', '#B9E38D', '#FFC078', '#8FD0FF'], light: ['#1B64DA', '#D6336C', '#0C8F62', '#E8590C'] };
const PRES_EX = [[720, 'HD'], [1080, 'FHD'], [1440, 'QHD'], [2160, '4K']];   // 내보낼 그림의 높이(px)
const PRES_REF = [['bl', '아래 왼쪽'], ['bc', '아래 가운데'], ['br', '아래 오른쪽'], ['tl', '위 왼쪽'], ['under', '본문 바로 아래'], ['none', '감추기']];
function presFix(x) {
  x = x && typeof x === 'object' ? x : {};
  const pick = (v, list, d) => list.includes(v) ? v : d, ex = x.ex && typeof x.ex === 'object' ? x.ex : {};
  return {
    list: (Array.isArray(x.list) ? x.list : []).filter(e => e && T.bk[e.b] && e.c >= 1 && e.c <= T.bk[e.b].chapters && e.v >= 1).slice(0, 300).map(e => ({ b: e.b, c: e.c, v: e.v, e: e.e >= e.v ? e.e : 0 })),
    top: T.ver[x.top] && T.ver[x.top].kind === 'text' ? x.top : 0, bot: T.ver[x.bot] && T.ver[x.bot].kind === 'text' ? x.bot : 0,
    botSize: pick(x.botSize, [1, .75, .55], .55), per: pick(x.per, [0, 1, 2, 3], 1),
    refPos: pick(x.refPos, PRES_REF.map(r => r[0]), 'bl'), refName: pick(x.refName, ['full', 'abbr'], 'full'), refVer: x.refVer === true, line: x.line !== false,
    vnum: pick(x.vnum, ['auto', 'on', 'off'], 'auto'), align: pick(x.align, ['left', 'center'], 'left'), valign: pick(x.valign, ['mid', 'top'], 'mid'),
    font: pick(x.font, ['sans', 'serif'], 'sans'), weight: pick(x.weight, [500, 700], 700), size: pick(x.size, [.8, 1, 1.2], 1),
    theme: pick(x.theme, Object.keys(PRES_TH), 'navy'), hiColor: pick(x.hiColor, [0, 1, 2, 3], 0), ratio: pick(x.ratio, ['16:9', '4:3'], '16:9'),
    hi: x.hi && typeof x.hi === 'object' ? x.hi : {},
    ex: { h: pick(ex.h, PRES_EX.map(r => r[0]), 1080), fmt: pick(ex.fmt, ['png', 'jpg'], 'png'), jq: pick(ex.jq, [.95, .85, .7], .95), clear: ex.clear === true } };
}
const PV = { slides: [], i: 0, job: 0, bg: null, bgTried: false, fonts: {}, drag: null, saveT: 0 };   // 설정 화면의 미리보기
const PS = { on: false, slides: [], i: 0, blank: false, hudT: 0, fs: false };                      // 전체 화면 발표
const presSave = () => { clearTimeout(PV.saveT); PV.saveT = setTimeout(() => save('pres', S.pres), 250); };
const presW = h => Math.round(h * (S.pres.ratio === '4:3' ? 4 / 3 : 16 / 9));
const presText = t => tidy(t).replace(/\s+\/\s+/g, ' ').replace(/\s+/g, ' ').trim();   // 몽골어 2019의 줄 나눔 표시 " / "는 화면에서 빈칸으로
const presEntry = e => `${T.bk[e.b].name} ${e.c}${e.v === 1 && !e.e ? '장' : ':' + e.v + (e.e > e.v ? '-' + e.e : '')}`;
/* "요 3:16", "롬 1:20-23", "시 23"(장 전체), "창 1:31-2:3", "요 3:16, 18; 5:24" → [{b,c,v,e}] (e 0: 장 끝까지). 못 알아보면 null */
function presParse(text) {
  const names = T.books.flatMap(x => [[x.name, x.b], [x.abbr, x.b], ...(x.en ? [[x.en.toLowerCase().replace(/\s+/g, ''), x.b]] : [])]).sort((x, y) => y[0].length - x[0].length);
  const out = []; let b = 0, c = 0;
  for (const raw of String(text).split(/[,;\n]+/)) {
    let s = raw.replace(/\s+/g, '').replace(/[~∼～–—]/g, '-').replace(/장/g, ':').replace(/절/g, '').toLowerCase(); if (!s) continue;
    const hit = names.find(([n]) => s.startsWith(n));
    if (hit) { b = hit[1]; c = 0; s = s.slice(hit[0].length); if (!s) s = '1:'; }
    if (!b) return null;
    const one = T.bk[b].chapters === 1; let m;
    if ((m = s.match(/^(\d+)[:.](\d+)-(\d+)[:.](\d+)$/))) {
      const [c1, v1, c2, v2] = m.slice(1).map(Number); if (c2 < c1 || c2 - c1 > 20) return null;
      for (let k = c1; k <= c2; k++) out.push({ b, c: k, v: k === c1 ? v1 : 1, e: k === c2 ? v2 : 0 });
      c = c2;
    } else if ((m = s.match(/^(\d+)[:.](\d+)(?:-(\d+))?$/))) { c = +m[1]; out.push({ b, c, v: +m[2], e: Math.max(+m[2], +(m[3] || 0)) }); }
    else if ((m = s.match(/^(\d+)-(\d+)$/)) && (c || one)) { c = c || 1; out.push({ b, c, v: +m[1], e: Math.max(+m[1], +m[2]) }); }
    else if ((m = s.match(/^(\d+):?$/))) {
      if (one && !s.endsWith(':')) { c = 1; out.push({ b, c, v: +m[1], e: +m[1] }); }
      else if (hit || !c || s.endsWith(':')) { c = +m[1]; out.push({ b, c, v: 1, e: 0 }); }
      else out.push({ b, c, v: +m[1], e: +m[1] });
    } else return null;
  }
  return out.length && out.every(e => e.c >= 1 && e.c <= T.bk[e.b].chapters && e.v >= 1) ? out : null;
}
/* 목록 → 화면들. 한 화면에 P.per절씩(0: 묶은 그대로 한 화면). 위·아래 역본의 본문을 함께 담는다 */
async function presBuild(list) {
  const P = S.pres, out = [];
  const get = async (vid, e) => vid ? (await q('select v,t from verses where vid=? and b=? and c=? and v>=? and v<=? order by v', [vid, e.b, e.c, e.v, e.e || 9999])).map(([v, t]) => [v, presText(t)]).filter(x => x[1]) : [];
  for (const [n, e] of list.entries()) {
    const top = await get(P.top, e), bot = P.bot && P.bot !== P.top ? await get(P.bot, e) : [];
    const vs = [...new Set([...top, ...bot].map(x => x[0]))].sort((a, b) => a - b), per = P.per || vs.length || 1;
    if (!vs.length) out.push({ n, b: e.b, c: e.c, vs: [e.v], top: [], bot: [], none: true });
    for (let i = 0; i < vs.length; i += per) { const part = vs.slice(i, i + per); out.push({ n, b: e.b, c: e.c, vs: part, top: top.filter(x => part.includes(x[0])), bot: bot.filter(x => part.includes(x[0])) }); }
  }
  return out;
}
function presLabel(sl) {
  const P = S.pres, a = sl.vs[0], z = sl.vs[sl.vs.length - 1];
  return `${bookName(sl.b, P.top, P.refName === 'abbr')} ${sl.c}:${a}${z > a ? '-' + z : ''}` + (P.refVer && T.ver[P.top] ? ` · ${T.ver[P.top].name}` : '');
}
/* 글꼴: 고딕은 Wanted Sans(몽골어 같은 키릴 글자와 헬라 글자는 Pretendard가 받는다), 명조는 KoPub 바탕. 원문 역본은 원어 글꼴을 앞에 둔다 */
function presFont(vid, b) {
  const P = S.pres, sc = T.ver[vid] ? scriptOf(T.ver[vid], b) : '';
  if (sc === 'h') return [400, '"Noto Serif Hebrew","Times New Roman",serif'];
  if (sc === 'g') return [400, '"Gentium Book Plus","Palatino Linotype",serif'];
  return P.font === 'serif' ? [P.weight, '"KoPubWorldBatang","Gentium Book Plus","Noto Serif Hebrew","Batang",serif'] : [P.weight, '"Wanted Sans Variable","Pretendard Variable","Segoe UI","Malgun Gothic","Noto Serif Hebrew","Gentium Book Plus",sans-serif'];
}
function presFontsReady() {
  const P = S.pres, k = P.font + P.weight;
  if (!PV.fonts[k] && document.fonts && document.fonts.load) {
    const fam = P.font === 'serif' ? '"KoPubWorldBatang"' : '"Wanted Sans Variable"';
    PV.fonts[k] = Promise.all([document.fonts.load(`${P.weight} 40px ${fam}`, '가A1'), document.fonts.load(`500 40px ${fam}`, '가A1'), document.fonts.load(`${P.weight} 40px "Pretendard Variable"`, 'Өү'), document.fonts.load('500 40px "Pretendard Variable"', 'Өү'), document.fonts.load('400 40px "Noto Serif Hebrew"', 'אָ'), document.fonts.load('400 40px "Gentium Book Plus"', 'αἀа')]).catch(() => {});
  }
  return PV.fonts[k] || Promise.resolve();
}
async function presBgLoad() {
  if (PV.bgTried) return; PV.bgTried = true;
  try { const r = await q("select v from u.settings where k='presBg'"); if (r[0]) await presBgSet(JSON.parse(r[0][0])); } catch (e) {}
}
const presBgSet = url => new Promise(res => { if (!url) { PV.bg = null; return res(); } const im = new Image(); im.onload = () => { PV.bg = im; res(); }; im.onerror = () => { PV.bg = null; res(); }; im.src = url; });
/* 바탕 사진을 고르면 화면에 쓸 만큼만 줄여(긴 쪽 2560) 설정에 담는다 */
async function presBgPick(file) {
  const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const k = Math.min(1, 2560 / Math.max(im.naturalWidth, im.naturalHeight)), cv = document.createElement('canvas');
  cv.width = Math.round(im.naturalWidth * k); cv.height = Math.round(im.naturalHeight * k); cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
  const small = cv.toDataURL('image/jpeg', .86);
  await save('presBg', small); await presBgSet(small);
}
/* 한 문단을 너비에 맞춰 줄로 나눈다(낱말 단위). 줄 수는 그대로 두고 줄 길이가 고르게 되도록 너비를 좁혀 본다 */
function presWrap(words, sp, first, rest) {
  const run = k => {
    const lines = []; let cur = [], w = 0, lim = first * k;
    for (const x of words) {
      const add = (cur.length ? sp : 0) + x.w;
      if (cur.length && w + add > lim) { lines.push({ words: cur, w }); cur = [x]; w = x.w; lim = rest * k; } else { cur.push(x); w += add; }
    }
    if (cur.length) lines.push({ words: cur, w });
    return lines;
  };
  const full = run(1); if (full.length < 2) return full;
  let lo = .5, hi = 1, best = full;
  for (let i = 0; i < 7; i++) { const mid = (lo + hi) / 2, r = run(mid); if (r.length === full.length && r.every(l => l.w <= rest * 1.0001 || l.words.length === 1)) { best = r; hi = mid; } else lo = mid; }
  return best;
}
/* 화면 하나를 그린다. opt.clear: 바탕 없이(투명). 돌려주는 값: 낱말 자리(강조 누름용)와 글이 넘쳤는지 */
function presDraw(cv, sl, opt = {}) {
  const P = S.pres, W = cv.width, H = cv.height, u = H / 1080, ctx = cv.getContext('2d'), th = PRES_TH[P.theme];
  const ink = th.ink, hiC = PRES_HI[th.dark ? 'dark' : 'light'][P.hiColor], photo = P.theme === 'photo' && PV.bg && !opt.clear;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H); ctx.globalAlpha = 1; ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  if (!opt.clear) {
    ctx.fillStyle = th.bg; ctx.fillRect(0, 0, W, H);
    if (photo) {
      const im = PV.bg, k = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * k, h = im.naturalHeight * k;
      ctx.drawImage(im, (W - w) / 2, (H - h) / 2, w, h); ctx.fillStyle = 'rgba(6,9,18,.5)'; ctx.fillRect(0, 0, W, H);
    }
  }
  const boxes = []; let over = false;
  if (!sl) return { boxes, over };
  const padX = 112 * u, maxW = W - padX * 2, band = 168 * u, pos = P.refPos, label = presLabel(sl), uiFam = presFont(0, 0)[1];
  let top = 84 * u, bot = H - 84 * u;
  if (pos === 'bl' || pos === 'bc' || pos === 'br') bot = H - band - 36 * u;
  if (pos === 'tl') top = 150 * u + 40 * u;
  /* 문단 만들기 */
  const showNum = P.vnum === 'on' || (P.vnum === 'auto' && sl.vs.length > 1), paras = [];
  const group = (rows, vid, scale, dim) => {
    if (!rows.length) return;
    const [wt, fam] = presFont(vid, sl.b), rtl = scriptOf(T.ver[vid] || { lang: '' }, sl.b) === 'h', mk = ([v, t]) => t.split(' ').map((w, i) => ({ t: w, key: `${vid}|${sl.b}|${sl.c}|${v}`, i }));
    if (showNum) rows.forEach((r, i) => paras.push({ words: mk(r), num: String(r[0]), scale, dim, wt, fam, rtl, gap: i ? .3 * scale : (paras.length ? .8 : 0) }));
    else paras.push({ words: rows.flatMap(mk), num: '', scale, dim, wt, fam, rtl, gap: paras.length ? .8 : 0 });
  };
  group(sl.top, P.top, 1, false); group(sl.bot, P.bot, P.botSize, P.botSize < 1);
  if (sl.none) paras.push({ words: [{ t: '이' }, { t: '역본에는' }, { t: '이' }, { t: '구절이' }, { t: '없습니다' }], num: '', scale: .6, dim: true, wt: 500, fam: uiFam, gap: 0 });
  if (pos === 'under') paras.push({ words: label.split(' ').map(t => ({ t })), num: '', scale: .5, dim: true, wt: 500, fam: uiFam, gap: .75, ref: true });
  const center = P.align === 'center', LH = 1.42;
  const lay = f => {
    let h = 0, ok = true;
    for (const p of paras) {
      const fs = Math.max(f * p.scale, p.ref ? 34 * u : 0); p.fs = fs;
      ctx.font = `${p.wt} ${fs}px ${p.fam}`; const sp = ctx.measureText(' ').width;
      for (const x of p.words) { x.w = ctx.measureText(x.t).width; if (x.w > maxW) ok = false; }
      p.sp = sp; p.numW = 0;
      if (p.num) { ctx.font = `${p.wt} ${fs * .46}px ${p.fam}`; p.numW = ctx.measureText(p.num).width + fs * .16; }
      const hang = center ? 0 : p.numW; p.hang = hang;
      p.lines = presWrap(p.words, sp, maxW - p.numW, maxW - hang);
      p.h = p.lines.length * fs * LH; h += p.gap * f + p.h;
    }
    return { h, ok };
  };
  const areaH = bot - top, fmax = 104 * u * P.size, fmin = 30 * u;
  let lo = fmin, hi = fmax, r = lay(hi);
  if (!(r.ok && r.h <= areaH)) { for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; r = lay(mid); if (r.ok && r.h <= areaH) lo = mid; else hi = mid; } r = lay(lo); over = !(r.ok && r.h <= areaH + 1); }
  /* 그리기 */
  let y = P.valign === 'top' || over ? top : top + (areaH - r.h) / 2;
  if (photo) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * u; }
  ctx.textBaseline = 'middle';
  for (const p of paras) {
    y += p.gap * (p.fs / p.scale);
    const fs = p.fs;
    p.lines.forEach((ln, li) => {
      const cy = y + fs * LH / 2, lead = li === 0 ? p.numW : p.hang, lw = ln.w + lead;
      let x = center ? padX + (maxW - lw) / 2 : padX;
      const flip = p.rtl, X = v => flip ? W - v : v;   // 히브리어: 오른쪽에서 왼쪽으로
      ctx.direction = flip ? 'rtl' : 'ltr'; ctx.textAlign = flip ? 'right' : 'left';
      if (li === 0 && p.num) { ctx.font = `${p.wt} ${fs * .46}px ${p.fam}`; ctx.fillStyle = ink; ctx.globalAlpha = p.dim ? .55 : .8; ctx.fillText(p.num, X(x), cy - fs * .24); }
      x += lead; ctx.font = `${p.wt} ${fs}px ${p.fam}`;
      for (const w of ln.words) {
        const hit = w.key && (P.hi[w.key] || []).includes(w.i);
        ctx.fillStyle = hit ? hiC : ink; ctx.globalAlpha = hit ? 1 : p.dim ? .74 : 1;
        ctx.fillText(w.t, X(x), cy);
        if (w.key) boxes.push({ x: (flip ? W - x - w.w : x) - p.sp / 2, y: cy - fs * LH / 2, w: w.w + p.sp, h: fs * LH, key: w.key, i: w.i });
        x += w.w + p.sp;
      }
      y += fs * LH;
    });
  }
  ctx.globalAlpha = 1; ctx.direction = 'ltr';
  /* 장절 띠 */
  if (pos !== 'under' && pos !== 'none') {
    const topBand = pos === 'tl', fs = (topBand ? 46 : 58) * u, ly = topBand ? 150 * u : H - band;
    if (P.line) { ctx.shadowColor = 'transparent'; ctx.fillStyle = ink; ctx.globalAlpha = th.dark ? .2 : .14; ctx.fillRect(24 * u, Math.round(ly), W - 48 * u, Math.max(1, Math.round(1.5 * u))); }
    if (photo) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14 * u; }
    ctx.globalAlpha = 1; ctx.fillStyle = ink; ctx.font = `500 ${fs}px ${uiFam}`;
    ctx.textAlign = pos === 'bc' ? 'center' : pos === 'br' ? 'right' : 'left';
    ctx.fillText(label, pos === 'bc' ? W / 2 : pos === 'br' ? W - padX : padX, topBand ? 150 * u / 2 + 6 * u : H - band / 2 + 2 * u);
  }
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.textAlign = 'left';
  return { boxes, over };
}

/* ----- 설정 화면 ----- */
async function viewPresent() {
  if (!S.pres.top) S.pres.top = S.base;
  if (!S.pres.list.length && !PV.seeded) { PV.seeded = true; S.pres.list = [{ b: S.b, c: S.c, v: S.cur || S.v || 1, e: S.cur || S.v || 1 }]; }
  const P = S.pres;
  $('#bar').innerHTML = `<h2>프레젠테이션</h2><span class="spacer"></span><button class="btn soft" data-pexport>이미지로 내보내기</button><button class="btn" data-pstart title="전체 화면으로 보여 주기 (F5)">발표 시작</button>`;
  const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-pset="${k}" data-v="${v}" aria-pressed="${String(P[k]) === String(v)}">${l}</button>`).join('')}</div>`;
  const vsel = (k, none) => { const groups = [['ko', '한국어'], ['orig', '원문'], ['en', '영어'], ['etc', '그 밖의 언어']], list = T.versions.filter(x => x.kind === 'text');
    return `<select data-psel="${k}" aria-label="${k === 'top' ? '위에 보일 역본' : '아래에 보일 역본'}">${none ? `<option value="0"${P[k] ? '' : ' selected'}>없음 (한 역본만)</option>` : ''}${groups.map(([g, l]) => { const xs = list.filter(x => x.lang === g); return xs.length ? `<optgroup label="${l}">${xs.map(x => `<option value="${x.vid}"${P[k] === x.vid ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : ''; }).join('')}</select>`; };
  const dark = PRES_TH[P.theme].dark;
  $('#view').innerHTML = `<div class="pres" id="pres">
    <section class="pstage"><div class="pframe" style="aspect-ratio:${P.ratio === '4:3' ? '4/3' : '16/9'}"><canvas id="pcv" aria-label="슬라이드 미리보기"></canvas></div>
      <div class="pnav"><button class="icon" data-pnav="-1" aria-label="앞 화면"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button><b id="pcount"></b><button class="icon" data-pnav="1" aria-label="다음 화면"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button>
        <span class="pwarn" id="pwarn" hidden>글이 길어 화면을 넘칩니다. 한 화면에 담는 절 수를 줄여 보세요.</span><span class="spacer"></span><span class="tip pwtip">낱말을 누르거나 끌면 강조됩니다</span></div></section>
    <aside class="popts">
      <div class="pg"><h3>보여 줄 말씀</h3>
        <form id="presAdd" class="padd"><input id="pref" placeholder="예: 요 3:16, 롬 1:20-23, 시 23" aria-label="넣을 성경절" autocomplete="off"><button class="btn">넣기</button></form>
        <div class="plist" id="plist">${P.list.map((e, i) => `<div class="pi" data-pgo="${i}"><span>${esc(presEntry(e))}</span><button class="icon" data-pmv="${i},-1" aria-label="위로"${i ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="m6 14 6-6 6 6"/></svg></button><button class="icon" data-pmv="${i},1" aria-label="아래로"${i < P.list.length - 1 ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="m6 10 6 6 6-6"/></svg></button><button class="icon" data-pdelv="${i}" aria-label="빼기"><svg viewBox="0 0 24 24"><path d="m7 7 10 10M17 7 7 17"/></svg></button></div>`).join('') || '<p class="tip" style="margin:0">아직 넣은 말씀이 없습니다.</p>'}</div>
        <div class="prow"><button class="btn soft" data-pcur>지금 읽던 절 넣기</button>${P.list.length > 1 ? '<button class="btn soft" data-pclear>모두 비우기</button>' : ''}</div></div>
      <div class="pg"><h3>역본</h3>
        <div class="fr"><span>위</span>${vsel('top')}</div>
        <div class="fr"><span>아래</span>${vsel('bot', true)}</div>
        ${P.bot ? `<div class="fr"><span>아래 글자</span>${seg('botSize', [[.55, '작게'], [.75, '조금 작게'], [1, '같은 크기']])}</div><div class="prow"><button class="btn soft" data-pswap>위아래 바꾸기</button></div>` : ''}</div>
      <div class="pg"><h3>배치</h3>
        <div class="fr"><span>한 화면에</span>${seg('per', [[1, '1절'], [2, '2절'], [3, '3절'], [0, '묶은 그대로']])}</div>
        <div class="fr"><span>장절 자리</span><select data-psel="refPos" aria-label="장절 자리">${PRES_REF.map(([v, l]) => `<option value="${v}"${P.refPos === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="fr"><span>책 이름</span>${seg('refName', [['full', '요한복음 3:16'], ['abbr', '요 3:16']])}</div>
        <div class="fr"><span>역본 이름</span>${seg('refVer', [['false', '감추기'], ['true', '장절 옆에']])}</div>
        <div class="fr"><span>구분선</span>${seg('line', [['true', '긋기'], ['false', '없이']])}</div>
        <div class="fr"><span>절 번호</span>${seg('vnum', [['auto', '여러 절일 때만'], ['on', '언제나'], ['off', '감추기']])}</div>
        <div class="fr"><span>가로 정렬</span>${seg('align', [['left', '왼쪽'], ['center', '가운데']])}</div>
        <div class="fr"><span>세로 자리</span>${seg('valign', [['mid', '가운데'], ['top', '위']])}</div></div>
      <div class="pg"><h3>글자와 바탕</h3>
        <div class="fr"><span>글꼴</span>${seg('font', [['sans', '고딕'], ['serif', '명조']])}</div>
        <div class="fr"><span>굵기</span>${seg('weight', [[700, '굵게'], [500, '보통']])}</div>
        <div class="fr"><span>크기</span>${seg('size', [[.8, '작게'], [1, '보통'], [1.2, '크게']])}</div>
        <div class="fr"><span>바탕</span><div class="psw">${Object.entries(PRES_TH).map(([k, t]) => `<button data-pset="theme" data-v="${k}" aria-pressed="${P.theme === k}" title="${t.name}" aria-label="바탕 ${t.name}"><i style="background:${k === 'photo' ? 'linear-gradient(135deg,#27406b,#0b1020 60%,#3b2f55)' : t.bg}"></i>${t.name}</button>`).join('')}</div></div>
        ${P.theme === 'photo' ? `<div class="fr"><span>사진</span><button class="btn soft" data-pbg>${PV.bg ? '다른 사진 고르기' : '사진 고르기'}</button><input type="file" id="pbgfile" accept="image/*" hidden></div>` : ''}
        <div class="fr"><span>강조 색</span><div class="psw dots">${PRES_HI[dark ? 'dark' : 'light'].map((c, i) => `<button data-pset="hiColor" data-v="${i}" aria-pressed="${P.hiColor === i}" aria-label="강조 색 ${i + 1}"><i style="background:${c}"></i></button>`).join('')}</div>${Object.keys(P.hi).length ? '<button class="btn soft" data-phiclear>강조 모두 지우기</button>' : ''}</div>
        <div class="fr"><span>화면 비율</span>${seg('ratio', [['16:9', '16:9 (와이드)'], ['4:3', '4:3']])}</div></div>
      ${TOUCH ? '<p class="tip">발표 중에는 화면을 누르거나 왼쪽으로 밀면 다음, 왼쪽 가장자리를 누르거나 오른쪽으로 밀면 앞 화면입니다. 화면 아래쪽을 누르면 구절 띄우기, 화면 가리기, 끝내기 단추가 나옵니다.</p>' : `<p class="tip">발표 중에는 <kbd>→</kbd> <kbd>Space</kbd> 다음, <kbd>←</kbd> 앞, <kbd>Enter</kbd> 구절 바로 띄우기, <kbd>B</kbd> 화면 가리기, <kbd>Esc</kbd> 끝내기. 프로젝터에 띄우려면 드바림 창을 그 화면으로 옮긴 뒤 시작하세요.</p>`}
    </aside></div>`;
  await presBgLoad();
  await presRefresh();
}
/* 설정이 바뀜 → 화면들을 다시 만들고 미리보기를 그린다 */
async function presRefresh(keepEntry) {
  const job = ++PV.job, slides = await presBuild(S.pres.list); if (job !== PV.job) return;
  if (keepEntry != null) { const k = slides.findIndex(s => s.n === keepEntry); if (k >= 0) PV.i = k; }
  PV.slides = slides; PV.i = Math.max(0, Math.min(PV.i, slides.length - 1));
  await presFontsReady(); if (job !== PV.job) return;
  presPaint();
}
function presPaint() {
  const cv = $('#pcv'); if (!cv) return;
  cv.height = 1080; cv.width = presW(1080);
  const sl = PV.slides[PV.i], r = presDraw(cv, sl); PV.boxes = r.boxes;
  $('#pcount').textContent = PV.slides.length ? `${PV.i + 1} / ${PV.slides.length}` : '0 / 0';
  $('#pwarn').hidden = !r.over;
  $$('#plist .pi').forEach((x, i) => x.classList.toggle('on', !!sl && sl.n === i));
}
function presBoxAt(e) {
  const cv = $('#pcv'), r = cv.getBoundingClientRect(), x = (e.clientX - r.left) * cv.width / r.width, y = (e.clientY - r.top) * cv.height / r.height;
  return (PV.boxes || []).find(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h);
}
/* 미리보기에서 낱말을 누르면 강조를 켜고 끈다. 끌면 그 사이 낱말 모두 */
document.addEventListener('pointerdown', e => { if (e.target.id === 'pcv' && !e.button) { PV.drag = presBoxAt(e) || null; if (PV.drag) e.preventDefault(); } });
document.addEventListener('pointermove', e => { if (e.target.id === 'pcv') e.target.style.cursor = presBoxAt(e) ? 'pointer' : ''; });
document.addEventListener('pointerup', e => {
  const a = PV.drag; PV.drag = null; if (!a || e.target.id !== 'pcv') return;
  const b = presBoxAt(e) || a, P = S.pres, cur = new Set(P.hi[a.key] || []);
  if (b.key !== a.key || b.i === a.i) { cur.has(a.i) ? cur.delete(a.i) : cur.add(a.i); }
  else { const on = !cur.has(a.i); for (let i = Math.min(a.i, b.i); i <= Math.max(a.i, b.i); i++) on ? cur.add(i) : cur.delete(i); }
  if (cur.size) P.hi[a.key] = [...cur].sort((x, y) => x - y); else delete P.hi[a.key];
  presSave(); presPaint();
  if (!!$('[data-phiclear]') !== !!Object.keys(P.hi).length) { const y = $('#scroll').scrollTop; viewPresent().then(() => { $('#scroll').scrollTop = y; }); }
});
async function presAddText(text) {
  const list = presParse(text); if (!list) { toast('성경절을 알아보지 못했습니다. 예: 요 3:16, 롬 1:20-23'); return false; }
  const at = S.pres.list.length; S.pres.list.push(...list); presSave(); PV.i = 1e9;
  const y = $('#scroll').scrollTop; await viewPresent(); await presRefresh(at); $('#scroll').scrollTop = y;
  const inp = $('#pref'); if (inp && !TOUCH) inp.focus();
  return true;
}
/* 설정 화면과 발표 화면의 누름. 처리했으면 true */
async function presClick(el, e) {
  let x; const P = S.pres, redo = async keep => { const y = $('#scroll').scrollTop; presSave(); await viewPresent(); if (keep != null) await presRefresh(keep); $('#scroll').scrollTop = y; };
  if (PS.on) {
    if ((x = el('[data-ps]'))) { presCtl(x.dataset.ps); return true; }
    if (el('#pshow') && !el('#pjump')) {
      /* 손가락: 왼쪽 1/3은 앞, 그 밖은 다음. 아래쪽을 누르면 조작 줄이 나온다 */
      if (TOUCH || byTouch()) { if (presCtlOn()) presCtlShow(false); else if (e.clientY > innerHeight * .8) presCtlShow(true); else presStep(e.clientX < innerWidth * .3 ? -1 : 1); }
      else presStep(1);
    } else if (TOUCH && el('#pjump') && !el('#pjin')) presJump(false);
    return true;
  }
  if (el('[data-pstart]')) { presStart(PV.i); return true; }
  if (el('[data-pexport]')) { presExportOpen(); return true; }
  if ((x = el('[data-pex]'))) { const k = x.dataset.pex, v = x.dataset.v; P.ex[k] = k === 'fmt' ? v : k === 'clear' ? v === 'true' : +v; presSave(); presExportOpen(true); return true; }
  if ((x = el('[data-pdo]'))) { presExport(x.dataset.pdo); return true; }
  if (S.view !== 'present') return false;
  if ((x = el('[data-pnav]'))) { PV.i = Math.max(0, Math.min(PV.slides.length - 1, PV.i + +x.dataset.pnav)); presPaint(); return true; }
  if ((x = el('[data-pset]'))) { const k = x.dataset.pset, v = x.dataset.v; P[k] = v === 'true' ? true : v === 'false' ? false : isNaN(+v) || k === 'ratio' ? v : +v; await redo(); return true; }
  if ((x = el('[data-pmv]'))) { const [i, d] = x.dataset.pmv.split(',').map(Number), j = i + d; if (P.list[j]) { [P.list[i], P.list[j]] = [P.list[j], P.list[i]]; await redo(j); } return true; }
  if ((x = el('[data-pdelv]'))) { P.list.splice(+x.dataset.pdelv, 1); await redo(); return true; }
  if ((x = el('[data-pgo]'))) { const k = PV.slides.findIndex(s => s.n === +x.dataset.pgo); if (k >= 0) { PV.i = k; presPaint(); } return true; }
  if (el('[data-pcur]')) { const v = S.cur || S.v || 1; const at = P.list.length; P.list.push({ b: S.b, c: S.c, v, e: v }); await redo(at); return true; }
  if ((x = el('[data-pclear]'))) { if (!x.dataset.armed) { x.dataset.armed = 1; x.textContent = '정말 모두 비우기'; return true; } P.list = []; PV.seeded = true; await redo(); return true; }
  if (el('[data-pswap]')) { [P.top, P.bot] = [P.bot, P.top]; await redo(); return true; }
  if (el('[data-phiclear]')) { P.hi = {}; await redo(); return true; }
  if (el('[data-pbg]')) { const f = $('#pbgfile'); f.value = ''; f.click(); return true; }
  return false;
}
async function presChange(t) {
  if (t.id === 'pbgfile' && t.files[0]) { try { await presBgPick(t.files[0]); } catch (e) { toast('사진을 읽지 못했습니다'); } const y = $('#scroll').scrollTop; await viewPresent(); $('#scroll').scrollTop = y; return true; }
  const k = t.dataset && t.dataset.psel; if (!k) return false;
  const P = S.pres; P[k] = k === 'refPos' ? t.value : +t.value;
  if (k === 'top' && P.bot === P.top) P.bot = 0;
  if (k === 'bot' && P.bot === P.top) { P.bot = 0; toast('위와 같은 역본입니다'); }
  presSave(); const y = $('#scroll').scrollTop; await viewPresent(); $('#scroll').scrollTop = y; return true;
}

/* ----- 전체 화면 발표 ----- */
const DROID = () => (ANDROID() && window.DvarimAndroid) || null;   // 안드로이드 앱이 내어 주는 기능(전체 화면, 사진 폴더에 저장)
const presFull = on => { PS.fs = on; if (DROID()) { try { DROID().fullscreen(!!on); } catch (e) {} return; } if (TAURI) return TAURI.invoke('fullscreen', { on }).catch(() => {}); try { return on ? document.documentElement.requestFullscreen() : document.fullscreenElement && document.exitFullscreen(); } catch (e) {} };
async function presStart(i = 0) {
  if (!PV.slides.length) return toast('먼저 보여 줄 말씀을 넣어 주세요');
  await presFontsReady();
  PS.on = true; PS.slides = PV.slides.slice(); PS.i = Math.max(0, Math.min(i, PS.slides.length - 1)); PS.blank = false;
  const d = document.createElement('div'); d.id = 'pshow'; d.innerHTML = `<canvas id="pscv"></canvas><div class="phud" id="phud"></div>
    ${TOUCH ? `<div class="pctl" id="pctl"><button data-ps="prev" aria-label="앞 화면"><svg viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></svg></button><b id="pctln"></b><button data-ps="next" aria-label="다음 화면"><svg viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></svg></button><i></i><button data-ps="jump">구절 띄우기</button><button data-ps="blank">화면 가리기</button><button data-ps="end">끝내기</button></div>` : ''}
    <form id="pjump" hidden><input id="pjin" placeholder="성경절을 적고 Enter (예: 요 3:16)" aria-label="바로 띄울 성경절" autocomplete="off"></form>`;
  document.body.appendChild(d);
  lyOpen('pshow', () => presEnd(true));
  presFull(true); presShow(); presHud(true); if (TOUCH) presCtlShow(true, 4200);
}
/* 손가락용 조작 줄: 발표를 시작할 때와 화면 아래쪽을 눌렀을 때 잠깐 보인다 */
const presCtlOn = () => { const c = $('#pctl'); return !!c && c.classList.contains('on'); };
function presCtlShow(on, ms = 6000) {
  const c = $('#pctl'); if (!c) return; clearTimeout(PS.ctlT); c.classList.toggle('on', on);
  const b = $('#pctln'); if (b) b.textContent = `${PS.i + 1} / ${PS.slides.length}`;
  const k = c.querySelector('[data-ps=blank]'); if (k) k.textContent = PS.blank ? '다시 보이기' : '화면 가리기';
  if (on) PS.ctlT = setTimeout(() => c.classList.remove('on'), ms);
}
function presCtl(a) {
  if (a === 'end') return presEnd();
  if (a === 'jump') { presCtlShow(false); return presJump(true); }
  if (a === 'blank') { PS.blank = !PS.blank; presShow(); } else presStep(a === 'prev' ? -1 : 1);
  presCtlShow(true);
}
function presEnd(pop) {
  if (!PS.on) return; PS.on = false; const d = $('#pshow'); if (d) d.remove();
  presFull(false); if (!pop) lyClosed('pshow');
  if (S.view === 'present') { const k = PV.slides.indexOf(PS.slides[PS.i]); if (k >= 0) { PV.i = k; presPaint(); } }
}
function presShow() {
  const cv = $('#pscv'); if (!cv) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3), ar = S.pres.ratio === '4:3' ? 4 / 3 : 16 / 9, h = Math.min(innerHeight, innerWidth / ar);
  cv.style.height = h + 'px'; cv.style.width = h * ar + 'px'; cv.height = Math.round(h * dpr); cv.width = Math.round(h * ar * dpr);
  if (PS.blank) { const c = cv.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, cv.width, cv.height); } else presDraw(cv, PS.slides[PS.i]);
}
function presHud(long) {
  const h = $('#phud'); if (!h) return;
  if (TOUCH && (long || presCtlOn())) return;   // 손가락: 조작 줄이 쪽 번호를 보인다
  h.innerHTML = `<b>${PS.i + 1} / ${PS.slides.length}</b>${long ? '<span>← → 넘기기</span><span>Enter 구절 바로 띄우기</span><span>B 화면 가리기</span><span>Esc 끝내기</span>' : ''}`;
  h.classList.add('on'); clearTimeout(PS.hudT); PS.hudT = setTimeout(() => h.classList.remove('on'), long ? 3600 : 1100);
}
function presStep(d) {
  if (PS.blank) { PS.blank = false; return presShow(); }
  const n = PS.i + d; if (n < 0 || n >= PS.slides.length) return presHud();
  PS.i = n; const cv = $('#pscv'); cv.classList.remove('pin'); void cv.offsetWidth; presShow(); cv.classList.add('pin'); presHud();
}
function presJump(open) {
  const f = $('#pjump'); if (!f) return; f.hidden = !open; if (open) { $('#pjin').value = ''; $('#pjin').focus(); }
}
/* 발표 중 자판. 다른 단축키로 새지 않게 여기서 모두 받는다 */
function presKey(e) {
  const k = e.key, jump = !$('#pjump').hidden;
  if (jump) { if (k === 'Escape') { e.preventDefault(); presJump(false); } return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  if (k === 'Escape') return presEnd();
  if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ' || k === 'n') return presStep(1);
  if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp' || k === 'Backspace' || k === 'p') return presStep(-1);
  if (k === 'Home') { PS.i = 0; PS.blank = false; presShow(); return presHud(); }
  if (k === 'End') { PS.i = PS.slides.length - 1; PS.blank = false; presShow(); return presHud(); }
  if (k === 'b' || k === 'B' || k === '.' || k === 'ㅠ') { PS.blank = !PS.blank; return presShow(); }
  if (k === 'Enter' || k === '/') return presJump(true);
  if (k === 'F5') return;
}
async function presJumpGo(text) {
  const list = presParse(text); if (!list) return toast('성경절을 알아보지 못했습니다. 예: 요 3:16');
  const add = await presBuild(list); if (!add.length) return;
  add.forEach(s => { s.n = -1; }); PS.slides.splice(PS.i + 1, 0, ...add); PS.i++; PS.blank = false;
  presJump(false); presShow(); presHud();
}
window.addEventListener('resize', () => { if (PS.on) presShow(); });
document.addEventListener('contextmenu', e => { if (PS.on) { e.preventDefault(); if (byTouch()) presCtlShow(true); else if (!e.target.closest('#pjump')) presStep(-1); } });
/* 발표 중 좌우 쓸기: 왼쪽으로 밀면 다음, 오른쪽으로 밀면 앞 */
let PSW = null;
document.addEventListener('touchstart', e => { PSW = PS.on && e.touches.length === 1 && !e.target.closest('#pjump, #pctl') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
document.addEventListener('touchend', e => { const s = PSW; PSW = null; if (!s || !PS.on || e.touches.length) return; const p = e.changedTouches[0], dx = p.clientX - s.x; if (Math.abs(dx) >= 60 && Math.abs(p.clientY - s.y) < Math.abs(dx)) presStep(dx < 0 ? 1 : -1); }, { passive: true });
document.addEventListener('wheel', e => { if (PS.on && !PS.wheelLock) { PS.wheelLock = true; setTimeout(() => { PS.wheelLock = false; }, 220); presStep(e.deltaY > 0 ? 1 : -1); } }, { passive: true });
document.addEventListener('fullscreenchange', () => { if (PS.on && !TAURI && !document.fullscreenElement && PS.fs) presEnd(); });

/* ----- 그림으로 내보내기 ----- */
function presExportOpen(keep) {
  if (!PV.slides.length) return toast('먼저 보여 줄 말씀을 넣어 주세요');
  const X = S.pres.ex, seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-pex="${k}" data-v="${v}" aria-pressed="${String(X[k]) === String(v)}">${l}</button>`).join('')}</div>`;
  const msg = keep && $('#pexmsg') ? $('#pexmsg').innerHTML : '';
  $('#overlay').innerHTML = `<div class="dialog" id="pexBox" role="dialog" aria-label="이미지로 내보내기" style="width:min(600px,92vw)"><h2>이미지로 내보내기</h2>
    <div class="set">
      <label>크기<small>클수록 또렷하고 파일이 큽니다</small></label>${seg('h', PRES_EX.map(([h, n]) => [h, `${presW(h)}×${h}<small> ${n}</small>`]))}
      <label>파일 형식</label>${seg('fmt', [['png', 'PNG (가장 또렷함)'], ['jpg', 'JPG (작은 파일)']])}
      ${X.fmt === 'jpg' ? `<label>JPG 품질</label>${seg('jq', [[.95, '높게'], [.85, '보통'], [.7, '낮게']])}` : `<label>바탕<small>내 파워포인트 바탕 위에 글만 얹을 때</small></label>${seg('clear', [['false', '바탕 넣기'], ['true', '바탕 없이 (투명)']])}`}
    </div>
    <p class="tip" style="margin-top:16px">파워포인트 ${S.pres.ratio} 슬라이드에 넣으면 한 장을 꼭 맞게 채우도록 크기 정보를 함께 담습니다. 저장한 그림은 ${ANDROID() ? '갤러리(사진 폴더)' : OS === 'ios' ? '파일 앱 › 드바림 성경' : '사진 폴더'}의 "드바림 프레젠테이션"에 모입니다.</p>
    <div id="pexmsg" aria-live="polite">${msg}</div>
    <div class="foot"><button class="btn soft" data-close>닫기</button><span class="prow" style="margin:0"><button class="btn soft" data-pdo="copy">지금 화면 복사</button><button class="btn soft" data-pdo="one">지금 화면 저장</button><button class="btn" data-pdo="all">모두 저장 (${PV.slides.length}장)</button></span></div></div>`;
  ovShow();
}
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }; })();
/* 그림에 인쇄 밀도(dpi)를 적어 넣는다: 파워포인트가 슬라이드(높이 7.5인치)에 꼭 맞는 크기로 놓게 */
function presDpi(bytes, dpi) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {   // PNG: IHDR 뒤에 pHYs
    const ppm = Math.round(dpi / 0.0254), ch = new Uint8Array(21), dv = new DataView(ch.buffer);
    dv.setUint32(0, 9); ch.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); ch[16] = 1; dv.setUint32(17, CRC(ch.subarray(4, 17)));
    const out = new Uint8Array(bytes.length + 21); out.set(bytes.subarray(0, 33)); out.set(ch, 33); out.set(bytes.subarray(33), 54); return out;
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[6] === 0x4A && bytes[7] === 0x46 && bytes[8] === 0x49 && bytes[9] === 0x46) {   // JPEG: JFIF 머리의 밀도
    const d = Math.round(dpi); bytes[13] = 1; bytes[14] = d >> 8; bytes[15] = d & 255; bytes[16] = d >> 8; bytes[17] = d & 255;
  }
  return bytes;
}
async function presRender(sl, forClip) {
  const X = S.pres.ex, cv = document.createElement('canvas'); cv.height = X.h; cv.width = presW(X.h);
  const jpg = X.fmt === 'jpg' && !forClip;
  presDraw(cv, sl, { clear: !jpg && X.clear });
  const blob = await new Promise(res => cv.toBlob(res, jpg ? 'image/jpeg' : 'image/png', jpg ? X.jq : undefined));
  return { blob, ext: jpg ? 'jpg' : 'png', h: X.h };
}
const presFileName = (sl, i, ext) => `${String(i + 1).padStart(2, '0')} ${T.bk[sl.b].name} ${sl.c}_${sl.vs[0]}${sl.vs.length > 1 ? '-' + sl.vs[sl.vs.length - 1] : ''}.${ext}`;
function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }
async function presExport(mode) {
  const say = h => { const m = $('#pexmsg'); if (m) m.innerHTML = h; }, btn = $(`[data-pdo="${mode}"]`);
  busy(btn, true);
  // 맥·아이폰(사파리 계열)은 누른 바로 그 자리에서 불러야 복사를 허락한다. 그림은 나중에 채워지는 약속으로 넘긴다
  const early = mode === 'copy' && (MAC() || OS === 'ios') ? (async () => navigator.clipboard.write([new ClipboardItem({ 'image/png': presFontsReady().then(() => presRender(PV.slides[PV.i], true)).then(r => r.blob) })]))() : null;
  if (early) early.catch(() => {});
  await presFontsReady();
  try {
    if (mode === 'copy') {
      if (early) await early;
      else { const { blob } = await presRender(PV.slides[PV.i], true); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); }
      busy(btn, false); return say(`<p class="pexok">${SMARK_OK}지금 화면을 복사했습니다. ${TOUCH ? '붙여 넣을 곳을 길게 눌러 붙여 넣으세요.' : `파워포인트에서 ${MAC() ? '⌘V' : 'Ctrl+V'}로 붙여 넣으세요.`}</p>`);
    }
    const todo = mode === 'all' ? PV.slides.map((s, i) => [s, i]) : [[PV.slides[PV.i], PV.i]]; let last = '';
    for (const [n, [sl, i]] of todo.entries()) {
      if (todo.length > 1) say(`<p class="tip">저장하는 중… ${n + 1} / ${todo.length}</p>`);
      const { blob, ext, h } = await presRender(sl), bytes = presDpi(new Uint8Array(await blob.arrayBuffer()), h / 7.5), name = presFileName(sl, i, ext);
      if (DROID()) { const r = String(DROID().saveImage(name, b64(bytes))); if (r.slice(0, 3) !== 'ok:') throw new Error(r.replace(/^err:/, '')); last = r.slice(3); }
      else if (TAURI) last = await TAURI.invoke('save_image', { name, data: b64(bytes) });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes])); a.download = name; a.click(); last = name; }
    }
    busy(btn, false); say(`<p class="pexok">${SMARK_OK}${todo.length > 1 ? `${todo.length}장을 저장했습니다.` : '저장했습니다.'}<br><span class="tip">${esc(OS === 'ios' ? '파일 앱 › 드바림 성경 › 드바림 프레젠테이션' : last)}</span></p>${TAURI && !MOBILE() ? `<button class="btn soft" data-reveal="${esc(last)}">폴더 열기</button>` : ''}`);
  } catch (err) { busy(btn, false); say(`<p class="pexok bad">${mode === 'copy' ? '복사하지 못했습니다. "지금 화면 저장"을 써 주세요.' : '저장하지 못했습니다.'} <span class="tip">${esc(err && err.message || err)}</span></p>`); }
}

/* ---------- 누름과 자판 ---------- */
document.addEventListener('click', async e => {
  const t = e.target, el = s => t.closest(s);
  let x;
  if (PS.on || S.view === 'present' || el('[data-pex], [data-pdo]')) { if (await presClick(el, e)) return; }
  if (el('[data-updopen]')) return updOpen();
  if (el('[data-updx]')) { UPD.hide = true; return updPaint(); }
  if (el('[data-updgo]')) return updApply();
  if (el('[data-updskip]')) { S.updSkip = UPD.info ? UPD.info.version : ''; save('updSkip', S.updSkip); UPD.hide = true; closeOverlay(); return toast('이 버전은 다시 알리지 않습니다. 설정에서 언제든 확인할 수 있습니다'); }
  if (el('[data-updnow]')) return updCheck(true);
  if ((x = el('[data-tintopen]'))) return tpOpen(x);
  if ((x = el('[data-tintset]'))) return tpSet(x.dataset.tintset);
  if (el('[data-prepretry]')) { if (PREP.retry) PREP.retry(); return; }
  if (el('[data-viewsheet]')) return openViewSheet();
  if (el('[data-more]')) return openMore();
  if ((x = el('[data-goview]'))) { closeOverlay(); return show(x.dataset.goview); }
  if ((x = el('[data-vpick]'))) return openVersions(x.dataset.vpick);
  if (el('[data-sheetclose]')) return sheetSet(0);
  if (el('[data-sheetsize], [data-sheetgrab]')) { if (Date.now() - SH.dragAt < 400) return; return sheetSet(SH.n === 1 ? 2 : 1); }   // 손잡이를 누름: 손잡이만 → 절반 → 크게 → 절반
  if (el('[data-gfit]')) return gZoom(1);
  if (el('[data-settings]')) return openSettings();
  if ((x = el('[data-back]'))) { if ($('#vsBox')) closeOverlay(); return histMove(+x.dataset.back); }
  if ((x = el('[data-cho]'))) { D.cho = x.dataset.cho; D.text = ''; $('#dq').value = ''; D.n = 150; $('#scroll').scrollTop = 0; return drawDict(); }
  if ((x = el('[data-dlang]'))) { D.lang = x.dataset.dlang; D.n = 150; $$('[data-dlang]').forEach(b => b.setAttribute('aria-pressed', b === x)); return drawDict(); }
  if (el('[data-dmore]')) { D.n += 300; return drawDict(); }
  if ((x = el('[data-dcode]'))) { D.code = x.dataset.dcode; $$('.item.dic').forEach(b => b.classList.toggle('on', b === x)); sheetUp(x); sideFold(false, 1); return side(); }   // 사전에서 낱말을 고르면 접힌 칸도 편다
  if ((x = el('.rail button'))) return show(x.dataset.view);
  if (!el('#bmpop, #bmtab, .btn.hold')) bmHide();   // 북마크 목록: 밖을 누르면 닫힌다
  if (el('[data-bmclose]')) return bmHide();
  if (el('#bmtab')) return $('#bmpop') && !$('#bmpop').hidden ? bmHide() : bmOpen();
  if ((x = el('[data-bmdel]'))) { const [b, c, v] = x.previousElementSibling.dataset.go.split(',').map(Number); await q('delete from u.bookmarks where id=?', [+x.dataset.bmdel]);
    if (CH && CH.b === b && CH.c === c && S.view === 'read') { CH.marks.delete(v); redraw(v); } return bmOpen(); }
  if ((x = el('[data-bmclear]'))) { if (!held(x)) return; await q('delete from u.bookmarks'); toast('북마크를 모두 지웠습니다'); if (CH && S.view === 'read') { CH.marks.clear(); const y = $('#scroll').scrollTop; await viewRead(); $('#scroll').scrollTop = y; } return bmOpen(); }
  if (el('#vjtab')) { S.vjOn = !S.vjOn; save('vjOn', S.vjOn); applyLook(); return $('#vjtab').setAttribute('aria-pressed', S.vjOn); }
  if ((x = el('[data-copysel]'))) return copyDo(x.dataset.copysel);
  if ((x = el('[data-tagdel]'))) return x.parentElement.remove();
  if ((x = el('[data-notedel]'))) { if (!held(x)) return; const r = parseRef($('#nref').value); await q('delete from u.notes where id=?', [+x.dataset.notedel]); closeOverlay(); toast('기록을 삭제했습니다'); return noteDone(r); }
  if ((x = el('[data-tag]'))) { NT.tag = x.dataset.tag; return S.view === 'notes' ? viewNotes() : show('notes'); }
  if (t.id === 'overlay' || el('[data-close]')) return closeOverlay();
  if ((x = el('[data-xp]')) && byTouch() && !el('#xpop')) return xpArm(x, true);   // 손가락: 관주 단추는 먼저 본문을 풍선으로 보이고, 풍선의 [이 절로 가기]로 간다
  if ((x = el('[data-go]')) && !el('[data-delmark]')) { const [b, c, v] = x.dataset.go.split(',').map(Number); if (el('#side')) sheetSet(0); closeOverlay(); return go(b, c, v); }
  if ((x = el('[data-vj]'))) return verseJump(+x.dataset.vj);
  if ((x = el('[data-nav]'))) return nav(+x.dataset.nav);
  if (el('#where')) return openPicker();
  if (el('#pickBase')) return openVersions('base');
  if (el('#pickCmp')) return openVersions('cmp');
  if ((x = el('[data-slot]'))) return x.dataset.slot === 'base' ? openVersions('base') : openVersions('slot', +x.dataset.slot);
  if ((x = el('[data-versave]'))) {
    const ids = $$('#overlay input:checked').map(i => +i.value), m = x.dataset.versave;
    if (m === 'base') { if (ids[0]) { S.base = ids[0]; save('base', S.base); } }
    else if (m === 'slot') {   // 분할 보기의 한 칸만 바꾼다. 다른 칸에 이미 있는 역본이면 서로 자리를 바꾼다.
      const old = +x.dataset.slotv, nv = ids[0];
      if (nv && nv !== old) {
        if (nv === S.base) { S.base = old; save('base', S.base); S.cmp = S.cmp.map(i => i === old ? nv : i); }
        else { const j = S.cmp.indexOf(nv); S.cmp = S.cmp.map(i => i === old ? nv : i); if (j >= 0) S.cmp[j] = old; }
        save('cmp', S.cmp);
      }
    } else if (m === 'add') { const nv = ids[0]; if (nv && nv !== S.base && !S.cmp.includes(nv) && S.cmp.length < 8) { S.cmp.push(nv); save('cmp', S.cmp); } }
    else { S.cmp = [...S.cmp.filter(i => ids.includes(i)), ...ids.filter(i => !S.cmp.includes(i))].slice(0, 8); save('cmp', S.cmp); }
    if (S.split && $('#verses .pb')) { const t = splitSeen(); S.cur = S.v = t; }   // 칸을 바꿔도 보던 절 그대로
    closeOverlay(); S.sel = null; return viewRead();
  }
  if (el('[data-padd]')) return openVersions('add');
  if ((x = el('[data-pdel]'))) {   // 분할 보기의 칸 닫기. 첫 칸(기준)을 닫으면 다음 칸이 기준이 된다.
    const k = x.dataset.pdel;
    if (k === 'base') { const nb = CH.cmp[0] && CH.cmp[0].ver.vid; if (!nb) return; S.base = nb; S.cmp = S.cmp.filter(i => i !== nb); save('base', S.base); }
    else S.cmp = S.cmp.filter(i => i !== +k);
    save('cmp', S.cmp); S.sel = null; const t = splitSeen(); S.cur = S.v = t; return viewRead();
  }
  if ((x = el('[data-sidefold]'))) {   // 분할 보기 막대의 '풀이 칸 접기·펴기'
    if ($('#vsBox')) closeOverlay();
    return sideFold(!sideFolded());
  }
  if (el('#sfoldbtn')) { sideFold(true); return $('#unfold').focus({ preventScroll: true }); }   // 칸 맨 위 접기: 초점은 펴기 손잡이로
  if (el('#unfold')) { sideFold(false); return $('#sfoldbtn').focus({ preventScroll: true }); }
  if ((x = el('[data-sync]'))) {
    S.splitSync = !S.splitSync; save('splitSync', S.splitSync); x.setAttribute('aria-pressed', S.splitSync);
    const pb = $('#verses .pb'), at = pb && paneAt(pb); if (S.splitSync && at) splitTo(...at); return;
  }
  if ((x = el('[data-slotdel]'))) { S.cmp = S.cmp.filter(i => i !== +x.dataset.slotdel); save('cmp', S.cmp); closeOverlay(); S.sel = null; return viewRead(); }
  if ((x = el('[data-mode]'))) {
    const m = x.dataset.mode; if ($('#vsBox')) closeOverlay();
    if (S.split && m !== 'split') { const t = splitSeen(); if (t) { S.cur = S.v = t; save('ref', [S.b, S.c, t]); } }   // 분할 보기에서 보던 절로
    S.split = m === 'split'; save('split2', S.split);
    if (m !== 'split') { S.study = m === 'study'; save('study', S.study); }
    await viewRead(); if (S.split) return;
    const c = $('#v' + S.cur); if (c && S.cur > 1) c.scrollIntoView({ block: 'center' }); return;
  }
  if ((x = el('[data-qk]'))) {
    const k = x.dataset.qk, on = S.quickKeys.includes(k);
    if (on && S.quickKeys.length === 1) { toast('단축키를 하나 이상 골라 두어야 합니다'); return; }
    S.quickKeys = on ? S.quickKeys.filter(y => y !== k) : [...S.quickKeys, k]; save('quickKeys', S.quickKeys); quickKeysSet();
    return openSettings();
  }
  if (el('[data-qkrec]')) return qkRecord(!QK_REC);
  if ((x = el('[data-qf]'))) {
    const k = x.dataset.qf, v = x.dataset.v; S.quickFmt = fmtFix({ ...S.quickFmt, [k]: v === 'true' ? true : v === 'false' ? false : v }); save('quickFmt', S.quickFmt);
    return setKeep();
  }
  if ((x = el('[data-tog]'))) {
    const k = x.dataset.tog, v = x.dataset.v === '1'; S[k] = v; save(k, v); if (k === 'vline') applyLook();
    if (k === 'quick') quickSet(v);
    if ((k === 'xrefShow' || k === 'cmpTag') && S.view === 'read') { const y = $('#scroll').scrollTop; await viewRead(); $('#scroll').scrollTop = y; }
    return openSettings();
  }
  if ((x = el('[data-fs]'))) { const pb = $('#verses .pb'), at = pb && paneAt(pb); S.fs = Math.max(14, Math.min(30, S.fs + +x.dataset.fs * 1.5)); applyLook(); save('fs', S.fs); if (at) splitTo(...at); if ($('#setBox')) openSettings(); if ($('#vsBox')) openViewSheet(); return; }
  if ((x = el('[data-set]')) && x.dataset.set === 'grandMode') { grandModeSet(x.dataset.v); return setKeep(); }
  if ((x = el('[data-set]'))) { const k = x.dataset.set, v = k === 'theme' || k === 'font' ? x.dataset.v : +x.dataset.v; S[k] = v; applyLook(); save(k, v); return openSettings(); }
  if (el('[data-setreset]')) {
    const xs = S.xrefShow && S.cmpTag;
    grandModeSet('scroll');
    Object.assign(S, { font: 'batang', cmpTag: true, vline: true, fs: 18.5, theme: 'system', sw: 500, lh: 1.95, os: 1, copyRef: true, tapOpen: false, xrefShow: true, quick: true, quickKeys: ['ctrl+13'], quickFmt: fmtFix() }); applyLook();
    for (const k of ['font', 'cmpTag', 'vline', 'fs', 'theme', 'sw', 'lh', 'os', 'copyRef', 'tapOpen', 'xrefShow', 'quick', 'quickKeys', 'quickFmt']) save(k, S[k]);
    quickSet(true); quickKeysSet(); if (!xs && S.view === 'read') { const y = $('#scroll').scrollTop; await viewRead(); $('#scroll').scrollTop = y; }
    return openSettings();
  }
  if ((x = el('[data-key]'))) { PK.typed = x.dataset.key === 'del' ? PK.typed.slice(0, -1) : PK.typed + x.dataset.key; return drawPicker(); }
  if ((x = el('[data-pb]'))) { PK.b = +x.dataset.pb; return drawPicker(); }
  if (el('[data-pback]')) { PK.b = 0; PK.typed = ''; return drawPicker(); }
  if ((x = el('[data-pc]'))) { const b = PK.b; closeOverlay(); return go(b, +x.dataset.pc, 1); }
  if ((x = el('[data-tab]'))) { S.tab = x.dataset.tab; return side(); }
  if ((x = el('[data-lex]'))) { S.lexLang = x.dataset.lex; save('lexLang', S.lexLang); return side(); }
  if ((x = el('[data-comm]'))) { S.comm = x.dataset.comm === 'grand' ? 'grand' : +x.dataset.comm; G.p = 0; return side(); }
  if ((x = el('[data-gp]'))) { if (gScroll()) return gGo(G.p + +x.dataset.gp); G.p = Math.max(1, Math.min(G.max, G.p + +x.dataset.gp)); G.hit = null; return drawGrand(); }
  if (el('[data-gwide]')) { G.wide = !G.wide; $('.app').classList.toggle('gwide', G.wide); return drawGrand(true); }
  if ((x = el('[data-codesearch]'))) { S.search = { text: x.dataset.codesearch, vid: S.base, range: 'all' }; return show('search'); }
  if (el('#sgo')) return runSearch();
  if (el('[data-gcopy]')) { if (!GA) return; const t = GA.groups.filter(g => g.rows.length).map(g => { const body = g.rows.map(r => r[1]).join('\n'); return S.copyRef ? fmtAttach(body, fmtRef(g.b, g.label, GA.vid)) : body; }).join('\n\n');
    try { await navigator.clipboard.writeText(t); toast('모두 복사했습니다'); } catch (err) { toast('복사하지 못했습니다'); } return; }
  if ((x = el('[data-hist]'))) { $('#sq').value = x.dataset.hist; return runSearch(); }
  if ((x = el('[data-undo]'))) { e.stopPropagation(); return undoCancel(x.closest('.is-undo')); }
  if ((x = el('[data-delmark]'))) { e.stopPropagation(); const row = x.closest('.item'), id = +x.dataset.delmark, ref = $('.ref', row).textContent;
    return undoable(row, `${ref} 북마크를 지웠습니다`, () => q('delete from u.bookmarks where id=?', [id]), () => { const n = $$('#view .item').length, c = $('#view .count'); if (!n) viewMarks(); else if (c) c.textContent = n + '절'; }); }
  if ((x = el('[data-rb]'))) { if (Date.now() - LP.at < 800) return; await addRead(+x.dataset.rb, +x.dataset.rc, RMODE); const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y; return; }   // 길게 눌러 줄인 직후의 누름은 버린다
  if ((x = el('[data-ptab]'))) { PLN.tab = x.dataset.ptab; MO.planIn = PLN.tab !== 'sched'; PLN.jump = true; save('planTab', PLN.tab); $('#scroll').scrollTop = 0; return viewPlan(); }
  if (el('[data-ptoday]')) { const n = $('.sday.today'); if (n) n.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  if (el('[data-pstartnow]')) { setPlanStart(ymd(new Date())); PLN.jump = true; return viewPlan(); }
  if (el('[data-pstartorig]')) { setPlanStart(PLAN2.start); PLN.jump = true; return viewPlan(); }
  if ((x = el('[data-pkind]'))) { PLN.kind = x.dataset.pkind === 'two' ? 'two' : 'book'; PLN.jump = true; save('planKind', PLN.kind); $('#scroll').scrollTop = 0; return viewPlan(); }
  if ((x = el('[data-rmode]'))) { RMODE = +x.dataset.rmode; const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y; return; }
  if ((x = el('[data-rbook]'))) { await addReadBook(+x.dataset.rbook, RMODE); const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y; toast(`${T.bk[+x.dataset.rbook].name} 전체를 ${RMODE === 1 ? '한 번 더 읽음으로 표시했습니다' : '하나씩 줄였습니다'}`); return; }
  if ((x = el('[data-rall]'))) { if (held(x)) { busy(x, true); await q('begin'); for (const k of T.books) await addReadBook(k.b, RMODE); await q('commit'); const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y; toast(RMODE === 1 ? '성경 전체를 한 번 더 읽음으로 표시했습니다' : '성경 전체에서 하나씩 줄였습니다'); } return; }   // 길게 눌러야 한다(짧게 누르면 안내만)
  if (el('[data-backup]')) return makeBackup();
  if (el('[data-restore]')) { const f = $('#bkfile'); f.value = ''; f.click(); return; }
  if ((x = el('[data-reveal]'))) { if (TAURI) TAURI.invoke('reveal', { path: x.dataset.reveal }).catch(() => toast('폴더를 열지 못했습니다')); return; }
  if ((x = el('[data-bkgo]'))) { const m = x.dataset.bkgo; if (m === 'cancel') { BK = null; $('#bkmsg').innerHTML = ''; return; } if (!BK) return; if (m === 'replace' && !held(x)) return; return bkApply(m); }   // 바꾸기는 길게 눌러야 한다
  if (el('[data-newnote]')) return openNote(0);
  if ((x = el('[data-editnote]'))) return openNote(+x.dataset.editnote);
  if ((x = el('[data-delnote]'))) { const row = x.closest('.note'), id = +x.dataset.delnote, ti = $('h4', row).textContent;
    return undoable(row, `"${ti}" 기록을 삭제했습니다`, () => q('delete from u.notes where id=?', [id]), () => { if (!$('#view .note')) viewNotes(); }); }
  if ((x = el('#readBtn, #readUndo'))) { const n = await addRead(S.b, S.c, x.id === 'readUndo' ? -1 : 1); CH.readN = n; CH.read = n ? (x.id === 'readUndo' ? CH.read : now()) : null; toast(n ? `${n}번 읽음으로 표시했습니다` : '읽음 표시를 지웠습니다'); x.parentElement.querySelectorAll('#readBtn, #readUndo, #readStat').forEach(k => k.remove()); $('.sheet .foot').insertAdjacentHTML('afterbegin', readBtnHtml()); return; }
  if (el('.sdiv')) return;                                     // 칸 경계선을 끈 것
  const clearSel = () => { if (S.sel) { S.sel = null; mark(); side(); } };
  const vs = el('.verse, .pv');
  // 여러 절 선택: Shift를 누른 채 누르거나, [여러 절 선택]을 누른 뒤 끝 절을 누른다
  if (vs && S.view === 'read' && !S.split && (e.shiftKey || S.pick) && (S.anc || S.cur) && !el('.acts, .xr, .inter, [data-xopen], [data-bm], [data-memo]')) { getSelection().removeAllRanges(); return setRange(+vs.dataset.v); }
  if (!el('button') && dragged()) return;                      // 끌어서 글자를 고른 것은 누름으로 치지 않는다(고른 글자를 지키려고)
  if (!vs) { if (S.view === 'read' && el('#scroll') && !el('button,a,input,select,textarea,.vrail')) { clearSel(); clearCur(); } return; }   // 빈 곳: 낱말도 절도 선택을 푼다
  const v = +vs.dataset.v;
  if (S.split && !S.splitSide) return setCur(v);               // 분할 보기에서 풀이 칸이 접혀 있으면 조용히 지금 절만
  if (el('[data-bm]')) return toggleMark(v);
  if (el('[data-memo]')) { const r = await q('select id from u.notes where b=? and c=? and v=? order by up desc limit 1', [S.b, S.c, v]); return openNote(r[0] ? r[0][0] : 0, S.b, S.c, v); }
  if (el('[data-xopen]')) { S.tab = 'xref'; sheetUp(); sideFold(false, 1); if (S.cur === v) side(); else setCur(v); return; }
  if ((x = el('[data-act]'))) {
    const a = x.dataset.act;
    if (a === 'unsel') return clearCur();
    if (a === 'range') { S.pick = !S.pick; x.setAttribute('aria-pressed', S.pick); if (S.pick) toast('끝 절을 누르면 그 사이의 절이 함께 선택됩니다'); return; }
    if (S.rng && (a === 'mark' || a === 'hl' || a === 'note' || a === 'copy')) {   // 고른 절 모두에
      const vv = rngVs(), [ra, rz] = S.rng, label = `${S.c}:${ra}-${rz}`, y = $('#scroll').scrollTop;
      if (a === 'mark') { const all = vv.every(k => CH.marks.has(k));
        for (const k of vv) { if (all) { await q('delete from u.bookmarks where b=? and c=? and v=?', [S.b, S.c, k]); CH.marks.delete(k); } else if (!CH.marks.has(k)) { await q('insert or ignore into u.bookmarks(b,c,v,at) values(?,?,?,?)', [S.b, S.c, k, now()]); CH.marks.add(k); } }
        toast(all ? `${vv.length}절의 북마크를 지웠습니다` : `${vv.length}절을 북마크에 담았습니다`); }
      if (a === 'hl') { const all = vv.every(k => CH.hls.has(k));
        for (const k of vv) { if (all) { await q('delete from u.highlights where b=? and c=? and v=?', [S.b, S.c, k]); CH.hls.delete(k); } else if (!CH.hls.has(k)) { await q('insert or ignore into u.highlights(b,c,v) values(?,?,?)', [S.b, S.c, k]); CH.hls.add(k); } } }
      if (a === 'mark' || a === 'hl') { vv.forEach(k => { const n = $('#v' + k); if (n) n.outerHTML = verseHtml(k); }); mark(); $('#scroll').scrollTop = y; return popOn(S.cur, a); }
      if (a === 'note') { await openNote(0, S.b, S.c, ra); const ti = $('#ntitle'); if (ti && !ti.value) ti.value = `${T.bk[S.b].name} ${label}`; return; }
      if (a === 'copy') return copyAsk(vv, label, S.copyRef);
    }
    if (a === 'mark') { await toggleMark(v); return popOn(v, 'mark'); }
    if (a === 'hl') { if (CH.hls.has(v)) { await q('delete from u.highlights where b=? and c=? and v=?', [S.b, S.c, v]); CH.hls.delete(v); } else { await q('insert or ignore into u.highlights(b,c,v) values(?,?,?)', [S.b, S.c, v]); CH.hls.add(v); } redraw(v); return popOn(v, 'hl'); }
    if (a === 'note') return openNote(0, S.b, S.c, v);
    if (a === 'comm') { S.tab = 'comm'; sheetUp(); sideFold(false, 1); return side(); }   // '주석 보기'·관주 열기: 접힌 칸을 편다
    if (a === 'copy') return copyAsk([v], `${S.c}:${v}`, true);
  }
  if ((x = el('[data-num]'))) { if (!S.study) { S.open.has(v) ? S.open.delete(v) : S.open.add(v); } S.cur = S.cur === v ? v : S.cur; setCur(v); redraw(v); if (S.open.has(v) && !S.study) arrive($(`#v${v} .inter`)); return; }
  const w = el('[data-c]');
  if (w) { const k = keyOf(w), code = w.dataset.c;
    if (S.sel && S.sel.key === k) { clearSel(); clearCur(); return; }   // 이미 고른 낱말을 다시 누르면 낱말도 절도 푼다
    // 오른쪽 칸에서 고른 탭(낱말 풀이·주석·관주)은 다른 절이나 낱말을 눌러도 바꾸지 않는다
    setCur(v); S.sel = { code, key: k }; mark();
    /* 휴대폰·탭 세로: 판이 이미 열려 있거나 설정에서 바로 열기를 골랐을 때만 판을 올린다.
       그렇지 않으면 손잡이 줄에 낱말의 뜻만 보인다(읽다가 스친 낱말이 화면을 가리지 않게) */
    if (sheetMode() && !SH.n && !S.tapOpen) S.tab = 'word'; else sheetUp(w);
    return side(); }
  if (!el('button')) { const had = !!S.sel; clearSel(); if (!had && S.cur === v && !S.rng) return clearCur(); }   // 낱말이 아닌 자리: 고른 절을 다시 누르면 선택을 푼다
  setCur(v);
});
/* 마우스의 뒤로(3)·앞으로(4) 버튼 */
for (const ev of ['mousedown', 'mouseup', 'auxclick']) document.addEventListener(ev, e => {
  if (e.button !== 3 && e.button !== 4) return;
  e.preventDefault(); if (ev === 'mouseup') histMove(e.button === 3 ? -1 : 1);
}, true);
let dqT = 0;
document.addEventListener('input', e => { if (e.target.id === 'dq') { clearTimeout(dqT); dqT = setTimeout(() => { D.text = e.target.value; D.n = 150; drawDict(); }, 180); } });
document.addEventListener('toggle', e => { if (e.target.id === 'formsFold') S.formsOpen = e.target.open; }, true);
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'vsGo') {   // 보기 판의 장절 바로 가기
    const r = parseRef($('#vgoto').value);
    if (!r) { const t = $('#vgoto').value.trim(); if (!gatherRefs(t)) return toast('성경절을 알아보지 못했습니다. 예: 창 5:3 또는 행 2:14, 36-47'); $('#vgoto').blur(); closeOverlay(); S.search = { text: t, vid: S.base, range: 'all' }; return show('search'); }
    $('#vgoto').blur(); closeOverlay(); return go(...r);
  }
  if (e.target.id === 'presAdd') { if (await presAddText($('#pref').value)) { const i = $('#pref'); if (i) i.value = ''; } return; }
  if (e.target.id === 'pjump') return presJumpGo($('#pjin').value);
  if (e.target.id !== 'noteForm') return;
  if (document.activeElement === $('#ntag') && $('#ntag').value.trim()) return tagAdd();   // 태그 칸에서 엔터: 저장하지 않고 태그만 더한다
  tagAdd();
  const r = parseRef($('#nref').value) || [S.b, S.c, S.cur || 1], id = +e.target.dataset.id, title = $('#ntitle').value.trim(), body = $('#nbody').value, tags = $$('#ntags [data-t]').map(x => x.dataset.t).join(',');
  if (!title && !body.trim() && !tags) return toast('제목이나 내용을 적어 주세요');
  if (id) await q('update u.notes set b=?,c=?,v=?,title=?,body=?,up=?,tags=? where id=?', [...r, title, body, now(), tags, id]);
  else await q('insert into u.notes(b,c,v,title,body,at,up,tags) values(?,?,?,?,?,?,?,?)', [...r, title, body, now(), now(), tags]);
  closeOverlay(); toast('기록을 저장했습니다'); noteDone(r);
});
document.addEventListener('keydown', e => {
  if (PS.on) return presKey(e);
  if (e.key === 'Enter' && e.target.id === 'ntag') { e.preventDefault(); if (!e.isComposing) tagAdd(); return; }   // 태그 칸의 엔터는 저장이 아니라 태그 더하기
  const typing =/INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
  if (e.key === 'F5' && S.view === 'present' && $('#overlay').hidden) { e.preventDefault(); return presStart(PV.i); }
  if (e.key === 'Escape') { if (TP.el) return tpHide(true); if (XP.on) return xpHide(); if (!$('#overlay').hidden) return closeOverlay(); if ($('#bmpop') && !$('#bmpop').hidden) return bmHide(); if (S.sel) { S.sel = null; mark(); side(); } else if (S.view === 'read') clearCur(); return; }
  if ((e.ctrlKey || e.altKey || (MAC() && e.metaKey)) && !typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); return histMove(e.key === 'ArrowLeft' ? -1 : 1); }
  if ((e.ctrlKey || (MAC() && e.metaKey)) && e.key === ',') { e.preventDefault(); return openSettings(); }
  if ((e.ctrlKey || (MAC() && e.metaKey)) && !e.altKey && !e.shiftKey && (e.code === 'Backslash' || e.key === '\\' || e.key === '₩') && $('#overlay').hidden) { if (S.view === 'read' || S.view === 'dict') { e.preventDefault(); const f = document.activeElement, on = !sideFolded(); sideFold(on); if (on && f && ($('#side').contains(f) || f.id === 'sfoldbtn')) $('#unfold').focus({ preventScroll: true }); if (!on && f && f.id === 'unfold') $('#sfoldbtn').focus({ preventScroll: true }); } return; }   // Ctrl+\ 오른쪽 칸 접기·펴기
  if (e.key === 'Enter' && e.target.id === 'goto') { const r = parseRef(e.target.value); if (r) { e.target.value = ''; e.target.blur(); go(...r); } else if (gatherRefs(e.target.value)) { S.search = { text: e.target.value.trim(), vid: S.base, range: 'all' }; show('search'); } else toast('성경절을 알아보지 못했습니다. 예: 창 5:3 또는 행 2:14, 36-47'); return; }
  if (e.key === 'Enter' && e.target.id === 'sq') return runSearch();
  if (PK && !PK.b && !e.ctrlKey && !e.altKey && !e.metaKey) { const k = QW[e.key.toLowerCase()] || ('ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ'.includes(e.key) ? e.key : null);
    if (k) { PK.typed += k; return drawPicker(); } if (e.key === 'Backspace') { PK.typed = PK.typed.slice(0, -1); return drawPicker(); } }
  if (e.key === 'F7') { e.preventDefault(); return show('search'); }
  if (e.altKey && S.view === 'read') {
    const k = MAC() && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();   // 맥의 ⌥글쇠는 e.key가 ¥·∂ 같은 기호로 온다
    if (k === 'y') return nav(-1); if (k === 'u') return nav(1); if (k === 'k') { e.preventDefault(); return openPicker(); }
    if (k === 'd') { e.preventDefault(); return $('#goto').focus(); }
    if (k === 'b' || k === 'n') { const i = CH.vs.indexOf(S.cur || S.v || 1) + (k === 'n' ? 1 : -1); if (CH.vs[i]) { setCur(CH.vs[i]); if (S.split) splitTo(CH.vs[i]); else $('#v' + CH.vs[i]).scrollIntoView({ block: 'center' }); } return; }
  }
  if (!typing && S.view === 'read' && !e.altKey && !e.ctrlKey && $('#overlay').hidden) { if (e.key === 'ArrowLeft') nav(-1); if (e.key === 'ArrowRight') nav(1); }
});
initGrip();
document.addEventListener('change', e => {
  if (e.target.id === 'bkfile' && e.target.files[0]) bkPicked(e.target.files[0]);
  if (e.target.id === 'pstart') { if (/^\d{4}-\d\d-\d\d$/.test(e.target.value)) { setPlanStart(e.target.value); PLN.jump = true; viewPlan(); } return; }
  if (e.target.id === 'pbgfile' || (e.target.dataset && e.target.dataset.psel)) return presChange(e.target);
  const k = e.target.dataset && e.target.dataset.qfsel;
  if (k) { S.quickFmt = fmtFix({ ...S.quickFmt, [k]: e.target.value }); save('quickFmt', S.quickFmt); setKeep(); }
});
// 손가락은 길게 누름(아래 LP)이 맡는다
document.addEventListener('contextmenu', async e => { const x = e.target.closest('[data-rb]'); if (!x) return; e.preventDefault(); if (byTouch() || Date.now() - LP.at < 800) return; await addRead(+x.dataset.rb, +x.dataset.rc, -1); const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y; });

/* ---------- 휴대폰·탭: 아래에서 올라오는 풀이 판 ----------
   휴대폰(phone)과 탭 세로(tabp)에서는 오른쪽 칸(#side)을 화면 아래에 붙인다. 판 크기는 SH.n — 0 손잡이만, 1 절반쯤, 2 거의 전체.
   판이 열려도 위쪽 본문은 그대로 넘겨 볼 수 있다(가림막 없음). 닫아도 본문에서 고른 낱말·절은 그대로. */
const SH = { n: 0, h: 0, sb: 0, dragAt: 0 };
const sheetMode = () => !!ROOT.dataset.lay;
/* 판이 놓일 자리: 아래 막대(휴대폰 세로) 위, 왼쪽 메뉴(탭 세로·휴대폰 가로) 오른쪽 */
function sheetRoom() {
  const r = $('.rail').getBoundingClientRect(), under = r.width > innerWidth / 2;   // 메뉴가 아래 막대로 누워 있는가
  const sb = under ? Math.max(0, innerHeight - r.top) : 0, sl = under ? 0 : Math.max(0, r.right);
  const top = Math.max(8, $('#bar').getBoundingClientRect().top + 8);
  return { sb, sl, room: Math.max(120, innerHeight - sb - top - 48) };   // 48: 손잡이 높이
}
function sheetPlace(h) {
  if (!sheetMode()) return;
  const { sb, sl, room } = sheetRoom();
  const want = h != null ? h : SH.n === 2 ? room : SH.n === 1 ? Math.round(room * (innerWidth > innerHeight ? 0.62 : 0.52)) : 0;
  SH.h = Math.max(0, Math.min(room, want)); SH.sb = sb;
  const st = ROOT.style;
  st.setProperty('--sb', sb + 'px'); st.setProperty('--sl', sl + 'px'); st.setProperty('--shh', SH.h + 'px'); st.setProperty('--shv', (SH.h + 48) + 'px');
}
/* pop: 뒤로 단추로 닫힘 */
function sheetSet(n, pop) {
  const was = SH.n; SH.n = sheetMode() ? n : 0;
  if (sheetMode()) { ROOT.dataset.sheet = SH.n; sheetPlace(); }
  const b = $('[data-sheetsize]'); if (b) b.setAttribute('aria-label', SH.n === 2 ? '풀이 판 작게' : '풀이 판 크게');
  if (SH.n && !was) lyOpen('sheet', () => sheetSet(0, true));
  else if (!SH.n && was && !pop) lyClosed('sheet');
}
/* 내용이 생겼을 때 판을 올린다. el: 누른 낱말 — 판에 가리면 본문을 조금 올려 보인다 */
function sheetUp(el) {
  if (!sheetMode()) return;
  if (!SH.n) sheetSet(1);
  if (!el) return;
  setTimeout(() => {
    const r = el.getBoundingClientRect(), lim = innerHeight - SH.sb - SH.h - 48 - 12, sc = el.closest('.scroll, .pb') || $('#scroll');
    if (r.bottom > lim) sc.scrollBy({ top: r.bottom - lim + 24, behavior: 'smooth' });
  }, 300);
}
function sheetLabel() {
  const l = $('#shlabel'); if (!l) return;
  l.textContent = S.view === 'dict' ? '사전 풀이' : T.xref ? '낱말 풀이 · 주석 · 관주' : '낱말 풀이 · 주석';
  $('#shandle').classList.remove('peek');
}
/* 고른 낱말을 손잡이 줄에 한 줄로: 원어 · 소리 · 이 자리의 뜻. 누르면 풀이 판이 열린다 */
function sheetPeek(L, lemma, pron, gloss) {
  const l = $('#shlabel'); if (!l || !sheetMode()) return;
  const was = $('#shandle').classList.contains('peek') ? l.innerHTML : '';
  l.innerHTML = `<b class="${L}">${esc(lemma)}</b>${pron ? `<em>${esc(pron)}</em>` : ''}${gloss && gloss !== '_' ? `<u>${esc(gloss)}</u>` : ''}`;
  const h = $('#shandle'); h.classList.add('peek');
  if (!SH.n) { h.classList.remove('pop'); void h.offsetWidth; h.classList.add('pop'); }
  rollLine(l, was);   // 낱말 뜻이 바뀌면 앞 뜻은 위로, 새 뜻은 아래에서
}
/* 손잡이 끌기: 손을 떼면 가까운 크기로 */
(function sheetDrag() {
  const hd = $('#shandle'); let st = null;
  hd.addEventListener('pointerdown', e => { if (!sheetMode() || e.target.closest('[data-sheetsize],[data-sheetclose]')) return; st = { y: e.clientY, h: SH.h, moved: false }; hd.setPointerCapture(e.pointerId); });
  hd.addEventListener('pointermove', e => {
    if (!st) return; const dy = st.y - e.clientY;
    if (!st.moved && Math.abs(dy) < 6) return;   // 작은 떨림은 그냥 누름
    st.moved = true; ROOT.classList.add('shdrag'); sheetPlace(st.h + dy);
  });
  const end = () => {
    if (!st) return; const s = st; st = null; ROOT.classList.remove('shdrag'); if (!s.moved) return;
    SH.dragAt = Date.now();
    const { room } = sheetRoom(), f = SH.h / room, up = SH.h > s.h;
    sheetSet(f < (up ? 0.12 : 0.3) ? 0 : f < (up ? 0.6 : 0.78) ? 1 : 2);
  };
  hd.addEventListener('pointerup', end); hd.addEventListener('pointercancel', end);
})();
window.addEventListener('resize', () => {
  if (layout()) {   // 기기를 돌려 배치가 바뀜(탭 세로 ↔ 가로)
    if (sheetMode()) ROOT.dataset.sheet = SH.n; else { delete ROOT.dataset.sheet; if (SH.n) { SH.n = 0; lyClosed('sheet'); } }
    if ($('#gwrap .gpg')) drawGrand(true);
    foldApply();   // 휴대폰·탭 세로(아래 판)에서는 접기가 없다
    if (S.view === 'dict' || S.view === 'read') side();
  }
  sheetPlace(); kbFix();
});

/* ---------- 휴대폰: 보기 판(읽는 방식·역본·글자 크기·지나온 자리·바로 가기)과 더보기 판 ---------- */
function openViewSheet() {
  const base = T.ver[S.base];
  $('#overlay').innerHTML = `<div class="dialog bs" id="vsBox" role="dialog" aria-label="보기"><h2>보기</h2>
    <div class="sec">읽는 방식</div><div class="seg full">${modeBtns()}</div>
    ${S.split ? `<div class="sec">역본 칸</div><div class="vsrow"><button class="chip" data-sync aria-pressed="${S.splitSync}">함께 넘기기</button>${foldBtnHtml()}</div>
      <p class="tip">칸은 옆으로 밀어 넘깁니다. 역본은 칸 머리의 이름을 눌러 바꿉니다.</p>`
    : `<div class="sec">역본</div><div class="vsrow"><button class="btn soft vsv" data-vpick="base"><small>기준 역본</small>${esc(base.name)}</button><button class="btn soft vsv" data-vpick="cmp"><small>대조 역본</small>${S.cmp.length}개</button></div>`}
    <div class="sec">본문 글자 크기</div><div class="step"><button data-fs="-1" aria-label="글자 작게">−</button><b>${S.fs}px</b><button data-fs="1" aria-label="글자 크게">+</button></div>
    ${!S.split && CH && CH.vs.length > 1 ? `<div class="sec">이 장의 절로 가기</div><div class="grid nums vjg">${CH.vs.map(v => `<button data-vj="${v}">${v}</button>`).join('')}</div>` : ''}
    <div class="sec">지나온 자리</div><div class="vsrow"><button class="btn soft" data-back="-1"${HIST.i > 0 ? '' : ' disabled'}>← 직전에 보던 곳</button><button class="btn soft" data-back="1"${HIST.i < HIST.list.length - 1 ? '' : ' disabled'}>다시 앞으로 →</button></div>
    <div class="sec">장절 바로 가기</div><form class="vsgo" id="vsGo"><input type="text" id="vgoto" class="go" placeholder="창 5:3 또는 5:3" autocomplete="off" enterkeyhint="go" aria-label="장절 바로 가기"><button class="btn">가기</button></form>
    <div class="foot"><span></span><button class="btn" data-close>닫기</button></div></div>`;
  ovShow();
}
function openMore() {
  const ic = v => { const s = $(`.rail [data-view="${v}"] svg`) || $('.rail [data-settings] svg'); return s ? s.outerHTML : ''; };
  $('#overlay').innerHTML = `<div class="dialog bs" id="moreBox" role="dialog" aria-label="더보기"><h2>더보기</h2><div class="mlist">
    <button data-goview="plan"${S.view === 'plan' ? ' aria-current="page"' : ''}>${ic('plan')}<span>성경읽기표<small>읽은 장을 표시하고 몇 독째인지 봅니다</small></span></button>
    <button data-goview="notes"${S.view === 'notes' ? ' aria-current="page"' : ''}>${ic('notes')}<span>성경연구기록<small>묵상과 연구를 적어 둡니다</small></span></button>
    <button data-goview="present"${S.view === 'present' ? ' aria-current="page"' : ''}>${ic('present')}<span>프레젠테이션<small>말씀을 큰 화면으로 띄우거나 그림으로 저장합니다</small></span></button>
    <button data-settings>${ic('')}<span>설정<small>화면 밝기, 글자, 백업과 복구</small></span></button></div>
    <div class="foot"><span></span><button class="btn" data-close>닫기</button></div></div>`;
  ovShow();
}

/* ---------- 터치 몸짓 ---------- */
/* 본문 좌우 쓸기로 이전/다음 장 (토브성경 기준값: 가로 120px 이상, 세로 흔들림 30px 이내, 1초 안).
   분할 보기, 글자를 고르는 중, 가로로 넘기는 칸 안, 확대해 본 때는 넘기지 않는다. */
let SW = null;
document.addEventListener('touchstart', e => {
  SW = null;
  if (!TOUCH || e.touches.length !== 1 || S.view !== 'read' || S.split || !$('#overlay').hidden) return;
  if (window.visualViewport && visualViewport.scale > 1.01) return;
  const t = e.target; if (!t.closest || !t.closest('#scroll')) return;
  for (let n = t; n && n.id !== 'scroll'; n = n.parentElement) if (n.scrollWidth > n.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return;
  SW = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
}, { passive: true });
document.addEventListener('touchmove', e => { if (SW && e.touches.length > 1) SW = null; }, { passive: true });
document.addEventListener('touchend', e => {
  const s = SW; SW = null; if (!s || e.touches.length) return;
  const p = e.changedTouches[0], dx = p.clientX - s.x, dy = p.clientY - s.y;
  if (Math.abs(dx) < 120 || Math.abs(dy) > 30 || Date.now() - s.t > 1000) return;
  const sel = getSelection(); if (sel && !sel.isCollapsed && sel.toString().trim()) return;
  nav(dx < 0 ? 1 : -1);
}, { passive: true });
/* 읽기표: 마우스 오른쪽 단추 대신 길게 누르면 하나 줄이기 */
const LP = { t: 0, x: 0, y: 0, at: 0 };
document.addEventListener('pointerdown', e => {
  clearTimeout(LP.t); if (e.pointerType !== 'touch') return;
  const c = e.target.closest && e.target.closest('[data-rb]'); if (!c) return;
  LP.x = e.clientX; LP.y = e.clientY;
  LP.t = setTimeout(async () => {
    LP.at = Date.now(); if (navigator.vibrate) navigator.vibrate(12);
    const n = await addRead(+c.dataset.rb, +c.dataset.rc, -1); LP.at = Date.now();
    const y = $('#scroll').scrollTop; await viewPlan(); $('#scroll').scrollTop = y;
    toast(`${T.bk[+c.dataset.rb].name} ${c.dataset.rc}장 · ${n ? n + '번 읽음' : '읽음 표시를 지웠습니다'}`);
  }, 550);
});
document.addEventListener('pointermove', e => { if (LP.t && Math.abs(e.clientX - LP.x) + Math.abs(e.clientY - LP.y) > 10) { clearTimeout(LP.t); LP.t = 0; } });
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { clearTimeout(LP.t); LP.t = 0; });
/* 그랜드 종합 주석 쪽 그림: 두 손가락으로 벌려 키우기(손을 떼면 그 배율로 또렷하게 다시 그린다).
   쪽 그림 칸에만 단다(문서 전체에 막지 않는 touchmove를 달면 모든 넘기기가 느려진다). */
let PZ = null;
const pzDist = ts => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
const pzMid = ts => [(ts[0].clientX + ts[1].clientX) / 2, (ts[0].clientY + ts[1].clientY) / 2];
/* 부분 확대(PC·터치 공용). GZ: live 배율을 바꾸는 중(이때는 새로 그리지 않는다), t 또렷하게 다시 그리기 타이머,
   a 붙잡은 자리(쪽 안 비율), sl·st 그 자리를 맞춘 뒤의 넘긴 위치, mx·my 마지막 마우스 자리, drag 끌기 */
const GZ = { live: false, t: 0, a: null, sl: -9, st: -9, mx: null, my: null, drag: null, dragAt: 0 };
/* 원래 크기 단추와 손 모양 커서 */
function gZoomUi() {
  const z = G.zoom || 1, b = $('[data-gfit]'), w = $('#gwrap');
  if (b) { b.hidden = z === 1; b.textContent = `원래 크기 · ${Math.round(z * 100)}%`; }
  if (w) w.classList.toggle('zoomed', z > 1);
}
/* 화면 자리 (x, y)에 있는 쪽과 그 쪽 안의 비율 자리. 쪽 사이 틈이면 가까운 쪽 끝 + 남은 거리(틈은 커지지 않는다) */
function gAnchor(x, y) {
  let a = null, best = Infinity;
  for (const pg of gPgs()) {
    const r = pg.getBoundingClientRect(), d = y < r.top ? y - r.top : y > r.bottom ? y - r.bottom : 0;
    if (Math.abs(d) < best) { best = Math.abs(d); a = { pg, x, y, d, fx: (x - r.left) / r.width, fy: (y - d - r.top) / r.height }; }
  }
  return a;
}
/* 배율을 1~4로 맞추고 (x, y) 화면 자리의 글자가 그대로 있게 넘긴 자리를 고친다. 폭만 먼저 바꾸고(흐려도 됨) 입력이 멎으면 또렷하게.
   pin: 두 손가락으로 벌릴 때 처음 잡은 자리. 손가락이 옮겨 가면 그 자리도 따라 움직이고, 손을 뗀 뒤에 다시 그린다 */
function gZoom(z, x, y, pin) {
  const w = $('#gwrap'), s = $('#side'); if (!w || !w.firstElementChild) return;
  z = Math.round(Math.max(1, Math.min(4, z)) * 100) / 100;
  if (z === (G.zoom || 1) && !pin) return;
  if (x == null) { const r = w.getBoundingClientRect(), t = s.getBoundingClientRect(); x = r.left + r.width / 2; y = (Math.max(r.top, t.top) + Math.min(r.bottom, t.bottom)) / 2; }   // 자리를 안 주면 보이는 부분의 가운데
  let a = pin || GZ.a;
  if (!pin && !(a && GZ.live && a.pg.isConnected && a.x === x && a.y === y && w.scrollLeft === GZ.sl && s.scrollTop === GZ.st)) a = gAnchor(x, y);   // 같은 자리에서 잇달아 굴리면 처음 잡은 자리를 그대로 써서 조금씩 밀리지 않게
  if (!a || !a.pg.isConnected) return;
  G.zoom = z; GZ.live = true; gSize(); gZoomUi();
  const r = a.pg.getBoundingClientRect();
  w.scrollLeft += r.left + a.fx * r.width - x; s.scrollTop += r.top + a.fy * r.height + a.d - y;
  GZ.a = a; GZ.sl = w.scrollLeft; GZ.st = s.scrollTop;
  clearTimeout(GZ.t); if (!pin) GZ.t = setTimeout(gZoomEnd, 180);
}
function gZoomEnd() { clearTimeout(GZ.t); if (!GZ.live) return; GZ.live = false; GZ.a = null; drawGrand(true); }
/* 쪽 그림 칸에 단다: 두 손가락 벌리기, Ctrl+휠(트랙패드 벌리기 포함), 끌어 옮기기, 두 번 누르기 */
function pzWire(w) {
  if (!w) return;
  gZoomUi();
  w.addEventListener('wheel', e => {
    if (!e.ctrlKey && !(MAC() && e.metaKey)) return;   // 그냥 휠은 지금처럼 넘기기
    e.preventDefault();   // 브라우저·WebView2 자체 확대 막기
    const d = Math.max(-200, Math.min(200, e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1)));
    gZoom((G.zoom || 1) * Math.exp(-d * 0.0025), e.clientX, e.clientY);   // 휠 한 칸(100) ≈ 1.28배, 트랙패드는 작은 값으로 잘게
  }, { passive: false });
  w.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') { GZ.mx = e.clientX; GZ.my = e.clientY; } });
  w.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || (G.zoom || 1) <= 1) return;
    GZ.drag = { x: e.clientX, y: e.clientY, on: false, id: e.pointerId };
  });
  w.addEventListener('pointermove', e => {
    const g = GZ.drag; if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.on) { if (Math.abs(dx) + Math.abs(dy) < 5) return; g.on = true; w.classList.add('gdrag'); w.setPointerCapture(g.id); }   // 조금도 안 끈 누름은 누름으로
    e.preventDefault(); g.x = e.clientX; g.y = e.clientY; w.scrollLeft -= dx; $('#side').scrollTop -= dy;   // 끄는 사이 위에 쪽이 붙어도 튀지 않게 움직인 만큼만
  });
  const up = () => { const g = GZ.drag; GZ.drag = null; if (g && g.on) { GZ.dragAt = Date.now(); w.classList.remove('gdrag'); } };
  w.addEventListener('pointerup', up); w.addEventListener('pointercancel', up);
  w.addEventListener('click', e => { if (Date.now() - GZ.dragAt < 300) { e.stopPropagation(); e.preventDefault(); } }, true);   // 끌기를 마친 손은 누름이 아니다
  w.addEventListener('dblclick', e => { if (e.target.closest('.gpg')) { e.preventDefault(); gZoom((G.zoom || 1) > 1 ? 1 : 2, e.clientX, e.clientY); } });
  w.addEventListener('dragstart', e => e.preventDefault());
  if (MAC()) {   // 맥 트랙패드 벌리기는 ctrl+휠이 아니라 gesture 이벤트로 온다
    let z0 = 1;
    w.addEventListener('gesturestart', e => { e.preventDefault(); z0 = G.zoom || 1; });
    w.addEventListener('gesturechange', e => { e.preventDefault(); gZoom(z0 * e.scale, e.clientX, e.clientY); });
    w.addEventListener('gestureend', e => e.preventDefault());
  }
  if (!TOUCH) return;
  w.addEventListener('touchstart', e => {
    if (e.touches.length !== 2) return;
    const m = pzMid(e.touches), a = gAnchor(...m); PZ = a && { d: pzDist(e.touches), z: G.zoom || 1, a };
  }, { passive: true });
  w.addEventListener('touchmove', e => {
    if (!PZ || e.touches.length !== 2) return;
    e.preventDefault();
    gZoom(PZ.z * pzDist(e.touches) / PZ.d, ...pzMid(e.touches), PZ.a);   // 벌리는 동안 따라 커지고, 손가락이 옮겨 가면 함께 움직인다
  }, { passive: false });
  const end = e => {
    if (!PZ || e.touches.length) return;
    PZ = null; gZoomEnd();   // 손을 떼면 또렷하게
  };
  w.addEventListener('touchend', end); w.addEventListener('touchcancel', end);
}
/* 마우스가 쪽 그림 위에 있을 때 Ctrl + +/-/0: 페이지 확대 대신 쪽 그림 확대 */
document.addEventListener('keydown', e => {
  const w = $('#gwrap'); if (!w || !(e.ctrlKey || (MAC() && e.metaKey)) || e.altKey || !w.matches(':hover') || !$('#overlay').hidden) return;
  const k = e.key, z = G.zoom || 1, at = GZ.mx != null ? [GZ.mx, GZ.my] : [];
  const nz = k === '+' || k === '=' ? z * 1.25 : k === '-' || k === '_' ? z / 1.25 : k === '0' ? 1 : 0; if (!nz) return;
  e.preventDefault(); gZoom(nz, ...at);
});

/* ---------- 화면 자판: 올라오면 입력칸이 가리지 않게 ---------- */
const KB = { max: {} };
function kbFix() {
  const vv = window.visualViewport; if (!vv || !TOUCH) return;
  const kb = vv.scale > 1.01 ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));   // 자판이 화면 위에 덮일 때(그림 칸만 줄어들 때). 핀치로 확대한 때는 셈하지 않는다
  KB.max[innerWidth] = Math.max(KB.max[innerWidth] || 0, innerHeight);
  const typing = /INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || '');
  ROOT.style.setProperty('--kb', kb + 'px');
  ROOT.toggleAttribute('data-kb', typing && (kb > 80 || innerHeight < KB.max[innerWidth] * 0.78));   // 화면이 자판만큼 줄어든 때(resizes-content)
}
if (window.visualViewport) { visualViewport.addEventListener('resize', kbFix); visualViewport.addEventListener('scroll', kbFix); }
document.addEventListener('focusin', e => {
  if (!TOUCH || !/INPUT|TEXTAREA/.test(e.target.tagName)) return;
  const el = e.target; setTimeout(() => { kbFix(); if (document.activeElement === el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 350);
});
document.addEventListener('focusout', () => setTimeout(kbFix, 100));

/* ---------- 시작 준비: 안드로이드는 처음 한 번 성경 자료를 풀어 놓는다(prep). 옛 PC판처럼 prep이 없으면 바로 시작 ---------- */
const PREP = { retry: null };
const MB = n => (n / 1048576).toLocaleString(undefined, { maximumFractionDigits: n < 10485760 ? 1 : 0 });
function prepDraw(r) {
  const app = $('.app'); app.classList.add('boot');
  if (r.state === 'error') {
    $('#view').innerHTML = `<article class="sheet prep"><img class="mark" src="icon.png" alt="" width="56" height="56"><h1>성경 자료를 준비하지 못했습니다</h1>
      <p class="lead">${esc(r.msg || '알 수 없는 문제가 생겼습니다.')}</p><p class="tip">저장 공간이 넉넉한지 확인한 뒤 다시 시도해 주세요.</p><button class="btn" data-prepretry>다시 시도</button></article>`;
    return;
  }
  const pct = r.total ? Math.min(100, Math.floor(r.done / r.total * 100)) : 0;
  if (!$('#prepBar')) $('#view').innerHTML = `<article class="sheet prep"><img class="mark" src="icon.png" alt="" width="56" height="56"><h1><span class="shim">성경 자료를 준비하고 있습니다</span></h1>
    <p class="lead">처음 한 번만 하는 일입니다. 1~2분쯤 걸립니다.</p><div class="prog" role="progressbar" aria-label="준비한 정도" aria-valuemin="0" aria-valuemax="100"><i id="prepBar"></i></div><p class="pnum" id="prepNum"></p></article>`;
  $('#prepBar').style.width = pct + '%'; $('#prepBar').parentElement.setAttribute('aria-valuenow', pct);
  $('#prepNum').textContent = r.total ? `${pct}% · ${MB(r.done)} / ${MB(r.total)} MB` : '준비하는 중…';
}
async function prepWait(r, call) {
  for (;;) {
    if (r && r.os) setOS(r.os);
    if (!r || r.state === 'ready') break;
    prepDraw(r);
    if (r.state === 'error') { await new Promise(res => { PREP.retry = res; }); PREP.retry = null; $('#view').innerHTML = ''; r = await call(true).catch(e => ({ state: 'error', msg: String(e.message || e) })); continue; }
    await new Promise(res => setTimeout(res, 400));
    r = await call(false).catch(e => ({ state: 'error', msg: String(e.message || e) }));
  }
  if ($('#prepBar')) {   // 11. 준비가 끝난 순간: 도는 대신 체크가 그려지고 잠깐 보인 뒤 시작
    const h = $('.sheet.prep h1'); if (h) h.innerHTML = `<span class="mdone">${SMARK_OK}성경 자료를 준비했습니다</span>`;
    $('#prepBar').style.width = '100%'; $('#prepNum').textContent = '';
    await new Promise(res => setTimeout(res, RMO() ? 0 : 700));
  }
  $('.app').classList.remove('boot'); $('#view').innerHTML = '';
}
/* 브라우저 시험용 가짜 준비: ?prep=demo 진행 화면 몇 초, ?prep=error 실패 화면부터 */
function prepDemo(mode) {
  let t0 = 0, failed = mode === 'error';
  const total = 187 * 1048576;
  return retry => {
    if (failed && !retry) return Promise.resolve({ os: OS, state: 'error', done: 0, total, msg: '저장 공간이 모자랍니다. (시험용 가짜 오류)' });
    failed = false; if (!t0) t0 = Date.now();
    const done = Math.min(total, (Date.now() - t0) / 6000 * total);
    return Promise.resolve({ os: OS, state: done >= total ? 'ready' : 'working', done, total, msg: null });
  };
}
async function boot() {
  if (TAURI) {
    let r = null;
    try { r = await TAURI.invoke('prep', { retry: false }); } catch (e) { r = null; }   // 옛 PC판: prep 명령이 없다 → 그냥 시작
    if (r) await prepWait(r, retry => TAURI.invoke('prep', { retry }));
  } else if (QS.get('prep')) { const call = prepDemo(QS.get('prep')); await prepWait(await call(false), call); }
  layout(); if (sheetMode()) { ROOT.dataset.sheet = 0; sheetPlace(); }
  if (TOUCH || MAC()) $('[data-settings]').title = '설정' + KS(' (Ctrl+,)');
  await init();
  updStart();
}
boot().catch(err => { $('.app').classList.remove('boot'); $('#view').innerHTML = `<article class="sheet"><h1>성경 데이터를 열지 못했습니다</h1><p class="lead">${MOBILE() ? '앱을 끝까지 닫았다가 다시 열어 보세요. 그래도 안 되면 앱을 다시 설치해 주세요.' : MAC() ? '성경 자료가 든 설치 파일(dmg)로 다시 설치해 주세요.' : '프로그램 폴더의 data 폴더에 dvarim.db가 있는지 확인해 주세요.'}<br>${esc(err.message || err)}</p></article>`; });
