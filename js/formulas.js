// Boxes that add up by themselves, and money, dates and phone numbers written the way the form wants.
// A PDF's own scripts are never run: only the well-known ones are recognized, and simple sums are worked out by the small calculator below.
import { S } from './app.js';
import { toast } from './ui.js';

const args = s => { const out = []; let m; const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(-?[\d.]+)|(true|false)/g; while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? (m[3] != null ? +m[3] : m[4] === 'true')); return out; };
const call = (js, name) => { const m = new RegExp(name + '\\s*\\(([^;]*)\\)').exec(js || ''); return m && args(m[1]); };
const DATES = ['m/d', 'm/d/yy', 'mm/dd/yy', 'mm/yy', 'd-mmm', 'd-mmm-yy', 'dd-mmm-yy', 'yy-mm-dd', 'mmm-yy', 'mmmm-yy', 'mmm d, yyyy', 'mmmm d, yyyy', 'm/d/yy h:MM tt', 'm/d/yy HH:MM'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** What a box's own instructions ask for. actions = the list pdf.js gives. */
export function rulesOf(actions) {
  if (!actions) return {};
  const js = k => (actions[k] || []).join('\n'), look = js('Format') + '\n' + js('Keystroke'); let a, r = {};
  if ((a = call(look, 'AFNumber_Format'))) r.format = { kind: 'number', dec: +a[0] || 0, sep: +a[1] || 0, neg: +a[2] || 0, sign: String(a[4] ?? ''), before: a[5] !== false };
  else if ((a = call(look, 'AFPercent_Format'))) r.format = { kind: 'percent', dec: +a[0] || 0, sep: +a[1] || 0 };
  else if ((a = call(look, 'AFDate_FormatEx'))) r.format = { kind: 'date', as: String(a[0]) };
  else if ((a = call(look, 'AFDate_Format'))) r.format = { kind: 'date', as: DATES[a[0]] || 'mm/dd/yyyy' };
  else if ((a = call(look, 'AFSpecial_Format'))) r.format = { kind: 'special', n: +a[0] };
  if (r.format?.kind === 'date' && /[hHM]{1,2}:/.test(r.format.as)) delete r.format;   // times are left alone
  if ((a = call(js('Validate'), 'AFRange_Validate'))) r.range = a;
  if (js('Calculate').trim()) r.calc = js('Calculate');
  return r;
}

/* ---------------- How things are written ---------------- */

export function numberOf(v, sep = 0) {
  let s = String(v ?? '').trim(); const minus = /^\(.*\)$|^-|-$/.test(s);
  s = sep === 2 || sep === 3 ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const m = /\d*\.?\d+|\d+/.exec(s.replace(/['\s]/g, '')); return m ? (minus || /^[^\d]*-/.test(s) ? -1 : 1) * parseFloat(m[0]) : null;
}
function written(n, dec, sep) {
  const [a, b] = Math.abs(n).toFixed(dec).split('.'), group = { 0: ',', 2: '.', 4: "'" }[sep] || '';
  return a.replace(/\B(?=(\d{3})+$)/g, group) + (b ? (sep === 2 || sep === 3 ? ',' : '.') + b : '');
}
function dateOf(text, as) {
  const t = text.trim().toLowerCase(), y4 = y => (y < 100 ? y + (y < 50 ? 2000 : 1900) : y); let d, m, y, x;
  const word = /[a-z]{3,}/.exec(t), mon = word ? MONTHS.findIndex(n => n.startsWith(word[0].slice(0, 3))) : -1, nums = (t.match(/\d+/g) || []).map(Number);
  if (word) { if (mon < 0 || !nums.length) return null; m = mon + 1; if (nums.length > 1) [d, y] = nums[0] > 31 ? [nums[1], nums[0]] : nums; else [d, y] = [nums[0], new Date().getFullYear()]; }
  else if ((x = /^(\d{4})\D(\d{1,2})\D(\d{1,2})$/.exec(t))) [y, m, d] = x.slice(1).map(Number);
  else if (nums.length === 1 && /^\d{8}$/.test(t)) [m, d, y] = [+t.slice(0, 2), +t.slice(2, 4), +t.slice(4)];
  else if (nums.length >= 2) { [m, d, y = new Date().getFullYear()] = nums; if (/^d/.test(as) || m > 12) [m, d] = [d, m]; }
  else return null;
  y = y4(y); const at = new Date(y, m - 1, d); return at.getMonth() === m - 1 && at.getDate() === d ? { y, m, d } : null;
}
const dateLike = ({ y, m, d }, as) => { const name = MONTHS[m - 1][0].toUpperCase() + MONTHS[m - 1].slice(1), two = n => String(n).padStart(2, '0');
  return as.replace(/y{4}|y{2}|m{1,4}|d{1,2}/g, k => ({ yyyy: y, yy: two(y % 100), mmmm: name, mmm: name.slice(0, 3), mm: two(m), m, dd: two(d), d })[k] ?? k); };
const SPECIAL = [[5, d => d], [9, d => d.slice(0, 5) + '-' + d.slice(5)], [10, d => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`], [9, d => `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`]];

/** What gets kept when someone types in a box: plain numbers, and dates and phone numbers in the form's own style. */
export function tidy(f, text) {
  const k = f.format, t = String(text).trim(); if (!t || (!k && !f.range)) return text;
  let out = text, wrong;
  if (k?.kind === 'number' || k?.kind === 'percent') { const n = numberOf(t, k.sep); if (n === null) wrong = 'a number'; else out = String(k.kind === 'percent' && t.includes('%') ? +(n / 100).toPrecision(12) : n); }
  else if (k?.kind === 'date') { const d = dateOf(t, k.as); if (!d) wrong = 'a date like ' + k.as; else out = dateLike(d, k.as); }
  else if (k?.kind === 'special') { let d = t.replace(/\D/g, ''); if (k.n === 2 && d.length === 11 && d[0] === '1') d = d.slice(1); const s = SPECIAL[k.n]; if (s && d.length === s[0]) out = s[1](d); else if (s) wrong = `${s[0]} digits`; }
  if (f.range) { const [lo, min, hi, max] = f.range, n = numberOf(out); if (n !== null && ((lo && n < min) || (hi && n > max))) wrong = lo && hi ? `a number from ${min} to ${max}` : lo ? `${min} or more` : `${max} or less`; }
  if (wrong) toast(`This box asks for ${wrong}. Your answer was kept as you typed it.`, 5000);
  return out;
}

/** How an answer looks in its box ("1000" can show as "$1,000.00"). */
export function lookOf(f, v) {
  const k = f.format, t = String(v ?? ''); if (!t.trim() || (k?.kind !== 'number' && k?.kind !== 'percent')) return t;
  if (!/^-?\d*\.?\d+(e-?\d+)?$/i.test(t.trim())) return t;   // not a plain number: leave it as it is
  const n = +t; if (k.kind === 'percent') return (n < 0 ? '-' : '') + written(n * 100, k.dec, k.sep) + '%';
  const s = k.before ? k.sign + written(n, k.dec, k.sep) : written(n, k.dec, k.sep) + k.sign, less = n < 0 && /[1-9]/.test(s);
  return !less ? s : k.neg >= 2 ? `(${s})` : '-' + s;
}

/* ---------------- Adding up ---------------- */

/** Works out + - * / ( ) with numbers and names. Gives null for anything else. */
function sum(text, valueFor) {
  const parts = text.match(/\[\[.*?\]\]|\d*\.?\d+|[-+*/()]|\S/g) || []; let i = 0;
  const one = () => {
    const t = parts[i++]; if (t === undefined) throw 0;
    if (t === '-') return -one(); if (t === '+') return one();
    if (t === '(') { const v = all(); if (parts[i++] !== ')') throw 0; return v; }
    if (t.startsWith('[[')) return valueFor(t.slice(2, -2)); if (/^[\d.]+$/.test(t)) return +t; throw 0;
  };
  const times = () => { let v = one(); while (parts[i] === '*' || parts[i] === '/') v = parts[i++] === '*' ? v * one() : v / one(); return v; };
  const all = () => { let v = times(); while (parts[i] === '+' || parts[i] === '-') v = parts[i++] === '+' ? v + times() : v - times(); return v; };
  try { const v = all(); return i === parts.length && isFinite(v) ? v : null; } catch { return null; }
}

function workOut(js, find) {
  const num = name => find(name).reduce((t, v) => t + (numberOf(v) || 0), 0); let m;
  if ((m = /AFSimple_Calculate\s*\(\s*["'](\w+)["']\s*,([\s\S]*?)\)\s*;?\s*$/.exec(js.trim()))) {
    const names = args(m[2]).flatMap(n => String(n).split(/\s*,\s*/)).filter(Boolean), vals = names.flatMap(find); if (!vals.length || vals.every(v => !String(v).trim())) return '';
    const n = vals.map(v => numberOf(v) || 0);
    return { SUM: () => n.reduce((a, b) => a + b, 0), PRD: () => n.reduce((a, b) => a * b, 1), AVG: () => n.reduce((a, b) => a + b, 0) / n.length, MIN: () => Math.min(...n), MAX: () => Math.max(...n) }[m[1].toUpperCase()]?.() ?? null;
  }
  const seen = []; const val = n => { seen.push(...find(n)); return num(n); };
  let out = null;
  if ((m = /BVCALC([\s\S]*?)EVCALC/.exec(js))) out = sum(m[1].replace(/(?:\\.|[A-Za-z_\u00c0-\uffff])(?:\\.|[\w.\u00c0-\uffff])*/g, n => `[[${n.replace(/\\(.)/g, '$1')}]]`), val);
  else {   // var a = getField("A").value; event.value = a * 2;
    const vars = {}, code = js.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    for (const line of code.split(/;|\n/)) {
      const t = line.trim(); if (!t) continue; const s = /^(?:var|let|const)?\s*(event\.value|[A-Za-z_$][\w$]*)\s*=\s*([^=][\s\S]*)$/.exec(t); if (!s) return null;
      const e = s[2].replace(/(?:this\.)?getField\s*\(\s*(?:"([^"]*)"|'([^']*)')\s*\)\s*\.value(?:AsString)?/g, (_, a, b) => `[[${a ?? b}]]`).replace(/\b(?:AFMakeNumber|Number|parseFloat)\s*\(/g, '(');
      const v = sum(e.replace(/\[\[.*?\]\]|[A-Za-z_$][\w$]*/g, n => (n[0] === '[' ? n : n in vars ? `(${vars[n]})` : n)), val); if (v === null) return null;
      if (s[1] === 'event.value') out = v; else vars[s[1]] = v;
    }
  }
  return out !== null && seen.length && seen.every(v => !String(v ?? '').trim() || v === 'Off') ? '' : out;
}

/** New answers for every box that adds up others. valueOf reads a box; the answers come back as [{f, page, value}]. */
export function totals(valueOf, order = []) {
  const all = S.pages.flatMap(p => [...(p.fields || []), ...(p.locked || [])].map(f => ({ f, page: p.num }))), now = new Map(all.map(x => [x.f.name, String(valueOf(x.f) ?? '')])), before = new Map(now);
  const list = [...new Map(all.filter(x => x.f.calc).map(x => [x.f.name, x])).values()]; if (!list.length) return [];
  const at = x => (i => (i < 0 ? 1e6 : i))(order.indexOf(x.f.id)); list.sort((a, b) => at(a) - at(b));
  const find = n => (now.has(n) ? [now.get(n)] : [...now].filter(([k]) => k.startsWith(n + '.')).map(([, v]) => v));
  for (let turn = 0, moved = true; moved && turn < 5; turn++) {
    moved = false;
    for (const { f } of list) { const v = workOut(f.calc, find); if (v === null) continue; const t = v === '' ? '' : String(+v.toFixed(10)); if (t !== now.get(f.name)) { now.set(f.name, t); moved = true; } }
  }
  return list.filter(({ f }) => now.get(f.name) !== before.get(f.name)).map(x => ({ ...x, value: now.get(x.f.name) }));
}
