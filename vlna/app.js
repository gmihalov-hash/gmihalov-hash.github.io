'use strict';
{
// ====================================================================
// Konfigurácia
// ====================================================================
const VERSION = '3.2';
const PRESETS = [
  {
    id: 'preset:clubradio', name: 'Club Rádio', tag: 'Dance · Club · House', color: '#d7261e',
    logo: '', source: 'preset', homepage: 'https://www.clubradio.cz', country: 'CZ', tags: ['dance', 'club', 'house'],
    onair: 'clubradio',   // play.cz OnAir API: https://docs.api.play.cz/onairapi_getonair/
    streams: [
      { id: 'ipip', label: 'ipip.cz', info: 'MP3', url: 'https://ice2.ipip.cz/Clubradio.mp3',
        status: 'https://ice2.ipip.cz/status-json.xsl', mount: '/Clubradio.mp3' },
      { id: 'play', label: 'play.cz', info: 'MP3 128 kbps', url: 'https://icecast2.play.cz/Clubradio.mp3' }
    ]
  }
];
const RB_HOSTS = ['https://de1.api.radio-browser.info', 'https://all.api.radio-browser.info'];
const TIMER_OPTS = [0, 15, 30, 60, 90, 120];
const STALL_MS = 12000;
const HOLD_MS = 10 * 60 * 1000;   // ako dlho drží pauza stream stlmený (iOS PWA keep-alive)
const META_MS = 20000;
const HISTORY_MAX = 20;
const SIMILAR_MAX = 8;

// ====================================================================
// Úložisko
// ====================================================================
const store = {
  get(k, d) { try { const v = localStorage.getItem('vlna.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('vlna.' + k, JSON.stringify(v)); } catch {} }
};
const $ = id => document.getElementById(id);
const audio = $('audio');

// migrácia z verzie 1
{ const old = store.get('srv.clubradio', null); if (old && store.get('srv.preset:clubradio', null) === null) store.set('srv.preset:clubradio', old); }
let favs = store.get('favs', null);
if (!Array.isArray(favs)) favs = PRESETS.map(p => ({ ...p }));
let history = store.get('history', []);
let likes = store.get('likes', []);
let stats = store.get('stats', { days: {}, names: {} });
let colors = store.get('colors', {});
const saveFavs = () => store.set('favs', favs);

let station = favs.find(s => s.id === store.get('current')) || store.get('currentObj', null) || favs[0] || PRESETS[0];

// ====================================================================
// Pomocné
// ====================================================================
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isFav = s => favs.some(f => f.id === s.id);
function hashColor(str) {
  let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360} 52% 34%)`;
}
const stationColor = s => s.color || colors[s.id] || hashColor(s.name);
const initials = n => String(n).replace(/^(rádio|radio|ráádio)\s+/i, '').trim().slice(0, 2).toUpperCase() || '?';
function logoHTML(s) {
  const bg = esc(stationColor(s));
  if (s.logo) return `<span class="logo" style="background:${bg}"><img class="lg" src="${esc(s.logo)}" data-i="${esc(initials(s.name))}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>`;
  return `<span class="logo" style="background:${bg}">${esc(initials(s.name))}</span>`;
}
const fmtDur = sec => {
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const timeLbl = t => new Date(t).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

let toastT = null;
function toast(text, actLabel, act) {
  $('toastText').textContent = text;
  const b = $('toastAct');
  b.hidden = !actLabel; b.textContent = actLabel || '';
  b.onclick = () => { $('toast').hidden = true; act && act(); };
  $('toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('toast').hidden = true; }, 4500);
}

// nefunkčné logo nahradí iniciálami
document.addEventListener('error', e => {
  const t = e.target;
  if (t instanceof HTMLImageElement && t.classList.contains('lg')) t.replaceWith(document.createTextNode(t.dataset.i || ''));
}, true);

// ====================================================================
// Farba z loga (ak server loga povolí CORS, inak farba z názvu)
// ====================================================================
function colorFromLogo(s) {
  if (!s.logo || s.color || colors[s.id]) return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.onload = () => {
    try {
      const c = document.createElement('canvas'); c.width = c.height = 24;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, 24, 24);
      const d = x.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0, w = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 128) continue;
        const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
        const sat = mx ? (mx - mn) / mx : 0;
        const wt = sat * sat + 0.02;
        r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
      }
      if (!w) return;
      const [h, sl] = rgbToHsl(r / w, g / w, b / w);
      if (sl < 0.15) return;                                  // šedé logo: ostane farba z názvu
      colors[s.id] = `hsl(${Math.round(h)} ${Math.round(Math.max(sl, .45) * 100)}% 34%)`;
      store.set('colors', colors);
      if (station.id === s.id) paintTile();
      renderFavs();
    } catch { /* logo bez CORS */ }
  };
  img.src = s.logo;
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

// ====================================================================
// Stav prehrávača
// ====================================================================
let current = 0, want = false, lastDrop = 0, playKind = 'stop';
let retries = 0, retryT = null, retrying = false, stallT = null, metaT = null;
let timerEnd = 0, timerT = null;
let held = false, holdT = null;   // pauza = stream beží stlmený, proces aplikácie zostane živý
let nowTitle = '';

function setState(kind, text) {
  playKind = kind;
  $('state').textContent = text;
  $('dot').className = 'dot' + (kind === 'live' ? ' live' : kind === 'wait' ? ' wait' : '');
  for (const b of [$('play'), $('miniPlay'), $('carPlay')]) {
    // SVG nemá vlastnosť .hidden, treba atribút
    b.querySelector('.ico-play').toggleAttribute('hidden', want);
    b.querySelector('.ico-stop').toggleAttribute('hidden', !want);
    b.setAttribute('aria-label', want ? 'Zastaviť' : 'Prehrať');
  }
  $('tile').classList.toggle('on', kind === 'live');
  $('miniState').textContent = nowTitle || text;
  $('carState').textContent = text;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = (kind === 'live' || kind === 'wait') ? 'playing' : 'paused';
}

function paintTile() {
  $('tile').style.background = stationColor(station);
  const ml = $('miniLogo');
  ml.style.background = stationColor(station);
  ml.innerHTML = station.logo ? `<img class="lg" src="${esc(station.logo)}" data-i="${esc(initials(station.name))}" alt="" referrerpolicy="no-referrer">` : esc(initials(station.name));
}

function renderStation() {
  $('stName').textContent = station.name;
  $('tag').textContent = station.tag || '';
  const lg = $('tileLogo');
  if (station.logo) { lg.hidden = false; lg.src = station.logo; lg.referrerPolicy = 'no-referrer'; lg.onerror = () => { lg.hidden = true; }; }
  else { lg.hidden = true; lg.removeAttribute('src'); }
  paintTile();
  colorFromLogo(station);
  $('miniName').textContent = station.name;
  $('carName').textContent = station.name;
  const multi = station.streams.length > 1;
  $('srvBtn').hidden = !multi;
  document.querySelector('.subcontrols').style.gridTemplateColumns = multi ? '' : 'repeat(2,minmax(0,1fr))';
  const mode = srvMode();
  $('srvLbl').textContent = mode === 'auto' ? 'auto' : station.streams.find(x => x.id === mode)?.label || 'auto';
  $('favToggle').hidden = isFav(station);
  const canSkip = favs.length > 1 || !isFav(station) && favs.length > 0;
  $('prevBtn').disabled = $('nextBtn').disabled = !canSkip;
  setTitle('');
  setMediaHandlers();
}

function setTitle(t) {
  nowTitle = t;
  $('title').textContent = t;
  $('carTitle').textContent = t;
  $('likeNow').hidden = $('songNow').hidden = !t;
  $('likeNow').setAttribute('aria-pressed', String(likes.some(l => l.title === t)));
  $('miniState').textContent = t || $('state').textContent;
  updateMeta();
}

function updateMeta() {
  if (!('mediaSession' in navigator)) return;
  const art = station.logo
    ? [{ src: station.logo }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }]
    : [{ src: 'icon-192.png', sizes: '192x192', type: 'image/png' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: nowTitle || station.name, artist: nowTitle ? station.name : 'Naživo', album: 'Vlna', artwork: art
  });
}

// ====================================================================
// Prehrávanie
// ====================================================================
const srvMode = () => station.streams.length > 1 ? store.get('srv.' + station.id, 'auto') : 'auto';
function streamIndex() {
  const m = srvMode();
  if (m === 'auto') return current % station.streams.length;
  const i = station.streams.findIndex(s => s.id === m);
  return i < 0 ? 0 : i;
}

function start() {
  release();
  want = true;
  clearTimeout(retryT); retrying = false;
  const s = station.streams[streamIndex()];
  drop();
  setState('wait', retries ? `Pripájam znova (${s.label})…` : `Pripájam (${s.label})…`);
  audio.src = s.url + (s.url.includes('?') ? '&' : '?') + '_=' + Date.now();
  const p = audio.play();
  if (p) p.catch(err => {
    if (err && err.name === 'AbortError') return;
    if (err && err.name === 'NotAllowedError') { want = false; setState('stop', 'Ťukni na Prehrať'); }
    else scheduleRetry();
  });
  startMeta();
}
function drop() {
  lastDrop = Date.now();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}
function stop(text) {
  release();
  want = false;
  clearTimeout(retryT); clearTimeout(stallT);
  retries = 0; retrying = false;
  drop(); stopMeta();
  setState('stop', text || 'Zastavené');
}
// iOS uspí PWA pár sekúnd po zastavení zvuku a tlačidlo Prehrať na zamknutej
// obrazovke ju potom už nezobudí (WebKit bug 243258). Pauza preto stream nezhadzuje,
// iba ho stlmí; po HOLD_MS sa zastaví naozaj.
function release() {
  clearTimeout(holdT); holdT = null;
  held = false;
  audio.muted = false;
}
function pause() {
  if (held) return;
  if (!want || audio.paused || !audio.getAttribute('src')) { stop('Pozastavené'); return; }
  want = false;
  clearTimeout(retryT); clearTimeout(stallT);
  retries = 0; retrying = false;
  audio.muted = true;
  held = true;
  holdT = setTimeout(() => stop('Pozastavené'), HOLD_MS);
  setState('stop', 'Pozastavené');
}
function resume() {
  // stlmený stream stále beží naživo -> stačí zapnúť zvuk; inak nové pripojenie
  if (held && !audio.paused && !audio.ended && audio.getAttribute('src')) {
    release();
    want = true;
    setState('live', `Naživo · ${station.streams[streamIndex()].label}`);
    return;
  }
  retries = 0; start();
}

function scheduleRetry() {
  if (!want || retrying) return;
  retrying = true;
  clearTimeout(retryT); clearTimeout(stallT);
  drop();
  if (!navigator.onLine) { retrying = false; setState('wait', 'Bez pripojenia, čakám na sieť…'); return; }
  retries++;
  if (srvMode() === 'auto' && retries % 2 === 0) current++;
  const delay = Math.min(1000 * 2 ** Math.min(retries - 1, 4), 15000);
  setState('wait', `Výpadok, nový pokus o ${Math.round(delay / 1000)} s…`);
  retryT = setTimeout(start, delay);
}

audio.addEventListener('playing', () => {
  if (held) return;
  clearTimeout(stallT); retries = 0;
  setState('live', `Naživo · ${station.streams[streamIndex()].label}`);
});
audio.addEventListener('waiting', () => {
  if (!want) return;
  setState('wait', 'Načítavam…');
  clearTimeout(stallT); stallT = setTimeout(scheduleRetry, STALL_MS);
});
audio.addEventListener('stalled', () => {
  if (!want) return;
  clearTimeout(stallT); stallT = setTimeout(scheduleRetry, STALL_MS);
});
audio.addEventListener('error', () => { if (want && audio.getAttribute('src')) scheduleRetry(); });
audio.addEventListener('ended', () => { if (want) scheduleRetry(); });
audio.addEventListener('pause', () => {
  if (Date.now() - lastDrop < 1500 || !audio.getAttribute('src')) return;
  if (want || held) stop('Pozastavené');
});

window.addEventListener('online', () => { $('net').textContent = ''; if (want) { retries = 0; start(); } });
window.addEventListener('offline', () => { $('net').textContent = 'offline'; });
if (!navigator.onLine) $('net').textContent = 'offline';

const toggle = () => { want ? stop() : resume(); };
$('play').onclick = toggle;
$('miniPlay').onclick = toggle;
$('carPlay').onclick = toggle;

function selectStation(s, autoplay) {
  const was = want;
  if (want || held) stop();
  station = s; current = 0;
  store.set('current', s.id);
  store.set('currentObj', s);
  renderStation(); renderFavs(); renderResultsMarks();
  loadSimilar();
  if (autoplay ?? was) { retries = 0; start(); }
}
function step(dir) {
  if (!favs.length) return;
  let i = favs.findIndex(f => f.id === station.id);
  i = i < 0 ? 0 : (i + dir + favs.length) % favs.length;
  if (favs[i].id === station.id) return;
  selectStation(favs[i], want);
}
$('prevBtn').onclick = () => step(-1);
$('nextBtn').onclick = () => step(1);
$('carPrev').onclick = () => step(-1);
$('carNext').onclick = () => step(1);

function setMediaHandlers() {
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const set = (a, f) => { try { ms.setActionHandler(a, f); } catch {} };
  set('play', resume);
  // ak iOS pri stlmenom streame ukazuje stále ikonu pauzy, druhé ťuknutie pustí zvuk
  set('pause', () => held ? resume() : pause());
  set('stop', () => stop());
  const skip = favs.length > 1 || (!isFav(station) && favs.length > 0);
  set('nexttrack', skip ? () => step(1) : null);
  set('previoustrack', skip ? () => step(-1) : null);
  for (const a of ['seekbackward', 'seekforward', 'seekto']) set(a, null);
}

// potiahnutie po dlaždici = ďalšia / predošlá
{
  let x0 = null, y0 = 0;
  const tile = $('tile');
  tile.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; });
  tile.addEventListener('pointerup', e => {
    if (x0 === null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0; x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  });
  tile.addEventListener('pointercancel', () => { x0 = null; });
}

// ====================================================================
// Práve hrá + história
// ====================================================================
// Zdroje názvu skladby v poradí: play.cz OnAir (ak ho stanica má), potom Icecast status-json.
// Zdroj, ktorý zlyhá (sieť, CORS, zlý formát), sa na 5 minút preskočí, potom sa skúsi znova.
const metaSkip = {};
const META_SKIP_MS = 5 * 60000;
function metaSources(st) {
  const out = [];
  const onair = st.onair || PRESETS.find(x => x.id === st.id)?.onair;
  if (onair) out.push({ key: 'onair:' + onair, url: `https://onair.play.cz/json/${encodeURIComponent(onair)}.json`, parse: j => {
    const a = String(j?.artist || '').trim(), t = String(j?.song || '').trim();
    return a && t ? `${a} – ${t}` : a || t;
  } });
  for (const x of st.streams.filter(x => x.status)) out.push({ key: 'ice:' + x.status + x.mount, url: x.status, parse: j => {
    let src = j?.icestats?.source;
    if (!src) return '';
    if (!Array.isArray(src)) src = [src];
    const m = src.find(y => String(y.listenurl || '').endsWith(x.mount)) || (src.length === 1 ? src[0] : null);
    return String((m && (m.title && m.artist ? `${m.artist} – ${m.title}` : m.title)) || '').trim();
  } });
  return out;
}
async function fetchMeta() {
  const sid = station.id;
  for (const src of metaSources(station)) {
    if (Date.now() < (metaSkip[src.key] || 0)) continue;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      const r = await fetch(src.url + (src.url.includes('?') ? '&' : '?') + '_=' + Date.now(), { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const title = src.parse(await r.json());
      if (!title) continue;                                       // zdroj odpovedal, ale bez názvu: skús ďalší
      if (sid !== station.id) return;
      if (title !== nowTitle) { setTitle(title); addHistory(title); }
      return;
    } catch { metaSkip[src.key] = Date.now() + META_SKIP_MS; }
  }
}
function startMeta() { stopMeta(); fetchMeta(); metaT = setInterval(fetchMeta, META_MS); }
function stopMeta() { clearInterval(metaT); metaT = null; }

function addHistory(title) {
  if (history[0]?.title === title) return;
  history.unshift({ title, station: station.name, t: Date.now() });
  history = history.slice(0, HISTORY_MAX);
  store.set('history', history);
  renderSongs();
}
function toggleLike(title, stName) {
  const i = likes.findIndex(l => l.title === title);
  if (i >= 0) likes.splice(i, 1);
  else likes.unshift({ title, station: stName || station.name, t: Date.now() });
  store.set('likes', likes);
  $('likeNow').setAttribute('aria-pressed', String(likes.some(l => l.title === nowTitle)));
  renderSongs();
  return i < 0;
}
$('likeNow').onclick = () => { if (nowTitle) toast(toggleLike(nowTitle) ? 'Pridané k Páči sa mi' : 'Odobraté z Páči sa mi'); };
$('songNow').onclick = () => openSong(nowTitle, station.name);

let songCtx = null;
function openSong(title, stName) {
  songCtx = { title, stName };
  $('songTitle').textContent = title;
  $('songLike').textContent = likes.some(l => l.title === title) ? 'Odobrať z Páči sa mi' : 'Pridať k Páči sa mi';
  const q = encodeURIComponent(title.replace(/\s+–\s+/, ' '));
  $('songSpotify').href = `https://open.spotify.com/search/${q}`;
  $('songYoutube').href = `https://www.youtube.com/results?search_query=${q}`;
  $('songDlg').showModal();
}
$('songLike').onclick = () => { toggleLike(songCtx.title, songCtx.stName); $('songDlg').close(); };
$('songCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(songCtx.title); toast('Skopírované'); }
  catch { toast('Kopírovanie nie je povolené'); }
  $('songDlg').close();
};

let songTab = 'history';
for (const b of $('songSeg').querySelectorAll('button')) b.onclick = () => {
  songTab = b.dataset.s;
  for (const x of $('songSeg').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  renderSongs();
};
function renderSongs() {
  const arr = songTab === 'history' ? history : likes;
  $('songEmpty').hidden = arr.length > 0;
  $('songEmpty').textContent = songTab === 'history'
    ? 'Zatiaľ žiadne skladby. Zobrazia sa pri staniciach, ktoré posielajú názov skladby.'
    : 'Ťukni na srdce pri skladbe a uloží sa sem.';
  $('songList').innerHTML = arr.map((s, i) => `
    <li class="row">
      <button class="main" type="button" data-i="${i}"><span class="name">${esc(s.title)}</span><span class="meta">${esc(s.station)} · ${esc(timeLbl(s.t))}</span></button>
      <button class="act" type="button" data-like="${i}" aria-label="Páči sa mi" aria-pressed="${likes.some(l => l.title === s.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/></svg></button>
    </li>`).join('');
}
$('songList').addEventListener('click', e => {
  const arr = songTab === 'history' ? history : likes;
  const m = e.target.closest('[data-i]'), l = e.target.closest('[data-like]');
  if (m) { const s = arr[+m.dataset.i]; openSong(s.title, s.station); }
  if (l) { const s = arr[+l.dataset.like]; toggleLike(s.title, s.station); }
});

// ====================================================================
// Obľúbené stanice
// ====================================================================
let editing = false;
function renderFavs() {
  $('favEmpty').hidden = favs.length > 0;
  $('editBtn').hidden = favs.length === 0;
  $('editBtn').textContent = editing ? 'Hotovo' : 'Upraviť';
  $('favList').innerHTML = favs.map(s => `
    <li class="row${s.id === station.id ? ' current' : ''}" data-id="${esc(s.id)}">
      ${logoHTML(s)}
      <button class="main" type="button" data-play="${esc(s.id)}"><span class="name">${esc(s.name)}</span><span class="meta">${esc(s.tag || s.streams[0].info || '')}</span></button>
      ${editing
        ? `<button class="act" type="button" data-del="${esc(s.id)}" aria-label="Odstrániť ${esc(s.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 7h12l-1 13H7zM9 4h6l1 2H8z"/></svg></button>
           <button class="act handle" type="button" data-handle="${esc(s.id)}" aria-label="Presunúť ${esc(s.name)}" aria-describedby="moveHint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16v2H4zM4 11h16v2H4zM4 15h16v2H4z"/></svg></button>`
        : ''}
    </li>`).join('');
  for (const s of favs) colorFromLogo(s);
}
$('editBtn').onclick = () => { editing = !editing; renderFavs(); };
$('favList').addEventListener('click', e => {
  const p = e.target.closest('[data-play]'), d = e.target.closest('[data-del]');
  if (d) {
    const i = favs.findIndex(f => f.id === d.dataset.del);
    const [removed] = favs.splice(i, 1); saveFavs(); renderFavs(); renderStation(); renderResultsMarks();
    toast(`Odstránené: ${removed.name}`, 'Späť', () => { favs.splice(i, 0, removed); saveFavs(); renderFavs(); renderStation(); renderResultsMarks(); });
    return;
  }
  if (p && !editing) {
    const s = favs.find(f => f.id === p.dataset.play);
    if (s.id === station.id && want) { show('player'); return; }
    selectStation(s, true); show('player');
  }
});
// presúvanie ťahaním za úchyt
{
  const list = $('favList');
  let drag = null;
  list.addEventListener('pointerdown', e => {
    const h = e.target.closest('[data-handle]');
    if (!h) return;
    e.preventDefault();
    drag = h.closest('li');
    drag.classList.add('dragging');
    h.setPointerCapture(e.pointerId);
  });
  list.addEventListener('pointermove', e => {
    if (!drag) return;
    const rows = [...list.children].filter(r => r !== drag);
    const after = rows.find(r => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    if (after) { if (drag.nextSibling !== after) list.insertBefore(drag, after); }
    else if (list.lastElementChild !== drag) list.appendChild(drag);
  });
  const end = () => {
    if (!drag) return;
    drag.classList.remove('dragging'); drag = null;
    const order = [...list.children].map(r => r.dataset.id);
    favs.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    saveFavs(); setMediaHandlers();
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  // klávesnica: šípka hore/dole presunie stanicu
  list.addEventListener('keydown', e => {
    const h = e.target.closest('[data-handle]');
    if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const i = favs.findIndex(f => f.id === h.dataset.handle);
    const j = i + (e.key === 'ArrowUp' ? -1 : 1);
    if (i < 0 || j < 0 || j >= favs.length) return;
    [favs[i], favs[j]] = [favs[j], favs[i]];
    saveFavs(); renderFavs(); setMediaHandlers();
    const moved = [...list.querySelectorAll('[data-handle]')].find(b => b.dataset.handle === favs[j].id);
    moved?.focus();
    $('moveLive').textContent = `${favs[j].name}: pozícia ${j + 1} z ${favs.length}`;
  });
}
function addFav(s) {
  if (isFav(s)) return;
  favs.push({ ...s }); saveFavs();
  renderFavs(); renderStation(); renderResultsMarks();
  toast(`Pridané: ${s.name}`);
}
$('favToggle').onclick = () => addFav(station);

// ====================================================================
// Vyhľadávanie (radio-browser.info)
// ====================================================================
let country = 'SK', results = [], searchCtl = null, searchT = null;
function rbToStation(r) {
  let u; try { u = new URL(r.url_resolved || r.url); } catch { return null; }
  const info = [r.codec, r.bitrate ? r.bitrate + ' kbps' : ''].filter(Boolean).join(' ');
  const tagList = [...new Set(String(r.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean))].slice(0, 6);
  const tags = tagList.slice(0, 3).join(' · ');
  return {
    id: 'rb:' + r.stationuuid, name: String(r.name || '').trim() || u.host, tag: tags || r.country || r.countrycode || '',
    logo: /^https:/.test(r.favicon || '') ? r.favicon : '', source: 'rb', homepage: r.homepage || '',
    country: r.countrycode || '', https: u.protocol === 'https:', tags: tagList,
    streams: [{ id: 'main', label: u.host, info, url: u.href, status: u.origin + '/status-json.xsl', mount: u.pathname }]
  };
}
// signal = zrušenie zvonka (nové hľadanie, iná stanica); každý pokus má vlastný 8 s limit
async function rbFetch(path, signal) {
  let lastErr;
  for (const h of RB_HOSTS) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort);
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(h + path, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { lastErr = e; }
    finally { clearTimeout(t); signal?.removeEventListener('abort', onAbort); }
  }
  throw lastErr;
}
const FALLBACK = (window.VLNA_FALLBACK || []).map(rbToStation).filter(Boolean);
function fallbackFilter(q, cc) {
  const n = q.replace(/^#/, '').toLowerCase();
  const norm = x => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return FALLBACK.filter(s => (!cc || s.country === cc) &&
    (!n || norm(s.name).includes(norm(n)) || s.tags.some(t => norm(t).includes(norm(n)))));
}
async function search() {
  const q = $('q').value.trim();
  const p = new URLSearchParams({ hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: '60' });
  if (country) p.set('countrycode', country);
  if (q) p.set(q.startsWith('#') ? 'tag' : 'name', q.replace(/^#/, ''));
  $('searchNote').textContent = 'Hľadám…';
  searchCtl?.abort(); searchCtl = new AbortController();
  const sig = searchCtl.signal;
  try {
    let data = await rbFetch('/json/stations/search?' + p, sig);
    if (q && !q.startsWith('#') && data.length < 5) {           // skús aj žáner
      p.delete('name'); p.set('tag', q);
      const more = await rbFetch('/json/stations/search?' + p, sig);
      const seen = new Set(data.map(d => d.stationuuid));
      data = data.concat(more.filter(m => !seen.has(m.stationuuid)));
    }
    const seenName = new Set();
    results = data.map(rbToStation).filter(Boolean)
      .sort((a, b) => (b.https - a.https))
      .filter(s => { const k = s.name.toLowerCase() + '|' + s.streams[0].url; if (seenName.has(k)) return false; seenName.add(k); return true; });
    const ok = results.filter(r => r.https).length;
    $('searchNote').textContent = results.length
      ? `${results.length} staníc, ${ok} sa dá prehrať (HTTPS).`
      : 'Nič som nenašiel.';
    renderResults();
  } catch (e) {
    if (sig.aborted) return;                                       // prebieha novšie hľadanie
    results = fallbackFilter(q, country);
    const why = navigator.onLine ? 'Katalóg nie je dostupný.' : 'Si offline.';
    $('searchNote').textContent = results.length
      ? `${why} Zobrazujem zabudovaný zoznam overených staníc (${results.length}).`
      : `${why} V zabudovanom zozname som nič nenašiel.`;
    renderResults();
  }
}
function renderResults() {
  $('results').innerHTML = results.map((s, i) => `
    <li class="row${s.id === station.id ? ' current' : ''}">
      ${logoHTML(s)}
      <button class="main" type="button" data-r="${i}" ${s.https ? '' : 'disabled'}>
        <span class="name">${esc(s.name)}</span>
        <span class="meta">${s.https ? '' : 'len HTTP, nedá sa prehrať · '}${esc([s.country, s.streams[0].info, s.tag].filter(Boolean).join(' · '))}</span>
      </button>
      <button class="act" type="button" data-fav="${i}" aria-label="Pridať do obľúbených: ${esc(s.name)}" aria-pressed="${isFav(s)}" ${s.https ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>
      </button>
    </li>`).join('');
}
function renderResultsMarks() { if (results.length) renderResults(); renderSimilar(); }
$('results').addEventListener('click', e => {
  const r = e.target.closest('[data-r]'), f = e.target.closest('[data-fav]');
  if (f) {
    const s = results[+f.dataset.fav];
    if (isFav(s)) { favs = favs.filter(x => x.id !== s.id); saveFavs(); renderFavs(); renderStation(); renderResults(); toast(`Odobraté: ${s.name}`); }
    else addFav(s);
  }
  if (r) { selectStation(results[+r.dataset.r], true); show('player'); }
});
$('searchForm').addEventListener('submit', e => { e.preventDefault(); $('q').blur(); search(); });
$('q').addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(search, 450); });
for (const b of $('country').querySelectorAll('button')) b.onclick = () => {
  country = b.dataset.c;
  for (const x of $('country').querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
  search();
};

// ====================================================================
// Podobné stanice (záložka Hrá)
// žánre: najprv rovnaká krajina (pri SK/CZ obe), potom ostatné;
// bez žánrov: populárne z rovnakej krajiny; bez krajiny alebo bez katalógu: skryté
// ====================================================================
let similar = [], similarFor = null, similarCtl = null;
const similarCache = new Map();
function stationTags(s) {
  if (Array.isArray(s.tags)) return s.tags;
  const p = PRESETS.find(x => x.id === s.id);
  if (p) return p.tags;
  if (s.source !== 'rb') return [];
  return String(s.tag || '').split('·').map(t => t.trim().toLowerCase()).filter(t => t && t !== String(s.country || '').toLowerCase());
}
const stationCountry = s => s.country || PRESETS.find(x => x.id === s.id)?.country || '';
async function loadSimilar() {
  const s = station;
  similarFor = s.id;
  similarCtl?.abort(); similarCtl = new AbortController();
  const sig = similarCtl.signal;
  if (similarCache.has(s.id)) { similar = similarCache.get(s.id); renderSimilar(); return; }
  similar = []; renderSimilar();
  const tags = stationTags(s).slice(0, 2), cc = stationCountry(s);
  if (!tags.length && !cc) return;
  const base = { hidebroken: 'true', is_https: 'true', order: 'clickcount', reverse: 'true' };
  let ok = 0;
  const q = o => rbFetch('/json/stations/search?' + new URLSearchParams({ ...base, ...o }), sig)
    .then(r => { ok++; return r; })
    .catch(e => { if (sig.aborted) throw e; return null; });
  const near = cc === 'SK' ? ['SK', 'CZ'] : cc === 'CZ' ? ['CZ', 'SK'] : cc ? [cc] : [];   // vlastná krajina prvá
  try {
    let tiers;
    if (tags.length) {
      const t1 = (await Promise.all(near.flatMap(c => tags.map(t => q({ tag: t, countrycode: c, limit: '15' }))))).filter(Boolean);
      const pool1 = t1.flat();
      let pool2 = [];
      if (pool1.length < SIMILAR_MAX * 2) pool2 = (await Promise.all(tags.map(t => q({ tag: t, limit: '20' })))).filter(Boolean).flat();
      tiers = [pool1, pool2];
    } else {
      const r = await q({ countrycode: cc, limit: '30' });
      if (!r) return;
      tiers = [r];
    }
    if (!ok) return;                                               // katalóg nedostupný → skryť, nič neukladať
    const want = new Set(tags);
    const seen = new Set([s.id, ...favs.map(f => f.id)]);
    const seenName = new Set([s, ...favs].map(f => f.name.toLowerCase()));   // katalóg má duplicity s iným ID
    const scored = [];
    tiers.forEach((pool, tier) => pool.forEach((r, i) => {
      const st = rbToStation(r);
      if (!st || !st.https || seen.has(st.id) || seenName.has(st.name.toLowerCase())) return;
      seen.add(st.id); seenName.add(st.name.toLowerCase());
      const match = st.tags.filter(t => want.has(t)).length;
      scored.push({ st, score: tier * 1000 - match * 100 + i });
    }));
    const list = scored.sort((a, b) => a.score - b.score).slice(0, SIMILAR_MAX).map(x => x.st);
    if (sig.aborted || similarFor !== s.id) return;
    similarCache.set(s.id, list);
    similar = list; renderSimilar();
  } catch { /* zrušené */ }
}
function renderSimilar() {
  const sec = $('similar');
  sec.hidden = !similar.length;
  if (!similar.length) { $('simList').innerHTML = ''; return; }
  $('simList').innerHTML = similar.map((s, i) => `
    <li class="sim">
      <button class="sim-main" type="button" data-sim="${i}" aria-label="Prehrať ${esc(s.name)}">
        ${logoHTML(s)}<span class="sim-name">${esc(s.name)}</span><span class="sim-meta">${esc(s.tag || s.country)}</span>
      </button>
      <button class="sim-fav" type="button" data-simfav="${i}" aria-label="Pridať do obľúbených: ${esc(s.name)}" aria-pressed="${isFav(s)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>
      </button>
    </li>`).join('');
}
$('simList').addEventListener('click', e => {
  const m = e.target.closest('[data-sim]'), f = e.target.closest('[data-simfav]');
  if (f) {
    const s = similar[+f.dataset.simfav];
    if (isFav(s)) { favs = favs.filter(x => x.id !== s.id); saveFavs(); renderFavs(); renderStation(); renderResultsMarks(); toast(`Odobraté: ${s.name}`); }
    else addFav(s);
    return;
  }
  if (m) { selectStation(similar[+m.dataset.sim], true); window.scrollTo(0, 0); }
});

// vlastná URL
$('addUrlBtn').onclick = () => { $('urlErr').textContent = ''; $('urlForm').reset(); $('urlDlg').showModal(); };
$('urlForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('urlName').value.trim();
  let u;
  try { u = new URL($('urlUrl').value.trim()); } catch { $('urlErr').textContent = 'Neplatná adresa.'; return; }
  if (u.protocol !== 'https:') { $('urlErr').textContent = 'Musí začínať https://. Stream cez http iPhone v aplikácii neprehrá.'; return; }
  if (!name) { $('urlErr').textContent = 'Zadaj názov.'; return; }
  const s = {
    id: 'url:' + u.href, name, tag: u.host, logo: '', source: 'custom', homepage: '',
    streams: [{ id: 'main', label: u.host, info: 'vlastný stream', url: u.href, status: u.origin + '/status-json.xsl', mount: u.pathname }]
  };
  $('urlDlg').close();
  addFav(s);
  selectStation(s, true); show('player');
});

// ====================================================================
// Časovač
// ====================================================================
function fmtLeft(ms) {
  const m = Math.ceil(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}
function tickTimer() {
  if (!timerEnd) return;
  const left = timerEnd - Date.now();
  if (left <= 0) { setTimer(0); stop('Vypnuté časovačom'); return; }
  $('timerLbl').textContent = fmtLeft(left);
}
function setTimer(min) {
  clearInterval(timerT);
  timerEnd = min ? Date.now() + min * 60000 : 0;
  $('timerBtn').classList.toggle('active', !!min);
  $('timerLbl').textContent = min ? fmtLeft(min * 60000) : 'vypnutý';
  if (min) timerT = setInterval(tickTimer, 1000);
}
const timerLabel = m => !m ? 'Vypnúť' : m === 90 ? '1,5 h' : m >= 60 ? `${m / 60} h` : `${m} min`;
function renderTimerOpts() {
  $('timerOpts').innerHTML = TIMER_OPTS.map(m => `<button type="button" data-m="${m}" aria-pressed="${m === 0 ? !timerEnd : false}">${timerLabel(m)}</button>`).join('');
}
$('timerOpts').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) { setTimer(+b.dataset.m); $('timerDlg').close(); } });
document.addEventListener('visibilitychange', tickTimer);

// ====================================================================
// Server
// ====================================================================
function renderSrvOpts() {
  const items = [{ id: 'auto', label: 'Auto' }, ...station.streams];
  const mode = srvMode();
  $('srvOpts').innerHTML = items.map(it => `<button type="button" data-s="${esc(it.id)}" aria-pressed="${mode === it.id}">${esc(it.label)}</button>`).join('');
  $('srvHint').textContent = 'Auto pri výpadku prepne na druhý server. ' + station.streams.map(s => `${s.label}: ${s.info}`).join(', ') + '.';
}
$('srvOpts').addEventListener('click', e => {
  const b = e.target.closest('[data-s]'); if (!b) return;
  store.set('srv.' + station.id, b.dataset.s);
  $('srvLbl').textContent = b.dataset.s === 'auto' ? 'auto' : station.streams.find(x => x.id === b.dataset.s).label;
  $('srvDlg').close();
  if (want) { retries = 0; start(); }
  else if (held) stop('Pozastavené');
});

// ====================================================================
// Štatistiky
// ====================================================================
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(), dt = Math.min((now - lastTick) / 1000, 60);
  lastTick = now;
  if (playKind !== 'live') return;
  const k = dayKey(new Date());
  const day = stats.days[k] || (stats.days[k] = {});
  day[station.id] = (day[station.id] || 0) + dt;
  stats.names[station.id] = station.name;
  store.set('stats', stats);
}, 10000);
function renderStats() {
  const per = {}; let total = 0, week = 0;
  const weekAgo = dayKey(new Date(Date.now() - 6 * 864e5));
  for (const [d, m] of Object.entries(stats.days)) for (const [id, s] of Object.entries(m)) {
    per[id] = (per[id] || 0) + s; total += s; if (d >= weekAgo) week += s;
  }
  const top = Object.entries(per).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = top[0]?.[1] || 1;
  $('statsBody').innerHTML = total < 60
    ? '<p class="hint">Zatiaľ málo dát. Štatistika sa počíta, keď rádio hrá.</p>'
    : `<div class="kpis"><div><div class="big">${esc(fmtDur(total))}</div><div class="lbl">spolu</div></div>
       <div><div class="big">${esc(fmtDur(week))}</div><div class="lbl">posledných 7 dní</div></div></div>
       ${top.map(([id, s]) => `<div class="bar"><div class="bl"><span>${esc(stats.names[id] || id)}</span><span>${esc(fmtDur(s))}</span></div>
       <div class="track"><div class="fill" style="width:${Math.max(2, s / max * 100).toFixed(1)}%"></div></div></div>`).join('')}`;
}

// ====================================================================
// Záloha
// ====================================================================
$('exportBtn').onclick = async () => {
  const data = { app: 'vlna', version: 1, exported: new Date().toISOString(), favs, likes, history, stats };
  const name = `vlna-zaloha-${dayKey(new Date())}.json`;
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); $('moreDlg').close(); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $('moreDlg').close();
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'vlna' || !Array.isArray(d.favs) || !d.favs.every(s => s && s.id && s.name && Array.isArray(s.streams) && s.streams.every(x => /^https:\/\//.test(x.url)))) throw new Error('format');
    const prev = { favs, likes, history, stats };
    favs = d.favs; likes = Array.isArray(d.likes) ? d.likes : []; history = Array.isArray(d.history) ? d.history : [];
    stats = d.stats && d.stats.days ? d.stats : { days: {}, names: {} };
    persistAll(); $('moreDlg').close();
    toast(`Obnovené: ${favs.length} staníc`, 'Späť', () => { ({ favs, likes, history, stats } = prev); persistAll(); });
  } catch { toast('Súbor nie je platná záloha Vlny.'); }
});
function persistAll() {
  saveFavs(); store.set('likes', likes); store.set('history', history); store.set('stats', stats);
  if (!favs.some(f => f.id === station.id) && favs[0]) station = favs[0];
  renderStation(); renderFavs(); renderSongs(); loadSimilar();
}

// ====================================================================
// Režim do auta
// ====================================================================
let wake = null;
$('carBtn').onclick = async () => {
  $('car').hidden = false;
  try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
};
$('carExit').onclick = () => { $('car').hidden = true; try { wake?.release(); } catch {} wake = null; };
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && !$('car').hidden && !wake) {
    try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  }
});

// ====================================================================
// Navigácia, dialógy
// ====================================================================
let view = 'player', searched = false;
function show(v) {
  view = v;
  for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== 'v-' + v;
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const mini = v !== 'player';
  $('mini').hidden = !mini;
  document.body.classList.toggle('has-mini', mini);
  if (v === 'search' && !searched) { searched = true; search(); }
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => show(b.dataset.v);
$('miniOpen').onclick = () => show('player');

$('timerBtn').onclick = () => { renderTimerOpts(); $('timerDlg').showModal(); };
$('srvBtn').onclick = () => { renderSrvOpts(); $('srvDlg').showModal(); };
$('moreBtn').onclick = () => $('moreDlg').showModal();
$('statsOpen').onclick = () => { $('moreDlg').close(); renderStats(); $('statsDlg').showModal(); };
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', e => { if (e.target === d || e.target.hasAttribute('data-close')) d.close(); });
}

// ====================================================================
// Iné okno aplikácie zmenilo dáta → načítať, nič neprepísať
// ====================================================================
window.addEventListener('storage', e => {
  if (!e.key || !e.key.startsWith('vlna.')) return;
  const k = e.key.slice(5);
  if (k === 'favs') { favs = store.get('favs', favs); renderFavs(); renderStation(); renderResultsMarks(); }
  else if (k === 'likes') { likes = store.get('likes', likes); renderSongs(); setTitle(nowTitle); }
  else if (k === 'history') { history = store.get('history', history); renderSongs(); }
  else if (k === 'stats') { stats = store.get('stats', stats); }
  else if (k === 'colors') { colors = store.get('colors', colors); }
});

// ====================================================================
// Štart
// ====================================================================
saveFavs();
renderStation();
renderFavs();
renderSongs();
setState('stop', 'Zastavené');

$('verLbl').textContent = 'Vlna ' + VERSION;

// Nová verzia: nový service worker čaká, kým používateľ ťukne na Obnoviť.
// Obnovenie nikdy neprebehne samo, prehrávanie sa po ňom skúsi obnoviť.
if (sessionStorage.getItem('vlna.resume') === '1') {
  sessionStorage.removeItem('vlna.resume');
  retries = 0; start();
}
function offerUpdate(reg) {
  if (!reg.waiting || !navigator.serviceWorker.controller) return;   // prvá inštalácia nie je aktualizácia
  $('updBar').hidden = false;
  $('updBtn').onclick = () => {
    $('updBtn').disabled = true;
    if (want) sessionStorage.setItem('vlna.resume', '1');
    reg.waiting.postMessage('skip');
  };
}
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !$('updBtn').disabled) return;                // reload iba po ťuknutí
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js').then(reg => {
    offerUpdate(reg);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offerUpdate(reg); });
    });
    const check = () => reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    setInterval(check, 30 * 60000);
  }).catch(() => {});
}
loadSimilar();
}
