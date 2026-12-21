// 본문 전수 점검: node check_align.js <app.js> <pairs.jsonl>
// 화면에 그려질 글자가 일반판 글자와 한 글자도 다르지 않은지 모든 절에서 확인한다.
const fs = require('fs'), readline = require('readline');
const src = fs.readFileSync(process.argv[2], 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error('not found: ' + a); return src.slice(i, j); };
const code = [
  cut('const esc = ', '\n'),
  'const T = { alias: {} }; const CH = { b: 1 }; const canon = c => T.alias[c] || c;',
  cut('const bare = ', '\n'),
  cut('function origHtml', '/* 원어 번호가 없는'),
  cut('function borrowHtml', 'function chunks'),
  cut('function chunks', '/* 본문 다듬기'),
  cut('const CTRL', 'function tagHtml'),
  cut('function tagHtml', 'async function loadChapter'),
  'module.exports = { tidy, alignHtml, tagHtml, borrowHtml, chunks };',
].join('\n');
const m = { exports: {} }; new Function('module', code)(m);
const { tidy, alignHtml, borrowHtml, chunks } = m.exports;
const un = h => h.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const stat = {};
const rl = readline.createInterface({ input: fs.createReadStream(process.argv[3], 'utf8') });
rl.on('line', line => {
  if (!line) return;
  const r = JSON.parse(line), s = stat[r.name] = stat[r.name] || { n: 0, bad: 0, chars: 0, linked: 0, codes: 0, kept: 0, left: 0, ex: [], lost: [] };
  s.n++;
  const want = tidy(r.p);
  let html;
  if (r.kind === 'pair') html = alignHtml(r.p, r.t, r.b);
  else if (r.kind === 'borrow') html = borrowHtml(tidy(r.p), r.t);
  else html = tidy(r.p, true);
  const got = un(html);
  if (got !== want) { s.bad++; if (s.ex.length < 3) s.ex.push([r.b, r.c, r.v, want.slice(0, 80), got.slice(0, 80)]); }
  if (/<[A-Za-z\/%][^<>가-힣]*>/.test(want) || /[\u0080-\u009f­\t\n]/.test(want)) { s.left++; if (s.lost.length < 3) s.lost.push([r.b, r.c, r.v, want.slice(0, 100)]); }
  if (r.kind === 'pair') {
    s.chars += want.replace(/\s/g, '').length;
    s.linked += (html.match(/<span class="w"[^>]*>([^<]*)<\/span>/g) || []).reduce((a, x) => a + un(x).replace(/\s/g, '').length, 0);
    const have = new Set((html.match(/data-c="[^"]+"/g) || []).map(x => x.slice(8, -1)));
    for (const ch of chunks(r.t, r.b)) if (ch.codes.length && ch.text.replace(/[\s"″˝*]|\(\*[^)]*\)/g, '')) { s.codes++; if (have.has(ch.codes[0])) s.kept++; }
  }
});
rl.on('close', () => {
  let bad = 0;
  for (const [k, s] of Object.entries(stat)) {
    bad += s.bad;
    const extra = s.chars ? `  글자 연결 ${(100 * s.linked / s.chars).toFixed(1)}%  번호 유지 ${(100 * s.kept / s.codes).toFixed(2)}%` : '';
    if (s.bad || s.left || s.chars) console.log(`${k}: ${s.n}절, 글자 다른 절 ${s.bad}, 표시 남은 절 ${s.left}${extra}`);
    for (const e of s.ex) console.log('   다름', JSON.stringify(e));
    for (const e of s.lost) console.log('   남음', JSON.stringify(e));
  }
  console.log('역본', Object.keys(stat).length, '글자 다른 절 합계', bad);
});
