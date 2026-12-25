// My details: name, address and so on, kept on this device only, put into the matching form boxes with one tap.
import { S, setAnswer, setTool } from './app.js';
import { boxesToFill, hiddenSpots } from './fields.js';
import { $, openSheet, closeSheet, esc, toast, busy } from './ui.js';

const KEY = 'my.details', ASK = { first: 'First name', last: 'Last name', email: 'Email', phone: 'Phone', address: 'Street address', city: 'City', state: 'State', zip: 'ZIP code', born: 'Date of birth' };
const AUTO = { first: 'given-name', last: 'family-name', email: 'email', phone: 'tel', address: 'street-address', city: 'address-level2', state: 'address-level1', zip: 'postal-code', born: 'bday' };
const TYPE = { email: 'email', phone: 'tel' };
const STATES = 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'.split(',').map(s => [s.slice(0, 2), s.slice(3)]);
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

/** Which details a box asks for, going by its words. Boxes about someone else stay empty. */
export function wants(label) {
  const t = label.toLowerCase().replace(/^\s*\(?\w{1,2}[.)]\s*/, '').replace(/[_-]+/g, ' ').replace(/([a-z])(\d)/g, '$1 $2');
  if (/emergency|employer|spouse|company|business|school|doctor|physician|reference|relative|child|benefic|landlord|previous|former|mother|father|parent|guardian|witness|supervisor|manager|bank|insur|web|print name of|middle|maiden|nick|user ?name|file ?name/.test(t)) return [];
  if (/e ?mail/.test(t)) return ['email'];
  const place = [['address', /\baddress|\bstreet/], ['city', /\bcity\b|\btown\b/], ['state', /\bstate\b|\bprovince\b/], ['zip', /\bzip\b|zip ?code|\bpostal/]].filter(([, re]) => re.test(t)).map(([k]) => k);
  if (place.length) return place;
  if (/\bphone|telephone|\bmobile|\bcell\b|\btel\b/.test(t)) return ['phone']; if (/birth|\bdob\b/.test(t)) return /place|city|country/.test(t) ? [] : ['born'];
  const first = /\bfirst\b|\bgiven\b/.test(t), last = /\blast\b|surname|family name/.test(t);
  if (first || last) return /name|^(first|last)$|surname/.test(t) ? (first && last ? (/last.*first/.test(t) ? ['last,', 'first'] : ['first', 'last']) : [first ? 'first' : 'last']) : [];
  return /^(your |my |full |legal |printed? |applicant('s)? |customer |member |patient |employee |student )*name\b/.test(t) && !/name of/.test(t) ? ['first', 'last'] : [];
}

export async function openDetails() {
  const d = load(), body = openSheet(`<h2>My details</h2><p>Type these once. They go into the matching boxes of any form with one tap. They stay on this device and are not sent anywhere.</p>
    ${Object.entries(ASK).map(([k, t]) => `<label for="d-${k}">${t}</label><input type="${TYPE[k] || 'text'}" id="d-${k}" data-d="${k}" autocomplete="${AUTO[k]}" value="${esc(d[k] || '')}">`).join('')}
    <div class="actions"><button class="btn danger" id="forgetDetails">Forget</button><button class="btn" id="cancel">Cancel</button><button class="btn primary" id="useDetails">${S.pdf ? 'Save and fill in' : 'Save'}</button></div>`);
  body.classList.add('tall'); $('#cancel', body).onclick = closeSheet;
  $('#forgetDetails', body).onclick = () => { localStorage.removeItem(KEY); closeSheet(); toast('Your details are gone from this device.'); };
  $('#useDetails', body).onclick = async () => {
    const now = {}; body.querySelectorAll('[data-d]').forEach(i => { if (i.value.trim()) now[i.dataset.d] = i.value.trim(); });
    try { localStorage.setItem(KEY, JSON.stringify(now)); } catch { toast('This browser would not keep them.'); }
    closeSheet(); if (S.pdf) await fillDetails(now); else toast('Saved on this device.');
  };
}

async function fillDetails(d) {
  busy('Filling in…'); let boxes; try { boxes = await boxesToFill(await hiddenSpots()); } finally { busy(false); }
  if (!boxes.length) return toast('Saved. This PDF has no form boxes yet: tap Fill, then "Find the blanks for me".', 6000);
  const out = [];
  for (const b of boxes) {
    if (!/^\((empty|nothing picked)\)$/.test(b.info.now) || b.info.type === 'checkbox') continue;
    const keys = wants(b.info.label), bits = keys.map(k => (d[k.replace(',', '')] || '') + (k.endsWith(',') && d.last ? ',' : '')).filter(Boolean); if (!bits.length || (keys.length > 1 && keys[0] !== 'first' && bits.length < keys.length && !d[keys[0]])) continue;
    const text = keys.length > 1 && keys[0] !== 'first' && keys[0] !== 'last,' ? bits.join(', ').replace(/, (\S+)$/, keys.at(-1) === 'zip' ? ' $1' : ', $1') : bits.join(' ');
    let r = b.read(text); if (r?.why && keys[0] === 'state') { const s = STATES.find(s => s.some(n => n.toLowerCase() === text.toLowerCase())); if (s) r = [b.read(s[0]), b.read(s[1])].find(r => r?.answer); }
    if (r?.answer) out.push(r.answer);
  }
  if (!out.length) return toast('Saved. No empty box here asks for these details.', 5000);
  setTool('fill'); setAnswer(...out); toast(`${out.length} ${out.length === 1 ? 'box' : 'boxes'} filled in. Look them over, then tap Save.`, 5000);
}
