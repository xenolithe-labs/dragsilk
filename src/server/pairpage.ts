// The page a device that is not paired sees, and the page it sees right after pairing. Server-rendered, no build step, no
// outside file: styles and the tiny script are inline. It says nothing about the project: only that the tracker is here.
// Works without a script for the link path (the QR code opens /pair?t=...); the short-code form needs the script
// (a plain form POST would lack the X-Dragsilk header the server demands of every POST).
// Words follow the phone design.

export type PairState = 'unpaired' | 'wrong' | 'expired' | 'used' | 'cancelled' | 'forgotten' | 'unknown' | 'slow' | 'none';

interface Words {
  title: string;
  /** warn = amber, bad = red */
  tone?: 'warn' | 'bad';
  note?: string;
}

const MESSAGES: Record<PairState, Words> = {
  unpaired: { title: 'This device is not paired' },
  wrong: { title: 'This device is not paired', tone: 'bad', note: 'That code did not work. Check the six letters and numbers, or make a new code on the computer.' },
  expired: { title: 'This code has expired', tone: 'warn', note: 'Codes last 5 minutes. On your computer press Make a new code, then scan again or type the new six letters and numbers below.' },
  used: { title: 'This code was already used', tone: 'warn', note: 'A code works only once. If you used it on this phone, it is already paired.' },
  cancelled: { title: 'This code was cancelled', tone: 'bad', note: 'On your computer you made a new code or cancelled this one. Press Make a new code, then scan it or type the new six letters and numbers.' },
  forgotten: { title: 'This phone was forgotten', tone: 'bad', note: 'On {when} your computer removed {name} from the paired phones. It can no longer open the tracker.' },
  unknown: { title: 'This link does not work', tone: 'warn', note: 'It is not a link this computer made, or the computer was restarted. On your computer press Make a new code, then scan it again or type the six letters and numbers.' },
  slow: { title: 'Too many tries', tone: 'warn', note: 'Wait a minute, then try again.' },
  none: { title: 'There is no code to use', tone: 'warn', note: 'On your computer, open the tracker and press Open on your phone. Then type the six letters and numbers it shows.' },
};

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f1;--fg:#1c1b19;--mute:#5d5a54;--card:#fff;--line:#bdb9af;--btn:#2255a4;--btnfg:#fff;--warnbg:#fcefd0;--warnline:#8a5a00;--badbg:#fbe4e2;--badline:#9c1c14;--okbg:#e0f2e5;--okline:#1d6b36}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#eeece6;--mute:#aaa69c;--card:#22211f;--line:#5a574f;--btn:#6f9be8;--btnfg:#10151f;--warnbg:#3a2f10;--warnline:#e0b04a;--badbg:#401d1a;--badline:#f08a82;--okbg:#14301d;--okline:#6fcf8c}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/24px system-ui,-apple-system,sans-serif;-webkit-text-size-adjust:100%}
header{padding:12px 16px;border-bottom:1px solid var(--line);background:var(--card);font-weight:600}
main{padding:20px 16px 40px;max-width:30rem;margin:0 auto}
h1{font-size:22px;line-height:28px;margin:0 0 16px}
p{margin:0 0 16px}
.mute{color:var(--mute);font-size:14px;line-height:20px}
.box{border:1px solid;border-radius:8px;padding:12px;margin:0 0 20px}
.warn{background:var(--warnbg);border-color:var(--warnline)}.bad{background:var(--badbg);border-color:var(--badline)}.ok{background:var(--okbg);border-color:var(--okline)}
label{display:block;font-weight:600;margin:20px 0 8px}
input{width:100%;min-height:48px;font:600 18px/24px ui-monospace,monospace;letter-spacing:.12em;text-align:center;text-transform:uppercase;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg)}
input.name{font:16px/24px system-ui,sans-serif;letter-spacing:0;text-align:left;text-transform:none}
button,a.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;margin:12px 0;font:600 16px/24px system-ui,sans-serif;border:1px solid var(--btn);border-radius:8px;background:var(--btn);color:var(--btnfg);text-decoration:none}
a.btn.plain{background:var(--card);color:var(--fg);border-color:var(--line)}
button:disabled{opacity:.5}
ol{padding-left:22px;margin:0 0 16px}li{margin:0 0 8px}
`;

const LINES = (words: Words, extra: { n?: string; name?: string; when?: string } = {}): string => {
  if (!words.note) return '';
  const text = words.note.replace('{n}', extra.n ?? '').replace('{name}', extra.name ?? 'this phone').replace('{when}', extra.when ?? 'an earlier day');
  return `<div class="box ${words.tone ?? 'warn'}" role="alert">${esc(text)}</div>`;
};

const shell = (title: string, body: string, script = ''): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><header>Dragsilk</header><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`;

/** `25 Dec at 14:10`, in this computer's own time zone. */
function whenText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'an earlier day';
  return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'short' })} at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const triesText = (n: number): string => `${n} ${n === 1 ? 'try' : 'tries'}`;

const FORM_SCRIPT = `
const MSG=${JSON.stringify(Object.fromEntries(Object.entries(MESSAGES).map(([k, v]) => [k, v])))};
const f=document.getElementById('pair'),i=document.getElementById('code'),b=document.getElementById('go'),box=document.getElementById('msg'),h=document.getElementById('title');
function show(state,extra){const m=MSG[state]||MSG.unpaired;h.textContent=m.title;box.textContent='';box.className='';if(m.note){box.className='box '+(m.tone||'warn');box.textContent=m.note.replace('{n}',extra&&extra.n||'').replace('{name}','this phone');}}
f.addEventListener('submit',async function(e){e.preventDefault();b.disabled=true;
try{const r=await fetch('/pair',{method:'POST',headers:{'X-Dragsilk':'1','Content-Type':'application/json'},body:JSON.stringify({code:i.value}),credentials:'same-origin'});
const j=await r.json();if(j.ok){location.href='/pair/welcome';return;}
show(j.state);}
catch(x){show('unpaired');box.className='box bad';box.textContent='Cannot reach the tracker. Is the computer awake and on this Wi-Fi?';}
b.disabled=false;i.focus();});`;

/** The not-paired page in one of its states. `tries` = tries left (state wrong). */
export function notPairedPage(state: PairState, o: { triesLeft?: number; forgottenName?: string; forgottenAt?: string } = {}): string {
  const words = MESSAGES[state];
  const note = LINES(words, { n: o.triesLeft === undefined ? '' : triesText(o.triesLeft), name: o.forgottenName ? `"${o.forgottenName}"` : 'this phone', ...(o.forgottenAt ? { when: whenText(o.forgottenAt) } : {}) });
  const done = state === 'cancelled';
  const body = `
<h1 id="title">${esc(words.title)}</h1>
<div id="msg">${note}</div>
${state === 'unpaired' || state === 'forgotten' ? '<p>The tracker on your computer only opens for phones it knows. Anyone else on this Wi-Fi sees this page and nothing else.</p><p class="mute"><strong>Paired before?</strong> The computer\'s address may have changed: open the address the computer shows now.</p>' : ''}
${state === 'unpaired' || state === 'forgotten' ? '<p><strong>How to pair</strong></p><ol><li>On your computer, open the tracker and press <strong>Open on your phone</strong>.</li><li>Point this phone\'s camera at the code and open the link.</li><li>No camera? Type the six letters and numbers from the computer here.</li></ol>' : ''}
${state === 'used' ? '<a class="btn plain" href="/">Open the tracker</a>' : ''}
<form id="pair" autocomplete="off">
<label for="code">Code from the computer</label>
<input id="code" name="code" type="text" inputmode="text" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck="false" maxlength="12" placeholder="XXX-XXX" aria-describedby="hint"${done ? ' disabled' : ''}>
<p class="mute" id="hint">Six letters and numbers, shown under the QR code. Capitals or small letters, with or without the hyphen.</p>
<button id="go" type="submit"${done ? ' disabled' : ''}>Pair this phone</button>
${done ? '<p class="mute">Off until you make a new code on the computer.</p>' : ''}
</form>`;
  return shell('Tracker: pair this phone', body, FORM_SCRIPT);
}

/** What a phone sees once it is paired (after the link, or after the typed code). */
export function pairedPage(deviceName: string, o: { linkUsed?: boolean } = {}): string {
  const body = `
<div class="box ok" role="status"><strong>This phone is now paired as &ldquo;${esc(deviceName)}&rdquo;.</strong><br>It can now read and change the tracker, as you. If you did not expect this phone in the computer's list of paired devices, forget it there.</div>
<h1>Open the tracker</h1>
<form id="rename" autocomplete="off">
<label for="name">Name of this phone</label>
<input class="name" id="name" name="name" type="text" maxlength="40" value="${esc(deviceName)}" autocomplete="off" autocorrect="off" spellcheck="false">
<p class="mute">You see this name in the list on the computer, where you can forget the phone.</p>
</form>
<a class="btn" id="open" href="/">Open the tracker</a>
<p><strong>Next time:</strong> add this page to your Home Screen to open it next time.</p>
${o.linkUsed ? '<p class="mute">The code in the link has been used and no longer works.</p>' : ''}`;
  const script = `
history.replaceState(null,'','/');
const n=document.getElementById('name'),o=document.getElementById('open'),f=document.getElementById('rename');
async function save(){const v=n.value.trim();if(!v)return;try{await fetch('/api/this-phone/rename',{method:'POST',headers:{'X-Dragsilk':'1','Content-Type':'application/json'},body:JSON.stringify({name:v}),credentials:'same-origin'});}catch(x){}}
n.addEventListener('change',save);f.addEventListener('submit',function(e){e.preventDefault();save();});
o.addEventListener('click',async function(e){e.preventDefault();await save();location.href='/';});`;
  return shell('Tracker: paired', body, script);
}
