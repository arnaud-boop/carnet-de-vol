'use strict';
// SkyLog · Carnet de vol
// The page holds no flight data. Flights live in a private GitHub repository:
//   flights.json          Liv's logbook: the flights and the airports they use
//   arnaud.json           Arnaud's logbook: same format, plus his history as routes
//   photos/<name>.jpg     one image file per flight photo
// Each save is one commit, so GitHub keeps the full history.

// ═══════════════════════════════════════
//  STATE
// ═══════════════════════════════════════
const CFG_KEY = 'carnet_config';     // { owner, repo, branch, token } for this device
const CARNET_KEY = 'carnet_current'; // logbook last opened on this device
const GH_API = 'https://api.github.com';

// The travelers: one logbook each, listed in config.json in the data repository (no name is written in the code):
//   { schema: 1, travelers: [{ id, name, file, gender ('f' or 'm'), aka }], people: [{ traveler id: name }] }
// id: short key (letters, digits, -), used in the address (#id/passeport), the album and the recaps.
// file: the traveler's logbook file. gender: for the French agreements (Passagère, Voyageuse…).
// aka: how the others name this person in their companions (e.g. "Papa"); the name by default.
// people: someone without a logbook, named differently in each one (e.g. { lea: "Maman", thomas: "Anna" }).
let CARNETS = {};
let PEOPLE = [];
let travelersDoc = null;   // config.json as read
const TRAVELERS_KEY = 'carnet_travelers';   // copy of config.json on this device, for an immediate and offline start
// « de Lisbonne », « d'Évora », « du Havre », « des Sables »
const ofName = n => (/^les? /i.test(n) ? n.replace(/^les /i, 'des ').replace(/^le /i, 'du ') : /^[aeiouyàâäéèêëîïôöùûüœh]/i.test(n) ? `d'${n}` : `de ${n}`);
function setTravelers(doc) {
  const list = Array.isArray(doc?.travelers) ? doc.travelers.filter(t => t && /^[a-z0-9-]{1,30}$/.test(t.id) && t.name && t.file) : [];
  if (list.length) travelersDoc = doc;
  CARNETS = Object.fromEntries(list.map(t => [t.id, {
    label: String(t.name), of: ofName(String(t.name)), file: String(t.file), cache: `carnet_cache_${t.id}`,
    inOther: String(t.aka || t.name), fem: t.gender === 'f'
  }]));
  PEOPLE = (Array.isArray(doc?.people) ? doc.people : []).map(p => Object.fromEntries(Object.entries(p || {}).filter(([id, n]) => CARNETS[id] && typeof n === 'string' && n.trim())));
  return list.length;
}
// The names of companions as one logbook writes them, whatever logbook they were typed in ("Maman" there, "Anna" here), each once
function namesIn(id, names) {
  const mine = names.map(n => PEOPLE.find(p => Object.values(p).some(x => norm(x) === norm(n)))?.[id] || n);
  return mine.filter((n, i) => mine.findIndex(x => norm(x) === norm(n)) === i);
}
const travelerIds = () => Object.keys(CARNETS);
let carnet = '';

// ─── Demo mode (index.html?demo=1): the example logbooks of demo/, a fictional family (Thomas and his daughter Léa).
// Nothing is saved: GitHub is never called (ghFetch reads demo/ and keeps changes in this page only), and the
// browser's own memory is replaced by this page's for the site's keys, so the real logbooks of the device are never
// read or touched. The mystery achievements stay hidden. ───
const DEMO = /[?&]demo=1(&|$)/.test(location.search);
if (DEMO) {
  const mem = new Map(), S = Storage.prototype, get = S.getItem, set = S.setItem, rem = S.removeItem;
  const ours = (st, k) => st === window.localStorage && /^carnet_/.test(k) && k !== 'carnet_theme';
  S.getItem = function (k) { return ours(this, k) ? (mem.has(k) ? mem.get(k) : null) : get.call(this, k); };
  S.setItem = function (k, v) { if (ours(this, k)) mem.set(k, String(v)); else set.call(this, k, v); };
  S.removeItem = function (k) { if (ours(this, k)) mem.delete(k); else rem.call(this, k); };
}
const dataFile = () => CARNETS[carnet].file;
const otherCarnets = () => travelerIds().filter(id => id !== carnet);

let cfg = null;
let flights = [];
let routes = [];                      // history without dates: { from, to, count, distKm, ab, abEst, airline, airlineEst } (Arnaud)
                                      // ab: flights from -> to (the others go to -> from); abEst: that split is an estimate
                                      // airline: deduced from the airlines per airport; airlineMix: { airline: flights } when
                                      // several airlines share the flights of a route; airlineEst: only probable
                                      // known: [{ airline, year, n }] flights Arnaud remembers (they win over the deduction)
let airlinesList = [];                // airlines of the history, without counts
let airportAirlines = {};             // history: airport code -> airlines taken there
let homes = [];                       // where the person lived: [{ from: 'YYYY-MM-DD', airport: 'CDG' }], oldest first (optional)
let memoryTrips = [];                 // history: trips Arnaud remembers, flight by flight, without dates (Journal only)
let historyUntil = '';                // last day covered by the history (YYYY-MM-DD)
let countryStatus = {};               // passport: country code -> 'visited' | 'stopover' | 'land'
let aircraftPhotos = {};              // the person's own photos of an aircraft: registration -> ['photos/<name>.jpg', ...]
let milestones = [];                  // flights the person counted themself: [{ n: 100, id: '<flight id>' }]
let dataSha = null;                  // version of the data file this device last saw
let saving = false;
const hasHistory = () => routes.length > 0;

const $ = id => document.getElementById(id);

// ═══════════════════════════════════════
//  UTILITIES
// ═══════════════════════════════════════
const D2R = Math.PI / 180, R2D = 180 / Math.PI;

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function fmtInt(n) { return Math.round(n || 0).toLocaleString('en-US'); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
// Search key: upper case, no accents, so "Bodo" finds "Bodø" and "Gdansk" finds "Gdańsk"
const SPECIAL = { 'Ø': 'O', 'Æ': 'AE', 'Œ': 'OE', 'Ł': 'L', 'Đ': 'D', 'ẞ': 'SS', 'Þ': 'TH' };
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[ØÆŒŁĐẞÞ]/g, c => SPECIAL[c]);
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function getDistance(from, to) {
  const a = AIRPORTS[from], b = AIRPORTS[to];
  return (a && b) ? Math.round(haversine(a.lat, a.lon, b.lat, b.lon)) : 0;
}

// CO2 estimate: emission factor per km, cabin multiplier, radiative forcing index
function calcCO2(distKm, cabinClass) {
  if (!distKm) return 0;
  const baseKgPerKm = distKm < 1500 ? 0.158 : 0.141;
  const mult = { economy: 1.0, premium: 1.5, business: 2.0, first: 4.0 };
  return Math.round(distKm * baseKgPerKm * (mult[cabinClass] || 1.0) * 2.0);
}
function co2Of(f) { return f.co2kg || calcCO2(f.distKm, f.cabinClass); }
function formatCO2(kg) {
  if (!kg) return '–';
  return kg >= 1000 ? `${(kg / 1000).toFixed(2)} t` : `${fmtInt(kg)} kg`;
}
function kmToMiles(km) { return km * 0.621371; }
function formatDist(km) { return km ? `${fmtInt(km)} km` : '–'; }

// Dates are stored as YYYY-MM-DD and shown as day/month/year
function formatDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '–';
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const CABIN_LABEL = { economy: 'Économique', premium: 'Premium Éco', business: 'Affaires', first: 'Première' };
function classBadge(c) {
  const map = { economy: 'badge-eco', premium: 'badge-prem', business: 'badge-biz', first: 'badge-first' };
  return `<span class="badge ${map[c] || 'badge-eco'}">${esc(CABIN_LABEL[c] || c)}</span>`;
}

let toastTimer = null;
function showToast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = err ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, err ? 6500 : 2800);
}

// Duration: stored in minutes, shown as "2h 05m"
function fmtDur(mins) {
  if (mins == null || mins === '' || !(mins > 0)) return '';
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
function fmtMins(mins) {
  if (!mins) return '–';
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}
// Accepts "2h 05m", "2h05", "2h", "2:05", "125" (minutes). Returns minutes or null.
function parseDuration(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{1,2})\s*h\s*(\d{1,2})?\s*(?:m|min)?$/))) return +m[1] * 60 + +(m[2] || 0);
  if ((m = s.match(/^(\d{1,2}):(\d{2})$/))) return +m[1] * 60 + +m[2];
  if ((m = s.match(/^(\d{1,4})\s*(?:m|min)?$/))) return +m[1];
  return null;
}

// Convert a local time in an IANA time zone to a UTC Date. Correct across daylight saving changes.
function localToUTCDate(dateStr, timeStr, ianaZone) {
  const localAsUTC = new Date(`${dateStr}T${timeStr}:00Z`);
  const tzStr = localAsUTC.toLocaleString('en-US', {
    timeZone: ianaZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  const m = tzStr.match(/(\d+)\/(\d+)\/(\d+),\s*(\d+):(\d+):(\d+)/);
  if (!m) return localAsUTC;
  let [, mo, da, yr, hr, mn, sc] = m.map(Number);
  if (hr === 24) hr = 0;
  const tzAsUTC = new Date(Date.UTC(yr, mo - 1, da, hr, mn, sc));
  return new Date(localAsUTC.getTime() + (localAsUTC.getTime() - tzAsUTC.getTime()));
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64ToUtf8(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('script'));
    document.head.appendChild(s);
  });
}
async function needXLSX() {
  if (typeof XLSX !== 'undefined') return true;
  try { await loadScript('lib/xlsx.full.min.js'); return typeof XLSX !== 'undefined'; }
  catch (e) { showToast('Le module Excel ne se charge pas. Vérifie la connexion internet.', true); return false; }
}

// ═══════════════════════════════════════
//  DATA FORMAT
// ═══════════════════════════════════════
// Reads one flight in the current format or in the old export format
// (duration as text, photo as embedded image) and returns the current format.
function normalizeFlight(f) {
  if (!f || typeof f !== 'object') return null;
  const s = v => (v == null ? '' : String(v).trim());
  // IATA codes have 3 characters; the history also uses LCCT (the old low-cost terminal of Kuala Lumpur)
  const code = v => { const c = s(v).toUpperCase(); return /^[A-Z0-9]{3,4}$/.test(c) ? c : ''; };
  const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : '');
  const time = v => (/^\d{2}:\d{2}$/.test(s(v)) ? s(v) : '');
  const num = v => (Number.isFinite(+v) && +v > 0 ? Math.round(+v) : null);
  const cabin = ['economy', 'premium', 'business', 'first'].includes(f.cabinClass) ? f.cabinClass : 'economy';
  let photo = null;
  if (typeof f.photo === 'string') {
    if (/^photos\/[A-Za-z0-9_.-]+$/.test(f.photo) || /^data:image\/jpeg;base64,/.test(f.photo)) photo = f.photo;
  }
  return {
    id: /^[A-Za-z0-9_-]{1,40}$/.test(s(f.id)) ? s(f.id) : uid(),
    from: code(f.from), to: code(f.to),
    date: date(f.date),
    departureTime: time(f.departureTime),
    arrivalDate: date(f.arrivalDate) || null,
    arrivalTime: time(f.arrivalTime),
    durationMin: Number.isFinite(f.durationMin) && f.durationMin > 0 ? Math.round(f.durationMin) : parseDuration(f.duration),
    airline: s(f.airline), flightNumber: s(f.flightNumber), cabinClass: cabin,
    registration: s(f.registration).toUpperCase(), aircraftType: aircraftName(s(f.aircraftType)),
    seat: s(f.seat), coTravelers: s(f.coTravelers), notes: s(f.notes),
    distKm: num(f.distKm), co2kg: num(f.co2kg), photo,
    // Planned times (local, from the boarding pass or the airline) and real data (Flightradar24 track)
    schedDep: time(f.schedDep), schedArr: time(f.schedArr),
    real: normalizeReal(f.real),
    // A flight that made history (first A380 on a route…), written by hand in the data; kept when the flight is edited
    ...(s(f.historic) ? { historic: s(f.historic).slice(0, 200) } : {}),
    // Weather at take-off and landing (weather.js). Absent when not known
    ...(w => (w ? { weather: w } : {}))(normalizeWeather(f.weather))
  };
}
function normalizeWeather(w) {
  const side = x => (x && x.t != null && Number.isFinite(+x.t) && +x.t >= -90 && +x.t <= 60
    ? { t: +x.t, ...(['storm', 'snow', 'rain', 'fog'].includes(x.wx) ? { wx: x.wx } : {}), ...(x.model ? { model: true } : {}) } : null);
  const from = side(w?.from), to = side(w?.to);
  return from || to ? { from, to } : null;
}
// Real data of a flight, from a Flightradar24 track or from FlightAware (source): UTC times, distance flown, highest altitude,
// track file. Without a distance, the track is missing or covers only a part of the flight.
function normalizeReal(r) {
  if (!r || typeof r !== 'object') return null;
  const iso = v => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(String(v || '')) ? String(v) : null);
  const x = {
    offBlock: iso(r.offBlock), takeoff: iso(r.takeoff), landing: iso(r.landing), onBlock: iso(r.onBlock),
    km: Number.isFinite(+r.km) && +r.km > 0 ? Math.round(+r.km) : null,
    maxAltFt: Number.isFinite(+r.maxAltFt) && +r.maxAltFt > 0 ? Math.round(+r.maxAltFt) : null,
    fr24: /^[a-z0-9]{6,12}$/i.test(String(r.fr24 || '')) ? String(r.fr24) : null,
    track: /^traces\/[A-Za-z0-9_.-]+\.json$/.test(String(r.track || '')) ? String(r.track) : null,
    ...(r.source === 'FlightAware' ? { source: 'FlightAware' } : {})
  };
  const ground = normalizeGround(r.ground);
  if (ground) x.ground = ground;
  // What the flight saw on its way (sky.js): countries flown over, sunsets and sunrises. Absent when not computed
  if (Array.isArray(r.over)) x.over = [...new Set(r.over.map(String).filter(c => /^[A-Z]{2}$/.test(c)))].slice(0, 80);
  if (r.sun && typeof r.sun === 'object') { const n = v => Math.max(0, Math.min(9, Math.round(+v) || 0)); x.sun = { set: n(r.sun.set), rise: n(r.sun.rise) }; }
  return x.takeoff && x.landing ? x : null;
}
// At the two airports, from FlightAware: terminal, gate, runway (sometimes worked out from the track), baggage belt. Only what is known.
const GROUND = { terminal: 'Terminal', gate: 'Porte', runway: 'Piste', belt: 'Tapis à bagages' };
function normalizeGround(g) {
  const side = x => Object.fromEntries(Object.keys(GROUND).map(k => [k, String(x?.[k] ?? '').trim()]).filter(([, v]) => /^[A-Za-z0-9][A-Za-z0-9 /.-]{0,11}$/.test(v)));
  const from = side(g?.from), to = side(g?.to);
  return Object.keys(from).length || Object.keys(to).length ? { from, to } : null;
}
const realSource = r => r?.source || 'Flightradar24';

// City names in French where French has its own name (Athènes, Lisbonne, Varsovie…). The airport lists are in English:
// the French name is shown everywhere, the English one is kept (cityEn) for the search and for the data file.
const FR_CITY = {"Algiers": "Alger", "Athens": "Athènes", "Barcelona": "Barcelone", "Brussels": "Bruxelles", "Cairo": "Le Caire", "Cape Town": "Le Cap", "Cartagena": "Carthagène", "Copenhagen": "Copenhague", "Edinburgh": "Édimbourg", "Frankfurt": "Francfort", "Geneva": "Genève", "Hamburg": "Hambourg", "Hanoi": "Hanoï", "Ho Chi Minh City": "Hô Chi Minh-Ville", "Lisbon": "Lisbonne", "London": "Londres", "Moscow": "Moscou", "Málaga": "Malaga", "Panama City": "Panama", "Seoul": "Séoul", "Singapore": "Singapour", "Warsaw": "Varsovie", "Dubai": "Dubaï", "Tenerife": "Ténérife", "Vienna": "Vienne", "Venice": "Venise", "Seville": "Séville", "Krakow": "Cracovie", "Kraków": "Cracovie", "Gothenburg": "Göteborg", "Mexico City": "Mexico", "Beijing": "Pékin", "Basel": "Bâle", "Valletta": "La Valette", "Saint Petersburg": "Saint-Pétersbourg", "St Petersburg": "Saint-Pétersbourg", "Marrakesh": "Marrakech", "Bucharest": "Bucarest", "Manila": "Manille", "Sao Paulo": "São Paulo", "Havana": "La Havane", "Montreal": "Montréal", "Quebec City": "Québec", "New Orleans": "La Nouvelle-Orléans", "Philadelphia": "Philadelphie", "Kathmandu": "Katmandou", "Jerusalem": "Jérusalem", "Thessaloniki": "Thessalonique", "Heraklion": "Héraklion", "Corfu": "Corfou", "Genoa": "Gênes", "Bologna": "Bologne", "Pisa": "Pise", "Palermo": "Palerme", "Catania": "Catane", "Palma de Mallorca": "Palma de Majorque", "Valencia": "Valence", "Antwerp": "Anvers", "The Hague": "La Haye", "Nicosia": "Nicosie", "Granada": "Grenade", "Cordoba": "Cordoue", "Saragossa": "Saragosse", "Zaragoza": "Saragosse", "Dresden": "Dresde", "Mainz": "Mayence", "Aachen": "Aix-la-Chapelle", "Salzburg": "Salzbourg", "Luxor": "Louxor", "Alexandria": "Alexandrie", "Guangzhou": "Canton", "Macau": "Macao", "Yangon": "Rangoun", "Tangier": "Tanger", "Fez": "Fès", "Mumbai": "Bombay"};
function frenchCity(a) {
  const fr = a && FR_CITY[a.city];
  if (fr) { a.cityEn = a.city; a.city = fr; }
  return a;
}
Object.values(AIRPORTS).forEach(frenchCity);

// Codes are IATA (3 letters). A field without one keeps its ICAO code (4 letters, e.g. LFPX).
function addAirports(map) {
  if (!map || typeof map !== 'object') return;
  for (const [code, a] of Object.entries(map)) {
    if (!/^[A-Z0-9]{3,4}$/.test(code) || !a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    AIRPORTS[code] = frenchCity({
      name: String(a.name || code), city: String(a.city || a.name || code), country: String(a.country || ''),
      lat: a.lat, lon: a.lon, tz: a.tz || AIRPORTS[code]?.tz || null,
      ...(Number.isFinite(a.elev) ? { elev: Math.round(a.elev) } : Number.isFinite(AIRPORTS[code]?.elev) ? { elev: AIRPORTS[code].elev } : {})
    });
  }
}

function applyDoc(doc) {
  const list = Array.isArray(doc) ? doc : doc?.flights;
  if (!Array.isArray(list)) throw new StoreError('Le fichier de données a un format inattendu.', -1);
  addAirports(doc.airports);
  flights = list.map(normalizeFlight).filter(Boolean);
  const obj = Array.isArray(doc) ? {} : doc;
  routes = (Array.isArray(obj.routes) ? obj.routes : []).map(r => {
    const x = {
      from: String(r?.from || '').toUpperCase(), to: String(r?.to || '').toUpperCase(),
      count: Math.max(0, Math.round(+r?.count || 0)), distKm: Math.max(0, Math.round(+r?.distKm || 0))
    };
    if (Number.isInteger(r?.ab) && r.ab >= 0 && r.ab <= x.count) { x.ab = r.ab; if (r.abEst) x.abEst = true; }
    const al = String(r?.airline || '').trim();
    const mix = {};
    if (r?.airlineMix && typeof r.airlineMix === 'object') {
      for (const [name, n] of Object.entries(r.airlineMix)) if (String(name).trim() && Number.isInteger(n) && n > 0) mix[String(name).trim()] = n;
    }
    const mixTotal = Object.values(mix).reduce((t, n) => t + n, 0);
    if (al) x.airline = al;
    else if (mixTotal && mixTotal <= x.count) x.airlineMix = mix;
    if ((x.airline || x.airlineMix) && r.airlineEst) x.airlineEst = true;
    if (Array.isArray(r?.known)) {
      let left = x.count;
      const known = r.known.map(k => ({
        airline: String(k?.airline || '').trim(),
        year: Number.isInteger(k?.year) && k.year > 1900 && k.year < 2100 ? k.year : null,
        n: Number.isInteger(k?.n) && k.n > 0 ? k.n : 1
      })).filter(k => (k.airline || k.year) && (left -= k.n) >= 0);
      if (known.length) x.known = known.map(k => ({ ...(k.airline ? { airline: k.airline } : {}), ...(k.year ? { year: k.year } : {}), n: k.n }));
    }
    return x;
  }).filter(r => /^[A-Z0-9]{3,4}$/.test(r.from) && /^[A-Z0-9]{3,4}$/.test(r.to) && r.count > 0);
  airlinesList = (Array.isArray(obj.airlines) ? obj.airlines : []).map(s => String(s || '').trim()).filter(Boolean);
  homes = (Array.isArray(obj.homes) ? obj.homes : []).filter(h => /^\d{4}-\d{2}-\d{2}$/.test(h?.from || '') && /^[A-Z0-9]{3,4}$/.test(h?.airport || ''))
    .map(h => ({ from: h.from, airport: h.airport, ...(h.note ? { note: String(h.note) } : {}) })).sort((a, b) => a.from.localeCompare(b.from));
  memoryTrips = (Array.isArray(obj.memoryTrips) ? obj.memoryTrips : []).map(t => ({
    title: String(t?.title || '').trim(), when: String(t?.when || '').trim(), note: String(t?.note || '').trim(),
    year: Number.isInteger(t?.year) ? t.year : null, sort: /^\d{4}(-\d{2})?$/.test(t?.sort || '') ? t.sort : '',
    legs: (Array.isArray(t?.legs) ? t.legs : []).map(l => ({
      from: String(l?.from || '').toUpperCase(), to: String(l?.to || '').toUpperCase(), airline: String(l?.airline || '').trim(),
      year: Number.isInteger(l?.year) ? l.year : null, month: Number.isInteger(l?.month) && l.month >= 1 && l.month <= 12 ? l.month : null,
      date: /^\d{4}-\d{2}-\d{2}$/.test(l?.date || '') ? l.date : null,   // exact day, when a source gives it
      registration: /^[A-Z0-9-]{2,10}$/.test(String(l?.registration || '').toUpperCase()) ? String(l.registration).toUpperCase() : '',
      aircraftType: String(l?.aircraftType || '').trim().slice(0, 60),
      historic: String(l?.historic || '').trim().slice(0, 200),
      connection: !!l?.connection
    })).filter(l => /^[A-Z0-9]{3,4}$/.test(l.from) && /^[A-Z0-9]{3,4}$/.test(l.to)),
    // Dated flights of the same trip, by id, with their place among the remembered ones
    ...((d => d.length ? { dated: d } : {})((Array.isArray(t?.dated) ? t.dated : [])
      .filter(d => typeof d?.id === 'string' && Number.isInteger(d?.at) && d.at >= 0).map(d => ({ id: d.id, at: d.at }))))
  })).filter(t => t.year && (t.legs.length || t.dated?.length));   // a titled trip can hold only dated flights
  airportAirlines = {};
  const aa = obj.airportAirlines;
  if (aa && typeof aa === 'object') {
    for (const [c, list] of Object.entries(aa)) {
      const names = Array.isArray(list) ? list.map(s => String(s || '').trim()).filter(Boolean) : [];
      if (/^[A-Z0-9]{3,4}$/.test(c) && names.length) airportAirlines[c] = names;
    }
  }
  historyUntil = /^\d{4}-\d{2}-\d{2}$/.test(obj.historyUntil || '') ? obj.historyUntil : '';
  countryStatus = {};
  const cs = obj.countryStatus;
  if (cs && typeof cs === 'object') {
    for (const [cc, st] of Object.entries(cs)) if (/^[A-Z]{2}$/.test(cc) && ['visited', 'stopover', 'land'].includes(st)) countryStatus[cc] = st;
  }
  aircraftPhotos = {};
  const ap = obj.aircraftPhotos;
  if (ap && typeof ap === 'object') {
    for (const [reg, list] of Object.entries(ap)) {
      const paths = (Array.isArray(list) ? list : []).filter(p => typeof p === 'string' && /^photos\/[A-Za-z0-9_.-]+\.jpg$/.test(p));
      if (/^[A-Z0-9-]{2,10}$/.test(reg) && paths.length) aircraftPhotos[reg] = paths;
    }
  }
  milestones = (Array.isArray(obj.milestones) ? obj.milestones : [])
    .filter(m => Number.isInteger(m?.n) && m.n > 0 && typeof m?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.id)).map(m => ({ n: m.n, id: m.id }));
}

// The file content: flights sorted by date, plus every airport they use.
// Airports are saved with the flights so the map, the countries and the
// durations never depend on a download. The history (routes) is kept as it is.
// An airport as the data files keep it: its city in English
const airportDoc = a => ({ name: a.name, city: a.cityEn || a.city, country: a.country, lat: a.lat, lon: a.lon, tz: a.tz || null, ...(Number.isFinite(a.elev) ? { elev: a.elev } : {}) });
function buildDoc() {
  const sorted = [...flights].sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  const airports = {};
  [...new Set([...sorted, ...routes].flatMap(f => [f.from, f.to]).filter(Boolean))].sort().forEach(c => {
    const a = AIRPORTS[c];
    if (a) airports[c] = airportDoc(a);
  });
  const doc = { schema: 1, airports, flights: sorted };
  if (routes.length) {
    doc.routes = routes;
    if (airlinesList.length) doc.airlines = airlinesList;
    if (Object.keys(airportAirlines).length) doc.airportAirlines = airportAirlines;
    if (memoryTrips.length) doc.memoryTrips = memoryTrips.map(t => ({ ...t, legs: t.legs.map(l => {
      const x = { from: l.from, to: l.to, airline: l.airline, year: l.year };
      if (l.month) x.month = l.month;
      if (l.date) x.date = l.date;
      if (l.registration) x.registration = l.registration;
      if (l.aircraftType) x.aircraftType = l.aircraftType;
      if (l.historic) x.historic = l.historic;
      if (l.connection) x.connection = true;
      return x;
    }) }));
    if (historyUntil) doc.historyUntil = historyUntil;
  }
  if (homes.length) doc.homes = homes;
  const cs = Object.keys(countryStatus).sort();
  if (cs.length) doc.countryStatus = Object.fromEntries(cs.map(cc => [cc, countryStatus[cc]]));
  if (Object.keys(aircraftPhotos).length) doc.aircraftPhotos = aircraftPhotos;
  if (milestones.length) doc.milestones = milestones;
  return doc;
}

// Every pair of airports flown, both directions together: { key: { a, b, n, km } }.
// km is the distance of one flight. The history counts when withHistory is true.
// ab / ba: flights from a to b / from b to a; unk: flights whose direction is not known; est: the split is an estimate.
function legMap(list, withHistory) {
  const m = {};
  const add = (a, b, n, km, nab, est) => {   // nab: flights from a to b among the n
    if (!a || !b) return;
    if (a === b) nab = n;   // local flights: they leave and come back
    const k = routeKey(a, b);
    const x = m[k] = m[k] || { key: k, a: k.split('-')[0], b: k.split('-')[1], n: 0, km: 0, flights: 0, ab: 0, ba: 0, unk: 0, est: false, al: {}, years: {} };
    x.n += n;
    if (nab == null) x.unk += n;
    else if (a === x.a) { x.ab += nab; x.ba += n - nab; } else { x.ba += nab; x.ab += n - nab; }
    if (est) x.est = true;
    if (km && !x.km) x.km = km;
  };
  // al: airline -> { n, est, ded } (ded: deduced from the Excel lists; est: and only probable). years: year -> flights (when known)
  const addAl = (x, name, n, est, ded) => { const y = x.al[name] = x.al[name] || { n: 0, est: false, ded: false }; y.n += n; if (est) y.est = true; if (ded) y.ded = true; };
  if (withHistory) routes.forEach(r => {
    add(r.from, r.to, r.count, r.distKm, r.ab ?? null, r.abEst);
    const x = m[routeKey(r.from, r.to)];
    // Remembered flights first; the deduced airline only covers the other flights of the route
    const known = r.known || [];
    known.forEach(k => { if (k.airline) addAl(x, k.airline, k.n, false, false); if (k.year) x.years[k.year] = (x.years[k.year] || 0) + k.n; });
    const rest = r.count - known.filter(k => k.airline).reduce((s, k) => s + k.n, 0);
    if (rest > 0 && r.airline) addAl(x, r.airline, rest, r.airlineEst, true);
    else if (rest === r.count && r.airlineMix) Object.entries(r.airlineMix).forEach(([name, n]) => addAl(x, name, n, r.airlineEst, true));
  });
  list.forEach(f => {
    add(f.from, f.to, 1, f.distKm || getDistance(f.from, f.to), 1);
    const x = m[routeKey(f.from, f.to)];
    if (x) x.flights++;   // detailed flights on this route
    if (x && f.airline) addAl(x, f.airline, 1, false, false);
    if (x && f.date) x.years[f.date.slice(0, 4)] = (x.years[f.date.slice(0, 4)] || 0) + 1;
  });
  return m;
}
const allLegs = () => Object.values(legMap(flights, true));
// Direction of a pair of airports: 'ab' or 'ba' when every flight went the same way, '' otherwise
const legDir = l => l.a === l.b || l.unk ? '' : !l.ba ? 'ab' : !l.ab ? 'ba' : '';
// Flight time (take-off to landing, in minutes) estimated from the distance. Calibrated on Liv's 60 flights timed
// on Flightradar24: cruise at 820 km/h, plus up to 17.5 min for the climb and the descent (less on very short flights).
const estFlightMin = km => km > 0 ? km / 820 * 60 + 17.5 * (1 - Math.exp(-km / 150)) : 0;
const EST_RULE = 'distance ÷ 820 km/h, plus jusqu\'à 17 min 30 pour la montée et la descente (moins sur les vols très courts)';

// Totals of the whole logbook. Hours: the real duration when known, else estimated from the distance (history only).
function logTotals() {
  const legs = allLegs();
  const n = legs.reduce((s, l) => s + l.n, 0);
  const km = routes.reduce((s, r) => s + r.count * r.distKm, 0) + flights.reduce((s, f) => s + (f.distKm || 0), 0);
  const estMin = routes.reduce((s, r) => s + r.count * estFlightMin(r.distKm), 0)
    + flights.reduce((s, f) => s + (f.durationMin || (hasHistory() ? estFlightMin(f.distKm || 0) : 0)), 0);
  const co2 = routes.reduce((s, r) => s + r.count * calcCO2(r.distKm, 'economy'), 0) + flights.reduce((s, f) => s + co2Of(f), 0);
  return { legs, n, km, mins: estMin, co2 };
}

// ═══════════════════════════════════════
//  GITHUB STORE
// ═══════════════════════════════════════
class StoreError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

function ghUrl(path) {
  return `${GH_API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
}
const refQuery = () => `?ref=${encodeURIComponent(cfg.branch)}`;

async function ghFetch(url, opts = {}, raw = false) {
  if (DEMO) return demoFetch(url, opts, raw);
  const headers = {
    'Authorization': `Bearer ${cfg.token}`,
    'Accept': raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (opts.body) headers['Content-Type'] = 'application/json';
  let r;
  try { r = await fetch(url, { cache: 'no-store', ...opts, headers }); }
  catch (e) { throw new StoreError('Pas de connexion à GitHub. Vérifie la connexion internet.', 0); }
  if (r.ok) return r;
  const msg = {
    401: 'La clé d\'accès est refusée ou a expiré.',
    403: 'GitHub refuse l\'accès. La clé doit avoir le droit « Contents : Read and write » sur le dépôt de données.',
    404: 'Dépôt ou fichier introuvable, ou clé sans accès à ce dépôt.',
    409: 'Les données ont changé sur un autre appareil.',
    422: 'Les données ont changé sur un autre appareil.'
  }[r.status] || `GitHub a répondu avec une erreur (${r.status}).`;
  throw new StoreError(msg, r.status);
}

// The demo's GitHub: reads the files of demo/ on the site; a change (PUT, DELETE) stays in this page only
const demoFiles = new Map();   // path -> base64 content, or null once deleted
async function demoFetch(url, opts, raw) {
  const m = url.match(/\/contents\/([^?]*)/), path = m ? decodeURIComponent(m[1]) : '';
  const method = (opts.method || 'GET').toUpperCase();
  const json = o => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const missing = () => new StoreError('Dépôt ou fichier introuvable, ou clé sans accès à ce dépôt.', 404);
  if (!m) return json({});   // the repository itself
  if (method === 'PUT') { demoFiles.set(path, JSON.parse(opts.body).content); return json({ content: { sha: 'demo-' + Date.now(), path } }); }
  if (method === 'DELETE') { demoFiles.set(path, null); return json({}); }
  if (demoFiles.has(path)) {
    const b64 = demoFiles.get(path);
    if (b64 == null) throw missing();
    if (raw) return new Response(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    return json({ content: b64, encoding: 'base64', sha: 'demo', path });
  }
  const r = await fetch('demo/' + path, { cache: 'no-cache' }).catch(() => null);
  if (!r || !r.ok) {
    if (/^(photos|traces|videos|music|recaps)(\/|$)/.test(path) && !/\.[a-z0-9]+$/i.test(path)) return json([]);   // an empty folder
    throw missing();
  }
  if (raw) return r;
  const bytes = new Uint8Array(await r.arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return json({ content: btoa(bin), encoding: 'base64', sha: 'demo', path });
}

// GitHub rejects parallel writes to one branch, so every read of the data
// file and every write goes through this single queue.
let chain = Promise.resolve();
function queue(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
}

// Reads one data file. Returns { doc, sha }, or { doc: null, sha: null } when the file does not exist yet.
async function readDataFile(file) {
  let r;
  try { r = await ghFetch(ghUrl(file) + refQuery()); }
  catch (e) {
    if (e.status !== 404) throw e;
    // No data file yet: check that the repository itself answers
    await ghFetch(`${GH_API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`);
    return { doc: null, sha: null };
  }
  const j = await r.json();
  const text = (j.content && j.encoding === 'base64')
    ? b64ToUtf8(j.content)
    : await (await ghFetch(ghUrl(file) + refQuery(), {}, true)).text();   // files over 1 MB
  try { return { doc: JSON.parse(text), sha: j.sha }; }
  catch (e) { throw new StoreError('Le fichier de données est illisible.', -1); }
}

async function loadRemote() {
  const which = carnet;
  const { doc, sha } = await readDataFile(CARNETS[which].file);
  if (which !== carnet) return;   // the other logbook was opened meanwhile
  if (doc) applyDoc(doc);
  else applyDoc({ flights: [] });
  dataSha = sha;
  writeCache();
  refreshUpcoming();
  refreshSheets();
}

async function putFile(path, b64, message, sha) {
  const body = { message, content: b64, branch: cfg.branch };
  if (sha) body.sha = sha;
  const r = await ghFetch(ghUrl(path), { method: 'PUT', body: JSON.stringify(body) });
  return (await r.json()).content.sha;
}

function persist(message) {
  const which = carnet, body = utf8ToB64(JSON.stringify(buildDoc(), null, 2) + '\n');
  return queue(async () => {
    if (which !== carnet) throw new StoreError('Le carnet a changé pendant l\'enregistrement.', -1);
    dataSha = await putFile(CARNETS[which].file, body, `${CARNETS[which].label} : ${message}`, dataSha);
    writeCache();
  });
}

// Adds a copy of a flight to another traveler's logbook (a flight taken together).
// The seat and the photo stay in this logbook only; companions are swapped.
function copyToOtherCarnet(f, to) {
  const from = carnet;
  const people = (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && norm(p) !== norm(CARNETS[to].inOther));
  if (!people.some(p => norm(p) === norm(CARNETS[from].inOther))) people.unshift(CARNETS[from].inOther);
  // The track file stays with the original flight; the real times and figures are copied
  const copy = { ...f, id: uid(), seat: '', photo: null, coTravelers: namesIn(to, people).join(', '), real: f.real ? { ...f.real, track: null } : null };
  return addToCarnet(to, copy, `ajout du vol ${f.from}-${f.to} du ${formatDate(f.date)} (copié du carnet ${CARNETS[from].of})`);
}
// Writes one more flight in a logbook that is not the open one. A flight already there (same day, same airports) stays as it is
function addToCarnet(to, f, message) {
  return queue(async () => {
    const { doc, sha } = await readDataFile(CARNETS[to].file);
    const d = doc && !Array.isArray(doc) ? doc : { schema: 1, airports: {}, flights: Array.isArray(doc) ? doc : [] };
    d.flights = Array.isArray(d.flights) ? d.flights : [];
    const there = d.flights.find(x => x.date === f.date && x.from === f.from && x.to === f.to);
    if (there) { f.id = there.id; return 'exists'; }   // the caller knows which flight of that logbook it is
    d.flights.push(f);
    d.flights.sort((a, b) => ((a.date || '') + (a.departureTime || '')).localeCompare((b.date || '') + (b.departureTime || '')));
    d.airports = d.airports && typeof d.airports === 'object' ? d.airports : {};
    [f.from, f.to].forEach(c => {
      const a = AIRPORTS[c];
      if (a && !d.airports[c]) d.airports[c] = airportDoc(a);
    });
    await putFile(CARNETS[to].file, utf8ToB64(JSON.stringify(d, null, 2) + '\n'), `${CARNETS[to].label} : ${message}`, sha);
    try { localStorage.removeItem(CARNETS[to].cache); } catch (e) {}
    otherLogs.delete(to); otherLogsAsked.delete(to);
    return 'added';
  });
}

// Applies a change in memory, then saves it. If the save fails the change is undone.
async function commitChange(mutate, message) {
  const before = flights.slice(), beforeCountries = { ...countryStatus }, which = carnet;
  mutate();
  setStatus('busy', 'Enregistrement…');
  try {
    await persist(message);
    setStatus('ok');
    return true;
  } catch (e) {
    if (which !== carnet) { showToast('Non enregistré : le carnet a changé pendant l\'enregistrement.', true); return false; }
    flights = before; countryStatus = beforeCountries;
    if (e.status === 409 || e.status === 422) {
      await reloadData(true);
      showToast('Les données ont changé sur un autre appareil. Elles sont rechargées. Recommence la modification.', true);
    } else {
      setStatus('error', e.message);
      showToast(`Non enregistré. ${e.message}`, true);
    }
    return false;
  }
}

// ─── Photos: one image file per photo ───
const photoCache = new Map();   // path -> URL the browser can show

async function photoURL(path) {
  if (path.startsWith('data:')) return path;
  if (photoCache.has(path)) return photoCache.get(path);
  const r = await ghFetch(ghUrl(path) + refQuery(), {}, true);
  const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'image/jpeg' }));
  photoCache.set(path, url);
  return url;
}
function uploadPhoto(path, dataUrl, message) {
  return queue(async () => {
    await putFile(path, dataUrl.split(',')[1], message);
    photoCache.set(path, dataUrl);
  });
}
// Best effort: a photo file left behind does no harm
function deletePhoto(path, message) {
  if (!path || !/^(photos|traces|videos|music)\//.test(path)) return Promise.resolve();
  return queue(async () => {
    const meta = await (await ghFetch(ghUrl(path) + refQuery())).json();
    await ghFetch(ghUrl(path), { method: 'DELETE', body: JSON.stringify({ message, sha: meta.sha, branch: cfg.branch }) });
    photoCache.delete(path);
  }).catch(() => {});
}

// ─── Local copy and device settings ───
function writeCache() {
  try { localStorage.setItem(CARNETS[carnet].cache, JSON.stringify({ doc: buildDoc(), sha: dataSha, at: Date.now() })); } catch (e) {}
}
function readCache() {
  try { return JSON.parse(localStorage.getItem(CARNETS[carnet].cache) || 'null'); } catch (e) { return null; }
}
function readCfg() {
  if (DEMO) return { owner: 'demo', repo: 'demo', token: 'demo', branch: 'main' };
  try {
    const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
    return (c && c.owner && c.repo && c.token) ? { branch: 'main', ...c } : null;
  } catch (e) { return null; }
}

function setStatus(kind, text) {
  const el = $('sync-status');
  el.className = kind;
  const label = text || { ok: DEMO ? 'Démo, rien n\'est enregistré' : 'Synchronisé', busy: 'En cours…', error: 'Erreur' }[kind] || '';
  el.querySelector('span').textContent = kind === 'error' ? 'Non synchronisé' : label;
  el.title = label;
}
function showBanner(text) { $('banner-text').textContent = text; $('banner').hidden = false; }

async function reloadData(silent) {
  setStatus('busy', 'Chargement…');
  try {
    await queue(loadRemote);
    $('banner').hidden = true;
    setStatus('ok');
    renderAll();
    setTimeout(() => recapFreezeDue(), 1500);
    if (silent !== true) showToast('Données à jour.');
    return true;
  } catch (e) {
    setStatus('error', e.message);
    const c = readCache();
    const when = c?.at ? new Date(c.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : null;
    let text = e.message;
    if (e.status === 401) text += ' Crée une nouvelle clé sur GitHub, puis utilise le menu « Déconnecter cet appareil » pour la saisir.';
    if (when) text += ` Affichage de la copie du ${when}.`;
    showBanner(text);
    return false;
  }
}

// ─── First use on a device ───
// ─── Home page (#landing): for anyone not connected, and from the menu ───
// The header video has 11 plans of 2.2 s (demo/entete): prepare, leave, live, remember. A notification of the
// Grand Cirque goes with each plan. Every other film plays only while it is on screen.
const LP_PLAN = 2.2;
const LP_NOTIFS = [
  ['🗺️', 'Voyage en préparation', 'Lyon → Montréal, en avril', 0], ['🧳', 'Prochain vol', 'LYS → YUL · samedi 06:20', 0],
  ['💼', 'Vol ajouté', 'LYS → LHR · British Airways', 1], ['🛫', 'Décollage', '07:22 · 1 h 45 de vol', 1],
  ['💺', 'À bord', 'Airbus A350 · siège 23A', 1], ['🌍', '5,833 km', 'Paris → Montréal', 1],
  ['👧', 'Premier long-courrier', 'dans le carnet de Léa', 2], ['🇵🇹', 'Nouveau tampon', 'Portugal', 2],
  ['🏅', 'Nouveau rang', 'Voyageur', 2], ['📷', 'Photo ajoutée', 'au voyage de Porto', 3],
  ['🎬', 'Le récap 2026 est prêt', '20 vols · 43,424 km', 3]
];
let lpOn = false, lpRaf = 0, lpPlan = -1, lpObs = [];
const lpCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const lpLoad = v => { if (v && !v.getAttribute('src') && v.dataset.src) v.src = v.dataset.src; return v; };
const lpPlay = v => { if (!v || lpCalm()) return; lpLoad(v); v.play().catch(() => {}); };
function lpNotify(i) {
  const box = $('lp-notifs'), [ic, t, sub, ph] = LP_NOTIFS[i];
  const el = document.createElement('div');
  el.className = 'lp-notif';
  el.innerHTML = `<div class="ic">${ic}</div><div><small>Le Grand Cirque · maintenant</small><b>${esc(t)}</b><span>${esc(sub)}</span></div>`;
  box.appendChild(el);
  const all = [...box.querySelectorAll('.lp-notif:not(.gone)')], keep = matchMedia('(max-width: 900px)').matches ? 2 : 3;
  all.slice(0, -1).forEach(x => x.classList.add('old'));
  all.slice(0, Math.max(0, all.length - keep)).forEach(x => { x.classList.add('gone'); setTimeout(() => x.remove(), 600); });
  document.querySelectorAll('#lp-phases span').forEach((x, k) => x.classList.toggle('on', k === ph));
}
function lpTick() {
  if (!lpOn) return;
  const v = $('lp-hero-video'), i = Math.floor(v.currentTime / LP_PLAN) % LP_NOTIFS.length;
  if (i !== lpPlan && v.currentTime > 0) { lpPlan = i; lpNotify(i); }
  lpRaf = requestAnimationFrame(lpTick);
}
// The plane of "how it works" follows the scroll
function lpScroll() {
  const r = $('lp-route')?.getBoundingClientRect(), pl = document.querySelector('.lp-route-plane');
  if (!r || !pl) return;
  const p = Math.min(1, Math.max(0, (innerHeight * .9 - r.top) / (innerHeight * .9)));
  pl.style.offsetDistance = `${(p * 100).toFixed(1)}%`;
}
function lpCount(el) {
  const to = +el.dataset.count, t0 = performance.now(), d = 1600;
  const step = now => { const p = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - p, 3); el.textContent = fmtInt(Math.round(to * e)); if (p < 1) requestAnimationFrame(step); };
  if (lpCalm()) el.textContent = fmtInt(to); else requestAnimationFrame(step);
}
function lpStart() {
  lpOn = true;
  const hero = $('lp-hero-video');
  if (lpCalm()) { [0, 4, 10].forEach(lpNotify); }
  else { lpPlan = -1; $('lp-notifs').innerHTML = ''; hero.currentTime = 0; hero.play().catch(() => {}); lpRaf = requestAnimationFrame(lpTick); }
  const io = (fn, opts) => { const o = new IntersectionObserver(es => es.forEach(fn), opts); lpObs.push(o); return o; };
  // Appear when they come into view
  const rv = io(e => { if (e.isIntersecting) { e.target.classList.add('in'); rv.unobserve(e.target); e.target.querySelectorAll?.('[data-count]').forEach(lpCount); } }, { threshold: .18 });
  document.querySelectorAll('#landing .lp-rv').forEach(x => { x.classList.remove('in'); rv.observe(x); });
  // Films in the page: play while visible
  const vid = io(e => { const v = e.target; if (e.isIntersecting) lpPlay(v); else v.pause(); }, { threshold: .25 });
  document.querySelectorAll('#landing .lp-inline video, #landing .lp-recap-phone video, #landing .lp-final-video').forEach(v => vid.observe(v));
  // The screen that stays in place: the step in the middle of the window chooses its film
  const stage = $('lp-browser').parentElement;
  const show = name => {
    const inPhone = !!$('lp-handset').querySelector(`[data-name="${name}"]`);
    $('lp-browser').classList.toggle('off', inPhone); $('lp-handset').classList.toggle('off', !inPhone);
    stage.querySelectorAll('video').forEach(v => { const on = v.dataset.name === name; v.classList.toggle('on', on); if (on) lpPlay(v); else v.pause(); });
  };
  const steps = io(e => { if (e.isIntersecting && getComputedStyle(stage).display !== 'none') {
    document.querySelectorAll('#landing .lp-step').forEach(x => x.classList.toggle('on', x === e.target)); show(e.target.dataset.shot); } }, { rootMargin: '-45% 0px -45% 0px' });
  document.querySelectorAll('#landing .lp-step').forEach(x => steps.observe(x));
  lpLoad(stage.querySelector('[data-name="carte"]'));
  window.addEventListener('scroll', lpScroll, { passive: true }); lpScroll();
}
function lpStop() {
  lpOn = false; cancelAnimationFrame(lpRaf);
  lpObs.forEach(o => o.disconnect()); lpObs = [];
  window.removeEventListener('scroll', lpScroll);
  document.querySelectorAll('#landing video').forEach(v => v.pause());
}
function showLanding() {
  const was = !$('landing').hidden;
  document.body.classList.add('lp-on');
  $('landing').hidden = false;
  document.querySelectorAll('[data-lp-connect]').forEach(b => { b.textContent = cfg ? 'Ouvrir mes carnets' : 'Se connecter'; });
  document.title = 'Le Grand Cirque · carnet de vol';
  window.scrollTo(0, 0);
  if (!was) lpStart();
}
function hideLanding() {
  if ($('landing').hidden) return;
  lpStop();
  document.body.classList.remove('lp-on');
  $('landing').hidden = true;
}
// "Se connecter" (no key yet: the connection screen) or "Ouvrir mes carnets" (already connected)
function lpConnect(e) {
  e?.preventDefault();
  if (cfg) { showApp(); updateCarnetUI(); showView('passport'); }
  else showSetup();
  window.scrollTo(0, 0);
}

function showSetup(message) {
  hideLanding();
  $('app').hidden = true; $('header-actions').hidden = true; $('banner').hidden = true; $('nav').hidden = true; $('who').hidden = true;
  $('setup').hidden = false;
  $('setup-error').textContent = message || '';
  if (!$('cfg-repo').value) {
    const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
    if (m) $('cfg-repo').value = `${m[1]}/carnet-de-vol-data`;
  }
}
function showApp() {
  hideLanding();
  $('setup').hidden = true; $('app').hidden = false; $('header-actions').hidden = false; $('nav').hidden = false; $('who').hidden = travelerIds().length < 2;
}

async function connect(e) {
  e.preventDefault();
  const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec($('cfg-repo').value.trim());
  const token = $('cfg-token').value.trim();
  if (!m) { $('setup-error').textContent = 'Écris le dépôt sous la forme compte/nom-du-depot.'; return; }
  if (!token) return;
  const btn = $('cfg-submit');
  btn.disabled = true; btn.textContent = 'Connexion…';
  $('setup-error').textContent = '';
  cfg = { owner: m[1], repo: m[2], branch: 'main', token };
  try {
    if (!(await loadTravelers())) {
      // A new, empty data repository: keep the key, then ask who travels
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
      $('cfg-token').value = '';
      firstLaunch();
      return;
    }
    renderWho(); pickCarnet();
    await queue(loadRemote);
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    $('cfg-token').value = '';
    showApp(); setStatus('ok'); renderAll();
    showToast('Appareil connecté.');
    if (!storedCarnet() && travelerIds().length > 1) openWhoModal();
  } catch (err) {
    cfg = null;
    $('setup-error').textContent = err.message || 'Connexion impossible.';
  } finally {
    btn.disabled = false; btn.textContent = 'Connecter';
  }
}

function disconnect() {
  if (!confirm('Supprimer la clé d\'accès et la copie locale de cet appareil ?\n\nLes vols restent enregistrés sur GitHub.')) return;
  try {
    localStorage.removeItem(CFG_KEY); localStorage.removeItem(CARNET_KEY);
    Object.values(CARNETS).forEach(c => localStorage.removeItem(c.cache)); localStorage.removeItem(TRAVELERS_KEY); localStorage.removeItem(UP_CACHE); localStorage.removeItem(SHEET_CACHE);
  } catch (e) {}
  upcoming = []; sheets = null; searches = null; clearTimeout(searchTimer);
  cfg = null; flights = []; routes = []; dataSha = null;
  photoCache.forEach(u => { if (u.startsWith('blob:')) URL.revokeObjectURL(u); });
  photoCache.clear();
  showLanding();
}

// ─── Which logbook: Liv or Arnaud. Each device remembers the last one; #liv or #arnaud in the address wins. ───
function storedCarnet() {
  try { const v = localStorage.getItem(CARNET_KEY); return CARNETS[v] ? v : null; } catch (e) { return null; }
}
function hashCarnet() { return hashRoute().carnet; }
// The switcher at the top and the first "which logbook" question, from the travelers' list (hidden for one traveler)
function renderWho() {
  const ids = travelerIds();
  $('who').innerHTML = ids.map(id => `<button type="button" data-carnet="${esc(id)}">${esc(CARNETS[id].label)}</button>`).join('');
  document.querySelector('#who-modal .who-cards').innerHTML = ids.map(id => `<button type="button" class="who-card" data-carnet="${esc(id)}"><span class="who-initial">${esc(CARNETS[id].label.slice(0, 1).toUpperCase())}</span><b>${esc(CARNETS[id].label)}</b><span>Carnet ${esc(CARNETS[id].of)}</span></button>`).join('');
  $('who').classList.toggle('who-many', ids.length > 2);
}
function updateCarnetUI() {
  document.querySelectorAll('[data-carnet]').forEach(b => {
    const on = b.dataset.carnet === carnet;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const tab = document.querySelector('.nav-tab[data-view="flights"]');
  tab.querySelector('.lg').textContent = 'Mes vols';
  tab.querySelector('.sh').textContent = 'Vols';
  // With the trip sheets, the Journal becomes "Voyages"
  const name = sheets ? 'Voyages' : 'Journal';
  document.querySelector('.nav-tab[data-view="journal"]').textContent = name;
  document.querySelector('#view-journal .fl-title').textContent = name;
  document.title = `Le Grand Cirque · ${CARNETS[carnet].label}`;
}
function openWhoModal() { $('who-modal').classList.add('open'); }

async function switchCarnet(name, push = true) {
  if (!CARNETS[name]) return;
  closeModal('who-modal');
  try { localStorage.setItem(CARNET_KEY, name); } catch (e) {}
  if (name === carnet) { updateCarnetUI(); setRoute(false); return; }
  carnet = name;
  setRoute(push);
  flights = []; routes = []; airlinesList = []; airportAirlines = {}; memoryTrips = []; homes = []; historyUntil = ''; countryStatus = {}; aircraftPhotos = {}; milestones = []; dataSha = null;
  mapYear = ''; journalYear = ''; fittedFor = '';
  closeMapPanel();
  $('search-input').value = ''; $('filter-year').value = ''; $('filter-class').value = '';
  const cached = readCache();
  if (cached?.doc) { try { applyDoc(cached.doc); dataSha = cached.sha || null; } catch (e) {} }
  renderAll();
  window.scrollTo(0, 0);
  await reloadData(true);
}

// ─── The travelers' form: at the first launch (empty data repository), and from the menu (add or rename) ───
let tvFirst = false, tvKnown = 0;
const TV_MAX = 12;
function tvRowHTML(t = {}) {
  return `<div class="tv-row" data-id="${esc(t.id || '')}">
    <div class="form-group"><input type="text" class="tv-name" placeholder="Prénom" maxlength="30" autocomplete="off" value="${esc(t.name || '')}"></div>
    <div class="form-group"><select class="tv-gender" aria-label="Accord des mots (il ou elle)"><option value="m"${t.gender === 'f' ? '' : ' selected'}>Il</option><option value="f"${t.gender === 'f' ? ' selected' : ''}>Elle</option></select></div>
    <div class="form-group tv-aka"><input type="text" class="tv-aka-in" placeholder="Nom dans les carnets des autres, ex. Papa (facultatif)" maxlength="30" autocomplete="off" value="${esc(t.aka && t.aka !== t.name ? t.aka : '')}"></div>
  </div>`;
}
const tvRead = () => [...document.querySelectorAll('#tv-rows .tv-row')].map(r => ({ id: r.dataset.id, name: r.querySelector('.tv-name').value.trim(), gender: r.querySelector('.tv-gender').value, aka: r.querySelector('.tv-aka-in').value.trim() }));
function tvRender(rows) { $('tv-rows').innerHTML = rows.map(tvRowHTML).join(''); $('tv-n').textContent = rows.length; }
function tvCount(d) {
  const rows = tvRead();
  if (d > 0 && rows.length < TV_MAX) rows.push({});
  if (d < 0 && rows.length > Math.max(1, tvKnown)) rows.pop();
  tvRender(rows);
  if (d > 0) [...document.querySelectorAll('#tv-rows .tv-name')].pop()?.focus();
}
function openTravelers(first) {
  tvFirst = first;
  const known = first ? [] : (travelersDoc?.travelers || []).filter(t => CARNETS[t.id]);
  tvKnown = known.length;
  $('tv-title').textContent = first ? 'Qui voyage ?' : 'Voyageurs';
  $('tv-intro').textContent = first
    ? 'Combien de personnes auront un carnet ? Donne le prénom de chacune : chacun aura son carnet, son passeport et son récap. « Il » ou « elle » sert à accorder les mots (Voyageur, Voyageuse). Tu pourras en ajouter plus tard, dans le menu ☰.'
    : 'Change un prénom, ou ajoute un voyageur. Le site n\'efface jamais un carnet : pour retirer quelqu\'un, il faut modifier config.json dans le dépôt de données.';
  $('tv-count').hidden = !first; $('tv-add').hidden = first; $('tv-close').hidden = first;
  $('tv-error').textContent = '';
  tvRender(first ? [{}] : known);
  $('travelers-modal').classList.add('open');
  if (first) document.querySelector('#tv-rows .tv-name')?.focus();
}
// A short key from a first name (Léa -> lea), not taken yet
function tvId(name, taken) {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'voyageur';
  let id = base, k = 2;
  while (taken.has(id) || ['accueil', 'config', 'album'].includes(id)) id = `${base}-${k++}`;
  taken.add(id);
  return id;
}
async function tvSave() {
  const rows = tvRead().filter(r => r.name || r.id);
  if (!rows.length || rows.some(r => !r.name)) { $('tv-error').textContent = 'Il manque un prénom.'; return; }
  const btn = $('tv-save');
  btn.disabled = true; btn.textContent = 'Enregistrement…';
  $('tv-error').textContent = '';
  try {
    const { doc, sha } = await queue(() => readDataFile('config.json'));
    const old = Array.isArray(doc?.travelers) ? doc.travelers : [];
    const taken = new Set(old.map(t => t.id)), files = new Set(old.map(t => t.file));
    const list = [];
    for (const r of rows) {
      const was = old.find(t => t.id === r.id);
      const aka = r.aka && r.aka !== r.name ? r.aka : undefined;
      if (was) { list.push({ ...was, name: r.name, gender: r.gender, ...(aka ? { aka } : { aka: undefined }) }); continue; }
      // A new traveler: a key, and an empty logbook file (never one that already exists)
      let id = tvId(r.name, taken), file = `${id}.json`;
      while (files.has(file) || (await queue(() => readDataFile(file))).doc) { id = tvId(r.name, taken); file = `${id}.json`; }
      files.add(file);
      await queue(() => putFile(file, utf8ToB64(JSON.stringify({ schema: 1, airports: {}, flights: [] }, null, 2) + '\n'), `Nouveau carnet : ${r.name}`));
      list.push({ id, name: r.name, file, gender: r.gender, ...(aka ? { aka } : {}) });
    }
    // Travelers left out of the form (none today) keep their place
    old.filter(t => !list.some(x => x.id === t.id)).forEach(t => list.push(t));
    const next = { ...(doc || {}), schema: 1, travelers: JSON.parse(JSON.stringify(list)) };
    await queue(() => putFile('config.json', utf8ToB64(JSON.stringify(next, null, 2) + '\n'), old.length ? 'Voyageurs modifiés' : 'Voyageurs du carnet de vol', sha));
    setTravelers(next);
    try { localStorage.setItem(TRAVELERS_KEY, JSON.stringify(next)); } catch (e) {}
    const first = tvFirst;
    tvFirst = false; closeModal('travelers-modal');
    renderWho();
    if (first) {
      pickCarnet();
      await queue(loadRemote);
      showApp(); setStatus('ok'); showView('passport'); renderAll();
      showToast(list.length > 1 ? `✅ ${list.length} carnets créés. Ajoute ton premier vol !` : '✅ Carnet créé. Ajoute ton premier vol !');
    } else {
      showApp(); updateCarnetUI(); renderAll();
      showToast('✅ Voyageurs enregistrés.');
    }
  } catch (e) {
    $('tv-error').textContent = `Non enregistré. ${e.message || ''}`;
  } finally {
    btn.disabled = false; btn.textContent = 'Enregistrer';
  }
}
// The first launch: the connection works but the data repository has no travelers yet
function firstLaunch() {
  hideLanding();
  $('setup').hidden = true; $('app').hidden = true; $('banner').hidden = true; $('nav').hidden = true; $('who').hidden = true; $('header-actions').hidden = true;
  openTravelers(true);
}

// ─── Menu ───
function toggleMenu(e) { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; }
function menuDo(fn) { $('menu').hidden = true; fn(); }
function pickImport() { $('import-file').click(); }

// ═══════════════════════════════════════
//  VIEWS
// ═══════════════════════════════════════
let charts = [];

function showView(name, push = true) {
  // A new tab starts at the top of the page, not at the scroll position of the previous tab
  if (!$('view-' + name)?.classList.contains('active')) window.scrollTo(0, 0);
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  // On a phone the tab bar scrolls sideways: bring the active tab into view
  const tabEl = document.querySelector(`.nav-tab[data-view="${name}"]`), nav = tabEl?.parentElement;
  if (tabEl) {
    tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!tabEl.nextElementSibling) nav.scrollLeft = nav.scrollWidth;      // the last tab: all the way, so no fade covers it
    if (!tabEl.previousElementSibling) nav.scrollLeft = 0;
  }
  if (name !== 'map') closeMapPanel();   // the map panel belongs to the map: leaving the tab closes it
  setRoute(push);
  renderAll();
  setTimeout(updateNavFade, 300);
}

// ─── Address and Back button ───
// The address names the logbook and the tab (#arnaud/insolite): a reload stays there. Each tab is one entry of the
// browser history, so Back returns to the previous tab. An open window (flight sheet, list, map panel) adds one
// more entry: Back closes it first.
const VIEW_SLUG = { passport: 'passeport', journal: 'journal', map: 'carte', flights: 'vols', analytics: 'stats', fun: 'insolite', achievements: 'succes' };
const SLUG_VIEW = Object.fromEntries(Object.entries(VIEW_SLUG).map(([v, sl]) => [sl, v]));
function hashRoute() {
  const [c, v] = decodeURIComponent(location.hash.slice(1)).toLowerCase().split('/');
  return { carnet: CARNETS[c] ? c : null, view: SLUG_VIEW[v] || null };
}
const currentView = () => (document.querySelector('.view.active')?.id || 'view-passport').slice(5);
function setRoute(push) {
  const h = `#${carnet}/${VIEW_SLUG[currentView()]}`;
  if (location.hash === h && !history.state?.layer) return;
  const url = location.pathname + location.search + h;
  try {
    // From an open window (a list row that opens a tab): the window's entry becomes the tab, so Back skips it
    if (push && !history.state?.layer) history.pushState({ view: 1 }, '', url);
    else history.replaceState({ view: 1 }, '', url);
  } catch (e) {}
}
// Windows that Back closes: the modals (not the first "who are you" question) and the map panel
const openLayers = () => [...document.querySelectorAll('.modal-overlay.open')].filter(m => m.id !== 'who-modal');
const layerOpen = () => openLayers().length > 0 || !$('map-panel').hidden;
let layerBack = false;   // a history.back() of our own, after a window closed by its button
function syncLayer() {
  const open = layerOpen();
  try {
    if (open && !history.state?.layer) history.pushState({ layer: 1 }, '', location.href);
    else if (!open && history.state?.layer) { layerBack = true; history.back(); }
  } catch (e) {}
}
// Watched after the change: a window closed and another opened in the same click count as one window
const layerWatch = new MutationObserver(syncLayer);
[...document.querySelectorAll('.modal-overlay'), $('map-panel')].forEach(el => layerWatch.observe(el, { attributes: true, attributeFilter: ['class', 'hidden'] }));
function applyRoute() {
  if (location.hash === '#accueil') { showLanding(); return; }
  if (!cfg) return;
  if (!$('landing').hidden) { showApp(); updateCarnetUI(); }
  const r = hashRoute();
  if (r.carnet && r.carnet !== carnet) switchCarnet(r.carnet, false);
  const v = r.view || 'passport';
  if (v !== currentView()) showView(v, false);
}
window.addEventListener('popstate', () => {
  if (layerBack) {
    layerBack = false;
    if (layerOpen() && !history.state?.layer) syncLayer();   // a new window opened meanwhile
    return;
  }
  if (history.state?.layer && !layerOpen()) { try { history.replaceState({ view: 1 }, '', location.href); } catch (e) {} }
  if (layerOpen() && !history.state?.layer) {
    openLayers().forEach(m => closeModal(m.id));
    closeMapPanel();
  }
  applyRoute();
});
// A fade on the side of the tab bar where more tabs are hidden
function scrollFade(el) {
  if (!el) return;
  el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  el.classList.toggle('more-left', el.scrollLeft > 2);
}
// A row of pills that scrolls (phone): show the selected one, then the fades
function pillsInView(row) {
  if (!row) return;
  requestAnimationFrame(() => {
    const on = row.querySelector('.pill.on');
    if (on && row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - row.offsetLeft - 16;
    scrollFade(row);
  });
}
function updateNavFade() { [document.querySelector('nav'), ...document.querySelectorAll('.pills')].forEach(scrollFade); }
// 'scroll' does not bubble: listened to on the way down, for the tab bar and every row of pills
document.addEventListener('scroll', e => { if (e.target.matches?.('nav, .pills')) scrollFade(e.target); }, { capture: true, passive: true });
window.addEventListener('resize', updateNavFade);
setTimeout(updateNavFade, 0);
function renderAll() {
  updateCarnetUI();
  if ($('app').hidden) return;
  renderUpcoming();
  const active = document.querySelector('.view.active')?.id;
  if (active === 'view-passport') renderPassport();
  else if (active === 'view-map') renderMap();
  else if (active === 'view-flights') renderFlightsTable();
  else if (active === 'view-journal') renderJournal();
  else if (active === 'view-analytics') renderAnalytics();
  else if (active === 'view-fun') renderFun();
  else if (active === 'view-achievements') renderAchievements();
}
const city = code => AIRPORTS[code]?.city || code || '';

// ═══════════════════════════════════════
//  PASSPORT
// ═══════════════════════════════════════
// Country status. Countries reached by plane get an automatic status:
// "visited" when at least one stay was there, "stopover" when every visit
// was a connection left the same day. countryStatus (saved in the data file)
// can override it, and adds countries visited without flying ("land").
const STATUS_LABEL = { visited: 'visité en avion', land: 'visité sans avion', stopover: 'escale seulement' };

function countryInfo() {
  const trips = buildTrips();
  const auto = {};   // cc -> { stay: bool, first, trips:Set, n }
  const touch = (cc, date, tripIdx, isStay, n = 1) => {
    if (!cc) return;
    const c = auto[cc] = auto[cc] || { stay: false, first: date, trips: new Set(), n: 0 };
    if (date < c.first) c.first = date;
    c.n += n;
    if (isStay) { c.stay = true; if (tripIdx >= 0) c.trips.add(tripIdx); }
  };
  const home = homeAirport();
  if (home && AIRPORTS[home]) touch(AIRPORTS[home].country, hasHistory() ? '' : flights.reduce((m, f) => f.date < m ? f.date : m, '9999'), -1, true, 0);
  // A logbook with a history counts the flights that leave or reach each country: a flight inside one country counts once.
  const hist = hasHistory();
  const countries = f => [...new Set([f.from, f.to].map(c => AIRPORTS[c]?.country).filter(Boolean))];
  // The history has no dates: every country it reaches counts as visited ('' = before the detailed flights)
  routes.forEach(r => countries(r).forEach(cc => touch(cc, '', -1, true, r.count)));
  if (hist) flights.forEach(f => countries(f).forEach(cc => touch(cc, f.date, -1, false)));
  trips.forEach((t, ti) => t.flights.forEach((f, i) => {
    const next = t.flights[i + 1];
    const transit = isConnection(f, next);
    touch(AIRPORTS[f.to]?.country, arrivalDay(f), ti, !transit, hist ? 0 : 1);
    if (i === 0 && f.from !== home) touch(AIRPORTS[f.from]?.country, f.date, ti, true, hist ? 0 : 1);
  }));
  // Dated flights kept in a titled trip of the Journal are not in the automatic trips: their countries count here.
  // A connection is not a stay. Their remembered flights are already in the history (routes).
  memoryJournalTrips().filter(t => t.flights.some(f => !f.memory)).forEach(t => {
    const items = t.flights, conn = connectionsOf(items);
    items.forEach((f, i) => {
      if (f.memory) return;
      touch(AIRPORTS[f.to]?.country, arrivalDay(f), -1, !conn[i], hist ? 0 : 1);
      if (i === 0 && f.from !== home) touch(AIRPORTS[f.from]?.country, f.date, -1, true, hist ? 0 : 1);
    });
  });
  const visited = [], stopover = [];
  for (const [cc, c] of Object.entries(auto)) {
    const autoStatus = c.stay ? 'visited' : 'stopover';
    const status = countryStatus[cc] === 'stopover' || countryStatus[cc] === 'visited' ? countryStatus[cc] : autoStatus;
    const row = { cc, first: c.first, trips: c.trips.size, n: c.n, status, auto: autoStatus, overridden: status !== autoStatus };
    (status === 'stopover' ? stopover : visited).push(row);
  }
  for (const [cc, st] of Object.entries(countryStatus)) {
    if (st === 'land' && !auto[cc]) visited.push({ cc, first: '', trips: 0, n: 0, status: 'land', auto: null, overridden: true });
  }
  // Order: history (most flights first), then by first visit; countries without flights last
  const sortKey = r => r.status === 'land' ? 'z' : r.first ? 'b' + r.first : 'a';
  const order = (a, b) => sortKey(a).localeCompare(sortKey(b)) || (b.n - a.n) || a.cc.localeCompare(b.cc);
  visited.sort(order);
  stopover.sort(order);
  return { visited, stopover, trips };
}

function homeAirport() {
  const counts = {};
  allLegs().forEach(l => [l.a, l.b].forEach(c => { counts[c] = (counts[c] || 0) + l.n; }));
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}
// Passages per airport (departures and arrivals together), history included
function airportPassages() {
  const counts = {};
  allLegs().forEach(l => {
    counts[l.a] = (counts[l.a] || 0) + l.n;
    if (l.b !== l.a) counts[l.b] = (counts[l.b] || 0) + l.n;
  });
  return counts;
}

const STAMP_COLORS = ['#B23A2E', '#1E7864', '#2E6DAE', '#7A4FB0', '#B5651D', '#A33A6B', '#3E7D2A', '#9A6A12', '#2B6E8F', '#8C2A37'];
function stampHTML(row, i) {
  const cls = row.status === 'land' ? 'land' : row.status === 'stopover' ? 'stop' : '';
  const color = row.status === 'stopover' ? '' : `color:${STAMP_COLORS[i % STAMP_COLORS.length]};`;
  const rot = ((row.cc.charCodeAt(0) * 7 + row.cc.charCodeAt(1) * 3) % 15) - 7;
  const sub = row.status === 'land' ? 'sans avion'
    : row.status === 'stopover' ? 'escale'
    : row.first ? `${row.first.slice(0, 4)}${row.trips > 1 ? ' · ' + row.trips + '×' : ''}`
    : plural(row.n, 'vol', 'vols');
  return `<button type="button" class="stamp ${cls}" style="${color}transform:rotate(${rot}deg)" data-country="${esc(row.cc)}" title="${esc(countryName(row.cc))} : ${esc(STATUS_LABEL[row.status])}. Cliquer pour changer.">
    <span class="flag">${countryFlag(row.cc)}</span><span class="cn">${esc(countryName(row.cc))}</span><span class="yr">${esc(sub)}</span></button>`;
}

// Small world map for the passport cover, drawn once from world.js (simplified for its size)
let miniWorld = null;   // [{ cc, d }] SVG paths, equirectangular, 2 units per degree
const MINI = { x0: -180, x1: 192, y0: 84, y1: -57, k: 2 };
function miniWorldPaths() {
  if (miniWorld || typeof WORLD === 'undefined') return miniWorld || [];
  const X = lon => ((lon - MINI.x0) * MINI.k).toFixed(1), Y = lat => ((MINI.y0 - lat) * MINI.k).toFixed(1);
  miniWorld = WORLD.countries.map(c => {
    let d = '';
    let biggest = null;   // largest ring of the country, kept even when simplification removes everything
    c.r.forEach(r => {
      let x = 0, y = 0, lx = null, ly = null, ring = '', n = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
      for (let i = 0; i < r.length; i += 2) {
        x += r[i]; y += r[i + 1];
        const lon = x / 100, lat = y / 100;
        minX = Math.min(minX, lon); maxX = Math.max(maxX, lon); minY = Math.min(minY, lat); maxY = Math.max(maxY, lat);
        // keep a point only when it moved at least 0.7 degree: plenty for a 360 px wide map
        if (lx === null || Math.abs(lon - lx) + Math.abs(lat - ly) >= 0.7) { ring += (n ? 'L' : 'M') + X(lon) + ' ' + Y(lat); lx = lon; ly = lat; n++; }
      }
      if (n >= 3) d += ring + 'Z';
      const size = (maxX - minX) + (maxY - minY);
      if (!biggest || size > biggest.size) biggest = { size, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
    });
    // A country too small to survive (Singapore, Malta…) becomes a small diamond so it can still be coloured
    if (!d && biggest) {
      const r = 0.9;
      d = `M${X(biggest.cx)} ${Y(biggest.cy + r)}L${X(biggest.cx + r)} ${Y(biggest.cy)}L${X(biggest.cx)} ${Y(biggest.cy - r)}L${X(biggest.cx - r)} ${Y(biggest.cy)}Z`;
    }
    return { cc: c.c || '', d };
  }).filter(p => p.d);
  return miniWorld;
}
function miniWorldSVG(info) {
  const st = {};
  info.visited.forEach(r => { st[r.cc] = 'v'; });
  info.stopover.forEach(r => { st[r.cc] = 's'; });
  const w = (MINI.x1 - MINI.x0) * MINI.k, h = (MINI.y0 - MINI.y1) * MINI.k;
  const dots = usedAirportsAll().map(c => `<circle cx="${((AIRPORTS[c].lon - MINI.x0) * MINI.k).toFixed(1)}" cy="${((MINI.y0 - AIRPORTS[c].lat) * MINI.k).toFixed(1)}" r="2.6"/>`).join('');
  return `<svg class="mini-world" viewBox="0 0 ${w} ${h}" role="img" aria-label="Carte des pays visités">
    ${miniWorldPaths().map(p => `<path class="${st[p.cc] === 'v' ? 'v' : st[p.cc] === 's' ? 's' : ''}" d="${p.d}"/>`).join('')}
    <g class="dots">${dots}</g></svg>`;
}
function usedAirportsAll() { return [...new Set([...flights, ...routes].flatMap(f => [f.from, f.to]))].filter(c => AIRPORTS[c]); }

// Departure board: each value written in split-flap tiles
function flapTiles(text) {
  return `<span class="tiles">${[...String(text).toUpperCase()].map(ch => ch === ' ' ? '<i class="gap"></i>' : `<i>${esc(ch)}</i>`).join('')}</span>`;
}
function shortType(t) { return String(t || '').replace(/^(Boeing|Airbus|Embraer|Bombardier|De Havilland|ATR)\s+/i, '').trim(); }

function renderPassport() {
  const el = $('passport');
  if (!flights.length && !hasHistory()) {
    el.innerHTML = '<div class="empty-state"><div class="emoji">🛂</div><p>Le passeport se remplit avec les vols.</p><button class="btn btn-primary" onclick="openModal()">+ Ajouter le premier vol</button></div>';
    return;
  }
  const H = hasHistory();
  const info = countryInfo();
  const T = logTotals();
  const km = T.km;
  const mins = H ? T.mins : flights.reduce((s, f) => s + (f.durationMin || 0), 0);
  const airports = usedAirportsAll().length;
  const first = flights.reduce((m, f) => f.date < m ? f.date : m, '9999');
  const last = flights.reduce((m, f) => f.date > m ? f.date : m, '0000');
  const hours = Math.floor(mins / 60);
  const nCountries = info.visited.length;
  const totalCO2 = T.co2;
  const home = homeAirport();
  const label = CARNETS[carnet].label;
  if (H) { renderPassportHistory(el, { info, T, hours, airports, nCountries, home, first, last, label }); return; }
  const longest = [...flights].filter(f => f.durationMin > 0).sort((a, b) => b.durationMin - a.durationMin)[0];
  const count = key => { const o = {}; flights.forEach(f => { if (f[key]) o[f[key]] = (o[f[key]] || 0) + 1; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
  const types = count('aircraftType'), airlines = count('airline');
  const tiedAirline = airlines[1] && airlines[1][1] === airlines[0][1] ? airlines[1][0] : '';
  const seats = { window: 0, middle: 0, aisle: 0 };
  flights.forEach(f => { const p = seatPosition(f)?.pos; if (p) seats[p]++; });
  const seatTotal = seats.window + seats.middle + seats.aisle;
  const [favPos, favN] = Object.entries(seats).sort((a, b) => b[1] - a[1])[0];
  const POS = { window: 'Hublot', middle: 'Milieu', aisle: 'Couloir' };
  const pad = s => (s + '<'.repeat(44)).slice(0, 44);
  const flags = info.visited.map(r => countryFlag(r.cc)).join(' ');

  const row = (label, value, sub, onclick) => `<button type="button" class="board-row" onclick="${onclick}">
      <span class="board-label">${label}</span>${flapTiles(value)}<span class="board-sub">${sub}</span></button>`;

  el.innerHTML = `${recapBanner()}
    <div class="cover">
      <div class="cover-top">
        <div><div class="cover-kicker">Carnet de vol ${esc(CARNETS[carnet].of)} · ${esc(home || '')}</div><h1>Passeport<br>de voyage</h1></div>
        ${rankEmblemButton()}
      </div>
      <div class="cover-map">${miniWorldSVG(info)}</div>
      <div class="cover-flags" title="Pays visités">${flags}</div>
      <div class="kpis">
        <button class="kpi" onclick="showView('flights')"><b>${flights.length}</b><span>vols</span></button>
        <button class="kpi" onclick="showDistancePopup()"><b>${fmtInt(km)}</b><span>km · ${(km / 40075).toFixed(1)}× la Terre</span></button>
        <button class="kpi" onclick="showDurationPopup()"><b>${hours} h</b><span>dans les airs</span></button>
        <button class="kpi" onclick="document.getElementById('stamps').scrollIntoView({behavior:'smooth',block:'start'})"><b>${nCountries}</b><span>pays visités</span></button>
        <button class="kpi" onclick="showAirportsPopup()"><b>${airports}</b><span>aéroports</span></button>
        <button class="kpi" onclick="showView('journal')"><b>${info.trips.length}</b><span>voyages</span></button>
      </div>
      <div class="cover-fields">
        <div><span>Premier vol</span><b>${formatDate(first)}</b></div>
        <div><span>Dernier vol</span><b>${formatDate(last)}</b></div>
        <div><span>Aéroport d'attache</span><b>${esc(home || '–')} · ${esc(city(home))}</b></div>
      </div>
      <div class="mrz" aria-hidden="true">${esc(pad(`P<NOR<<${label.toUpperCase()}<<CARNET<DE<VOL`))}<br>${esc(pad(`${flights.length}FLT<${Math.round(km)}KM<${nCountries}PAYS<${first.slice(0, 4)}`))}</div>
    </div>

    <h2 class="sec-title" id="stamps">Tampons</h2>
    <div class="legend">
      <span><i class="dot"></i>visité en avion</span>
      <span><i class="dot d"></i>visité sans avion</span>
      <span><i class="dot g"></i>escale seulement</span>
      <span class="muted">Un clic sur un tampon change son statut.</span>
    </div>
    <div class="stamps" id="stamps-visited">
      ${info.visited.map(stampHTML).join('')}
      <button type="button" class="stamp add" onclick="openAddCountry()" title="Ajouter un pays visité sans avion"><span class="flag">+</span><span class="cn">Ajouter un pays</span><span class="yr">sans avion</span></button>
    </div>
    ${info.stopover.length ? `<h2 class="sec-title" style="font-size:19px;margin-top:26px">Seulement en escale</h2>
    <div class="stamps" id="stamps-stopover">${info.stopover.map(stampHTML).join('')}</div>` : ''}

    <h2 class="sec-title">Tableau des records</h2>
    <div class="board">
      <div class="board-head"><span>Records</span><span>Valeur</span><span>Détail</span></div>
      ${row('Heures en vol', hours, `soit ${(mins / 60 / 24).toFixed(1)} jours`, 'showDurationPopup()')}
      ${longest ? row('Vol le plus long', `${longest.from}-${longest.to}`, `${fmtDur(longest.durationMin)} · ${fmtInt(longest.distKm)} km · ${formatDate(longest.date)}`, `openFlightDetail('${longest.id}')`) : ''}
      ${row('Tours de la Terre', (km / 40075).toFixed(1) + 'X', `${fmtInt(km)} km parcourus`, 'showDistancePopup()')}
      ${types.length ? row('Avion favori', shortType(types[0][0]).slice(0, 10), `${esc(types[0][0])} · ${plural(types[0][1], 'vol', 'vols')}`, "showView('analytics')") : ''}
      ${airlines.length ? row('Compagnie favorite', airlines[0][0].slice(0, 10), `${plural(airlines[0][1], 'vol', 'vols')}${tiedAirline ? ` · à égalité avec ${esc(tiedAirline)}` : ''}`, "showView('analytics')") : ''}
      ${seatTotal ? row('Place préférée', POS[favPos], `${favN} fois sur ${seatTotal} sièges connus`, "showView('analytics')") : ''}
      ${row('CO₂e estimé', (totalCO2 / 1000).toFixed(1) + 'T', 'forçage radiatif inclus', 'showCO2Popup()')}
    </div>`;
  addShowMore('stamps-visited', 8);
  addShowMore('stamps-stopover', 8);
}

// Passport of a logbook with a history (Arnaud): the history has routes and counts, no dates.
// Hours are estimated from the distance (see estFlightMin).
function renderPassportHistory(el, { info, T, hours, airports, nCountries, home, last, label }) {
  const km = T.km;
  const legs = T.legs.filter(l => l.a !== l.b);   // loops (local flights) have no route on the map
  const longest = [...legs].sort((a, b) => b.km - a.km)[0];
  const frequent = [...legs].sort((a, b) => b.n - a.n || b.km - a.km)[0];
  const passages = airportPassages();
  const airlines = new Set([...airlinesList, ...flights.map(f => f.airline).filter(Boolean)]);
  const pad = s => (s + '<'.repeat(44)).slice(0, 44);
  const flags = info.visited.map(r => countryFlag(r.cc)).join(' ');
  const row = (lbl, value, sub, onclick) => `<button type="button" class="board-row" onclick="${onclick}">
      <span class="board-label">${lbl}</span>${flapTiles(value)}<span class="board-sub">${sub}</span></button>`;

  el.innerHTML = `${recapBanner()}
    <div class="cover">
      <div class="cover-top">
        <div><div class="cover-kicker">Carnet de vol ${esc(CARNETS[carnet].of)} · ${esc(home || '')}</div><h1>Passeport<br>de voyage</h1></div>
        ${rankEmblemButton()}
      </div>
      <div class="cover-map">${miniWorldSVG(info)}</div>
      <div class="cover-flags" title="Pays visités">${flags}</div>
      <div class="kpis">
        <button class="kpi" onclick="showView('flights')"><b>${fmtInt(T.n)}</b><span>vols</span></button>
        <button class="kpi" onclick="showDistancePopup()"><b>${fmtInt(km)}</b><span>km · ${(km / 40075).toFixed(1)}× la Terre</span></button>
        <button class="kpi" onclick="showDurationPopup()"><b>${fmtInt(hours)} h</b><span>dans les airs (estimé)</span></button>
        <button class="kpi" onclick="document.getElementById('stamps').scrollIntoView({behavior:'smooth',block:'start'})"><b>${nCountries}</b><span>pays visités</span></button>
        <button class="kpi" onclick="showAirportsPopup()"><b>${airports}</b><span>aéroports</span></button>
        <button class="kpi" onclick="showView('flights')"><b>${T.legs.length}</b><span>trajets différents</span></button>
      </div>
      <div class="cover-fields">
        <div><span>Historique</span><b>${historyUntil ? 'jusqu\'au ' + formatDate(historyUntil) : '–'}</b></div>
        <div><span>Dernier vol saisi</span><b>${flights.length ? formatDate(last) : 'à venir'}</b></div>
        <div><span>Aéroport d'attache</span><b>${esc(home || '–')} · ${esc(city(home))}</b></div>
      </div>
      <div class="mrz" aria-hidden="true">${esc(pad(`P<<<<<${label.toUpperCase()}<<CARNET<DE<VOL`))}<br>${esc(pad(`${T.n}FLT<${Math.round(km)}KM<${nCountries}PAYS<${T.legs.length}TRJ`))}</div>
    </div>

    <h2 class="sec-title" id="stamps">Tampons</h2>
    <div class="legend">
      <span><i class="dot"></i>visité en avion</span>
      <span><i class="dot d"></i>visité sans avion</span>
      <span><i class="dot g"></i>escale seulement</span>
      <span class="muted">L'historique n'a pas de dates : chaque pays compte comme visité. Un clic sur un tampon change son statut.</span>
    </div>
    <div class="stamps" id="stamps-visited">
      ${info.visited.map(stampHTML).join('')}
      <button type="button" class="stamp add" onclick="openAddCountry()" title="Ajouter un pays visité sans avion"><span class="flag">+</span><span class="cn">Ajouter un pays</span><span class="yr">sans avion</span></button>
    </div>
    ${info.stopover.length ? `<h2 class="sec-title" style="font-size:19px;margin-top:26px">Seulement en escale</h2>
    <div class="stamps" id="stamps-stopover">${info.stopover.map(stampHTML).join('')}</div>` : ''}

    <h2 class="sec-title">Tableau des records</h2>
    <div class="board">
      <div class="board-head"><span>Records</span><span>Valeur</span><span>Détail</span></div>
      ${row('Heures en vol', fmtInt(hours), `estimées d'après la distance, soit ${(mins2days(T.mins))} jours`, 'showDurationPopup()')}
      ${longest ? row('Trajet le plus long', `${longest.a}-${longest.b}`, `${fmtInt(longest.km)} km · ${esc(city(longest.a))} ↔ ${esc(city(longest.b))} · ${plural(longest.n, 'vol', 'vols')}`, `openRouteOnMap('${longest.key}')`) : ''}
      ${frequent ? row('Trajet favori', `${frequent.a}-${frequent.b}`, `${plural(frequent.n, 'vol', 'vols')} · ${esc(city(frequent.a))} ↔ ${esc(city(frequent.b))}`, `openRouteOnMap('${frequent.key}')`) : ''}
      ${home ? row('Aéroport principal', home, `${fmtInt(passages[home])} passages · ${esc(city(home))}`, `openAirportOnMap('${home}')`) : ''}
      ${row('Tours de la Terre', (km / 40075).toFixed(1) + 'X', `${fmtInt(km)} km parcourus`, 'showDistancePopup()')}
      ${airlines.size ? row('Compagnies', String(airlines.size), 'compagnies différentes', "showView('analytics')") : ''}
      ${row('CO₂e estimé', (T.co2 / 1000).toFixed(0) + 'T', 'en classe économique, forçage radiatif inclus', 'showCO2Popup()')}
    </div>`;
  addShowMore('stamps-visited', 8);
  addShowMore('stamps-stopover', 8);
}
const mins2days = mins => (mins / 60 / 24).toFixed(1);

// From another tab: open the map on one route or one airport
// The panel opens at once; the map frames the route or the airport as soon as it is built (first visit)
function whenMapExists(fn, tries = 50) { if (mapgl) fn(); else if (tries > 0) setTimeout(() => whenMapExists(fn, tries - 1), 100); }
function openRouteOnMap(key) {
  mapYear = '';
  mapSelection = { type: 'route', key };
  showView('map');
  showRoutePanel(key);
  whenMapExists(() => focusRoute(key));
}
function openAirportOnMap(code) {
  mapYear = '';
  mapSelection = { type: 'airport', code };
  showView('map');
  showAirportPanel(code);
  whenMapExists(() => focusAirport(code));
}

// ─── Country sheet: change the status of one country ───
function openCountrySheet(cc) {
  const info = countryInfo();
  const row = [...info.visited, ...info.stopover].find(r => r.cc === cc);
  if (!row) return;
  const list = flights.filter(f => AIRPORTS[f.from]?.country === cc || AIRPORTS[f.to]?.country === cc).sort(byDateDesc);
  const hist = routes.filter(r => AIRPORTS[r.from]?.country === cc || AIRPORTS[r.to]?.country === cc).sort((a, b) => b.count - a.count);
  const opt = (status, label, help) => `<button type="button" class="${row.status === status ? 'on' : ''}" data-set-status="${status}">
      <span>${status === 'stopover' ? '◌' : status === 'land' ? '◍' : '●'}</span><span>${label}<small>${help}</small></span></button>`;
  const body = row.status === 'land'
    ? `<p class="muted" style="margin-bottom:12px">Pays ajouté à la main, visité sans avion.</p>
       <div class="choice"><button type="button" data-set-status="remove"><span>✕</span><span>Retirer ce pays<small>Il disparaît du passeport.</small></span></button></div>`
    : `<div class="choice">
        ${opt('visited', 'Visité', 'Compte dans les pays visités.')}
        ${opt('stopover', 'Escale seulement', 'Correspondance sans y séjourner. Ne compte pas.')}
       </div>
       ${row.overridden ? `<p class="muted" style="margin:-4px 0 12px">Choix fait à la main. Le calcul automatique donnait « ${esc(STATUS_LABEL[row.auto])} ». <button type="button" class="mp-link" data-set-status="auto">Revenir au calcul automatique</button></p>` : `<p class="muted" style="margin:-4px 0 12px">Statut calculé automatiquement à partir des vols.</p>`}
       ${hist.length ? `<div class="section-label">Historique : ${plural(hist.reduce((s, r) => s + r.count, 0), 'vol', 'vols')}</div>
       <ul class="stat-popup-list">${hist.map((r, i) => routeLi(r.from, r.to, i, `${r.count}×`, `${fmtInt(r.distKm)} km`)).join('')}</ul>` : ''}
       ${list.length ? `<div class="section-label">${hist.length ? plural(list.length, 'vol daté', 'vols datés') : plural(list.length, 'vol', 'vols')}</div>
       <ul class="stat-popup-list">${list.map((f, i) => flightLi(f, i, esc(f.airline || ''))).join('')}</ul>` : ''}
       ${(m => m.length ? `<div class="section-label" style="margin-top:12px">${plural(m.length, 'vol de mémoire', 'vols de mémoire')}</div>
       <ul class="stat-popup-list">${m.map((x, i) => memLi(x, i, esc(x.l.airline || ''))).join('')}</ul>` : '')(memoryLegs(l => AIRPORTS[l.from]?.country === cc || AIRPORTS[l.to]?.country === cc, ''))}`;
  showStatPopup(`${countryFlag(cc)} ${countryName(cc)}`, body);
  $('stat-popup-body').dataset.country = cc;
}

async function setCountryStatus(cc, status) {
  const name = countryName(cc);
  const label = { visited: 'visité', stopover: 'escale seulement', land: 'visité sans avion', auto: 'calcul automatique', remove: 'retiré' }[status];
  closeModal('stat-popup-modal');
  const ok = await commitChange(() => {
    if (status === 'auto' || status === 'remove') delete countryStatus[cc];
    else countryStatus[cc] = status;
  }, `Passeport : ${name}, ${label}`);
  if (ok) { showToast(`${name} : ${label}.`); renderAll(); }
}

// Every country with an ISO code from the map outlines, in French, sorted
function allCountries() {
  // Antarctica is not on the world map, but it can be reached (by ship): it is offered too
  const codes = typeof WORLD !== 'undefined' ? [...new Set([...WORLD.countries.map(c => c.c).filter(Boolean), 'AQ'])] : ['AQ'];
  return codes.map(cc => [cc, countryName(cc)]).sort((a, b) => a[1].localeCompare(b[1], 'fr'));
}

function openAddCountry() {
  const known = new Set([...countryInfo().visited, ...countryInfo().stopover].map(r => r.cc));
  const options = allCountries().filter(([cc]) => !known.has(cc))
    .map(([cc, name]) => `<option value="${esc(cc)}">${countryFlag(cc)} ${esc(name)}</option>`).join('');
  showStatPopup('Ajouter un pays visité sans avion', `
    <p class="muted" style="margin-bottom:8px">Par exemple un pays visité en train, en voiture ou en bateau.</p>
    <select class="country-select" id="add-country-select"><option value="">Choisir un pays…</option>${options}</select>
    <div class="form-actions"><button type="button" class="btn btn-ghost" onclick="closeModal('stat-popup-modal')">Annuler</button>
    <button type="button" class="btn btn-primary" onclick="const v=$('add-country-select').value; if(v) setCountryStatus(v,'land')">Ajouter</button></div>`);
}

// ─── Theme (per device) ───
const THEMES = ['light', 'dark', 'auto'];
const THEME_LABEL = { light: 'clair', dark: 'sombre', auto: 'automatique' };
function currentTheme() { return document.documentElement.dataset.theme || 'light'; }
function updateThemeButton() { if ($('theme-btn')) $('theme-btn').textContent = `Thème : ${THEME_LABEL[currentTheme()]}`; }
function cycleTheme() {
  const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
  document.documentElement.dataset.theme = next;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#17130F' : '#F6EFE2');
  try { localStorage.setItem('carnet_theme', next); } catch (e) {}
  updateThemeButton();
  renderAll();
  showToast(`Thème ${THEME_LABEL[next]}.`);
}

// ═══════════════════════════════════════
//  STAT POPUPS
// ═══════════════════════════════════════
function countryFlag(code) {
  if (!/^[A-Za-z]{2}$/.test(code || '')) return '';
  return String.fromCodePoint(...[...code.toUpperCase()].map(c => 0x1F1E6 - 65 + c.charCodeAt(0)));
}
function countryName(cc) {
  try { return new Intl.DisplayNames(['fr'], { type: 'region' }).of(cc) || cc; } catch (e) { return cc; }
}
function showStatPopup(title, html) {
  delete $('stat-popup-body').dataset.country;
  $('stat-popup-title').textContent = title;
  $('stat-popup-body').innerHTML = html;
  $('stat-popup-modal').querySelector('.modal').classList.remove('al-wide');
  $('stat-popup-modal').classList.add('open');
}
// Rows of a popup list: a click opens the flight sheet, the route or the airport on the map, or a remembered flight
const goAttrs = (attr, val) => ` class="pl-go" ${attr}="${esc(val)}" tabindex="0" role="button"`;
function flightLi(f, i, value, valueStyle = '') {
  return `<li${goAttrs('data-flight', f.id)}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(f.from || '?')} → ${esc(f.to || '?')}</span>
    <span class="stat-popup-sub">${esc(city(f.from))} → ${esc(city(f.to))}, ${formatDate(f.date)}</span>
    <span class="stat-popup-value" style="${valueStyle}">${value}</span>
  </li>`;
}

// One route of the history in a popup list
function routeLi(a, b, i, value, sub) {
  return `<li${goAttrs('data-route', routeKey(a, b))}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(a)} ${a === b ? '↺' : '↔ ' + esc(b)}</span>
    <span class="stat-popup-sub">${a === b ? esc(city(a)) + ', vols locaux' : esc(city(a)) + ' ↔ ' + esc(city(b))}${sub ? ', ' + sub : ''}</span>
    <span class="stat-popup-value">${value}</span>
  </li>`;
}
// Routes of a logbook with a history, sorted by a value; used by the passport figures
function showLegsPopup(title, val, fmt, note) {
  const legs = allLegs().filter(l => val(l) > 0).sort((a, b) => val(b) - val(a));
  showStatPopup(title, `${note ? `<p class="muted" style="margin-bottom:8px">${note}</p>` : ''}
    <ul class="stat-popup-list">${legs.map((l, i) => routeLi(l.a, l.b, i, fmt(l), plural(l.n, 'vol', 'vols'))).join('')}</ul>`);
}

function showAirportsPopup() {
  if (hasHistory()) {
    const p = airportPassages();
    const rows = Object.keys(p).filter(c => AIRPORTS[c]).sort((a, b) => p[b] - p[a]).map((c, i) => `<li${goAttrs('data-airport', c)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2);font-weight:700">${esc(c)}</span>
        <span class="stat-popup-sub">${esc(`${AIRPORTS[c].city}, ${countryName(AIRPORTS[c].country)}`)}</span>
        <span class="stat-popup-value" title="départs et arrivées">${fmtInt(p[c])}</span>
      </li>`).join('');
    showStatPopup('🏢 Aéroports, par nombre de passages', `<ul class="stat-popup-list">${rows}</ul>`);
    return;
  }
  if (!flights.length) return;
  const dep = {}, arr = {};
  flights.forEach(f => {
    if (f.from) dep[f.from] = (dep[f.from] || 0) + 1;
    if (f.to) arr[f.to] = (arr[f.to] || 0) + 1;
  });
  const rows = [...new Set([...Object.keys(dep), ...Object.keys(arr)])]
    .map(c => ({ c, dep: dep[c] || 0, arr: arr[c] || 0 }))
    .sort((a, b) => (b.dep + b.arr) - (a.dep + a.arr))
    .map((x, i) => {
      const ap = AIRPORTS[x.c];
      return `<li${goAttrs('data-airport', x.c)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2);font-weight:700">${esc(x.c)}</span>
        <span class="stat-popup-sub">${ap ? esc(`${ap.city}, ${countryName(ap.country)}`) : ''}</span>
        <span class="stat-popup-value" title="départs et arrivées">↑${x.dep} ↓${x.arr}</span>
      </li>`;
    }).join('');
  showStatPopup('🏢 Aéroports', `<ul class="stat-popup-list">${rows}</ul>`);
}

function showCO2Popup() {
  if (hasHistory()) {
    showLegsPopup('🌱 Trajets par CO₂e (total)', l => l.n * calcCO2(l.km, 'economy'), l => formatCO2(l.n * calcCO2(l.km, 'economy')), 'Estimation en classe économique, forçage radiatif inclus.');
    return;
  }
  if (!flights.length) return;
  const rows = [...flights].sort((a, b) => co2Of(b) - co2Of(a))
    .map((f, i) => flightLi(f, i, formatCO2(co2Of(f)), 'color:var(--green)')).join('');
  showStatPopup('🌱 Vols par CO₂e (du plus élevé au plus faible)', `<ul class="stat-popup-list">${rows}</ul>`);
}

function showDurationPopup() {
  if (hasHistory()) {
    showLegsPopup('⏱️ Trajets par heures en vol (total)', l => l.n * estFlightMin(l.km), l => `${fmtInt(l.n * estFlightMin(l.km) / 60)} h`,
      `Heures du décollage à l'atterrissage, estimées d'après la distance : ${EST_RULE}. Règle calée sur les vols de Liv chronométrés sur Flightradar24.`);
    return;
  }
  if (!flights.length) return;
  const list = flights.filter(f => f.durationMin > 0).sort((a, b) => b.durationMin - a.durationMin);
  if (!list.length) {
    showStatPopup('⏱️ Temps en vol', '<p style="color:var(--text3);padding:8px 0">Aucune durée enregistrée. Ajoute les heures de départ et d\'arrivée d\'un vol.</p>');
    return;
  }
  showStatPopup('⏱️ Vols par durée (du plus long au plus court)',
    `<ul class="stat-popup-list">${list.map((f, i) => flightLi(f, i, fmtDur(f.durationMin))).join('')}</ul>`);
}

function showDistancePopup() {
  if (hasHistory()) {
    showLegsPopup('🌍 Trajets par distance (du plus long au plus court)', l => l.km, l => `${fmtInt(l.km)} km`);
    return;
  }
  if (!flights.length) return;
  const rows = flights.filter(f => f.distKm > 0).sort((a, b) => b.distKm - a.distKm)
    .map((f, i) => flightLi(f, i, `${fmtInt(f.distKm)} km`)).join('');
  showStatPopup('🌍 Vols par distance (du plus long au plus court)', `<ul class="stat-popup-list">${rows}</ul>`);
}

// ═══════════════════════════════════════
//  FLIGHTS TABLE
// ═══════════════════════════════════════
// "Mes vols": every flight as a compact ticket, grouped by year when sorted by date.
const SORTS = {
  'date-desc': { label: 'Plus récents d\'abord', val: f => (f.sortDate || f.date) + f.departureTime, dir: -1, byYear: true },
  'date-asc': { label: 'Plus anciens d\'abord', val: f => (f.sortDate || f.date) + f.departureTime, dir: 1, byYear: true },
  'dist-desc': { label: 'Plus longue distance', val: f => f.distKm || 0, dir: -1 },
  'dur-desc': { label: 'Plus longue durée', val: f => durMinutes(f), dir: -1 },
  'airline-asc': { label: 'Compagnie (A → Z)', val: f => norm(f.airline) + (f.sortDate || f.date), dir: 1 },
  'co2-desc': { label: 'Plus de CO₂e', val: f => co2Of(f), dir: -1 }
};
let sortMode = 'date-desc';
const MONTH_FR = new Intl.DateTimeFormat('fr-FR', { month: 'short' });
function monthShort(iso) { return MONTH_FR.format(new Date(iso + 'T12:00:00Z')).replace('.', ''); }

function flightTicket(f, showYear) {
  const meta = [f.aircraftType, f.registration].filter(Boolean).join(' · ');
  // A remembered flight without its day: the month (or a dash) and the year
  const day = f.date ? `<b>${esc(f.date.slice(8, 10))}</b><span>${esc(monthShort(f.date))}${showYear ? ' ' + esc(f.date.slice(0, 4)) : ''}</span>`
    : `<b>${f.month ? esc(monthShort(`${f.year}-${String(f.month).padStart(2, '0')}-15`)) : '–'}</b><span>${esc(f.yearShort || f.year)}</span>`;
  return `<li class="fl" ${f.memory ? `data-mem="${f.ti}:${f.li}"` : `data-flight="${esc(f.id)}"`} tabindex="0" role="button" aria-label="Voir le vol ${esc(f.from)} vers ${esc(f.to)}, ${esc(flightWhen(f))}">
    <div class="fl-date">${day}</div>
    <div class="fl-route">
      <div class="fl-codes">${esc(f.from)}<i aria-hidden="true">✈</i>${esc(f.to)}</div>
      <div class="fl-sub">${esc(city(f.from))} → ${esc(city(f.to))}</div>
    </div>
    <div class="fl-air">
      <div>${esc(f.airline || '–')}${f.flightNumber ? ` <span class="fl-mono">${esc(f.flightNumber)}</span>` : ''}</div>
      <div class="fl-sub">${esc(meta || ' ')}</div>
    </div>
    <div class="fl-num">
      <div>${formatDist(f.distKm)}</div>
      <div class="fl-sub">${durShown(f) || '–'}</div>
    </div>
    <div class="fl-tags">${f.memory ? '<span class="memo-tag">de mémoire</span>' : f.cabinClass !== 'economy' ? classBadge(f.cabinClass) : ''}<span class="fl-ph">${pgCache?.badges.has(flightKey(f)) ? '<span class="has-badge" title="Ce vol a déverrouillé un succès" aria-label="avec succès">🏅</span>' : ''}${f.photo ? '<span class="has-photo" title="Photo dans la fiche du vol" aria-label="avec photo">📷</span>' : ''}</span><span class="fl-seat-slot">${f.seat ? `<span class="fl-seat" title="Siège">${esc(f.seat)}</span>` : ''}</span></div>
  </li>`;
}

// "Trajets" (logbook with a history): one line per pair of airports, history and detailed flights together
const ROUTE_SORTS = {
  count: { label: 'Plus fréquents', val: l => l.n },
  dist: { label: 'Plus longs', val: l => l.km },
  total: { label: 'Distance cumulée', val: l => l.n * l.km },
  code: { label: 'A → Z', val: null }
};
let routeSort = 'count';
let flightsView = 'flights';   // logbook with a history: 'flights' (dated flights, as in Liv's logbook) or 'routes' (every route, history included)
let airlineSort = 'flights';   // statistics of a logbook with a history: airlines ranked by 'flights' or by 'airports'

// Airlines of a route, most flights first (taken, remembered or deduced): "Air France, Lufthansa"
const routeAirlines = l => Object.entries(l.al).sort((a, b) => b[1].n - a[1].n).map(([a]) => a).join(', ');
function routeRow(l) {
  const loop = l.a === l.b;
  const A = AIRPORTS[l.a] || {}, B = AIRPORTS[l.b] || {};
  const countries = loop || A.country === B.country ? `${countryFlag(A.country)} ${esc(countryName(A.country || ''))}`
    : `${countryFlag(A.country)} ${esc(countryName(A.country || ''))} ↔ ${countryFlag(B.country)} ${esc(countryName(B.country || ''))}`;
  return `<li class="fl rt${loop ? ' loop' : ''}" ${loop ? '' : `data-route="${esc(l.key)}" tabindex="0" role="button" aria-label="Voir le trajet ${esc(l.a)} ${esc(l.b)} sur la carte"`}>
    <div class="fl-date"><b>${l.n}</b><span>${l.n > 1 ? 'vols' : 'vol'}</span></div>
    <div class="fl-route">
      <div class="fl-codes">${esc(l.a)}<i aria-hidden="true">${loop ? '↺' : '↔'}</i>${loop ? '' : esc(l.b)}</div>
      <div class="fl-sub">${loop ? `${esc(city(l.a))}, boucle sans escale` : `${esc(city(l.a))} ↔ ${esc(city(l.b))}`}</div>
    </div>
    <div class="fl-air">
      <div>${countries}</div>
      <div class="fl-sub">${esc([routeAirlines(l), l.flights ? `dont ${plural(l.flights, 'vol daté', 'vols datés')}` : ''].filter(Boolean).join(' · ')) || ' '}</div>
    </div>
    <div class="fl-num">
      <div>${formatDist(l.km)}</div>
      <div class="fl-sub">${l.n > 1 ? `${fmtInt(l.n * l.km)} km en tout` : ' '}</div>
    </div>
    <div class="fl-tags"></div>
  </li>`;
}

function renderRoutesTable() {
  const search = norm($('search-input').value);
  const all = allLegs();
  const legs = all.filter(l => {
    if (!search) return true;
    const A = AIRPORTS[l.a] || {}, B = AIRPORTS[l.b] || {};
    return norm([l.a, l.b, A.city, B.city, A.name, B.name, countryName(A.country || ''), countryName(B.country || ''), ...Object.keys(l.al)].join(' ')).includes(search);
  });
  const s = ROUTE_SORTS[routeSort];
  legs.sort((a, b) => s.val ? (s.val(b) - s.val(a)) || a.key.localeCompare(b.key) : a.key.localeCompare(b.key));
  const n = legs.reduce((t, l) => t + l.n, 0), km = legs.reduce((t, l) => t + l.n * l.km, 0);
  $('flights-count').textContent = `${plural(legs.length, 'trajet', 'trajets')} · ${fmtInt(n)} vols · ${fmtInt(km)} km${legs.length !== all.length ? ` (sur ${all.length} trajets)` : ''}`;
  $('flights-table').innerHTML = legs.length ? `<ol class="fl-list">${legs.map(routeRow).join('')}</ol>`
    : '<div class="empty-state"><div class="emoji">🔍</div><p>Aucun trajet ne correspond à cette recherche.</p></div>';
}

let flightSortOptions = null;   // the sort menu of the flights, kept while the routes use it
let pgCache = null;   // progression of the open logbook, for the 🏅 of Mes vols
function renderFlightsTable() {
  pgCache = progression();
  const H = hasHistory(), routesView = H && flightsView === 'routes';
  const sw = $('flights-switch');
  sw.hidden = !H;
  if (H) {
    const nDated = flights.length + memoryTrips.reduce((s, t) => s + t.legs.length, 0), nRoutes = allLegs().length;
    sw.innerHTML = [['flights', `Vols (${nDated})`], ['routes', `Tous les trajets (${nRoutes})`]].map(([k, l]) =>
      `<button type="button" role="tab" data-flights-view="${k}" aria-selected="${flightsView === k}" class="${flightsView === k ? 'on' : ''}">${l}</button>`).join('');
    // What « Vols » holds, and which flights of the history are left out of it, and why
    const one = {};
    [...flights, ...allMemFlights()].forEach(f => { const k = routeKey(f.from, f.to); one[k] = (one[k] || 0) + 1; });
    const loose = allLegs().map(l => ({ l, n: l.n - (one[l.key] || 0) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
    const nLoose = loose.reduce((t, x) => t + x.n, 0);
    const ex = loose.slice(0, 3).map(x => `${x.n} ${esc(x.l.a)} ↔ ${esc(x.l.b)}`).join(', ');
    $('flights-switch-note').innerHTML = `<b>Vols</b> : les ${fmtInt(nDated)} vols connus un par un, avec leur date ou leur voyage de mémoire.`
      + (nLoose > 0 ? ` Il en manque ${fmtInt(nLoose)} sur les ${fmtInt(nDated + nLoose)} du carnet. Ils viennent de l'Excel, qui donne seulement le nombre de vols par trajet, sans date ni voyage (${ex}${loose.length > 3 ? '…' : ''}). Ils ne peuvent donc pas être affichés un par un. Ils sont comptés dans <b>Tous les trajets</b>, qui regroupe les vols par paire d'aéroports.` : '');
  }
  $('flights-switch-note').hidden = !H;
  const sel = $('sort-select');
  flightSortOptions = flightSortOptions || sel.innerHTML;
  $('search-input').placeholder = routesView ? 'Aéroport, ville, pays, compagnie…' : 'Aéroport, ville, compagnie, avion, accompagnant…';
  $('filter-year').hidden = routesView;
  if (routesView) {
    $('filter-class').hidden = true;
    if (sel.dataset.mode !== 'routes') {
      sel.innerHTML = Object.entries(ROUTE_SORTS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
      sel.dataset.mode = 'routes';
      sel.value = routeSort;
    }
    routeSort = ROUTE_SORTS[sel.value] ? sel.value : routeSort;
    renderRoutesTable();
    return;
  }
  if (sel.dataset.mode === 'routes') { sel.innerHTML = flightSortOptions; sel.dataset.mode = ''; sel.value = sortMode; }
  updateYearFilter();
  // The class filter appears only when the logbook has more than one class
  const multiClass = new Set(flights.map(f => f.cabinClass)).size > 1;
  $('filter-class').hidden = !multiClass;
  if (!multiClass) $('filter-class').value = '';
  if (!SORTS[$('sort-select').value]) $('sort-select').value = sortMode;
  sortMode = $('sort-select').value;
  const search = norm($('search-input').value);
  const year = $('filter-year').value, cls = $('filter-class').value;

  // Dated flights and remembered ones (logbook with a history), in one list
  const all = [...flights, ...allMemFlights()];
  const filtered = all.filter(f => {
    const a = AIRPORTS[f.from] || {}, b = AIRPORTS[f.to] || {};
    const str = norm([f.from, f.to, f.airline, f.flightNumber, f.registration, f.aircraftType, a.city, b.city, a.name, b.name, f.coTravelers,
      f.memory ? memoryTrips[f.ti].title + ' de mémoire' : ''].join(' '));
    if (search && !str.includes(search)) return false;
    if (year && flightYear(f) !== year) return false;
    if (cls && f.cabinClass !== cls) return false;
    return true;
  });
  const sort = SORTS[sortMode];
  filtered.sort((a, b) => { const va = sort.val(a), vb = sort.val(b); return va < vb ? -sort.dir : va > vb ? sort.dir : 0; });

  const km = filtered.reduce((s, f) => s + (f.distKm || 0), 0);
  const nMem = filtered.filter(f => f.memory).length;
  $('flights-count').textContent = all.length
    ? `${plural(filtered.length, 'vol', 'vols')}${filtered.length !== all.length ? ` sur ${all.length}` : ''}${nMem ? `, dont ${nMem} de mémoire` : ''} · ${fmtInt(km)} km`
    : '';

  const box = $('flights-table');
  if (!all.length) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">✈️</div><p>Aucun vol pour l\'instant.</p><button class="btn btn-primary" onclick="openModal()">+ Ajouter le premier vol</button></div>';
    return;
  }
  if (!filtered.length) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🔍</div><p>Aucun vol ne correspond à ces filtres.</p></div>';
    return;
  }
  if (sort.byYear) {
    const groups = [];
    filtered.forEach(f => {
      const y = flightYear(f);
      if (!groups.length || groups[groups.length - 1].year !== y) groups.push({ year: y, list: [] });
      groups[groups.length - 1].list.push(f);
    });
    box.innerHTML = groups.map(g => `<section class="fl-year">
        <div class="fl-year-head"><h2>${esc(g.year)}</h2><span>${plural(g.list.length, 'vol', 'vols')} · ${fmtInt(g.list.reduce((s, f) => s + (f.distKm || 0), 0))} km</span></div>
        <ol class="fl-list">${g.list.map(f => flightTicket(f, false)).join('')}</ol>
      </section>`).join('');
  } else {
    box.innerHTML = `<ol class="fl-list">${filtered.map(f => flightTicket(f, true)).join('')}</ol>`;
  }
}

function updateYearFilter() {
  const sel = $('filter-year');
  const years = [...new Set([...flights, ...allMemFlights()].map(flightYear).filter(Boolean))].sort().reverse();
  const cur = sel.value;
  sel.innerHTML = '<option value="">Toutes années</option>' + years.map(y => `<option value="${esc(y)}" ${cur === y ? 'selected' : ''}>${esc(y)}</option>`).join('');
}

// ═══════════════════════════════════════
//  FLIGHT DETAIL
// ═══════════════════════════════════════
let detailId = null;

async function openFlightDetail(flightId) {
  const f = flights.find(x => x.id === flightId);
  if (f) flightSheet(f);
}
// The sheet of a remembered flight: the same sheet as a dated one, with what is known of it
function openMemoryFlight(ti, li) {
  const f = memFlight(ti, li);
  if (f) flightSheet(f);
}
// The sheet of a flight, dated or remembered: the same blocks in the same order, "–" where nothing is known
async function flightSheet(f) {
  const mem = !!f.memory;
  const myBadges = flightBadges(f);
  detailId = mem ? `m${f.ti}:${f.li}` : f.id;
  const myId = detailId;
  const fromA = AIRPORTS[f.from] || {}, toA = AIRPORTS[f.to] || {};
  const co2 = co2Of(f);
  const place = a => a.name ? `${esc(a.name)}<br>${esc(a.city)}, ${esc(countryName(a.country))}` : '';
  const arrDay = f.arrivalDate && f.arrivalDate !== f.date ? ` <span style="font-size:11px;color:var(--text3)">(${formatDate(f.arrivalDate)})</span>` : '';
  const trip = journalTripOf(f), sheet = trip && sheetOf(trip);
  const [ts, te] = trip?.allDated ? [trip.dStart, trip.dEnd] : [trip?.start, trip?.end];
  const tripWhen = !trip ? '' : trip.memory && !trip.allDated ? trip.when : ts === te ? formatDate(ts) : `${formatDate(ts)} → ${formatDate(te)}`;
  const connection = mem ? f.connection : datedConnection(f);
  const item = (label, value, sub = '', wide = false) => `<div class="detail-item"${wide ? ' style="grid-column:1/-1"' : ''}>
        <div class="detail-item-label">${label}</div>
        <div class="detail-item-value"${wide ? ' style="font-size:15px"' : ''}>${value}</div>
        ${sub ? `<div class="detail-item-sub">${sub}</div>` : ''}
      </div>`;

  $('detail-modal-body').innerHTML = `
    <button class="modal-close" onclick="closeModal('detail-modal')" aria-label="Fermer">✕</button>
    <div class="detail-route">${esc(f.from || '?')} <span style="color:var(--text3)">→</span> ${esc(f.to || '?')}</div>
    <div class="detail-sub">${[esc([f.airline, f.flightNumber].filter(Boolean).join(' · ')), esc(flightWhen(f)), mem ? '<span class="memo-badge">de mémoire</span>' : '', connection ? 'correspondance' : ''].filter(Boolean).join(' · ')}</div>
    ${badgeChipsHTML(myBadges)}

    <div class="detail-photo" id="detail-photo">
      ${f.registration
        ? '<div class="detail-photo-msg" style="padding-top:12px">🔍 Recherche d\'une photo de l\'avion…</div>'
        : '<div class="detail-photo-placeholder">✈️</div><div class="detail-photo-msg">Pas d\'immatriculation enregistrée</div>'}
    </div>

    ${co2 ? `<div class="detail-co2">
      <div class="detail-co2-icon">🌱</div>
      <div>
        <div class="detail-co2-val">${formatCO2(co2)} CO₂e</div>
        <div class="detail-co2-label">Empreinte carbone estimée${f.cabinClass ? '' : ', en classe économique'}, forçage radiatif inclus</div>
      </div>
    </div>` : ''}

    <div class="detail-grid">
      ${item('✈ Départ', `${esc(f.from || '–')} ${depShown(f) ? '· ' + depShown(f) : ''}`, place(fromA))}
      ${item('🛬 Arrivée', `${esc(f.to || '–')} ${arrShown(f) ? '· ' + arrShown(f) : ''}${arrDay}`, place(toA))}
      ${item('⏱ Durée', durShown(f) || '–', f.distKm ? formatDist(f.distKm) : '')}
      ${item('🎫 Classe', esc(CABIN_LABEL[f.cabinClass] || '–'), f.seat ? 'Siège ' + esc(f.seat) : 'Siège non enregistré')}
      ${item('🛩 Avion', esc(f.aircraftType || '–'), esc(f.registration))}
      ${item('🏢 Compagnie', esc(f.airline || '–'), esc(f.flightNumber))}
      ${item('👥 Voyagé avec', esc(f.coTravelers || '–'), '', true)}
      ${trip ? item('🧳 Voyage', esc(sheet?.title || trip.places.join(' · ')), esc([tripWhen, trip.memory ? trip.note : ''].filter(Boolean).join(' · ')), true) : ''}
    </div>

    ${f.notes ? `<div class="detail-notes">📝 ${esc(f.notes)}</div>` : ''}

    ${searchHTML(f)}
    ${planVsRealHTML(f)}
    ${groundHTML(f)}
    ${weatherHTML(f)}
    <div style="margin-top:20px">
      <div class="section-label">🗺️ Trajet</div>
      <div class="pr-track" id="pr-track"><div class="detail-photo-msg" style="padding:16px">Chargement de la carte…</div></div>
      <div class="pr-legend">${f.real?.track ? `Trait plein : ${f.real.km ? 'trajet réel' : 'partie du trajet qui a été suivie'} (${realSource(f.real)}). Pointillés : ligne la plus courte entre les deux aéroports.` : 'Pointillés : trajet théorique, la ligne la plus courte entre les deux aéroports.'}</div>
    </div>
    ${lineHTML(f.from, f.to, f.id)}

    ${f.photo ? `<div style="margin-top:20px">
      <div class="section-label">📷 Photo du vol</div>
      <div id="user-photo" class="detail-photo-msg" style="text-align:left;padding:0">Chargement de la photo…</div>
    </div>` : ''}

    <div class="detail-actions">
      <button class="btn btn-ghost" onclick="closeModal('detail-modal')">Fermer</button>
      ${trip ? `<button class="btn btn-secondary" data-sheet-trip>Voir le voyage${sheets ? '' : ' dans le Journal'}</button>` : ''}
      <button class="btn btn-secondary" onclick="closeModal('detail-modal');openRouteOnMap('${esc(routeKey(f.from, f.to))}')">Voir sur la carte</button>
      ${mem ? '' : `<button class="btn btn-secondary" onclick="closeModal('detail-modal');openModal('${f.id}')">Modifier</button>
      <button class="btn btn-primary" onclick="closeModal('detail-modal');openReturnFlight('${f.id}')" title="Nouveau vol ${esc(f.to)} → ${esc(f.from)}, prérempli">↩ Vol retour</button>
      <button class="btn btn-danger" style="margin-left:auto" onclick="deleteFlight('${f.id}')">Supprimer</button>`}
    </div>`;
  const tb = $('detail-modal-body').querySelector('[data-sheet-trip]');
  if (tb) tb.onclick = () => { closeModal('detail-modal'); openJournalTripOf(f); };
  $('detail-modal-body').querySelectorAll('[data-pg-replay]').forEach(b => {
    const withLadder = x => (x.kind === 'level' ? [x, ladderItem(x.fam)] : [x]);
    b.onclick = () => celebrate(b.dataset.pgReplay === 'all' ? myBadges.map(pgReplayItem) : withLadder(pgReplayItem(myBadges[+b.dataset.pgReplay])));
  });
  $('detail-modal').classList.add('open');
  const stillOpen = () => detailId === myId && $('detail-modal').classList.contains('open');
  drawTrackMap(f, stillOpen);

  if (f.photo) {
    photoURL(f.photo).then(url => {
      if (!stillOpen() || !$('user-photo')) return;
      const img = new Image();
      img.className = 'user-photo'; img.alt = 'Photo du vol'; img.src = url;
      $('user-photo').replaceChildren(img);
    }).catch(e => { if (stillOpen() && $('user-photo')) $('user-photo').textContent = `Photo indisponible. ${e.message || ''}`; });
  }

  if (f.registration) {
    const box = () => (stillOpen() ? $('detail-photo') : null);
    const none = msg => { const el = box(); if (el) el.innerHTML = `<div class="detail-photo-placeholder">✈️</div><div class="detail-photo-msg">${esc(msg)}</div>`; };
    // The person's own photos of this aircraft come first (stored in the data repository)
    const own = aircraftPhotos[f.registration];
    if (own) {
      try {
        const urls = await Promise.all(own.map(photoURL));
        const el = box();
        if (!el) return;
        el.innerHTML = `<div class="detail-photo-own">${urls.map(u => `<img alt="${esc(f.registration)}" src="${esc(u)}">`).join('')}</div>
          <div class="detail-photo-credit">📸 ${plural(urls.length, 'photo personnelle', 'photos personnelles')} de ${esc(f.registration)}</div>`;
        return;
      } catch (e) { /* no own photo reachable: try Planespotters */ }
    }
    try {
      const resp = await fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(f.registration)}`);
      const p = (await resp.json()).photos?.[0];
      const src = p?.thumbnail_large?.src || p?.thumbnail?.src;
      const el = box();
      if (!el) return;
      if (!src || !/^https:\/\//.test(src)) { none(`Pas de photo trouvée pour ${f.registration}`); return; }
      const link = /^https:\/\//.test(p.link || '') ? p.link : 'https://www.planespotters.net';
      el.innerHTML = `<img alt="${esc(f.registration)}" src="${esc(src)}">
        <div class="detail-photo-credit">📸 ${esc(p.photographer || 'Photographe inconnu')} · <a href="${esc(link)}" target="_blank" rel="noopener">Planespotters.net</a></div>`;
      el.querySelector('img').onerror = () => none('Photo indisponible');
    } catch (e) { none('Service de photos indisponible'); }
  }
}

// ═══════════════════════════════════════
//  MAP
// ═══════════════════════════════════════
// Initial bearing from one [lat, lon] point to another, in degrees clockwise from north
function bearingDeg([la1, lo1], [la2, lo2]) {
  const p1 = la1 * D2R, p2 = la2 * D2R, dl = (lo2 - lo1) * D2R;
  return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D + 360) % 360;
}
function greatCirclePoints(lat1, lon1, lat2, lon2, n = 80) {
  const p1lat = lat1 * D2R, p1lon = lon1 * D2R, p2lat = lat2 * D2R, p2lon = lon2 * D2R;
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2lat - p1lat) / 2) ** 2 + Math.cos(p1lat) * Math.cos(p2lat) * Math.sin((p2lon - p1lon) / 2) ** 2));
  if (d < 0.001) return [[lat1, lon1], [lat2, lon2]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1lat) * Math.cos(p1lon) + B * Math.cos(p2lat) * Math.cos(p2lon);
    const y = A * Math.cos(p1lat) * Math.sin(p1lon) + B * Math.cos(p2lat) * Math.sin(p2lon);
    const z = A * Math.sin(p1lat) + B * Math.sin(p2lat);
    pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D, Math.atan2(y, x) * R2D]);
  }
  for (let i = 1; i < pts.length; i++) {   // keep the line continuous across the 180° meridian
    while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360;
    while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360;
  }
  return pts;
}

// The map is drawn by MapLibre (WebGL) from the country outlines shipped with
// the site (world.js): no map provider, no key, smooth zoom, and a globe view.
let mapgl = null, mapReady = false, mapReadyQueue = [];
let routeKeys = new Set(), airportCodes = new Set(), arrowKeys = new Set();
let fittedFor = '';            // airports the map was last framed on
let mapSelection = null;       // { type: 'airport', code } or { type: 'route', key }
let hoverPopup = null;

const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const routeKey = (a, b) => [a, b].sort().join('-');
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;

function decodeRings(rings) {
  return rings.map(r => {
    const pts = [];
    let x = 0, y = 0;
    for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; pts.push([x / 100, y / 100]); }
    return pts;
  });
}
// Each ring becomes its own polygon: holes are rare and too small to matter here
let worldFeatures = null;
function worldGeoJSON(status) {
  if (!worldFeatures && typeof WORLD !== 'undefined') {
    worldFeatures = WORLD.countries.map(c => ({
      type: 'Feature', properties: { cc: c.c || '' },
      geometry: { type: 'MultiPolygon', coordinates: decodeRings(c.r).map(ring => [ring]) }
    }));
  }
  return {
    type: 'FeatureCollection',
    features: (worldFeatures || []).map(f => ({ ...f, properties: { cc: f.properties.cc, status: status[f.properties.cc] || 'other' } }))
  };
}

function mapPaint() {
  return {
    ocean: cssVar('--ocean'), land: cssVar('--land'), landLine: cssVar('--land-line'),
    visited: cssVar('--visited'), visitedLine: cssVar('--visited-line'),
    stopover: cssVar('--stopover'), stopoverLine: cssVar('--stopover-line'),
    route: cssVar('--route'), routeOn: cssVar('--route-on'),
    marker: cssVar('--marker'), markerLine: cssVar('--marker-line'), markerOn: cssVar('--marker-on')
  };
}

function initMap() {
  if (typeof maplibregl === 'undefined') return false;
  const p = mapPaint();
  try {
    mapgl = new maplibregl.Map({
      container: 'map',
      style: {
        version: 8,
        projection: { type: 'globe' },
        sources: {
          countries: { type: 'geojson', data: worldGeoJSON({}) },
          routes: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'key' },
          arrows: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'key' },
          airports: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'code' }
        },
        layers: [
          { id: 'ocean', type: 'background', paint: { 'background-color': p.ocean } },
          { id: 'countries-fill', type: 'fill', source: 'countries', paint: { 'fill-color': p.land } },
          { id: 'countries-line', type: 'line', source: 'countries', filter: ['!=', ['get', 'status'], 'stopover'], paint: { 'line-color': p.landLine, 'line-width': 0.6 } },
          { id: 'stopover-line', type: 'line', source: 'countries', filter: ['==', ['get', 'status'], 'stopover'], paint: { 'line-color': p.stopoverLine, 'line-width': 1, 'line-dasharray': [2, 2] } },
          { id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.route, 'line-width': ['interpolate', ['linear'], ['zoom'], 0.5, ['*', 0.55, ['min', 6, ['+', 1.5, ['*', 0.5, ['get', 'n']]]]], 3.5, ['min', 6, ['+', 1.5, ['*', 0.5, ['get', 'n']]]]], 'line-opacity': 0.8 } },
          { id: 'routes-hit', type: 'line', source: 'routes', paint: { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0 } },
          // An arrow in the middle of the routes flown in one direction only
          { id: 'route-arrows', type: 'symbol', source: 'arrows',
            layout: { 'icon-image': 'route-arrow', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
              'icon-size': ['interpolate', ['linear'], ['zoom'], 0.5, 0.35, 3.5, 0.6, 7, 0.8] },
            paint: { 'icon-color': p.route } },
          { id: 'airports', type: 'circle', source: 'airports', paint: { 'circle-color': p.marker, 'circle-stroke-color': p.markerLine, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 0.5, 1.5, 3.5, 2.5], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 0.5, ['*', 0.5, ['min', 15, ['+', 5, ['*', 1.6, ['sqrt', ['get', 'n']]]]]], 3.5, ['min', 15, ['+', 5, ['*', 1.6, ['sqrt', ['get', 'n']]]]]] } }
        ]
      },
      center: [15, 45], zoom: 2.5, minZoom: 0.6, maxZoom: 9,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
      renderWorldCopies: true,
      cooperativeGestures: false,   // one finger moves the map; on a phone the map is shorter so the page stays easy to scroll
      attributionControl: { compact: true, customAttribution: 'Fond : <a href="https://www.naturalearthdata.com" target="_blank" rel="noopener">Natural Earth</a>' },
      locale: {
        'NavigationControl.ZoomIn': 'Zoom avant', 'NavigationControl.ZoomOut': 'Zoom arrière',
        'GlobeControl.Enable': 'Voir le globe', 'GlobeControl.Disable': 'Voir la carte à plat',
        'CooperativeGesturesHandler.MobileHelpText': 'Utilise deux doigts pour déplacer la carte',
        'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl + molette pour zoomer',
        'CooperativeGesturesHandler.MacHelpText': '⌘ + molette pour zoomer',
        'AttributionControl.ToggleAttribution': 'Sources'
      }
    });
  } catch (e) {
    mapgl = null;
    return false;
  }
  mapgl.on('styleimagemissing', e => {
    if (e.id !== 'route-arrow' || mapgl.hasImage('route-arrow')) return;
    // A white arrowhead pointing north; the layer colors it (SDF image)
    const size = 32, c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.beginPath(); g.moveTo(16, 4); g.lineTo(28, 27); g.lineTo(16, 21); g.lineTo(4, 27); g.closePath(); g.fill();
    mapgl.addImage('route-arrow', { width: size, height: size, data: new Uint8Array(g.getImageData(0, 0, size, size).data.buffer) }, { sdf: true });
  });
  mapgl.touchZoomRotate.disableRotation();   // pinch zooms, without turning the map
  mapgl.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  mapgl.addControl(new maplibregl.GlobeControl(), 'top-left');
  mapgl.addControl({
    onAdd() {
      const box = document.createElement('div');
      box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
      box.innerHTML = '<button type="button" class="map-fit" title="Voir tous les vols" aria-label="Voir tous les vols">⤢</button>';
      box.querySelector('button').onclick = () => fitMap(true);
      return box;
    },
    onRemove() {}
  }, 'top-left');


  hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 10 });
  const hover = (layer, html) => {
    mapgl.on('mousemove', layer, e => {
      mapgl.getCanvas().style.cursor = 'pointer';
      if (!coarsePointer()) hoverPopup.setLngLat(e.lngLat).setHTML(html(e.features[0].properties)).addTo(mapgl);
    });
    mapgl.on('mouseleave', layer, () => { mapgl.getCanvas().style.cursor = ''; hoverPopup.remove(); });
  };
  hover('airports', p => `<b>${esc(p.code)}</b> ${esc(city(p.code))}`);
  hover('routes-hit', p => `${p.dir === 'ba' ? `${esc(p.b)} → ${esc(p.a)}` : `${esc(p.a)} ${p.dir === 'ab' ? '→' : '↔'} ${esc(p.b)}`} · ${plural(p.n, 'vol', 'vols')}`);

  // One click handler: the airport wins over the route under it, empty sea or land closes the panel
  mapgl.on('click', e => {
    const hit = mapgl.queryRenderedFeatures(e.point, { layers: ['airports', 'routes-hit'] });
    const ap = hit.find(f => f.layer.id === 'airports'), rt = hit.find(f => f.layer.id === 'routes-hit');
    hoverPopup.remove();
    if (ap) showAirportPanel(ap.properties.code);
    else if (rt) showRoutePanel(rt.properties.key);
    else closeMapPanel();
  });

  // The style is inline, so "load" can come very early: also accept "styledata" and "idle"
  const ready = () => {
    if (mapReady || !mapgl.isStyleLoaded()) return;
    mapReady = true;
    const q = mapReadyQueue; mapReadyQueue = [];
    q.forEach(fn => fn());
  };
  ['load', 'styledata', 'idle'].forEach(ev => mapgl.on(ev, ready));
  // Events can be missed when the page is in the background: check a few times as well
  let tries = 0;
  const poll = setInterval(() => { ready(); if (mapReady || ++tries > 100) clearInterval(poll); }, 100);
  return true;
}
function whenMapReady(fn) {
  if (mapReady || (mapgl && mapgl.isStyleLoaded())) { mapReady = true; fn(); }
  else mapReadyQueue.push(fn);
}

let mapYear = '';   // '' = every year
function mapFlights() { return mapYear ? flights.filter(f => f.date.startsWith(mapYear)) : flights; }
// Pairs of airports on the map; the history (no dates) shows only when every year is on the map
function mapLegsAll() { return Object.values(legMap(mapFlights(), !mapYear)).filter(l => AIRPORTS[l.a] && AIRPORTS[l.b]); }
function usedAirports() {
  return [...new Set(mapLegsAll().flatMap(l => [l.a, l.b]))];
}

function fitMap(force) {
  if (!mapgl) return;
  const codes = usedAirports();
  const key = [...codes].sort().join(',');
  if (!force && key === fittedFor) return;
  fittedFor = key;
  if (!codes.length) { mapgl.jumpTo({ center: [15, 45], zoom: 2.5 }); return; }
  if (codes.length === 1) { const a = AIRPORTS[codes[0]]; mapgl.easeTo({ center: [a.lon, a.lat], zoom: 5 }); return; }
  const lons = codes.map(c => AIRPORTS[c].lon), lats = codes.map(c => AIRPORTS[c].lat);
  const wide = window.innerWidth > 768 && !$('map-panel').hidden;
  mapgl.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: window.innerWidth <= 560 ? 24 : { top: 50, left: 50, bottom: 50, right: wide ? 380 : 50 }, maxZoom: 5, duration: force ? 800 : 0
  });
}

function renderMap() {
  renderMapHeader();
  if (!mapgl && !initMap()) {
    $('map').innerHTML = '<div class="empty-state"><p>La carte ne peut pas s\'afficher sur cet appareil (WebGL indisponible ou pas de connexion internet).</p></div>';
    return;
  }
  mapgl.resize();
  whenMapReady(() => {
    const p = mapPaint();
    // Colors follow the theme
    mapgl.setPaintProperty('ocean', 'background-color', p.ocean);
    mapgl.setPaintProperty('countries-fill', 'fill-color', ['match', ['get', 'status'], 'visited', p.visited, 'stopover', p.stopover, p.land]);
    mapgl.setPaintProperty('countries-line', 'line-color', ['match', ['get', 'status'], 'visited', p.visitedLine, p.landLine]);
    mapgl.setPaintProperty('stopover-line', 'line-color', p.stopoverLine);
    mapgl.setPaintProperty('airports', 'circle-color', ['case', ['boolean', ['feature-state', 'main'], false], p.markerOn, p.marker]);
    mapgl.setPaintProperty('airports', 'circle-stroke-color', p.markerLine);
    mapgl.setPaintProperty('airports', 'circle-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.3, 1]);
    mapgl.setPaintProperty('airports', 'circle-stroke-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.3, 1]);
    mapgl.setPaintProperty('routes', 'line-color', ['case', ['boolean', ['feature-state', 'on'], false], p.routeOn, p.route]);
    mapgl.setPaintProperty('routes', 'line-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.12, ['boolean', ['feature-state', 'on'], false], 1, 0.8]);
    mapgl.setPaintProperty('route-arrows', 'icon-color', ['case', ['boolean', ['feature-state', 'on'], false], p.routeOn, p.route]);
    mapgl.setPaintProperty('route-arrows', 'icon-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.15, 1]);

    // Countries with the passport rules
    const info = countryInfo(), status = {};
    info.visited.forEach(r => { status[r.cc] = 'visited'; });
    info.stopover.forEach(r => { status[r.cc] = 'stopover'; });
    mapgl.getSource('countries').setData(worldGeoJSON(status));

    // One line per pair of airports, both directions together. A loop (local flights) has no line.
    const legs = mapLegsAll();
    const lines = legs.filter(l => l.a !== l.b);
    routeKeys = new Set(lines.map(l => l.key));
    mapgl.getSource('routes').setData({
      type: 'FeatureCollection',
      features: lines.map(r => {
        const A = AIRPORTS[r.a], B = AIRPORTS[r.b];
        return { type: 'Feature', properties: { key: r.key, a: r.a, b: r.b, n: r.n, dir: legDir(r) },
          geometry: { type: 'LineString', coordinates: greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64).map(([la, lo]) => [lo, la]) } };
      })
    });
    const oneWay = lines.filter(l => legDir(l));
    arrowKeys = new Set(oneWay.map(l => l.key));
    mapgl.getSource('arrows').setData({
      type: 'FeatureCollection',
      features: oneWay.map(l => {
        const [A, B] = legDir(l) === 'ab' ? [AIRPORTS[l.a], AIRPORTS[l.b]] : [AIRPORTS[l.b], AIRPORTS[l.a]];
        const pts = greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64);
        return { type: 'Feature', properties: { key: l.key, bearing: bearingDeg(pts[31], pts[33]) },
          geometry: { type: 'Point', coordinates: [pts[32][1], pts[32][0]] } };
      })
    });

    const counts = {};
    legs.forEach(l => { counts[l.a] = (counts[l.a] || 0) + l.n; if (l.b !== l.a) counts[l.b] = (counts[l.b] || 0) + l.n; });
    airportCodes = new Set(usedAirports());
    mapgl.getSource('airports').setData({
      type: 'FeatureCollection',
      features: [...airportCodes].sort((a, b) => counts[a] - counts[b]).map(code => ({
        type: 'Feature', properties: { code, n: counts[code] },
        geometry: { type: 'Point', coordinates: [AIRPORTS[code].lon, AIRPORTS[code].lat] }
      }))
    });

    fitMap(false);
    if (mapSelection) reopenMapPanel(); else applyHighlight();
  });
}

// ─── Map tab: header, year filter and the four extreme airports ───
const EXT_LABEL = { n: 'Le plus au nord', s: 'Le plus au sud', e: 'Le plus à l\'est', w: 'Le plus à l\'ouest' };
// The farthest airports in each direction that have an IATA code and scheduled flights (OurAirports, November 2026)
const EXT_MAX = {
  n: { code: 'LYR', city: 'Longyearbyen', lat: 78.2461, lon: 15.4656 },
  s: { code: 'USH', city: 'Ushuaia', lat: -54.8433, lon: -68.2958 },
  e: { code: 'MFJ', city: 'Moala, Fidji', lat: -18.5667, lon: 179.951 },
  w: { code: 'TVU', city: 'Taveuni, Fidji', lat: -16.6906, lon: -179.877 }
};
// How far the record of one direction is from the farthest possible airport
function extRecordNote(k, a) {
  const m = EXT_MAX[k];
  const gap = { n: m.lat - a.lat, s: a.lat - m.lat, e: m.lon - a.lon, w: a.lon - m.lon }[k];
  const deg = v => { const t = Math.abs(v).toFixed(1); return t === '180.0' ? '179.9' : t; };   // 179.95 shows as 179.9, not 180.0
  const where = k === 'n' || k === 's' ? `${deg(m.lat)}°&nbsp;${m.lat >= 0 ? 'N' : 'S'}` : `${deg(m.lon)}°&nbsp;${m.lon >= 0 ? 'E' : 'O'}`;
  const left = gap <= 0.05 ? 'record atteint !'
    : k === 'n' || k === 's' ? `encore ${gap.toFixed(1)}°, environ ${fmtInt(Math.round(gap * 111.2 / 10) * 10)}&nbsp;km`
    : `encore ${gap.toFixed(1)}° de longitude`;
  // Share of the way from the equator (north, south) or the Greenwich meridian (east, west) to the possible record
  const done = { n: a.lat / m.lat, s: a.lat / m.lat, e: a.lon / m.lon, w: a.lon / m.lon }[k];
  const pct = Math.max(0, Math.min(100, Math.round(done * 100)));
  const from = k === 'n' || k === 's' ? 'l\'équateur' : 'Greenwich';
  return `<span class="ext-max">
      <span class="ext-pct"><b>${pct} %</b> du chemin depuis ${from}</span>
      <span class="ext-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
      Record possible : ${esc(m.code)}, ${esc(m.city)}<span class="ext-left">${where} · ${left}</span></span>`;
}
function renderMapHeader() {
  const aps = usedAirports();
  const nRoutes = mapLegsAll().length;
  const info = countryInfo();
  // The country count is for the whole logbook, so it is shown only when every year is on the map
  $('map-summary').textContent = `${plural(aps.length, 'aéroport', 'aéroports')} · ${plural(nRoutes, 'trajet', 'trajets')}${mapYear ? ' en ' + mapYear : ' · ' + plural(info.visited.length, 'pays visité', 'pays visités')}`;
  const years = [...new Set(flights.map(f => f.date.slice(0, 4)))].sort().reverse();
  if (mapYear && !years.includes(mapYear)) mapYear = '';
  $('map-years').hidden = !years.length;
  $('map-years').innerHTML = ['', ...years].map(y => `<button type="button" class="pill${y === mapYear ? ' on' : ''}" data-map-year="${esc(y)}" aria-pressed="${y === mapYear}">${y ? esc(y) : hasHistory() ? 'Tout, historique compris' : 'Toutes les années'}</button>`).join('');
  pillsInView($('map-years'));

}

function focusAirport(code) {
  const ap = AIRPORTS[code];
  if (!ap || !mapgl) return;
  showAirportPanel(code);
  const wide = window.innerWidth > 768;
  whenMapReady(() => mapgl.easeTo({ center: [ap.lon, ap.lat], zoom: Math.max(mapgl.getZoom(), 4), offset: wide ? [-180, 0] : [0, -Math.round(window.innerHeight * 0.2)], duration: 900 }));   // offset: keep the airport visible beside the panel
  if (!wide) $('map-container').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Frames one route, with room for the side panel (or the bottom sheet on a phone)
function focusRoute(key) {
  const [a, b] = key.split('-').map(c => AIRPORTS[c]);
  if (!a || !b || !mapgl) return;
  whenMapReady(() => {
    const wide = window.innerWidth > 768;
    let pad;
    if (wide) pad = { top: 60, left: 60, bottom: 60, right: $('map-panel').offsetWidth + 60 };
    else {
      // The map is brought under the header; the bottom sheet covers its lower part
      const mapTop = document.querySelector('header').offsetHeight + 8;
      const covered = mapTop + $('map').offsetHeight - (window.innerHeight - $('map-panel').offsetHeight);
      pad = { top: 40, left: 30, right: 30, bottom: Math.max(30, covered + 30) };
    }
    if (a === b) { mapgl.easeTo({ center: [a.lon, a.lat], zoom: 7, offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 900 }); return; }
    // A route across the 180° meridian is framed the short way round
    let lonB = b.lon;
    if (lonB - a.lon > 180) lonB -= 360; else if (a.lon - lonB > 180) lonB += 360;
    mapgl.fitBounds([[Math.min(a.lon, lonB), Math.min(a.lat, b.lat)], [Math.max(a.lon, lonB), Math.max(a.lat, b.lat)]],
      { padding: pad, maxZoom: 7, duration: 900 });
  });
}

// Dims everything not linked to the selected airport or route
function applyHighlight() {
  if (!mapgl || !mapReady) return;
  const sel = mapSelection;
  const linked = new Set();
  if (sel?.type === 'airport') {
    linked.add(sel.code);
    routeKeys.forEach(k => { const [a, b] = k.split('-'); if (a === sel.code) linked.add(b); if (b === sel.code) linked.add(a); });
  } else if (sel?.type === 'route') sel.key.split('-').forEach(c => linked.add(c));
  routeKeys.forEach(k => {
    const on = !!sel && (sel.type === 'airport' ? k.split('-').includes(sel.code) : k === sel.key);
    mapgl.setFeatureState({ source: 'routes', id: k }, { on, dim: !!sel && !on });
    if (arrowKeys.has(k)) mapgl.setFeatureState({ source: 'arrows', id: k }, { on, dim: !!sel && !on });
  });
  airportCodes.forEach(code => {
    const on = !sel || linked.has(code);
    const main = !!sel && (sel.type === 'airport' ? code === sel.code : linked.has(code));
    mapgl.setFeatureState({ source: 'airports', id: code }, { dim: !on, main });
  });
}

// ─── Side panel (bottom sheet on a phone) ───
function flightRows(list, here) {
  return `<ul class="mp-flights">${list.map(f => {
    const code = c => `<span class="${c === here ? 'mp-here' : ''}">${esc(c)}</span>`;
    return `<li><button type="button" data-flight="${esc(f.id)}">
      <span class="mp-date">${formatDate(f.date)}</span>
      <span class="mp-route">${code(f.from)} → ${code(f.to)}</span>
      <span class="mp-meta">${esc([f.airline, f.flightNumber].filter(Boolean).join(' · '))}</span>
    </button></li>`;
  }).join('')}</ul>`;
}
const byDateDesc = (a, b) => (b.date + b.departureTime).localeCompare(a.date + a.departureTime);

// ─── Remembered flights shaped like dated ones ───
// Dated and remembered flights share the same displays (Journal, Mes vols, flight sheet): what is not known stays empty.
// A remembered flight can carry its aircraft (type and registration) when Arnaud remembers it.
// A remembered trip whose year is a range ("entre 1995 et 2000") and whose flights have no year of their own:
// those flights get their own section, "1995-2000", placed right after its first year (between 1995 and 1996).
// The Journal does the same for the trip, unless some of its flights are dated: it then stays in its year.
function tripPeriod(t) {
  if (!t || t.legs.some(l => l.year || l.date)) return null;
  const r = /(\d{4})\D+(\d{4})/.exec(t.when || '');
  return r && r[1] < r[2] ? { label: `${r[1]}-${r[2]}`, start: r[1], end: r[2] } : null;
}
const routeKm = (a, b) => routes.find(r => routeKey(r.from, r.to) === routeKey(a, b))?.distKm || getDistance(a, b) || 0;
function memFlight(ti, li) {
  const t = memoryTrips[ti], l = t?.legs[li];
  if (!l) return null;
  const P = !l.date && !l.year ? tripPeriod(t) : null;
  const year = P ? P.label : String(l.date ? l.date.slice(0, 4) : l.year || t.year);
  return {
    memory: true, ti, li, id: '', from: l.from, to: l.to, airline: l.airline || '', flightNumber: '',
    date: l.date || '', year, month: l.date ? +l.date.slice(5, 7) : l.month || null,
    // A leg without its own year shows the trip's words ("entre 1995 et 2000")
    when: l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${year}`,
    yearShort: (r => r ? `${r[1]}-${r[2]}` : year)(!l.date && !l.year && /(\d{4})\D+(\d{4})/.exec(t.when || '')),
    // Sort key only (never shown): a period (2014-2019) sorts after every flight of its first year (2014), before the next year
    sortDate: l.date || (P ? `${P.start}-12-99` : `${year}-${String(l.month || 6).padStart(2, '0')}-15`),
    connection: !!l.connection, departureTime: '', arrivalTime: '', schedDep: '', schedArr: '', arrivalDate: null, durationMin: null,
    seat: '', aircraftType: l.aircraftType || '', registration: l.registration || '', cabinClass: '', historic: l.historic || '', coTravelers: '', notes: '', photo: null, real: null,
    distKm: routeKm(l.from, l.to)
  };
}
const allMemFlights = () => memoryTrips.flatMap((t, ti) => t.legs.map((_, li) => memFlight(ti, li)));
const flightYear = f => f.year || f.date.slice(0, 4);
const flightWhen = f => f.memory ? f.when : formatDate(f.date);
// The trip a flight belongs to, as the Journal shows it (dated trips, remembered trips, mixed trips)
function journalTripOf(f) {
  const all = [...buildTrips(), ...memoryJournalTrips()];
  return all.find(t => t.flights.some(x => f.memory ? x.memory && x.ti === f.ti && x.li === f.li : !x.memory && x.id === f.id)) || null;
}
function openJournalTripOf(f) {
  const t = journalTripOf(f);
  if (!t) return;
  const key = tripKey(t);
  openTrips.add(key);
  journalYear = t.year || t.start.slice(0, 4);
  showView('journal');
  requestAnimationFrame(() => document.querySelector(`#journal .j-trip[data-trip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' }));
}
// A dated flight followed by a connection (the next dated flight, as in the Journal)
function datedConnection(f) {
  const sorted = [...flights].sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  return isConnection(f, sorted[sorted.indexOf(f) + 1]);
}
// Remembered flights (history) on a route or at an airport, most recent first; a click opens the trip in the Journal
function memoryLegs(test, year = mapYear) {
  const out = [];
  memoryTrips.forEach((t, ti) => t.legs.forEach((l, li) => {
    const y = !l.date && !l.year && tripPeriod(t) ? tripPeriod(t).label : String(l.date ? l.date.slice(0, 4) : l.year || t.year);
    if (test(l) && (!year || year === y)) out.push({ t, l, ti, li, sort: l.date || `${y}-${String(l.month || 0).padStart(2, '0')}` });
  }));
  return out.sort((a, b) => b.sort.localeCompare(a.sort));
}
function memoryRows(items, here) {
  return `<ul class="mp-flights">${items.map(({ t, l, ti, li }) => {
    const code = c => `<span class="${c === here ? 'mp-here' : ''}">${esc(c)}</span>`;
    const when = l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${l.year || t.year}`;
    return `<li><button type="button" data-mem="${ti}:${li}">
      <span class="mp-date">${esc(when)}</span>
      <span class="mp-route">${code(l.from)} → ${code(l.to)}</span>
      <span class="mp-meta">${esc(l.airline || '')}${l.airline ? ' · ' : ''}<span class="memo-tag">de mémoire</span></span>
    </button></li>`;
  }).join('')}</ul>`;
}
// Opens a remembered trip in the Journal, unfolded
function openMemoryTrip(key, year) {
  openTrips.add(key);
  journalYear = year || '';
  showView('journal');
  requestAnimationFrame(() => document.querySelector(`#journal .j-trip[data-trip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' }));
}

function openMapPanel(html, sel) {
  mapSelection = sel;
  const p = $('map-panel');
  $('map-panel-body').innerHTML = html;
  const wasHidden = p.hidden;
  p.hidden = false;
  document.body.classList.add('sheet-open');
  $('map-panel-body').scrollTop = 0;
  applyHighlight();
  // On a phone the panel covers the bottom of the screen: bring the map to the top so the highlight stays visible
  if (wasHidden && window.innerWidth <= 768) {
    const top = $('map-container').getBoundingClientRect().top - document.querySelector('header').offsetHeight - 8;
    if (Math.abs(top) > 40) window.scrollBy({ top, behavior: 'smooth' });
  }
}
function closeMapPanel() {
  if ($('map-panel').hidden && !mapSelection) return;
  $('map-panel').hidden = true;
  document.body.classList.remove('sheet-open');
  mapSelection = null;
  applyHighlight();
}
function reopenMapPanel() {
  const s = mapSelection;
  if (s.type === 'airport' && airportCodes.has(s.code)) showAirportPanel(s.code);
  else if (s.type === 'route' && routeKeys.has(s.key)) showRoutePanel(s.key);
  else closeMapPanel();
}

function showAirportPanel(code) {
  const ap = AIRPORTS[code];
  if (!ap) return;
  const list = flights.filter(f => f.from === code || f.to === code).sort(byDateDesc);
  showAirportPanelHistory(code, ap, list);
}

// Airport panel (both logbooks): passages and links, history included; dated and remembered flights below
function showAirportPanelHistory(code, ap, list) {
  const legs = Object.values(legMap(mapYear ? mapFlights() : flights, !mapYear)).filter(l => l.a === code || l.b === code);
  const passages = legs.reduce((s, l) => s + l.n, 0);
  const hist = legs.reduce((s, l) => s + (l.n - l.flights), 0);
  const links = legs.map(l => {
    const here = l.a === code, loop = l.a === l.b;
    return { o: here ? l.b : l.a, n: l.n, key: l.key, loop, unk: l.unk,
      out: loop ? l.n : here ? l.ab : l.ba, inn: loop ? l.n : here ? l.ba : l.ab };
  }).sort((a, b) => b.n - a.n);
  const known = links.every(x => !x.unk);
  const deps = links.reduce((s, x) => s + x.out, 0), arrs = links.reduce((s, x) => s + x.inn, 0);
  // Airlines: the Excel list for this airport, plus the detailed flights (with their count)
  const alCount = {};
  list.forEach(f => { if (f.airline) alCount[f.airline] = (alCount[f.airline] || 0) + 1; });
  const als = [...new Set([...(airportAirlines[code] || []), ...Object.keys(alCount)])];
  const arrow = x => x.loop || !x.out === !x.inn ? '' : x.out ? '→ ' : '← ';
  openMapPanel(`
    <div class="mp-photo" data-airport-photo="${esc(code)}"></div>
    <div class="mp-head">
      <div class="mp-code">${esc(code)}</div>
      <div>
        <div class="mp-title">${esc(ap.name)}</div>
        <div class="mp-sub">${countryFlag(ap.country)} ${esc(ap.city)}, ${esc(countryName(ap.country))}</div>
      </div>
    </div>
    <div class="mp-stats">
      <div><b>${fmtInt(passages)}</b><span>${passages > 1 ? 'passages' : 'passage'}</span></div>
      ${known ? `<div><b>${fmtInt(deps)}</b><span>${deps > 1 ? 'départs' : 'départ'}</span></div>
      <div><b>${fmtInt(arrs)}</b><span>${arrs > 1 ? 'arrivées' : 'arrivée'}</span></div>`
      : `<div><b>${links.length}</b><span>${links.length > 1 ? 'liaisons' : 'liaison'}</span></div>
      <div><b>${list.length}</b><span>${list.length > 1 ? 'vols saisis' : 'vol saisi'}</span></div>`}
    </div>
    ${hist ? `<div class="mp-note">Dont ${plural(hist, 'vol', 'vols')} de l'historique, sans date${historyUntil ? ` (jusqu'au ${formatDate(historyUntil)})` : ''}.</div>`
      : list.length ? `<div class="mp-note">${list.length > 1 ? `Premier passage le ${formatDate(list[list.length - 1].date)}, dernier le ${formatDate(list[0].date)}.` : `Passage le ${formatDate(list[0].date)}.`}</div>` : ''}
    <div class="mp-label">${plural(links.length, 'liaison', 'liaisons')}${links.some(x => arrow(x)) ? ' · → départ seulement, ← arrivée seulement' : ''}</div>
    <div class="mp-chips">${links.map(x => x.loop
      ? `<span class="mp-chip"><b>${esc(code)}</b> vols locaux <span>×${x.n}</span></span>`
      : `<button type="button" class="mp-chip" data-route="${esc(x.key)}"><b>${arrow(x)}${esc(x.o)}</b> ${esc(city(x.o))} <span>×${x.n}</span></button>`).join('')}</div>
    ${als.length ? `<div class="mp-label">${plural(als.length, 'compagnie', 'compagnies')}</div>
    <div class="mp-chips">${als.map(a => `<span class="mp-chip mp-chip-static">${esc(a)}${alCount[a] ? ` <span>×${alCount[a]}</span>` : ''}</span>`).join('')}</div>` : ''}
    ${list.length ? `<div class="mp-label">${hasHistory() ? 'Vols datés' : 'Vols'}</div>${flightRows(list, code)}` : ''}
    ${(m => m.length ? `<div class="mp-label">Vols de mémoire</div>${memoryRows(m, code)}` : '')(memoryLegs(l => l.from === code || l.to === code))}`, { type: 'airport', code });
  loadAirportPhoto(code);
}

// Airlines of a pair of airports, history included: known, deduced, or unknown
function routeAirlinesNote(leg) {
  if (!leg) return '';
  const list = Object.entries(leg.al).sort((p, q) => q[1].n - p[1].n);
  if (!list.length) return '';
  const known = list.reduce((s, [, v]) => s + v.n, 0);
  const est = list.some(([, v]) => v.est);
  const names = list.map(([name, v]) => list.length > 1 || known < leg.n ? `${esc(name)} ×${v.n}` : esc(name)).join(', ');
  const hr = routes.find(r => routeKey(r.from, r.to) === leg.key && (r.airline || r.airlineMix));
  const common = hr && (AA => { const a = AA[hr.from] || [], b = AA[hr.to] || []; return a.filter(x => b.includes(x)).length === 1; })(airportAirlines);
  const deduced = list.some(([, v]) => v.ded);
  const remembered = routes.some(r => routeKey(r.from, r.to) === leg.key && (r.known || []).some(k => k.airline));
  const why = !deduced ? (remembered ? ' (de mémoire)' : '') : !hr ? '' : !est ? ' (déduite de l\'Excel : la seule possible)'
    : common ? ' (probable : seule compagnie commune aux deux aéroports dans l\'Excel)'
    : ' (probable, par élimination : dans l\'Excel, aucun autre trajet de ces aéroports ne peut l\'expliquer)';
  return `<div class="mp-note">${list.length > 1 ? 'Compagnies' : 'Compagnie'} : ${names}${why}.${known < leg.n ? ` Inconnue pour ${plural(leg.n - known, 'vol', 'vols')}.` : ''}</div>`;
}
// Years of a pair of airports, when known (remembered or detailed flights)
function routeYearsNote(leg) {
  const ys = Object.entries(leg?.years || {}).sort();
  if (!ys.length) return '';
  const n = ys.reduce((s, [, v]) => s + v, 0);
  return `<div class="mp-note">${ys.length > 1 ? 'Années' : 'Année'} : ${ys.map(([y, v]) => v > 1 ? `${y} ×${v}` : y).join(', ')}${n < leg.n ? ` (connue pour ${plural(n, 'vol', 'vols')} sur ${leg.n})` : ''}.</div>`;
}

// ─── Airport photo: the main image of the airport on Wikidata, served by Wikimedia Commons ───
const airportPhotoCache = new Map();   // IATA code -> Promise of { src, page, credit } or null

function plainText(html) {
  return (new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
}

function fetchAirportPhoto(code) {
  if (airportPhotoCache.has(code)) return airportPhotoCache.get(code);
  const job = (async () => {
    if (!/^[A-Z0-9]{3}$/.test(code)) return null;
    const query = `SELECT ?img WHERE { ?a wdt:P238 "${code}" ; wdt:P18 ?img . } LIMIT 1`;
    const r = await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, { headers: { Accept: 'application/sparql-results+json' } });
    if (!r.ok) return null;
    const url = (await r.json())?.results?.bindings?.[0]?.img?.value;
    if (!url) return null;
    const file = decodeURIComponent(url.split('/').pop());
    const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url%7Cextmetadata'
      + '&iiurlwidth=800&iiextmetadatafilter=Artist%7CLicenseShortName&titles=' + encodeURIComponent('File:' + file);
    const m = await fetch(api);
    if (!m.ok) return null;
    const info = Object.values((await m.json())?.query?.pages || {})[0]?.imageinfo?.[0];
    const src = info?.thumburl || info?.url;
    if (!src || !/^https:\/\/[a-z.]*wikimedia\.org\//.test(src)) return null;
    const page = /^https:\/\/commons\.wikimedia\.org\//.test(info.descriptionurl || '') ? info.descriptionurl : 'https://commons.wikimedia.org';
    const artist = plainText(info.extmetadata?.Artist?.value), license = plainText(info.extmetadata?.LicenseShortName?.value);
    return { src, page, credit: [artist, license].filter(Boolean).join(' · ') };
  })().catch(() => null);
  airportPhotoCache.set(code, job);
  // A failed lookup may be retried later (for example after a network error)
  job.then(res => { if (!res) setTimeout(() => airportPhotoCache.delete(code), 60000); });
  return job;
}

async function loadAirportPhoto(code) {
  const box = () => document.querySelector(`#map-panel-body [data-airport-photo="${code}"]`);
  if (!box()) return;
  const res = await fetchAirportPhoto(code);
  const el = box();
  if (!el) return;
  if (!res) { el.remove(); return; }
  const img = new Image();
  img.alt = `Photo de l'aéroport ${code}`;
  img.onload = () => el.classList.add('loaded');
  img.onerror = () => el.remove();
  img.src = res.src;
  const credit = document.createElement('a');
  credit.className = 'credit';
  credit.href = res.page; credit.target = '_blank'; credit.rel = 'noopener';
  credit.textContent = `Photo : ${res.credit || 'auteur inconnu'} · Wikimedia Commons`;
  el.replaceChildren(img, credit);
}

// Route panel: aircraft seen and punctuality, both directions together
function routePunctNote(list) {
  const types = [...new Set(list.map(f => f.aircraftType).filter(Boolean))];
  const S = punctStats(list);
  return (types.length ? `<div class="mp-note">${types.length > 1 ? 'Avions' : 'Avion'} : ${esc(types.join(', '))}.</div>` : '')
    + (S.nArr ? `<div class="mp-note">Ponctualité (${plural(S.nArr, 'vol', 'vols')} avec trajet réel) : arrivée ${signMin(S.arr)} en moyenne, ${S.onTime} sur ${S.nArr} à l'heure.</div>` : '');
}
function showRoutePanel(key) {
  const [a, b] = key.split('-');
  const list = flights.filter(f => routeKey(f.from, f.to) === key).sort(byDateDesc);
  const hist = mapYear ? 0 : routes.filter(r => routeKey(r.from, r.to) === key).reduce((s, r) => s + r.count, 0);
  if (!list.length && !hist) return closeMapPanel();
  const total = list.length + hist;
  const km = routes.find(r => routeKey(r.from, r.to) === key)?.distKm || getDistance(a, b) || 0;
  const leg = legMap(mapYear ? mapFlights() : flights, !mapYear)[key];
  const dir = leg ? legDir(leg) : '';
  const [x, y] = dir === 'ba' ? [b, a] : [a, b], sign = dir ? '→' : '↔';
  const split = !leg || dir || leg.unk || a === b ? ''
    : `<div class="mp-note">Par sens : ${esc(a)} → ${esc(b)} ${leg.ab} · ${esc(b)} → ${esc(a)} ${leg.ba}${leg.est ? ' (répartition estimée)' : ''}.</div>`;
  // Duration: the mean of the dated flights (real, else planned); without them, estimated from the distance
  const exact = list.map(f => f.durationMin || plannedMin(f)).filter(m => m > 0);
  const dur = exact.length ? fmtDur(Math.round(exact.reduce((s2, m) => s2 + m, 0) / exact.length)) : km ? '≈ ' + fmtDur(Math.round(estFlightMin(km))) : '–';
  openMapPanel(`
    <div class="mp-head"><div class="mp-code mp-code-route">${esc(x)}<span>${sign}</span>${esc(y)}</div></div>
    <div class="mp-sub" style="margin:-4px 0 12px">
      <button type="button" class="mp-link" data-airport="${esc(x)}">${esc(city(x))}</button> ${sign}
      <button type="button" class="mp-link" data-airport="${esc(y)}">${esc(city(y))}</button>
    </div>
    <div class="mp-stats">
      <div><b>${total}</b><span>${total > 1 ? 'vols' : 'vol'}</span></div>
      <div><b>${fmtInt(km)}</b><span>km par vol</span></div>
      <div><b>${dur}</b><span>${exact.length ? (exact.length > 1 ? 'durée moyenne' : 'durée') : 'durée estimée'}</span></div>
    </div>
    ${hist || total > 1 ? `<div class="mp-note">${hist ? `${plural(hist, 'vol', 'vols')} dans l'historique. ` : ''}${total > 1 ? `${fmtInt(km * total)} km en tout.` : ''}</div>` : ''}
    ${dir && a !== b ? `<div class="mp-note">${leg.n > 1 ? 'Toujours' : 'Vol'} dans le sens ${esc(x)} → ${esc(y)}.</div>` : split}
    ${routeAirlinesNote(leg)}
    ${routeYearsNote(leg)}
    ${routePunctNote(list)}
    ${list.length ? `<div class="mp-label">${hasHistory() ? 'Vols datés' : 'Vols'}</div>${flightRows(list)}` : ''}
    ${(m => m.length ? `<div class="mp-label">Vols de mémoire</div>${memoryRows(m)}` : '')(memoryLegs(l => routeKey(l.from, l.to) === key))}`, { type: 'route', key });
}

// ═══════════════════════════════════════
//  JOURNAL
// ═══════════════════════════════════════
// Flights are grouped into trips: a trip starts when leaving home (the most
// used airport) and ends when coming back. A stop left the same day it was
// reached is a connection ("via"), not a destination.
function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000); }
function arrivalDay(f) { return f.arrivalDate || f.date; }
// A connection: the next flight leaves the same airport the same day, or less than 12 hours after landing
// (a connection over midnight, as in Doha from 23:30 to 02:20). Times are local; without them, the same day only.
function isConnection(f, next) {
  if (!next || next.from !== f.to) return false;
  if (next.date === arrivalDay(f)) return true;
  const arr = f.arrivalTime || f.schedArr, dep = next.departureTime || next.schedDep;
  if (!arr || !dep) return false;
  const h = (Date.parse(`${next.date}T${dep}:00Z`) - Date.parse(`${arrivalDay(f)}T${arr}:00Z`)) / 3600000;
  return h >= 0 && h < 12;
}

// Home is a city, and it can change over the years (Arnaud: Paris, then Oslo): the city most used by the dated
// flights within a year around a given day. Its airports (CDG and ORY for Paris) all count as home.
function homeCityAt(date, sorted) {
  // The homes written in the logbook come first: the last one that started before this day
  if (homes.length) {
    const h = [...homes].reverse().find(x => x.from <= date) || homes[0];
    return city(h.airport);
  }
  const t = Date.parse(date + 'T12:00:00Z'), counts = {};
  sorted.forEach(f => {
    if (Math.abs(Date.parse(f.date + 'T12:00:00Z') - t) > 365 * 864e5) return;
    [f.from, f.to].forEach(c => { const k = city(c); counts[k] = (counts[k] || 0) + 1; });
  });
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}
function buildTrips() {
  const inMemory = flightsInMemoryTrips();
  const sorted = flights.filter(f => !inMemory.has(f.id)).sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  const homeOf = new Map(sorted.map(f => [f, homeCityAt(f.date, sorted)]));
  const isHome = (code, f) => city(code) === homeOf.get(f);
  const trips = [];
  let cur = null;
  sorted.forEach(f => {
    const last = cur && cur[cur.length - 1];
    if (!last || isHome(last.to, last) || isHome(f.from, f) || daysBetween(arrivalDay(last), f.date) > 45) { cur = []; trips.push(cur); }
    cur.push(f);
  });
  return trips.map(list => {
    const homeCity = homeOf.get(list[0]);
    const places = [], via = [], stops = [];
    list.forEach((f, i) => {
      if (city(f.to) === homeCity) return;
      const next = list[i + 1];
      const transit = isConnection(f, next);
      const name = city(f.to);
      if (transit) { if (!via.includes(name)) via.push(name); }
      else if (!places.includes(name)) { places.push(name); stops.push(f.to); }
    });
    if (!places.length) list.forEach(f => { if (city(f.from) !== homeCity && !places.includes(city(f.from))) { places.push(city(f.from)); stops.push(f.from); } });
    const finalVia = via.filter(v => !places.includes(v));
    const countries = [...new Set(stops.map(c => AIRPORTS[c]?.country).filter(Boolean))];
    const people = [...new Set(list.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(Boolean)))];
    return {
      flights: list, places, via: finalVia, countries, people,
      start: list[0].date, end: arrivalDay(list[list.length - 1]),
      km: list.reduce((s, f) => s + (f.distKm || 0), 0)
    };
  });
}

// ─── Trip sheets (voyages.json): the hotels, the highlights and the story of a trip, flown or not ───
// Kept apart from the logbooks, in one file for every traveler. The "Voyages" tab reads them; the recap, its video and its book take
// the titles and the maps. No figure and no rank does (they all start from buildTrips). Without the file, the tab is the Journal, as before.
//   { schema: 1, heritage: [{ id (number of the World Heritage list), name, year (of inscription), country }],
//     trips: [{ id, title, start, end, keys: [flightKeyOf of its flights], or without a flight: by (car, train, bus, boat),
//       from: { place, at, country } (where it starts and ends, without a flight),
//       people: { traveler id: [the others, as this logbook names them] }, story, notes: { traveler id: text },
//       roads: [{ by, line (encoded polyline) }], points: [{ name, at }] (other places of the map),
//       plan: { box: [south, west, north, east], water, parks, rivers, streets: [shapes] } (what the map is drawn on, for a region
//         without coast or border; a shape is one or more encoded polylines with a space between them),
//       stops: [{ id, place, at: [lat, lon], country, from, to, stay: { kind, name, at (a hotel only) },
//         plan: the same as above, for the town, around: for its surroundings (plan.js draws them),
//         moments: [{ date, what, note, unesco: id in heritage, spot: { name, at } (its place on the map) }], notes: { traveler id: text } }] }] }
// Never an address in words: a place is a town. For a private home (family, friends) its position keeps two decimals, about 1 km.
const SHEET_FILE = 'voyages.json', SHEET_CACHE = 'carnet_voyages';
let sheets = null;   // null: no file, the tab stays the Journal
let heritage = new Map();   // the World Heritage sites named by the trips: id -> { id, name, year, country }
const STAY_KIND = { hotel: ['🏨', 'Hôtel'], rental: ['🏡', 'Location'], family: ['👪', 'Chez la famille'], friends: ['👋', 'Chez des amis'], boat: ['⛴️', 'À bord'] };
const TRIP_BY = { car: ['🚗', 'en voiture'], train: ['🚆', 'en train'], bus: ['🚌', 'en bus'], boat: ['⛴️', 'en bateau'], plane: ['✈️', 'en avion'] };

// Activities in the order of their dates. One without a date stays behind the one it follows, and a same day keeps its order
function byDay(list, dateOf) {
  let day = '';
  return list.map((x, i) => ({ x, i, day: (day = dateOf(x) || day) })).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.i - b.i)).map(o => o.x);
}
function readSheets(doc) {
  const text = x => (typeof x === 'string' ? x.trim() : ''), list = x => (Array.isArray(x) ? x : []), day = d => (/^\d{4}-\d\d-\d\d$/.test(d) ? d : '');
  const at = p => (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 85 && Math.abs(p[1]) <= 180 ? p : null);
  const country = c => (/^[A-Z]{2}$/.test(c) ? c : ''), where = x => ({ place: text(x?.place), at: at(x?.at), country: country(x?.country) });
  const notes = n => Object.fromEntries(Object.entries(n || {}).map(([id, x]) => [id, text(x)]).filter(([, x]) => x));
  heritage = new Map(list(doc?.heritage).filter(h => Number.isInteger(h?.id) && text(h.name))
    .map(h => [h.id, { id: h.id, name: text(h.name), year: Number.isInteger(h.year) ? h.year : null, country: country(h.country) }]));
  sheets = !Array.isArray(doc?.trips) ? null : doc.trips.map(t => ({
    id: text(t?.id), title: text(t?.title), start: day(t?.start), end: day(t?.end), by: list(t?.keys).length ? 'plane' : TRIP_BY[t?.by] ? t.by : 'car', story: text(t?.story),
    keys: list(t?.keys).map(text).filter(Boolean), from: text(t?.from?.place) ? where(t.from) : null,
    people: Object.fromEntries(Object.entries(t?.people || {}).map(([id, p]) => [id, list(p).map(text).filter(Boolean)])),
    notes: notes(t?.notes), points: list(t?.points).map(p => ({ name: text(p?.name), at: at(p?.at) })).filter(p => p.name && p.at),
    roads: list(t?.roads).map(r => ({ by: TRIP_BY[r?.by] ? r.by : 'car', pts: decodeLine(text(r?.line)) })).filter(r => r.pts.length > 1),
    plan: readPlan(t?.plan),
    stops: list(t?.stops).map(s => ({
      id: text(s?.id), ...where(s), from: day(s?.from), to: day(s?.to), notes: notes(s?.notes),
      stay: s?.stay ? { kind: STAY_KIND[s.stay.kind] ? s.stay.kind : 'hotel', name: text(s.stay.name), at: isHome(s.stay.kind) ? null : at(s.stay.at) } : null, plan: readPlan(s?.plan), around: readPlan(s?.around),
      moments: byDay(list(s?.moments).map(m => ({ date: day(m?.date), what: text(m?.what), note: text(m?.note), unesco: heritage.get(m?.unesco) || null, spot: text(m?.spot?.name) && at(m.spot.at) ? { name: text(m.spot.name), at: m.spot.at } : null })).filter(m => m.what), m => m.date)
    })).filter(s => s.id && s.place)
  })).filter(t => t.id && t.title && t.start && t.end);
}
function readPlan(p) {
  if (!Array.isArray(p?.box) || p.box.length !== 4 || !p.box.every(Number.isFinite) || p.box[0] >= p.box[2] || p.box[1] >= p.box[3]) return null;
  const lines = x => (Array.isArray(x) ? x : []).map(l => String(l).split(' ').map(decodeLine).filter(r => r.length > 1)).filter(l => l.length);
  return { box: p.box, water: lines(p.water), parks: lines(p.parks), rivers: lines(p.rivers), streets: lines(p.streets) };
}
// An encoded polyline (five decimals) as [lat, lon] points
function decodeLine(line) {
  const out = [], v = [0, 0];
  for (let i = 0, k = 0; i < line.length; k ^= 1) {
    let b, shift = 0, x = 0;
    do { b = line.charCodeAt(i++) - 63; x |= (b & 31) << shift; shift += 5; } while (b >= 32 && i < line.length);
    v[k] += x & 1 ? ~(x >> 1) : x >> 1;
    if (k) out.push([v[0] / 1e5, v[1] / 1e5]);
  }
  return out;
}
// The same, the other way: points as an encoded polyline
function encodeLine(pts) {
  const last = [0, 0]; let out = '';
  pts.forEach(p => p.forEach((c, k) => {
    const v = Math.round(c * 1e5); let x = v - last[k];
    last[k] = v; x = x < 0 ? ~(x << 1) : x << 1;
    for (; x >= 32; x >>= 5) out += String.fromCharCode((x & 31 | 32) + 63);
    out += String.fromCharCode(x + 63);
  }));
  return out;
}
function cacheSheets(doc) {
  try { if (doc) localStorage.setItem(SHEET_CACHE, JSON.stringify(doc)); else localStorage.removeItem(SHEET_CACHE); } catch (e) {}
}
// Read after the logbook, like the upcoming flights. Without an answer, the copy of this device stays
let sheetsRead = Promise.resolve(false);   // true once the file has been read (or is not there)
function refreshSheets() {
  sheetsRead = queue(() => readDataFile(SHEET_FILE)).then(({ doc }) => {
    readSheets(doc);
    cacheSheets(doc);
    updateCarnetUI();
    if (currentView() === 'journal') renderJournal();
    return true;
  }).catch(() => false);
}
// The dates of a trip of the Journal, when they are known
const tripDates = t => (t.allDated ? [t.dStart, t.dEnd] : t.memory ? null : [t.start, t.end]);
// The sheet of a trip with flights: it names them (the same keys in every logbook)
function sheetOf(t) {
  const keys = new Set(keysOf(t));
  return (keys.size && (sheets || []).find(s => s.people[carnet] && s.keys.some(k => keys.has(k)))) || null;
}
// Every trip of the tab: with flights (and their sheet), remembered, then the sheets without any flight.
// A sheet whose flights are not found any more is shown too, alone: nothing disappears without a word
function journalTrips() {
  // The people named in the sheet were there too, even without a seat on these flights (Papa came by car)
  const flown = [...buildTrips(), ...memoryJournalTrips()].map(t => {
    const sheet = sheetOf(t);
    return { ...t, sheet, people: sheet ? [...new Set([...t.people, ...sheet.people[carnet]])] : t.people };
  });
  const used = new Set(flown.map(t => t.sheet).filter(Boolean));
  const ground = (sheets || []).filter(s => s.people[carnet] && !used.has(s))
    .map(s => ({ ground: true, sheet: s, flights: [], places: [s.title], countries: [...new Set(s.stops.map(x => x.country).filter(Boolean))], people: s.people[carnet], start: s.start, end: s.end, km: 0 }));
  return [...flown, ...ground];
}
// A trip made without any flight (a sheet whose flights are lost is not one)
const isGround = t => !!t.ground && !t.sheet.keys.length;
// The keys of the dated flights of a trip: a sheet names them, a photo too
const keysOf = t => t.flights.filter(f => !f.memory && f.date).map(flightKeyOf);
const dayMonth = d => formatDate(d).slice(0, 5);
function stopHTML(s, t) {
  const nights = s.from && s.to ? daysBetween(s.from, s.to) : 0, [icon, kind] = STAY_KIND[s.stay?.kind] || [];
  return `<li class="j-stop">
    <div class="j-stop-head"><h3>${hasRoadMap(t) && s.at ? `<b class="j-num">${t.stops.indexOf(s) + 1}</b>` : ''}${esc(s.place)}</h3><span>${s.from ? `${dayMonth(s.from)}${s.to && s.to !== s.from ? ` → ${dayMonth(s.to)}` : ''}` : ''}${nights ? ` · ${plural(nights, 'nuit', 'nuits')}` : ''}</span></div>
    ${s.stay ? `<p class="j-stay"><i aria-hidden="true">${icon}</i><span><b>${esc(s.stay.name || kind)}</b></span></p>` : ''}
    ${s.moments.length ? `<ul class="j-moments${s.moments.some(m => m.date) ? '' : ' plain'}">${s.moments.map(m => `<li><time>${m.date ? dayMonth(m.date) : ''}</time><span>${esc(m.what)}${m.unesco ? ` <button type="button" class="j-unesco" title="${esc(m.unesco.name)}, patrimoine mondial depuis ${m.unesco.year || '?'}" aria-label="Patrimoine mondial de l'UNESCO : ${esc(m.unesco.name)}. Voir la liste">UNESCO</button>` : ''}${m.note ? `<small>${esc(m.note)}</small>` : ''}</span></li>`).join('')}</ul>` : ''}
    ${isTownTrip(t) ? '' : planHTML(t, s, 'Plan')}${tripNoteHTML(t, s)}
  </li>`;
}

// ─── World Heritage: the sites seen in the trips of this logbook, each once, the latest seen first ───
function heritageSeen() {
  const seen = new Map();
  journalTrips().filter(t => t.sheet).forEach(t => t.sheet.stops.forEach(s => s.moments.forEach(m => {
    if (!m.unesco) return;
    if (!seen.has(m.unesco.id)) seen.set(m.unesco.id, { ...m.unesco, visits: [] });
    seen.get(m.unesco.id).visits.push({ date: m.date || s.from || t.sheet.start, exact: !!m.date, t });
  })));
  const list = [...seen.values()];
  list.forEach(h => h.visits.sort((a, b) => b.date.localeCompare(a.date)));
  return list.sort((a, b) => b.visits[0].date.localeCompare(a.visits[0].date));
}
function showHeritage() {
  const list = heritageSeen(), countries = new Set(list.map(h => h.country).filter(Boolean)).size;
  showStatPopup('Patrimoine mondial de l\'UNESCO', `<p class="muted" style="margin-bottom:8px">${plural(list.length, 'site vu', 'sites vus')}${countries ? `, ${plural(countries, 'pays', 'pays')}` : ''}. Touche un site pour ouvrir le voyage.</p>
    <ul class="stat-popup-list j-heritage">${list.map(h => `<li${goAttrs('data-trip-go', tripKey(h.visits[0].t))}>
      <span class="stat-popup-rank">${h.country ? countryFlag(h.country) : ''}</span>
      <span><b>${esc(h.name)}</b><small>${h.visits.map(v => `Vu ${v.exact ? `le ${formatDate(v.date)}` : `en ${new Date(v.date + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`}, ${esc(v.t.sheet.title)}`).join('<br>')}${h.year ? `<br>Inscrit en ${h.year}` : ''}</small></span>
    </li>`).join('')}</ul>`);
}
function openTripCard(key) {
  openTrips.add(key);
  journalYear = '';
  showView('journal');
  requestAnimationFrame(() => document.querySelector(`#journal .j-trip[data-trip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' }));
}

// ─── Comments: one text per trip and one per stop, in each logbook, like the notes of a flight ───
const noteDrafts = new Map();   // texts being written, kept when the tab is drawn again
const noteKey = (t, s) => `${carnet}|${t.id}|${s ? s.id : ''}`;
function tripNoteHTML(t, s) {
  const key = noteKey(t, s), text = (s || t).notes[carnet] || '', what = s ? `cette étape, ${s.place}` : 'ce voyage';
  if (noteDrafts.has(key)) return `<div class="j-comment" data-note="${esc(key)}">
    <textarea aria-label="Commentaire sur ${esc(what)}" placeholder="Souvenirs de ${s ? 'cette étape' : 'ce voyage'}…">${esc(noteDrafts.get(key))}</textarea>
    <div class="j-comment-btns"><button type="button" class="btn btn-primary" data-note-do="save">Enregistrer</button><button type="button" class="btn btn-ghost" data-note-do="cancel">Annuler</button></div>
  </div>`;
  return `<div class="j-comment" data-note="${esc(key)}">${text ? `<p class="j-notes">${esc(text)}</p>` : ''}
    <button type="button" class="j-comment-open" data-note-do="edit" aria-label="${text ? 'Modifier le' : 'Ajouter un'} commentaire sur ${esc(what)}">${text ? 'Modifier le commentaire' : '+ Commentaire'}</button>${s ? `<button type="button" class="j-comment-open" data-stop-edit="${esc(t.id)}|${esc(s.id)}">Modifier l'étape</button>` : `<button type="button" class="j-comment-open" data-trip-edit="${esc(t.id)}">Modifier le voyage</button>`}</div>`;
}
async function tripNoteClick(b) {
  const box = b.closest('[data-note]'), key = box.dataset.note, [who, id, n] = key.split('|');
  const find = () => { const t = (sheets || []).find(x => x.id === id); return [t, n === '' ? null : t?.stops.find(x => x.id === n)]; };
  const [t, s] = find();
  if (!t || who !== carnet || (n !== '' && !s)) return;
  const draw = focus => {
    const now = document.querySelector(`[data-note="${CSS.escape(key)}"]`), [t2, s2] = find();
    if (!now || !t2 || who !== carnet) return;
    now.outerHTML = tripNoteHTML(t2, s2);
    if (focus) document.querySelector(`[data-note="${CSS.escape(key)}"] ${focus}`)?.focus();
  };
  if (b.dataset.noteDo === 'edit') { noteDrafts.set(key, (s || t).notes[carnet] || ''); draw('textarea'); return; }
  if (b.dataset.noteDo === 'cancel') { noteDrafts.delete(key); draw('button'); return; }
  const text = box.querySelector('textarea').value.trim();
  box.querySelectorAll('button,textarea').forEach(x => { x.disabled = true; });
  b.textContent = 'Enregistrement…';
  setStatus('busy', 'Enregistrement…');
  try {
    await saveTripNote(t, s, who, text);
    noteDrafts.delete(key);
    setStatus('ok');
    draw('button');
    showToast(text ? 'Commentaire enregistré.' : 'Commentaire retiré.');
  } catch (e) {   // the text stays in the box
    setStatus('error', e.message);
    draw('textarea');
    showToast(`Non enregistré. ${e.message || ''}`, true);
  }
}
// Changes the file as it is now on GitHub: change(doc) edits it in place, what it does not touch stays as it was
function changeSheets(change, message) {
  return queue(async () => {
    for (let tries = 0; ; tries++) {
      const { doc, sha } = await readDataFile(SHEET_FILE);
      if (!Array.isArray(doc?.trips)) throw new StoreError('Le fichier des voyages est absent.', -1);
      change(doc);
      try { await putFile(SHEET_FILE, utf8ToB64(JSON.stringify(doc, null, 2) + '\n'), message, sha); }
      catch (e) {
        if ((e.status === 409 || e.status === 422) && tries < 2) { await new Promise(r => setTimeout(r, 800)); continue; }
        throw e;
      }
      readSheets(doc);
      cacheSheets(doc);
      return;
    }
  });
}
// A trip of the file, or one of its stops
function rawSheet(doc, id, stop) {
  const trip = doc.trips.find(x => x?.id === id), found = stop ? trip?.stops?.find(x => x?.id === stop) : trip;
  if (!found) throw new StoreError('Ce voyage a changé entre-temps : recharge la page.', -1);
  return found;
}
const saveTripNote = (t, s, who, text) => changeSheets(doc => {
  const where = rawSheet(doc, t.id, s?.id), notes = { ...(where.notes || {}) };
  if (text) notes[who] = text; else delete notes[who];
  if (Object.keys(notes).length) where.notes = notes; else delete where.notes;
}, `Voyages : commentaire sur ${t.title}${s ? `, ${s.place}` : ''}`);

// ─── Trips typed by hand: a trip without a flight, then its stops (also the stops of a trip with flights) ───
let editTrip = null, editStop = null, sheetSaving = false;   // ids; null: a new one
const placeFound = {};   // place field -> { text, at, country }: the position found for exactly this text
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';
const placeText = id => $(id).value.trim().replace(/\s+/g, ' ');
function setPlace(id, x) {
  $(id).value = x?.place || '';
  placeFound[id] = x?.at ? { text: x.place, at: x.at, country: x.country } : null;
  $(id + '-list').innerHTML = '';
  placeHint(id);
}
function placeHint(id, msg, cls) {
  const found = placeFound[id]?.text === placeText(id) && placeFound[id];
  setHint(id + '-hint', msg || (found ? `📍 Sur la carte${found.country ? ` : ${countryName(found.country)}` : ''}` : 'Une ville ou un village, jamais une adresse. « Chercher » le place sur la carte (facultatif).'), msg ? cls : found ? 'green' : '');
}
// Only when the button is pressed, only this field: the name of a town goes to Open-Meteo, nothing else
async function searchPlace(id) {
  const name = placeText(id), list = $(id + '-list');
  list.innerHTML = '';
  if (name.length < 2) { placeHint(id, 'Écris d\'abord le nom de la ville.', 'red'); return; }
  if (/\d/.test(name)) { placeHint(id, 'Écris seulement la ville, sans numéro ni adresse.', 'red'); return; }
  placeHint(id, 'Recherche…', 'loading');
  try {
    const r = await fetch(`${GEO}?name=${encodeURIComponent(name)}&count=6&language=fr&format=json`);
    if (!r.ok) throw new Error();
    const found = ((await r.json()).results || []).filter(x => Number.isFinite(x.latitude) && Number.isFinite(x.longitude));
    if (placeText(id) !== name) return;   // typed again meanwhile
    if (!found.length) { placeHint(id, 'Aucune ville trouvée. Tu peux enregistrer sans la carte.', 'red'); return; }
    placeHint(id, 'Choisis la bonne ville :', '');
    list.innerHTML = found.map((x, i) => `<button type="button" data-place="${i}">${countryFlag(x.country_code || '')} <b>${esc(x.name)}</b> <span>${esc([x.admin1, x.country].filter(Boolean).join(', '))}</span></button>`).join('');
    list.onclick = e => {
      const x = found[e.target.closest('[data-place]')?.dataset.place];
      if (!x) return;
      const place = norm(x.name) === norm(name) ? x.name : name;   // the right accents, but never another name ("Florence" stays, not "Firenze")
      $(id).value = place;
      placeFound[id] = { text: place, at: [+x.latitude.toFixed(4), +x.longitude.toFixed(4)], country: /^[A-Z]{2}$/.test(x.country_code) ? x.country_code : '' };
      list.innerHTML = '';
      placeHint(id);
    };
  } catch (e) { placeHint(id, 'La recherche ne répond pas. Tu peux enregistrer sans la carte.', 'red'); }
}
// ─── « Placer sur la carte »: the place of an activity or of the hotel ───
// Only when « Chercher » is pressed: the name typed and a square of about 80 km around the town go to Photon (OpenStreetMap),
// nothing else. The square starts from a rounded position, so it says nothing of where a private home is
const PHOTON = 'https://photon.komoot.io/api/';
const SPOT_KIND = { restaurant: 'restaurant', cafe: 'café', bar: 'bar', pub: 'pub', fast_food: 'restauration rapide', ice_cream: 'glacier', bakery: 'boulangerie', museum: 'musée', gallery: 'galerie', hotel: 'hôtel', guest_house: 'maison d\'hôtes', apartment: 'appartement', attraction: 'attraction', artwork: 'œuvre', viewpoint: 'point de vue', theme_park: 'parc d\'attractions', zoo: 'zoo', aquarium: 'aquarium', park: 'parc', garden: 'jardin', playground: 'aire de jeux', beach: 'plage', castle: 'château', monument: 'monument', memorial: 'mémorial', ruins: 'ruines', archaeological_site: 'site archéologique', theatre: 'théâtre', cinema: 'cinéma', place_of_worship: 'lieu de culte', stadium: 'stade', marketplace: 'marché', mall: 'centre commercial', ferry_terminal: 'embarcadère', station: 'gare', square: 'place', island: 'île', village: 'village', town: 'ville', city: 'ville' };
const spotText = x => x.trim().replace(/\s+/g, ' ');
// A street with its number, on either side: "12 bis, rue des Lilas", "Storgata 12". A number alone is fine ("Pub 7", "Place du 8 Mai")
const STREETS = 'rue|avenue|av|boulevard|bd|allee|chemin|impasse|quai|route|street|st|road|rd|lane|gate|gata|vei|vegen|veien|strasse|via|viale|calle|avenida|rua|ulica|ul';
const looksLikeAddress = x => { const t = norm(x); return new RegExp(`^\\d+\\s*(bis|ter|[a-d])?\\s*,?\\s+(\\S+\\s+)*?(${STREETS}|place|\\S+(gate|gata|vei|vegen|veien|strasse|vagen))\\b`, 'i').test(t) || new RegExp(`(\\b(${STREETS})\\b.*|(gate|gata|vei|vegen|veien|strasse|vagen))\\s+\\d+\\s?[a-d]?(\\s*,.*)?$`, 'i').test(t); };
const stopTown = () => { const f = placeFound['stop-place']; return f?.text === placeText('stop-place') ? f.at : null; };
const spotOf = box => (box?.dataset.name ? { name: box.dataset.name, at: box.dataset.at.split(',').map(Number) } : null);
// box: closed (one button), open (the search), or placed (the name on the map, that can be shortened)
function drawSpot(box, spot, open) {
  if (spot) { box.dataset.name = spot.name; box.dataset.at = spot.at.join(); } else { delete box.dataset.name; delete box.dataset.at; }
  const hotel = box.id === 'stop-stay-spot';
  box.innerHTML = spot
    ? `<div class="spot-on"><span>📍 ${hotel ? 'Sur la carte' : 'Sur la carte :'}</span>${hotel ? '' : `<input type="text" data-spot-name aria-label="Nom sur la carte" maxlength="60" value="${esc(spot.name)}">`}<button type="button" class="btn btn-ghost btn-sm" data-spot-do="drop" aria-label="Retirer de la carte">Retirer</button></div>`
    : !open ? '<button type="button" class="j-comment-open" data-spot-do="open">📍 Placer sur la carte</button>'
      : `<div class="place-row"><input type="text" data-spot-find aria-label="Nom du lieu à chercher" placeholder="${hotel ? 'Le nom de l\'hôtel' : 'ex. Musée des Beaux-Arts'}" maxlength="80" autocomplete="off" value="${hotel ? esc($('stop-stay-name').value.trim()) : ''}"><button type="button" class="btn btn-secondary" data-spot-do="find">Chercher</button><button type="button" class="btn btn-ghost" data-spot-do="close" aria-label="Fermer la recherche">✕</button></div>
    <div class="form-hint" aria-live="polite">Le nom du lieu, jamais une adresse. Seuls ce nom et la zone de la ville partent vers la recherche.</div><div class="place-list"></div>`;
}
// The name on the map: the one this place already has in the stop, else the text of the activity when it is short enough for a map,
// else the name of the place found
const MAP_NAME = 32;
function mapName(box, x) {
  const row = box.closest('.moment-row'), text = row ? spotText(momentText(row).value) : '';
  const same = row && momentRows().filter(r => r !== row).find(r => { const o = spotOf(r.querySelector('.spot')); return o && haversine(...o.at, ...x.at) < 0.03; });
  return (same && spotText(same.querySelector('[data-spot-name]').value)) || (text && text.length <= MAP_NAME ? text : x.name.slice(0, 60));
}
// The text of an activity is changed: its name on the map follows, while it is the same
function textChanged(e) {
  const row = e.target.closest('.moment-row'), name = row?.querySelector('[data-spot-name]');
  if (!row || e.target !== momentText(row)) return;
  const was = row.dataset.text || '', now = spotText(e.target.value);
  if (name && was && spotText(name.value) === was && now.length <= MAP_NAME) name.value = now;
  if (!name || now.length <= MAP_NAME) row.dataset.text = now;
}
function spotClick(e) {
  const b = e.target.closest('[data-spot-do],[data-spot-pick]'), box = b?.closest('.spot');
  if (!box) return;
  const what = b.dataset.spotDo;
  if (what === 'open') { drawSpot(box, null, true); box.querySelector('input').focus(); }
  else if (what === 'find') findSpot(box);
  else if (what === 'close' || what === 'drop') { drawSpot(box, null); box.querySelector('button').focus(); }
  else { const x = box.found[b.dataset.spotPick]; drawSpot(box, { name: mapName(box, x), at: x.at }); box.querySelector('input,button').focus(); }
}
async function findSpot(box) {
  const field = box.querySelector('[data-spot-find]'), hint = box.querySelector('.form-hint'), list = box.querySelector('.place-list'), name = spotText(field.value), town = stopTown();
  const say = (text, cls = '') => { hint.textContent = text; hint.className = `form-hint ${cls}`; };
  list.innerHTML = '';
  if (name.length < 2) { say('Écris d\'abord le nom du lieu.', 'red'); return; }
  if (looksLikeAddress(name)) { say('Écris le nom du lieu, pas son adresse.', 'red'); return; }
  if (!town) { say('Place d\'abord la ville de l\'étape : « Chercher », en haut du formulaire.', 'red'); return; }
  say('Recherche…', 'loading');
  try {
    const [y, x] = town.map(v => Math.round(v * 10) / 10), dx = 0.36 / Math.cos(y * D2R), side = [x - dx, y - 0.36, x + dx, y + 0.36].map(v => v.toFixed(2)).join();
    const ask = async q => { const r = await fetch(`${PHOTON}?q=${encodeURIComponent(q)}&lang=fr&limit=20&lat=${y}&lon=${x}&bbox=${side}`); if (!r.ok) throw new Error(); return (await r.json()).features || []; };
    // A "Restaurant Colibri" is often only "Colibri" there: asked again without the first word when nothing is found
    const bare = name.replace(/^(restaurant|h[oô]tel|caf[eé]|bar)\s+(?=\S{2})/i, ''), found = [];
    let places = await ask(name);
    if (!places.length && bare !== name) places = await ask(bare);
    for (const f of places) {
      const q = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
      if (!q.name || !Number.isFinite(lat) || !Number.isFinite(lon) || ['bus_stop', 'platform', 'stop_position', 'house'].includes(q.osm_value)) continue;
      const at = [+lat.toFixed(5), +lon.toFixed(5)];
      if (!found.some(o => norm(o.name) === norm(q.name) && haversine(...o.at, ...at) < 0.2)) found.push({ name: q.name, at, kind: SPOT_KIND[q.osm_value], where: [...new Set([q.street, q.district, q.city || q.town || q.village || q.county])].filter(Boolean).slice(0, 2).join(', '), km: haversine(...town, ...at) });
    }
    if (!box.isConnected || spotText(field.value) !== name) return;   // closed or typed again meanwhile
    box.found = found.slice(0, 7);
    if (!found.length) { say('Aucun lieu trouvé près de cette ville. Essaie le nom local, un nom plus court, ou un lieu tout près.', 'red'); return; }
    say(`Choisis le bon lieu. S'il n'est pas dans la liste, cherche un lieu tout près${box.id === 'stop-stay-spot' ? ' : le nom de l\'hôtel ne change pas.' : ', puis change son nom.'}`);
    list.innerHTML = box.found.map((o, i) => `<button type="button" data-spot-pick="${i}"><b>${esc(o.name)}</b> <span>${esc([o.kind, o.where, o.km < 1 ? '' : `à ${fmtInt(Math.round(o.km))} km`].filter(Boolean).join(' · '))}</span></button>`).join('');
  } catch (e) { if (box.isConnected) say('La recherche ne répond pas. Tu peux enregistrer, et placer le lieu plus tard.', 'red'); }
}
// The place of a field, as the file keeps it
function placeDoc(id, home) {
  const place = placeText(id), f = placeFound[id];
  return !place ? null : { place, ...(f?.text === place ? { at: home ? f.at.map(v => +v.toFixed(2)) : f.at, ...(f.country ? { country: f.country } : {}) } : {}) };
}
// The other people of a trip in one logbook: the travelers who came, then the names typed
const tripMates = (id, who, others) => namesIn(id, [...who.filter(x => x !== id && CARNETS[x]).map(x => CARNETS[x].inOther), ...others]);
let flownTrip = null;   // the trip with flights of the form: { key, keys, people on its flights }; null for a trip without a flight
function tripFormFields(flown) {
  flownTrip = flown;
  $('trip-away').hidden = true;
  ['trip-by-wrap', 'trip-from-wrap', 'trip-geo'].forEach(x => { $(x).hidden = !!flown; });
  $('trip-who-lbl').textContent = flown ? 'Aussi dans le carnet de' : 'Qui part ?';
}
function openTripForm(id) {
  const t = id ? (sheets || []).find(x => x.id === id && !x.keys.length) : null, last = [...(sheets || [])].reverse().find(x => x.from);
  tripFormFields(null);
  editTrip = t?.id || null;
  const who = t ? Object.keys(t.people).filter(x => CARNETS[x]) : [carnet], known = who.filter(x => x !== carnet).map(x => norm(CARNETS[x].inOther));
  $('trip-form-title').textContent = t ? 'Modifier le voyage' : 'Ajouter un voyage sans vol';
  $('trip-title').value = t?.title || ''; $('trip-start').value = t?.start || ''; $('trip-end').value = t?.end || '';
  $('trip-by').value = t?.by || 'car'; $('trip-story').value = t?.story || '';
  setPlace('trip-from', t ? t.from : last?.from);
  $('trip-who').innerHTML = upWhoHTML(who);
  $('trip-who-wrap').hidden = travelerIds().length < 2;
  $('trip-with').value = t ? (t.people[carnet] || []).filter(p => !known.includes(norm(p))).join(', ') : '';
  $('trip-with-hint').textContent = t && who.length > 1 ? `Change les noms dans le carnet ${CARNETS[carnet].of} seulement.` : '';
  $('trip-delete').hidden = !t;
  $('trip-modal').classList.add('open');
  if (!t) setTimeout(() => $('trip-title').focus(), 50);
}
// The same form for a trip with flights, of any year: its title, its story and the logbooks that share them. Its transport and its towns
// come from the flights. `key`: the trip in the tab, which has its sheet or gets it here
async function openFlownForm(key, btn) {
  const find = () => journalTrips().find(x => tripKey(x) === key), label = btn?.textContent, who = carnet;
  if (!find()) return;
  // Who else can share it: a traveler whose logbook has all its flights, and who has not told them in another sheet
  if (btn) { btn.disabled = true; btn.textContent = 'Ouverture…'; }
  const logs = new Map();
  for (const x of otherCarnets()) logs.set(x, new Set((await otherLogRead(x)).map(flightKeyOf)));
  if (btn) { btn.disabled = false; btn.textContent = label; }
  const t = find(), s = t?.sheet, keys = s?.keys.length ? s.keys : t ? keysOf(t) : [];
  if (!keys.length || who !== carnet) return;
  const toldBy = x => (sheets || []).find(o => o.id !== s?.id && o.people[x] && o.keys.some(k => keys.includes(k)));
  const shared = otherCarnets().filter(x => s?.people[x] || (!toldBy(x) && keys.every(k => logs.get(x).has(k)))), ticked = shared.filter(x => !s || s.people[x]);
  const aboard = [...new Set(t.flights.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && !/^seule?$/i.test(p))))];
  const known = [...aboard, ...ticked.map(x => CARNETS[x].inOther)].map(norm), days = s ? [s.start, s.end] : tripDates(t) || [keys[0].slice(0, 10), keys[keys.length - 1].slice(0, 10)];
  tripFormFields({ key, keys, aboard });
  editTrip = s?.id || null;
  $('trip-form-title').textContent = s ? 'Modifier le voyage' : 'Raconter ce voyage';
  $('trip-title').value = s?.title || tripTitle(t); $('trip-start').value = days[0]; $('trip-end').value = days[1]; $('trip-story').value = s?.story || '';
  $('trip-who').innerHTML = upWhoHTML(ticked, shared);
  $('trip-who-wrap').hidden = !shared.length;
  $('trip-with').value = (s?.people[carnet] || []).filter(p => !known.includes(norm(p))).join(', ');
  // Told in the other logbook only: here it gets its own stops, or that sheet is shared from there when the flights are the same
  const away = otherCarnets().find(x => !shared.includes(x) && toldBy(x) && !toldBy(x).people[carnet]), mine = new Set(flights.map(flightKeyOf));
  $('trip-away').hidden = !away;
  if (away) $('trip-away').textContent = `Le carnet ${CARNETS[away].of} raconte déjà ce voyage. Ici, il aura ses propres étapes.${toldBy(away).keys.every(k => mine.has(k)) ? ` Pour avoir les mêmes dans les deux carnets, ouvre-le plutôt dans le carnet ${CARNETS[away].of}, touche « Modifier le voyage » et coche ${CARNETS[carnet].label}.` : ''}`;
  $('trip-with-hint').textContent = aboard.length ? `Les noms écrits sur les vols y sont déjà (${aboard.join(', ')}).` : '';
  $('trip-delete').hidden = !s;
  $('trip-modal').classList.add('open');
  if (!s) setTimeout(() => $('trip-title').select(), 50);
}
// Runs a save from a form: the buttons wait, the form closes when it is done, and stays with its text if it fails
async function sheetSave(modal, run, done) {
  if (sheetSaving) return;
  const btns = [...$(modal).querySelectorAll('.form-actions button')], main = btns[btns.length - 1], label = main.textContent;
  sheetSaving = true; btns.forEach(b => { b.disabled = true; }); main.textContent = 'Enregistrement…';
  setStatus('busy', 'Enregistrement…');
  try {
    await run();
    setStatus('ok');
    closeModal(modal);
    done();
  } catch (e) {
    setStatus('error', e.message);
    showToast(`Non enregistré. ${e.message || ''}`, true);
  } finally { sheetSaving = false; btns.forEach(b => { b.disabled = false; }); main.textContent = label; }
}
function saveTripForm(e) {
  e.preventDefault();
  const id = editTrip || uid(), isNew = !editTrip, old = (sheets || []).find(x => x.id === editTrip);
  const title = $('trip-title').value.trim(), start = $('trip-start').value, end = $('trip-end').value, story = $('trip-story').value.trim();
  const flown = flownTrip, who = flown ? travelerIds().filter(x => x === carnet || upTicked('trip-who').includes(x)) : travelerIds().length > 1 ? upTicked('trip-who') : [carnet], from = flown ? null : placeDoc('trip-from');
  if (!title) { showToast('Donne un titre au voyage.', true); return; }
  if (end < start) { showToast('Le retour doit être après le départ.', true); return; }
  if (!who.length) { showToast('Coche au moins une personne.', true); return; }
  if (flown?.keys.some(k => k.slice(0, 10) < start || k.slice(0, 10) > end)) { showToast('Ces dates doivent contenir tous les vols du voyage.', true); return; }
  const out = old?.stops.find(s => (s.from && s.from < start) || (s.to && s.to > end));
  if (out) { showToast(`L'étape ${out.place} est en dehors de ces dates. Change-la d'abord.`, true); return; }
  const taken = who.concat(carnet).map(x => norm(CARNETS[x].inOther)), others = [...(flown?.aboard || []), ...$('trip-with').value.split(',').map(p => p.trim())].filter(p => p && !taken.includes(norm(p)));
  sheetSave('trip-modal', () => changeSheets(doc => {
    let t = doc.trips.find(x => x?.id === id);
    if (!t) {
      if (!isNew) rawSheet(doc, id);
      // Told meanwhile on another device: one sheet per trip and per logbook
      if (flown && doc.trips.some(x => who.some(w => x?.people?.[w]) && x.keys?.some(k => flown.keys.includes(k)))) throw new StoreError('Ce voyage vient d\'être raconté ailleurs : recharge la page.', -1);
      t = { id, title, start, end, ...(flown ? { keys: flown.keys } : { by: 'car' }), people: {}, stops: [] };
      doc.trips.push(t);
    }
    Object.assign(t, { title, start, end, ...(flown ? {} : { by: $('trip-by').value }) });
    // Each logbook names the others its own way ("Maman"): once the trip exists, the names typed here change only the open one.
    // In another logbook, only the travelers ticked or unticked come and go
    const was = t.people || {}, left = Object.keys(was).filter(x => !who.includes(x) && CARNETS[x]).map(x => norm(CARNETS[x].inOther));
    t.people = Object.fromEntries(who.map(x => {
      const next = tripMates(x, who, others), before = Array.isArray(was[x]) ? was[x].filter(p => next.some(n => norm(n) === norm(p))) : [];
      if (x === carnet || !Array.isArray(was[x])) return [x, [...before, ...next.filter(n => !before.some(p => norm(p) === norm(n)))]];
      const kept = was[x].filter(p => !left.includes(norm(p)));
      return [x, [...tripMates(x, who, []).filter(p => !kept.some(k => norm(k) === norm(p))), ...kept]];
    }));
    if (!flown) { if (from) t.from = from; else delete t.from; }
    if (story) t.story = story; else delete t.story;
    doc.trips.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  }, `Voyages : ${isNew ? 'ajout de' : 'modification de'} ${title}`), () => {
    if (!who.includes(carnet)) { renderJournal(); showToast('Voyage enregistré dans l\'autre carnet.'); return; }
    if (flown) { openTrips.add(flown.key); renderJournal(); } else openTripCard('v' + id);
    showToast(isNew ? 'Voyage enregistré. Ajoute maintenant ses étapes.' : 'Voyage modifié.');
  });
}
async function deleteTripSheet() {
  const t = (sheets || []).find(x => x.id === editTrip);
  if (!t) return;
  const n = Object.keys(t.people).filter(x => CARNETS[x]).length, gone = flownTrip ? 'Ce que tu as ajouté est retiré. Les vols sont toujours là.' : 'Voyage supprimé.';
  const remove = () => sheetSave('trip-modal', () => changeSheets(doc => { rawSheet(doc, t.id); doc.trips = doc.trips.filter(x => x?.id !== t.id); }, `Voyages : suppression de ${t.title}`), () => { renderJournal(); showToast(gone); });
  // A trip with flights goes back to its flights alone: its photos are tied to them, and stay
  if (flownTrip) {
    if (confirm(`Retirer ce qui a été ajouté à « ${t.title} » ?\n\nLe titre, le récit, les étapes et les commentaires partent${n > 1 ? ', dans tous les carnets' : ''}. Les vols et les photos restent.`)) remove();
    return;
  }
  // The album is read again: a photo may have been added on another device. It says nothing: the trip stays
  try { await loadAlbum(); } catch (e) { showToast(`L'album n'a pas pu être lu : le voyage reste. ${e.message || ''}`, true); return; }
  const photos = album.items.filter(x => x.trip.sheet === t.id), away = [...new Set(photos.map(x => x.carnet).filter(c => c !== carnet && CARNETS[c]))].map(c => CARNETS[c].label);
  if (photos.length) {
    showToast(`Ce voyage a encore ${plural(photos.length, 'photo', 'photos')}. Retire-${photos.length > 1 ? 'les' : 'la'} d'abord avec « + Photos »${away.length ? `, dans le carnet où ${photos.length > 1 ? 'elles ont été ajoutées' : 'elle a été ajoutée'} (${away.join(', ')})` : ''}.`, true);
    return;
  }
  if (confirm(`Supprimer le voyage « ${t.title} » ?\n\nSes étapes et ses commentaires partent avec lui${n > 1 ? ', dans tous les carnets' : ''}.`)) remove();
}

function momentRow(m, k) {
  const t = (sheets || []).find(x => x.id === editTrip);
  return `<div class="moment-row" data-moment="${k}" data-text="${esc(spotText(m?.what || ''))}"><input type="date" aria-label="Date (facultatif)" value="${esc(m?.date || '')}" min="${t.start}" max="${t.end}"><input type="text" aria-label="Activité" placeholder="ex. Le musée de la ville" maxlength="140" value="${esc(m?.what || '')}"><span class="moment-btns"><button type="button" class="btn btn-ghost btn-sm" data-moment-move="-1" aria-label="Monter cette activité">↑</button><button type="button" class="btn btn-ghost btn-sm" data-moment-move="1" aria-label="Descendre cette activité">↓</button><button type="button" class="btn btn-ghost btn-sm" data-moment-del aria-label="Retirer cette activité">✕</button></span><div class="moment-more"><div class="moment-note">${noteField(m?.note)}</div><div class="spot"></div></div></div>`;
}
// The small text under an activity: a button, or its field once there is one
function noteField(note, open) {
  return note || open ? `<input type="text" data-moment-note aria-label="Précision sous l'activité" placeholder="ex. Un jour de pluie" maxlength="200" value="${esc(note || '')}"><button type="button" class="btn btn-ghost btn-sm" data-note-field="drop" aria-label="Retirer cette précision">Retirer</button>`
    : '<button type="button" class="j-comment-open" data-note-field="open">+ Précision</button>';
}
function noteFieldClick(e) {
  const b = e.target.closest('[data-note-field]'), box = b?.closest('.moment-note');
  if (!box) return;
  box.innerHTML = noteField('', b.dataset.noteField === 'open');
  box.querySelector('input,button').focus();
}
const drawMomentSpots = moments => momentRows().forEach((r, i) => drawSpot(r.querySelector('.spot'), moments[i]?.spot));
const momentText = r => r.querySelector('input[type=text]');   // the first text field: the activity
const momentRows = () => [...$('stop-moments').querySelectorAll('.moment-row')], momentDay = r => r.querySelector('input[type=date]').value;
// The dates decide first: an arrow works inside a same day, or when one of the two activities has no date
function momentArrows() {
  const rows = momentRows();
  rows.forEach((r, i) => r.querySelectorAll('[data-moment-move]').forEach(b => {
    const next = rows[i + +b.dataset.momentMove], dated = next && momentDay(r) && momentDay(next) && momentDay(r) !== momentDay(next);
    b.disabled = !next || !!dated; b.title = dated ? 'Classées par date' : '';
  }));
  $('stop-moments-hint').hidden = rows.length < 2;
}
function sortMomentRows() {
  const rows = momentRows(), sorted = byDay(rows, momentDay), at = document.activeElement;
  if (sorted.some((r, i) => r !== rows[i])) {
    const caret = at.type === 'text' ? [at.selectionStart, at.selectionEnd] : null;
    $('stop-moments').append(...sorted);
    if ($('stop-moments').contains(at)) { at.focus({ preventScroll: true }); if (caret) at.setSelectionRange(...caret); }
  }
  momentArrows();
}
function addMomentRow() {
  $('stop-moments').insertAdjacentHTML('beforeend', momentRow(null, ''));
  drawSpot($('stop-moments').lastElementChild.querySelector('.spot'));
  $('stop-moments').lastElementChild.querySelector('input[type=text]').focus();
  momentArrows();
}
function momentClick(e) {
  const b = e.target.closest('.moment-btns button'), row = b?.closest('.moment-row'), way = +b?.dataset.momentMove;
  if (!row) return;
  if (!way) row.remove();
  else if (way < 0) row.previousElementSibling.before(row);
  else row.nextElementSibling.after(row);
  momentArrows();
  if (way) (b.disabled ? row.querySelector('[data-moment-move]:not(:disabled)') : b)?.focus();
}
// Sorted once the date is left, never while it is typed. The short wait lets a click that leaves the field reach its button
$('stop-moments').addEventListener('focusout', e => { if (e.target.type === 'date') setTimeout(sortMomentRows, 250); });
// A private home has no name here: "chez la famille" or "chez des amis", with the town
const isHome = kind => kind === 'family' || kind === 'friends';
// No search for it either: its place never leaves the form. Another name is another hotel: its place is not known
const stopStayChanged = () => { const k = $('stop-stay').value; $('stop-stay-name-wrap').hidden = !k || isHome(k); $('stop-stay-spot').hidden = !['hotel', 'rental'].includes(k); };
$('stop-stay-name').addEventListener('input', () => { if (spotOf($('stop-stay-spot'))) drawSpot($('stop-stay-spot')); });
$('stop-form').addEventListener('click', spotClick);
$('stop-moments').addEventListener('input', textChanged);
$('stop-moments').addEventListener('click', noteFieldClick);
$('stop-form').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.matches('[data-spot-find],[data-spot-name]')) return;
  e.preventDefault();
  if (e.target.matches('[data-spot-find]')) findSpot(e.target.closest('.spot'));
});
function openStopForm(tripId, stopId) {
  const t = (sheets || []).find(x => x.id === tripId), s = t?.stops.find(x => x.id === stopId), last = t?.stops[t.stops.length - 1];
  if (!t || (stopId && !s)) return;
  editTrip = t.id; editStop = s?.id || null;
  $('stop-form-title').textContent = s ? 'Modifier l\'étape' : 'Ajouter une étape';
  setPlace('stop-place', s);
  $('stop-from').min = $('stop-to').min = t.start; $('stop-from').max = $('stop-to').max = t.end;
  $('stop-from').value = s ? s.from : last?.to || t.start; $('stop-to').value = s ? s.to : t.end;
  $('stop-stay').value = s?.stay?.kind || ''; $('stop-stay-name').value = s?.stay?.name || '';
  stopStayChanged();
  drawSpot($('stop-stay-spot'), s?.stay?.at ? { name: s.stay.name || s.place, at: s.stay.at } : null);
  $('stop-moments').innerHTML = (s?.moments || []).map(momentRow).join('');
  drawMomentSpots(s?.moments || []);
  momentArrows();
  $('stop-delete').hidden = !s;
  $('stop-modal').classList.add('open');
  if (!s) setTimeout(() => $('stop-place').focus(), 50);
}
function saveStopForm(e) {
  e.preventDefault();
  const t = (sheets || []).find(x => x.id === editTrip), old = t?.stops.find(x => x.id === editStop), id = editStop || uid();
  const kind = $('stop-stay').value, where = placeDoc('stop-place', isHome(kind)), from = $('stop-from').value, to = $('stop-to').value;
  if (!t || !where) { showToast('Indique le lieu de l\'étape.', true); return; }
  if (to < from) { showToast('La fin de l\'étape doit être après son début.', true); return; }
  const name = isHome(kind) ? '' : $('stop-stay-name').value.trim(), bed = name && ['hotel', 'rental'].includes(kind) && spotOf($('stop-stay-spot'));
  // The UNESCO mark of an activity stays with it
  const moments = byDay(momentRows(), momentDay).map(r => {
    const [date, what] = [...r.querySelectorAll('input')].map(i => i.value.trim()), was = r.dataset.moment === '' ? null : old?.moments[r.dataset.moment], spot = spotOf(r.querySelector('.spot')), note = r.querySelector('[data-moment-note]')?.value.trim();
    const label = spot && (spotText(r.querySelector('[data-spot-name]')?.value || '') || spot.name);
    return { ...(date ? { date } : {}), what, ...(note ? { note } : {}), ...(was?.unesco ? { unesco: was.unesco.id } : {}), ...(spot ? { spot: { name: label, at: spot.at } } : {}) };
  }).filter(m => m.what);
  sheetSave('stop-modal', () => changeSheets(doc => {
    const trip = rawSheet(doc, t.id);
    trip.stops = Array.isArray(trip.stops) ? trip.stops : [];
    let s = trip.stops.find(x => x?.id === id);
    if (!s) { if (old) rawSheet(doc, t.id, id); s = { id }; trip.stops.push(s); }
    for (const k of ['at', 'country']) if (!where[k]) delete s[k];
    if (s.place && s.place !== where.place) { delete s.plan; delete s.around; }   // another town
    Object.assign(s, where, { from, to, moments });
    if (kind) s.stay = { kind, ...(name ? { name } : {}), ...(bed ? { at: bed.at } : {}) }; else delete s.stay;
    trip.stops.sort((a, b) => String(a.from || '9').localeCompare(String(b.from || '9')));   // same day: the order they were typed in
  }, `Voyages : étape ${where.place}, ${t.title}`), () => { showToast(old ? 'Étape modifiée.' : 'Étape enregistrée.'); if (!makePlan(t.id, id)) renderJournal(); });
}
// The plans of a stop, drawn by plan.js after a save (and by the button of a stop whose plan is missing). False: nothing to do
const planning = new Set();   // ids of the stops whose plan is on its way
function makePlan(tripId, stopId) {
  const t = (sheets || []).find(x => x.id === tripId), s = t?.stops.find(x => x.id === stopId), host = t && s && planStop(t, s), todo = host ? missingPlans(t, host) : [];
  if (!todo.length || planning.has(host.id)) return false;
  planning.add(host.id);
  renderJournal();
  const ready = {}, name = `plan ${ofName(host.place)}`;
  (async () => {
    try { for (const x of todo) ready[x.key] = await fetchPlan(x.places, x.key === 'around'); }
    finally { if (Object.keys(ready).length) await changeSheets(doc => { Object.assign(rawSheet(doc, tripId, host.id), ready); }, `Voyages : ${name}, ${t.title}`); }   // one of the two is kept without the other
  })().then(() => showToast(`Le ${name} est prêt.`), () => showToast(`Le ${name} n'a pas pu être dessiné. L'étape est bien enregistrée : réessaie avec « Dessiner le plan ».`, true))
    .finally(() => { planning.delete(host.id); if (currentView() === 'journal') renderJournal(); });
  return true;
}
function deleteStop() {
  const t = (sheets || []).find(x => x.id === editTrip), s = t?.stops.find(x => x.id === editStop);
  if (!s || !confirm(`Supprimer l'étape ${s.place} ?\n\nSes activités et ses commentaires partent avec elle.`)) return;
  sheetSave('stop-modal', () => changeSheets(doc => { rawSheet(doc, t.id, s.id); const trip = rawSheet(doc, t.id); trip.stops = trip.stops.filter(x => x?.id !== s.id); }, `Voyages : suppression de l'étape ${s.place}, ${t.title}`),
    () => { renderJournal(); showToast('Étape supprimée.'); });
}

// ─── The two maps of a trip: the flights, then the way on the spot ───
// Drawn from the country shapes of the site, at the size of their box, so that names and numbers keep a readable size.
// An activity is on a map of its stop: the plan of the town (TOWN_KM from its center) or its surroundings.
// The map of the trip shows the stops and the way between them
const TOWN_KM = 10, AROUND_KM = 100, SAME_KM = 3;
const kmFrom = (s, at) => (s.at ? haversine(...s.at, ...at) : 0), inTown = (s, at) => kmFrom(s, at) <= TOWN_KM;
const isAround = (s, at) => !inTown(s, at) && kmFrom(s, at) <= AROUND_KM;
const inBox = (plan, at) => at[0] >= plan.box[0] && at[0] <= plan.box[2] && at[1] >= plan.box[1] && at[1] <= plan.box[3];
// Does this plan show the places? The ones too far for it are arrows
const holdsAll = (plan, places) => !!plan && planBox(places).kept.every(p => inBox(plan, p));
// Everything in one town, and no way to get there drawn: the plan of the town is the map of the trip
const isTownTrip = s => !!s && !s.from && s.stops.length > 0 && new Set(s.stops.map(x => x.place)).size === 1
  && s.points.every(p => inTown(s.stops[0], p.at)) && s.stops.every(x => x.moments.every(m => !m.spot || inTown(x, m.spot.at)));
// The stop that keeps the plan
const planStop = (t, s) => (isTownTrip(t) ? t.stops.find(x => x.plan) || t.stops[0] : s);
// The places of a stop: its activities, then its hotel, without the name of the town ("Grand Hôtel Testville" is "Grand Hôtel")
const stopPlaces = s => [...s.moments.filter(m => m.spot).map(m => m.spot), ...(s.stay?.at && s.stay.name ? [{ name: s.stay.name.replace(s.place, '').replace(/\s+/g, ' ').trim() || s.stay.name, at: s.stay.at, bed: true }] : [])];
// Each place once
const onePlace = (out, p) => { if (!out.some(o => norm(o.name) === norm(p.name) && haversine(...o.at, ...p.at) < 0.3)) out.push({ name: p.name, at: p.at, bed: p.bed }); return out; };
function townMarks(t, s) {
  const all = isTownTrip(t), here = (all ? t.stops : [s]).flatMap(x => stopPlaces(x).filter(p => inTown(x, p.at)));
  return [...here.filter(p => !p.bed), ...(all ? t.points : []), ...here.filter(p => p.bed)].reduce(onePlace, []);
}
const aroundMarks = (t, s) => stopPlaces(s).filter(p => isAround(s, p.at)).reduce(onePlace, []);
// The town alone has no plan when the only thing to show there is the hotel and the surroundings have their own: it goes with them
const townPlan = (t, s) => { const m = townMarks(t, s); return m.every(p => p.bed) && aroundMarks(t, s).length ? [] : m; };
// What is still to draw for a stop: { key, places }
function missingPlans(t, s) {
  const town = townPlan(t, s).map(m => m.at), far = aroundMarks(t, s).map(m => m.at), out = [];
  if (town.length && !holdsAll(s.plan, town)) out.push({ key: 'plan', places: town });
  if (far.length && !(s.around && far.every(p => inBox(s.around, p)))) out.push({ key: 'around', places: [s.at, ...far] });
  return out;
}
// The other places of the map of a trip: the ones of the file, but not where an activity is already on the map of its stop,
// then the activities too far from their stop to be on it
function wayPlaces(s) {
  const own = s.stops.flatMap(x => stopPlaces(x).filter(p => !p.bed).map(p => p.at)), out = s.points.filter(p => !own.some(at => haversine(...at, ...p.at) < SAME_KM)).map(p => ({ ...p }));
  s.stops.forEach(x => stopPlaces(x).forEach(p => { if (kmFrom(x, p.at) > AROUND_KM && !out.some(o => norm(o.name) === norm(p.name))) out.push({ name: p.name, at: p.at }); }));
  return out;
}
// The way of the trip: without the roads from a stop to one of its activities, drawn on no map
const sideRoads = (t, s) => t.roads.filter(r => { const ends = [r.pts[0], r.pts[r.pts.length - 1]]; return aroundMarks(t, s).some(p => [ends, [ends[1], ends[0]]].some(([from, to]) => kmFrom(s, from) < SAME_KM && haversine(...to, ...p.at) < SAME_KM)); });
const mainRoads = t => { const side = new Set(t.stops.flatMap(s => sideRoads(t, s))); return t.roads.filter(r => !side.has(r)); };
const hasRoadMap = s => !!s && !(isTownTrip(s) && townMarks(s, s.stops[0]).length) && (mainRoads(s).length > 0 || [s.from, ...s.stops, ...wayPlaces(s)].filter(x => x?.at).length > 1);
const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * D2R / 2)) * R2D;
const unmerc = (x, y) => [(2 * Math.atan(Math.exp(y * D2R)) - Math.PI / 2) * R2D, x];
// What each map holds. lines: { pts, cls }, marks: { at, name, kind: stop (with its numbers), city, via, small, spot, bed (a hotel), far (out of the plan) }
function airMapData(t, conn, tracks) {
  const known = t.flights.map((f, i) => ({ f, i })).filter(({ f }) => AIRPORTS[f.from] && AIRPORTS[f.to]);
  const marks = new Map(), frame = [];
  known.forEach(({ f, i }) => [[f.from, i > 0 && conn[i - 1]], [f.to, conn[i]]].forEach(([c, via]) => {
    const a = AIRPORTS[c], m = marks.get(a.city) || { at: [a.lat, a.lon], name: a.city, kind: 'via' };
    if (!via) m.kind = 'city';
    marks.set(a.city, m);
  }));
  const lines = known.map(({ f, i }) => {
    const A = AIRPORTS[f.from], B = AIRPORTS[f.to], gc = greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64);
    frame.push(...gc);
    return tracks?.[i]?.length > 1 ? { pts: tracks[i], cls: 'trk' } : { pts: gc, cls: 'gc' };
  });
  return { lines, marks: [...marks.values()], frame };
}
const roadLine = r => ({ pts: r.pts, cls: r.by === 'car' ? 'trk' : 'gc' });
function roadMapData(s) {
  const marks = [];
  s.stops.forEach((x, i) => {
    if (!x.at) return;
    const same = marks.find(m => m.name === x.place);
    if (same) same.nums.push(i + 1); else marks.push({ at: x.at, name: x.place, kind: 'stop', nums: [i + 1] });
  });
  if (s.from?.at && !marks.some(m => m.name === s.from.place)) marks.push({ at: s.from.at, name: s.from.place, kind: 'city' });
  marks.push(...wayPlaces(s).map(p => ({ at: p.at, name: p.name, kind: 'small' })));
  const lines = mainRoads(s).map(roadLine);
  const frame = [...lines.flatMap(l => l.pts), ...marks.map(m => m.at)];
  return { lines, marks, frame, plan: s.plan && frame.every(p => inBox(s.plan, p)) ? s.plan : null };   // a place added outside: the outlines of the countries
}
function townMapData(t, s) {
  const places = townMarks(t, s), marks = places.map(p => ({ at: p.at, name: p.name, kind: !inBox(s.plan, p.at) ? 'far' : p.bed ? 'bed' : 'spot' })), near = marks.filter(m => m.kind !== 'far');
  const lines = isTownTrip(t) ? t.roads.map(roadLine) : [];
  return { lines, marks, frame: (near.length ? near : [{ at: [(s.plan.box[0] + s.plan.box[2]) / 2, (s.plan.box[1] + s.plan.box[3]) / 2] }]).map(m => m.at), plan: s.plan };
}
// The surroundings of a town: the town with its number, as on the map of the trip, or its hotel when nothing else is placed there
function aroundMapData(t, s) {
  const bed = townMarks(t, s).find(p => p.bed), home = bed && !townPlan(t, s).length ? { at: bed.at, name: `${s.place} · ${bed.name}`, kind: 'bed' } : { at: s.at, name: s.place, ...(hasRoadMap(t) ? { kind: 'stop', nums: [t.stops.indexOf(s) + 1] } : { kind: 'city' }) };
  const marks = [home, ...aroundMarks(t, s).map(p => ({ at: p.at, name: p.name, kind: !inBox(s.around, p.at) ? 'far' : p.bed ? 'bed' : 'spot' }))];
  return { lines: [], marks, frame: marks.filter(m => m.kind !== 'far').map(m => m.at), plan: s.around };
}
function mapBounds(frame) {
  const xs = frame.map(p => p[1]), ys = frame.map(p => mercY(p[0]));
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}
// The natural shape of a map (width over height), within reason
const mapShape = d => { const [x0, x1, y0, y1] = mapBounds(d.frame); return Math.min(1.9, Math.max(0.62, (x1 - x0 || 0.1) / (y1 - y0 || 0.1))); };
// The real width of a name on a map, with a little air
const mapPen = document.createElement('canvas').getContext('2d');
function nameW(name, size) {
  mapPen.font = `600 ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return mapPen.measureText(name).width + 3;
}
function tripMapSVG({ lines, marks, frame, plan, coasts }, W, H, label) {
  const [x0, x1, y0, y1] = mapBounds(frame), padX = Math.min(58, W * 0.13), padY = 32;
  let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  worldGeoJSON({});
  // Close places far from any coast or border would stand on an empty page: the map opens until it shows some of them
  let k = 0;
  for (const least of plan ? [0.006] : [0.6, 1.5, 2.5, 4]) {
    k = Math.min((W - 2 * padX) / Math.max(x1 - x0, least), (H - 2 * padY) / Math.max(y1 - y0, least));
    const inView = ([x, y]) => Math.abs(x - cx) * k < W / 2 - 12 && Math.abs(y) < 85 && Math.abs(mercY(y) - cy) * k < H / 2 - 12;
    if ((worldFeatures || []).some(c => c.geometry.coordinates.some(([ring]) => ring.filter(inView).length > 2))) break;
  }
  // A plan has edges: the map comes a little closer, or moves, to stay inside them, and keeps its places in sight
  if (plan) {
    const [so, we, no, ea] = plan.box, lo = mercY(so), hi = mercY(no), fit = (a, b, side, air) => (side - air) / Math.max(b - a, 1e-9);
    k = Math.max(k, Math.min(Math.max(W / (ea - we), H / (hi - lo)), fit(x0, x1, W, 48), fit(y0, y1, H, 44)));
    const hold = (c, half, a, b, from, to) => Math.min(from + half - 16 / k, Math.max(to - half + 16 / k, b - a > 2 * half ? Math.min(b - half, Math.max(a + half, c)) : c));
    cx = hold(cx, W / 2 / k, we, ea, x0, x1); cy = hold(cy, H / 2 / k, lo, hi, y0, y1);
  }
  const X = lon => (lon - cx) * k + W / 2, Y = lat => (cy - mercY(lat)) * k + H / 2;
  const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[1]).toFixed(1)} ${Y(p[0]).toFixed(1)}`).join('');
  const west = cx - W / 2 / k, east = cx + W / 2 / k;
  // Each water or park has its own path: its other rings are holes, and two that overlap do not hide each other
  const all = (cls, list, end) => (end ? list : list.length ? [list.flat()] : []).map(shape => `<path class="${cls}" d="${shape.map(l => path(l) + end).join('')}"/>`).join('');
  const land = plan ? `<rect class="land" x="-2" y="-2" width="${W + 4}" height="${H + 4}"/>${all('park', plan.parks, 'Z')}${all('water', plan.water, 'Z')}${all('river', plan.rivers, '')}${all('street', plan.streets, '')}` : (coasts || (worldFeatures || []).flatMap(c => c.geometry.coordinates.map(([ring]) => ring))).flatMap(ring => [-360, 0, 360].map(turn => {
    let a = 1e9, b = -1e9, lo = 1e9, hi = -1e9;
    ring.forEach(([x, y]) => { a = Math.min(a, x + turn); b = Math.max(b, x + turn); lo = Math.min(lo, y); hi = Math.max(hi, y); });
    if (b < west || a > east || Y(Math.max(-85, lo)) < 0 || Y(Math.min(85, hi)) > H) return '';
    let pts = ring.map(([x, y]) => [Math.max(-85, Math.min(85, y)), x + turn]);
    if (coasts) { let u = 1e9, v = 1e9; pts = pts.filter(p => { const x = X(p[1]), y = Y(p[0]); if (Math.abs(x - u) + Math.abs(y - v) < 0.5) return false; u = x; v = y; return true; }); }   // no more points than the paper shows
    return pts.length > 2 ? `<path class="land" d="${path(pts)}Z"/>` : '';
  })).join('');
  // The names: the stops first, then the other places, each where nothing is written yet and where it hides the least of the way.
  // A small place without room is left out
  const ways = lines.map(l => l.pts.flatMap((p, i) => {
    const a = [X(p[1]), Y(p[0])], q = l.pts[i + 1];
    if (!q) return [a];
    const b = [X(q[1]), Y(q[0])], n = Math.min(200, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 5)) || 1;
    return Array.from({ length: n }, (_, j) => [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
  })), way = ways.flat();
  const hides = b => way.filter(([x, y]) => x > b[0] && x < b[2] && y > b[1] && y < b[3]).length;
  const box = (x, y, w, h) => [x - w / 2, y - h / 2, x + w / 2, y + h / 2], hit = (a, b) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
  // Stops too close to be told apart at this scale share one mark, with their numbers and names
  const numW = m => 20 + (m.nums.length - 1) * 15, shown = [];
  marks.forEach(m => {
    const w = m.kind === 'stop' ? 0 : 7;   // small places on the same spot share one mark too
    const near = ['stop', 'small', 'spot'].includes(m.kind) && shown.find(n => n.kind === m.kind && Math.abs(X(n.at[1]) - X(m.at[1])) < (w || (numW(n) + numW(m)) / 2) && Math.abs(Y(n.at[0]) - Y(m.at[0])) < (w || 20));
    if (!near) { shown.push({ ...m }); return; }
    if (m.nums) near.nums = [...near.nums, ...m.nums].sort((x, y) => x - y);
    near.rows = [...(near.rows || [near.name]), m.name]; near.name += ` · ${m.name}`;
  });
  const items = shown.map(m => { const w = m.kind === 'stop' ? numW(m) : m.kind === 'small' ? 7 : m.kind === 'spot' ? 10 : m.kind === 'bed' ? 12 : 11; return { ...m, x: X(m.at[1]), y: Y(m.at[0]), w, h: m.kind === 'stop' ? 20 : w }; });
  // A place out of the plan: an arrow on the edge, where the way to it leaves the map, or else straight towards it
  items.filter(m => m.kind === 'far').forEach(m => {
    const E = 14, within = ([x, y]) => x > E && x < W - E && y > E && y < H - E, to = ([x, y]) => Math.hypot(x - m.x, y - m.y);
    m.name += ` · ${fmtInt(Math.round(haversine(...unmerc(cx, cy), ...m.at)))} km`;
    const w = ways.filter(l => l.some(within)).map(l => (to(l[0]) < to(l[l.length - 1]) ? [...l].reverse() : l)).sort((a, b) => to(a[a.length - 1]) - to(b[b.length - 1]))[0];
    const i = w && to(w[w.length - 1]) * 4 < to(w[0]) ? w.findLastIndex(within) : -1;
    const [x, y] = i > 0 ? w[i] : [W / 2, H / 2], [dx, dy] = i > 0 ? [w[Math.min(i + 3, w.length - 1)][0] - x, w[Math.min(i + 3, w.length - 1)][1] - y] : [m.x - x, m.y - y];
    m.turn = Math.atan2(dy, dx) * 180 / Math.PI;
    const far = i > 0 ? 0 : Math.min((W / 2 - E) / Math.abs(dx || 1e-9), (H / 2 - E) / Math.abs(dy || 1e-9));
    m.x = x + dx * far; m.y = y + dy * far;
  });
  const taken = items.filter(m => m.kind !== 'small').map(m => box(m.x, m.y, m.w, m.h));
  const drawn = items.map(m => {
    const fs = m.kind === 'small' ? 11.5 : plan ? 12.5 : 13.5, gap = m.w / 2 + 5, own = box(m.x, m.y, m.w, m.h);
    // Places that share a mark have one line each when their names are too long for the map
    const rows = m.rows && nameW(m.name, fs) > W * 0.75 ? m.rows : [m.name], tw = Math.max(...rows.map(r => nameW(r, fs))), step = fs + 2.5, more = (rows.length - 1) * step;
    if (m.kind === 'small' && taken.some(b => hit(own, b))) return '';
    const spots = [[gap, 4.5, 'start'], [-gap, 4.5, 'end'], [0, m.h / 2 + fs + 2, 'middle'], [0, -m.h / 2 - 6, 'middle'], [gap, 15, 'start'], [-gap, 15, 'end'], [gap, -7, 'start'], [-gap, -7, 'end']].map(([dx, dy, an]) => {
      // Above or under, a long name slides to stay inside the map
      const x = an === 'middle' ? Math.max(tw / 2 + 5, Math.min(W - tw / 2 - 5, m.x)) : m.x + dx, y = m.y + dy - (an !== 'middle' ? more / 2 : dy < 0 ? more : 0), l = an === 'start' ? x : an === 'end' ? x - tw : x - tw / 2;
      return { x, y, an, b: [l, y - fs * 0.85, l + tw, y + more + fs * 0.25] };
    }).filter(q => q.b[0] > 4 && q.b[2] < W - 4 && q.b[1] > 4 && q.b[3] < H - 4);
    const free = spots.filter(q => !taken.some(b => hit(q.b, b))).map((q, i) => [hides(q.b) + i * 0.1, q]).sort((a, b) => a[0] - b[0])[0]?.[1];
    if (!free && m.kind === 'small') return '';
    const q = free || spots[0];
    taken.push(own, ...(q ? [q.b] : []));
    const dot = m.kind === 'stop'
      ? `<rect class="num" x="${(m.x - m.w / 2).toFixed(1)}" y="${(m.y - 10).toFixed(1)}" width="${m.w}" height="20" rx="10"/><text class="num-t" x="${m.x.toFixed(1)}" y="${(m.y + 4).toFixed(1)}" text-anchor="middle">${m.nums.join(' · ')}</text>`
      : m.kind === 'far' ? `<path class="far" d="M-7 -6.5L9 0L-7 6.5L-3 0Z" transform="translate(${m.x.toFixed(1)} ${m.y.toFixed(1)}) rotate(${m.turn.toFixed(0)})"/>`
      : m.kind === 'bed' ? `<rect class="ap bed" x="${(m.x - 6).toFixed(1)}" y="${(m.y - 6).toFixed(1)}" width="12" height="12" rx="2.5"/>`
      : `<circle class="ap ${m.kind}" cx="${m.x.toFixed(1)}" cy="${m.y.toFixed(1)}" r="${m.w / 2}"/>`;
    return dot + (q ? `<text class="name ${m.kind}" x="${q.x.toFixed(1)}" y="${q.y.toFixed(1)}" text-anchor="${q.an}" font-size="${fs}">${rows.length < 2 ? esc(m.name) : rows.map((r, i) => `<tspan x="${q.x.toFixed(1)}" dy="${i ? step : 0}">${esc(r)}</tspan>`).join('')}</text>` : '');
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${land}${lines.map(l => `<path class="${l.cls}" d="${path(l.pts)}"/>`).join('')}${drawn}</svg>`;
}
const OSM_LINK = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
const mapFigure = (kind, title, more, stop) => `<figure class="j-map" data-map="${kind}"${stop ? ` data-stop="${esc(stop)}"` : ''}><div class="j-map-box"></div><figcaption><b>${title}</b><span>${more}</span></figcaption></figure>`;
// How the way was done, under a map with roads
const roadsText = roads => (!roads.length ? '' : `${[...new Set(roads.map(r => TRIP_BY[r.by][1]))].join(' et ')}, ${roads.every(r => r.by === 'boat') ? 'trajet approximatif' : `par la route la plus probable · ${OSM_LINK}`}`);
// The plan of a town and the one of its surroundings, and the button that draws them when one is missing
function planHTML(t, stop, title) {
  const s = planStop(t, stop), figs = [s.plan && townPlan(t, s).length ? mapFigure('plan', title, OSM_LINK, s.id) : '', s.around && aroundMarks(t, s).length ? mapFigure('around', `Autour ${esc(ofName(s.place))}`, OSM_LINK, s.id) : ''].filter(Boolean);
  const maps = figs.length > 1 ? `<div class="j-stop-maps">${figs.join('')}</div>` : figs.join('');
  if (!missingPlans(t, s).length) return maps;
  return `${maps}<p class="j-plan-new">${planning.has(s.id) ? `Le plan ${esc(ofName(s.place))} se dessine…` : `<button type="button" class="j-comment-open" data-plan-new="${esc(t.id)}|${esc(s.id)}">📍 Dessiner le plan ${esc(ofName(s.place))}</button>`}</p>`;
}
function tripMapsHTML(t) {
  const s = t.sheet;
  const maps = [
    s && t.flights.some(f => AIRPORTS[f.from] && AIRPORTS[f.to]) ? mapFigure('air', 'Les vols', '') : '',
    isTownTrip(s) ? planHTML(s, s.stops[0], 'Sur place') : '',
    hasRoadMap(s) ? mapFigure('road', t.flights.length ? 'Sur place' : 'Le trajet', roadsText(mainRoads(s)) || (roadMapData(s).plan ? OSM_LINK : '')) : ''
  ].join('');
  return maps ? `<div class="j-maps">${maps}</div>` : '';
}
// Drawn when the trip opens (its box has a size only then), and again when the window changes
async function fillTripMaps(d) {
  const figs = [...d.querySelectorAll('.j-map')];
  if (!figs.length) return;
  const t = journalTrips().find(x => tripKey(x) === d.dataset.trip);
  if (!t) return;
  const conn = t.conn || connectionsOf(t.flights), stopOf = f => t.sheet.stops.find(x => x.id === f.dataset.stop);
  const data = { air: (f, tracks) => airMapData(t, conn, tracks), road: () => roadMapData(t.sheet), plan: f => townMapData(t.sheet, stopOf(f)), around: f => aroundMapData(t.sheet, stopOf(f)) };
  const said = { air: () => `Les vols du voyage : ${t.flights.map(x => `${city(x.from)} à ${city(x.to)}`).join(', ')}`, road: () => `Le trajet sur place : ${t.sheet.stops.map(x => x.place).join(', ')}`, plan: f => `Plan de ${stopOf(f).place} : ${townMarks(t.sheet, stopOf(f)).map(x => x.name).join(', ')}`, around: f => `Autour ${ofName(stopOf(f).place)} : ${aroundMarks(t.sheet, stopOf(f)).map(x => x.name).join(', ')}` };
  figs.forEach(f => { f.style.setProperty('--shape', mapShape(data[f.dataset.map](f)).toFixed(2)); });
  const draw = (f, tracks) => {
    const box = f.querySelector('.j-map-box'), W = Math.round(box.clientWidth), H = Math.round(box.clientHeight);
    if (W > 40 && H > 40) box.innerHTML = tripMapSVG(data[f.dataset.map](f, tracks), W, H, said[f.dataset.map](f));
  };
  figs.forEach(f => draw(f));
  const air = figs.find(f => f.dataset.map === 'air');
  if (!air || !t.flights.some(f => f.real?.track)) return;
  const tracks = await Promise.all(t.flights.map(f => trackOf(f).then(x => continuous(x.points || []))));
  if (!air.isConnected) return;
  draw(air, tracks);
  const n = tracks.filter(x => x.length > 1).length;
  air.querySelector('figcaption span').textContent = n === tracks.length ? 'trajet réel' : n ? 'trajet réel, en pointillé quand il manque' : '';
}
// Maps and photos of an open trip are loaded when it comes near the screen: "Tout déplier" opens many at once
const tripEye = new IntersectionObserver(seen => seen.forEach(x => {
  if (!x.isIntersecting) return;
  tripEye.unobserve(x.target);
  fillTripMaps(x.target);
  fillTripPhotos(x.target);
}), { rootMargin: '500px 0px' });
let mapsTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(mapsTimer);
  mapsTimer = setTimeout(() => {
    if (currentView() === 'journal') document.querySelectorAll('#journal .j-trip[open]').forEach(d => tripEye.observe(d));
    const w = RC && !RC.making && RC.slides[RC.i]?.ways;
    if (w) drawRecapWays(RC.el.querySelector('.rc-stage'), w);   // the maps of the recap, when a phone is turned
  }, 200);
});

// The inside of a trip, in the order it was lived: each flight at its hour, each stop after the flights of the day it starts.
// A stop without a date follows the one before it, or the flights of the first day
function tripBodyHTML(t, conn) {
  const items = t.flights.map((f, i) => ({ at: `${f.date || ''} ${f.departureTime || f.schedDep || '00:00'}`, k: i, html: passHTML(f, conn[i]) }));
  let day = t.flights[0]?.date || '';
  if (t.sheet) t.sheet.stops.forEach((s, i) => { day = s.from || day; items.push({ at: `${day} ~`, k: i, html: stopHTML(s, t.sheet) }); });
  if (t.sheet) items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.k - b.k));
  return `${t.sheet ? `<div class="j-story">${t.sheet.story ? `<p>${esc(t.sheet.story)}</p>` : ''}${tripNoteHTML(t.sheet)}</div>` : ''}${tripMapsHTML(t)}
    <ol class="j-flights">${items.map(x => x.html).join('')}</ol>${tripAddHTML(t)}`;
}
// Under every trip, whatever its year: what can be added to it. A trip with flights gets its sheet the first time something is told.
// A trip remembered without any date has nothing to tie a sheet or a photo to
function tripAddHTML(t) {
  if (!sheets || !(t.sheet || keysOf(t).length)) return '';
  const key = esc(tripKey(t)), photos = !!albumTrip(t);
  return `<div class="j-add">${t.sheet ? `<button type="button" class="j-comment-open" data-stop-edit="${esc(t.sheet.id)}|">+ Étape</button>` : `<button type="button" class="j-comment-open" data-trip-tell="${key}">+ Étapes et récit</button>`}${photos ? `<button type="button" class="j-comment-open" data-trip-album="${key}">+ Photos</button>` : ''}</div>
    ${photos ? `<div class="j-photos" data-trip-photos="${key}" hidden></div>` : ''}`;
}
// The photos of the album for a trip, loaded when it opens. A click shows the photo in large
let albumReading = null;   // many trips may open at once: one request
async function fillTripPhotos(d) {
  const box = d.querySelector('[data-trip-photos]');
  if (!box || box.dataset.done) return;
  box.dataset.done = '1';
  try {
    if (!albumLoaded) await (albumReading = albumReading || loadAlbum().finally(() => { albumReading = null; }));
    const items = tripItems(oneTrip(box.dataset.tripPhotos)).filter(x => x.kind === 'photo');
    box.innerHTML = items.map(x => `<button type="button" data-photo="${esc(x.id)}" aria-label="Voir la photo en grand"></button>`).join('');
    box.hidden = !items.length;
    for (const x of items) {
      const url = await mediaURL(x), b = box.querySelector(`[data-photo="${CSS.escape(x.id)}"]`);
      if (!b) return;
      b.innerHTML = `<img src="${url}" alt="">`;
    }
  } catch (e) { box.dataset.done = ''; }
}
// The album changed: the trips already open show their photos again
function refreshTripPhotos() {
  document.querySelectorAll('#journal [data-trip-photos][data-done="1"]').forEach(b => { b.dataset.done = ''; fillTripPhotos(b.closest('.j-trip')); });
}
async function openTripPhoto(id) {
  const x = album.items.find(i => i.id === id);
  if (!x) return;
  showStatPopup('Photo du voyage', `<img class="j-photo-big" src="${await mediaURL(x)}" alt="">`);
}
const tripToggleText = t => (t.sheet ? ['Voir le voyage', 'Masquer le voyage'] : t.flights.length > 1 ? [`Voir les ${t.flights.length} vols`, 'Masquer les vols'] : ['Voir le vol', 'Masquer le vol']);
const stopsLine = s => (s && s.stops.length ? `<p class="j-stops">${s.stops.map(x => esc(x.place)).join(' · ')}</p>` : '');
// A trip without a flight: the same card, with the way it was made in place of the airports
function groundTripHTML(t) {
  const s = t.sheet, key = tripKey(t), [icon, by] = TRIP_BY[s.by], days = daysBetween(s.start, s.end) + 1;
  const way = [s.from, ...s.stops, s.from].filter(Boolean).map(x => x.place).filter((p, i, a) => p !== a[i - 1]);
  return `<details class="j-trip j-ground" data-trip="${esc(key)}"${openTrips.has(key) ? ' open' : ''}>
    <summary class="j-trip-head">
      <div class="j-trip-title">${t.countries.length ? `<span class="j-trip-flags">${t.countries.map(countryFlag).join(' ')}</span>` : ''}${esc(s.title)}</div>
      <div class="j-itin j-road"><b aria-hidden="true">${icon}</b>${way.map(p => `<span>${esc(p)}</span>`).join('<i aria-hidden="true">→</i>')}</div>
      <div class="j-chips">
        <span>${s.start === s.end ? formatDate(s.start) : `${formatDate(s.start)} → ${formatDate(s.end)}`}</span>
        ${days > 1 ? `<span>${days} jours</span>` : ''}
        <span>${by}</span>
        ${t.people.map(p => `<span class="person">${esc(p)}</span>`).join('')}
      </div>
      ${tripToggleHTML(t)}
    </summary>
    ${tripBodyHTML(t, [])}
  </details>`;
}

let journalYear = '';   // '' = every year

// The trip as a chain of airport codes: OSL → FRA → SIN … ; a connection (left the same day) is shown lighter
function itineraryHTML(list) {
  const parts = [];
  list.forEach((f, i) => {
    if (i === 0) parts.push(`<span>${esc(f.from)}</span>`);
    else if (list[i - 1].to !== f.from) parts.push('<em>…</em>', `<span>${esc(f.from)}</span>`);
    const next = list[i + 1];
    const transit = isConnection(f, next);
    parts.push(`<span class="${transit ? 'via' : ''}"${transit ? ' title="Correspondance"' : ''}>${esc(f.to)}</span>`);
  });
  return parts.join('<i aria-hidden="true">→</i>');
}

// One flight of the Journal, dated or remembered: the same card, with "–" where nothing is known
function passHTML(f, connection) {
  const attrs = f.memory ? `data-mem="${f.ti}:${f.li}"` : `data-flight="${esc(f.id)}"`;
  const top = [esc(flightWhen(f)), depShown(f), connection ? 'correspondance' : ''].filter(Boolean).join(' · ');
  return `<li class="pass j-flight" ${attrs} tabindex="0" role="button" aria-label="Voir le vol ${esc(f.from)} vers ${esc(f.to)}, ${esc(flightWhen(f))}">
    <div class="pass-main">
      <div class="pass-top"><span>${top}${f.photo ? ' <span class="has-photo" title="Photo dans la fiche du vol" aria-label="avec photo">📷</span>' : ''}</span><span>${esc([f.airline, f.flightNumber].filter(Boolean).join(' '))}</span></div>
      <div class="pass-route"><b>${esc(f.from)}</b><span class="line"></span><b>${esc(f.to)}</b></div>
      <div class="pass-cities"><span>${esc(city(f.from))}</span><span>${esc(city(f.to))}</span></div>
      ${f.notes ? `<p class="j-notes">${esc(f.notes)}</p>` : ''}
    </div>
    <div class="stub">
      <div><div class="k">siège</div><div class="v">${esc(f.seat || '–')}</div></div>
      <div><div class="k">durée</div><div class="v sm">${durShown(f) || '–'}</div></div>
      <div><div class="k">avion</div><div class="t">${esc(f.aircraftType || '–')}</div></div>
    </div>
  </li>`;
}
// Connections inside a list of flights: remembered ones say so, dated ones follow the rule of the trips
const connectionsOf = list => list.map((f, i) => f.memory ? f.connection : isConnection(f, list[i + 1]));

// Remembered trips shaped like the trips of the Journal (no dates: a year, a text, an order).
// A remembered trip can also hold dated flights (t.dated: [{ id, at }]), shown in their place.
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
function memoryJournalTrips() {
  return memoryTrips.map((t, idx) => {
    const items = t.legs.map((_, li) => memFlight(idx, li));
    (t.dated || []).slice().sort((a, b) => a.at - b.at).forEach(d => {
      const f = flights.find(x => x.id === d.id);
      if (f) items.splice(Math.min(d.at, items.length), 0, f);
    });
    const conn = connectionsOf(items);
    const origin = items[0].from, stops = [];
    items.forEach((f, i) => { if (!conn[i] && city(f.to) !== city(origin) && !stops.includes(f.to)) stops.push(f.to); });   // home is a city (LCCT and KUL)
    const km = items.reduce((s, f) => s + (f.distKm || 0), 0);
    const people = [...new Set(items.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && !/^seule?$/i.test(p))))];
    // Every flight dated: the trip shows its dates like the other dated trips
    const allDated = !t.legs.length;
    const first = items[0], last = items[items.length - 1];
    return {
      memory: true, allDated, idx, title: t.title, when: t.when, note: t.note, legs: t.legs, flights: items, conn,
      ...(allDated ? { dStart: first.date, dEnd: arrivalDay(last) } : {}),
      places: t.title ? [t.title] : stops.map(city), countries: [...new Set(stops.map(c => AIRPORTS[c]?.country).filter(Boolean))],
      people, km, ...((P => P
        ? { start: `${P.start}-12-99`, year: P.label }
        : { start: allDated ? first.date : (t.sort || String(t.year)).padEnd(7, '-06') + '-15', year: String(t.year) })(!(t.dated || []).length && tripPeriod(t)))
    };
  }).filter(t => t.flights.length);
}
// Dated flights that belong to a remembered trip (they leave the automatic trips of the Journal)
const flightsInMemoryTrips = () => new Set(memoryTrips.flatMap(t => (t.dated || []).map(d => d.id)));
// A connection is drawn lighter: the next flight gets the same pretend day, any other one a new day
function memoryItinerary(items, conn) {
  let day = 0;
  return items.map((f, i) => { const x = { from: f.from, to: f.to, date: 'j' + day, arrivalDate: null }; if (!conn[i]) day++; return x; });   // only for drawing connections
}
function memoryTripHTML(t) {
  const key = tripKey(t);
  const legs = t.legs;
  const days = t.allDated ? daysBetween(t.dStart, t.dEnd) + 1 : 0;
  const when = t.allDated ? (t.dStart === t.dEnd ? formatDate(t.dStart) : `${formatDate(t.dStart)} → ${formatDate(t.dEnd)}`) : t.when;
  return `<details class="j-trip${t.allDated ? '' : ' j-memory'}" data-trip="${esc(key)}"${openTrips.has(key) ? ' open' : ''}>
    <summary class="j-trip-head">
      <div class="j-trip-title">${t.countries.length ? `<span class="j-trip-flags">${t.countries.map(countryFlag).join(' ')}</span>` : ''}${esc(t.sheet?.title || t.places.join(' · '))}</div>
      <div class="j-itin">${itineraryHTML(memoryItinerary(t.flights, t.conn))}</div>${stopsLine(t.sheet)}
      <div class="j-chips">
        <span>${esc(when)}</span>
        ${days > 1 ? `<span>${days} jours</span>` : ''}
        ${t.allDated ? '' : `<span class="memo">${legs.every(l => l.date) ? 'de mémoire' : legs.some(l => l.date) || t.flights.length > legs.length ? 'de mémoire · dates en partie connues' : 'de mémoire · dates inconnues'}</span>`}
        <span>${plural(t.flights.length, 'vol', 'vols')}</span>
        <span>${fmtInt(t.km)} km</span>
        ${t.people.map(p => `<span class="person">${esc(p)}</span>`).join('')}
      </div>
      ${t.note ? `<p class="j-notes" style="margin-top:8px">${esc(t.note)}</p>` : ''}
      ${tripToggleHTML(t)}
    </summary>
    ${tripBodyHTML(t, t.conn)}
  </details>`;
}
// Journal: each trip shows its head only; its flights open with a click. Open trips stay open while the page is open.
const openTrips = new Set();
const tripKey = t => t.ground ? `v${t.sheet.id}` : t.memory ? `m${t.year}-${t.title}` : `d${t.flights[0].id}`;
const tripToggleHTML = t => { const [show, hide] = tripToggleText(t); return `<span class="j-toggle" aria-hidden="true"><span class="j-show">${show} ▾</span><span class="j-hide">${hide} ▴</span></span>`; };
function updateJournalAllButton() {
  const b = $('journal-all'), all = [...document.querySelectorAll('#journal .j-trip')];
  if (!b) return;
  b.hidden = !all.length;
  const allOpen = all.length && all.every(d => d.open);
  b.textContent = allOpen ? 'Tout replier' : 'Tout déplier';
  b.setAttribute('aria-pressed', String(!!allOpen));
}

function renderJournal() {
  const el = $('journal');
  if (!flights.length && !memoryTrips.length && !journalTrips().length) {
    $('journal-summary').textContent = '';
    $('journal-years').innerHTML = '';
    el.innerHTML = hasHistory()
      ? `<div class="empty-state"><div class="emoji">📔</div><p>Le journal raconte les voyages vol par vol, avec les dates.<br>L'historique (${fmtInt(logTotals().n)} vols, sans dates) se trouve dans les onglets Trajets et Carte.</p><button class="btn btn-primary" onclick="openModal()">+ Ajouter un vol</button></div>`
      : '<div class="empty-state"><div class="emoji">📔</div><p>Aucun vol pour l\'instant.</p><button class="btn btn-primary" onclick="openModal()">+ Ajouter le premier vol</button></div>';
    return;
  }
  // Most recent trip first; flights inside a trip stay in order. Remembered trips take their place by year.
  const all = journalTrips().sort((a, b) => a.start.localeCompare(b.start)).reverse();
  const years = [...new Set(all.map(t => t.year || t.start.slice(0, 4)))].sort().reverse();
  if (journalYear && !years.includes(journalYear)) journalYear = '';
  const trips = journalYear ? all.filter(t => (t.year || t.start.slice(0, 4)) === journalYear) : all;
  const nFlights = trips.reduce((s, t) => s + t.flights.length, 0), nGround = trips.filter(t => t.ground && !t.sheet.keys.length).length;
  $('journal-summary').textContent = `${plural(trips.length, 'voyage', 'voyages')} · ${plural(nFlights, 'vol', 'vols')}${nGround ? ` · ${nGround} sans avion` : ''}${journalYear ? ' en ' + journalYear : ''}`;
  $('journal-years').innerHTML = ['', ...years].map(y => `<button type="button" class="pill${y === journalYear ? ' on' : ''}" data-journal-year="${esc(y)}" aria-pressed="${y === journalYear}">${y ? esc(y) : 'Toutes les années'}</button>`).join('');
  pillsInView($('journal-years'));

  const byYear = {};
  trips.forEach(t => { const y = t.year || t.start.slice(0, 4); (byYear[y] = byYear[y] || []).push(t); });

  const nHeritage = heritageSeen().length;
  el.innerHTML = `<div class="j-tools">${sheets ? '<button type="button" class="pill" id="journal-add">+ Voyage sans vol</button>' : ''}${nHeritage ? `<button type="button" class="pill" id="journal-heritage">Patrimoine mondial · ${plural(nHeritage, 'site', 'sites')}</button>` : ''}<button type="button" class="pill" id="journal-all">Tout déplier</button></div>`
    + Object.keys(byYear).sort().reverse().map(year => {
    const list = byYear[year];
    const n = list.reduce((s, t) => s + t.flights.length, 0);
    const km = list.reduce((s, t) => s + t.km, 0);
    return `<div class="j-year"><h2>${esc(year)}</h2><span>${plural(list.length, 'voyage', 'voyages')} · ${plural(n, 'vol', 'vols')} · ${fmtInt(km)} km</span></div>
      ${list.map(t => {
        if (t.ground) return groundTripHTML(t);
        if (t.memory) return memoryTripHTML(t);
        const days = daysBetween(t.start, t.end) + 1;
        const dates = t.start === t.end ? formatDate(t.start) : `${formatDate(t.start)} → ${formatDate(t.end)}`;
        const key = tripKey(t);
        return `<details class="j-trip" data-trip="${esc(key)}"${openTrips.has(key) ? ' open' : ''}>
          <summary class="j-trip-head">
            <div class="j-trip-title">${t.countries.length ? `<span class="j-trip-flags">${t.countries.map(countryFlag).join(' ')}</span>` : ''}${esc(t.sheet?.title || t.places.join(' · '))}</div>
            <div class="j-itin">${itineraryHTML(t.flights)}</div>${stopsLine(t.sheet)}
            <div class="j-chips">
              <span>${dates}</span>
              ${days > 1 ? `<span>${days} jours</span>` : ''}
              <span>${plural(t.flights.length, 'vol', 'vols')}</span>
              <span>${fmtInt(t.km)} km</span>
              ${t.people.map(p => `<span class="person">${esc(p)}</span>`).join('')}
            </div>
            ${tripToggleHTML(t)}
          </summary>
          ${tripBodyHTML(t, connectionsOf(t.flights))}
        </details>`;
      }).join('')}`;
  }).join('');
  updateJournalAllButton();
  el.querySelectorAll('.j-trip[open]').forEach(d => tripEye.observe(d));
}

// ═══════════════════════════════════════
//  INSOLITE: curious facts, from the whole logbook (history included when it counts)
// ═══════════════════════════════════════
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOON_KM = 384400;

// The four extreme airports, with how far each is from the farthest possible one (also used for the whole logbook)
function extremesHTML(aps) {
  const pick = better => aps.reduce((best, c) => (!best || better(AIRPORTS[c], AIRPORTS[best])) ? c : best, null);
  const lat = a => `${Math.abs(a.lat).toFixed(1)}° ${a.lat >= 0 ? 'N' : 'S'}`;
  const lon = a => `${Math.abs(a.lon).toFixed(1)}° ${a.lon >= 0 ? 'E' : 'O'}`;
  const ext = [
    ['n', '↑', pick((a, b) => a.lat > b.lat), lat],
    ['s', '↓', pick((a, b) => a.lat < b.lat), lat],
    ['e', '→', pick((a, b) => a.lon > b.lon), lon],
    ['w', '←', pick((a, b) => a.lon < b.lon), lon]
  ];
  return ext.map(([k, arrow, code, coord]) => `<button type="button" class="ext" onclick="openAirportOnMap('${esc(code)}')">
      <span class="ext-dir"><i aria-hidden="true">${arrow}</i>${EXT_LABEL[k]}</span>
      <b>${esc(code)}</b><span class="ext-city">${esc(city(code))}, ${esc(countryName(AIRPORTS[code].country))}</span>
      <span class="ext-coord">${coord(AIRPORTS[code])}</span>
      ${extRecordNote(k, AIRPORTS[code])}
    </button>`).join('');
}

// ─── Insolite: the list behind each card ───
// renderFun fills funPopups with one function per card; a click on the card calls it
let funPopups = {};
function showFunPopup(key) { if (funPopups[key]) funPopups[key](); }
// A remembered flight of the history in a popup list
function memLi({ t, l, ti, li }, i, value = '') {
  const when = l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${l.year || t.year}`;
  return `<li${goAttrs('data-mem', `${ti}:${li}`)}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(l.from)} → ${esc(l.to)}</span>
    <span class="stat-popup-sub">${esc(city(l.from))} → ${esc(city(l.to))}, ${esc(when)}</span>
    <span class="stat-popup-value">${value}</span>
  </li>`;
}
// Flights with a known day: dated ones, and remembered ones whose exact day is known
const flightsWithDay = () => [...flights, ...allMemFlights().filter(f => f.date)];
const goOf = f => f.memory ? goAttrs('data-mem', `${f.ti}:${f.li}`) : goAttrs('data-flight', f.id);
// A popup row for any flight, dated or remembered
const anyLi = (f, i, value) => f.memory ? memLi({ t: memoryTrips[f.ti], l: memoryTrips[f.ti].legs[f.li], ti: f.ti, li: f.li }, i, value) : flightLi(f, i, value);
// A titled list in a popup with several lists (the popup scrolls as a whole)
const popupSection = (label, rows) => rows.length ? `<div class="section-label pl-label">${label}</div><ul class="stat-popup-list pl-free">${rows.join('')}</ul>` : '';
// "Mes vols", filtered by a search (a travel companion)
function openFlightsSearch(q) {
  flightsView = 'flights';
  $('search-input').value = q; $('filter-year').value = ''; $('filter-class').value = '';
  showView('flights');
}
// Countries under a flight: those its track crosses, and those of its two airports
const overCC = f => [...new Set([...(f.real?.over || []), AIRPORTS[f.from]?.country, AIRPORTS[f.to]?.country].filter(Boolean))];
// One country seen from above: the flights over it
function showOverPopup(cc) {
  const list = flights.filter(f => f.real?.over?.includes(cc)).sort(byDateDesc);
  showStatPopup(`${countryFlag(cc)} ${countryName(cc)}, vu du ciel`, `<button type="button" class="more-btn" style="margin:0 0 6px" data-over="all">‹ Tous les pays survolés</button>
    ${popupSection(plural(list.length, 'vol au-dessus', 'vols au-dessus'), list.map((f, i) => flightLi(f, i, esc(f.airline || ''))))}`);
}
// The flights of the other logbooks, for the aircraft in common: the copy of this device first, then once the real file
const otherLogs = new Map();   // id -> flights
const otherLogsAsked = new Map();   // id -> the request
function otherLogFlights(id) {
  if (!otherLogs.has(id)) {
    try { const d = JSON.parse(localStorage.getItem(CARNETS[id].cache) || 'null')?.doc; if (Array.isArray(d?.flights)) otherLogs.set(id, d.flights); } catch (e) {}
  }
  if (!otherLogsAsked.has(id)) {
    otherLogsAsked.set(id, queue(() => readDataFile(CARNETS[id].file)).then(({ doc }) => {
      const before = JSON.stringify(otherLogs.get(id) || []);
      otherLogs.set(id, Array.isArray(doc?.flights) ? doc.flights : []);
      if (id !== carnet && currentView() === 'fun' && JSON.stringify(otherLogs.get(id)) !== before) renderFun();
    }).catch(() => otherLogsAsked.delete(id)));   // offline: another try next time
  }
  return otherLogs.get(id) || [];
}
// The same, once the file has been read
async function otherLogRead(id) { otherLogFlights(id); await otherLogsAsked.get(id); return otherLogs.get(id) || []; }
// Aircraft that two travelers know, and that one of them took at least once without the other
function sharedAircraft() {
  const day = f => `${f.date}|${f.from}|${f.to}`, regOf = f => String(f.registration || '').toUpperCase(), out = [];
  otherCarnets().forEach(id => {
    const theirs = otherLogFlights(id), theirDays = new Set(theirs.map(day)), myDays = new Set(flights.map(day));
    const mine = {};
    flights.forEach(f => { if (f.registration) (mine[f.registration] = mine[f.registration] || []).push(f); });
    Object.entries(mine).forEach(([reg, l]) => {
      const other = theirs.filter(f => regOf(f) === reg);
      if (!other.length) return;
      const alone = l.filter(f => !theirDays.has(day(f))), without = other.filter(f => !myDays.has(day(f))), both = l.filter(f => theirDays.has(day(f)));
      if (alone.length || without.length) out.push({ id, reg, type: l.find(f => f.aircraftType)?.aircraftType || '', alone, without, both, last: [...l, ...other].map(f => f.date).sort().pop() });
    });
  });
  return out.sort((a, b) => (b.alone.length + b.without.length) - (a.alone.length + a.without.length) || b.last.localeCompare(a.last));
}
// Every flight with one airline or one aircraft type: dated flights, then remembered flights
function showUsePopup(kind, key) {
  const dated = flights.filter(f => (kind === 'airline' ? f.airline : f.aircraftType) === key).sort(byDateDesc);
  const mem = kind === 'airline' ? memoryLegs(l => l.airline === key, '') : [];
  const deduced = kind === 'airline' && routes.some(r => (r.airline === key || r.airlineMix?.[key]) && r.count > (r.known || []).reduce((s, k) => s + k.n, 0));
  showStatPopup(`${kind === 'airline' ? '🛫' : '✈️'} ${key}`, `
    ${popupSection(plural(dated.length, 'vol daté', 'vols datés'), dated.map((f, i) => flightLi(f, i, esc(kind === 'airline' ? f.aircraftType || '' : f.airline || ''))))}
    ${popupSection(plural(mem.length, 'vol de mémoire', 'vols de mémoire'), mem.map((x, i) => memLi(x, i, esc(x.t.title || ''))))}
    ${deduced ? '<p class="muted pl-note">L\'historique de l\'Excel compte aussi des vols sans date, probablement avec cette compagnie.</p>' : ''}`);
}
// Favorite day: the 7 days in a chart; a click on a day lists its flights
function showWeekdayPopup(day) {
  const wd = Array.from({ length: 7 }, () => []);
  flightsWithDay().forEach(f => wd[new Date(f.date + 'T12:00:00Z').getUTCDay()].push(f));
  const max = Math.max(...wd.map(l => l.length));
  if (day == null) day = wd.findIndex(l => l.length === max);
  const list = wd[day].sort(byDateDesc);
  showStatPopup('📅 Vols par jour de la semaine', `
    <div class="wd-chart">${[1, 2, 3, 4, 5, 6, 0].map(i => `<button type="button" data-weekday="${i}" class="${i === day ? 'on' : ''}" aria-pressed="${i === day}">
      <b>${wd[i].length}</b><i style="height:${max ? Math.max(wd[i].length ? 6 : 2, Math.round(wd[i].length / max * 100)) : 2}%"></i><small>${WEEKDAYS[i].slice(0, 3)}</small></button>`).join('')}</div>
    ${popupSection(`${plural(list.length, 'vol', 'vols')} le ${WEEKDAYS[day]}`, list.map((f, i) => anyLi(f, i, esc(f.departureTime || f.schedDep || (f.memory ? f.airline : '')))))}`);
}

function renderFun() {
  const box = $('fun-container');
  if (!flights.length && !hasHistory()) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🧭</div><p>Ajoute des vols pour découvrir les curiosités de ton carnet.</p></div>';
    return;
  }
  const T = logTotals(), legs = T.legs, hist = hasHistory();
  const dated = [...flights].sort((a, b) => (a.date + (a.departureTime || '')).localeCompare(b.date + (b.departureTime || '')));
  const card = (icon, title, value, text, action, extra = '') => `<${action ? 'button type="button"' : 'div'} class="fun-card"${action ? ` onclick="${action}"` : ''}>
      <span class="fun-title"><i aria-hidden="true">${icon}</i>${title}</span>
      <b class="fun-value">${value}</b>
      <span class="fun-text">${text}</span>${extra}
    </${action ? 'button' : 'div'}>`;
  const flightLabel = f => `${esc(f.from)} → ${esc(f.to)}, ${formatDate(f.date)}`;
  const cards = [];
  funPopups = {};
  // A card with a list behind it: the click opens the popup built by pop()
  const popCard = (key, pop, ...args) => { funPopups[key] = pop; cards.push(card(...args.slice(0, 4), `showFunPopup('${key}')`, args[4] || '')); };

  // 1. To the Moon
  const moon = T.km / MOON_KM;
  cards.push(card('🌙', 'Vers la Lune', moon >= 1 ? `${moon.toFixed(1)}×` : `${Math.round(moon * 100)} %`,
    moon >= 1 ? `l'aller vers la Lune (${fmtInt(MOON_KM)} km), avec ${fmtInt(T.km)} km parcourus` : `du chemin vers la Lune (${fmtInt(MOON_KM)} km) : ${fmtInt(T.km)} km parcourus`,
    "showDistancePopup()"));

  // 2. The equator
  const crosses = (a, b) => AIRPORTS[a] && AIRPORTS[b] && AIRPORTS[a].lat * AIRPORTS[b].lat < 0;
  const cross = legs.filter(l => crosses(l.a, l.b)).sort((a, b) => b.n - a.n);
  const nCross = cross.reduce((s, l) => s + l.n, 0);
  if (nCross) {
    popCard('equator', () => {
      const d = flights.filter(f => crosses(f.from, f.to)).sort(byDateDesc);
      const m = memoryLegs(l => crosses(l.from, l.to), '');
      showStatPopup('🌐 Équateur franchi', `
        ${hist ? popupSection(`${plural(cross.length, 'trajet', 'trajets')}, ${plural(nCross, 'passage', 'passages')}`, cross.map((l, i) => routeLi(l.a, l.b, i, `${l.n}×`, `${fmtInt(l.km)} km`))) : ''}
        ${popupSection(plural(d.length, 'vol daté', 'vols datés'), d.map((f, i) => flightLi(f, i, `${fmtInt(f.distKm || getDistance(f.from, f.to))} km`)))}
        ${popupSection(plural(m.length, 'vol de mémoire', 'vols de mémoire'), m.map((x, i) => memLi(x, i, esc(x.l.airline || ''))))}
        ${hist && nCross > d.length + m.length ? `<p class="muted pl-note">Les autres passages viennent de l'historique de l'Excel, sans date : ils apparaissent dans les trajets.</p>` : ''}`);
    }, '🌐', 'Équateur franchi', fmtInt(nCross), `${nCross > 1 ? 'fois' : 'fois'}, sur ${plural(cross.length, 'trajet', 'trajets')} : ${cross.slice(0, 3).map(l => `${esc(city(l.a))} ↔ ${esc(city(l.b))}`).join(', ')}${cross.length > 3 ? '…' : ''}`);
  } else {
    const codes = Object.keys(airportPassages()).filter(c => AIRPORTS[c]);
    const near = codes.reduce((b, c) => !b || Math.abs(AIRPORTS[c].lat) < Math.abs(AIRPORTS[b].lat) ? c : b, null);
    if (near) cards.push(card('🌐', 'Équateur franchi', 'pas encore', `Au plus près : ${esc(near)}, ${esc(city(near))}, à ${Math.abs(AIRPORTS[near].lat).toFixed(1)}° ${AIRPORTS[near].lat >= 0 ? 'N' : 'S'}`, `openAirportOnMap('${esc(near)}')`));
  }

  // 3. The alphabet of airport codes
  const codes = Object.keys(airportPassages()).filter(c => AIRPORTS[c]);
  const letters = new Set(codes.map(c => c[0]));
  const missing = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(x => !letters.has(x));
  popCard('abc', () => {
    const p = airportPassages();
    showStatPopup('🔤 Alphabet des aéroports', `<ul class="stat-popup-list abc-list">${[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(x => {
      const aps = codes.filter(c => c[0] === x).sort((a, b) => p[b] - p[a] || a.localeCompare(b));
      return `<li class="${aps.length ? '' : 'abc-none'}"><span class="abc-l">${x}</span><span class="abc-aps">${aps.length ? aps.map(c =>
        `<button type="button" class="abc-ap" data-airport="${esc(c)}"><b>${esc(c)}</b> ${esc(city(c))} <small>${fmtInt(p[c])}</small></button>`).join('') : '<span class="muted">pas encore</span>'}</span></li>`;
    }).join('')}</ul><p class="muted pl-note">Le chiffre : nombre de passages (départs et arrivées).</p>`);
  }, '🔤', 'Alphabet des aéroports', `${letters.size}/26`,
    missing.length ? `premières lettres des codes déjà collectées. Il manque : ${missing.join(', ')}` : 'toutes les lettres : alphabet complet !',
    `<span class="fun-abc" aria-hidden="true">${[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(x => `<i class="${letters.has(x) ? 'on' : ''}">${x}</i>`).join('')}</span>`);

  // 4. The same aircraft more than once
  const byReg = {};
  dated.forEach(f => { if (f.registration) (byReg[f.registration] = byReg[f.registration] || []).push(f); });
  const again = Object.entries(byReg).filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || b[1][b[1].length - 1].date.localeCompare(a[1][a[1].length - 1].date));
  if (again.length) {
    const [reg, list] = again[0];
    popCard('again', () => showStatPopup('🔁 Le même avion, plusieurs fois', again.map(([r, l]) =>
      popupSection(`${esc(r)}${l[0].aircraftType ? ' · ' + esc(l[0].aircraftType) : ''} · ${l.length} vols`, [...l].sort(byDateDesc).map((f, i) => flightLi(f, i, esc(f.airline || ''))))).join('')),
      '🔁', 'Le même avion, plusieurs fois', fmtInt(again.length), `${again.length > 1 ? 'avions pris plusieurs fois' : 'avion pris plusieurs fois'} : ${again.slice(0, 3).map(([r, l]) => `${esc(r)} (${l.length}×${l[0].airline ? ', ' + esc(l[0].airline) : ''})`).join(', ')}. Par exemple ${esc(reg)} le ${list.map(f => formatDate(f.date)).join(' et le ')}`);
  }

  // 5. Favorite day of the week (dated flights, and remembered ones with an exact day)
  const withDay = flightsWithDay().sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime) || (a.li || 0) - (b.li || 0));
  if (withDay.length) {
    const wd = Array(7).fill(0);
    withDay.forEach(f => wd[new Date(f.date + 'T12:00:00Z').getUTCDay()]++);
    const max = Math.max(...wd), top = wd.indexOf(max);
    const order = [1, 2, 3, 4, 5, 6, 0];
    popCard('weekday', () => showWeekdayPopup(), '📅', 'Jour préféré pour voler', WEEKDAYS[top], `${plural(max, 'vol', 'vols')} le ${WEEKDAYS[top]}, sur ${plural(withDay.length, 'vol avec une date', 'vols avec une date')}`,
      `<span class="fun-week" aria-hidden="true">${order.map(i => `<span><i style="height:${max ? Math.max(wd[i] ? 8 : 2, Math.round(wd[i] / max * 100)) : 2}%"${i === top ? ' class="on"' : ''}></i><small>${WEEKDAYS[i].slice(0, 2)}</small></span>`).join('')}</span>`);
  }

  // 6. Night flights (take-off between 22:00 and 04:59, local time)
  const night = dated.filter(f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; });
  if (night.length) {
    const last = night[night.length - 1];
    popCard('night', () => showStatPopup('🌃 Vols de nuit', `<p class="muted pl-note" style="margin:0 0 4px">Décollage entre 22 h et 5 h, heure locale.</p>
      <ul class="stat-popup-list">${[...night].sort(byDateDesc).map((f, i) => flightLi(f, i, esc(f.departureTime || f.schedDep))).join('')}</ul>`),
      '🌃', 'Vols de nuit', fmtInt(night.length), `${night.length > 1 ? 'décollages' : 'décollage'} entre 22 h et 5 h. Le dernier : ${flightLabel(last)}, à ${esc(last.departureTime || last.schedDep)}`);
  }

  // 7. Most flights in one day (remembered flights with an exact day count too)
  if (withDay.length) {
    const byDay = {};
    withDay.forEach(f => (byDay[f.date] = byDay[f.date] || []).push(f));
    const days = Object.entries(byDay).filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || b[0].localeCompare(a[0]));
    if (days.length) {
      const [day, list] = days[0];
      popCard('day', () => showStatPopup('⚡ Les jours avec plusieurs vols', `<ul class="stat-popup-list">${days.map(([d, l], i) => `<li${goOf(l[0])}>
          <span class="stat-popup-rank">${i + 1}</span>
          <span class="stat-popup-label" style="color:var(--accent2)">${[l[0].from, ...l.map(f => f.to)].map(esc).join(' → ')}</span>
          <span class="stat-popup-sub">${formatDate(d)}</span>
          <span class="stat-popup-value">${l.length} vols</span></li>`).join('')}</ul>`),
        '⚡', 'Le plus de vols en un jour', fmtInt(list.length), `le ${formatDate(day)} : ${[list[0].from, ...list.map(f => f.to)].map(esc).join(' → ')}`);
    }
  }

  // 8. Longest time without flying (only when every flight is dated: the history has no dates)
  if (!hist && dated.length > 1) {
    const gaps = [];
    for (let i = 1; i < dated.length; i++) gaps.push({ d: daysBetween(dated[i - 1].arrivalDate || dated[i - 1].date, dated[i].date), a: dated[i - 1], b: dated[i] });
    gaps.sort((x, y) => y.d - x.d);
    const best = gaps[0];
    if (best && best.d > 0) popCard('pause', () => showStatPopup('🏡 Les plus longues pauses', `<ul class="stat-popup-list">${gaps.slice(0, 10).filter(g => g.d > 0).map((g, i) => `<li${goAttrs('data-flight', g.b.id)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label">${fmtInt(g.d)} jours</span>
        <span class="stat-popup-sub">du ${formatDate(g.a.arrivalDate || g.a.date)} au ${formatDate(g.b.date)}, reprise ${esc(g.b.from)} → ${esc(g.b.to)}</span>
        <span class="stat-popup-value"></span></li>`).join('')}</ul>`),
      '🏡', 'La plus longue pause', `${fmtInt(best.d)} j`, `sans voler, du ${formatDate(best.a.arrivalDate || best.a.date)} au ${formatDate(best.b.date)}`);
  }

  // 9. Travel companions
  const comp = {};
  dated.forEach(f => (f.coTravelers || '').split(',').map(s => s.trim()).filter(s => s && !/^seule?$/i.test(s)).forEach(p => {
    const c = comp[p] = comp[p] || { n: 0, km: 0 }; c.n++; c.km += f.distKm || 0;
  }));
  const comps = Object.entries(comp).sort((a, b) => b[1].n - a[1].n);
  if (comps.length) {
    const [name, c] = comps[0];
    popCard('comp', () => showStatPopup('👨‍👧 En bonne compagnie', `<ul class="stat-popup-list">${comps.map(([p, x], i) => `<li${goAttrs('data-person', p)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2)">${esc(p)}</span>
        <span class="stat-popup-sub">${fmtInt(x.km)} km</span>
        <span class="stat-popup-value">${plural(x.n, 'vol', 'vols')}</span></li>`).join('')}</ul>
      <p class="muted pl-note">Sur les vols datés. Un clic sur un nom ouvre « Mes vols », filtré sur cette personne.</p>`),
      '👨‍👧', 'En bonne compagnie', esc(name), `${plural(c.n, 'vol', 'vols')} ensemble sur ${fmtInt(dated.length)}, soit ${fmtInt(c.km)} km${comps.length > 1 ? `. Puis ${comps.slice(1, 3).map(([p, x]) => `${esc(p)} (${x.n})`).join(', ')}` : ''}`);
  }

  // 10 to 13. Records from the real tracks. Without a known distance, a flight has no detour and no speed
  const tracked = dated.filter(f => f.real);
  const recCard = (icon, title, list, val, fmt, text) => {
    const ok = list.filter(f => Number.isFinite(val(f))).sort((a, b) => val(b) - val(a));
    if (!ok.length) return;
    const f = ok[0];
    popCard('rec' + Object.keys(funPopups).length, () => showStatPopup(`${icon} ${title} : les 10 premiers`, `<ul class="stat-popup-list">${ok.slice(0, 10).map((x, i) => flightLi(x, i, fmt(val(x)))).join('')}</ul>
      <p class="muted pl-note">Parmi ${plural(ok.length, 'vol', 'vols')} avec trajet réel (Flightradar24 ou FlightAware).</p>`),
      icon, title, fmt(val(f)), `${text(f)} · d'après ${plural(ok.length, 'vol', 'vols')} avec trajet réel`);
  };
  const mins = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
  recCard('🐢', 'Le plus long roulage', tracked.filter(f => f.real.offBlock), f => mins(f.real.offBlock, f.real.takeoff), v => `${Math.round(v)} min`,
    f => `entre la porte et le décollage, à ${esc(city(f.from))} : ${flightLabel(f)}`);
  recCard('↪️', 'Le plus gros détour', tracked.filter(f => f.real.km), f => f.real.km / (getDistance(f.from, f.to) || f.real.km) - 1, v => `+${Math.round(v * 100)} %`,
    f => `de distance en plus que la ligne droite (${fmtInt(f.real.km)} km au lieu de ${fmtInt(getDistance(f.from, f.to))}) : ${flightLabel(f)}`);
  recCard('🏔️', 'Le plus haut', tracked, f => f.real.maxAltFt, v => `${fmtInt(v)} ft`,
    f => `soit ${fmtInt(Math.round(f.real.maxAltFt * 0.3048 / 10) * 10)} m d'altitude : ${flightLabel(f)}${f.aircraftType ? ', ' + esc(f.aircraftType) : ''}`);
  recCard('💨', 'Le plus rapide', tracked.filter(f => f.real.km), f => f.real.km / (mins(f.real.takeoff, f.real.landing) / 60), v => `${fmtInt(v)} km/h`,
    f => `de moyenne entre le décollage et l'atterrissage : ${flightLabel(f)}`);

  // 14. Countries flown over: the tracks, and every country of the logbook (one takes off and lands over it)
  const overed = dated.filter(f => f.real?.over);
  if (overed.length) {
    const nOver = {};
    overed.forEach(f => f.real.over.forEach(cc => { nOver[cc] = (nOver[cc] || 0) + 1; }));
    const landed = new Set(usedAirportsAll().map(c => AIRPORTS[c].country).filter(Boolean));
    const byN = Object.keys(nOver).sort((a, b) => nOver[b] - nOver[a] || countryName(a).localeCompare(countryName(b), 'fr'));
    const never = byN.filter(cc => !landed.has(cc)), total = new Set([...landed, ...byN]).size;
    const ccLi = (cc, i) => `<li${goAttrs('data-over', cc)}><span class="stat-popup-rank">${i + 1}</span>
      <span class="stat-popup-label">${countryFlag(cc)} ${esc(countryName(cc))}</span><span class="stat-popup-sub"></span><span class="stat-popup-value">${plural(nOver[cc], 'vol', 'vols')}</span></li>`;
    popCard('over', () => showStatPopup('🔭 Pays survolés', `
      ${popupSection(`${plural(never.length, 'pays', 'pays')} où tu n'as jamais atterri`, never.map(ccLi))}
      ${popupSection('Les autres, vus aussi du sol', byN.filter(cc => landed.has(cc)).map(ccLi))}
      <p class="muted pl-note">D'après ${plural(overed.length, 'trajet réel', 'trajets réels')}, à partir de 10 km au-dessus d'un pays. Quand un trajet a un trou, les pays traversés à cet endroit ne sont pas comptés. Le total ajoute les pays de tes aéroports.</p>`),
      '🔭', 'Pays survolés', fmtInt(total), never.length ? `dont ${fmtInt(never.length)} où tu n'as jamais atterri : ${never.slice(0, 3).map(cc => `${esc(countryName(cc))} (${nOver[cc]}×)`).join(', ')}${never.length > 3 ? '…' : ''} · d'après ${plural(overed.length, 'trajet réel', 'trajets réels')}` : `tous vus aussi du sol · d'après ${plural(overed.length, 'trajet réel', 'trajets réels')}`);
  }

  // 15. The sun from the plane: sunsets and sunrises between take-off and landing
  const sunny = dated.filter(f => f.real?.sun), sunF = sunny.filter(f => f.real.sun.set || f.real.sun.rise).sort(byDateDesc);
  if (sunF.length) {
    const nSet = sunF.reduce((s, f) => s + f.real.sun.set, 0), nRise = sunF.reduce((s, f) => s + f.real.sun.rise, 0);
    const both = sunF.filter(f => f.real.sun.set && f.real.sun.rise);
    const list = (k, one, many) => popupSection(plural(sunF.filter(f => f.real.sun[k]).length, one, many), sunF.filter(f => f.real.sun[k]).map((f, i) => flightLi(f, i, esc(f.airline || ''))));
    popCard('sun', () => showStatPopup('🌅 Le soleil vu du ciel', `
      ${list('set', 'vol avec un coucher de soleil', 'vols avec un coucher de soleil')}${list('rise', 'vol avec un lever de soleil', 'vols avec un lever de soleil')}
      <p class="muted pl-note">Calculé minute par minute, à la position et à l'altitude de l'avion, sur ${plural(sunny.length, 'vol', 'vols')} avec heures réelles. Le côté du hublot et les nuages ne sont pas pris en compte.</p>`),
      '🌅', 'Le soleil vu du ciel', fmtInt(nSet + nRise), `${plural(nSet, 'coucher', 'couchers')} et ${plural(nRise, 'lever', 'levers')} de soleil pendant un vol${both.length ? `. Les deux dans le même vol : ${flightLabel(both[0])}` : `. Le dernier : ${flightLabel(sunF[0])}`}`);
  }

  // 16. Late at the start, on time at the end (both measured at the gate)
  const late = dated.map(flightPunct).filter(p => p && p.atGate && p.dep != null && p.arr != null && p.dep >= ON_TIME_MIN);
  const caught = late.filter(p => p.arr < ON_TIME_MIN).sort((a, b) => (b.dep - b.arr) - (a.dep - a.arr));
  if (late.length) {
    const best = caught[0], gain = p => `${p.dep - p.arr} min`;
    popCard('caught', () => showStatPopup('⏩ Retard rattrapé', `
      ${popupSection(`${plural(caught.length, 'vol arrivé', 'vols arrivés')} à l'heure quand même`, caught.map((p, i) => flightLi(p.f, i, gain(p))))}
      ${popupSection(plural(late.length - caught.length, 'vol resté en retard', 'vols restés en retard'), late.filter(p => p.arr >= ON_TIME_MIN).sort((a, b) => b.arr - a.arr).map((p, i) => flightLi(p.f, i, signMin(p.arr))))}
      <p class="muted pl-note">Vols partis de la porte avec ${ON_TIME_MIN} min de retard ou plus. À l'heure : à la porte d'arrivée moins de ${ON_TIME_MIN} min après l'heure prévue. Le chiffre : les minutes gagnées, puis le retard à l'arrivée.</p>`),
      '⏩', 'Retard rattrapé', `${caught.length} sur ${late.length}`, `${late.length > 1 ? 'vols partis' : 'vol parti'} en retard et ${caught.length > 1 ? 'arrivés' : 'arrivé'} à l'heure${best ? `. Le mieux : ${gain(best)} gagnées, ${flightLabel(best.f)}` : ''}`);
  }

  // 17. Rolling on the ground, between the gate and the runway
  const rolls = tracked.map(f => ({ f, out: f.real.offBlock ? mins(f.real.offBlock, f.real.takeoff) : null, in: f.real.onBlock ? mins(f.real.landing, f.real.onBlock) : null })).filter(r => r.out != null || r.in != null);
  if (rolls.length) {
    const outs = rolls.filter(r => r.out != null), ins = rolls.filter(r => r.in != null), avg = (l, k) => l.reduce((s, r) => s + r[k], 0) / l.length;
    const total = outs.reduce((s, r) => s + r.out, 0) + ins.reduce((s, r) => s + r.in, 0);
    const byAp = (l, k, side) => {
      const m = {};
      l.forEach(r => (m[r.f[side]] = m[r.f[side]] || []).push(r));
      return Object.entries(m).filter(([, x]) => x.length >= 3).map(([c, x]) => ({ c, n: x.length, v: avg(x, k) })).sort((a, b) => b.v - a.v);
    };
    const apLi = (x, i) => `<li${goAttrs('data-airport', x.c)}><span class="stat-popup-rank">${i + 1}</span><span class="stat-popup-label" style="color:var(--accent2)">${esc(x.c)}</span>
      <span class="stat-popup-sub">${esc(city(x.c))}, ${plural(x.n, 'vol', 'vols')}</span><span class="stat-popup-value">${Math.round(x.v)} min</span></li>`;
    popCard('rolling', () => showStatPopup('🚕 À rouler au sol', `
      ${popupSection('Avant le décollage, en moyenne', byAp(outs, 'out', 'from').map(apLi))}${popupSection('Après l\'atterrissage, en moyenne', byAp(ins, 'in', 'to').map(apLi))}
      <p class="muted pl-note">Du départ de la porte au décollage, puis de l'atterrissage à la porte, attentes comprises. Aéroports avec 3 vols mesurés ou plus.</p>`),
      '🚕', 'À rouler au sol', total >= 120 ? `${fmtInt(Math.round(total / 60))} h` : `${Math.round(total)} min`, `entre la porte et la piste, sur ${plural(rolls.length, 'vol', 'vols')}${outs.length && ins.length ? ` : ${Math.round(avg(outs, 'out'))} min avant le décollage et ${Math.round(avg(ins, 'in'))} min après l'atterrissage, en moyenne` : ''}`);
  }

  // 18. Aircraft in common with another traveler
  const shared = sharedAircraft();
  if (shared.length) {
    const s0 = shared[0], who = id => esc(CARNETS[id].label), years = l => [...new Set(l.map(f => f.date.slice(0, 4)))].sort().join(', ').replace(/, (\d+)$/, ' et $1');
    const story = s => [s.alone.length ? `toi sans ${who(s.id)} en ${years(s.alone)}` : '', s.without.length ? `${who(s.id)} sans toi en ${years(s.without)}` : '', s.both.length ? `ensemble en ${years(s.both)}` : ''].filter(Boolean).join(', ');
    const theirLi = (f, i, id) => `<li><span class="stat-popup-rank">${i + 1}</span><span class="stat-popup-label">${esc(f.from)} → ${esc(f.to)}</span>
      <span class="stat-popup-sub">${esc(city(f.from))} → ${esc(city(f.to))}, ${formatDate(f.date)}</span><span class="stat-popup-value">${who(id)}, sans toi</span></li>`;
    popCard('shared', () => showStatPopup('🤝 Avions partagés', shared.map(s => {
      const rows = [...s.alone.map(f => ({ f, v: `sans ${who(s.id)}` })), ...s.both.map(f => ({ f, v: 'ensemble' })), ...s.without.map(f => ({ f, v: null }))].sort((a, b) => b.f.date.localeCompare(a.f.date));
      return popupSection(`${esc(s.reg)}${s.type ? ' · ' + esc(s.type) : ''}`, rows.map((r, i) => (r.v ? flightLi(r.f, i, r.v) : theirLi(r.f, i, s.id))));
    }).join('') + '<p class="muted pl-note">Les avions présents dans deux carnets, que l\'un de vous a pris au moins une fois sans l\'autre.</p>'),
      '🤝', 'Avions partagés', fmtInt(shared.length), `${shared.length > 1 ? 'avions que vous connaissez tous les deux, pris aussi' : 'avion que vous connaissez tous les deux, pris aussi'} l'un sans l'autre. ${esc(s0.reg)} : ${story(s0)}`);
  }

  // 19 to 21. The temperature at take-off and landing: the coldest, the hottest, the biggest change in one flight.
  // Only what the airports measured: the extremes of a model are mostly its own errors
  const wxSeen = (f, k) => f.weather?.[k] && !f.weather[k].model;
  const wxEnds = dated.flatMap(f => ['from', 'to'].filter(k => wxSeen(f, k)).map(k => ({ f, k, t: f.weather[k].t })));
  if (wxEnds.length) {
    const wxNote = `<p class="muted pl-note">Au décollage et à l'atterrissage, sur ${plural(dated.filter(f => wxSeen(f, 'from') || wxSeen(f, 'to')).length, 'vol', 'vols')}. Source : ${WX_CREDIT.report}.</p>`;
    const endTxt = e => `${e.k === 'from' ? 'au décollage' : 'à l\'atterrissage'}, ${esc(city(e.f[e.k]))}`;
    const wxCard = (key, icon, title, list) => popCard(key, () => showStatPopup(`${icon} ${title} : les 10 premiers`, `<ul class="stat-popup-list">${list.slice(0, 10).map((e, i) => flightLi(e.f, i, `${degTxt(e.t)} ${esc(e.f[e.k])}`)).join('')}</ul>${wxNote}`),
      icon, title, degTxt(list[0].t), `${endTxt(list[0])} : ${flightLabel(list[0].f)}`);
    wxCard('cold', '🥶', 'Le plus froid', [...wxEnds].sort((a, b) => a.t - b.t));
    wxCard('hot', '🥵', 'Le plus chaud', [...wxEnds].sort((a, b) => b.t - a.t));
    const gaps = dated.filter(f => wxSeen(f, 'from') && wxSeen(f, 'to')).map(f => ({ f, a: f.weather.from.t, b: f.weather.to.t })).sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a));
    if (gaps.length) {
      const g = gaps[0], diff = x => Math.abs(Math.round(x.b) - Math.round(x.a));
      popCard('wxgap', () => showStatPopup('🌡️ Le plus grand écart : les 10 premiers', `<ul class="stat-popup-list">${gaps.slice(0, 10).map((x, i) => flightLi(x.f, i, `${degTxt(x.a)} → ${degTxt(x.b)}`)).join('')}</ul>${wxNote}`),
        '🌡️', 'Le plus grand écart', `${diff(g)}°`, `de température entre le départ et l'arrivée, de ${degTxt(g.a)} à ${degTxt(g.b)} : ${flightLabel(g.f)}`);
    }
  }

  // Firsts, year by year: countries, airports, routes, airlines and aircraft seen for the first time.
  // Dated flights, and remembered flights of the history when their year is known. Recomputed from the data:
  // flights added later (dated or remembered) move these years by themselves.
  const KINDS = [['country', 'Pays', 'Pays'], ['airport', 'Aéroport', 'Aéroports'], ['route', 'Trajet', 'Trajets'], ['airline', 'Compagnie', 'Compagnies'], ['aircraft', 'Avion', 'Avions']];
  const firstSeen = Object.fromEntries(KINDS.map(([k]) => [k, {}]));
  const see = (k, key, y) => { if (key && y && (!firstSeen[k][key] || y < firstSeen[k][key])) firstSeen[k][key] = y; };
  const seePlaces = (a, b, y) => {
    see('route', routeKey(a, b), y);
    [a, b].forEach(c => see('airport', c, y));
  };
  // Countries: the year of the first stay (as in the Passport, a connection left the same day is not a stay)
  const info = countryInfo(), stopCC = new Set(info.stopover.map(r => r.cc)), homeCC = AIRPORTS[homeAirport()]?.country;
  info.trips.forEach(t => t.flights.forEach((f, i) => {
    const next = t.flights[i + 1];
    if (!(isConnection(f, next))) see('country', AIRPORTS[f.to]?.country, arrivalDay(f).slice(0, 4));
    if (i === 0) see('country', AIRPORTS[f.from]?.country, f.date.slice(0, 4));
  }));
  memoryTrips.forEach(t => t.legs.forEach((l, i) => {
    if (!l.date && !l.year) return;   // a flight whose year is a range ("entre 1995 et 2000") sets no first
    const y = String(l.date ? l.date.slice(0, 4) : l.year);
    if (!l.connection) see('country', AIRPORTS[l.to]?.country, y);
    if (i === 0) see('country', AIRPORTS[l.from]?.country, y);
  }));
  dated.forEach(f => { const y = f.date.slice(0, 4); seePlaces(f.from, f.to, y); see('airline', f.airline, y); see('aircraft', f.aircraftType, y); });
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) { seePlaces(r.from, r.to, String(k.year)); see('airline', k.airline, String(k.year)); } }));
  // The home country counts from the first flight; countries only seen in a connection are left out
  if (homeCC) see('country', homeCC, [...Object.values(firstSeen.airport)].sort()[0]);
  Object.keys(firstSeen.country).forEach(cc => { if (stopCC.has(cc)) delete firstSeen.country[cc]; });
  // With a history: flights without a year could be older, so their places and airlines may have come earlier
  const maybe = Object.fromEntries(KINDS.map(([k]) => [k, new Set()]));
  routes.forEach(r => {
    const undated = r.count - (r.known || []).filter(k => k.year).reduce((t, k) => t + k.n, 0);
    if (undated <= 0) return;
    maybe.route.add(routeKey(r.from, r.to));
    [r.from, r.to].forEach(c => { maybe.airport.add(c); if (AIRPORTS[c]?.country) maybe.country.add(AIRPORTS[c].country); });
    // Airlines: only those that could have flown this route. If the route names none, the airlines
    // already seen on it (dated or remembered flights) that the Excel also lists at both airports.
    // Failing that, the airlines seen on it, then the airlines the Excel lists at both airports.
    const key = routeKey(r.from, r.to);
    const named = [r.airline, ...Object.keys(r.airlineMix || {})].filter(Boolean);
    const seen = [...new Set([...dated.filter(f => routeKey(f.from, f.to) === key).map(f => f.airline),
      ...(r.known || []).map(k => k.airline)].filter(Boolean))];
    const both = (airportAirlines[r.from] || []).filter(a => (airportAirlines[r.to] || []).includes(a));
    const seenBoth = seen.filter(a => both.includes(a));
    [named, seenBoth, seen, both].find(l => l.length)?.forEach(a => maybe.airline.add(a));
  });
  const tag = (k, key) => {
    const m = maybe[k].has(key);
    if (m) nMaybe++;
    const text = k === 'country' ? `${countryFlag(key)} ${esc(countryName(key))}`
      : k === 'route' ? (([a, b]) => a === b ? `${esc(a)} ↺ boucle` : `${esc(a)} ↔ ${esc(b)}`)(key.split('-'))
      : k === 'airport' ? `<b>${esc(key)}</b> ${esc(city(key))}` : esc(key);
    return `<button type="button" class="nt-tag nt-${k}${m ? ' fun-maybe' : ''}" data-kind="${k}" data-key="${esc(key)}"${m ? ' title="Peut-être plus tôt : l\'historique a aussi des vols sans année"' : ''}>${text}</button>`;
  };
  const newYears = [...new Set(KINDS.flatMap(([k]) => Object.values(firstSeen[k])))].sort().reverse();
  const first = newYears[newYears.length - 1];
  let nMaybe = 0;
  const news = newYears.map(y => `<div class="nt-row" role="row">
      <div class="nt-year" role="rowheader">${esc(y)}${y === first ? '<small>les premières</small>' : ''}</div>
      ${KINDS.map(([k, one, many]) => {
        const items = Object.keys(firstSeen[k]).filter(x => firstSeen[k][x] === y)
          .sort((a, b) => (k === 'country' ? countryName(a).localeCompare(countryName(b), 'fr') : a.localeCompare(b, 'fr')));
        return `<div class="nt-cell${items.length ? '' : ' nt-empty'}" role="cell" data-label="${items.length > 1 ? many : one}">${items.length ? items.map(x => tag(k, x)).join('') : '–'}</div>`;
      }).join('')}
    </div>`).join('');
  const unknownYear = KINDS.slice(0, 3).map(([k, , many]) => {
    const all = k === 'route' ? routes.map(r => routeKey(r.from, r.to)) : k === 'airport' ? routes.flatMap(r => [r.from, r.to]) : routes.flatMap(r => [r.from, r.to]).map(c => AIRPORTS[c]?.country).filter(Boolean);
    const n = new Set(all.filter(x => !firstSeen[k][x])).size;
    return n ? `${n} ${many.toLowerCase()}` : '';
  }).filter(Boolean);

  const aps = usedAirportsAll();
  box.innerHTML = `
    <div class="st-head">
      <h1 class="fl-title">Insolite</h1>
      <span class="muted">${hist ? `${fmtInt(T.n)} vols, historique compris · ${plural(flights.length, 'vol daté', 'vols datés')}` : `${plural(flights.length, 'vol', 'vols')}`}</span>
    </div>
    <div class="fun-grid">${cards.join('')}</div>
    ${aps.length ? `<section class="st-card st-wide">
      <div class="st-card-head"><h2>Aux quatre coins du monde</h2><span>tous les aéroports du carnet</span></div>
      <div class="extremes">${extremesHTML(aps)}</div>
      <p class="muted ext-note">Record possible : l'aéroport le plus éloigné dans cette direction parmi ceux qui ont un code IATA et des vols réguliers (liste OurAirports). Le pourcentage mesure le chemin déjà fait, depuis l'équateur pour le nord et le sud, depuis le méridien de Greenwich pour l'est et l'ouest. À l'est et à l'ouest, les deux records sont aux Fidji, de part et d'autre de la ligne de changement de date : la longitude ne mesure donc pas la distance parcourue.</p>
    </section>` : ''}
    ${news ? `<section class="st-card st-wide">
      <div class="st-card-head"><h2>Nouveautés de chaque année</h2><span>pour la première fois</span></div>
      <div class="nt" role="table" aria-label="Nouveautés de chaque année">
        <div class="nt-row nt-head" role="row"><div role="columnheader">Année</div>${KINDS.map(([, , many]) => `<div role="columnheader">${many}</div>`).join('')}</div>
        ${news}
      </div>
      ${hist ? `<p class="muted st-cov">Vols datés, et vols de mémoire dont l'année est connue. Pays : l'année du premier séjour (les pays vus seulement en correspondance ne comptent pas). Avions : vols datés seulement.${nMaybe ? ' <span class="nt-tag fun-maybe">En pointillés</span> : peut-être plus tôt, car l\'historique de l\'Excel contient aussi des vols sans année vers ce pays, cet aéroport, sur ce trajet ou avec cette compagnie.' : ''}${unknownYear.length ? ` Encore sans année : ${unknownYear.join(', ')}.` : ''} Ces années se mettent à jour toutes seules quand des vols ou des souvenirs datés sont ajoutés.</p>` : ''}
    </section>` : ''}`;
}

// ═══════════════════════════════════════
//  PROGRESSION: levels, rank and trophies
// ═══════════════════════════════════════
// Everything is computed from the logbook; only Arnaud's counted milestones (milestones) and the historic flights
// (flight.historic) are written in the data. Levels were set on 08/12/2026 from Arnaud's pace in 2016-2025 (0.8 x):
// Silver is about today, Gold in 7 to 10 years, Platinum in about 20 years, Diamond a little above that pace in 35 years.
const MEDALS = [
  { k: 'bronze', name: 'Bronze', icon: '🥉' }, { k: 'silver', name: 'Argent', icon: '🥈' }, { k: 'gold', name: 'Or', icon: '🥇' },
  { k: 'platinum', name: 'Platine', icon: '🏆' }, { k: 'diamond', name: 'Diamant', icon: '💎' }
];
const PG_FAMILIES = [
  { k: 'flights', icon: '✈️', name: 'Vols', steps: [100, 250, 500, 650, 800], fmt: v => fmtInt(v), unit: ['vol', 'vols'] },
  { k: 'km', icon: '🌍', name: 'Distance', steps: [100000, 500000, 1000000, 1400000, 1750000], fmt: v => `${fmtInt(v)} km`, unit: ['km', 'km'] },
  { k: 'hours', icon: '⏱', name: 'Heures en vol', steps: [250, 1000, 1400, 1900, 2400], fmt: v => `${fmtInt(v)} h`, unit: ['h', 'h'] },
  { k: 'long', icon: '🌙', name: 'Long-courriers', steps: [10, 50, 85, 115, 145], fmt: v => fmtInt(v), unit: ['long-courrier', 'long-courriers'] },
  { k: 'airports', icon: '🛬', name: 'Aéroports', steps: [25, 75, 120, 145, 165], fmt: v => fmtInt(v), unit: ['aéroport', 'aéroports'] },
  { k: 'countries', icon: '🛂', name: 'Pays', steps: [10, 30, 50, 58, 65], fmt: v => fmtInt(v), unit: ['pays', 'pays'] },
  // Six inhabited continents: Antarctica has no scheduled flight, it belongs to the Rose des vents challenge
  { k: 'continents', icon: '🗺', name: 'Continents', steps: [2, 3, 4, 5, 6], fmt: v => `${v} sur 6`, fmtLeft: v => plural(v, 'continent', 'continents'), unit: ['continent', 'continents'] }
];
// Outside the rank: levels like a family, but no point. Set on 22/12/2026: Silver is about today, Gold in about 10 years
const PG_OVER = { k: 'over', icon: '🔭', name: 'Pays survolés', steps: [20, 50, 100, 130, 160], fmt: v => fmtInt(v), unit: ['pays survolé', 'pays survolés'] };
// Runways, as named on the day of the flight. Some changed names, because the magnetic north moved or a new runway opened: one name for the same runway
const RUNWAY_RENAMED = { ORY: { '08': '07', '26': '25' }, BKK: { '01L': '02R', '19R': '20L', '01R': '01', '19L': '19' } };
const RUNWAY_SETS = { CDG: ['Toutes les pistes de Roissy', ['08L', '08R', '09L', '09R', '26L', '26R', '27L', '27R']], OSL: ['Toutes les pistes d\'Oslo', ['01L', '01R', '19L', '19R']] };
// Weather achievements: the four kinds of weather, then one band per ten degrees (whole degrees, both ends included)
const WX_KINDS = [['Pluie', 'rain'], ['Neige', 'snow'], ['Brouillard', 'fog'], ['Orage', 'storm']];
const WX_BANDS = [['−10° ou moins', -99, -10], ['−9 à −1°', -9, -1], ['0 à 9°', 0, 9], ['10 à 19°', 10, 19], ['20 à 29°', 20, 29], ['30 à 39°', 30, 39], ['40° ou plus', 40, 99]];
const PG_RANKS = [[0, 'Passager'], [7, 'Voyageur'], [14, 'Globe-trotter'], [21, 'Grand voyageur'], [28, 'Légende']];
const PG_ULTIMATE = 'Rose des vents';
const LONG_HAUL_KM = 4000;
// Country -> continent (ISO codes). The Canary Islands are Spain, so Europe; Turkey and Cyprus, Asia.
const CONTINENT_OF = (() => {
  const m = {};
  [['Europe', 'AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK'],
   ['Asie', 'AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE'],
   ['Afrique', 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW'],
   ['Amérique du Nord', 'AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI'],
   ['Amérique du Sud', 'AR BO BR CL CO EC FK GF GY PE PY SR UY VE'],
   ['Océanie', 'AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV VU WF WS'],
   ['Antarctique', 'AQ BV GS HM TF']].forEach(([c, list]) => list.split(' ').forEach(cc => { m[cc] = c; }));
  return m;
})();
// Airlines: home country and alliance. Membership by date when it changed (to = last day, from = first day).
const AIRLINE_INFO = {
  'Aer Lingus': ['IE', [['oneworld', '', '2007-03-31']]], 'Aigle Azur': ['FR'], 'Air Algerie': ['DZ'], 'Air Asia': ['MY'], 'Air Asia X': ['MY'],
  'Air Canada': ['CA', 'Star Alliance'], 'Air Canada Rouge': ['CA', 'Star Alliance'], 'Air Europa': ['ES', 'SkyTeam'], 'Air France': ['FR', 'SkyTeam'],
  'Air New Zealand': ['NZ', 'Star Alliance'], 'Alitalia': ['IT', [['SkyTeam', '', '2021-10-14']]], 'Avianca': ['CO', 'Star Alliance'],
  'BMI': ['GB', [['Star Alliance', '', '2012-04-19']]], 'Bangkok Airways': ['TH'], 'Berjaya Air': ['MY'], 'CityJet': ['IE'], 'Copa Airlines': ['PA', 'Star Alliance'],
  'DAT': ['DK'], 'Delta': ['US', 'SkyTeam'], 'Easy Jet': ['GB'], 'Egypt Air': ['EG', 'Star Alliance'], 'Emirates': ['AE'], 'Finnair': ['FI', 'oneworld'],
  'Firefly': ['MY'], 'Flyr': ['NO'], 'Garuda Indonesia': ['ID', [['SkyTeam', '2014-03-05', '']]], 'Iberia': ['ES', 'oneworld'], 'Joon': ['FR'],
  'KLM': ['NL', 'SkyTeam'], 'LATAM': ['CL', [['oneworld', '', '2020-04-30']]], 'LOT': ['PL', 'Star Alliance'], 'La Compagnie': ['FR'],
  'Lufthansa': ['DE', 'Star Alliance'], 'Malaysian Airlines': ['MY', [['oneworld', '2013-02-01', '']]], 'Milford Flights': ['NZ'], 'Norwegian': ['NO'],
  'Pegasus': ['TR'], 'Pegasus (SunExpress)': ['TR'], 'Qatar Airways': ['QA', 'oneworld'], 'Rossiya': ['RU'], 'Ryanair': ['IE'],
  'SAS': ['SE', [['Star Alliance', '', '2024-08-31'], ['SkyTeam', '2024-09-01', '']]], 'Satena': ['CO'], 'Searca': ['CO'], 'Scoot': ['SG'],
  'Singapore Airlines': ['SG', 'Star Alliance'], 'SriLankan Airlines': ['LK', 'oneworld'], 'Swiss': ['CH', 'Star Alliance'], 'TAP': ['PT', 'Star Alliance'],
  'Thai Airways': ['TH', 'Star Alliance'], 'Titan Airways': ['GB'], 'Transavia': ['NL'], 'United Airlines': ['US', 'Star Alliance'],
  'Vietnam Airlines': ['VN', 'SkyTeam'], 'Viva Colombia': ['CO'], 'ITA Airways': ['IT', [['SkyTeam', '', '2025-04-30'], ['Star Alliance', '2026-04-01', '']]], 'Vueling': ['ES'], 'Cercle Aérien Peugeot': ['FR'], 'Scandinavian Airlines': ['SE', 'SkyTeam']
};
function allianceOf(airline, day) {
  const a = AIRLINE_INFO[airline]?.[1];
  if (!a) return '';
  if (typeof a === 'string') return a;
  const hit = a.find(([, from, to]) => (!from || day >= from) && (!to || day <= to));
  return hit ? hit[0] : '';
}
// Highest and lowest airports with scheduled flights and an IATA code (OurAirports list, September 2025)
const EXT_ELEV = { high: { code: 'DCY', city: 'Daocheng Yading, Chine', m: 4411 }, low: { code: 'GUW', city: 'Atyrau, Kazakhstan', m: -22 } };
// Flag carriers: the national airline of one or more countries (SAS for Denmark, Norway and Sweden)
const FLAG_CARRIER = {
  'Aer Lingus': ['IE'], 'Air Algerie': ['DZ'], 'Air Canada': ['CA'], 'Air France': ['FR'], 'Air New Zealand': ['NZ'], 'Alitalia': ['IT'], 'ITA Airways': ['IT'],
  'Avianca': ['CO'], 'Copa Airlines': ['PA'], 'Egypt Air': ['EG'], 'Emirates': ['AE'], 'Finnair': ['FI'], 'Garuda Indonesia': ['ID'], 'Iberia': ['ES'],
  'KLM': ['NL'], 'LATAM': ['CL'], 'LOT': ['PL'], 'Lufthansa': ['DE'], 'Malaysian Airlines': ['MY'], 'Qatar Airways': ['QA'], 'SAS': ['DK', 'NO', 'SE'],
  'Singapore Airlines': ['SG'], 'SriLankan Airlines': ['LK'], 'Swiss': ['CH'], 'TAP': ['PT'], 'Thai Airways': ['TH'], 'Vietnam Airlines': ['VN'],
  'Royal Air Maroc': ['MA'], 'Tunisair': ['TN'], 'Turkish Airlines': ['TR'], 'British Airways': ['GB'], 'Aeroflot': ['RU'], 'Icelandair': ['IS'],
  'Air India': ['IN'], 'Japan Airlines': ['JP'], 'Korean Air': ['KR'], 'Qantas': ['AU'], 'Air China': ['CN'], 'Ethiopian Airlines': ['ET'],
  'Kenya Airways': ['KE'], 'South African Airways': ['ZA'], 'Aeromexico': ['MX'], 'Aerolíneas Argentinas': ['AR'], 'Air Seychelles': ['SC'],
  'Air Mauritius': ['MU'], 'Fiji Airways': ['FJ'], 'Philippine Airlines': ['PH'], 'Saudia': ['SA'], 'Oman Air': ['OM'], 'Gulf Air': ['BH'],
  'Royal Jordanian': ['JO'], 'Middle East Airlines': ['LB'], 'El Al': ['IL'], 'Air Serbia': ['RS'], 'Croatia Airlines': ['HR'], 'airBaltic': ['LV'],
  'Luxair': ['LU'], 'Austrian Airlines': ['AT'], 'Brussels Airlines': ['BE'], 'Aegean Airlines': ['GR'], 'Air Malta': ['MT'], 'TAROM': ['RO'],
  'Air Tahiti Nui': ['PF'], 'Air Senegal': ['SN'], 'Air Côte d\'Ivoire': ['CI'], 'Cathay Pacific': ['HK'], 'Lao Airlines': ['LA'], 'Cambodia Angkor Air': ['KH']
};
// The 10 busiest airports in the world by passengers, ACI World 2024 ranking (published in 2025)
const GIANT_AIRPORTS = [['ATL', 'Atlanta'], ['DXB', 'Dubaï'], ['DFW', 'Dallas-Fort Worth'], ['HND', 'Tokyo Haneda'], ['LHR', 'Londres Heathrow'],
  ['DEN', 'Denver'], ['IST', 'Istanbul'], ['ORD', 'Chicago O\'Hare'], ['DEL', 'New Delhi'], ['PVG', 'Shanghai Pudong']];
// Capital city of each country (English names, as in the airport list); several when a country has more than one
const CAPITAL_OF = Object.fromEntries(('AD:Andorra|AE:Abu Dhabi|AF:Kabul|AG:Saint John|AL:Tirana|AM:Yerevan|AO:Luanda|AR:Buenos Aires|AT:Vienna|AU:Canberra|AZ:Baku|'
  + 'BA:Sarajevo|BB:Bridgetown|BD:Dhaka|BE:Brussels|BF:Ouagadougou|BG:Sofia|BH:Manama|BI:Gitega;Bujumbura|BJ:Porto-Novo;Cotonou|BN:Bandar Seri Begawan|BO:La Paz;Sucre|'
  + 'BR:Brasília;Brasilia|BS:Nassau|BT:Thimphu;Paro|BW:Gaborone|BY:Minsk|BZ:Belmopan;Belize City|CA:Ottawa|CD:Kinshasa|CF:Bangui|CG:Brazzaville|CH:Bern|CI:Yamoussoukro|'
  + 'CL:Santiago|CM:Yaoundé;Yaounde|CN:Beijing|CO:Bogotá;Bogota|CR:San José;San Jose|CU:Havana|CV:Praia|CY:Nicosia;Larnaca|CZ:Prague|DE:Berlin|DJ:Djibouti|DK:Copenhagen|'
  + 'DM:Roseau|DO:Santo Domingo|DZ:Algiers|EC:Quito|EE:Tallinn|EG:Cairo|ER:Asmara|ES:Madrid|ET:Addis Ababa|FI:Helsinki|FJ:Suva;Nadi|FM:Palikir|FR:Paris|GA:Libreville|'
  + 'GB:London|GD:St. George\'s;Saint George\'s|GE:Tbilisi|GH:Accra|GM:Banjul|GN:Conakry|GQ:Malabo|GR:Athens|GT:Guatemala City|GW:Bissau|GY:Georgetown|HN:Tegucigalpa|'
  + 'HR:Zagreb|HT:Port-au-Prince|HU:Budapest|ID:Jakarta|IE:Dublin|IL:Jerusalem;Tel Aviv|IN:New Delhi;Delhi|IQ:Baghdad|IR:Tehran|IS:Reykjavík;Reykjavik|IT:Rome|JM:Kingston|'
  + 'JO:Amman|JP:Tokyo|KE:Nairobi|KG:Bishkek|KH:Phnom Penh|KI:Tarawa|KM:Moroni|KN:Basseterre|KP:Pyongyang|KR:Seoul|KW:Kuwait City|KZ:Astana|LA:Vientiane|LB:Beirut|'
  + 'LC:Castries|LI:Vaduz|LK:Sri Jayawardenepura Kotte;Colombo|LR:Monrovia|LS:Maseru|LT:Vilnius|LU:Luxembourg|LV:Riga|LY:Tripoli|MA:Rabat|MC:Monaco|MD:Chișinău;Chisinau|'
  + 'ME:Podgorica|MG:Antananarivo|MH:Majuro|MK:Skopje|ML:Bamako|MM:Naypyidaw;Nay Pyi Taw|MN:Ulaanbaatar;Ulan Bator|MR:Nouakchott|MT:Valletta;Luqa|MU:Port Louis|'
  + 'MV:Malé;Male|MW:Lilongwe|MX:Mexico City|MY:Kuala Lumpur|MZ:Maputo|NA:Windhoek|NE:Niamey|NG:Abuja|NI:Managua|NL:Amsterdam|NO:Oslo|NP:Kathmandu|NR:Yaren|NZ:Wellington|'
  + 'OM:Muscat|PA:Panama City|PE:Lima|PG:Port Moresby|PH:Manila|PK:Islamabad|PL:Warsaw|PT:Lisbon|PW:Ngerulmud;Koror|PY:Asunción;Asuncion|QA:Doha|RO:Bucharest|'
  + 'RS:Belgrade|RU:Moscow|RW:Kigali|SA:Riyadh|SB:Honiara|SC:Victoria;Mahé|SD:Khartoum|SE:Stockholm|SG:Singapore|SI:Ljubljana|SK:Bratislava|SL:Freetown|SM:San Marino|'
  + 'SN:Dakar|SO:Mogadishu|SR:Paramaribo|SS:Juba|ST:São Tomé;Sao Tome|SV:San Salvador|SY:Damascus|SZ:Mbabane;Lobamba;Manzini|TD:N\'Djamena|TG:Lomé;Lome|TH:Bangkok|'
  + 'TJ:Dushanbe|TL:Dili|TM:Ashgabat|TN:Tunis|TO:Nuku\'alofa|TR:Ankara|TT:Port of Spain|TV:Funafuti|TW:Taipei|TZ:Dodoma;Dar es Salaam|UA:Kyiv;Kiev|UG:Kampala;Entebbe|'
  + 'US:Washington|UY:Montevideo|UZ:Tashkent|VA:Vatican City|VC:Kingstown|VE:Caracas|VN:Hanoi|VU:Port Vila|WS:Apia|YE:Sana\'a;Sanaa|ZA:Pretoria;Cape Town;Bloemfontein|'
  + 'ZM:Lusaka|ZW:Harare').split('|').map(x => { const [cc, names] = x.split(':'); return [cc, names.replace(/;/g, '|')]; }));
// Aircraft collections: the current ranges of the big makers, four-engine jets, types near retirement, propellers, light aircraft
const AC_RANGES = [
  { k: 'airbus', name: 'Gamme Airbus', items: [['A220', /A220|BCS[13]|CS[13]00/], ['famille A320', /A31[89]|A32[01]/], ['A330', /A33\d/], ['A340', /A34\d/], ['A350', /A35\d/], ['A380', /A38\d/]] },
  { k: 'boeing', name: 'Gamme Boeing', items: [['737', /\b737/], ['747', /\b747/], ['757', /\b757/], ['767', /\b767/], ['777', /\b777/], ['787', /\b787/]] },
  { k: 'ejet', name: 'Gamme Embraer E-Jet', items: [['E170', /E-?170/], ['E175', /E-?175(?!-?E2)/], ['E190', /E-?190(?!-?E2)/], ['E195', /E-?195(?!-?E2)/], ['E2', /E-?1[79]5?-?E2|E-?190-?E2/]] }
];
const AC_FOUR = [['A340', /A34\d/], ['A380', /A38\d/], ['747', /\b747/]];
const AC_RETIRING = [['A318', /A318/], ['A340', /A34\d/], ['757', /\b757/], ['A380', /A38\d/], ['747', /\b747/], ['A300/A310', /A30\d|A310/],
  ['MD-80', /MD-?8\d/], ['737 Classic', /737-[345]00/], ['Fokker', /Fokker/i], ['Avro RJ', /Avro|RJ[0-9]{2,3}|BAe 146/i], ['CRJ', /CRJ/]];
const AC_PROP = /ATR|Dash|DHC|Q[234]00|Saab 340|Saab 2000|Fokker 50|Twin Otter|Jetstream|Islander|Beech|Caravan|GA8|Airvan|Dornier 228|Let 410|L-?410|Twin Otter|Dash ?8/i;
const AC_LIGHT = /DA-?20|DA-?40|Cessna 1\d\d|Robin|DR ?400|Piper|Katana|Tecnam|Cirrus SR|Diamond Aircraft/i;

const flightKey = f => f.memory ? `m${f.ti}.${f.li}` : f.id;
const pgLabel = f => `${f.from} → ${f.to}`;
// Flights one by one in time order (dated and remembered); remembered ones keep their trip order
function orderedFlights() {
  const when = f => (f.sortDate || f.date) + (f.departureTime || f.schedDep || '');
  return [...flights, ...allMemFlights()].sort((a, b) => when(a).localeCompare(when(b)));
}

function progression() {
  const hist = hasHistory();
  const T = logTotals(), legs = T.legs;
  const ordered = orderedFlights();
  const until = historyUntil || '9999-12-31';
  // Excel flights without a date: unknown place in time. They count first in the running totals (most are old),
  // and any milestone that depends on them is marked approximate (≈).
  const one = {};
  ordered.forEach(f => { const k = routeKey(f.from, f.to); one[k] = (one[k] || 0) + 1; });
  const loose = hist ? legs.map(l => ({ l, n: Math.max(0, l.n - (one[l.key] || 0)) })).filter(x => x.n > 0) : [];
  const nLoose = loose.reduce((s, x) => s + x.n, 0);
  const approxOf = f => !!(f && hist && (f.memory || (nLoose > 0 && (f.sortDate || f.date) <= until)));
  const minOf = f => f.durationMin || estFlightMin(f.distKm || 0);
  const visitedCC = new Set(countryInfo().visited.map(r => r.cc));
  const contOf = cc => CONTINENT_OF[cc] || '';

  // ── Current values ──
  const minutes = routes.reduce((s, r) => s + r.count * estFlightMin(r.distKm), 0) + flights.reduce((s, f) => s + minOf(f), 0);
  const aps = usedAirportsAll();
  const inhabited = ct => !!ct && ct !== 'Antarctique';
  const conts = new Set([...visitedCC].map(contOf).filter(inhabited));
  const value = {
    flights: T.n, km: Math.round(T.km), hours: Math.round(minutes / 60),
    long: legs.reduce((s, l) => s + (l.km >= LONG_HAUL_KM ? l.n : 0), 0),
    airports: aps.length, countries: visitedCC.size, continents: conts.size
  };

  // ── Running totals, to find the flight that crossed each step ──
  const badges = new Map();   // flight key -> [{ icon, title, sub, approx, medal }]
  const addBadge = (f, b) => { if (!f) return; const k = flightKey(f); (badges.get(k) || badges.set(k, []).get(k)).push(b); };
  const run = { flights: 0, km: 0, hours: 0, long: 0, airports: new Set(), countries: new Set(), continents: new Set() };
  loose.forEach(({ l, n }) => {
    run.flights += n; run.km += n * l.km; run.hours += n * estFlightMin(l.km) / 60; if (l.km >= LONG_HAUL_KM) run.long += n;
    [l.a, l.b].forEach(c => { if (AIRPORTS[c]) run.airports.add(c); const cc = AIRPORTS[c]?.country; if (visitedCC.has(cc)) { run.countries.add(cc); if (inhabited(contOf(cc))) run.continents.add(contOf(cc)); } });
  });
  const crossed = {};   // family -> [flight crossing step i]
  const DIST_MARKS = [[40075, '🌍', 'Un tour de la Terre', '1 tour'], [200375, '🌍', 'Cinq tours de la Terre', '5 tours'], [384400, '🌕', 'Distance Terre-Lune', 'Lune'],
    [400750, '🌍', 'Dix tours de la Terre', '10 tours'], [768800, '🌕', 'Aller-retour vers la Lune', 'Lune A/R'], [1000000, '💫', 'Un million de km', '1 M km'],
    [2 * 384400 * 1.5, '🌕', 'Trois fois la distance de la Lune', '3 × Lune'], [2000000, '💫', 'Deux millions de km', '2 M km']];
  const distHit = [];
  const val = () => ({ flights: run.flights, km: run.km, hours: run.hours, long: run.long, airports: run.airports.size, countries: run.countries.size, continents: run.continents.size });
  PG_FAMILIES.forEach(F => { crossed[F.k] = F.steps.map(s => (val()[F.k] >= s ? null : undefined)); });   // null: already reached by undated flights
  ordered.forEach(f => {
    const before = run.km;
    run.flights++; run.km += f.distKm || 0; run.hours += minOf(f) / 60; if ((f.distKm || 0) >= LONG_HAUL_KM) run.long++;
    [f.from, f.to].forEach(c => { if (AIRPORTS[c]) run.airports.add(c); const cc = AIRPORTS[c]?.country; if (visitedCC.has(cc)) { run.countries.add(cc); if (inhabited(contOf(cc))) run.continents.add(contOf(cc)); } });
    const v = val();
    PG_FAMILIES.forEach(F => F.steps.forEach((s, i) => { if (crossed[F.k][i] === undefined && v[F.k] >= s) crossed[F.k][i] = f; }));
    DIST_MARKS.forEach(([m, icon, title]) => { if (before < m && run.km >= m) distHit.push({ m, icon, title, f }); });
  });

  // ── Levels ──
  const fams = PG_FAMILIES.map(F => {
    const v = value[F.k];
    const level = F.steps.filter(s => v >= s).length;   // 0 to 5
    const next = F.steps[level];
    const prev = level ? F.steps[level - 1] : 0;
    F.steps.forEach((s, i) => {
      const f = crossed[F.k][i];
      if (i < level && f) addBadge(f, { icon: MEDALS[i].icon, title: `${F.name} : ${MEDALS[i].name}`, sub: `${F.fmt(s)} atteints avec ce vol`, approx: approxOf(f), medal: MEDALS[i].k, fam: F.k });
    });
    return { ...F, v, level, next, prev, pct: next ? Math.max(0, Math.min(1, (v - prev) / (next - prev))) : 1, left: next ? next - v : 0, crossed: crossed[F.k] };
  });
  const points = fams.reduce((s, F) => s + F.level, 0);
  // With the way already made toward each next level: moves a little with every flight
  const fracPoints = fams.reduce((s, F) => s + F.level + (F.next ? F.pct : 0), 0);
  const rankIdx = PG_RANKS.filter(([p]) => points >= p).length - 1;

  // ── Countries flown over: its own card, not counted in the rank. Undated flights first (the countries of their airports) ──
  let over = null;
  if (flights.some(f => f.real?.over)) {
    const F = PG_OVER, seen = new Set(loose.flatMap(({ l }) => [l.a, l.b].map(c => AIRPORTS[c]?.country).filter(Boolean)));
    const hit = F.steps.map(s => (seen.size >= s ? null : undefined));
    ordered.forEach(f => { overCC(f).forEach(cc => seen.add(cc)); F.steps.forEach((s, i) => { if (hit[i] === undefined && seen.size >= s) hit[i] = f; }); });
    const v = seen.size, level = F.steps.filter(s => v >= s).length, next = F.steps[level], prev = level ? F.steps[level - 1] : 0;
    hit.forEach((f, i) => { if (f) addBadge(f, { icon: MEDALS[i].icon, title: `${F.name} : ${MEDALS[i].name}`, sub: `${F.fmt(F.steps[i])} atteints avec ce vol`, approx: approxOf(f), medal: MEDALS[i].k, fam: F.k }); });
    over = { ...F, v, level, next, prev, pct: next ? Math.max(0, Math.min(1, (v - prev) / (next - prev))) : 1, left: next ? next - v : 0, crossed: hit };
  }

  // ── Légende des quatre coins: the four extreme airports of the world, and an airport for every letter ──
  const apSet = new Set(aps);
  const coins = ['n', 's', 'e', 'w'].map(k => ({ k, code: EXT_MAX[k].code, city: EXT_MAX[k].city, done: apSet.has(EXT_MAX[k].code) }));
  const letters = new Set(aps.filter(c => /^[A-Z]{3}$/.test(c)).map(c => c[0]));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(L => ({ L, done: letters.has(L) }));
  // Its own card, five levels in order (the alphabet first, then the corners); not counted in the 35 points of the rank
  const coinN = coins.filter(c => c.done).length, nL = letters.size;
  // Antarctica: by plane or by sea (a country marked « sans avion » in the passport counts)
  const antarctica = [...visitedCC].some(cc => contOf(cc) === 'Antarctique') || aps.some(c => contOf(AIRPORTS[c]?.country) === 'Antarctique');
  const roseOk = [nL >= 20, nL >= 26, coinN >= 2, coinN >= 4, antarctica];
  let roseLevel = 0;
  while (roseLevel < 5 && roseOk[roseLevel]) roseLevel++;
  const rose = {
    k: 'rose', icon: '🧭', name: PG_ULTIMATE, steps: ['20 lettres', '26 lettres', '2 coins du monde', 'les 4 coins du monde', 'l\'Antarctique'], fmt: x => x,
    level: roseLevel, letters: nL, coinN, coins, alphabet, antarctica,
    pct: [nL / 20, (nL - 20) / 6, coinN / 2, (coinN - 2) / 2, antarctica ? 1 : 0, 1].map(v => Math.max(0, Math.min(1, v)))[roseLevel]
  };
  const ultimate = rankIdx === PG_RANKS.length - 1 && roseLevel === 5;

  // ── Achievements ──
  // Most of them come in series ("tracks"): tiers of one count (flights, airports, a shuttle…) or the items of a collection
  // (a range of aircraft, the alliances…). The others are single cards (firsts, remarkable flights, records).
  const trophies = [], locked = [], tracks = [];
  const T_n = T.n, T_km = T.km;
  // Undated Excel flights are short ones (Algiers, Geneva, Oslo): they cannot change a first or a record. Only a remembered
  // flight (its day unknown) makes those approximate; milestones, counts and shuttles pass approxOf explicitly.
  const trophy = (group, icon, title, sub, f, approx = !!(hist && f?.memory)) => {
    const t = { group, icon, title, sub, f, approx };
    trophies.push(t);
    if (f) addBadge(f, { icon, title, sub, approx });
    return t;
  };
  const when = f => (f ? f.date || f.sortDate || '' : '');
  // A track: tiers in order; each reached tier is also an achievement (title), with the flight that reached it
  const newTrack = (group, icon, name, desc) => { const T = { group, icon, name, desc, tiers: [], value: '' }; tracks.push(T); return T; };
  const reached = (T, label, title, sub, f, approx, n) => { const t = trophy(T.group, T.icon, title, sub, f, approx); t.track = T; T.tiers.push({ label, done: true, t, n }); };
  const ahead = (T, label, sub, n) => T.tiers.push({ label, done: false, sub, n });
  // A count reached step by step over the flights (in time order, the undated Excel flights first)
  const countTrack = (T, steps, value, crossings, titleOf, subOf, approxFn = approxOf) => {
    T.value = value;
    steps.forEach((n, i) => {
      if (value >= n) reached(T, fmtInt(n), titleOf(n), subOf(n), crossings[i] || null, approxFn(crossings[i]), n);
      else ahead(T, fmtInt(n), `encore ${fmtInt(n - value)}`, n);
    });
  };
  const crossingsOf = (steps, start, list, inc) => {   // the flight where a running count reaches each step
    const out = steps.map(() => null);
    let v = start;
    list.forEach(f => { const before = v; v += inc(f); steps.forEach((n, i) => { if (!out[i] && before < n && v >= n) out[i] = f; }); });
    return out;
  };
  const lat = c => AIRPORTS[c]?.lat ?? 0, lon = c => AIRPORTS[c]?.lon ?? 0;

  // ── Jalons: the big numbers ──
  {
    const T = newTrack('Jalons', '✈️', 'Nombre de vols', 'le 1er, puis tous les 50 vols');
    const anchors = Object.fromEntries((milestones || []).map(m => [m.n, flights.find(f => f.id === m.id)]).filter(([, f]) => f));
    const NS = [1, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
    NS.filter((n, i) => n <= T_n || NS[i - 1] <= T_n || i === 0).forEach(n => {
      if (n > T_n) { ahead(T, n === 1 ? '1er' : `${n}e`, `encore ${plural(n - T_n, 'vol', 'vols')}`, n); return; }
      if (n === 1) { if (ordered[0]) reached(T, '1er', 'Premier vol', 'le tout premier du carnet', ordered[0], false); return; }
      if (anchors[n]) { reached(T, `${n}e`, `${n}e vol`, 'compté par Arnaud', anchors[n], false); return; }
      const f = ordered[n - 1 - nLoose];
      reached(T, `${n}e`, `${n}e vol`, nLoose && approxOf(f) ? `à quelques vols près (${plural(nLoose, 'vol', 'vols')} sans date)` : 'dans l\'ordre du carnet', f || null, approxOf(f));
    });
    T.value = `${fmtInt(T_n)} vols`;
  }
  {
    const T = newTrack('Jalons', '🌍', 'Distance', 'de la Terre à la Lune');
    DIST_MARKS.forEach(([m, icon, title, short]) => {
      const hit = distHit.find(x => x.m === m);
      if (T_km >= m) reached(T, short, title, `${fmtInt(m)} km au total`, hit?.f || null, approxOf(hit?.f), m);
      else ahead(T, short, `encore ${fmtInt(m - T_km)} km`, m);
    });
    T.value = `${fmtInt(T_km)} km`;
  }
  {
    const T = newTrack('Jalons', '🛬', 'Aéroports', 'chaque nouvel aéroport du carnet');
    const steps = [25, 50, 75, 100, 150, 200, 250];
    const seen = new Set(), looseAps = new Set();
    loose.forEach(({ l }) => [l.a, l.b].forEach(c => { if (AIRPORTS[c]) looseAps.add(c); }));
    looseAps.forEach(c => seen.add(c));
    const cross = crossingsOf(steps, seen.size, ordered, f => [f.from, f.to].filter(c => AIRPORTS[c] && !seen.has(c) && seen.add(c)).length);
    countTrack(T, steps, aps.length, cross, n => `${n}e aéroport`, () => 'un aéroport jamais vu avant');
    T.value = `${fmtInt(aps.length)} aéroports`;
  }

  // ── Géographie: where the wheels touched ──
  {
    const T = newTrack('Géographie', '🏙', 'Les géants', 'les 10 aéroports les plus fréquentés du monde (ACI, 2024)');
    T.items = true;
    GIANT_AIRPORTS.forEach(([code, name]) => {
      const f = ordered.find(x => x.from === code || x.to === code);
      if (f) reached(T, code, `Géant : ${name}`, `${code}, parmi les 10 aéroports les plus fréquentés du monde`, f); else ahead(T, code, name);
    });
    T.value = `${T.tiers.filter(x => x.done).length} sur ${GIANT_AIRPORTS.length}`;
  }
  {
    const T = newTrack('Géographie', '🏛', 'Capitales', 'les aéroports d\'une capitale');
    const isCap = c => { const cc = AIRPORTS[c]?.country, cap = CAPITAL_OF[cc]; return !!cap && cap.split('|').some(x => norm(city(c)).startsWith(norm(x))); };
    const caps = new Set();
    const cross = crossingsOf([10, 25, 50, 75], 0, ordered, f => [f.from, f.to].filter(c => isCap(c) && !caps.has(city(c)) && caps.add(city(c))).length);
    aps.filter(isCap).forEach(c => caps.add(city(c)));
    countTrack(T, [10, 25, 50, 75], caps.size, cross, n => `${n} capitales`, n => `${n} capitales différentes`);
    T.value = `${caps.size} capitales`;
  }
  {
    const T = newTrack('Géographie', '🏠', 'Mon aéroport', 'les passages par l\'aéroport de la ville où tu habites');
    const homeCity = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
    const isHome = f => { const hc = homeCity(when(f).replace(/-99$/, '-15')); return city(f.from) === hc || city(f.to) === hc; };
    const steps = [50, 100, 250, 500];
    const cross = crossingsOf(steps, 0, ordered, f => (isHome(f) ? 1 : 0));
    const v = ordered.filter(isHome).length;
    countTrack(T, steps, v, cross, n => `${n} passages à la maison`, n => `${n} vols au départ ou à l'arrivée de chez toi`);
    T.value = `${fmtInt(v)} passages`;
  }
  {
    // Altitude: the highest airport reached, toward the highest airport with scheduled flights in the world
    const T = newTrack('Géographie', '⛰', 'Altitude', `l'aéroport le plus haut où tu as atterri ou décollé ; record du monde : ${EXT_ELEV.high.city}, ${fmtInt(EXT_ELEV.high.m)} m`);
    const el = c => AIRPORTS[c]?.elev;
    const top = f => Math.max(...[f.from, f.to].map(c => el(c) ?? -1e9));
    const steps = [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
    let best = -1e9; const cross = steps.map(() => null);
    ordered.forEach(f => { const h = top(f); steps.forEach((n, i) => { if (!cross[i] && best < n && h >= n) cross[i] = f; }); best = Math.max(best, h); });
    const v = Math.max(...aps.map(c => el(c) ?? -1e9));
    if (Number.isFinite(v) && v > -1e8) {
      steps.forEach((n, i) => { if (v >= n) reached(T, `${fmtInt(n)} m`, `Plus de ${fmtInt(n)} m d'altitude`, 'un aéroport au moins aussi haut', cross[i], !!cross[i]?.memory); else ahead(T, `${fmtInt(n)} m`, `encore ${fmtInt(n - v)} m`); });
      T.value = `${fmtInt(v)} m, ${Math.round(v / EXT_ELEV.high.m * 100)} % du record`;
    }
  }
  {
    const T = newTrack('Géographie', '🧭', 'Hémisphères et grandes lignes', 'les quatre hémisphères, l\'équateur, les tropiques et la ligne de changement de date');
    T.items = true;
    const cross = (a, b, v) => (lat(a) - v) * (lat(b) - v) < 0;
    [['Nord', f => lat(f.from) > 0 || lat(f.to) > 0], ['Sud', f => lat(f.from) < 0 || lat(f.to) < 0], ['Est', f => lon(f.from) > 0 || lon(f.to) > 0],
     ['Ouest', f => lon(f.from) < 0 || lon(f.to) < 0], ['Équateur', f => cross(f.from, f.to, 0)], ['Tropique du Cancer', f => cross(f.from, f.to, 23.44)],
     ['Tropique du Capricorne', f => cross(f.from, f.to, -23.44)], ['Changement de date', f => Math.abs(lon(f.from) - lon(f.to)) > 180]]
      .forEach(([label, test]) => { const f = ordered.find(test); if (f) reached(T, label, label === 'Équateur' ? 'Traversée de l\'équateur' : label === 'Changement de date' ? 'Ligne de changement de date' : `Hémisphère ou ligne : ${label}`, 'la première fois', f); else ahead(T, label, 'pas encore'); });
    T.value = `${T.tiers.filter(x => x.done).length} sur 8`;
  }
  {
    const T = newTrack('Géographie', '🗺', 'Continents', 'le premier vol sur chaque continent');
    T.items = true;
    const firstC = {};
    ordered.forEach(f => [f.from, f.to].forEach(c => { const ct = contOf(AIRPORTS[c]?.country); if (ct && !firstC[ct]) firstC[ct] = f; }));
    ['Europe', 'Asie', 'Afrique', 'Amérique du Nord', 'Amérique du Sud', 'Océanie'].forEach(ct => {
      if (firstC[ct]) reached(T, ct, `Premier vol : ${ct}`, 'le premier vol sur ce continent', firstC[ct]); else ahead(T, ct, 'pas encore');
    });
    T.value = `${Object.keys(firstC).filter(inhabited).length} sur 6`;
  }

  // ── Premières fois ──
  const firstOf = (test, icon, title, sub) => { const f = ordered.find(test); if (f) trophy('Premières fois', icon, title, sub, f); else locked.push({ group: 'Premières fois', icon, title, sub, pct: 0 }); };
  firstOf(f => (f.distKm || 0) >= LONG_HAUL_KM, '🌙', 'Premier long-courrier', `${fmtInt(LONG_HAUL_KM)} km ou plus`);
  firstOf(f => (f.distKm || 0) >= 10000, '🚀', 'Plus de 10,000 km', 'le premier vol aussi long');
  firstOf(f => (f.distKm || 0) >= 12000, '🛰', 'Ultra long-courrier', '12,000 km ou plus d\'un coup');
  firstOf(f => /A34\d|A38\d|\b747/.test(f.aircraftType || ''), '✈️', 'Premier quadriréacteur', 'un avion à quatre moteurs');
  firstOf(f => AC_LIGHT.test(f.aircraftType || ''), '🛩', 'Petit avion', 'un avion léger');
  firstOf(f => AC_PROP.test(f.aircraftType || ''), '🌀', 'Hélices', 'un avion de ligne à hélices');
  {
    const T = newTrack('Premières fois', '🛫', 'Premières fois en avion', 'le premier vol sur chaque grand type d\'avion de ligne');
    T.items = true;
    [['747', /\b747/], ['A380', /A38\d/], ['A350', /A35\d/], ['787', /\b787/], ['777', /\b777/], ['A340', /A34\d/], ['A330', /A33\d/], ['767', /\b767/],
     ['757', /\b757/], ['737', /\b737/], ['727', /\b727/], ['A320', /A31[89]|A32[01]/], ['A220', /A220|BCS[13]|CS[13]00/], ['MD-80', /MD-?8\d|MD-?90|\bMD-?8\b/],
     ['DC-9', /DC-?9/], ['E-Jet', /E-?1[79]\d/], ['ATR', /ATR/]].forEach(([label, re]) => {
      const f = ordered.find(x => re.test(x.aircraftType || ''));
      if (f) reached(T, label, `Premier ${label}`, 'la première fois sur ce type d\'avion', f); else ahead(T, label, 'pas encore');
    });
    T.value = `${T.tiers.filter(x => x.done).length} sur ${T.tiers.length}`;
  }

  // ── Vols remarquables (written in the data): one card per story, even when it took two flights ──
  const seenStory = new Set();
  ordered.filter(f => f.historic).forEach(f => { if (!seenStory.has(f.historic)) { seenStory.add(f.historic); trophy('Vols remarquables', '⭐', f.historic, 'un vol à part', f, false); } });

  // ── Records ──
  const real = ordered.filter(f => f.from !== f.to && (f.distKm || 0) > 0);
  if (real.length) {
    const far = real.reduce((a, b) => (b.distKm > a.distKm ? b : a)), near = real.reduce((a, b) => (b.distKm < a.distKm ? b : a));
    trophy('Records', '📏', 'Le plus long', `${fmtInt(far.distKm)} km`, far);
    trophy('Records', '🤏', 'Le plus court', `${fmtInt(near.distKm)} km`, near);
    const north = ordered.reduce((a, b) => (Math.max(lat(b.from), lat(b.to)) > Math.max(lat(a.from), lat(a.to)) ? b : a));
    const south = ordered.reduce((a, b) => (Math.min(lat(b.from), lat(b.to)) < Math.min(lat(a.from), lat(a.to)) ? b : a));
    const nc = lat(north.from) > lat(north.to) ? north.from : north.to, sc = lat(south.from) < lat(south.to) ? south.from : south.to;
    trophy('Records', '⬆️', 'Le plus au nord', `${city(nc)}, ${Math.abs(lat(nc)).toFixed(1)}° N`, north);
    trophy('Records', '⬇️', 'Le plus au sud', `${city(sc)}, ${Math.abs(lat(sc)).toFixed(1)}° ${lat(sc) < 0 ? 'S' : 'N'}`, south);
    // Highest and lowest airports, compared with the world records
    const el = c => AIRPORTS[c]?.elev;
    const withEl = ordered.filter(f => Number.isFinite(el(f.from)) || Number.isFinite(el(f.to)));
    if (withEl.length) {
      const hiOf = f => Math.max(...[f.from, f.to].map(c => el(c) ?? -1e9)), loOf = f => Math.min(...[f.from, f.to].map(c => el(c) ?? 1e9));
      const hf = withEl.reduce((a, b) => (hiOf(b) > hiOf(a) ? b : a)), lf = withEl.reduce((a, b) => (loOf(b) < loOf(a) ? b : a));
      const hc = el(hf.from) >= (el(hf.to) ?? -1e9) ? hf.from : hf.to, lc = (el(lf.from) ?? 1e9) <= (el(lf.to) ?? 1e9) ? lf.from : lf.to;
      trophy('Records', '🏔', 'Le plus haut', `${city(hc)}, ${fmtInt(el(hc))} m · record du monde : ${EXT_ELEV.high.city} (${EXT_ELEV.high.code}), ${fmtInt(EXT_ELEV.high.m)} m`, hf);
      trophy('Records', '🏖', 'Le plus bas', `${city(lc)}, ${el(lc) < 0 ? '' : ''}${fmtInt(el(lc))} m${el(lc) < 0 ? ', sous le niveau de la mer' : ''} · record du monde : ${EXT_ELEV.low.city} (${EXT_ELEV.low.code}), ${EXT_ELEV.low.m} m`, lf);
    }
  }
  firstOf(f => [f.from, f.to].some(c => AIRPORTS[c]?.elev < 0), '🌊', 'Sous le niveau de la mer', 'un aéroport plus bas que la mer');

  // ── Avions: collections ──
  const types = ordered.filter(f => f.aircraftType);
  const firstType = re => types.find(f => re.test(f.aircraftType));
  const collections = [];
  const latest = list => list.slice().sort((a, b) => when(a).localeCompare(when(b))).pop();
  const collect = (group, icon, name, items, needed, sub) => {
    const T = newTrack(group, icon, name, sub);
    T.items = true;
    const got = items.map(([label, x]) => ({ label, f: x instanceof RegExp ? firstType(x) : x }));
    got.forEach(g => (g.f ? T.tiers.push({ label: g.label, done: true, f: g.f }) : ahead(T, g.label, 'pas encore')));
    const have = got.filter(g => g.f);
    const done = have.length >= needed;
    collections.push({ group, icon, name, sub, have: have.length, needed, total: items.length, missing: got.filter(g => !g.f).map(g => g.label), done });
    if (done) { const t = trophy(group, icon, name, sub, have.map(g => g.f).sort((a, b) => when(a).localeCompare(when(b)))[needed - 1]); t.track = T; T.complete = t; }
    T.value = needed < items.length ? `${have.length} sur ${items.length}, objectif ${needed}` : `${have.length} sur ${needed}`;
  };
  // Runways (from FlightAware, or worked out from the track): how many different ones, then every direction of the two home airports
  {
    const rw = f => ['from', 'to'].map(s => { const r = f.real?.ground?.[s]?.runway; return r ? `${f[s]} ${RUNWAY_RENAMED[f[s]]?.[r] || r}` : ''; }).filter(Boolean);
    const withRw = ordered.filter(f => rw(f).length), all = new Set(withRw.flatMap(rw));
    if (all.size) {
      const T = newTrack('Géographie', '🛣️', 'Pistes', 'les pistes différentes où tu as décollé ou atterri');
      const steps = [10, 25, 50, 75, 100, 150], seen = new Set();
      const cross = crossingsOf(steps, 0, withRw, f => rw(f).filter(x => !seen.has(x) && seen.add(x)).length);
      countTrack(T, steps, all.size, cross, n => `${n} pistes`, n => `${n} pistes différentes, d'après FlightAware ou le trajet`, () => false);
      T.value = plural(all.size, 'piste', 'pistes');
      Object.entries(RUNWAY_SETS).forEach(([ap, [name, list]]) => {
        if (list.some(r => all.has(`${ap} ${r}`))) collect('Géographie', '🛬', name, list.map(r => [r, withRw.find(f => rw(f).includes(`${ap} ${r}`)) || null]), list.length, 'toutes les pistes, dans les deux sens');
      });
    }
  }
  // The sky: the weather measured at the airports (never the model) and the sun from the plane. Hidden when a logbook has no such data
  {
    const ends = ordered.flatMap(f => ['from', 'to'].filter(k => f.weather?.[k] && !f.weather[k].model).map(k => ({ f, t: Math.round(f.weather[k].t), wx: f.weather[k].wx })));
    const first = test => ends.find(test)?.f || null;
    if (ends.length) {
      collect('Ciel et météo', '🌦️', 'Par tous les temps', WX_KINDS.map(([label, wx]) => [label, first(e => e.wx === wx)]), WX_KINDS.length, 'pluie, neige, brouillard et orage, au décollage ou à l\'atterrissage');
      collect('Ciel et météo', '🌡️', 'Thermomètre', WX_BANDS.map(([label, lo, hi]) => [label, first(e => e.t >= lo && e.t <= hi)]), WX_BANDS.length, 'une température dans chaque tranche de 10 degrés');
    }
    const sun = k => f => f.real?.sun?.[k] || 0, sum = k => ordered.reduce((s, f) => s + sun(k)(f), 0);
    if (ordered.some(f => f.real?.sun)) {
      const T = newTrack('Ciel et météo', '🌅', 'Soleil vu du ciel', 'les levers et couchers de soleil pendant un vol');
      const steps = [10, 25, 50, 100, 150], nSet = sum('set'), nRise = sum('rise');
      countTrack(T, steps, nSet + nRise, crossingsOf(steps, 0, ordered, f => sun('set')(f) + sun('rise')(f)), n => `${n} levers et couchers de soleil`, () => 'vus en vol, d\'après le trajet de l\'avion', () => false);
      T.value = `${plural(nSet, 'coucher', 'couchers')} et ${plural(nRise, 'lever', 'levers')}`;
    }
  }
  AC_RANGES.forEach(R => collect('Avions', '🧩', R.name, R.items, R.items.length, 'toute la gamme actuelle'));
  collect('Avions', '✈️', 'Quatre moteurs', AC_FOUR, AC_FOUR.length, 'A340, A380 et 747');
  collect('Avions', '🕰', 'Avant qu\'ils disparaissent', AC_RETIRING, 3, 'trois types en fin de carrière');
  // The maker: the first word of the type, or two words for the makers whose name has two (McDonnell Douglas, De Havilland)
  const makerOf = t => (t.match(/^(McDonnell Douglas|De Havilland|British Aerospace|Diamond Aircraft)/i)?.[1] || t.split(' ')[0]).replace(/ Aircraft$/i, '');
  const makers = [...new Set(types.map(f => makerOf(f.aircraftType)))];
  {
    const T = newTrack('Avions', '🏭', 'Constructeurs', 'des avions de constructeurs différents');
    const seenM = new Set();
    const cross = crossingsOf([3, 5, 7, 9], 0, types, f => { const m = makerOf(f.aircraftType); return seenM.has(m) ? 0 : (seenM.add(m), 1); });
    countTrack(T, [3, 5, 7, 9], makers.length, cross, n => `${n} constructeurs`, () => makers.join(', '), () => false);
    T.value = makers.join(', ');
  }
  {
    const T = newTrack('Avions', '🔁', 'Retrouvailles', 'reprendre le même avion (même immatriculation)');
    const byReg = {};
    types.concat(ordered.filter(f => f.registration && !f.aircraftType)).forEach(f => {
      if (!f.registration || AC_LIGHT.test(f.aircraftType || '')) return;
      (byReg[f.registration] = byReg[f.registration] || []).push(f);
    });
    [[2, 'Retrouvailles', 'deux fois'], [3, 'Vieux amis', 'trois fois'], [5, 'Habitué de la cabine', 'cinq fois']].forEach(([k, title, word]) => {
      const list = Object.values(byReg).filter(l => l.length >= k).map(l => l[k - 1]).sort((a, b) => a.date.localeCompare(b.date));
      if (list.length) reached(T, `${k}×`, title, `le même avion ${word} (${list[0].registration})`, list[0]); else ahead(T, `${k}×`, `le même avion ${word}`);
    });
    T.value = `${plural(Object.values(byReg).filter(l => l.length >= 2).length, 'avion repris', 'avions repris')}`;
  }

  // ── Compagnies ──
  const ally = {}, airCont = {};
  ordered.forEach(f => {
    const a = allianceOf(f.airline, f.date || f.sortDate || '');
    if (a && !ally[a]) ally[a] = f;
    const ct = contOf(AIRLINE_INFO[f.airline]?.[0]);
    if (ct && ct !== 'Antarctique' && !airCont[ct]) airCont[ct] = f;
  });
  collect('Compagnies', '🤝', 'Trois alliances', ['SkyTeam', 'Star Alliance', 'oneworld'].map(a => [a, ally[a] || null]), 3, 'SkyTeam, Star Alliance et oneworld');
  // Alliances in depth: how many member airlines of each alliance (a member at the time of the flight)
  ['SkyTeam', 'Star Alliance', 'oneworld'].forEach(al => {
    const T = newTrack('Compagnies', al === 'SkyTeam' ? '🔵' : al === 'Star Alliance' ? '⭐' : '🟣', al, 'compagnies membres prises (membres au moment du vol)');
    const seenA = new Set();
    const steps = [3, 5, 10, 15, 20];
    // A brand of the same airline (Air Canada Rouge) counts with its parent
    const own = a => ({ 'Air Canada Rouge': 'Air Canada' })[a] || a;
    const cross = crossingsOf(steps, 0, ordered, f => (allianceOf(f.airline, f.date || f.sortDate || '') === al && !seenA.has(own(f.airline)) ? (seenA.add(own(f.airline)), 1) : 0));
    countTrack(T, steps, seenA.size, cross, n => `${al} : ${n} compagnies`, () => [...seenA].join(', '), () => false);
    T.value = seenA.size ? `${seenA.size} : ${[...seenA].join(', ')}` : 'aucune';
  });
  {
    // Flag carriers: one country counts once, whatever the number of its national airlines
    const T = newTrack('Compagnies', '🏳️', 'Compagnies nationales', 'la compagnie nationale d\'un pays (SAS compte pour trois)');
    const seenC = new Set();
    const steps = [5, 10, 20, 30, 40, 50];
    const cross = crossingsOf(steps, 0, ordered, f => (FLAG_CARRIER[f.airline] || []).filter(cc => !seenC.has(cc) && seenC.add(cc)).length);
    countTrack(T, steps, seenC.size, cross, n => `${n} compagnies nationales`, n => `${n} pays par leur compagnie nationale`, () => false);
    T.value = `${seenC.size} pays`;
  }
  collect('Compagnies', '🌐', 'Une compagnie par continent', ['Europe', 'Asie', 'Afrique', 'Amérique du Nord', 'Amérique du Sud', 'Océanie'].map(c => [c, airCont[c] || null]), 6, 'six continents, six compagnies');

  // ── Navettes: two cities linked again and again (all their airports together: Paris CDG and Orly) ──
  const SHUTTLE = [10, 25, 50, 100];
  const shuttles = [];
  const cityKey = (a, b) => [city(a), city(b)].sort().join(' ↔ ');
  const pairs = {};
  legs.forEach(l => {
    if (l.a === l.b || city(l.a) === city(l.b)) return;
    const k = cityKey(l.a, l.b);
    const p = pairs[k] = pairs[k] || { k, n: 0, lo: 0 };
    p.n += l.n; p.lo += loose.find(x => x.l.key === l.key)?.n || 0;
  });
  Object.values(pairs).filter(p => p.n >= 5).sort((a, b) => b.n - a.n).forEach(p => {
    const T = newTrack('Navettes', '🔁', p.k, 'aller et retour comptés ensemble');
    const mine = ordered.filter(f => f.from !== f.to && cityKey(f.from, f.to) === p.k);
    SHUTTLE.forEach(t => {
      if (p.n >= t) { const f = mine[t - 1 - p.lo] || null; reached(T, String(t), `${p.k} : ${t} vols`, p.lo ? `à quelques vols près (${plural(p.lo, 'vol', 'vols')} sans date)` : 'aller et retour comptés ensemble', f, p.lo > 0 || approxOf(f)); }
      else ahead(T, String(t), `encore ${p.n < t ? t - p.n : 0}`);
    });
    T.value = `${p.n} vols`;
    const next = SHUTTLE.find(t => t > p.n);
    if (next) shuttles.push({ k: p.k, n: p.n, next });
  });

  // ── Séries: the time that passes ──
  const yearOf = f => Number(String(f.date || f.year || '').slice(0, 4)) || 0;
  const thisYear = Number(todayISO().slice(0, 4));
  {
    // Years in a row with at least one flight, up to this year (or last year, if this one has none yet)
    const T = newTrack('Séries', '📅', 'Années de suite', 'au moins un vol chaque année, sans interruption');
    const years = new Set(ordered.map(yearOf).filter(Boolean));
    let end = years.has(thisYear) ? thisYear : thisYear - 1, start = end;
    while (years.has(start - 1)) start--;
    const run = years.has(end) ? end - start + 1 : 0;
    [5, 10, 15, 20, 25, 30, 40].forEach(n => {
      if (run >= n) { const y = start + n - 1; const f = ordered.find(x => yearOf(x) === y); reached(T, `${n} ans`, `${n} années de suite`, `de ${start} à ${y}`, f, !!f?.memory); }
      else ahead(T, `${n} ans`, `en ${start + n - 1}`);
    });
    T.value = run ? `${run} ans, depuis ${start}` : 'pas cette année';
  }
  {
    const T = newTrack('Séries', '🏆', 'Grosse année', 'le plus de vols en une seule année');
    // Flights per year. A flight with a day or a year counts in its year. The others are spread over the years they can
    // belong to: a remembered flight over its period (« entre 1995 et 2000 »), an undated Excel flight over the years when
    // one of its two cities was home (month by month, from the lieux de vie). The years get fractions: an estimate.
    const byY = {}, sure = {};
    const addY = (y, w) => { byY[y] = (byY[y] || 0) + w; };
    ordered.forEach(f => {
      if (f.date || /^\d{4}$/.test(String(f.year))) { const y = yearOf(f); addY(y, 1); (sure[y] = sure[y] || []).push(f); return; }
      const r = /(\d{4})\D+(\d{4})/.exec(String(f.year || f.when || ''));
      if (r) { const a = +r[1], b = +r[2]; for (let y = a; y <= b; y++) addY(y, 1 / (b - a + 1)); }
    });
    if (loose.length) {
      const firstY = Math.min(...Object.keys(byY).map(Number)), lastY = Math.min(thisYear, Number((historyUntil || todayISO()).slice(0, 4)));
      const homeAt = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
      loose.forEach(({ l, n }) => {
        const months = {};
        let total = 0;
        for (let y = firstY; y <= lastY; y++) for (let m = 1; m <= 12; m++) {
          const hc = homeAt(`${y}-${String(m).padStart(2, '0')}-15`);
          if (hc === city(l.a) || hc === city(l.b)) { months[y] = (months[y] || 0) + 1; total++; }
        }
        if (total) Object.entries(months).forEach(([y, k]) => addY(+y, n * k / total));
      });
    }
    const years = Object.keys(byY).map(Number).sort((a, b) => a - b);
    const best = years.reduce((m, y) => (byY[y] > (byY[m] || 0) ? y : m), years[0]);
    const est = y => (sure[y]?.length || 0) !== byY[y];
    [10, 20, 30, 40, 50].forEach(n => {
      const y = years.find(x => byY[x] >= n - 0.5);
      // The flight of the tier: the n-th flight of that year when the year's own flights are enough, else only the year
      const f = y && (sure[y] || []).length >= n ? sure[y][n - 1] : null;
      if (y) reached(T, String(n), `${n} vols en un an`, `en ${y}${est(y) ? ', estimation' : ''}`, f, !f || est(y)); else ahead(T, String(n), `ton record : ${Math.round(byY[best] || 0)}`);
    });
    T.value = best ? `record : ${est(best) ? '≈ ' : ''}${Math.round(byY[best])} vols en ${best}${byY[thisYear] ? ` · ${thisYear} : ${Math.round(byY[thisYear])}` : ''}` : '';
    T.byYear = byY;
  }
  {
    const T = newTrack('Séries', '🗓', 'Douze mois', 'avoir volé chaque mois de l\'année, toutes années confondues');
    T.items = true;
    const MO = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];
    const dated2 = ordered.filter(f => f.date);
    MO.forEach((m, i) => { const f = dated2.find(x => +x.date.slice(5, 7) === i + 1); if (f) T.tiers.push({ label: m, done: true, f }); else ahead(T, m, 'pas encore'); });
    const doneM = T.tiers.filter(x => x.done);
    if (doneM.length === 12) { const t = trophy('Séries', '🗓', 'Douze mois', 'un vol dans chacun des douze mois', latest(doneM.map(x => x.f))); t.track = T; T.complete = t; }
    T.value = `${doneM.length} sur 12`;
  }
  {
    const T = newTrack('Séries', '📆', 'Sept jours', 'avoir volé chaque jour de la semaine');
    T.items = true;
    const DAYS = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];
    const dated2 = ordered.filter(f => f.date);
    DAYS.forEach((d, i) => { const f = dated2.find(x => (new Date(x.date + 'T12:00:00Z').getUTCDay() + 6) % 7 === i); if (f) T.tiers.push({ label: d, done: true, f }); else ahead(T, d, 'pas encore'); });
    const doneD = T.tiers.filter(x => x.done);
    if (doneD.length === 7) { const t = trophy('Séries', '📆', 'Sept jours', 'un vol chaque jour de la semaine', latest(doneD.map(x => x.f))); t.track = T; T.complete = t; }
    T.value = `${doneD.length} sur 7`;
  }
  {
    const T = newTrack('Séries', '🌃', 'Vols de nuit', 'décollage entre 22 h et 5 h, heure locale');
    const isNight = f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; };
    const night = ordered.filter(f => f.date && isNight(f));
    const steps = [5, 10, 25, 50, 100];
    countTrack(T, steps, night.length, steps.map(n => night[n - 1] || null), n => `${n} vols de nuit`, () => 'décollage entre 22 h et 5 h', () => false);
    T.value = `${night.length} vols de nuit`;
  }
  {
    const T = newTrack('Séries', '🕰', 'Décennies', 'avoir volé dans chaque décennie');
    T.items = true;
    const byD = {};
    ordered.forEach(f => { const y = yearOf(f); if (y && !byD[Math.floor(y / 10) * 10]) byD[Math.floor(y / 10) * 10] = f; });
    const first = Math.min(...Object.keys(byD).map(Number));
    for (let d = first; d <= Math.floor(thisYear / 10) * 10 + 10; d += 10) {
      if (byD[d]) reached(T, `${String(d).slice(2)}s`, `Années ${d}`, `un vol dans les années ${d}`, byD[d], !!byD[d].memory); else ahead(T, `${String(d).slice(2)}s`, d > thisYear ? `à partir de ${d}` : 'aucun vol');
    }
    T.value = `${Object.keys(byD).length} décennies`;
  }
  {
    const T = newTrack('Séries', '🔀', 'Grand voyage', 'le plus de vols en un seul voyage');
    const trips = [...buildTrips().map(t => t.flights), ...memoryJournalTrips().map(t => t.flights)];
    const best = trips.reduce((m, t) => Math.max(m, t.length), 0);
    [4, 6, 8, 10, 12].forEach(n => {
      const t = trips.filter(x => x.length >= n).sort((a, b) => when(a[n - 1]).localeCompare(when(b[n - 1])))[0];
      if (t) reached(T, String(n), `${n} vols en un voyage`, 'dans un seul voyage', t[n - 1]); else ahead(T, String(n), `ton record : ${best}`);
    });
    T.value = `record : ${plural(best, 'vol', 'vols')}`;
  }

  // How each series is counted, shown when it is opened
  const HOW = {
    'Pistes': 'Les pistes de décollage et d\'atterrissage, d\'après FlightAware ou le trajet : une piste prise dans l\'autre sens compte à part (01L et 19R). Les vols sans cette information ne comptent pas.',
    'Toutes les pistes de Roissy': 'Les quatre pistes de Paris Charles-de-Gaulle, chacune dans les deux sens, au décollage ou à l\'atterrissage, d\'après FlightAware ou le trajet.',
    'Toutes les pistes d\'Oslo': 'Les deux pistes d\'Oslo Gardermoen, chacune dans les deux sens, au décollage ou à l\'atterrissage, d\'après FlightAware ou le trajet.',
    'Par tous les temps': 'Le temps relevé à l\'aéroport au moment du décollage ou de l\'atterrissage : pluie, neige, brouillard et orage. Le vol affiché est le premier avec ce temps. Sans relevé, le vol ne compte pas.',
    'Thermomètre': 'La température relevée à l\'aéroport au décollage ou à l\'atterrissage, arrondie au degré. Une par tranche de 10 degrés, de −10° ou moins à 40° ou plus. Le vol affiché est le premier dans cette tranche. Sans relevé, le vol ne compte pas.',
    'Soleil vu du ciel': 'Les levers et les couchers de soleil entre le décollage et l\'atterrissage, calculés minute par minute à la position et à l\'altitude de l\'avion. Les nuages et le côté du hublot ne sont pas pris en compte. Les vols sans heures réelles ne comptent pas.',
    'Nombre de vols': 'Chaque vol du carnet compte : les vols datés, les vols de mémoire et les vols de l\'Excel encore sans date. Un palier au premier vol, puis tous les 50 vols. Le vol d\'un palier est le vol de ce rang dans l\'ordre du carnet ; « ≈ » quand des vols sans date pourraient le décaler. Les vols que tu as comptés toi-même (100e, 250e) passent avant le calcul.',
    'Distance': 'La somme des distances de tous tes vols, en ligne droite d\'un aéroport à l\'autre (le trajet réel est un peu plus long). Les paliers vont d\'un tour de la Terre (40,075 km) à deux millions de km, en passant par la distance de la Terre à la Lune (384,400 km).',
    'Aéroports': 'Chaque aéroport où tu as décollé ou atterri compte une fois, escales comprises. Le vol d\'un palier est celui qui t\'a fait découvrir cet aéroport.',
    'Les géants': 'Les 10 aéroports les plus fréquentés du monde en 2024, d\'après le classement d\'ACI World (publié en 2025). Une escale suffit.',
    'Capitales': 'Un aéroport qui dessert la capitale d\'un pays. Une capitale compte une fois, même avec plusieurs aéroports (Paris CDG et Orly). Pour les pays à plusieurs capitales (Afrique du Sud, Bolivie…), chacune compte.',
    'Mon aéroport': 'Les vols qui partent de la ville où tu habitais à ce moment-là, ou qui y arrivent : Paris, Düsseldorf, Malaga, Bangkok, Kuala Lumpur, Alger, puis Oslo, d\'après tes lieux de vie. Tous les aéroports d\'une ville comptent (CDG et Orly).',
    'Altitude': `L'altitude de l'aéroport le plus haut où tu as décollé ou atterri (OurAirports). Le record du monde parmi les aéroports à vols réguliers : ${EXT_ELEV.high.city} (${EXT_ELEV.high.code}), ${fmtInt(EXT_ELEV.high.m)} m.`,
    'Hémisphères et grandes lignes': 'Un aéroport dans chaque hémisphère (nord, sud, est, ouest), et un vol qui traverse l\'équateur, chacun des deux tropiques (23.44° nord et sud) et la ligne de changement de date (le méridien 180°).',
    'Continents': 'Le premier vol qui touche un aéroport de chaque continent. Les Canaries comptent pour l\'Europe (Espagne), la Turquie pour l\'Asie. L\'Antarctique, sans vol régulier, fait partie du défi Rose des vents.',
    'Premières fois en avion': 'Le premier vol sur chaque grand type d\'avion de ligne, d\'après le type noté sur le vol. Toutes les versions d\'un type comptent ensemble (737-800 et 737 MAX pour le 737, MD-87 et MD-88 pour le MD-80). Les types des vols de mémoire sont parfois probables (le MD-87 des vacances à Marbella).',
    'Gamme Airbus': 'Tous les types d\'Airbus encore construits ou en service courant : A220, famille A320 (A318 à A321), A330, A340, A350 et A380.',
    'Gamme Boeing': 'Tous les types de Boeing de ligne courants : 737, 747, 757, 767, 777 et 787.',
    'Gamme Embraer E-Jet': 'La famille E-Jet d\'Embraer : E170, E175, E190, E195, et une version E2.',
    'Quatre moteurs': 'Les trois quadriréacteurs encore en service : A340, A380 et 747.',
    'Avant qu\'ils disparaissent': 'Des types d\'avions en fin de carrière, de moins en moins visibles : A318, A340, 757, A380, 747, A300 et A310, MD-80, 737 Classic, Fokker, Avro RJ, CRJ. Le succès demande trois d\'entre eux.',
    'Constructeurs': 'Le nombre de constructeurs différents parmi les avions notés sur tes vols (Airbus, Boeing, Embraer, ATR, Let, Diamond…).',
    'Retrouvailles': 'Reprendre le même avion, d\'après son immatriculation, deux, trois puis cinq fois. Les avions légers des leçons de pilotage ne comptent pas.',
    'Trois alliances': 'Avoir volé avec au moins une compagnie de chacune des trois alliances : SkyTeam, Star Alliance et oneworld.',
    'Une compagnie par continent': 'Une compagnie basée sur chacun des six continents habités.',
    'Compagnies nationales': 'La compagnie nationale d\'un pays (Air France, KLM, Thai…). Un pays compte une fois ; SAS compte pour le Danemark, la Norvège et la Suède.',
    'Années de suite': 'Le nombre d\'années de suite avec au moins un vol, jusqu\'à cette année (ou l\'année dernière, si tu n\'as pas encore volé cette année).',
    'Grosse année': 'Le plus de vols en une seule année civile. Un vol daté ou de mémoire avec son année compte dans son année. Les autres sont répartis : un vol de mémoire sur sa période (« entre 1995 et 2000 »), un vol de l\'Excel sans date sur les années où l\'une de ses deux villes était chez toi, mois par mois, d\'après tes lieux de vie. Ces années sont donc des estimations (≈).',
    'Douze mois': 'Avoir volé au moins une fois dans chacun des douze mois, toutes années confondues (vols datés).',
    'Sept jours': 'Avoir volé au moins une fois chaque jour de la semaine (vols datés).',
    'Vols de nuit': 'Un vol qui décolle entre 22 h et 5 h, à l\'heure locale, d\'après l\'heure réelle ou prévue du vol.',
    'Décennies': 'Au moins un vol dans chaque décennie, des années 1990 aux suivantes.',
    'Grand voyage': 'Le nombre de vols dans un seul voyage, du départ au retour à la maison.'
  };
  tracks.forEach(T => {
    T.how = HOW[T.name] || (T.group === 'Navettes' ? 'Tous les vols entre ces deux villes, dans les deux sens, tous aéroports confondus (Paris CDG et Orly ensemble). « ≈ » quand des vols de l\'Excel n\'ont pas encore de date.'
      : ['SkyTeam', 'Star Alliance', 'oneworld'].includes(T.name) ? `Les compagnies différentes de ${T.name} avec lesquelles tu as volé, quand elles en étaient membres au moment du vol (SAS compte pour Star Alliance avant septembre 2024, pour SkyTeam ensuite). Une marque de la même compagnie compte avec elle (Air Canada Rouge avec Air Canada).` : T.desc);
    T.key = `${T.group}|${T.name}`;
    T.pace = { 'Nombre de vols': 'flights', 'Distance': 'km', 'Aéroports': 'airports' }[T.name] || null;
  });

  // ── Next steps, nearest first ──
  const steps = [];
  fams.filter(F => F.next).forEach(F => steps.push({ kind: 'fam', icon: MEDALS[F.level].icon, title: `${F.name} : ${MEDALS[F.level].name}`, text: `${F.fmt(F.v)}, ${MEDALS[F.level].name} à ${F.fmt(F.next)} : encore ${(F.fmtLeft || F.fmt)(F.left)}`, pct: F.pct }));
  collections.filter(c => !c.done).forEach(c => steps.push({ kind: 'col', icon: c.icon, title: c.name, text: `${c.have} sur ${c.needed}${c.missing.length && c.missing.length <= 3 ? `, il manque : ${c.missing.join(', ')}` : ''}`, pct: c.have / c.needed }));
  shuttles.sort((a, b) => b.n / b.next - a.n / a.next).slice(0, 2).forEach(s => steps.push({ kind: 'nav', icon: '🔁', title: `${s.k} : ${s.next} vols`, text: `${s.n} sur ${s.next}, encore ${s.next - s.n}`, pct: s.n / s.next }));
  steps.push({ kind: 'abc', icon: '🔤', title: 'Alphabet', text: `${letters.size} lettres sur 26${letters.size >= 20 && letters.size < 26 ? `, il manque : ${alphabet.filter(a => !a.done).map(a => a.L).join(', ')}` : ''}`, pct: letters.size / 26 });
  steps.sort((a, b) => b.pct - a.pct);

  const mysteries = DEMO ? [] : pgMysteries(ordered);   // never shown in the demo, which anyone can open
  mysteries.filter(m => m.done).forEach(m => addBadge(m.f, { icon: m.icon, title: m.name, sub: m.rule, kind: 'mystery' }));
  return { tracks, locked, hist, value, fams, over, rose, points, fracPoints, rankIdx, coins, alphabet, letters: letters.size, ultimate, trophies, collections, steps, badges, nLoose, mysteries, ordered };
}

// Badges a flight earned, for its sheet and for the 🏅 in Mes vols
function flightBadges(f, P = progression()) { return P.badges.get(flightKey(f)) || []; }
function badgeChipsHTML(list) {
  if (!list.length) return '';
  return `<div class="pg-chips" aria-label="Succès de ce vol">${list.map((b, i) => `<button type="button" class="pg-chip${b.medal ? ' pg-' + b.medal : ''}${b.approx ? ' pg-approx' : ''}" data-pg-replay="${i}" title="${esc(b.sub || '')}${b.approx ? ' · à quelques vols près' : ''} · rejouer l'animation">${b.icon} ${b.approx ? '≈ ' : ''}${esc(b.title)}</button>`).join('')}
    <button type="button" class="pg-chip pg-replay" data-pg-replay="all" title="Rejouer l'animation de tous les succès de ce vol">▶ Rejouer</button></div>`;
}

// The Progression section of Insolite
function progressionHTML(P) {
  const O = rankOutlook(P);
  const rank = RANK_NAMES()[P.ultimate ? 5 : P.rankIdx];
  const nextRank = PG_RANKS[P.rankIdx + 1];
  const maxPts = PG_FAMILIES.length * 5;
  const famCard = (F, eta) => {
    const m = F.level ? MEDALS[F.level - 1] : null;
    return `<div class="pg-fam${m ? ' pg-' + m.k : ''}" data-pg-fam="${F.k}" role="button" tabindex="0" title="${m ? `Rejouer l'animation du niveau ${m.name}, puis voir les niveaux suivants` : 'Voir les niveaux et leurs dates'}">
      <div class="pg-fam-head"><span class="pg-fam-icon" aria-hidden="true">${F.icon}</span><b>${esc(F.name)}</b><span class="pg-medal" title="${m ? m.name : 'Pas encore de niveau'}">${m ? m.icon + ' ' + m.name : '–'}</span></div>
      <div class="pg-fam-val">${esc(F.fmt(F.v))}${F.k === 'over' ? '<small> hors rang</small>' : ''}</div>
      <div class="pg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(F.pct * 100)}"><i style="width:${(F.pct * 100).toFixed(1)}%"></i></div>
      <div class="pg-fam-next">${F.next ? `${MEDALS[F.level].icon} ${MEDALS[F.level].name} à ${esc(F.fmt(F.next))} · encore ${esc((F.fmtLeft || F.fmt)(F.left))} · <b>${esc(aboutYear(eta))}</b>${(e => e != null && e - O.now <= 1)(eta) ? ' <span class="pg-soon">bientôt !</span>' : ''}` : 'Niveau maximum atteint'}</div>
      <div class="pg-steps" aria-hidden="true">${F.steps.map((s, i) => `<span class="${i < F.level ? 'on' : ''}" title="${MEDALS[i].name} : ${esc(F.fmt(s))}">${MEDALS[i].icon}</span>`).join('')}</div>
    </div>`;
  };
  const famCards = P.fams.map(F => famCard(F, O.future.find(x => x.F.k === F.k && x.i === F.level)?.eta)).join('');
  const overCard = P.over ? famCard(P.over, O.overEta[P.over.level]) : '';
  // The challenge card: the alphabet, then the four corners of the world
  const R = P.rose, rm = R.level ? MEDALS[R.level - 1] : null;
  const roseNext = R.level >= 5 ? 'Niveau maximum atteint'
    : R.level < 2 ? `${MEDALS[R.level].icon} ${MEDALS[R.level].name} à ${R.level ? 26 : 20} lettres · ${R.level ? `il manque : ${R.alphabet.filter(a => !a.done).map(a => a.L).join(', ')}` : `encore ${20 - R.letters}`}`
    : R.level < 4 ? `${MEDALS[R.level].icon} ${MEDALS[R.level].name} : ${R.steps[R.level]} (${R.coins.filter(c => !c.done).map(c => c.code).join(', ')})`
    : `${MEDALS[R.level].icon} ${MEDALS[R.level].name} : l'Antarctique, en avion ou en bateau`;
  const roseCard = `<div class="pg-fam pg-rose${rm ? ' pg-' + rm.k : ''}" data-pg-fam="rose" role="button" tabindex="0" title="Le défi ultime : voir ses niveaux">
      <div class="pg-fam-head"><span class="pg-rose-emb" aria-hidden="true">${rankEmblemSVG(5)}</span><b>${esc(PG_ULTIMATE)}</b><span class="pg-medal">${rm ? rm.icon + ' ' + rm.name : '–'}</span></div>
      <div class="pg-fam-val">${R.letters}<small> lettres</small> · ${R.coinN}<small> coin${R.coinN > 1 ? 's' : ''} sur 4</small></div>
      <div class="pg-bar"><i style="width:${(R.pct * 100).toFixed(1)}%"></i></div>
      <div class="pg-fam-next">${esc(roseNext)}</div>
      <div class="pg-steps" aria-hidden="true">${R.steps.map((st, i) => `<span class="${i < R.level ? 'on' : ''}" title="${MEDALS[i].name} : ${esc(st)}">${MEDALS[i].icon}</span>`).join('')}</div>
    </div>`;
  // Achievements by group: first the series (one line each, its tiers lit or not), then the single cards by date
  const GROUPS = [['Jalons', 'les grands nombres du carnet'], ['Géographie', 'là où tu as posé les roues'], ['Premières fois', 'les débuts qui comptent'],
    ['Vols remarquables', 'des vols à part'], ['Records', 'les extrêmes du carnet'], ['Ciel et météo', 'le temps aux aéroports et le soleil vu en vol'], ['Avions', 'les collections d\'avions'],
    ['Compagnies', 'les compagnies et leurs alliances'], ['Navettes', 'les trajets refaits encore et encore'], ['Séries', 'le temps qui passe']];
  pgRefs = [];
  const ref = f => { pgRefs.push(f); return pgRefs.length - 1; };
  const byWhen = (a, b) => ((a.f?.date || a.f?.sortDate || '') > (b.f?.date || b.f?.sortDate || '') ? 1 : -1);
  const trackHTML = T => {
    const done = T.tiers.filter(x => x.done).length, todo = T.tiers.length - done;
    const next = T.tiers.find(x => !x.done);
    return `<div class="pg-track${T.items ? ' pg-items' : ''}" data-done="${done ? 1 : 0}" data-todo="${todo ? 1 : 0}" data-pg-track="${esc(T.key)}" role="button" tabindex="0" title="Voir le détail et l'explication">
      <div class="pg-track-head"><span class="pg-t-icon" aria-hidden="true">${T.icon}</span><span class="pg-t-text"><b>${esc(T.name)}</b>
        <small>${esc(T.value || '')}${next ? ` · <span class="pg-next-lbl">prochain : ${esc(next.label)}${next.sub && next.sub !== 'pas encore' ? `, ${esc(next.sub)}` : ''}</span>` : ' · <span class="pg-full">complet ✓</span>'}</small></span></div>
      <div class="pg-tiers">${T.tiers.map(x => {
        const f = x.t?.f || x.f, ap = x.t?.approx;
        return x.done ? `<button type="button" class="pg-tier on${ap ? ' approx' : ''}"${f ? ` data-pg-ref="${ref(f)}"` : ' disabled'} title="${esc((x.t?.title || x.label) + (f ? ` · ${pgLabel(f)} · ${flightWhen(f)}` : ''))}">${ap ? '≈' : ''}${esc(x.label)}</button>`
          : `<span class="pg-tier" title="${esc(x.sub || '')}">${esc(x.label)}</span>`;
      }).join('')}</div>
    </div>`;
  };
  const cardHTML = t => `<button type="button" class="pg-trophy${t.approx ? ' pg-approx' : ''}"${t.f ? ` data-pg-ref="${ref(t.f)}"` : ' disabled'}>
      <span class="pg-t-icon" aria-hidden="true">${t.icon}</span>
      <span class="pg-t-text"><b>${t.approx ? '≈ ' : ''}${esc(t.title)}</b><small>${esc(t.sub)}</small>${t.f ? `<small class="pg-t-when">${esc(pgLabel(t.f))} · ${esc(flightWhen(t.f))}</small>` : ''}</span>
    </button>`;
  const lockHTML = t => `<div class="pg-trophy pg-lock"><span class="pg-t-icon" aria-hidden="true">${t.icon}<i class="pg-lock-ic">🔒</i></span><span class="pg-t-text"><b>${esc(t.title)}</b><small>${esc(t.sub)}</small></span></div>`;
  const trophyList = GROUPS.map(([g, desc]) => {
    const tr = P.tracks.filter(T => T.group === g);
    const cards = P.trophies.filter(t => t.group === g && !t.track).sort(byWhen), locks = P.locked.filter(t => t.group === g);
    if (!tr.length && !cards.length && !locks.length) return '';
    const nDone = tr.reduce((s, T) => s + T.tiers.filter(x => x.done).length, 0) + cards.length;
    const nAll = tr.reduce((s, T) => s + T.tiers.length, 0) + cards.length + locks.length;
    return `<div class="pg-group"><h3>${esc(g)} <span>${nDone} sur ${nAll}</span></h3><p class="pg-gdesc">${esc(desc)}</p>
      ${tr.length ? (g === 'Navettes' && tr.length > 3
        ? `<div class="pg-tracks">${tr.slice(0, 3).map(trackHTML).join('')}</div>
           <div class="pg-tracks pg-more" hidden>${tr.slice(3).map(trackHTML).join('')}</div>
           <button type="button" class="pg-more-btn" data-pg-more data-n="${tr.length - 3}">Voir les ${tr.length - 3} autres navettes ▾</button>`
        : `<div class="pg-tracks">${tr.map(trackHTML).join('')}</div>`) : ''}
      ${cards.length || locks.length ? `<div class="pg-trophies">${cards.map(cardHTML).join('')}${locks.map(lockHTML).join('')}</div>` : ''}</div>`;
  }).join('');
  return `<section class="st-card st-wide pg" id="progression">
    <div class="st-card-head"><h2>Progression</h2><span>niveaux, rang et prochaines étapes</span></div>
    <button type="button" class="pg-rank${P.ultimate ? ' pg-ultimate' : ''}" id="pg-rank" title="Voir le détail du rang">
      <span class="pg-rank-emb">${rankEmblemSVG(P.ultimate ? 5 : P.rankIdx)}</span>
      <span class="pg-rank-name"><small>Rang</small><b>${esc(rank)}</b></span>
      <span class="pg-rank-bar">${nextRank ? ((O, pr) => `<span class="pg-bar"><i style="width:${((pr || 0) * 100).toFixed(1)}%"></i></span>
        <span>Vers ${esc(RANK_NAMES()[P.rankIdx + 1])} : ${Math.round((pr || 0) * 100)} % · ${plural(nextRank[0] - P.points, 'niveau', 'niveaux')} à gagner · ${esc(aboutYear(O.ranks[P.rankIdx + 1].eta))}</span>`)(rankOutlook(P), rankProgress(P, rankOutlook(P)))
        : `<span class="pg-bar"><i style="width:${P.ultimate ? 100 : (([...P.coins.filter(c => c.done), ...P.alphabet.filter(a => a.done)].length / 30) * 100).toFixed(1)}%"></i></span>
        <span>${P.ultimate ? 'Le plus haut rang' : `${esc(PG_ULTIMATE)} : ${P.coins.filter(c => c.done).length} coins sur 4, ${P.letters} lettres sur 26`}</span>`}
        <span class="pg-rank-more">Comment ça marche, et que faire pour monter ›</span></span>
    </button>
    <div class="pg-fams">${famCards}${overCard}${roseCard}</div>
    ${P.mysteries.length ? `<h3 class="pg-trophies-head">Succès mystères <span>${plural(P.mysteries.filter(m => m.done).length, 'déverrouillé', 'déverrouillés')} sur ${P.mysteries.length}</span></h3>
    <p class="muted pg-note">Certains se déverrouilleront peut-être un jour, d'autres non. Pour en savoir plus sur un succès : « Un indice ? », puis « Révéler la condition ».</p>
    <div class="pg-mysteries">${P.mysteries.map(m => mysteryCardHTML(m)).join('')}</div>` : ''}
    <div class="pg-succ-head"><h3 class="pg-trophies-head">Succès <span>${P.trophies.length} déverrouillés · ${P.tracks.filter(T => T.tiers.some(x => !x.done)).length + P.locked.length} en cours</span></h3>
      <div class="pills pg-filter" role="group" aria-label="Filtrer les succès">${[['all', 'Tous'], ['done', 'Déverrouillés'], ['todo', 'En cours']].map(([k, l]) => `<button type="button" class="pill${pgFilter === k ? ' on' : ''}" data-pg-filter="${k}" aria-pressed="${pgFilter === k}">${l}</button>`).join('')}</div></div>
    <div class="pg-succ pg-show-${pgFilter}">${trophyList}</div>
    <p class="muted st-cov">Calculé à partir du carnet. ≈ : à quelques vols près, parce que ${P.nLoose ? `${plural(P.nLoose, 'vol de l\'Excel n\'a', 'vols de l\'Excel n\'ont')} pas encore de date, ou que ` : ''}la date d'un vol de mémoire n'est pas exacte. Heures : estimées quand la durée réelle manque. Un clic sur un succès ouvre son vol, un clic sur une carte de niveau rejoue son animation.</p>
  </section>`;
}

// A family by its key, with the two cards outside the rank
const famOf = (P, k) => (k === 'rose' ? P.rose : k === 'over' ? P.over : P.fams.find(x => x.k === k));

// ─── Succès tab: levels, rank, next steps, mystery achievements and achievements ───
function renderAchievements() {
  const box = $('ach-container');
  if (!box) return;
  const hist = hasHistory();
  if (!flights.length && !hist) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🏆</div><p>Ajoute des vols pour déverrouiller des succès.</p></div>';
    return;
  }
  const P = progression();
  const got = P.trophies.length + P.mysteries.filter(m => m.done).length;
  box.innerHTML = `<div class="st-head">
      <h1 class="fl-title">Succès</h1>
      <span class="muted">${esc(RANK_NAMES()[P.ultimate ? 5 : P.rankIdx])} · ${plural(got, 'succès déverrouillé', 'succès déverrouillés')}</span>
    </div>
    ${progressionHTML(P)}`;
  box.querySelectorAll('[data-pg-ref]').forEach(b => { b.onclick = e => { e.stopPropagation(); const f = pgRefs[+b.dataset.pgRef]; if (f) flightSheet(f); }; });
  box.querySelectorAll('[data-pg-more]').forEach(b => {
    b.onclick = () => {
      const more = b.previousElementSibling, open = more.hidden;
      more.hidden = !open;
      b.textContent = open ? 'Voir moins ▴' : `Voir les ${b.dataset.n} autres navettes ▾`;
    };
  });
  box.querySelectorAll('[data-pg-track]').forEach(row => {
    const open = () => celebrate([{ kind: 'track', key: row.dataset.pgTrack }]);
    row.onclick = e => { if (!e.target.closest('[data-pg-ref]')) open(); };
    row.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); open(); } };
  });
  wireMysteries(box, P);
  box.querySelectorAll('[data-pg-filter]').forEach(b => {
    b.onclick = () => {
      pgFilter = b.dataset.pgFilter;
      box.querySelectorAll('[data-pg-filter]').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      const wrap = box.querySelector('.pg-succ');
      wrap.className = `pg-succ pg-show-${pgFilter}`;
    };
  });
  const rk = box.querySelector('#pg-rank');
  if (rk) rk.onclick = openRankPanel;
  if (!pgQuiet) {
    // Mystery badges already earned but never celebrated on this device: their discovery, now
    const seen = mysterySeen(), fresh = P.mysteries.filter(m => m.done && !seen.has(m.id));
    if (fresh.length) { markMysterySeen(fresh.map(m => m.id)); setTimeout(() => celebrate(fresh.map(mysteryItem)), 500); }
  }
  box.querySelectorAll('[data-pg-fam]').forEach(c => {
    const play = () => { const F = famOf(P, c.dataset.pgFam); if (F) celebrate([...(F.level ? [pgLevelItem(F, F.level - 1)] : []), ladderItem(F.k)]); };
    c.onclick = play;
    c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } };
  });
}

// ─── Rank: emblems, history, pace and the next rank ───
// The passport cover shows the emblem of the rank; a click opens the rank panel
function rankEmblemButton() {
  const P = progression(), i = P.ultimate ? 5 : P.rankIdx;
  // The emblem with the rank's name under it: alone, the emblem said nothing
  return `<button type="button" class="rk-btn" onclick="openRankPanel()" title="Rang : ${esc(RANK_NAMES()[i])}, voir ce qu'il faut pour le suivant" aria-label="Rang : ${esc(RANK_NAMES()[i])}"><span class="emblem">${rankEmblemSVG(i)}</span><span class="rk-btn-name"><small>Rang</small>${esc(RANK_NAMES()[i])}</span></button>`;
}
// Six emblems, gold line art like the passport cover; they grow with the rank
function rankEmblemSVG(i, cls = 'rk-emb') {
  const plane = 'M32 17c1.3 0 2 1.4 2 3v6.5l9 5.2v2.6l-9-2.6v6.1l3 2.2v2l-5-1.4-5 1.4v-2l3-2.2v-6.1l-9 2.6v-2.6l9-5.2V20c0-1.6.7-3 2-3z';
  const zoom = (k, body, cy = 32) => `<g transform="translate(32 ${cy}) scale(${k}) translate(-32 -32)">${body}</g>`;
  const planeF = `<path d="${plane}" fill="currentColor" stroke="none"/>`;
  const wing = sx => `<g transform="${sx}"><path d="M3 31c6-6 14-7 21-3.5-4.5.7-8 2.6-10 5.1 3.3-.7 6.2-.4 8.5.9-4.5.5-8 2.1-10.3 4.6C8 35.5 5 33.5 3 31z" fill="currentColor" stroke="none"/></g>`;
  const globe = r => `<circle cx="32" cy="32" r="${r}"/><ellipse cx="32" cy="32" rx="${r * 0.42}" ry="${r}"/><path d="M${32 - r} 32h${2 * r}M${32 - r * 0.86} ${32 - r * 0.5}h${r * 1.72}M${32 - r * 0.86} ${32 + r * 0.5}h${r * 1.72}"/>`;
  const laurel = sx => `<g transform="${sx}"><path d="M21 56C10 50 6 38 10 24" fill="none" stroke-width="1.8"/>${[[13, 50, -45], [9.6, 43.5, -28], [8, 36.5, -10], [8.4, 29.5, 8], [10.4, 23, 25]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="2.3" ry="4.8" transform="rotate(${r} ${x} ${y})" fill="currentColor" stroke="none"/>`).join('')}</g>`;
  const star = (x, y, r) => `<path d="M${x} ${y - r}l${r * .29} ${r * .6} ${r * .66} .1-${r * .48} ${r * .46} .11 ${r * .66}L${x} ${y + r * .5}l-${r * .59} ${r * .32} .11-${r * .66}-${r * .48}-${r * .46} ${r * .66}-.1z" fill="currentColor" stroke="none"/>`;
  const crown = '<path d="M21 13.5l4.4 5.6 6.6-8.4 6.6 8.4 4.4-5.6v9.6H21z" fill="currentColor" stroke="none"/>';
  const ring = '<circle cx="32" cy="32" r="29" stroke-width="1" stroke-dasharray="1.5 2.6"/>';
  const rose = `<circle cx="32" cy="32" r="21" stroke-width="1.2"/><circle cx="32" cy="32" r="25.5" stroke-width=".8" stroke-dasharray="1.2 2.2"/>
    <path d="M32 3l4.2 24.8L61 32l-24.8 4.2L32 61l-4.2-24.8L3 32l24.8-4.2z" fill="currentColor" stroke="none"/>
    <path d="M32 13l3 16 16 3-16 3-3 16-3-16-16-3 16-3z" transform="rotate(45 32 32)" fill="none" stroke-width="1.4"/>
    <circle cx="32" cy="32" r="3" fill="var(--passport, #74202C)" stroke="currentColor"/>`;
  const parts = [
    zoom(1.45, planeF, 31),
    zoom(1.12, planeF + wing('') + wing('translate(64 0) scale(-1 1)'), 31),
    `${globe(15)}<path d="M9 22c9-11 37-13 46 3" fill="none" stroke-dasharray="2.2 2.6"/>${zoom(0.42, planeF.replace('<path', '<path transform="rotate(68 32 32)"'), 0).replace('translate(32 0)', 'translate(53 24)')}`,
    `${globe(13)}${laurel('')}${laurel('translate(64 0) scale(-1 1)')}${star(32, 8, 4)}`,
    `${ring}${zoom(0.92, globe(13) + laurel('') + laurel('translate(64 0) scale(-1 1)'), 35)}${crown.replace(/13\.5|10\.7|23\.1/g, m => m)}${star(16, 11, 3)}${star(48, 11, 3)}`,
    rose
  ];
  return `<svg class="${cls}" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${parts[i] || parts[0]}</svg>`;
}
// The rank names; Liv's logbook takes the feminine
const RANK_NAMES = () => (CARNETS[carnet]?.fem ? ['Passagère', 'Voyageuse', 'Globe-trotteuse', 'Grande voyageuse', 'Légende', PG_ULTIMATE]
  : [...PG_RANKS.map(([, n]) => n), PG_ULTIMATE]);
const yearFrac = d => { const t = Date.parse(d + 'T12:00:00Z'); return 1970 + t / (365.25 * 864e5); };
const aboutYear = y => (y == null ? 'pas au rythme actuel' : y <= new Date().getFullYear() + 0.5 ? 'cette année'
  : y > new Date().getFullYear() + 40 ? 'dans plus de 40 ans' : `vers ${Math.round(y)}`);

// The rank story and its future, from progression(): history of the ranks reached, the pace of the last five complete
// years, and when the next levels and ranks come at that pace
// override (optional, the « Et si… » simulator): { flights, long } per year instead of the measured pace
function rankOutlook(P, override = null) {
  const today = todayISO(), now = yearFrac(today);
  // History: each level reached by a flight, in time order; levels without a flight (undated history, land) count first
  const ups = [];
  let base = 0;
  P.fams.forEach(F => F.steps.forEach((s, i) => {
    if (i >= F.level) return;
    const f = F.crossed[i];
    if (f) ups.push({ F, i, f, d: f.date || f.sortDate || '' }); else base++;
  }));
  ups.sort((a, b) => a.d.localeCompare(b.d));
  const history = [];
  let pts = base;
  const rankAt = p => PG_RANKS.filter(([q]) => p >= q).length - 1;
  ups.forEach(u => { const before = rankAt(pts); pts++; const r = rankAt(pts); if (r > before) history[r] = u; });
  // Pace: average of the last five complete years (dated flights, and remembered ones with a year).
  // Each family has its own measured pace; yearly values of the last ten years feed the small charts.
  const y1 = Number(today.slice(0, 4)) - 1, y0 = y1 - 4;
  const yearly = {};   // family -> { year: value of that year }
  const add = (k, y, v) => { const m = yearly[k] = yearly[k] || {}; m[y] = (m[y] || 0) + v; };
  let kmLong = 0;
  const seenA = new Set(), seenC = new Set(), seenK = new Set(), seenO = new Set();
  const visited = new Set(countryInfo().visited.map(r => r.cc));
  P.ordered.forEach(f => {
    const y = Number(String(f.date || f.year || '').slice(0, 4)) || 0;
    const km = f.distKm || 0;
    if (y) { add('flights', y, 1); add('km', y, km); add('hours', y, (f.durationMin || estFlightMin(km)) / 60); if (km >= LONG_HAUL_KM) add('long', y, 1); }
    if (y >= y0 && y <= y1 && km >= LONG_HAUL_KM) kmLong += km;
    if (P.over) overCC(f).forEach(cc => { if (!seenO.has(cc)) { seenO.add(cc); if (y) add('over', y, 1); } });
    [f.from, f.to].forEach(c => {
      if (!seenA.has(c)) { seenA.add(c); if (y) add('airports', y, 1); }
      const cc = AIRPORTS[c]?.country;
      if (cc && visited.has(cc) && !seenC.has(cc)) { seenC.add(cc); if (y) add('countries', y, 1); const ct = CONTINENT_OF[cc]; if (ct && ct !== 'Antarctique' && !seenK.has(ct)) { seenK.add(ct); if (y) add('continents', y, 1); } }
    });
  });
  const inWin = k => { let t = 0; for (let y = y0; y <= y1; y++) t += yearly[k]?.[y] || 0; return t; };
  const measured = Object.fromEntries([...PG_FAMILIES, PG_OVER].map(F => [F.k, inWin(F.k) / 5]));
  let pace = measured;
  if (override) {
    // The simulator: flights and long-haul flights per year; distance and hours follow your average flights,
    // new airports, countries and continents follow the number of flights
    const nLong = inWin('long'), nShort = inWin('flights') - nLong;
    const kmShortAvg = nShort > 0 ? (inWin('km') - kmLong) / nShort : 1200, kmLongAvg = nLong > 0 ? kmLong / nLong : 9000;
    const fl = Math.max(0, override.flights), lo = Math.min(fl, Math.max(0, override.long)), sh = fl - lo;
    const ratio = measured.flights > 0 ? fl / measured.flights : 0;
    pace = {
      flights: fl, long: lo, km: sh * kmShortAvg + lo * kmLongAvg, hours: (sh * estFlightMin(kmShortAvg) + lo * estFlightMin(kmLongAvg)) / 60,
      airports: measured.airports * ratio, countries: measured.countries * ratio, continents: measured.continents * ratio
    };
  }
  // Every future level with its estimated date
  const future = [];
  P.fams.forEach(F => F.steps.forEach((s, i) => {
    if (i < F.level) return;
    const left = s - F.v, r = pace[F.k];
    future.push({ F, i, s, left, eta: r > 0 ? now + left / r : null });
  }));
  future.sort((a, b) => (a.eta ?? 1e9) - (b.eta ?? 1e9));
  // Countries flown over: dates of their levels, kept apart because they give no point
  const overEta = P.over ? P.over.steps.map((s, i) => (i >= P.over.level && measured.over > 0 ? now + (s - P.over.v) / measured.over : null)) : [];
  // For each next rank: the levels it needs (the soonest ones) and the date the last of them comes
  const ranks = PG_RANKS.map(([p], r) => {
    if (r <= P.rankIdx) return { r, reached: true, at: history[r] || null };
    const need = p - P.points, path = future.slice(0, need);
    const eta = path.length === need && path.every(x => x.eta != null) ? path[path.length - 1].eta : null;
    return { r, need, path, eta };
  });
  return { history, pace, measured, yearly, y0, y1, now, future, overEta, ranks, fracPoints: P.fracPoints };
}
// Way made toward the next rank: the mean progress of the levels it needs (a second level of a family not started yet)
function rankProgress(P, O) {
  const next = O.ranks.find(r => !r.reached);
  if (!next?.path?.length) return null;
  return next.path.reduce((s, x) => s + (x.i === x.F.level ? x.F.pct : 0), 0) / next.need;
}
// What a step means in real life
function stepInWords(x) {
  const F = x.F, left = x.left;
  if (F.k === 'km') return `encore ${fmtInt(left)} km, environ ${plural(Math.max(1, Math.round(left / 17300)), 'aller-retour', 'allers-retours')} Oslo – Bangkok`;
  if (F.k === 'hours') return `encore ${fmtInt(left)} h en vol`;
  if (F.k === 'flights') return `encore ${plural(left, 'vol', 'vols')}`;
  if (F.k === 'long') return `encore ${plural(left, 'vol de 4,000 km ou plus', 'vols de 4,000 km ou plus')}`;
  if (F.k === 'airports') return `encore ${plural(left, 'aéroport jamais visité', 'aéroports jamais visités')}`;
  if (F.k === 'countries') return `encore ${plural(left, 'nouveau pays', 'nouveaux pays')}`;
  if (F.k === 'continents') return `encore ${plural(left, 'continent', 'continents')}`;
  return `encore ${fmtInt(left)}`;
}

// The panel behind the rank bar and the passport emblem
// The part that moves with the « Et si… » simulator: the way to the next rank and the ladder of ranks
function rankDynHTML(P, O) {
  const names = RANK_NAMES();
  const cur = P.ultimate ? 5 : P.rankIdx;
  const next = O.ranks.find(r => !r.reached);
  const soon = eta => eta != null && eta - O.now <= 1;
  const ladder = names.map((n, r) => {
    const R = O.ranks[r];
    let status;
    if (r === 5) status = P.ultimate ? 'atteint' : `Légende, et Diamant sur la carte ${esc(PG_ULTIMATE)} (aujourd'hui : ${P.rose.level ? MEDALS[P.rose.level - 1].icon + ' ' + MEDALS[P.rose.level - 1].name : 'aucun niveau'})`;
    else if (R.reached) status = r === 0 ? 'le point de départ' : R.at ? `depuis le ${formatDate(R.at.f.date) || flightWhen(R.at.f)}, avec ${esc(pgLabel(R.at.f))}` : 'atteint';
    else status = `${PG_RANKS[r][0]} points · <b>${aboutYear(R.eta)}</b>${soon(R.eta) ? ' <span class="pg-soon">bientôt !</span>' : ''}`;
    return `<li class="rk-row${r === cur ? ' on' : ''}${r > cur ? ' later' : ''}"><span class="rk-mini">${rankEmblemSVG(r)}</span><span><b>${esc(n)}</b><small>${status}</small></span></li>`;
  }).join('');
  const nextHTML = next && !P.ultimate ? `<h3>Pour devenir ${esc(names[next.r])}</h3>
      <p>Il te faut <b>${plural(next.need, 'niveau', 'niveaux')} de plus</b>, dans n'importe quelle famille. Le chemin le plus court${O.sim ? ', à ce rythme' : ', au rythme de tes cinq dernières années'} :</p>
      <ol class="rk-path">${next.path.map(x => `<li><span class="rk-medal">${MEDALS[x.i].icon}</span><span><b>${esc(x.F.name)} : ${MEDALS[x.i].name}</b> à ${esc(x.F.fmt(x.s))}<small>${esc(stepInWords(x))} · ${aboutYear(x.eta)}${soon(x.eta) ? ' <span class="pg-soon">bientôt !</span>' : ''}</small></span></li>`).join('')}</ol>
      <p class="rk-eta">Date estimée : <b>${aboutYear(next.eta)}</b>.${O.sim ? '' : ' Elle se recalcule à chaque vol enregistré.'}</p>`
    : P.rankIdx === PG_RANKS.length - 1 && !P.ultimate ? `<h3>Pour devenir ${esc(PG_ULTIMATE)}</h3>
      <p>Les quatre aéroports extrêmes du monde (${P.coins.filter(c => !c.done).map(c => `${c.code} ${c.city}`).join(', ') || 'faits'}) et les lettres qui manquent (${P.alphabet.filter(a => !a.done).map(a => a.L).join(', ') || 'aucune'}).</p>` : '';
  return `${nextHTML}<h3>Les rangs</h3><ol class="rk-ladder">${ladder}</ol>`;
}
function openRankPanel() {
  const P = progression(), O = rankOutlook(P);
  const names = RANK_NAMES();
  const cur = P.ultimate ? 5 : P.rankIdx;
  const next = O.ranks.find(r => !r.reached);
  const fl0 = Math.round(O.measured.flights), lo0 = Math.round(O.measured.long);
  const paceTxt = `${fmtInt(O.pace.flights)} vols, ${fmtInt(O.pace.km)} km et ${plural(Math.round(O.pace.airports), 'nouvel aéroport', 'nouveaux aéroports')} par an en moyenne (${O.y0}-${O.y1})`;
  const famRows = P.fams.map(F => `<tr><td>${F.icon} ${esc(F.name)}</td><td>${F.level ? MEDALS[F.level - 1].icon + ' ' + MEDALS[F.level - 1].name : '–'}</td><td>${esc(F.fmt(F.v))}</td><td>${F.next ? `${MEDALS[F.level].icon} ${esc(F.fmt(F.next))}` : 'max'}</td></tr>`).join('');
  showStatPopup('Ton rang', `<div class="rk">
    <div class="rk-head"><span class="rk-big">${rankEmblemSVG(cur)}</span><div><small>Rang actuel</small><b>${esc(names[cur])}</b>
      <span>${P.points} points sur 35${next && !P.ultimate ? ` · vers ${esc(names[next.r])} : ${Math.round((rankProgress(P, O) || 0) * 100)} %` : ''}</span></div></div>
    <div class="rk-sim">
      <h3>Et si… ?</h3>
      <p>Change ton rythme pour voir les dates bouger. Ton rythme mesuré : ${fl0} vols par an, dont ${lo0} long-courriers.</p>
      <label class="rk-sl"><span>Vols par an <b id="rk-fl-v">${fl0}</b></span><input type="range" id="rk-fl" min="0" max="60" step="1" value="${fl0}"></label>
      <label class="rk-sl"><span>dont long-courriers <b id="rk-lo-v">${lo0}</b></span><input type="range" id="rk-lo" min="0" max="20" step="1" value="${lo0}"></label>
      <button type="button" class="rk-reset" id="rk-reset" hidden>Revenir à mon rythme</button>
    </div>
    <div id="rk-dyn">${rankDynHTML(P, O)}</div>
    <h3>Comment c'est calculé</h3>
    <p>Sept familles (vols, distance, heures, long-courriers, aéroports, pays, continents) ont chacune cinq niveaux, de Bronze à Diamant. Chaque niveau rapporte un point, soit 35 points au plus.${P.over ? ' Les pays survolés ont aussi cinq niveaux, mais ils ne comptent pas dans le rang.' : ''} Les rangs se gagnent à 7, 14, 21 et 28 points. ${esc(PG_ULTIMATE)} demande en plus les quatre aéroports extrêmes du monde et une lettre de l'alphabet par aéroport.</p>
    <table class="rk-table"><thead><tr><th>Famille</th><th>Niveau</th><th>Aujourd'hui</th><th>Suivant</th></tr></thead><tbody>${famRows}</tbody></table>
    <p class="muted rk-note">Dates estimées au rythme de tes cinq dernières années complètes, mesuré famille par famille : ${esc(paceTxt)}. Une grosse année les rapproche, une année calme les éloigne. Dans « Et si… », la distance et les heures suivent tes vols habituels, les nouveaux aéroports et pays suivent le nombre de vols.</p>
  </div>`);
  // The simulator: redraws the moving part only
  const body = $('stat-popup-body'), fl = body.querySelector('#rk-fl'), lo = body.querySelector('#rk-lo'), reset = body.querySelector('#rk-reset');
  const redraw = () => {
    if (+lo.value > +fl.value) lo.value = fl.value;
    body.querySelector('#rk-fl-v').textContent = fl.value;
    body.querySelector('#rk-lo-v').textContent = lo.value;
    const same = +fl.value === fl0 && +lo.value === lo0;
    reset.hidden = same;
    const O2 = same ? O : { ...rankOutlook(P, { flights: +fl.value, long: +lo.value }), sim: true };
    body.querySelector('#rk-dyn').innerHTML = rankDynHTML(P, O2);
  };
  fl.oninput = redraw; lo.oninput = redraw;
  reset.onclick = () => { fl.value = fl0; lo.value = lo0; redraw(); };
}

// ─── Mystery badges ───
// Their conditions stay a surprise: stored encoded (base64, reversed), decoded only to run. Each device remembers what was
// revealed (hint, then condition) and which discoveries were already celebrated.
const PG_MYSTERY = '==gC70lC9BSfgsDbsVnbgwHfg0FMblSKokXYElnYoQncvNnLzRXaoBibyVHdlJHI9BSfg0HI7sWYlJnYgsTKmhCazVHcuMHdphGI7BSK1MDI94DIvxGItASaohCImlGIgACIgAiC9BSfgsTKpQnL3hCZuV3by5Ca0FWTgwSaohCeh1mLoRXYNBSPgkGagsTKpQnL3hCZuV3by5Ca0FWTgwybshibp1mLoRXYNBSPg8GbgsHIpwWZk9WbucXIgYiJgcHKgYWagsTXrtlL/IXZoRXYldnLmBSPgcHI0NnbvNGI7BSKddyb0dCIscSbvJnZnsFIm9GIrBCdz52bjhCIy9mZgsHIpAXayRHIm9GImBCdz52bjhCIy9mZgsTe0lmbpZmbJ1CI9ASaoBCL5RXaulmZulEI9AybsBCdlxGI7BSKpgycwlmc05Ce0NGIm9GIwlmc0BCdz52bjhCIy9mZgsTXbBSPgMHdphGI0NnbvNGI7BSKoQ3clRHIgACIKwyJuU2ZhN3cpJnclRHdhdCXsBCoDDSdvBSZnFGbs92YpOMZgUXYgwSZkVXYoNGIzVHbwBSYsBCdlBSZkl2byZGIzVHbwBSYsBSZyVHdhJXqDDXblRHIhxGIlJHduVGI0JXYjl6wnwFZgMXqDL3ZlRGI1MDIz5Wav1GI1FGIlJHduOcYu52bjBCLldWY59mdgwWdlNHIuVHIz5WYEdCI6UGb1JHIgACIKwyJuIXZyFGclJHcgA6wgUGbpNWamZWakBSZzlGbhZHIl5WVnAiO05WaoBCLnUmb19GZ19GZgQXZgQ3bsxWah10JgoTZtFmbgwyJje6nwfCI642bjlGIscSZzlGbhZ3JgoDZpByegAiCs0HI9ByOsxWduBibyVHdlJHI9ByOmBibyVHdlJHIpkSKhBSP9ECIiBiP9AiYoUWbvNnLlNXay5CZg4TPgEGKl12bz5CdlNnLkhCImlGI7kiZog2c1BnLlNXay5CZgkSZzlmcuUHKgYWagsTKmhCazVHcuQXZz5CZgkCdlNnL1hCImlGIgACIgAiC70HIdtFI6U2cpJHIs01WgoDdlNHI7BCf8BSXlRXYk5iZblXYkBSPg0VZ0FGZuY2W5FGZg0DIkBCdz52bjByOlVnbpRnbvNGIpUXIoAiZpByOuV3cu8DbhVmcuYGI9ASdgQ3cu92YgsHIpQWZ0FGZgY2bgYGI0NnbvNGKgI3bmByO9tHI9ASehRGI0NnbvNGI7BSKoQ3clRHIgACIKwyJuMHduVWZpOsZmlGZgMHbvZHI4VXZkBycuFGZgwic19magUWbqOcbgUGbgwWalx2bzBSZkBiclh2Y192Yg4WdgQXZgIXZ2VGbg4WdgIXavZ1JgoTZsVncgACIgoALn4ycp9mZgUmb1dCXkByc1xGcgwCdvxmY1hGIlxGIyFGcgUGZyF2ZlJFIuMXZkVHdpJWYoByclNHIhBCbpVGbvNHIlx0JgoDdulGagwyJlRHqDzGct92YgUWqD7mc19magEGTnAiOl1WYuBCLncJjfC/JgojbvNWagwyJyV3bqdCI6QWagsHIgoAL9BSfgsDbsVnbg4mc1RXZyBSfg0HI7YGIuJXd0VmcgkCM2MDI94DIpMHKzJWYugGdh1EKgYWagsDZg0zKgMHI7AjNzASPrACZgkCM4ETLgwDIkhCImlGI7AjNzASPtACZgkCM4EDI+ACZoAiZpByOp02byZmLmhibvxGItASKvRnLmhibvxGI9ACZgQXZsByegkCcpJHdgY2bgYGI0NnbvNGKgI3bmByOwASPgMHI0VGbgsHIpkCKzBXayRnL4R3YgY2bgAXayRHI0NnbvNGKgI3bmByegkCK0NXZ0BCIgAiCsciL0NXZ192JcxGIzJXZ2BSdvBCdzV2JcxGIzJXZ2BCLldWY59mdgwWdlNHIuVHIuVGIlJnclRFIhxGIlRGI0VGbw12bjBic19GdgUGbgUmcpFmRnAiOlxWdyBCIgAiCsciLu9Wa0NWZylGZgUWbqOcbgEGbgMnbhRGIzJXdvpWdvR1JgoDdulGagwyJlRmbv1GI1RGIyV3bUdCI6UWbh5GIscCkM+J8nAiOu92YpBCLnQGby92dnAiOklGI7BCIKwSfg0HI7wGb15GI8xHIpYTNuYjNg0jPgkSKvRnLmhCdhxGKzJWYugGdh1EI+0DImhCZulmZuwEIuJXd0VmcgsHIpgCdzVGdgACIgoALn4SKTBCsCbjL2YDI19GIOBCsCbjL2YDKgUmcpFGbvBHIlx2YyV2Yg4WdnwFZgA6wsVGZtUXYgIXayJXZ0RXQnAiOlxWdyBCIgAiCsciLkV3cgUXYgU3bgYKgiTmcv5GI1FGIzVHbwBycyV3bqV3bUdCI6QnbphGIscSZylWYs9GcgUGbjJXZDdCI6UWbh5GIsciin+J8nAiOu92YpBCLnMWa0NmchdCI6QWagsHIgoAL9BSfgsDbsVnbg4mc1RXZyBSfgsjZg4mc1RXZyBSK0ASP+ASZ6l2cuMHKgYWagsTKncCKlRXZsVGZuMHI7kSKvRnLmhyYjhCZkFmLzByOpkSbvJnZuYGKjNGKkRWYuMHI7kCK0V2UgcXZuBCf8BSXlRXYk5iZblXYkBSPg0VZ0FGZuY2W5FGZg0DIzBCdz52bjByegkCZlRXYkBiZvBiZgQ3cu92YoAicvZGI703eg0DI5FGZgQ3cu92YgsHIpgCdzVGdgACIgoALn4ibvlmdhBiblBCLyV3bqBSZtp6wtBSZsByc05WZyl6wmZWakByc5FGcgUmc0FWdxBiclh2Y19GVnAiOlxWdyBCIgAiCsciLllGbw1WZyBycoOsc0BCLzh6wyRHIll6wuJXdvpGIl5WVnAiO05WaoBCLnIXdvpGIuVHIuVGIzlXYwBSZyRXY1F1JgoTZtFmbgwyJze6nwfCI642bjlGIscic19mZnAiOklGI7BCIKwSfg0HI7wGb15GI8xHIpkSZ0FGZuYGK0NXZ05yLkkSMw0SMwwXMz0iMxgSLvAiP9AiZoQmbpZmLkVGdhRGIuJXd0VmcgsHIpgCdzVGdgACIgoALn4icllmduFmagIXZxAib1BSdvBSZyJWblNWqDTGIxMDIuVHIu9Wa2F2JcxGIlJHZuVmcQdCI6UGb1JHIgACIKwyJuUGdqOsZgUGZu9WbgUGbgQXdvRHIlVXcgUGdhRGIl5WVnAiO05WaoBCLnMXZpOsbuFGI4VXZkBSZyRnbFdCI6UWbh5GIscihO+J8nAiOu92YpBCLnUWeudCI6QWagsHIgoAL9BSfgsDbsVnbgwHfgkSfgsTZtlGduEGIrASZ0FGZuEGI8ASZtlGduIGIrASZ0FGZuIGIuJXd0VmcgsTKiRHIskyZulGZuFGbuIHKlRXYEBydl5GKzRnchBFbhN2bs5Ce0NGI9AiYgwSKhRHIskiZm9WZrFGduIHKlRXYEBydl5GKzRnchBFbhN2bs5Ce0NGI9ASYgQ3cu92YgACIgACIKsTZzxWYmBibyVHdlJHIpIGdhACf8BSY0FCI8xHIn5Wak5WYs5yPyFCI8xHImZ2bltWY05yPyFCKgYWagsje05yPd9GduY2WBBSPgIGdgwie05yPd12byZmLmtVQg0DIhRHIswWYlJnLmBSPgIHI0NnbvNGI7BiP9AiZoQmbpZmLkVGdhRGIuJXd0VmcgsHIpgCdzVGdgACIgoALn4SK0IjchRWYyRHanlGbGhCIs9mdgUHZgMXZsxWZpOscgMXZyVXZoByclxGIjVmdhBCLpOMbs92YpOMZgE2Jc5GIsl2JcVXcgQHtDTHIzVHbwBCLlxWYj9GbgUmc1VGanwFbgA6wgwCdpJnclRHdhBSa1FHIs9mdg4WVnAiOlxWdyBCIgAiCsciLpRnchBHIlJHdqO8JcRGI05WY2FGIyVmdpJncBdCI6QnbphGIscic1RXdmBSZsBycyVmdgIXdvRXZSdCI6UWbh5GIsciqPK+JgojbvNWagwyJlJXd0VnZnAiOklGI7BCIKwSfg0HI7wGb15GI8xHIp0HI7kyJngibp9maukCKlNnclZXZy5SXk5iLusFI90TPgQGImYCI0ASP+ACa0dmblxmLkBibyVHdlJHI7kyJnACLn9CRc9CKlNWYsBXZy5SKncCI8xHIyVmYtVnT0h2ZpxmZuYGKn5WayR3Ug0DIkBCdz52bjByeg4TPgYGKk5Wam5CZlRXYkBibyVHdlJHI7BSKoQ3clRHIgACIKwyJuEjMyEDIl1WbvNGIsMnblNHI4VXZkByclxGIz5WYkBibvd6whZGIl1mqD3GIhxGIlRGI0lGbgU2cgQXZgMXZyZmZph2YgUmc0FWdxBycul2btBSdhBSYg8mcpOcb15GIlxGI052bkBCbvZHIuVHIlJHZuVmcQdCI6UGb1JHIgACIKwyJuMnblNHI4VXZkByclxGIz5WYkBCdpxGIlNHIpVXcg8mcpOcb15GIuV1JgoDdulGagwyJl12byRmbpxWYQdCI6UWbh5GIscinq+J8nAiOu92YpBCLnwWYwdCI6QWagsHIgoAL9BSfgsDbsVnbgoDIdJzWpkCK5FGR5JGK0J3bz5SXrRGIs4UTD5CZlVmbgwyUMRlLkVWZutFI/AyakBiJmAiTNNkLkVWZuBiJmAyUMRlLkVWZuBibyVHdlJHI7M1UE5CZlVmbgwHfgI1SE5CZlVmbg0DIrRGI0NnbvNGIgACIgAiC7YGI9ASXvRnLmtFZlVmbgkSXvRnLmtFZlVmbhAiJmACZlVmbg4Wag8GduYGKgYWagkCTgY2bgYGI0NnbvNGKgI3bmByO9BCbsVnbgozUTREIswGb15GI6I1SEBCLsxWduBiOO10QgwCbsVnbgozUMRFI7BSPgQWZl5GI0NnbvNGI7BSKoQ3clRHIgACIKwyJuUGbhR3cvB3byl6wBdCXsBSZkBSZudWasBSYsBSZkByclxWYjNXZgMXavJHdgwichtWYEBCoDDCdlBSYj5WYsJWYzF2QgA6wgwSZzV3bsV3bUBCoDDicpJnclRHdBdCI6UGb1JHIgACIKwyJuQnbllWY2lmcjl6wgkWdxByclR3bslGcgMXZkBCLlRmbldWqDzGIlRGIl52ZpxGIl5WVnAiO05WaoBCLnUGbhR3cvB3byl6wBdCI6UWbh5GIscirT+J8nAiOu92YpBCLn8mclF2JgoDZpByegAiCs0HI9ByOsxWduBibyVHdlJHI9BSfgsjZg4mc1RXZyBSKzASP+ASZ6l2cu4WZlNHKgYWagsTKl5WasJXah5iZoQGZh5iblV2cgsHIpkSZulGbylWYuYGKzFGau4WZlNXIgYiJgkSZulGbylWYuYGKzVGZ1x2YulmLEFUREhCImlGI7BSKMBiZvBiZgQ3cu92YoAicvZGI7kCK0V2UgcXZuBSPg4WZlNHI0NnbvNGI7BSKoQ3clRHIgACIKwyJukibpxmclJEIylWQgwic5xmRgwSYpxWY0lGbBBCLJ1kQgwibv9mSgwic1pXQgUGbnlWQgUGbw1WZ4VGIyFGcoAycpVHclRGI1JXYwNXakBCdu9GIpVXcgMXZu5WZpJXqDHGIzVWaudWYw12bjBycp9mc0ByYlZXYgIXZs9mVnAiOlxWdyBCIgAiCsciLpVHanwFZyV3bqVXYgMXdsBHI05WZs9mdgUmbgMXZp52ZhBXbvNGIzVmbpFGdyV2QnAiO05WaoBCLnUWdn9Gbvl6woNmcBdCI6UWbh5GIsciuP+J8nAiOu92YpBCLn8WZoNmchdCI6QWagsHIgowWg4mc1RXZypwOddyc5F2dylWQgwEWnACLnIXZ05WSgIXaBdCIscSQXR1JgwyJtFEIuFGUnACLnEmblJWYTdCIscicpF2czl2dTdCIscCbhJ3b0RXaMBicpF0JgwyJilGTgIXaBdCIscyZulGbyVGdTBiclJWbpN0JgwyJylWYuFGcTdCIscidpOMbh10JgwyJhNWayVWbBBibpdmcpZ1JgAiCscyc5F2dylWQgQXZKdCIscyav92QgMXYt9GaUdCIscycn5Wa35WYtJXZHdCIscicpFGIX90VnACLng2YyFmbv10JgwyJulGbyVmQgIXaBdCIscic5xmRnACLnEWasFGdpxWQnACLnkUTCdCIscibv9mSnACLnIXd6FEIlx2ZpF0JbBSPgQUQFREI0NnbvNmC7kSMtAiOgEDI/ASKlRXYk5iYgwHfgUGdhREdy92cuIGKg4DIpUGdhRmLhBCf8BSZ0FGR0J3bz5SYogCI+0DIpIGIsEGKg4TPgkCKg0DI5FGR5JGI0NnbvNmC7kSZ0FGZuYGI+0DImhiclRHbpZmLMBSPgQWZ0FGZgQ3cu92YKszJnACf8BSeyRnb192Yu8TXjtVQg4TPgMGI9AyYjBCLwAyP/AibvxmL/01YbFEI+0DIjBSPg42bsBCLwAyP/ACdhxmL/01YbFEI+0DIjBSPgQXYsBCdz52bjpwOkVmclRmcv5Ce0NGI9ACTgwyc0J3bwJXah5Ce0NGI9ASQgQ3cu92Y';
let pgMysteryFn = null;
function pgMysteries(ordered) {
  if (!pgMysteryFn) {
    try { pgMysteryFn = new Function('ctx', new TextDecoder().decode(Uint8Array.from(atob([...PG_MYSTERY].reverse().join('')), c => c.charCodeAt(0)))); }
    catch (e) { pgMysteryFn = () => []; }
  }
  const ctx = { ordered, airports: AIRPORTS, localParts, trips: () => [...buildTrips().map(t => t.flights), ...memoryJournalTrips().map(t => t.flights)] };
  try {
    return pgMysteryFn(ctx).map((m, i) => { let f = null; try { f = m.test() || null; } catch (e) { f = null; } return { id: m.id, icon: m.icon, name: m.name, hint: m.hint, rule: m.rule, n: i + 1, f, done: !!f }; });
  } catch (e) { return []; }
}
const pgStore = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (e) { return fallback; } };
const pgSave = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private window: not kept */ } };
const mysteryReveal = id => pgStore('carnet_mystery_reveal', {})[carnet]?.[id] || 0;
function setMysteryReveal(id, level) { const st = pgStore('carnet_mystery_reveal', {}); (st[carnet] = st[carnet] || {})[id] = level; pgSave('carnet_mystery_reveal', st); }
const mysterySeen = () => new Set(pgStore('carnet_mystery_seen', {})[carnet] || []);
function markMysterySeen(ids) { const st = pgStore('carnet_mystery_seen', {}); st[carnet] = [...new Set([...(st[carnet] || []), ...ids])]; pgSave('carnet_mystery_seen', st); }
const mysteryItem = m => ({ kind: 'mystery', mid: m.id, icon: m.icon, title: m.name, sub: m.rule });
// One card; step: '' (resting), 'c1' (confirm the hint), 'c2' (confirm the condition)
function mysteryCardHTML(m, step = '') {
  if (m.done) {
    return `<div class="pg-mq pg-mq-done" data-mq="${m.id}">
      <span class="pg-t-icon" aria-hidden="true">${m.icon}</span>
      <span class="pg-t-text"><b>${esc(m.name)}</b><small>${esc(m.rule)}</small>
        <small class="pg-t-when">${esc(pgLabel(m.f))} · ${esc(flightWhen(m.f))}</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="open">Voir le vol</button><button type="button" data-mq-act="play" aria-label="Rejouer l'animation">▶ Rejouer</button></span></span>
    </div>`;
  }
  const lvl = mysteryReveal(m.id);
  const body = step === 'c1' ? `<small>Sûr ? Ce ne sera plus tout à fait une surprise.</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="yes1">Oui, un indice</button><button type="button" data-mq-act="no">Non</button></span>`
    : step === 'c2' ? `<small>${esc(m.hint)}</small><small>Vraiment ? Tu sauras exactement quoi faire.</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="yes2">Oui, la condition</button><button type="button" data-mq-act="no">Non</button></span>`
    : lvl >= 2 ? `<b>${esc(m.name)}</b><small>${esc(m.rule)}</small>`
    : lvl === 1 ? `<small>Indice : ${esc(m.hint)}</small><span class="pg-mq-actions"><button type="button" data-mq-act="rule">Révéler la condition</button></span>`
    : `<small>Pas encore déverrouillé.</small><span class="pg-mq-actions"><button type="button" data-mq-act="hint">Un indice ?</button></span>`;
  return `<div class="pg-mq${lvl >= 2 ? ' pg-mq-known' : ''}" data-mq="${m.id}">
      <span class="pg-t-icon pg-mq-q" aria-hidden="true">${lvl >= 2 ? m.icon : '?'}</span>
      <span class="pg-t-text">${lvl >= 2 && !step ? '' : `<b>Succès mystère n°${m.n}</b>`}${body}</span>
    </div>`;
}
function wireMysteries(box, P) {
  const wrap = box.querySelector('.pg-mysteries');
  if (!wrap) return;
  wrap.onclick = e => {
    const btn = e.target.closest('[data-mq-act]'), card = e.target.closest('[data-mq]');
    if (!btn || !card) return;
    const m = P.mysteries.find(x => x.id === card.dataset.mq);
    if (!m) return;
    const act = btn.dataset.mqAct;
    let step = '';
    if (act === 'open') { flightSheet(m.f); return; }
    if (act === 'play') { celebrate([mysteryItem(m)]); return; }
    if (act === 'hint') step = 'c1';
    if (act === 'rule') step = 'c2';
    if (act === 'yes1') setMysteryReveal(m.id, 1);
    if (act === 'yes2') setMysteryReveal(m.id, 2);
    card.outerHTML = mysteryCardHTML(m, step);
  };
}
let pgQuiet = false;
let pgRefs = [];   // flights behind the tiers and cards of the Succès page (data-pg-ref)
let pgFilter = 'all';   // achievements shown: all, unlocked (done) or in progress (todo)   // true while a save re-renders: the save celebrates by itself

// ─── Celebration: the animation shown when a saved flight unlocks a badge (and on replay) ───
// What was earned, as stable ids: a level of a family, or a trophy (records also carry their flight: a new record celebrates)
function pgEarned(P) {
  const m = new Map();
  [...P.fams, ...(P.over ? [P.over] : []), ...(P.rose ? [P.rose] : [])].forEach(F => F.steps.forEach((s, i) => {
    if (i < F.level) m.set(`L:${F.k}:${i}`, pgLevelItem(F, i));
  }));
  P.trophies.forEach(t => {
    const id = `T:${t.group}:${t.title}${t.group === 'Records' && t.f ? ':' + flightKey(t.f) : ''}`;
    m.set(id, { kind: t.group === 'Records' ? 'record' : 'trophy', icon: t.icon, title: t.title, sub: t.sub, approx: t.approx, f: t.f });
  });
  (P.mysteries || []).filter(x => x.done).forEach(x => m.set(`M:${x.id}`, mysteryItem(x)));
  // Ranks (the first one is the start, not a reward)
  for (let r = 1; r <= P.rankIdx; r++) m.set(`R:${r}`, rankItem(r));
  if (P.ultimate) m.set('R:5', rankItem(5));
  return m;
}
function rankItem(r) {
  const names = RANK_NAMES();
  return { kind: 'rank', rank: r, icon: '', title: names[r], sub: r < 5 ? `${PG_RANKS[r][0]} points de niveaux` : 'les quatre coins du monde et tout l\'alphabet', next: names[r + 1] ? `Rang suivant : ${names[r + 1]}` : 'Le plus haut rang' };
}
function pgLevelItem(F, i) {
  const next = F.steps[i + 1];
  return {
    kind: 'level', fam: F.k, medal: MEDALS[i].k, icon: MEDALS[i].icon, famIcon: F.icon,
    title: `${F.name} : ${MEDALS[i].name}`, sub: F.k === 'rose' ? F.steps[i] : `${F.fmt(F.steps[i])} atteints`,
    next: next ? `Prochain niveau : ${MEDALS[i + 1].icon} ${MEDALS[i + 1].name} à ${F.fmt(next)}` : 'Le plus haut niveau de cette famille'
  };
}
// The flight form tells what this flight would unlock (mystery achievements stay a surprise)
let pgPreviewTimer = null, pgPreviewBase = null;
function schedulePgPreview() { clearTimeout(pgPreviewTimer); pgPreviewTimer = setTimeout(updatePgPreview, 350); }
function updatePgPreview() {
  const box = $('pg-preview');
  if (!box || !$('flight-modal').classList.contains('open')) return;
  const from = $('from-code').value, to = $('to-code').value, date = $('flight-date').value;
  if ($('flight-form').classList.contains('up') || !AIRPORTS[from] || !AIRPORTS[to] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { box.hidden = true; return; }
  const id = $('flight-id').value;
  const cand = normalizeFlight({
    id: id || 'pg-preview', from, to, date, airline: $('airline').value, flightNumber: $('flight-number').value,
    registration: $('registration').value, aircraftType: $('aircraft-type').value, coTravelers: $('co-travelers').value,
    departureTime: $('departure-time').value, arrivalDate: $('arrival-date').value, arrivalTime: $('arrival-time').value,
    durationMin: parseDuration($('duration').value), distKm: getDistance(from, to) || flights.find(f => f.id === id)?.distKm
  });
  const saved = flights;
  let fresh = [];
  try {
    const before = pgPreviewBase || pgEarned(progression());
    pgPreviewBase = before;
    flights = id && saved.some(f => f.id === id) ? saved.map(f => (f.id === id ? { ...f, ...cand, photo: f.photo, real: f.real } : f)) : [...saved, cand];
    const after = pgEarned(progression());
    fresh = [...after].filter(([k, it]) => !before.has(k) && it.kind !== 'mystery').map(([, it]) => it);
  } catch (e) { fresh = []; } finally { flights = saved; }
  box.hidden = !fresh.length;
  if (fresh.length) box.innerHTML = `<b>🎉 Ce vol déverrouillera</b><span>${fresh.map(it => `${it.kind === 'rank' ? '🏅' : it.icon} ${esc(it.title)}`).join(' · ')}</span>`;
}
// Called after a save: celebrates what the save unlocked
function celebrateNew(before) {
  if (!before) return;
  const after = pgEarned(progression());
  const fresh = [...after].filter(([id]) => !before.has(id)).map(([, it]) => it);
  // Levels first, then trophies; one family shows only its highest new level
  const best = {};
  fresh.filter(it => it.kind === 'level').forEach(it => { const k = it.title.split(' : ')[0]; if (!best[k] || MEDALS.findIndex(m => m.k === it.medal) > MEDALS.findIndex(m => m.k === best[k].medal)) best[k] = it; });
  const list = [...fresh.filter(it => it.kind === 'rank'), ...Object.values(best).flatMap(it => [it, ladderItem(it.fam)]), ...fresh.filter(it => !['level', 'mystery', 'rank'].includes(it.kind)), ...fresh.filter(it => it.kind === 'mystery')];
  markMysterySeen([...after.values()].filter(it => it.kind === 'mystery').map(it => it.mid));
  if (list.length) celebrate(list);
}
// A badge of a flight sheet or of Progression, shaped for the animation
function pgReplayItem(b) {
  if (b.medal && b.fam) {
    const F = famOf(progression(), b.fam);
    const i = MEDALS.findIndex(m => m.k === b.medal);
    if (F && i >= 0) return pgLevelItem(F, i);
  }
  return { kind: b.kind || 'trophy', icon: b.icon, title: b.title, sub: b.sub, approx: b.approx, medal: b.medal };
}

const PGC_COLORS = {
  bronze: ['#F2B880', '#CD7F32', '#8C5523'], silver: ['#FFFFFF', '#C9CED6', '#8C96A3'], gold: ['#FFF1B8', '#F2C94C', '#B8860B'],
  platinum: ['#E6FBFF', '#8ED8E6', '#3E9BB0'], diamond: ['#F3EEFF', '#B8A6FF', '#7B61E8'], trophy: ['#FFE3C2', '#F6A15B', '#D4553A'],
  rank: ['#FFF3DC', '#E3C58C', '#74202C', '#C9A35E'],
  mystery: ['#F3EEFF', '#9C7BFF', '#2A1F55']
};
let pgcQueue = [], pgcIndex = 0, pgcStop = null;
function celebrate(items) {
  if (!items?.length) return;
  pgcQueue = items; pgcIndex = 0;
  let el = $('pg-celebrate');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pg-celebrate';
    el.className = 'pgc';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Succès déverrouillé');
    el.innerHTML = '<canvas class="pgc-confetti" aria-hidden="true"></canvas><div class="pgc-stage"></div>';
    document.body.appendChild(el);
    // A tap moves on; inside a reading card (a ladder, a series), only « continuer » or outside the card does
    el.addEventListener('click', e => {
      if (e.target.closest('.pgc-close')) return;
      if (e.target.closest('.pgc-ladder') && !e.target.closest('.pgc-tap')) return;
      pgcNext();
    });
    document.addEventListener('keydown', e => {
      if (!$('pg-celebrate')?.classList.contains('open')) return;
      if (e.key === 'Escape') { e.preventDefault(); pgcClose(); }
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); pgcNext(); }
      else if (e.key === 'ArrowLeft' && pgcIndex > 0) { e.preventDefault(); pgcIndex--; pgcShow(); }
    }, true);
  }
  el.classList.add('open');
  pgcShow();
}
// The ladder of one family: the levels reached (when, with which flight) and the ones ahead, with their date at the pace
// of the last five complete years. Shown after a level's animation, as the next card of the carousel.
const PACE_UNIT = { flights: ['vol', 'vols'], km: ['km', 'km'], hours: ['h', 'h'], long: ['long-courrier', 'long-courriers'],
  airports: ['nouvel aéroport', 'nouveaux aéroports'], countries: ['nouveau pays', 'nouveaux pays'], continents: ['nouveau continent', 'nouveaux continents'],
  over: ['nouveau pays survolé', 'nouveaux pays survolés'] };
function roseLadderHTML(P) {
  const R = P.rose;
  const rows = R.steps.map((s, i) => {
    const m = MEDALS[i], done = i < R.level, next = i === R.level;
    const left = i < 2 ? `encore ${plural(Math.max(0, (i ? 26 : 20) - R.letters), 'lettre', 'lettres')}` : i < 4 ? `encore ${plural(Math.max(0, [2, 4][i - 2] - R.coinN), 'coin', 'coins')}` : 'en avion ou en bateau';
    return `<li class="pgl${done ? ' done' : next ? ' next' : ''} pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(s)}</b>
      <small>${done ? 'atteint' : esc(left)}</small>${next ? `<span class="pg-bar"><i style="width:${(R.pct * 100).toFixed(1)}%"></i></span>` : ''}</span></li>`;
  }).join('');
  return `<div class="pgc-kicker">Le défi ultime</div>
    <h2 class="pgc-title pgl-title"><span class="pgl-rose">${rankEmblemSVG(5)}</span>${esc(PG_ULTIMATE)}</h2>
    <p class="pgc-sub">${R.letters} lettres sur 26 · ${R.coinN} coin${R.coinN > 1 ? 's' : ''} sur 4 · Antarctique : ${R.antarctica ? 'oui' : 'pas encore'}</p>
    <ol class="pgl-list">${rows}</ol>
    <div class="pg-coins">${R.coins.map(c => `<span class="${c.done ? 'on' : ''}" title="${esc(EXT_LABEL[c.k])}">${c.done ? '✅' : '⬜'} <b>${esc(c.code)}</b> ${esc(c.city)}</span>`).join('')}</div>
    <div class="pg-abc" aria-label="Alphabet : ${R.letters} lettres sur 26">${R.alphabet.map(a => `<span class="${a.done ? 'on' : ''}">${a.L}</span>`).join('')}</div>
    <p class="pgl-note">Une lettre : la première lettre du code IATA d'un aéroport du carnet. Les quatre coins : les aéroports les plus au nord, au sud, à l'est et à l'ouest du monde. L'Antarctique : aucun vol régulier n'y va, il compte en avion comme en bateau (à ajouter dans le Passeport, « sans avion »). Les niveaux se suivent dans l'ordre. Cette carte ne compte pas dans les points du rang : ${esc(PG_ULTIMATE)} = Légende + Diamant ici.</p>`;
}
function ladderHTML(famKey) {
  const P = progression(), O = rankOutlook(P);
  if (famKey === 'rose') return roseLadderHTML(P);
  const F = famOf(P, famKey);
  if (!F) return '';
  const aside = F.k === 'over', rate = (aside ? O.measured : O.pace)[F.k] || 0;
  const r = rate >= 10 ? fmtInt(rate) : String(Math.round(rate * 10) / 10).replace('.', ',');
  const paceTxt = rate > 0 ? `${r} ${rate > 1 ? PACE_UNIT[F.k][1] : PACE_UNIT[F.k][0]} par an` : `aucun ${PACE_UNIT[F.k][0]} sur ces cinq années`;
  const rows = F.steps.map((s, i) => {
    const m = MEDALS[i];
    if (i < F.level) {
      const f = F.crossed[i];
      return `<li class="pgl done pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(F.fmt(s))}</b><small>${f ? `atteint le ${esc(f.date ? formatDate(f.date) : flightWhen(f))} avec ${esc(pgLabel(f))}` : 'atteint'}</small></span></li>`;
    }
    const x = aside ? { eta: O.overEta[i] } : O.future.find(y => y.F.k === F.k && y.i === i);
    const next = i === F.level;
    return `<li class="pgl${next ? ' next' : ''} pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(F.fmt(s))}</b>
      <small>encore ${esc((F.fmtLeft || F.fmt)(s - F.v))} · <b>${esc(aboutYear(x?.eta))}</b>${x?.eta != null && x.eta - O.now <= 1 ? ' <span class="pg-soon">bientôt !</span>' : ''}</small>
      ${next ? `<span class="pg-bar"><i style="width:${(F.pct * 100).toFixed(1)}%"></i></span>` : ''}</span></li>`;
  }).join('');
  return `<div class="pgc-kicker">Ta progression</div>
    <h2 class="pgc-title pgl-title">${F.icon} ${esc(F.name)}</h2>
    <p class="pgc-sub">Aujourd'hui : <b>${esc(F.fmt(F.v))}</b></p>
    ${famChartSVG(F, O)}
    <ol class="pgl-list">${rows}</ol>
    <p class="pgl-note">Dates au rythme de tes cinq dernières années (${O.y0}-${O.y1}) : ${esc(paceTxt)}. Elles bougent à chaque vol enregistré.${aside ? ' Hors du rang : ces niveaux ne rapportent pas de point. Un pays compte dès 10 km de trajet réel au-dessus de lui, ou un aéroport du carnet ; la liste est dans l\'onglet Insolite.' : ''}</p>`;
}
const ladderItem = fam => ({ kind: 'ladder', fam });
// One series opened: what it counts, every tier with its date and flight, and the next ones (with a date when a pace exists)
function trackDetailHTML(key) {
  const P = progression(), O = rankOutlook(P);
  const T = P.tracks.find(x => x.key === key);
  if (!T) return '';
  pgcRefs = [];
  const rows = T.tiers.map(x => {
    const f = x.t?.f || x.f;
    if (x.done) return `<li class="pgl done"><span class="pgl-ic">✅</span><span><b>${esc(x.t?.title || x.label)}</b>
      <small>${f ? `${x.t?.approx ? '≈ ' : ''}${esc(f.date ? formatDate(f.date) : flightWhen(f))} · <button type="button" class="pgl-go" data-pgc-ref="${pgcRefs.push(f) - 1}">${esc(pgLabel(f))}</button>` : 'atteint'}</small></span></li>`;
    const rate = T.pace ? O.measured[T.pace] : 0;
    const left = x.n != null && T.pace ? x.n - (T.pace === 'km' ? P.value.km : T.pace === 'flights' ? P.value.flights : P.value.airports) : null;
    const eta = left != null && rate > 0 ? O.now + left / rate : null;
    return `<li class="pgl"><span class="pgl-ic">⬜</span><span><b>${esc(x.label)}</b><small>${esc(x.sub && x.sub !== 'pas encore' ? x.sub : 'pas encore')}${eta != null ? ` · <b>${esc(aboutYear(eta))}</b>` : ''}</small></span></li>`;
  }).join('');
  const nDone = T.tiers.filter(x => x.done).length;
  return `<div class="pgc-kicker">${esc(T.group)}</div>
    <h2 class="pgc-title pgl-title">${T.icon} ${esc(T.name)}</h2>
    <p class="pgc-sub">${esc(T.value || '')} · ${nDone} sur ${T.tiers.length}</p>
    <p class="pgl-how">${esc(T.how || '')}</p>
    <ol class="pgl-list">${rows}</ol>
    ${T.pace ? `<p class="pgl-note">Dates au rythme de tes cinq dernières années (${O.y0}-${O.y1}).</p>` : ''}`;
}
let pgcRefs = [];   // flights linked from the open slide
// Ten years of one family, one bar a year, with the pace line (mean of the last five complete years)
function famChartSVG(F, O) {
  const ys = Array.from({ length: 10 }, (_, i) => O.y1 - 9 + i);
  const vals = ys.map(y => O.yearly[F.k]?.[y] || 0);
  const pace = O.measured[F.k] || 0, max = Math.max(1, pace, ...vals);
  const W = 300, H = 64, bw = W / ys.length;
  const bars = vals.map((v, i) => { const h = Math.round(v / max * (H - 14)); return `<rect x="${(i * bw + 3).toFixed(1)}" y="${H - 12 - h}" width="${(bw - 6).toFixed(1)}" height="${Math.max(h, v > 0 ? 2 : 0)}" rx="2" class="${ys[i] >= O.y0 ? 'win' : ''}"><title>${ys[i]} : ${esc(F.fmt(Math.round(v)))}</title></rect>`; }).join('');
  const py = H - 12 - pace / max * (H - 14);
  const labels = ys.map((y, i) => (i % 3 === 0 || i === ys.length - 1) ? `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 1}" text-anchor="middle">${String(y).slice(2)}</text>` : '').join('');
  return `<div class="pgl-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(F.name)} par an, de ${ys[0]} à ${O.y1}">${bars}
      ${pace > 0 ? `<line x1="0" x2="${W}" y1="${py.toFixed(1)}" y2="${py.toFixed(1)}" class="pace"/>` : ''}${labels}</svg>
    <small>Par an, de ${ys[0]} à ${O.y1}. Le trait : ton rythme ${O.y0}-${O.y1}.</small></div>`;
}
function pgcShow() {
  const el = $('pg-celebrate'), it = pgcQueue[pgcIndex];
  if (!el || !it) return;
  const many0 = pgcQueue.length > 1;
  const foot = `<div class="pgc-foot">${many0 ? `<span class="pgc-dots">${pgcQueue.map((_, k) => `<i class="${k === pgcIndex ? 'on' : ''}"></i>`).join('')}</span>` : '<span></span>'}
      <span class="pgc-nav">${pgcIndex > 0 ? '<button type="button" class="pgc-prev" aria-label="Précédent">‹</button>' : ''}<span class="pgc-tap">${pgcIndex < pgcQueue.length - 1 ? 'Toucher pour continuer' : 'Toucher pour fermer'}</span></span></div>`;
  if (it.kind === 'ladder' || it.kind === 'track') {
    el.querySelector('.pgc-stage').innerHTML = `<div class="pgc-card pgc-ladder"><button type="button" class="pgc-close" aria-label="Fermer">✕</button>${it.kind === 'track' ? trackDetailHTML(it.key) : ladderHTML(it.fam)}${foot}</div>`;
    el.querySelectorAll('[data-pgc-ref]').forEach(b => { b.onclick = e => { e.stopPropagation(); const f = pgcRefs[+b.dataset.pgcRef]; pgcClose(); if (f) flightSheet(f); }; });
    el.querySelector('.pgc-close').onclick = e => { e.stopPropagation(); pgcClose(); };
    const pv = el.querySelector('.pgc-prev'); if (pv) pv.onclick = e => { e.stopPropagation(); pgcIndex--; pgcShow(); };
    el.querySelector('.pgc-close').focus({ preventScroll: true });
    return;
  }
  const tone = it.kind === 'mystery' ? 'mystery' : it.kind === 'rank' ? 'rank' : it.medal || 'trophy';
  const kicker = it.kind === 'rank' ? 'Nouveau rang' : it.kind === 'level' ? 'Niveau atteint' : it.kind === 'record' ? 'Nouveau record' : it.kind === 'mystery' ? 'Succès mystère déverrouillé' : 'Succès déverrouillé';
  el.querySelector('.pgc-stage').innerHTML = `<div class="pgc-card pgc-${tone}">
      <button type="button" class="pgc-close" aria-label="Fermer">✕</button>
      <div class="pgc-kicker">${kicker}</div>
      <div class="pgc-medal-wrap"><div class="pgc-rays" aria-hidden="true"></div>
        <div class="pgc-medal"><span>${it.kind === 'rank' ? rankEmblemSVG(it.rank, 'pgc-emb') : it.kind === 'level' && it.famIcon ? it.famIcon : it.icon}</span>${it.kind === 'level' ? `<i class="pgc-medal-tag">${it.icon}</i>` : ''}${it.kind === 'mystery' ? '<b class="pgc-q" aria-hidden="true"><i>?</i><i>?</i></b>' : ''}</div></div>
      <h2 class="pgc-title">${it.approx ? '≈ ' : ''}${esc(it.title)}</h2>
      ${it.sub ? `<p class="pgc-sub">${esc(it.sub)}</p>` : ''}
      ${it.next ? `<p class="pgc-next">${esc(it.next)}</p>` : ''}
      ${foot}
    </div>`;
  el.querySelector('.pgc-close').onclick = e => { e.stopPropagation(); pgcClose(); };
  const pv = el.querySelector('.pgc-prev'); if (pv) pv.onclick = e => { e.stopPropagation(); pgcIndex--; pgcShow(); };
  el.querySelector('.pgc-close').focus({ preventScroll: true });
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    pgcConfetti(el.querySelector('.pgc-confetti'), PGC_COLORS[tone]);
    try { navigator.vibrate?.(it.kind === 'level' ? [40, 60, 90] : [30, 40, 50]); } catch (e) { /* no vibration here */ }
  }
}
function pgcNext() {
  if (pgcIndex < pgcQueue.length - 1) { pgcIndex++; pgcShow(); } else pgcClose();
}
function pgcClose() {
  const el = $('pg-celebrate');
  if (pgcStop) { pgcStop(); pgcStop = null; }
  if (el) el.classList.remove('open');
  pgcQueue = [];
}
// Confetti on a full-screen canvas: a burst from the medal, then a gentle fall
function pgcConfetti(canvas, colors) {
  if (pgcStop) pgcStop();
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width = innerWidth * dpr, H = canvas.height = innerHeight * dpr;
  const cx = W / 2, cy = H * 0.42;
  const parts = Array.from({ length: 170 }, (_, i) => {
    const a = Math.random() * Math.PI * 2, v = (6 + Math.random() * 12) * dpr;
    return {
      x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6 * dpr, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      w: (6 + Math.random() * 6) * dpr, h: (3 + Math.random() * 4) * dpr, c: colors[i % colors.length], star: i % 9 === 0
    };
  });
  let raf = 0, t0 = performance.now(), alive = true;
  const step = now => {
    if (!alive) return;
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, W, H);
    parts.forEach(p => {
      p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.32 * dpr; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - 2.2) / 1.2);
      ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      if (p.star) { ctx.beginPath(); for (let k = 0; k < 5; k++) { const ang = k * 4 * Math.PI / 5; ctx.lineTo(Math.cos(ang) * p.w, Math.sin(ang) * p.w); } ctx.fill(); }
      else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      ctx.restore();
    });
    if (t < 3.4) raf = requestAnimationFrame(step); else ctx.clearRect(0, 0, W, H);
  };
  raf = requestAnimationFrame(step);
  pgcStop = () => { alive = false; cancelAnimationFrame(raf); ctx.clearRect(0, 0, W, H); };
}

// ─── Album: photos and short videos for the recaps, shared by the two logbooks ───
// album.json in the data repository: { items: [{ id, path, kind, w, h, print, dur, carnet, trip: { start, end, keys }, pick, big, role }] }
// An item belongs to a trip of the logbook that added it; it shows in the other logbook too when that one has one of the
// trip's flights (same day, same airports): photos of a trip taken together go into both recaps.
const ALBUM_FILE = 'album.json';
const MEDIA_MAX_MB = 20;
let album = { items: [] }, albumSha = null, albumLoaded = false;
async function loadAlbum() {
  await flushAlbumOrder();   // else the file read below would replace moves not saved yet
  try { const { doc, sha } = await readDataFile(ALBUM_FILE); album = doc && Array.isArray(doc.items) ? doc : { items: [] }; albumSha = sha; albumLoaded = true; orderSaved = orderMoves; }
  catch (e) { album = { items: [] }; albumSha = null; albumLoaded = false; throw e; }
}
let songRedo = null;   // the change of the songs being saved
function saveAlbum(message) {
  return queue(async () => {
    const body = utf8ToB64(JSON.stringify(album, null, 2) + '\n');
    // The whole album is written: the moves made so far go with it, whatever this save is for
    const moves = orderMoves;
    clearTimeout(orderTimer); orderTimer = null;
    try { albumSha = await putFile(ALBUM_FILE, body, message, albumSha); }
    catch (e) {
      if (e.status !== 409 && e.status !== 422) throw e;
      // Changed elsewhere meanwhile (the other logbook, another device): take the latest and apply this change again
      const mine = album;
      const { doc, sha } = await readDataFile(ALBUM_FILE);
      const theirs = doc && Array.isArray(doc.items) ? doc.items : [];
      const byId = new Map(theirs.map(x => [x.id, x]));
      mine.items.forEach(x => byId.set(x.id, x));
      album = { ...(doc || {}), music: doc?.music || {}, ranks: { ...(doc?.ranks || {}), ...(mine.ranks || {}) }, items: [...byId.values()].filter(x => !mine.removed?.includes(x.id)) };
      songRedo?.();   // on the songs just read
      albumSha = await putFile(ALBUM_FILE, utf8ToB64(JSON.stringify(album, null, 2) + '\n'), message, sha);
    }
    orderSaved = moves;
    refreshTripPhotos();
  });
}
// The order of the photos: many clicks in a row, one save, a few seconds after the last one.
// It is saved at once when the album closes or opens again, before a backup, and when the page is left.
const ALBUM_ORDER_WAIT = 5000;
let orderMoves = 0, orderSaved = 0, orderTimer = null, orderSaving = null;   // moves made, moves saved
function albumOrderChanged() {
  orderMoves++;
  clearTimeout(orderTimer);
  orderTimer = setTimeout(flushAlbumOrder, ALBUM_ORDER_WAIT);
  albumStatus('Ordre modifié : il s\'enregistre dans quelques secondes…');
}
function flushAlbumOrder() {
  if (orderMoves === orderSaved) return Promise.resolve();
  if (!orderTimer && orderSaving) return orderSaving;   // already on its way, with every move
  clearTimeout(orderTimer); orderTimer = null;
  const p = saveAlbum('Album : ordre des photos')
    .then(() => { if (orderMoves === orderSaved) albumStatus('✓ Ordre enregistré.'); },
      e => { albumStatus(''); showToast(`Ordre des photos non enregistré. ${e.message || ''}`, true); })
    .finally(() => { if (orderSaving === p) orderSaving = null; });
  return orderSaving = p;
}
function albumStatus(m) { const s = $('al-status'); if (s) s.textContent = m; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAlbumOrder(); });
window.addEventListener('beforeunload', e => { if (orderMoves !== orderSaved) { flushAlbumOrder(); e.preventDefault(); } });
const flightKeyOf = f => `${f.date}|${f.from}|${f.to}`;
// The name of a trip in the album, the recap and the book: the one of its sheet, or else the places its flights went to
const tripTitle = t => sheetOf(t)?.title || t.title || t.places.join(', ');
// The trips of a year in the open logbook, with the keys of their flights
function yearTrips(Y) {
  const ys = String(Y);
  return [...buildTrips().map(t => ({ title: tripTitle(t), start: t.start, end: t.end, flights: t.flights, countries: t.countries })),
    ...memoryJournalTrips().filter(t => t.allDated).map(t => ({ title: tripTitle(t), start: t.dStart, end: t.dEnd, flights: t.flights, countries: t.countries }))]
    .filter(t => t.start.startsWith(ys) || t.end.startsWith(ys)).sort((a, b) => a.start.localeCompare(b.start))
    .map(t => ({ ...t, keys: t.flights.filter(f => !f.memory).map(flightKeyOf), sheetId: sheetOf(t)?.id }));
}
// The trips of a year made without a flight, once they have begun. They are in the album and in the printed book, not in the recap
function groundTrips(Y) {
  const ys = String(Y), today = todayISO();
  return journalTrips().filter(t => isGround(t) && (t.start.startsWith(ys) || t.end.startsWith(ys)) && t.start <= today)
    .sort((a, b) => a.start.localeCompare(b.start)).map(albumTrip);
}
// A trip of the tab as the album knows it, whatever its year. Null without dates, or without a dated flight or a sheet to tie the photos to
function albumTrip(t) {
  const common = { title: t.sheet?.title || tripTitle(t), countries: t.countries, sheetId: t.sheet?.id };
  if (isGround(t)) return { ...common, ground: true, start: t.start, end: t.end, flights: [], keys: [], sheet: t.sheet };
  const days = tripDates(t) || (t.sheet && [t.sheet.start, t.sheet.end]), keys = t.flights.length ? keysOf(t) : t.sheet?.keys || [];
  return days && keys.length ? { ...common, start: days[0], end: days[1], flights: t.flights, keys } : null;
}
// The trip of a button « + Photos », known by its key in the tab
function oneTrip(key) { const t = journalTrips().find(x => tripKey(x) === key); return t ? albumTrip(t) : null; }
// The items that belong to a trip of this logbook (added here, or sharing a flight with it). A trip without a flight is known by its sheet
function tripItems(t) {
  return album.items.filter(x => (x.trip.sheet ? x.trip.sheet === t.sheetId : (x.carnet === carnet && x.trip.start === t.start && x.trip.end === t.end) || x.trip.keys.some(k => t.keys.includes(k))))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}
const isPicked = x => x.pick?.[carnet] !== false;
const mediaCache = new Map();
async function mediaURL(x) {
  if (mediaCache.has(x.path)) return mediaCache.get(x.path);
  const r = await ghFetch(ghUrl(x.path) + refQuery(), {}, true);
  const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: x.kind === 'video' || x.kind === 'audio' ? (x.type || (x.kind === 'audio' ? 'audio/mpeg' : 'video/mp4')) : 'image/jpeg' }));
  mediaCache.set(x.path, url);
  return url;
}
// ── The large copy of a photo, for the printed book ──
// The album keeps a photo 1600 pixels wide: light for the tab, the recap and its video, but too little for a full page on paper.
// `print` is a second copy of the same photo, { path, w, h }, that only the book reads.
const PRINT_W = 2600, PRINT_DPI = 250;   // the width of the copy, and the dots per inch under which a photo is too small for its place (CEWE advises 300)
const bookURL = x => (x.print ? mediaURL({ ...x, path: x.print.path }).catch(() => mediaURL(x)) : mediaURL(x));
// Sends the large copy of a file. Null when the file is not larger than the `w` pixels already kept
async function sendPrint(file, w, title) {
  const dataUrl = await resizeImage(file, PRINT_W, 0.88), size = await imgSize(dataUrl), path = `photos/album/${uid()}-livre.jpg`;
  if (!(size.w > w)) return null;
  await queue(() => putFile(path, dataUrl.split(',')[1], `Photo pour le livre : ${title}`));
  return { path, ...size };
}
// What a photo looks like, in 32 × 32 grays. `alike`: 1 for the same photo, whatever its size, its light or its compression (0.999 measured);
// two different photos of the album of 2026 give 0.75 at most
async function photoSign(url) {
  const N = 32, B = 8, M = N * B, i = new Image(), c = document.createElement('canvas'), g = Array(N * N).fill(0);
  i.src = url; await i.decode(); c.width = c.height = M;
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, M, M);
  const d = x.getImageData(0, 0, M, M).data;
  for (let p = 0; p < M * M; p++) g[Math.floor(p / M / B) * N + Math.floor((p % M) / B)] += 0.3 * d[4 * p] + 0.59 * d[4 * p + 1] + 0.11 * d[4 * p + 2];
  const mean = g.reduce((a, b) => a + b) / g.length, s = Math.sqrt(g.reduce((a, b) => a + (b - mean) ** 2, 0)) || 1;
  return { r: i.width / i.height, g: g.map(v => (v - mean) / s) };
}
const alike = (a, b) => (Math.abs(a.r / b.r - 1) < 0.02 ? a.g.reduce((t, v, k) => t + v * b.g[k], 0) : 0);
// The photos too small for their place in the book, from its pages and its cover. Sizes in mm
function bookSmall(pages, cover) {
  const at = new Map(album.items.filter(x => x.kind === 'photo').map(x => [mediaCache.get(x.print?.path) || mediaCache.get(x.path) || x.path, x])), out = new Set();
  const see = (url, mm) => { const x = at.get(url), w = x && (x.print?.w || x.w); if (w && w / mm * 25.4 < PRINT_DPI) out.add(x); };
  pages.forEach(h => { for (const m of h.matchAll(/<img src="([^"]+)" alt="" style="[^"]*?width:([\d.]+)px/g)) see(m[1], m[2] * BOOK.mm / BOOK_ART.page); });
  cover.split('class="bk-spine"').forEach((h, front) => { const url = h.match(/class="bk-cover-img" src="([^"]+)"/)?.[1], x = at.get(url); if (x) see(url, Math.max(211, (front ? 158 : 230) * x.w / x.h)); });   // the photo fills the board
  return out;
}
// In the album, a note under these photos, and their trips at the top. The book is laid out for it, a moment after the last change
let smallTimer = null;
function showSmallPhotos(Y, trips) {
  clearTimeout(smallTimer);
  smallTimer = setTimeout(async () => {
    const el = $('al-small');
    try {
      const R = await recapFor(Y);
      if (!R.frozen) R.ways = recapWays(Y);
      const pages = await bookPages(R), small = bookSmall(pages, await bookCover(R, pages.length));
      if (!el?.isConnected) return;
      const list = trips.map(t => [t.title || 'Voyage', tripItems(t).filter(x => small.has(x)).length]).filter(([, n]) => n), total = list.reduce((s, [, n]) => s + n, 0);
      $('stat-popup-body').querySelectorAll('[data-al-small]').forEach(s => { s.hidden = ![...small].some(x => x.id === s.dataset.alSmall); });
      el.hidden = !total;
      el.innerHTML = total ? `🔍 <b>${plural(total, 'photo est petite', 'photos sont petites')} pour ton livre</b>, donc moins ${total > 1 ? 'nettes' : 'nette'} sur le papier : ${list.map(([title, n]) => `${esc(title)} (${n})`).join(' · ')}. Touche «\u00a0Originaux\u00a0» dans ${list.length > 1 ? 'ces voyages' : 'ce voyage'} et choisis les mêmes photos dans ton téléphone. Le site les reconnaît, et ne change ni leur place ni leurs coches.` : '';
    } catch (e) { /* without the note, the album works the same */ }
  }, 600);
}
// The songs of the recap, in the order they play: a list per logbook (before 31/12/2026, one song alone)
const songsOf = (who = carnet) => [album.music?.[who] || []].flat().filter(m => m?.path);
const minSec = s => { const n = Math.round(s); return `${Math.floor(n / 60)} min ${String(n % 60).padStart(2, '0')}`; };
let songsBusy = false;   // one change at a time
// `change` may run again, on the songs of another device: running it twice must give the same list
async function changeSongs(change, message) {
  const who = carnet, before = album.music;
  const apply = () => { album.music = { ...(album.music || {}), [who]: change(songsOf(who)) }; };
  songRedo = apply; apply();
  try { await saveAlbum(message); } catch (e) { album.music = before; throw e; } finally { songRedo = null; }
}
// A song file goes when no logbook uses it any more
function dropSong(path) {
  if (!Object.keys(album.music || {}).some(who => songsOf(who).some(m => m.path === path))) deletePhoto(path, 'Retrait d\'une chanson du récap');
}
const songLoads = new Map();   // one request per song, even when it is asked twice
function songURL(m) {
  if (!songLoads.has(m.path)) songLoads.set(m.path, mediaURL({ path: m.path, kind: 'audio', type: m.type }).catch(e => { songLoads.delete(m.path); throw e; }));
  return songLoads.get(m.path);
}
const songLength = url => new Promise(res => {
  const a = new Audio(); a.preload = 'metadata';
  a.onloadedmetadata = () => res(isFinite(a.duration) ? Math.round(a.duration * 10) / 10 : 0);
  a.onerror = () => res(null);   // this browser cannot read it
  setTimeout(() => res(0), 8000);   // length unknown
  a.src = url;
});
// Under the songs: how long they last, and how long the video of the recap is, to know if one more is needed
async function showSongTime(Y) {
  const el = $('al-song-time'), songs = songsOf();
  if (!el) return;
  try {
    const slides = recapSlides(await recapFor(Y)), film = slides.reduce((t, s, i) => t + filmDur(s, i, slides.length), 0);
    for (const m of songs) if (m.dur == null) m.dur = await songURL(m).then(songLength).catch(() => null);   // added before the lengths were kept
    if (!el.isConnected) return;
    songs.forEach((m, i) => { const d = $('al-song-' + i); if (d && m.dur) d.textContent = minSec(m.dur); });
    const total = songs.reduce((t, m) => t + (m.dur || 0), 0), all = songs.every(m => m.dur);
    el.textContent = `La vidéo du récap ${Y} dure environ ${minSec(film)}.`
      + (!songs.length || !all ? '' : ` ${songs.length > 1 ? `Tes ${songs.length} chansons durent` : 'Ta chanson dure'} ${minSec(total)}`
        + (total < film ? ` : il manque ${minSec(film - total)}, et la musique reprendra au début.` : ' : cela suffit.'));
  } catch (e) { /* without the lengths, the songs still play */ }
}
const fileToB64 = file => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(file); });
const videoMeta = file => new Promise(res => {
  const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
  v.onloadedmetadata = () => { res({ dur: Math.round(v.duration * 10) / 10, w: v.videoWidth, h: v.videoHeight }); URL.revokeObjectURL(v.src); };
  v.onerror = () => res({});
  v.src = URL.createObjectURL(file);
});
const imgSize = dataUrl => new Promise(res => { const i = new Image(); i.onload = () => res({ w: i.width, h: i.height }); i.onerror = () => res({}); i.src = dataUrl; });

// The album screen: the trips of the year, their photos and videos; add, keep in the recap or not, pick the backgrounds
// The album is open all year on the current year: photos can be added after each trip, while the recap of the year
// stays hidden until 1 December. The years of the album: those of the recaps, plus the current year once a trip has begun.
const albumTrips = Y => { const t = todayISO(); return [...yearTrips(Y), ...groundTrips(Y)].filter(x => x.start <= t).sort((a, b) => a.start.localeCompare(b.start)); };
function albumYears() {
  const y = +todayISO().slice(0, 4);
  const out = recapYears().filter(Y => flights.some(f => f.date.startsWith(String(Y))));
  if (!out.includes(y) && albumTrips(y).length) out.push(y);
  return out;
}
const albumYear = () => albumYears().slice(-1)[0] ?? lastRecapYear();
// `only`: the key of a trip in the tab, to open the album on its photos alone. Y is then the year it ends
const albumTitle = (Y, only) => (only ? `📷 Photos · ${oneTrip(only)?.title || ''}` : `📷 Photos et vidéos du récap ${Y}`);
async function openAlbum(Y = albumYear(), only = '') {
  showStatPopup(albumTitle(Y, only), '<p class="muted">Chargement de l\'album…</p>');
  $('stat-popup-modal').querySelector('.modal').classList.add('al-wide');
  try { await loadAlbum(); } catch (e) { $('stat-popup-body').innerHTML = `<p class="muted">L'album n'a pas pu être lu. ${esc(e.message || '')}</p>`; return; }
  renderAlbum(Y, only);
}
function renderAlbum(Y, only = '') {
  const body = $('stat-popup-body');
  if (!body) return;
  $('stat-popup-title').textContent = albumTitle(Y, only);
  const thisYear = +todayISO().slice(0, 4), early = Y === thisYear && !recapYears().includes(Y);
  const trips = only ? [oneTrip(only)].filter(Boolean) : albumTrips(Y), booked = Y >= RECAP_FROM;   // no recap and no book before
  const still = t => t.ground || !booked;   // photos only: a video is for the recap
  const years = albumYears();
  const songs = songsOf();
  const role = r => album.items.find(x => x.role?.[carnet] === r && trips.some(t => tripItems(t).includes(x)));
  body.innerHTML = `<div class="al">
    ${only ? '' : `${years.length > 1 ? `<div class="pills al-years" role="group" aria-label="Année de l'album">${years.map(y => `<button type="button" class="pill${y === Y ? ' on' : ''}" aria-pressed="${y === Y}" onclick="renderAlbum(${y})">${y}</button>`).join('')}</div>` : ''}
    ${early ? `<p class="al-early">🎁 Le récap ${Y} apparaîtra le 1er décembre. D'ici là, ajoute les photos de chaque voyage à ton retour : elles t'y attendront.</p>` : ''}
    <p class="muted al-intro">Ajoute des photos et de courtes vidéos (${MEDIA_MAX_MB} Mo au plus) à tes voyages de ${Y}. Elles vont dans le récap, voyage par voyage. ${otherCarnets().length ? 'Celles d\'un voyage fait ensemble vont aussi dans le récap des autres voyageurs du voyage.' : ''}${trips.some(t => t.ground) ? ' Celles d\'un voyage sans vol vont dans le livre et dans l\'onglet Voyages.' : ''} Choisis aussi le fond de l'écran d'ouverture et de l'écran de fin.${booked ? ' Dans le livre imprimé, la première photo d\'un voyage ouvre ce voyage, et une photo « En grand » a la plus grande place de sa page'+(otherCarnets().length ? ', dans les livres de tous les voyageurs' : '')+'.' : ''}</p>
    <p class="al-early" id="al-small" hidden></p>
    <div class="al-roles">🎬 Ouverture : <b>${role('intro') ? 'choisie' : 'aucune'}</b> · 🏁 Fin : <b>${role('outro') ? 'choisie' : 'aucune'}</b></div>
    <div class="al-music"><span>🎵 Musique du récap${songs.length ? '' : ' : <b>aucune</b>'}</span>
      <label class="btn btn-ghost btn-sm al-add">＋ Ajouter des chansons<input type="file" accept="audio/*" multiple hidden data-al-song-add></label>
      ${songs.length ? `<ol class="al-songs">${songs.map((m, i) => `<li><span class="al-song">${esc(m.name || 'Chanson')}</span><small id="al-song-${i}">${m.dur ? minSec(m.dur) : ''}</small>
        <span class="al-roles-btn"><button type="button" data-al-song-move="-1" data-path="${esc(m.path)}" title="Plus tôt" aria-label="Plus tôt"${i ? '' : ' disabled'}>▲</button><button type="button" data-al-song-move="1" data-path="${esc(m.path)}" title="Plus tard" aria-label="Plus tard"${i < songs.length - 1 ? '' : ' disabled'}>▼</button><button type="button" data-al-song-del="${esc(m.path)}" title="Retirer" aria-label="Retirer">🗑</button></span></li>`).join('')}</ol>` : ''}
      <small class="muted" id="al-song-time"></small>
      <small class="muted">MP3 ou M4A, 15 Mo au plus par chanson. Elles se suivent dans cet ordre, puis reprennent au début. La musique démarre au premier toucher.</small></div>`}
    ${trips.map((t, ti) => {
      const items = tripItems(t);
      return `<section class="al-trip">
        <div class="al-head"><div>${only ? '' : `<b>${esc(t.title || 'Voyage')}</b>`}<small>${esc(formatDate(t.start))} → ${esc(formatDate(t.end))} · ${t.countries.map(cc => countryFlag(cc)).join(' ')}${t.ground ? ` · ${TRIP_BY[t.sheet.by][1]}` : ''}</small></div>
          <span class="al-acts">${booked && items.some(x => x.kind === 'photo') ? `<label class="btn btn-ghost btn-sm al-add" title="Pour un livre plus net : choisis les photos d'origine, le site reconnaît chacune d'elles">🔍 Originaux<input type="file" accept="image/*" multiple hidden data-al-orig="${ti}"></label>` : ''}
          <label class="btn btn-ghost btn-sm al-add">＋ Ajouter<input type="file" accept="${still(t) ? 'image/*' : 'image/*,video/*'}" multiple hidden data-al-add="${ti}"></label></span></div>
        <div class="al-grid">${items.length ? items.map((x, k) => `<figure class="al-item${isPicked(x) ? '' : ' off'}" data-al-id="${esc(x.id)}">
            <div class="al-thumb" data-al-thumb="${esc(x.id)}">${x.kind === 'video' ? '🎞' : '🖼'}</div>
            <figcaption>
              ${booked ? `<label><input type="checkbox" data-al-pick="${esc(x.id)}" ${isPicked(x) ? 'checked' : ''}> Dans le ${t.ground ? 'livre' : 'récap'}</label>${x.kind === 'photo' ? `<label><input type="checkbox" data-al-big="${esc(x.id)}" ${x.big ? 'checked' : ''}> En grand dans le livre</label><small class="al-small" data-al-small="${esc(x.id)}" hidden>🔍 Petite pour le livre</small>` : ''}` : ''}
              <span class="al-roles-btn"><button type="button" data-al-move="-1" data-id="${esc(x.id)}" title="Plus tôt"${k ? '' : ' disabled'}>◀</button><button type="button" data-al-move="1" data-id="${esc(x.id)}" title="Plus tard"${k < items.length - 1 ? '' : ' disabled'}>▶</button>${x.kind === 'photo' && !booked ? '' : x.kind === 'photo' ? `<button type="button" class="${x.role?.[carnet] === 'intro' ? 'on' : ''}" data-al-role="intro" data-id="${esc(x.id)}" title="Fond de l'écran d'ouverture">🎬</button><button type="button" class="${x.role?.[carnet] === 'outro' ? 'on' : ''}" data-al-role="outro" data-id="${esc(x.id)}" title="Fond de l'écran de fin">🏁</button>` : `<small>${x.dur ? `${Math.round(x.dur)} s` : 'vidéo'}</small>`}${x.carnet === carnet ? `<button type="button" data-al-del="${esc(x.id)}" title="Retirer de l'album">🗑</button>` : ''}</span>
            </figcaption></figure>`).join('') : '<p class="muted al-empty">Pas encore de photo.</p>'}</div>
      </section>`;
    }).join('') || '<p class="muted">Pas de voyage cette année.</p>'}
    <p class="muted al-status" id="al-status"></p>
  </div>`;
  // thumbnails, loaded one by one
  body.querySelectorAll('[data-al-thumb]').forEach(async el => {
    const x = album.items.find(i => i.id === el.dataset.alThumb);
    try { const url = await mediaURL(x); if (!el.isConnected) return; el.innerHTML = x.kind === 'video' ? `<video src="${url}" muted playsinline preload="metadata"></video>` : `<img src="${url}" alt="">`; } catch (e) { el.textContent = '⚠'; }
  });
  const status = albumStatus;
  body.querySelectorAll('[data-al-add]').forEach(inp => {
    inp.onchange = async () => {
      const t = trips[+inp.dataset.alAdd], files = [...inp.files];
      for (let k = 0; k < files.length; k++) {
        const file = files[k];
        status(`Envoi ${k + 1} sur ${files.length}…`);
        try {
          const id = uid();
          let item;
          if (still(t) && !file.type.startsWith('image/')) { showToast(`« ${file.name} » : un voyage ${t.ground ? 'sans vol' : `d'avant ${RECAP_FROM}`} ne prend que des photos.`, true); continue; }
          if (file.type.startsWith('video/')) {
            if (file.size > MEDIA_MAX_MB * 1048576) { showToast(`« ${file.name} » fait plus de ${MEDIA_MAX_MB} Mo : raccourcis la vidéo.`, true); continue; }
            const meta = await videoMeta(file);
            const ext = /quicktime/.test(file.type) ? 'mov' : /webm/.test(file.type) ? 'webm' : 'mp4';
            const path = `videos/${id}.${ext}`;
            await queue(async () => putFile(path, await fileToB64(file), `Vidéo du récap : ${t.title}`));
            item = { id, path, kind: 'video', type: file.type || 'video/mp4', ...meta };
          } else {
            const dataUrl = await resizeImage(file, 1600, 0.82);
            const size = await imgSize(dataUrl);
            const path = `photos/album/${id}.jpg`;
            await queue(() => putFile(path, dataUrl.split(',')[1], `Photo du ${still(t) ? 'voyage' : 'récap'} : ${t.title}`));
            mediaCache.set(path, dataUrl);
            item = { id, path, kind: 'photo', ...size };
            if (booked) {
              try { const print = await sendPrint(file, size.w, t.title); if (print) item.print = print; }
              catch (e) { showToast(`« ${file.name} » est dans l'album, mais pas sa grande version pour le livre. ${e.message || ''}`, true); }
            }
          }
          album.items.push({ ...item, carnet, added: todayISO(), trip: { start: t.start, end: t.end, keys: t.keys, ...(t.ground ? { sheet: t.sheetId } : {}) }, pick: {}, role: {}, order: Date.now() });
          await saveAlbum(`Album : ${t.title}`);
        } catch (e) { showToast(`« ${file.name} » n'a pas pu être ajouté. ${e.message || ''}`, true); }
      }
      status('');
      renderAlbum(Y, only);
    };
  });
  // The originals of photos already in the album: each one is recognized, and only its large copy is added
  body.querySelectorAll('[data-al-orig]').forEach(inp => {
    inp.onchange = async () => {
      const t = trips[+inp.dataset.alOrig], files = [...inp.files], photos = tripItems(t).filter(x => x.kind === 'photo'), no = { unknown: [], same: [], unread: [], failed: [] };
      let done = 0;
      status('Lecture des photos du voyage…');
      const signs = await Promise.all(photos.map(x => mediaURL(x).then(photoSign).catch(() => null)));
      for (let k = 0; k < files.length; k++) {
        const file = files[k], url = URL.createObjectURL(file);
        status(`Original ${k + 1} sur ${files.length}…`);
        const sign = await photoSign(url).catch(() => null);
        URL.revokeObjectURL(url);
        if (!sign) { no.unread.push(file.name); continue; }
        const near = signs.map(s => (s ? alike(s, sign) : 0)), at = near.indexOf(Math.max(...near));
        if (!(near[at] > 0.98)) { no.unknown.push(file.name); continue; }
        try {
          const id = photos[at].id, now = () => album.items.find(i => i.id === id), print = await sendPrint(file, now().print?.w || now().w, t.title);
          if (!print) { no.same.push(file.name); continue; }
          const x = now(), old = x.print;
          x.print = print;
          try { await saveAlbum(`Album : photo d'origine, ${t.title}`); } catch (e) { x.print = old; throw e; }
          deletePhoto(old?.path, 'Photo pour le livre remplacée');
          done++;
        } catch (e) { no.failed.push(`${file.name}${e.message ? ` (${e.message})` : ''}`); }
      }
      renderAlbum(Y, only);
      const said = [no.unknown.length && `Pas dans ce voyage, ou recadrée : ${no.unknown.join(', ')}.`, no.same.length && `Pas plus grande que celle de l'album : ${no.same.join(', ')}.`,
        no.unread.length && `Illisible dans ce navigateur, essaie depuis ton téléphone : ${no.unread.join(', ')}.`, no.failed.length && `Non enregistrée : ${no.failed.join(', ')}.`].filter(Boolean).join(' ');
      albumStatus(`${done ? `✓ ${plural(done, 'photo d\'origine ajoutée', 'photos d\'origine ajoutées')}.` : 'Aucune photo d\'origine ajoutée.'} ${said}`);
      showToast(`${done ? `🔍 ${plural(done, 'photo d\'origine ajoutée', 'photos d\'origine ajoutées')} pour le livre.` : 'Aucune photo d\'origine ajoutée.'} ${said}`, !!said);
    };
  });
  if (booked && !early) showSmallPhotos(Y, trips);
  body.querySelectorAll('[data-al-move]').forEach(b => {
    b.onclick = () => {
      // The order inside a trip: swap with the neighbour, then number the trip's items again
      const t = trips.find(tr => tripItems(tr).some(i => i.id === b.dataset.id));
      const items = tripItems(t), k = items.findIndex(i => i.id === b.dataset.id), j = k + Number(b.dataset.alMove);
      if (j < 0 || j >= items.length) return;
      [items[k], items[j]] = [items[j], items[k]];
      items.forEach((i, n) => { i.order = n; });
      renderAlbum(Y, only);
      albumOrderChanged();
    };
  });
  if (!early && !only) showSongTime(Y);
  // One change of the songs at a time; the album is drawn again only if it is still open
  const songJob = async (label, job) => {
    if (songsBusy) { showToast('Un changement de musique est déjà en cours.'); return; }
    songsBusy = true; status(label);
    try { await job(); } catch (e) { showToast(`Musique non enregistrée. ${e.message || ''}`, true); }
    songsBusy = false; status('');
    if ($('al-status')) renderAlbum(Y, only);
  };
  const songAdd = body.querySelector('[data-al-song-add]');
  if (songAdd) songAdd.onchange = () => {
    const files = [...songAdd.files], ok = files.filter(f => f.size <= 15 * 1048576), big = files.filter(f => !ok.includes(f));
    if (big.length) showToast(`Plus de 15 Mo, non ajoutée : ${big.map(f => f.name).join(', ')}`, true);
    if (!ok.length) return;
    songJob('Envoi de la musique…', async () => {
      const added = [], who = CARNETS[carnet].label;
      let failed = null;
      for (const [i, file] of ok.entries()) {
        status(`Envoi de la chanson ${i + 1} sur ${ok.length}…`);
        try {
          const ext = (file.name.split('.').pop() || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp3', path = `music/${uid()}.${ext}`;
          const url = URL.createObjectURL(file), dur = await songLength(url); URL.revokeObjectURL(url);
          if (dur == null) throw new Error('ce navigateur ne sait pas la lire.');
          await queue(async () => putFile(path, await fileToB64(file), `Chanson du récap (${who})`));
          added.push({ path, name: file.name, type: file.type || 'audio/mpeg', dur });
        } catch (e) { failed = `« ${file.name} » n'a pas été ajoutée : ${e.message || ''}`; }
      }
      // The songs that did arrive are kept, even if another one did not
      if (added.length) {
        try { await changeSongs(list => [...list.filter(m => !added.some(x => x.path === m.path)), ...added], 'Album : chansons du récap'); }
        catch (e) { added.forEach(m => dropSong(m.path)); throw e; }
      }
      if (failed) showToast(failed, true);
    });
  };
  body.querySelectorAll('[data-al-song-move]').forEach(b => {
    b.onclick = () => {
      const order = songsOf().map(m => m.path), k = order.indexOf(b.dataset.path), j = k + Number(b.dataset.alSongMove);
      if (k < 0 || !order[j]) return;
      [order[k], order[j]] = [order[j], order[k]];
      const rank = m => (order.indexOf(m.path) + 1) || order.length + 1;   // a song added elsewhere meanwhile: last
      songJob('Ordre des chansons…', () => changeSongs(list => [...list].sort((x, y) => rank(x) - rank(y)), 'Album : ordre des chansons'));
    };
  });
  body.querySelectorAll('[data-al-song-del]').forEach(b => {
    b.onclick = () => {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sûr ?'; setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = '🗑'; } }, 3000); return; }
      songJob('Retrait de la chanson…', async () => {
        await changeSongs(list => list.filter(m => m.path !== b.dataset.alSongDel), 'Album : chanson retirée');
        dropSong(b.dataset.alSongDel);
      });
    };
  });
  body.querySelectorAll('[data-al-pick]').forEach(cb => {
    cb.onchange = async () => {
      const x = album.items.find(i => i.id === cb.dataset.alPick);
      x.pick = { ...(x.pick || {}), [carnet]: cb.checked };
      cb.closest('.al-item').classList.toggle('off', !cb.checked);
      if (!early && !only) showSongTime(Y);
      try { await saveAlbum('Album : sélection du récap'); } catch (e) { showToast(`Non enregistré. ${e.message || ''}`, true); }
    };
  });
  body.querySelectorAll('[data-al-big]').forEach(cb => {
    cb.onchange = async () => {
      const x = album.items.find(i => i.id === cb.dataset.alBig);
      if (cb.checked) x.big = true; else delete x.big;   // the same in the books of all the travelers
      try { await saveAlbum('Album : photos en grand dans le livre'); } catch (e) { showToast(`Non enregistré. ${e.message || ''}`, true); }
    };
  });
  body.querySelectorAll('[data-al-role]').forEach(b => {
    b.onclick = async () => {
      const r = b.dataset.alRole, x = album.items.find(i => i.id === b.dataset.id);
      const on = x.role?.[carnet] === r;
      album.items.forEach(i => { if (i.role?.[carnet] === r) i.role = { ...i.role, [carnet]: '' }; });
      if (!on) x.role = { ...(x.role || {}), [carnet]: r };
      try { await saveAlbum(`Album : fond ${r === 'intro' ? 'd\'ouverture' : 'de fin'}`); } catch (e) { showToast(`Non enregistré. ${e.message || ''}`, true); }
      renderAlbum(Y, only);
    };
  });
  body.querySelectorAll('[data-al-del]').forEach(b => {
    b.onclick = async () => {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sûr ?'; setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = '🗑'; } }, 3000); return; }
      const x = album.items.find(i => i.id === b.dataset.alDel);
      album.items = album.items.filter(i => i !== x);
      album.removed = [...(album.removed || []), x.id];
      try { await saveAlbum('Album : une photo retirée'); delete album.removed; deletePhoto(x.path, 'Retrait d\'une photo de l\'album'); deletePhoto(x.print?.path, 'Retrait d\'une photo du livre'); } catch (e) { showToast(`Non enregistré. ${e.message || ''}`, true); }
      renderAlbum(Y, only);
    };
  });
}

// ═══════════════════════════════════════
//  RÉCAP DE L'ANNÉE (like a music app's yearly story)
// ═══════════════════════════════════════
// A full-screen story: tap on the right to go on, on the left to go back, hold to pause. Static screens wait for a tap;
// animated screens play by themselves, then move on. Computed live from the logbook (prototype, 2026 only, no photos yet).
// The recap years: from 2026 (the first one), each year until the last one ended, plus the current year from 1 December
const RECAP_FROM = 2026;
function recapYears() {
  const t = todayISO(), y = +t.slice(0, 4), out = [];
  for (let Y = RECAP_FROM; Y < y || (Y === y && t.slice(5, 7) === '12'); Y++) out.push(Y);
  return out;
}
const lastRecapYear = () => recapYears().slice(-1)[0];

function recapData(Y) {
  const P = progression();
  const ys = String(Y);
  const yf = flights.filter(f => f.date.startsWith(ys)).sort((a, b) => (a.date + (a.departureTime || a.schedDep || '')).localeCompare(b.date + (b.departureTime || b.schedDep || '')));
  if (!yf.length) return { Y, n: 0 };
  const km = yf.reduce((s, f) => s + (f.distKm || 0), 0);
  const mins = yf.reduce((s, f) => s + durMinutes(f), 0);
  const homeAt = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
  const home = homeAt(`${ys}-06-15`);
  const count = (list, key) => { const m = {}; list.forEach(x => { const k = key(x); if (k) m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  // Destinations: the arrival city, home excluded
  // A connection (the next flight leaves soon from there) is not a destination
  const dests = count(yf.filter((f, i) => !isConnection(f, yf[i + 1])), f => (city(f.to) !== homeAt(f.date) ? city(f.to) : null));
  const destCode = c => yf.find(f => city(f.to) === c)?.to;
  // What came first this year, over the whole logbook in time order
  const visited = new Set(countryInfo().visited.map(r => r.cc));
  const firstC = {}, firstA = {}, firstL = {}, firstT = {};
  P.ordered.forEach(f => {
    const y = String(f.date || f.year || '').slice(0, 4);
    [f.from, f.to].forEach(c => { if (!(c in firstA)) firstA[c] = y; const cc = AIRPORTS[c]?.country; if (cc && visited.has(cc) && !(cc in firstC)) firstC[cc] = y; });
    if (f.airline && !(f.airline in firstL)) firstL[f.airline] = y;
    if (f.aircraftType && !(f.aircraftType in firstT)) firstT[f.aircraftType] = y;
  });
  const newOf = m => Object.keys(m).filter(k => m[k] === ys);
  const countries = [...new Set(yf.flatMap(f => [f.from, f.to]).map(c => AIRPORTS[c]?.country).filter(cc => cc && visited.has(cc)))];
  const longest = yf.reduce((a, b) => ((b.distKm || 0) > (a.distKm || 0) ? b : a));
  const night = yf.filter(f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; });
  const people = count(yf.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && !/^seule?$/i.test(p))), p => p);
  // Trips of the year, as the Journal shows them
  const trips = [...buildTrips().filter(t => t.start.startsWith(ys) || t.end.startsWith(ys)).map(t => ({ title: tripTitle(t), start: t.start, end: t.end, n: t.flights.length, km: t.km, countries: t.countries })),
    ...memoryJournalTrips().filter(t => t.allDated && (t.dStart.startsWith(ys))).map(t => ({ title: tripTitle(t), start: t.dStart, end: t.dEnd, n: t.flights.length, km: t.km, countries: t.countries }))]
    .sort((a, b) => a.start.localeCompare(b.start));
  // Achievements of the year: the ones whose flight is in this year (levels included)
  const earned = [];
  P.badges.forEach((list, key) => { const f = flights.find(x => x.id === key); if (f && f.date.startsWith(ys)) list.forEach(b => earned.push({ ...b, f })); });
  earned.sort((a, b) => a.f.date.localeCompare(b.f.date));
  // Boxes ticked this year in the collections and series (aircraft ranges, months, days), when they are not achievements themselves
  const DAY_FULL = { lun: 'lundi', mar: 'mardi', mer: 'mercredi', jeu: 'jeudi', ven: 'vendredi', sam: 'samedi', dim: 'dimanche' };
  const full = (T, l) => (T.name === 'Douze mois' ? MONTHS[MONTHS_SHORT.indexOf(l)] : T.name === 'Sept jours' ? DAY_FULL[l] : '') || l;
  const ticks = P.tracks.map(T => ({ icon: T.icon, name: T.name, labels: T.tiers.filter(x => x.done && !x.t && (x.f?.date || '').startsWith(ys)).map(x => full(T, x.label)) })).filter(t => t.labels.length);
  // The counters of the logbook at the end of the year (without the flights of the next year: a recap is frozen in January)
  const later = P.ordered.filter(f => String(f.date || f.year || '').slice(0, 4) > ys);
  const old = new Set(routes.flatMap(r => [r.from, r.to]));
  const total = {
    flights: P.value.flights - later.length, km: P.value.km - Math.round(later.reduce((s, f) => s + (f.distKm || 0), 0)),
    airports: P.value.airports - Object.keys(firstA).filter(c => firstA[c] > ys && !old.has(c)).length,
    countries: P.value.countries - Object.keys(firstC).filter(cc => firstC[cc] > ys && ![...old].some(c => AIRPORTS[c]?.country === cc)).length
  };
  // The traveller of the year
  const pairs = count(yf, f => [city(f.from), city(f.to)].sort().join(' ↔ '));
  const longHaul = yf.filter(f => (f.distKm || 0) >= LONG_HAUL_KM).length;
  const nNewC = newOf(firstC).length;
  // The recap speaks to the traveler: the names agree with the traveler's gender (config.json)
  const g = (m, f) => (CARNETS[carnet]?.fem ? f : m);
  const profile = pairs[0] && pairs[0][1] / yf.length >= 0.4 ? { name: g('Navetteur', 'Navetteuse'), line: `${pairs[0][0]} : ${plural(pairs[0][1], 'vol', 'vols')} sur ${yf.length}. Tu connais le chemin par cœur.` }
    : longHaul >= 2 && nNewC >= 2 ? { name: g('Explorateur au long cours', 'Exploratrice au long cours'), line: `${plural(longHaul, 'long-courrier', 'long-courriers')} et ${plural(nNewC, 'nouveau pays', 'nouveaux pays')}.` }
    : nNewC >= 3 ? { name: g('Explorateur', 'Exploratrice'), line: `${plural(nNewC, 'nouveau pays', 'nouveaux pays')} cette année.` }
    : countries.length >= 6 ? { name: g('Globe-trotter', 'Globe-trotteuse'), line: `${countries.length} pays touchés en une année.` }
    : { name: g('Voyageur fidèle', 'Voyageuse fidèle'), line: `${plural(yf.length, 'vol', 'vols')}, et toujours l'envie de repartir.` };
  return {
    Y, n: yf.length, flights: yf, km, mins, home, dests, destCode, countries,
    newCountries: newOf(firstC), newAirports: newOf(firstA).filter(c => AIRPORTS[c]), newAirlines: newOf(firstL), newTypes: newOf(firstT),
    airlines: count(yf, f => f.airline), types: count(yf, f => f.aircraftType), longest, night, people, trips, earned, ticks, total, profile,
    rank: P.ultimate ? 5 : P.rankIdx, rankName: RANK_NAMES()[P.ultimate ? 5 : P.rankIdx], who: CARNETS[carnet].label,
    // From the album: the chosen photos and videos of each trip, and the background photos of the first and last screens
    ...recapAlbumPart(Y),
    ways: recapWays(Y),
    compare: recapCompare(Y, yf.length, km, countries.length, visited),
    records: recapRecords(ys, yf, P),
    next: recapNext(+Y, P)
  };
}
// What may come next year, at the pace of the last five years: the levels of the families, the next rank,
// and the milestones that have a pace (flights, distance, airports). The mystery achievements never show.
function recapNext(Y, P) {
  const O = rankOutlook(P), end = Y + 2, out = [];
  const when = eta => { const y = Math.floor(eta), f = eta - y; return y < Y + 1 ? `d'ici fin ${Y}` : `${f < 0.34 ? 'début' : f < 0.67 ? 'mi-' : 'fin'}${f >= 0.34 && f < 0.67 ? '' : ' '}${y}`; };
  const seen = new Set();
  O.future.forEach(x => {
    if (x.eta == null || x.eta >= end || x.eta < O.now) return;
    seen.add(`${x.F.k}|${x.s}`);
    out.push({ eta: x.eta, icon: MEDALS[x.i].icon, title: `${x.F.name} : ${MEDALS[x.i].name}`, sub: `${x.F.fmt(x.s)} · ${stepInWords(x)}`, when: when(x.eta) });
  });
  const nextRank = O.ranks.find(r => !r.reached);
  if (nextRank?.eta != null && nextRank.eta < end) out.push({ eta: nextRank.eta + 0.001, icon: '🏅', title: `Rang ${RANK_NAMES()[nextRank.r]}`, sub: `${plural(nextRank.need, 'niveau', 'niveaux')} de plus`, when: when(nextRank.eta) });
  P.tracks.forEach(T => {
    if (!T.pace) return;
    const x = T.tiers.find(t => !t.done && t.n != null);
    if (!x) return;
    const have = T.pace === 'km' ? P.value.km : T.pace === 'flights' ? P.value.flights : P.value.airports;
    const rate = O.measured[T.pace], left = x.n - have;
    if (!(rate > 0) || left <= 0) return;
    const eta = O.now + left / rate;
    const famK = { km: 'km', flights: 'flights', airports: 'airports' }[T.pace];
    if (eta >= end || seen.has(`${famK}|${x.n}`)) return;
    out.push({ eta, icon: T.icon, title: `${T.name} : ${x.label}`, sub: `encore ${T.pace === 'km' ? `${fmtInt(left)} km` : T.pace === 'flights' ? plural(left, 'vol', 'vols') : plural(left, 'aéroport', 'aéroports')}`, when: when(eta) });
  });
  // Within reach, without a pace: one or two more (flights, airports, airlines, capitals...), or the one month still missing
  const MONTH_FULL = { janv: 'janvier', 'févr': 'février', mars: 'mars', avr: 'avril', mai: 'mai', juin: 'juin', juil: 'juillet', 'août': 'août', sept: 'septembre', oct: 'octobre', nov: 'novembre', 'déc': 'décembre' };
  const near = [];
  const today = todayISO(), h = [...homes].reverse().find(x => x.from <= today) || homes[0];
  const homeCity = h ? city(h.airport) : city(homeAirport());
  P.tracks.forEach(T => {
    const x = T.tiers.find(t => !t.done);
    if (!x) return;
    if (T.group === 'Navettes' && !T.name.split(' ↔ ').includes(homeCity)) return;   // a shuttle counts only from home
    const dated = out.some(o => o.title === `${T.name} : ${x.label}`) || (T.pace && seen.has(`${T.pace}|${x.n}`));
    if (dated) return;
    const m = String(x.sub || '').match(/^encore ([\d,]+)(?: ([a-zéè]+))?$/);
    const left = m ? Number(m[1].replace(/,/g, '')) : null;
    const unit = T.group === 'Navettes' || T.name === 'Nombre de vols' ? ['vol', 'vols'] : T.name === 'Vols de nuit' ? ['vol de nuit', 'vols de nuit']
      : T.name === 'Compagnies nationales' ? ['pays', 'pays'] : T.group === 'Compagnies' ? ['compagnie', 'compagnies'] : T.name === 'Capitales' ? ['capitale', 'capitales']
      : T.name === 'Constructeurs' ? ['constructeur', 'constructeurs'] : T.name === 'Mon aéroport' ? ['passage', 'passages'] : T.name === 'Aéroports' ? ['aéroport', 'aéroports'] : null;
    if (m && left <= 2 && !/^(km|m)$/.test(m[2] || '')) near.push({ left, icon: T.icon, title: `${T.name} : ${x.label}`, sub: unit ? `encore ${plural(left, unit[0], unit[1])}` : x.sub, when: 'à portée' });
    else if (T.name === 'Douze mois' && T.tiers.filter(t => !t.done).length === 1) near.push({ left: 1, icon: T.icon, title: 'Douze mois', sub: `il ne manque que ${MONTH_FULL[x.label] || x.label}`, when: 'à portée' });
  });
  near.sort((a, b) => a.left - b.left);
  return [...out.sort((a, b) => a.eta - b.eta), ...near].slice(0, 5);
}
// The year against the other years. Totals per year as in Statistics: dated flights, and flights of the history
// whose year is remembered; the recap's own year keeps the recap's figures
function recapCompare(Y, n, km, nCountries, visited) {
  const by = {};
  const add = (y, k, d) => { const o = by[y] = by[y] || { n: 0, km: 0 }; o.n += k; o.km += d; };
  flights.forEach(f => add(+f.date.slice(0, 4), 1, f.distKm || 0));
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) add(+k.year, k.n, k.n * r.distKm); }));
  by[Y] = { n, km };
  const years = Object.keys(by).map(Number).filter(y => y <= Y && by[y].n > 0).sort((a, b) => a - b);
  if (years.length < 2) return null;
  const cOf = y => new Set(flights.filter(f => f.date.startsWith(String(y))).flatMap(f => [f.from, f.to]).map(c => AIRPORTS[c]?.country).filter(cc => cc && visited.has(cc))).size;
  const prev = by[Y - 1] || { n: 0, km: 0 };
  const rank = years.slice().sort((a, b) => by[b].km - by[a].km).indexOf(Y) + 1;
  const bars = [];
  for (let y = years[0]; y <= Y; y++) bars.push({ y, km: by[y]?.km || 0 });
  return { bars, rank, count: years.length, lastBigger: years.filter(y => y < Y && by[y].km > km).pop(), prev: { y: Y - 1, n: prev.n, km: prev.km, countries: cOf(Y - 1) }, now: { n, km, countries: nCountries } };
}
// Records beaten this year, against everything before it (dated flights, remembered flights, the undated history)
function recapRecords(ys, yf, P) {
  const before = [...P.ordered.filter(f => { const y = String(f.date || f.year || '').slice(0, 4); return y && y < ys; }), ...routes];
  if (!before.length) return [];
  const el = c => AIRPORTS[c]?.elev, lat = c => AIRPORTS[c]?.lat;
  const dist = f => f.distKm || getDistance(f.from, f.to);
  const best = (list, val, cmp) => list.reduce((b, f) => { const v = val(f); return Number.isFinite(v) && (b == null || cmp(v, b.v)) ? { v, f } : b; }, null);
  const pick = (f, pickFn) => [f.from, f.to].filter(c => AIRPORTS[c]).reduce((a, c) => (a == null || pickFn(c, a) ? c : a), null);
  const out = [];
  // a record counts when it beats the old one by a real margin (not 0.1° further north)
  const test = (icon, title, val, higher, show, margin) => {
    const cmp = higher ? (a, b) => a > b : (a, b) => a < b;
    const now = best(yf, val, cmp), was = best(before, val, cmp);
    if (now && was && Math.abs(now.v - was.v) >= margin && cmp(now.v, was.v)) out.push({ icon, title, ...show(now, was) });
  };
  test('📏', 'Ton plus long vol', dist, true, (a, b) => ({ what: `${city(a.f.from)} → ${city(a.f.to)}`, value: `${fmtInt(a.v)} km`, old: `${city(b.f.from)} → ${city(b.f.to)}, ${fmtInt(b.v)} km` }), 50);
  const north = f => Math.max(...[f.from, f.to].map(lat).filter(Number.isFinite)), south = f => Math.min(...[f.from, f.to].map(lat).filter(Number.isFinite));
  const deg = v => `${Math.abs(v).toFixed(1)}° ${v < 0 ? 'S' : 'N'}`;
  test('⬆️', 'Le plus au nord', north, true, (a, b) => ({ what: city(pick(a.f, (c, x) => lat(c) > lat(x))), value: deg(a.v), old: `${city(pick(b.f, (c, x) => lat(c) > lat(x)))}, ${deg(b.v)}` }), 0.5);
  test('⬇️', 'Le plus au sud', south, false, (a, b) => ({ what: city(pick(a.f, (c, x) => lat(c) < lat(x))), value: deg(a.v), old: `${city(pick(b.f, (c, x) => lat(c) < lat(x)))}, ${deg(b.v)}` }), 0.5);
  const high = f => Math.max(...[f.from, f.to].map(el).filter(Number.isFinite)), low = f => Math.min(...[f.from, f.to].map(el).filter(Number.isFinite));
  test('🏔', "L'aéroport le plus haut", high, true, (a, b) => ({ what: city(pick(a.f, (c, x) => (el(c) ?? -1e9) > (el(x) ?? -1e9))), value: `${fmtInt(a.v)} m`, old: `${city(pick(b.f, (c, x) => (el(c) ?? -1e9) > (el(x) ?? -1e9)))}, ${fmtInt(b.v)} m` }), 50);
  test('🏖', "L'aéroport le plus bas", low, false, (a, b) => ({ what: city(pick(a.f, (c, x) => (el(c) ?? 1e9) < (el(x) ?? 1e9))), value: `${fmtInt(a.v)} m`, old: `${city(pick(b.f, (c, x) => (el(c) ?? 1e9) < (el(x) ?? 1e9)))}, ${fmtInt(b.v)} m` }), 50);
  return out;
}

// The map of the year: the world cropped to the year's flights, each flight drawn in turn (CSS, so a pause stops it)
function recapMapSVG(R, stepS, ratio = 0.8) {
  const X = lon => (lon - MINI.x0) * MINI.k, Yp = lat => (MINI.y0 - lat) * MINI.k;
  const codes = [...new Set(R.flights.flatMap(f => [f.from, f.to]))].filter(c => AIRPORTS[c]);
  const xs = codes.map(c => X(AIRPORTS[c].lon)), ys = codes.map(c => Yp(AIRPORTS[c].lat));
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = Math.max(24, (x1 - x0) * 0.12, (y1 - y0) * 0.12);
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  // a portrait screen: make the box at least as tall as 0.8 × its width. The book asks for a wide box (a smaller ratio): it is then never taller
  if (ratio < 0.8 && (y1 - y0) / ratio > x1 - x0) { const c = (x0 + x1) / 2, half = (y1 - y0) / ratio / 2; x0 = c - half; x1 = c + half; }
  const w = x1 - x0, h = Math.max(y1 - y0, w * ratio), cy = (y0 + y1) / 2;
  const vb = `${x0.toFixed(1)} ${(cy - h / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`;
  const arcs = R.flights.map((f, i) => {
    const a = AIRPORTS[f.from], b = AIRPORTS[f.to];
    if (!a || !b) return '';
    const pts = f.from === f.to ? [[a.lat, a.lon], [a.lat + 0.3, a.lon + 0.3], [a.lat, a.lon]] : greatCirclePoints(a.lat, a.lon, b.lat, b.lon, 40);
    let d = '', prev = null;
    pts.forEach(([la, lo]) => { if (prev != null && Math.abs(lo - prev) > 180) lo += lo < prev ? 360 : -360; d += (d ? 'L' : 'M') + X(lo).toFixed(1) + ' ' + Yp(la).toFixed(1); prev = lo; });
    return `<path class="rc-arc" pathLength="1" d="${d}" style="animation-delay:${(0.6 + i * stepS).toFixed(2)}s"/>`;
  }).join('');
  const dots = codes.map((c, i) => `<circle class="rc-dot" cx="${X(AIRPORTS[c].lon).toFixed(1)}" cy="${Yp(AIRPORTS[c].lat).toFixed(1)}" r="${(w / 160).toFixed(2)}"/>`).join('');
  // The names, once the flights are drawn: the countries of the year (in capitals, faint), then the cities next to their dot
  const top = cy - h / 2, fs = w / 34, late = (0.8 + R.flights.length * stepS).toFixed(2);
  const inBox = (x, y, half) => [Math.min(x0 + w - half - fs * 0.3, Math.max(x0 + half + fs * 0.3, x)), Math.min(top + h - fs, Math.max(top + fs * 1.2, y))];
  const countryLabel = cc => {
    const ctr = countryCenter(cc);
    if (!ctr) return '';
    const name = countryName(cc).toUpperCase(), half = name.length * fs * 0.36, hh = fs * 0.8;
    // the middle of the country, or a little above or below it, where no city name is
    let pos = null;
    for (const dy of [0, -1.4, 1.4, -2.8, 2.8]) {
      const [x, y] = inBox(X(ctr[0]), Yp(ctr[1]) + dy * fs, half);
      const box = [x - half, y - hh, x + half, y + fs * 0.2];
      if (!placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) { pos = [x, y]; placed.push(box); break; }
    }
    if (!pos) return '';
    const [x, y] = pos;
    return `<text class="rc-lbl rc-lbl-cc" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="${(fs * 0.78).toFixed(2)}" letter-spacing="${(fs * 0.12).toFixed(2)}" fill="#ffffff" fill-opacity="0.38" font-family="Inter, system-ui, sans-serif" font-weight="700" style="animation-delay:${late}s">${esc(name)}</text>`;
  };
  // one name per city (two airports of the same city share it), on the side with more room
  const cities = new Map();
  codes.forEach(c => { const a = AIRPORTS[c], k = a.city; if (!cities.has(k)) cities.set(k, []); cities.get(k).push([X(a.lon), Yp(a.lat)]); });
  const placed = codes.map(c => { const x = X(AIRPORTS[c].lon), y = Yp(AIRPORTS[c].lat), r = w / 120; return [x - r, y - r, x + r, y + r]; });
  const labels = [...cities].sort((a, b) => a[1][0][1] - b[1][0][1]).map(([city, pts]) => {
    const px = pts.reduce((t, p) => t + p[0], 0) / pts.length, py = pts.reduce((t, p) => t + p[1], 0) / pts.length;
    const tw = city.length * fs * 0.56, gap = w / 90;
    const tries = [px > x0 + w * 0.62 ? 'l' : 'r', px > x0 + w * 0.62 ? 'r' : 'l'].flatMap(side => [[side, 0], [side, -fs * 0.9], [side, fs * 0.9]]);
    let best = null;
    for (const [side, dy] of tries) {
      const lx = side === 'r' ? px + gap : px - gap - tw, ly = py + fs * 0.35 + dy;
      const box = [lx, ly - fs * 0.85, lx + tw, ly + fs * 0.2];
      const out = box[0] < x0 || box[2] > x0 + w || box[1] < top || box[3] > top + h;
      const hit = placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]));
      if (!out && !hit) { best = [side, ly, box]; break; }
      if (!best && !out) best = [side, ly, box];
    }
    if (!best) best = ['r', py + fs * 0.35, [px, py, px, py]];
    placed.push(best[2]);
    const [side, ly] = best;
    return `<text class="rc-lbl" x="${(side === 'r' ? px + gap : px - gap).toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${side === 'r' ? 'start' : 'end'}" font-size="${fs.toFixed(2)}" fill="#ffffff" font-family="Inter, system-ui, sans-serif" font-weight="600" stroke="#101a33" stroke-width="${(fs * 0.22).toFixed(2)}" stroke-linejoin="round" paint-order="stroke" style="animation-delay:${late}s">${esc(city)}</text>`;
  }).join('');
  return `<svg class="rc-map" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    ${miniWorldPaths().map(p => `<path class="rc-land" d="${p.d}"/>`).join('')}${R.countries.map(countryLabel).join('')}${arcs}${dots}${labels}</svg>`;
}
// The middle of a country (its largest piece of land), in degrees [lon, lat]
const countryCenters = {};
function countryCenter(cc) {
  if (cc in countryCenters) return countryCenters[cc];
  const c = typeof WORLD !== 'undefined' && WORLD.countries.find(k => k.c === cc);
  let best = null, bestA = 0;
  (c?.r || []).forEach(r => {
    let x = 0, y = 0;
    const pts = [];
    for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; pts.push([x / 100, y / 100]); }
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length], f = x1 * y2 - x2 * y1;
      a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
    }
    if (Math.abs(a) > bestA && a) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
  });
  return (countryCenters[cc] = best);
}

// The screens. kind: 'static' (waits for a tap) or 'anim' (plays for dur seconds, then goes on)
function recapSlides(R) {
  const S = [];
  const flagList = ccs => ccs.map(cc => `<span class="rc-flag" title="${esc(countryName(cc))}">${countryFlag(cc)}</span>`).join('');
  const earth = R.km / 40075;
  S.push({ kind: 'static', bg: 'rc-bg-1', bgItem: R.bgIntro, html: `
    <div class="rc-emb">${rankEmblemSVG(R.rank)}</div>
    <div class="rc-kicker">${esc(R.who)} · ${esc(R.rankName)}</div>
    <div class="rc-year">${R.Y}</div>
    <h1 class="rc-h">Ton année en vol</h1>
    <p class="rc-p rc-tapstart">Touche pour commencer</p>
    <div class="rc-film-row"><button type="button" class="rc-share rc-film-btn" data-rc-film>🎬 Mode film</button>
    ${RECAP_CAN_MAKE ? '<button type="button" class="rc-share rc-film-btn" data-rc-make>🎞 Créer la vidéo</button>' : ''}
    <button type="button" class="rc-share rc-film-btn" data-rc-book>📖 Créer le livre</button></div>
    <p class="rc-film-note">${RECAP_CAN_MAKE ? 'Créer la vidéo : le site fabrique un fichier MP4 avec la musique, à garder ou à partager. ' : ''}Créer le livre : deux PDF, les pages et la couverture, à faire imprimer en 21 × 21 cm (CEWE Kvadratisk). Mode film : tout défile seul, pour regarder ou enregistrer l\'écran.</p>` });
  S.push({ kind: 'anim', dur: 7, bg: 'rc-bg-2', html: `
    <div class="rc-kicker">Cette année, tu as pris</div>
    <div class="rc-big"><span data-count="${R.n}">0</span></div><div class="rc-unit">vols</div>
    <div class="rc-row rc-late1"><b data-count="${Math.round(R.km)}" data-fmt="1">0</b> km</div>
    <div class="rc-row rc-late2"><b data-count="${Math.round(R.mins / 60)}">0</b> heures dans les airs</div>
    <p class="rc-p rc-late3">soit ${earth >= 1 ? `${earth.toFixed(1)} fois le` : `${Math.round(earth * 100)} % du`} tour de la Terre</p>` });
  if (R.compare) {
    const C = R.compare, max = Math.max(...C.bars.map(b => b.km)) || 1, nb = C.bars.length, bw = 300 / nb;
    const bars = C.bars.map((b, i) => {
      const h = Math.max(1.5, b.km / max * 108), on = b.y === R.Y;
      return `<rect class="rc-bar" x="${(10 + i * bw + bw * 0.14).toFixed(1)}" y="${(118 - h).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(2, bw * 0.2).toFixed(1)}" fill="${on ? '#ffd27a' : 'rgba(255,255,255,.32)'}" style="animation-delay:${(0.2 + i * Math.min(0.08, 1.6 / nb)).toFixed(2)}s"/>`;
    }).join('');
    const sign = (d, u = '') => d > 0 ? `+${fmtInt(d)}${u}` : d < 0 ? `−${fmtInt(-d)}${u}` : 'autant';
    const cell = (now, label, prev, delta) => `<div><b>${now}</b><span>${label}</span>${delta ? `<i class="${delta.startsWith('+') ? 'up' : delta.startsWith('−') ? 'down' : ''}">${delta}</i>` : ''}<small>en ${C.prev.y} : ${prev}</small></div>`;
    const pct = C.prev.km ? Math.round((C.now.km - C.prev.km) / C.prev.km * 100) : null;
    const line = C.rank === 1 ? 'Ta plus grosse année en kilomètres.'
      : C.lastBigger && C.lastBigger < R.Y - 1 ? `Ta plus grosse année depuis ${C.lastBigger}.`
      : `Ta ${C.rank}e année en kilomètres, sur ${C.count} années de vol.`;
    S.push({ kind: 'anim', dur: 7, bg: 'rc-bg-4', html: `
      <div class="rc-kicker">Ton année face aux autres</div>
      <svg class="rc-years" viewBox="0 0 320 136" aria-hidden="true">${bars}
        <text x="10" y="132" font-size="9" fill="rgba(255,255,255,.7)" font-family="Inter, sans-serif">${C.bars[0].y}</text>
        <text x="310" y="132" font-size="9" fill="#ffd27a" font-weight="700" text-anchor="end" font-family="Inter, sans-serif">${R.Y}</text></svg>
      <p class="rc-p rc-late1"><b>${esc(line)}</b>${C.prev.n && C.now.km < C.prev.km && C.now.n < C.prev.n ? ` Une année plus calme que ${C.prev.y}.` : ''}</p>
      ${C.prev.n ? `<div class="rc-cmp rc-late2">
        ${cell(R.n, 'vols', C.prev.n, sign(C.now.n - C.prev.n))}
        ${cell(fmtInt(C.now.km), 'km', fmtInt(C.prev.km), pct == null ? '' : sign(pct, ' %'))}
        ${cell(C.now.countries, 'pays', C.prev.countries, sign(C.now.countries - C.prev.countries))}
      </div>` : ''}` });
  }
  const step = Math.min(0.7, 5 / R.n);
  S.push({ kind: 'anim', dur: Math.min(14, 2.2 + R.n * step + 3), bg: 'rc-bg-3', html: `
    <div class="rc-kicker">Ton année, vol après vol</div>
    ${recapMapSVG(R, step)}
    <p class="rc-p">${plural(R.countries.length, 'pays', 'pays')} · ${plural(new Set(R.flights.flatMap(f => [f.from, f.to])).size, 'aéroport', 'aéroports')}</p>` });
  if (R.dests.length) {
    const [c, n] = R.dests[0], code = R.destCode(c);
    S.push({ kind: 'static', bg: 'rc-bg-4', html: `
      <div class="rc-kicker">Ta destination de l'année</div>
      <div class="rc-flagbig">${countryFlag(AIRPORTS[code]?.country)}</div>
      <h1 class="rc-h rc-hbig">${esc(c)}</h1>
      <p class="rc-p">${plural(n, 'arrivée', 'arrivées')} cette année${R.dests[1]?.[1] >= 2 ? `. Juste derrière : ${esc(R.dests[1][0])}` : ''}.</p>` });
  }
  S.push({ kind: 'static', bg: 'rc-bg-5', html: `
    <div class="rc-kicker">Tes favoris</div>
    <ol class="rc-top">
      ${R.airlines[0] ? `<li><small>Compagnie</small><b>${esc(R.airlines[0][0])}</b><span>${plural(R.airlines[0][1], 'vol', 'vols')}</span></li>` : ''}
      ${R.types[0] ? `<li><small>Avion</small><b>${esc(R.types[0][0])}</b><span>${plural(R.types[0][1], 'vol', 'vols')}</span></li>` : ''}
      ${R.people[0] ? `<li><small>Compagnon de route</small><b>${esc(R.people[0][0])}</b><span>${plural(R.people[0][1], 'vol', 'vols')} ensemble</span></li>` : ''}
    </ol>` });
  if (R.newCountries.length || R.newAirports.length || R.newAirlines.length) {
    S.push({ kind: 'anim', dur: 6, bg: 'rc-bg-6', html: `
      <div class="rc-kicker">Pour la première fois</div>
      ${R.newCountries.length ? `<div class="rc-pop" style="animation-delay:.3s"><b>${plural(R.newCountries.length, 'nouveau pays', 'nouveaux pays')}</b><div class="rc-flags">${flagList(R.newCountries)}</div><small>${R.newCountries.map(cc => esc(countryName(cc))).join(', ')}</small></div>` : ''}
      ${R.newAirports.length ? `<div class="rc-pop" style="animation-delay:1.3s"><b>${plural(R.newAirports.length, 'nouvel aéroport', 'nouveaux aéroports')}</b><small>${R.newAirports.map(c => `${esc(c)} ${esc(city(c))}`).join(' · ')}</small></div>` : ''}
      ${R.newAirlines.length ? `<div class="rc-pop" style="animation-delay:2.3s"><b>${plural(R.newAirlines.length, 'nouvelle compagnie', 'nouvelles compagnies')}</b><small>${R.newAirlines.map(esc).join(' · ')}</small></div>` : ''}
      ${R.newTypes.length ? `<div class="rc-pop" style="animation-delay:3.3s"><b>${plural(R.newTypes.length, 'nouvel avion', 'nouveaux avions')}</b><small>${R.newTypes.map(esc).join(' · ')}</small></div>` : ''}` });
  }
  const L = R.longest;
  S.push({ kind: 'static', bg: 'rc-bg-7', html: `
    <div class="rc-kicker">Ton plus long vol</div>
    <div class="rc-route"><b>${esc(L.from)}</b><i>✈</i><b>${esc(L.to)}</b></div>
    <p class="rc-p">${esc(city(L.from))} → ${esc(city(L.to))}, le ${esc(formatDate(L.date))}</p>
    <div class="rc-big rc-big2">${fmtInt(L.distKm)}<small> km</small></div>
    <p class="rc-p">${durMinutes(L) ? `${Math.floor(durMinutes(L) / 60)} h ${String(durMinutes(L) % 60).padStart(2, '0')} de vol` : ''}${L.airline ? ` avec ${esc(L.airline)}` : ''}</p>` });
  if (R.records.length) S.push({ kind: 'static', bg: 'rc-bg-5', html: `
    <div class="rc-kicker">${R.records.length > 1 ? 'Records battus' : 'Record battu'} en ${R.Y}</div>
    <ul class="rc-recs">${R.records.map((r, i) => `<li style="animation-delay:${(0.3 + i * 0.35).toFixed(2)}s"><span class="rc-rec-i">${r.icon}</span><span><small>${esc(r.title)}</small><b>${esc(r.what)}</b><em>${esc(r.value)}</em><i>Ancien record : ${esc(r.old)}</i></span></li>`).join('')}</ul>` });
  if (R.trips.length) S.push({ kind: 'static', bg: 'rc-bg-8', html: `
    <div class="rc-kicker">Tes voyages</div>
    <ol class="rc-trips">${R.trips.map(t => `<li><span>${esc(formatDate(t.start).slice(0, 5))}</span><b>${esc(t.title)}</b><small>${t.countries.map(cc => countryFlag(cc)).join(' ')} · ${plural(t.n, 'vol', 'vols')}</small></li>`).join('')}</ol>
    ${R.chapters.length ? '' : '<p class="rc-p rc-soon">Ajoute des photos à tes voyages, depuis le Passeport : elles viendront ici, voyage par voyage.</p>'}` });
  // One chapter per trip with photos or videos: its two maps for a few seconds, then each picture or clip fills the screen, the
  // trip's name on the first one. The chapters are spread between the screens of figures (see below), in the order of the trips.
  const chapters = R.chapters.map(c => [...tripMapsSlide(R, c), ...c.items.map((x, k) => ({
    kind: 'anim', dur: x.kind === 'video' ? Math.min(30, Math.max(3, x.dur || 8)) : 4, bg: 'rc-bg-media', media: x, html: `
      <div class="rc-media${x.kind === 'photo' ? ' kb' + (k % 3) : ''}" data-media="${esc(x.id)}"></div>
      <div class="rc-media-cap${k ? ' small' : ''}"><div class="rc-kicker">${esc(formatDate(c.start))} → ${esc(formatDate(c.end))}</div>
        <h2 class="rc-h">${c.countries.map(cc => countryFlag(cc)).join(' ')} ${esc(c.title)}</h2></div>` }))]);
  S.chapters = chapters;
  if (R.earned.length) S.push({ kind: 'static', bg: 'rc-bg-9', html: `
    <div class="rc-kicker">Tes succès ${R.Y}</div>
    <div class="rc-big rc-big2">${R.earned.length}</div><div class="rc-unit">${R.earned.length > 1 ? 'succès déverrouillés' : 'succès déverrouillé'}</div>
    <ul class="rc-badges">${R.earned.slice(0, 6).map(b => `<li>${b.icon} ${esc(b.title)}</li>`).join('')}</ul>
    ${R.earned.length > 6 ? `<p class="rc-p">et ${R.earned.length - 6} autres</p>` : ''}` });
  if (R.next.length) S.push({ kind: 'static', bg: 'rc-bg-6', html: `
    <div class="rc-kicker">Et en ${R.Y + 1} ?</div>
    <p class="rc-p">Les prochains succès à ta portée :</p>
    <ul class="rc-recs rc-next">${R.next.map((x, i) => `<li style="animation-delay:${(0.3 + i * 0.3).toFixed(2)}s"><span class="rc-rec-i">${x.icon}</span><span><small>${esc(x.when)}</small><b>${esc(x.title)}</b><i>${esc(x.sub)}</i></span></li>`).join('')}</ul>` });
  S.push({ kind: 'static', bg: 'rc-bg-10', html: `
    <div class="rc-kicker">Cette année, tu étais</div>
    <h1 class="rc-h rc-hbig">${esc(R.profile.name)}</h1>
    <p class="rc-p">${esc(R.profile.line)}</p>` });
  S.push({ kind: 'static', bg: 'rc-bg-1', bgItem: R.bgOutro, html: `
    <div class="rc-kicker">${esc(R.who)} · ${R.Y}</div>
    <div class="rc-card">
      <div><b>${R.n}</b><small>vols</small></div><div><b>${fmtInt(R.km)}</b><small>km</small></div>
      <div><b>${R.countries.length}</b><small>pays</small></div><div><b>${R.newCountries.length}</b><small>nouveaux pays</small></div>
      <div class="wide"><b>${esc(R.dests[0]?.[0] || '–')}</b><small>destination de l'année</small></div>
      <div class="wide"><b>${esc(R.profile.name)}</b><small>profil de l'année</small></div>
    </div>
    <p class="rc-p rc-bye">Takk for det gamle <span>et à l'année prochaine <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden="true">${spitPaths()}</svg></span></p>
    <button type="button" class="rc-share" data-rc-share>Partager l'image</button>` });
  // Spread the photo chapters between the screens of figures (never before the first two, never after the last one)
  const first = S.slice(0, 1), last = S.slice(-1), core = S.slice(1, -1), ch = S.chapters || [];
  if (!ch.length) return S;
  const out = [...first];
  const slots = ch.map((_, k) => Math.min(core.length - 1, Math.max(1, Math.round((k + 1) * core.length / (ch.length + 1)))));
  core.forEach((sl, i) => { out.push(sl); slots.forEach((at, k) => { if (at === i) out.push(...ch[k]); }); });
  return [...out, ...last];
}

// ─── Before the photos of a trip: the map of its flights and the one of its way on the spot, as in the Voyages tab ───
const RECAP_MAPS_S = 4;   // seconds
function tripMapsSlide(R, c) {
  // On the spot: the first map of the trip in the book (its way, or the plan of its town), kept with a frozen recap
  const spot = R.ways?.maps?.find(m => m.start === c.start && m.end === c.end)?.maps[0] || null;
  const air = c.flights.some(f => AIRPORTS[f.from] && AIRPORTS[f.to]) ? airMapData(c, connectionsOf(c.flights)) : null;
  if (!air && !spot) return [];
  const fig = (id, shape, title, more) => `<figure class="j-map" data-way="${id}" style="--shape:${shape.toFixed(2)};--tall:${Math.min(1.25, Math.max(1, 1 / shape)).toFixed(2)}"><div class="j-map-box"></div><figcaption><b>${title}</b><span>${more}</span></figcaption></figure>`;
  return [{ kind: 'anim', dur: RECAP_MAPS_S, bg: 'rc-bg-3', ways: { flights: c.flights, spot, title: c.title }, html: `
    <div class="rc-kicker">${esc(formatDate(c.start))} → ${esc(formatDate(c.end))}</div>
    <h2 class="rc-h">${c.countries.map(cc => countryFlag(cc)).join(' ')} ${esc(c.title)}</h2>
    <div class="rc-ways">${air ? fig('air', mapShape(air), 'Les vols', '') : ''}${spot ? fig('spot', mapShape(spot), 'Sur place', spot.osm ? '© OpenStreetMap' : '') : ''}</div>` }];
}
// What the two maps need: the real tracks of the flights, and the fine coasts for a map without a plan. Asked once, when the recap opens
const waysLoad = w => (w.load = w.load || Promise.all([Promise.all(w.flights.map(f => trackOf(f).then(x => continuous(x.points || [])))), w.spot && !w.spot.plan ? loadCoasts() : 0]).then(([tracks]) => { w.tracks = tracks; }));
// Is a name of a map written over another one, or over a mark?
function namesTouch(box) {
  const names = [...box.querySelectorAll('.name')].map(n => n.getBBox()), marks = [...box.querySelectorAll('.num, .ap')].map(n => n.getBBox());
  const over = (a, b) => a.x + 1 < b.x + b.width && b.x + 1 < a.x + a.width && a.y + 3 < b.y + b.height && b.y + 3 < a.y + a.height;
  return names.some((a, i) => marks.some(b => over(a, b)) || names.slice(i + 1).some(b => over(a, b)));
}
// Drawn at the size of their boxes, larger on a large screen (the names stay easy to read in the video too) and smaller on a small one
async function drawRecapWays(stage, w) {
  const figs = [...stage.querySelectorAll('[data-way]')], z = Math.max(0.8, Math.min(stage.clientWidth / 390, stage.clientHeight / 800));
  const draw = () => figs.forEach((f, i) => {
    const box = f.querySelector('.j-map-box'), W = Math.round(box.clientWidth / z), H = Math.round(box.clientHeight / z);
    if (!box.isConnected || W < 40 || H < 40) return;
    const label = `${f.dataset.way === 'air' ? 'Les vols' : 'Sur place'} : ${w.title}`;
    // Names that touch each other: the same map with smaller texts
    for (const k of [1, 1.1, 1.2, 1.3]) {
      const size = [Math.round(W * k), Math.round(H * k), label];
      box.innerHTML = f.dataset.way === 'air' ? tripMapSVG(airMapData(w, connectionsOf(w.flights), w.tracks), ...size) : wayMapSVG(w.spot, ...size);
      if (!namesTouch(box)) break;
    }
    // The ways are drawn one after the other, the flights first
    const ways = [...box.querySelectorAll('path.trk, path.gc')], each = 1.1 / ways.length;
    ways.forEach((p, k) => { if (p.matches('.trk')) p.setAttribute('pathLength', 1); p.style.animationDelay = `${(0.3 + i * 0.9 + k * each).toFixed(2)}s`; p.style.animationDuration = `${each.toFixed(2)}s`; });
  });
  if (!w.tracks) {
    // Still on their way: a short wait on screen, then the maps without them, and again when they come. The video waits for them
    await (RC?.making ? waysLoad(w) : Promise.race([waysLoad(w), new Promise(r => setTimeout(r, 1000))]));
    if (!w.tracks) waysLoad(w).then(draw);
  }
  draw();
}

// ─── The story player ───
let RC = null;
async function openRecap(Y = lastRecapYear()) {
  if (!albumLoaded) { try { await loadAlbum(); } catch (e) { /* the recap works without photos */ } }
  const R = await recapFor(Y);
  if (!R.n) { showToast(`Aucun vol en ${Y} pour l'instant.`); return; }
  if (!R.frozen) recapKeepRank(R);
  const slides = recapSlides(R);
  let el = $('recap');
  if (!el) {
    el = document.createElement('div');
    el.id = 'recap';
    el.className = 'rc';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    document.body.appendChild(el);
  }
  el.setAttribute('aria-label', `Récap ${Y}`);
  el.innerHTML = `<div class="rc-bars">${slides.map(() => '<i><b></b></i>').join('')}</div>
    <button type="button" class="rc-close" aria-label="Fermer">✕</button>
    <div class="rc-stage"></div>
    <div class="rc-hint" aria-hidden="true">‹ toucher à gauche · à droite ›</div>`;
  // One video element for all the clips: once it has played after a touch, phones let it play with sound
  const vid = document.createElement('video');
  vid.className = 'rc-fit'; vid.playsInline = true; vid.setAttribute('playsinline', '');
  RC = { slides, i: -1, el, timer: null, started: 0, left: 0, paused: false, raf: 0, R, audio: null, muted: false, film: false, vid, gain: null, ac: null,
    songs: [], song: 0, ready: false, touched: false, asked: false, bad: 0 };
  // Load the photos now, so the screens do not wait for them; each video only comes just before its screen
  // (all the videos at once could weigh hundreds of Mo on a phone's data plan)
  slides.forEach(sl => [sl.media, sl.bgItem].filter(x => x && x.kind === 'photo').forEach(x => mediaURL(x).catch(() => {})));
  slides.forEach(sl => sl.ways && waysLoad(sl.ways));
  // Music: the songs chosen in the album, one after the other; they can only start with a touch (the browser's rule),
  // so the first one starts at the first touch
  if (songsOf().length) {
    const rc = RC, a = rc.audio = new Audio();
    rc.songs = songsOf();
    a.onended = () => { if (RC === rc) recapSong(rc.song + 1); };
    a.onplaying = () => { rc.bad = 0; };
    a.onerror = () => { if (RC === rc) recapSkip(); };
    // The next song is loaded near the end of this one: no silence between them, and no data for songs never reached
    a.ontimeupdate = () => { if (RC === rc && !rc.asked && rc.songs.length > 1 && a.duration - a.currentTime < 40) { rc.asked = true; songURL(rc.songs[(rc.song + 1) % rc.songs.length]).catch(() => {}); } };
    recapSong(0);
    el.insertAdjacentHTML('beforeend', '<button type="button" class="rc-mute" aria-label="Couper la musique">🔊</button>');
    el.querySelector('.rc-mute').onclick = e => {
      e.stopPropagation();
      RC.muted = !RC.muted;
      e.currentTarget.textContent = RC.muted ? '🔇' : '🔊';
      if (RC.muted) RC.audio.pause(); else recapMusic();
    };
  }
  el.classList.add('open');
  document.body.style.overflow = 'hidden';
  el.querySelector('.rc-close').onclick = e => { e.stopPropagation(); closeRecap(); };
  let downAt = 0, held = false, holdT = null;
  el.onpointerdown = e => {
    if (RC.making || e.target.closest('.rc-close') || e.target.closest('.rc-mute') || e.target.closest('[data-rc-share]') || e.target.closest('[data-rc-film]') || e.target.closest('[data-rc-make]') || e.target.closest('[data-rc-book]')) return;
    downAt = Date.now(); held = false;
    holdT = setTimeout(() => { held = true; recapPause(true); }, 350);
  };
  el.onpointerup = e => {
    if (e.target.closest('.rc-close') || e.target.closest('.rc-mute')) return;
    clearTimeout(holdT);
    if (e.target.closest('[data-rc-film]')) { recapFilm(); return; }
    if (RC.making) return;
    if (e.target.closest('[data-rc-make]')) { recapMakeFilm(); return; }
    if (e.target.closest('[data-rc-book]')) { recapMakeBook(); return; }
    // A touch during the film stops the film mode (and cancels an export): the buttons come back, the screens wait for a touch again
    if (RC.film) { RC.film = false; RC.el.classList.remove('rc-film'); recapGo(RC.i); return; }
    if (!held) recapMusic();
    if (e.target.closest('[data-rc-share]')) { recapShare(); return; }
    if (held) { recapPause(false); return; }
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) recapGo(RC.i - 1); else recapGo(RC.i + 1);
  };
  el.onpointercancel = () => { clearTimeout(holdT); if (held) recapPause(false); };
  recapGo(0);
}
function recapGo(i) {
  if (!RC) return;
  if (i < 0) i = 0;
  if (i >= RC.slides.length) {
    // End of the film: the music fades out, the last screen stays
    if (RC.film) { recapFade(0, 3); RC.film = false; setTimeout(() => { if (!RC) return; RC.el.classList.remove('rc-film'); }, 3500); return; }
    closeRecap(); return;
  }
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.vid.pause();
  RC.i = i; RC.paused = false;
  const s = RC.slides[i];
  const bars = RC.el.querySelectorAll('.rc-bars b');
  bars.forEach((b, k) => { b.style.transition = 'none'; b.style.width = k < i ? '100%' : '0%'; });
  const stage = RC.el.querySelector('.rc-stage');
  stage.className = `rc-stage ${s.bg} rc-${s.kind}`;
  stage.innerHTML = `${s.bgItem ? `<div class="rc-bgimg" data-media="${esc(s.bgItem.id)}"></div>` : ''}<div class="rc-slide${s.media ? ' rc-slide-media' : s.ways ? ' rc-slide-ways' : ''}">${s.html}</div>`;
  RC.drawing = s.ways ? drawRecapWays(stage, s.ways) : null;
  // Photos and videos come from the data repository: fill them in as they arrive
  stage.querySelectorAll('[data-media]').forEach(async el => {
    const x = album.items.find(i => i.id === el.dataset.media);
    if (!x) return;
    try {
      const url = await mediaURL(x);
      if (!el.isConnected) return;
      if (x.kind === 'video') {
        if (RC.making) return;
        // With sound if the browser allows it, and then the music fades out; muted otherwise, and the music goes on
        const v = RC.vid;
        v.src = url; v.currentTime = 0; v.muted = false;
        el.innerHTML = ''; el.appendChild(v);
        if (!RC.paused) v.play().then(() => { if (RC?.i === i && !v.muted) recapFade(0, 1.5); }).catch(() => { v.muted = true; v.play().catch(() => {}); });
      } else if (el.classList.contains('rc-media')) {
        // The whole photo, on a blurred and enlarged copy of itself: nothing is cut
        el.innerHTML = `<div class="rc-blur" style="background-image:url('${url}')"></div><img class="rc-fit" src="${url}" alt="">`;
      } else el.style.backgroundImage = `url("${url}")`;
      el.classList.add('ready');
    } catch (e) { /* missing file: the screen stays without it */ }
  });
  RC.el.classList.remove('paused');
  if (s.media?.kind !== 'video') recapFade(RECAP_VOL, 1.5);
  RC.slides.slice(i + 1, i + 3).forEach(n => { if (n.media?.kind === 'video') mediaURL(n.media).catch(() => {}); });
  const bar = bars[i];
  if (s.media?.kind === 'video' && !mediaCache.has(s.media.path)) {
    // The clip is still on its way: its time starts when it plays (or now, if it cannot be loaded)
    const start = () => { if (RC?.i === i && RC.waiting === i && !RC.paused) recapClock(s, i); };
    RC.timer = null; RC.waiting = i;
    RC.vid.addEventListener('playing', start, { once: true });
    mediaURL(s.media).catch(start);
    return;
  }
  recapClock(s, i);
}
// Starts the time of a screen: its progress bar, then the next screen
function recapClock(s, i) {
  RC.waiting = null;
  if (RC.making) return;
  const bar = RC.el.querySelectorAll('.rc-bars b')[i];
  const stage = RC.el.querySelector('.rc-stage');
  if (recapTimed(s)) {
    // In the film, photos go by faster (2.5 s instead of 4); videos keep their length
    const dur = s.kind === 'anim' ? (RC.film && s.media?.kind === 'photo' ? 2.5 : s.dur) : (i === 0 ? 4 : i === RC.slides.length - 1 ? 8 : 6);
    requestAnimationFrame(() => { bar.style.transition = `width ${dur}s linear`; bar.style.width = '100%'; });
    RC.left = dur * 1000; RC.started = performance.now();
    RC.timer = setTimeout(() => recapGo(RC.i + 1), RC.left);
    recapCounters(stage);
  } else {
    bar.style.width = '100%';
  }
}
// Numbers that count up (they follow the pause)
function recapCounters(stage) {
  const els = [...stage.querySelectorAll('[data-count]')];
  if (!els.length) return;
  const t0 = performance.now(), D = 2200;
  let pausedFor = 0, pauseAt = 0;
  const tick = now => {
    if (!RC) return;
    if (RC.paused) { if (!pauseAt) pauseAt = now; RC.raf = requestAnimationFrame(tick); return; }
    if (pauseAt) { pausedFor += now - pauseAt; pauseAt = 0; }
    let done = true;
    els.forEach((e, k) => {
      const t = Math.max(0, Math.min(1, (now - t0 - pausedFor - k * 700) / D));
      if (t < 1) done = false;
      const v = Math.round(+e.dataset.count * (1 - Math.pow(1 - t, 3)));
      e.textContent = e.dataset.fmt ? fmtInt(v) : v;
    });
    if (!done) RC.raf = requestAnimationFrame(tick);
  };
  RC.raf = requestAnimationFrame(tick);
}
function recapPause(on) {
  if (!RC) return;
  const s = RC.slides[RC.i];
  if (!recapTimed(s) || RC.paused === on) return;
  RC.paused = on;
  RC.el.classList.toggle('paused', on);
  if (RC.waiting === RC.i) { if (on) RC.vid.pause(); else RC.vid.play().catch(() => {}); return; }
  RC.el.querySelectorAll('.rc-stage video').forEach(v => { if (on) v.pause(); else v.play().catch(() => {}); });
  if (on) RC.audio?.pause(); else recapPlay();
  if (!RC.vid.isConnected) RC.vid.pause();
  const bar = RC.el.querySelectorAll('.rc-bars b')[RC.i];
  if (on) {
    clearTimeout(RC.timer);
    RC.left -= performance.now() - RC.started;
    const w = getComputedStyle(bar).width;
    bar.style.transition = 'none'; bar.style.width = w;
  } else {
    RC.started = performance.now();
    requestAnimationFrame(() => { bar.style.transition = `width ${Math.max(0, RC.left) / 1000}s linear`; bar.style.width = '100%'; });
    RC.timer = setTimeout(() => recapGo(RC.i + 1), Math.max(0, RC.left));
  }
}
const RECAP_VOL = 0.8;
const recapTimed = s => s.kind === 'anim' || RC?.film;
// Puts a song in the player (after the last one, the first again); it starts at once when the music is already on
function recapSong(n) {
  const rc = RC, k = n % rc.songs.length;
  rc.song = k; rc.ready = false; rc.asked = false;
  songURL(rc.songs[k]).then(url => {
    if (RC !== rc || rc.song !== k) return;
    rc.audio.src = url; rc.audio.loop = rc.songs.length === 1; rc.ready = true;
    if (rc.touched) recapPlay();
  }).catch(() => { if (RC === rc && rc.song === k) recapSkip(); });
}
// A song that cannot be loaded or read: on to the next one, unless none of them can
function recapSkip() { RC.ready = false; if (++RC.bad < RC.songs.length) recapSong(RC.song + 1); }
function recapPlay() {
  if (RC?.audio && RC.ready && !RC.muted && !RC.paused && !RC.making && RC.audio.paused) RC.audio.play().catch(() => {});
}
// Called during a touch: starts the music, and lets the clips play with sound later on (phones ask for a touch first)
function recapMusic() {
  if (!RC) return;
  const v = RC.vid;
  if (!v.dataset.unlocked) { v.dataset.unlocked = '1'; v.muted = false; v.play().catch(() => {}); v.pause(); }
  const a = RC.audio;
  RC.touched = true;
  if (!a || RC.muted) return;
  // The volume goes through Web Audio: on the iPhone, it is the only way to make the music fade
  if (!RC.gain) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      RC.ac = new AC();
      const g = RC.ac.createGain(); g.gain.value = RECAP_VOL;
      RC.ac.createMediaElementSource(a).connect(g).connect(RC.ac.destination);
      RC.gain = g;
    } catch (e) { a.volume = RECAP_VOL; }
  }
  RC.ac?.resume().catch(() => {});
  recapPlay();
}
// The music goes smoothly to a volume (0 = silent) in some seconds
function recapFade(to, sec) {
  if (!RC?.audio) return;
  if (RC.gain) {
    const g = RC.gain.gain, now = RC.ac.currentTime;
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(to, now + sec);
    return;
  }
  const a = RC.audio, from = a.volume, t0 = performance.now();
  const step = t => { if (!RC || RC.audio !== a) return; const k = Math.min(1, (t - t0) / (sec * 1000)); a.volume = Math.max(0, Math.min(1, from + (to - from) * k)); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
// The film: every screen goes by on its own, without buttons or hints, for a screen recording
function recapFilm() {
  if (!RC) return;
  recapMusic();
  if (RC.audio) { if (RC.song) recapSong(0); else RC.audio.currentTime = 0; if (RC.gain) RC.gain.gain.value = RECAP_VOL; }
  RC.film = true;
  RC.el.classList.add('rc-film');
  recapGo(0);
}
// ─── The recap as a video file, made by the site itself ───
// Each screen is turned into a picture (html-to-image), photos and clips are drawn straight on a 1080 × 1920 canvas,
// 30 images per second, encoded in H.264 (WebCodecs). The sound (music, clips, fades) is mixed in advance
// (OfflineAudioContext) and encoded in AAC. Both go into a standard MP4 (mp4-muxer). No screen capture, so nothing
// can freeze, and it works on a phone as well as on a computer.
const MP4_MUXER_URL = 'lib/mp4-muxer.js';
const HTML2IMG_URL = 'lib/html-to-image.js';
const RECAP_CAN_MAKE = !!(window.VideoEncoder && window.AudioEncoder && window.VideoFrame && window.AudioData && window.OfflineAudioContext);
const FILM_W = 1080, FILM_H = 1920, FILM_FPS = 30, FILM_FADE = 0.35;
async function needLib(url, name) {
  if (typeof window[name] !== 'undefined') return;
  await loadScript(url);
  if (typeof window[name] === 'undefined') throw new Error('bibliothèque non chargée');
}
// How long each screen lasts in the film (the same as the film mode)
function filmDur(s, i, n) {
  if (s.media?.kind === 'video') return s.dur;
  if (s.kind === 'anim') return s.media?.kind === 'photo' ? 2.5 : s.dur;
  return i === 0 ? 4 : i === n - 1 ? 8 : 6;
}
// The styles of a drawing, written on each of its elements: its picture keeps only those
function keepSVG(svg) {
  const vb = svg.viewBox?.baseVal, k = vb && vb.width && svg.clientWidth ? vb.width / svg.clientWidth : 1;
  svg.querySelectorAll('*').forEach(n => {
    const cs = getComputedStyle(n);
    ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'stroke-dasharray', 'stroke-dashoffset', 'paint-order', 'fill-rule', 'font-family', 'font-size', 'font-weight'].forEach(p => n.style.setProperty(p, cs.getPropertyValue(p)));
    if (cs.getPropertyValue('vector-effect') === 'non-scaling-stroke') { n.style.setProperty('stroke-width', String(parseFloat(cs.strokeWidth) * k)); n.style.setProperty('vector-effect', 'none'); }
    else n.style.setProperty('stroke-width', cs.getPropertyValue('stroke-width'));
  });
}
// Gets the screen on show ready for a picture: final numbers, SVG styles written on the elements, background loaded
async function filmPrep(el) {
  el.querySelectorAll('[data-count]').forEach(e => { e.textContent = e.dataset.fmt ? fmtInt(+e.dataset.count) : e.dataset.count; });
  await RC?.drawing;
  el.querySelectorAll('.rc-stage svg').forEach(keepSVG);
  keepLines(el.querySelectorAll('.rc-stage *'));
  const bg = el.querySelector('.rc-bgimg');
  for (let k = 0; bg && k < 50 && !bg.classList.contains('ready'); k++) await new Promise(r => setTimeout(r, 100));
  el.getBoundingClientRect();   // the layout is ready (no animation frame: a hidden tab has none)
}
// The site's fonts (Google Fonts), put inside the pictures: Latin and Latin Extended only (accents, « Gdańsk »).
// Read once; without them the pictures fall back to the system fonts.
let filmFontCSS = null;
async function filmFonts() {
  if (filmFontCSS != null) return filmFontCSS;
  filmFontCSS = '';
  try {
    const href = document.querySelector('link[href*="fonts.css"]')?.href;
    if (!href) return '';
    const css = await (await fetch(href)).text();
    const blocks = css.split(/(?=\/\* )/).filter(b => /\/\* (latin|latin-ext) \*\//.test(b));
    const out = await Promise.all(blocks.map(async b => {
      const m = b.match(/url\(([^)]+)\)/);
      if (!m) return '';
      const blob = await (await fetch(new URL(m[1], href))).blob();
      const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
      return b.replace(m[1], data);
    }));
    filmFontCSS = out.join('\n');
  } catch (e) { filmFontCSS = ''; }
  return filmFontCSS;
}
// A text on one line on screen stays on one line in the picture (the picture's text can come out a hair wider,
// and then breaks where the screen did not: « Distance : / Bronze »)
function keepLines(nodes) {
  const range = document.createRange();
  nodes.forEach(n => {
    if (n.closest('svg')) return;
    const texts = [...n.childNodes].filter(t => t.nodeType === 3 && t.textContent.trim());
    if (!texts.length) return;
    const tops = new Set();
    texts.forEach(t => { range.selectNodeContents(t); [...range.getClientRects()].forEach(r => r.width && tops.add(Math.round(r.top / 4))); });
    if (tops.size <= 1) n.style.whiteSpace = 'nowrap';
  });
}
async function filmShot(el, clear) {
  const rect = el.getBoundingClientRect();
  const fontEmbedCSS = await filmFonts();
  const canvas = await htmlToImage.toCanvas(el, {
    pixelRatio: FILM_W / rect.width, width: rect.width, height: rect.height,
    ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }),
    style: { transform: 'none', left: '0', inset: '0', boxShadow: 'none', ...(clear ? { background: 'transparent' } : {}) },
    filter: n => !(n.classList && ['rc-bars', 'rc-close', 'rc-mute', 'rc-hint', 'rc-making'].some(c => n.classList.contains(c)))
  });
  return new Promise(r => canvas.toBlob(r, clear ? 'image/png' : 'image/jpeg', 0.9));
}
const fetchBlob = async url => (await fetch(url)).blob();
const fitRect = (iw, ih, W, H, cover) => { const k = cover ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih); return [(W - iw * k) / 2, (H - ih * k) / 2, iw * k, ih * k]; };
function seekTo(v, t) {
  return new Promise(res => {
    if (Math.abs(v.currentTime - t) < 0.001 && v.readyState >= 2) return res();
    const done = () => { clearTimeout(to); v.removeEventListener('seeked', done); res(); };
    const to = setTimeout(done, 2000);
    v.addEventListener('seeked', done);
    v.currentTime = t;
  });
}

async function recapMakeFilm(opts = {}) {
  if (!RC || RC.making) return null;
  RC.making = true; RC.cancelMaking = false; RC.film = false;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.audio?.pause(); RC.vid.pause();
  const el = RC.el, R = RC.R, startAt = RC.i;
  el.insertAdjacentHTML('beforeend', `<div class="rc-making"><div class="rc-making-box"><b>Fabrication de la vidéo</b>
    <span class="rc-making-p">Préparation…</span><i class="rc-making-bar"><u></u></i>
    <div class="rc-making-btns"><button type="button" data-mk="cancel">Annuler</button></div></div></div>`);
  const ui = el.querySelector('.rc-making');
  const say = (txt, frac) => { ui.querySelector('.rc-making-p').textContent = txt; if (frac != null) ui.querySelector('.rc-making-bar u').style.width = `${Math.round(frac * 100)}%`; };
  ui.querySelector('[data-mk="cancel"]').onclick = e => { e.stopPropagation(); RC.cancelMaking = true; };
  const check = () => { if (!RC || RC.cancelMaking) throw new Error('cancel'); };
  const tmp = [];   // things to close at the end
  let result = null;
  try {
    await Promise.all([needLib(MP4_MUXER_URL, 'Mp4Muxer'), needLib(HTML2IMG_URL, 'htmlToImage')]);
    await document.fonts.ready;
    const vcfg = await (async () => {
      for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
        // about 3 Mbit/s, less on still screens: a 3-minute film weighs some 40 to 70 Mo
        for (const mode of [{ bitrateMode: 'variable' }, {}]) {
          const c = { codec, width: FILM_W, height: FILM_H, bitrate: 3000000, framerate: FILM_FPS, avc: { format: 'avc' }, ...mode };
          if ((await VideoEncoder.isConfigSupported(c).catch(() => ({}))).supported) return c;
        }
      }
      return null;
    })();
    if (!vcfg) throw new Error('ce navigateur ne sait pas fabriquer de vidéo H.264');
    const acfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
    if (!(await AudioEncoder.isConfigSupported(acfg).catch(() => ({}))).supported) throw new Error('ce navigateur ne sait pas fabriquer le son AAC');

    // 1. One picture per screen (the clips and photos get only their caption, on a clear background)
    el.classList.add('rc-export', 'rc-snap', 'rc-film');
    const slides = RC.slides.slice(0, opts.limit || RC.slides.length), N = slides.length;
    const plan = [];
    for (let i = 0; i < N; i++) {
      check();
      say(`Écran ${i + 1} sur ${N}`, 0.25 * i / N);
      const s = slides[i];
      el.classList.toggle('rc-snap-clear', !!s.media);
      recapGo(i); clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
      await filmPrep(el);
      const p = { s, dur: filmDur(s, i, RC.slides.length), shot: await filmShot(el, !!s.media), k: s.media ? +(s.html.match(/ kb(\d)/) || [0, 0])[1] : 0 };
      if (s.media?.kind === 'photo') p.photo = await createImageBitmap(await fetchBlob(await mediaURL(s.media)));
      if (s.media?.kind === 'video') {
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto';
        v.src = await mediaURL(s.media);
        await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('vidéo illisible')); setTimeout(res, 8000); });
        p.video = v; p.dur = Math.min(30, Math.max(1, v.duration || s.dur));
      }
      plan.push(p);
    }
    el.classList.remove('rc-snap-clear');
    const total = plan.reduce((a, p) => a + p.dur, 0);
    const starts = []; plan.reduce((a, p, i) => { starts[i] = a; return a + p.dur; }, 0);

    // 2. The sound: music (fading out while a clip plays and at the end) and the clips' own sound
    say('Mélange du son…', 0.27);
    const SR = 48000, len = Math.ceil(total * SR);
    const oac = new OfflineAudioContext(2, len, SR);
    const clipSound = [];
    for (let i = 0; i < plan.length; i++) {
      if (!plan[i].video) continue;
      try {
        const buf = await oac.decodeAudioData(await (await fetchBlob(plan[i].video.src)).arrayBuffer());
        const src = oac.createBufferSource(); src.buffer = buf; src.connect(oac.destination);
        src.start(starts[i], 0, plan[i].dur);
        clipSound.push([starts[i], starts[i] + plan[i].dur]);
      } catch (e) { /* a clip without sound */ }
    }
    // One song after the other, from the first again after the last, until the end of the film. Each one is read only if the film gets to it
    const songs = songsOf(), read = [];
    if (songs.length) {
      try {
        const g = oac.createGain(); g.connect(oac.destination);
        for (let at = 0, k = 0; at < total; k++) {
          const n = k % songs.length;
          if (k < songs.length) {
            check();
            try { read[n] = await oac.decodeAudioData(await (await fetchBlob(await songURL(songs[n]))).arrayBuffer()); } catch (e) { read[n] = null; /* a song that cannot be read is left out */ }
            if (read[n]?.duration < 1) read[n] = null;
          }
          if (!read[n]) { if (k >= songs.length - 1 && !read.some(Boolean)) break; continue; }
          const src = oac.createBufferSource(); src.buffer = read[n]; src.connect(g);
          src.start(at); at += read[n].duration;
        }
        // the clips next to each other count as one silence
        const quiet = [];
        clipSound.forEach(([a, b]) => { const last = quiet[quiet.length - 1]; if (last && a - last[1] < 0.01) last[1] = b; else quiet.push([a, b]); });
        g.gain.setValueAtTime(RECAP_VOL, 0);
        quiet.forEach(([a, b]) => {
          g.gain.setValueAtTime(RECAP_VOL, a); g.gain.linearRampToValueAtTime(0, Math.min(b, a + 1.5));
          g.gain.setValueAtTime(0, b); g.gain.linearRampToValueAtTime(RECAP_VOL, Math.min(total, b + 1.5));
        });
        const end = Math.max(0, total - 3);
        if (!quiet.some(([a, b]) => end < b + 1.5 && end > a)) g.gain.setValueAtTime(RECAP_VOL, end);
        g.gain.linearRampToValueAtTime(0, total);
      } catch (e) { /* the film goes without music */ }
    }
    const mix = await oac.startRendering();
    check();

    // 3. The file
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({ target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: FILM_W, height: FILM_H, frameRate: FILM_FPS },
      audio: { codec: 'aac', sampleRate: SR, numberOfChannels: 2 } });
    let err = null;
    const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { err = e; } });
    aenc.configure(acfg);
    const L = mix.getChannelData(0), Rr = mix.numberOfChannels > 1 ? mix.getChannelData(1) : L;
    for (let off = 0; off < len; off += 1024) {
      const n = Math.min(1024, len - off), buf = new Float32Array(n * 2);
      buf.set(L.subarray(off, off + n), 0); buf.set(Rr.subarray(off, off + n), n);
      const d = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(off / SR * 1e6), data: buf });
      aenc.encode(d); d.close();
      if (aenc.encodeQueueSize > 20) await new Promise(r => { aenc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
    }
    await aenc.flush();
    if (err) throw err;

    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
    venc.configure(vcfg);
    const canvas = document.createElement('canvas'); canvas.width = FILM_W; canvas.height = FILM_H;
    const g = canvas.getContext('2d');
    const prev = document.createElement('canvas'); prev.width = FILM_W; prev.height = FILM_H;
    const pg = prev.getContext('2d');
    const blur = document.createElement('canvas'); blur.width = FILM_W; blur.height = FILM_H;
    const bg = blur.getContext('2d');
    const totalFrames = Math.round(total * FILM_FPS);
    let fno = 0;
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      const shot = await createImageBitmap(p.shot);
      tmp.push(shot);
      if (p.photo) {
        // the photo's blurred and darkened copy, behind the whole photo (as on screen)
        bg.filter = 'blur(28px) brightness(0.55)';
        bg.drawImage(p.photo, ...fitRect(p.photo.width, p.photo.height, FILM_W + 80, FILM_H + 80, true).map((v, j) => j < 2 ? v - 40 : v));
        bg.filter = 'none';
      }
      const frames = Math.round((starts[i] + p.dur) * FILM_FPS) - fno;
      for (let f = 0; f < frames; f++) {
        if (f % 10 === 0) { check(); say(`Image ${fno + 1} sur ${totalFrames}`, 0.3 + 0.68 * fno / totalFrames); }
        const t = f / FILM_FPS;
        g.fillStyle = '#000'; g.fillRect(0, 0, FILM_W, FILM_H);
        if (p.photo) {
          g.drawImage(blur, 0, 0);
          // the same slow movement as on screen (5 s from start to end)
          const u = 1 - Math.pow(1 - Math.min(1, t / 5), 3);
          const [x, y, w, h] = fitRect(p.photo.width, p.photo.height, FILM_W, FILM_H, false);
          const sc = p.k === 0 ? 1.04 - 0.04 * u : p.k === 1 ? 1 + 0.04 * u : 1.03 - 0.03 * u;
          const dx = p.k === 1 ? (-0.01 + 0.02 * u) * FILM_W : 0, dy = p.k === 2 ? (0.01 - 0.02 * u) * FILM_H : 0;
          g.save(); g.translate(FILM_W / 2 + dx, FILM_H / 2 + dy); g.scale(sc, sc); g.translate(-FILM_W / 2, -FILM_H / 2);
          g.drawImage(p.photo, x, y, w, h); g.restore();
          g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        } else if (p.video) {
          await seekTo(p.video, Math.min(t, Math.max(0, (p.video.duration || p.dur) - 0.05)));
          if (p.video.videoWidth) g.drawImage(p.video, ...fitRect(p.video.videoWidth, p.video.videoHeight, FILM_W, FILM_H, false));
          g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        } else g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        // a short cross-fade from the previous screen
        if (i > 0 && t < FILM_FADE) { g.globalAlpha = 1 - t / FILM_FADE; g.drawImage(prev, 0, 0); g.globalAlpha = 1; }
        const vf = new VideoFrame(canvas, { timestamp: Math.round(fno * 1e6 / FILM_FPS), duration: Math.round(1e6 / FILM_FPS) });
        venc.encode(vf, { keyFrame: fno % (FILM_FPS * 2) === 0 }); vf.close();
        fno++;
        while (venc.encodeQueueSize > 4) await new Promise(r => { venc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
        if (err) throw err;
      }
      pg.drawImage(canvas, 0, 0);
      shot.close(); p.photo?.close(); p.photo = null;
      if (p.video) { p.video.removeAttribute('src'); p.video.load(); }
    }
    say('Finition du fichier…', 0.99);
    await venc.flush();
    if (err) throw err;
    muxer.finalize();
    const name = `Le Grand Cirque - ${R.Y} - ${R.who}.mp4`;
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    result = blob;
    // 4. Keep or share: the browser wants a fresh touch for that, hence the buttons
    if (!opts.silent) {
      const file = new File([blob], name, { type: 'video/mp4' });
      const canShare = !!navigator.canShare?.({ files: [file] });
      ui.querySelector('.rc-making-box b').textContent = '🎬 Vidéo prête';
      say(`${minSec(total)} · ${(blob.size / 1048576).toFixed(1)} Mo`, 1);
      ui.querySelector('.rc-making-btns').innerHTML = `<button type="button" data-mk="save">⬇ Enregistrer</button>${canShare ? '<button type="button" data-mk="share">↗ Partager</button>' : ''}<button type="button" data-mk="close">Fermer</button>`;
      await new Promise(done => {
        ui.querySelector('[data-mk="save"]').onclick = e => { e.stopPropagation(); download(blob, name); showToast('🎬 Vidéo enregistrée dans Téléchargements.'); };
        const sh = ui.querySelector('[data-mk="share"]');
        if (sh) sh.onclick = e => { e.stopPropagation(); navigator.share({ files: [file], title: `Mon année en vol ${R.Y}` }).catch(() => {}); };
        ui.querySelector('[data-mk="close"]').onclick = e => { e.stopPropagation(); done(); };
        const iv = setInterval(() => { if (!RC || RC.el !== el || !el.contains(ui)) { clearInterval(iv); done(); } }, 500);
      });
    }
  } catch (e) {
    if (e.message !== 'cancel') showToast(`La vidéo n'a pas pu être fabriquée : ${e.message || e}`, true);
    else showToast('Fabrication annulée.');
  } finally {
    tmp.forEach(b => { try { b.close(); } catch (e) {} });
    ui.remove();
    el.classList.remove('rc-export', 'rc-snap', 'rc-film', 'rc-snap-clear');
    if (RC && RC.el === el) { RC.making = false; RC.cancelMaking = false; recapGo(Math.max(0, startAt)); }
  }
  return result;
}
// ─── The recap as a printed book: CEWE Kvadratisk, "21 × 21 cm" (20.5 cm in fact), hard cover, Digitaltrykk standard ───
// Each page is HTML drawn at print size, turned into a picture (html-to-image, as for the video), then put in a PDF (jsPDF)
// at 300 dots per inch. CEWE takes two PDFs, with sizes to the millimeter (from its InDesign templates, December 2026):
// - the pages: 3 mm of bleed on three sides, none on the side of the spine;
// - the cover, in one piece: back, spine and front, each board 5 mm larger than a page, 10 mm of bleed all around. The spine
//   is 7 mm wide for 26 pages, then 1.3 mm more every 16 pages (another paper has another spine).
// Inner pages: at least 26, then by 4 (CEWE's rule). Photos that get a page of their own fill what is missing, then pages for notes.
const BOOK = { mm: 205, bleed: 3, dpi: 300, minPages: 26, maxPages: 178, step: 4, coverMore: 5, coverBleed: 10 };
const BOOK_ART = { page: 600, bleed: 12 };   // a page is drawn 600 CSS pixels wide, with 12 more on each side to cut in
const bookSpine = pages => 7 + 1.3 * Math.floor((pages - BOOK.minPages) / 16);   // in mm
const JSPDF_URL = 'lib/jspdf.umd.min.js';
const BOOK_SEND = 'https://www.cewe.no/cewe-fotobok/fotobok-fra-pdf/valgmuligheter.html';   // where the two PDFs go
const BOOK_SIDE = BOOK_ART.page + 2 * BOOK_ART.bleed;
const spitPaths = () => document.querySelector('.logo-mark svg')?.innerHTML || '';   // the Spitfire of the header

// The pages of the book, in order (covers apart). CEWE prints page 1 alone on the right, facing the inside of the cover, and
// the last page alone on the left: the title and the traveller of the year. Pages 2-3, 4-5... face each other.
async function bookPages(R) {
  const page = (cls, inner, foot = '') => `<div class="bk-page ${cls}"><div class="bk-in">${inner}</div><div class="bk-folio${foot ? ' bk-cap' : ''}">${foot}</div></div>`;
  const flags = ccs => ccs.map(cc => countryFlag(cc)).join(' ');
  const dm = d => esc(formatDate(d).slice(0, 5));
  const dur = f => { const m = durMinutes(f); return m ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : ''; };
  const flightName = f => esc([f.airline, f.flightNumber].filter(Boolean).join(' ') || '–');
  const earth = R.km / 40075;
  const lines = title => page('bk-notes', `<div class="bk-kicker">${title}</div><div class="bk-lines">${'<i></i>'.repeat(11)}</div>`);

  // ── The opening: the title, then the map facing the trips ──
  const map = page('bk-mappage', `
    <div class="bk-kicker">Ton année, vol après vol</div>
    <div class="bk-map">${recapMapSVG(R, 0)}</div>
    <p class="bk-p">${plural(R.countries.length, 'pays', 'pays')} · ${plural(new Set(R.flights.flatMap(f => [f.from, f.to])).size, 'aéroport', 'aéroports')} · ${flags(R.countries)}</p>`);
  const title = page('bk-title', `
    <div class="bk-brand"><svg viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg> Le Grand Cirque</div>
    <div class="bk-emb">${rankEmblemSVG(R.rank)}</div>
    <div class="bk-year">${R.Y}</div>
    <h1 class="bk-h">Ton année en vol</h1>
    <div class="bk-kicker">${esc(R.who)} · ${esc(R.rankName)}</div>`);
  const figures = page('', `
    <div class="bk-kicker">Cette année, tu as pris</div>
    <div class="bk-big">${R.n}</div><div class="bk-unit">vols</div>
    <div class="bk-row"><b>${fmtInt(R.km)}</b> km · <b>${fmtInt(Math.round(R.mins / 60))}</b> heures dans les airs</div>
    <p class="bk-p">soit ${earth >= 1 ? `${earth.toFixed(1)} fois le` : `${Math.round(earth * 100)} % du`} tour de la Terre</p>`);
  const trips = R.trips.length ? page('', `
    <div class="bk-kicker">Tes voyages</div>
    <ol class="bk-trips${R.trips.length > 9 ? ' bk-dense' : ''}">${R.trips.map(t => `<li><span>${dm(t.start)}</span><b>${esc(t.title)}</b><small>${flags(t.countries)} · ${plural(t.n, 'vol', 'vols')}</small></li>`).join('')}</ol>`) : '';

  // ── The recap pages, set between the trips: two that go together make a double page ──
  const [dc, dn] = R.dests[0] || [], dcode = dc && R.destCode(dc);
  const dest = dc ? `<div class="bk-kicker">Ta destination de l'année</div>
    <div class="bk-flag">${countryFlag(AIRPORTS[dcode]?.country)}</div>
    <h2 class="bk-h bk-hbig">${esc(dc)}</h2><p class="bk-p">${plural(dn, 'arrivée', 'arrivées')}${R.dests[1]?.[1] >= 2 ? ` · juste derrière : ${esc(R.dests[1][0])}` : ''}</p>` : '';
  const favs = gap => `<div class="bk-kicker${gap}">Tes favoris</div>
    <div class="bk-cards">
      ${R.airlines[0] ? `<div><small>Compagnie</small><b>${esc(R.airlines[0][0])}</b><span>${plural(R.airlines[0][1], 'vol', 'vols')}</span></div>` : ''}
      ${R.types[0] ? `<div><small>Avion</small><b>${esc(R.types[0][0])}</b><span>${plural(R.types[0][1], 'vol', 'vols')}</span></div>` : ''}
      ${R.people[0] ? `<div><small>Compagnon de route</small><b>${esc(R.people[0][0])}</b><span>${plural(R.people[0][1], 'vol', 'vols')} ensemble</span></div>` : ''}
    </div>`;
  let compare = '';
  if (R.compare) {
    const C = R.compare, max = Math.max(...C.bars.map(b => b.km)) || 1, nb = C.bars.length, bw = 300 / nb;
    const bars = C.bars.map((b, i) => { const h = Math.max(1.5, b.km / max * 108); return `<rect class="${b.y === R.Y ? 'on' : ''}" x="${(10 + i * bw + bw * 0.14).toFixed(1)}" y="${(118 - h).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(2, bw * 0.2).toFixed(1)}"/>`; }).join('');
    const sign = (d, u = '') => d > 0 ? `+${fmtInt(d)}${u}` : d < 0 ? `−${fmtInt(-d)}${u}` : 'autant';
    const pct = C.prev.km ? Math.round((C.now.km - C.prev.km) / C.prev.km * 100) : null;
    const line = C.rank === 1 ? 'Ta plus grosse année en kilomètres.' : C.lastBigger && C.lastBigger < R.Y - 1 ? `Ta plus grosse année depuis ${C.lastBigger}.` : `Ta ${C.rank}e année en kilomètres, sur ${C.count} années de vol.`;
    const cell = (now, label, prev, delta) => `<div><b>${now}</b><span>${label}</span>${delta ? `<i>${delta}</i>` : ''}<small>en ${C.prev.y} : ${prev}</small></div>`;
    compare = page('', `
      <div class="bk-kicker">Ton année face aux autres</div>
      <svg class="bk-years" viewBox="0 0 320 136">${bars}
        <text x="10" y="132" font-size="9" font-family="Inter, sans-serif">${C.bars[0].y}</text>
        <text class="on" x="310" y="132" font-size="9" font-weight="700" text-anchor="end" font-family="Inter, sans-serif">${R.Y}</text></svg>
      <p class="bk-p"><b>${esc(line)}</b></p>
      ${C.prev.n ? `<div class="bk-cmp">${cell(R.n, 'vols', C.prev.n, sign(C.now.n - C.prev.n))}${cell(fmtInt(C.now.km), 'km', fmtInt(C.prev.km), pct == null ? '' : sign(pct, ' %'))}${cell(C.now.countries, 'pays', C.prev.countries, sign(C.now.countries - C.prev.countries))}</div>` : ''}`);
  }
  const L = R.longest;
  const longest = page('', `
    <div class="bk-kicker">Ton plus long vol</div>
    <div class="bk-route"><b>${esc(L.from)}</b><i>✈</i><b>${esc(L.to)}</b></div>
    <p class="bk-p">${esc(city(L.from))} → ${esc(city(L.to))}, le ${esc(formatDate(L.date))}</p>
    <div class="bk-big bk-big2">${fmtInt(L.distKm)}<small> km</small></div>
    <p class="bk-p">${dur(L) ? `${dur(L)} de vol` : ''}${L.airline ? ` avec ${esc(L.airline)}` : ''}</p>
    ${R.records.length ? `<div class="bk-kicker bk-gap">${R.records.length > 1 ? 'Records battus' : 'Record battu'}</div>
    <div class="bk-list bk-small">${R.records.map(r => `<div><b>${r.icon} ${esc(r.title)} : ${esc(r.what)}, ${esc(r.value)}</b><span>ancien record : ${esc(r.old)}</span></div>`).join('')}</div>` : ''}`);
  const stamps = page('', `
    <div class="bk-kicker">Tes tampons ${R.Y}</div>
    <div class="bk-stamps${R.countries.length > 9 ? ' bk-dense' : ''}">${R.countries.map((cc, i) => `<div class="bk-stamp" style="transform:rotate(${[-8, 5, -3, 7, -6, 4][i % 6]}deg)"><span>${countryFlag(cc)}</span><b>${esc(countryName(cc))}</b><small>${R.Y}</small></div>`).join('')}</div>`);
  // Every flight of the year, like a pilot's log: 10 flights a page at most, the same number on each page
  const rows = R.flights.map(f => `<tr><td>${dm(f.date)}</td><td><b>${esc(f.from)} → ${esc(f.to)}</b><small>${esc(city(f.from))} → ${esc(city(f.to))}</small></td><td>${flightName(f)}</td><td>${esc(f.aircraftType || '–')}</td><td>${dur(f) || '–'}</td></tr>`);
  // One page, or an even number of them: they face each other
  const nLog = rows.length <= 10 ? 1 : 2 * Math.ceil(rows.length / 20), perLog = Math.ceil(rows.length / nLog);
  const logs = Array.from({ length: nLog }, (_, k) => page('bk-logpage', `
    <div class="bk-kicker">Carnet de vol ${R.Y}${nLog > 1 ? ` · ${k + 1}/${nLog}` : ''}</div>
    <table class="bk-log"><thead><tr><th>Date</th><th>Trajet</th><th>Vol</th><th>Avion</th><th>Durée</th></tr></thead><tbody>${rows.slice(k * perLog, (k + 1) * perLog).join('')}</tbody></table>`));

  // ── A chapter per trip with photos: its opening photo, its flights, its map on the spot, then its other photos ──
  const chapters = [], ways = R.ways || { maps: [], ground: [] };
  if ([...ways.maps, ...ways.ground].some(x => x.maps.some(m => !m.plan))) await loadCoasts();
  const wayHTML = (m, h, title = '') => `<div class="j-map bk-way">${wayMapSVG(m, 518, h, m.title)}</div>${title || m.osm ? `<div class="bk-way-foot"><b>${esc(title)}</b>${m.osm ? `<small>${m.osm} : © OpenStreetMap</small>` : ''}</div>` : ''}`;
  // One map takes the page; two share it, each with its name
  const wayPage = (maps, title, kicker = 'Sur place') => page('bk-waypage', `<div class="bk-kicker">${esc(kicker)}</div>${maps.map(m => wayHTML(m, maps.length > 1 ? 216 : 440, maps.length > 1 ? m.title : '')).join('')}`, esc(title));
  const photosOf = async list => {
    const photos = list.filter(x => x.kind === 'photo'), urls = await Promise.all(photos.map(x => bookURL(x).catch(() => null)));
    return photos.map((x, i) => ({ url: urls[i], r: (x.w || 4) / (x.h || 3), big: !!x.big })).filter(x => x.url);
  };
  const addTrip = (c, photos, kicker, line, facing, cls = '') => {
    const [first, ...others] = photos, fit = bookFit(others, facing.length === 2);   // the first photo opens the trip
    chapters.push({ title: c.title, start: c.start, opener: bookOpener(first, c.title, kicker, line, cls), facing, n: fit.n, max: fit.max, photoPages: n => fit.pages(n).map((g, k) => bookPhotoPage(g, (k + facing.length) % 2 === 1, c.title)) });
  };
  for (const c of R.chapters) {
    const photos = await photosOf(c.items);
    if (!photos.length) continue;
    const trip = R.trips.find(t => t.start === c.start), fl = R.flights.filter(f => f.date >= c.start && f.date <= c.end);
    const shown = fl.length > 8 ? fl.slice(0, 7) : fl, more = fl.length - shown.length, mapH = Math.min(340, 470 - 26 * shown.length - (more ? 34 : 0));
    const way = ways.maps.find(m => m.start === c.start && m.end === c.end), facing = [];
    if (fl.length) facing.push(page('bk-tripflights', `
      <div class="bk-kicker">Les vols</div>
      <div class="bk-map bk-tripmap" style="--h:${mapH}px">${recapMapSVG({ flights: fl, countries: [] }, 0, mapH / 518)}</div>
      <table class="bk-log"><tbody>${shown.map(f => `<tr><td>${dm(f.date)}</td><td><b>${esc(f.from)} → ${esc(f.to)}</b></td><td>${flightName(f)}</td><td>${dur(f)}</td></tr>`).join('')}</tbody></table>
      ${more ? `<p class="bk-p">et ${plural(more, 'autre vol', 'autres vols')}</p>` : ''}`, esc(c.title)));
    if (way) facing.push(wayPage(way.maps, c.title));
    addTrip(c, photos, c.end !== c.start ? [formatDate(c.start), `→ ${formatDate(c.end)}`] : [formatDate(c.start)],
      `${flags(c.countries)}${trip ? ` · ${plural(trip.n, 'vol', 'vols')}${trip.km ? ` · ${fmtInt(trip.km)} km` : ''}` : ''}`, facing);
  }
  // ── A trip without a flight, at its place in the year: the same, with its way for the flights. No figure counts it ──
  for (const g of ways.ground) {
    const photos = await photosOf(tripItems({ sheetId: g.id, start: g.start, end: g.end, keys: [] }).filter(isPicked));
    if (!g.maps.length && !photos.length) continue;
    const [first, ...near] = g.maps, days = daysBetween(g.start, g.end) + 1, kicker = "Il n'y a pas que l'avion";
    const line = `${g.countries.length ? `${flags(g.countries)} · ` : ''}${days > 1 ? `${esc(formatDate(g.start))} → ${esc(formatDate(g.end))}` : esc(formatDate(g.start))}<span class="bk-sep"> · </span>${plural(days, 'jour', 'jours')} ${TRIP_BY[g.by][1]}`;
    const around = near.length ? [wayPage(near, g.title, near.length > 1 ? 'Sur place' : near[0].title)] : [];
    if (photos.length) { addTrip(g, photos, [kicker], line, [...(first ? [wayPage([first], g.title, 'Le trajet')] : []), ...around], ' bk-ground'); continue; }
    // No photo: its way is on its first page
    chapters.push({ title: g.title, start: g.start, facing: around, n: 0, max: 0, photoPages: () => [],
      opener: page('bk-opener bk-ground', `
        <div class="bk-kicker">${kicker}</div>
        <h2 class="bk-h">${esc(g.title)}</h2>
        <p class="bk-p">${line}</p>
        ${wayHTML(first, 340)}`) });
  }
  chapters.sort((a, b) => a.start.localeCompare(b.start));

  const firsts = R.newCountries.length || R.newAirports.length || R.newAirlines.length || R.newTypes.length ? page('', `
    <div class="bk-kicker">Pour la première fois</div>
    <div class="bk-list">
      ${R.newCountries.length ? `<div><b>${plural(R.newCountries.length, 'nouveau pays', 'nouveaux pays')}</b><span>${flags(R.newCountries)} ${R.newCountries.map(cc => esc(countryName(cc))).join(', ')}</span></div>` : ''}
      ${R.newAirports.length ? `<div><b>${plural(R.newAirports.length, 'nouvel aéroport', 'nouveaux aéroports')}</b><span>${R.newAirports.map(c => `${esc(c)} ${esc(city(c))}`).join(' · ')}</span></div>` : ''}
      ${R.newAirlines.length ? `<div><b>${plural(R.newAirlines.length, 'nouvelle compagnie', 'nouvelles compagnies')}</b><span>${R.newAirlines.map(esc).join(' · ')}</span></div>` : ''}
      ${R.newTypes.length ? `<div><b>${plural(R.newTypes.length, 'nouvel avion', 'nouveaux avions')}</b><span>${R.newTypes.map(esc).join(' · ')}</span></div>` : ''}
    </div>`) : '';

  // ── The end: the flights, the achievements, next year, the traveller of the year ──
  const next = R.next.length ? page('bk-nextpage', `
    <div class="bk-kicker">Et en ${R.Y + 1} ?</div>
    <p class="bk-p">Les prochains succès à ta portée :</p>
    <div class="bk-list bk-small">${R.next.map(x => `<div><b>${x.icon} ${esc(x.title)}</b><span>${esc(x.when)} · ${esc(x.sub)}</span></div>`).join('')}</div>`) : '';
  const closing = page('bk-closing', `
    <div class="bk-kicker">Cette année, tu étais</div>
    <h2 class="bk-h bk-hbig">${esc(R.profile.name)}</h2>
    <p class="bk-p">${esc(R.profile.line)}</p>
    <div class="bk-card">
      <div><b>${R.n}</b><small>vols</small></div><div><b>${fmtInt(R.km)}</b><small>km</small></div>
      <div><b>${R.countries.length}</b><small>pays</small></div><div><b>${R.newCountries.length}</b><small>nouveaux pays</small></div>
    </div>
    <p class="bk-p">À l'année prochaine ✈</p>`);

  // ── The order. Destination and favourites take two pages, or one when that makes the double pages fall right ──
  let inner = null;
  for (const place of [[...(dest ? [page('', dest)] : []), page('', favs(''))], [page('', dest + favs(' bk-gap'))]]) {
    const recap = [figures, compare, ...place, longest, stamps, firsts].filter(Boolean);
    const o = bookOrder([map, trips || recap.shift()], chapters.map(c => ({ ...c })), recap, logs, [...bookAchievements(R, page), ...(next ? [next] : [])], lines);
    if (!inner || o.fill < inner.fill) inner = o;   // the fewest pages for notes, and none in the middle if possible
  }
  // The page numbers: none on the title, as in a real book
  return [title.replace('<div class="bk-folio"></div>', ''), ...inner.pages, closing].map((h, i) => h.replace('<div class="bk-folio"></div>', `<div class="bk-folio">${i + 1}</div>`));
}
// The achievements of the year: each with its flight, the boxes ticked in the collections, and the counters of the logbook.
// A mystery achievement shows only its name: never its condition, nor the flight that would give it away.
function bookAchievements(R, page) {
  const E = R.earned, ticks = R.ticks || [], T = R.total;
  if (!E.length && !ticks.length && !T) return [];
  const card = b => {
    const f = b.f || b, mystery = b.kind === 'mystery';
    return `<div><i>${b.icon}</i><span><b>${b.approx ? '≈ ' : ''}${esc(b.title)}</b>${mystery ? '<small>Succès mystère</small>' : `${b.sub ? `<small>${esc(b.sub)}</small>` : ''}<em>${esc([f.date && formatDate(f.date), f.from && `${f.from} → ${f.to}`].filter(Boolean).join(' · '))}</em>`}</span></div>`;
  };
  const extras = `
    ${ticks.length ? `<div class="bk-kicker bk-gap">Cases cochées dans tes collections</div>
    <div class="bk-badges">${ticks.map(t => `<span>${t.icon} ${esc(t.name)} : ${esc(t.labels.join(', '))}</span>`).join('')}</div>` : ''}
    ${T ? `<div class="bk-kicker bk-gap">Au compteur, fin ${R.Y}</div>
    <div class="bk-card">
      <div><b>${fmtInt(T.flights)}</b><small>vols</small></div><div><b>${fmtInt(T.km)}</b><small>km</small></div>
      <div><b>${fmtInt(T.airports)}</b><small>aéroports</small></div><div><b>${fmtInt(T.countries)}</b><small>pays</small></div>
    </div>` : ''}`;
  // 10 achievements a page, two by two; fewer on the last page, which also has the boxes and the counters (heights in CSS pixels)
  const tall = E.some(b => b.kind !== 'mystery' && ((b.sub || '').length > 38 || b.title.length > 28)) ? 92 : 74;
  let tickRows = 0, room = 0;   // the lines of boxes, from the length of their texts
  ticks.forEach(x => { const w = Math.min(480, 52 + 6.5 * (x.name.length + 3 + x.labels.join(', ').length)); if (w > room) { tickRows++; room = 480; } room -= w; });
  const free = 480 - (ticks.length ? 52 + 36 * tickRows : 0) - (T ? 136 : 0), rows = h => 2 * Math.max(0, Math.floor(h / tall));
  const single = E.length <= rows(free - 34), n = single ? 1 : 1 + Math.max(1, Math.ceil((E.length - rows(free)) / 10));
  const last = single ? E.length : Math.min(rows(free), Math.floor(E.length / n)), per = single ? 0 : Math.ceil((E.length - last) / (n - 1));
  return Array.from({ length: n }, (_, k) => {
    const list = k < n - 1 ? E.slice(k * per, Math.min((k + 1) * per, E.length - last)) : E.slice(E.length - last);
    const wide = single && list.length <= 3 && list.length * 84 <= free - 34;   // few achievements: one a line, larger
    return page('bk-achpage', `
      <div class="bk-kicker">Tes succès et jalons ${R.Y}${n > 1 ? ` · ${k + 1}/${n}` : ''}</div>
      ${k ? '' : `<p class="bk-p">${E.length ? `<b>${plural(E.length, 'succès déverrouillé', 'succès déverrouillés')}</b> cette année` : 'Pas de nouveau succès cette année, mais le carnet avance.'}</p>`}
      ${list.length ? `<div class="bk-ach${wide ? '' : ' bk-ach2'}">${list.map(card).join('')}</div>` : ''}
      ${k === n - 1 ? extras : ''}`);
  });
}
// ─── The photos of a trip in the book: whole, never cropped, in the order of the album ───
// A page has one photo up to the edge of the paper, two photos one lower than the other, or a large one with two small ones.
// A photo marked « En grand » in the album is alone on its page, or the largest one: the pages change as little as possible for it. Sizes in CSS pixels, for a page of 624.
const PH = { side: 38, w: 548, top: 42, h: 520, gap: 10, perPage: 2.25 };
// One large photo and two small ones: the small ones in a column beside it, or in a row below it. What covers the page best
function bookTrio(big, a, b) {
  const g = PH.gap, k = 1 / (1 / a.r + 1 / b.r), t = a.r + b.r;
  const h = Math.min(PH.h, (PH.w - g + g * k) / (big.r + k)), col = (h - g) * k;
  const w = Math.min(PH.w, (PH.h - g + g / t) / (1 / big.r + 1 / t)), row = (w - g) / t;
  const beside = { h, w: h * big.r + g + col, big: [h * big.r, h], small: [[col, col / a.r], [col, col / b.r]], area: h * h * big.r + col * (h - g), ok: h * h * big.r > 1.1 * col * col / Math.min(a.r, b.r) };
  const below = { below: true, w, h: w / big.r + g + row, big: [w, w / big.r], small: [[row * a.r, row], [row * b.r, row]], area: w * w / big.r + row * row * t, ok: w * w / big.r > 1.1 * row * row * Math.max(a.r, b.r) };   // ok: the large one is the largest
  return beside.ok !== below.ok ? (beside.ok ? beside : below) : beside.area >= below.area ? beside : below;
}
// How to share the photos between the pages. n: the number of pages to start with; pages(n): the groups of photos for n pages.
// Each page has a cost (white left empty, a marked photo that is not large, the same kind of page again): the lowest sum wins.
function bookFit(list, facesMap) {
  const N = list.length, memo = new Map(), trios = [], marked = g => g.filter(x => x.big).length, SMALL = 100;   // SMALL: a marked photo made small, or a photo too small to see
  // A page of three, for a left and a right page: the large one is the marked one, else the first or the last, towards the edge of the book
  const trio = i => trios[i] ||= (() => {
    const g = list.slice(i, i + 3), at = g.findIndex(x => x.big), made = (at < 0 ? [0, 2] : [at]).map(k => { const [a, b] = g.filter((_, j) => j !== k); return { main: g[k], others: [a, b], ...bookTrio(g[k], a, b) }; });
    const [x, y = x] = made, close = x.ok === y.ok && Math.abs(x.area - y.area) < 0.05 * x.area, best = x.ok !== y.ok ? (x.ok ? x : y) : x.area >= y.area ? x : y, tiny = Math.min(...best.small.flat());
    // (a marked photo that would cover about half the page or less, often a wide one, is better alone)
    return { left: close ? x : best, right: close ? y : best, cost: 4 * (1 - best.area / (PH.w * PH.h)) + (best.ok ? 0 : at < 0 ? 0.5 : SMALL) + (tiny < 50 ? SMALL : tiny < 80 ? 2 : 0) + (at >= 0 && best.big[0] * best.big[1] < 0.55 * PH.w * PH.h ? 1.5 : 0) + SMALL * Math.max(0, marked(g) - 1) };
  })();
  const cost = (i, k) => {
    const g = list.slice(i, i + k);
    return k === 1 ? 0.5 : k === 2 ? ((g[0].r >= 1) === (g[1].r >= 1) && !marked(g) ? 0.5 : 1) + (marked(g) > 1 ? SMALL : 0) : trio(i).cost;
  };
  // The photos from i on, in n pages, after `run` pages of the kind `last`
  const best = (i, n, last, run) => {
    if (!n) return { cost: i === N ? 0 : Infinity };
    if (N - i < n || N - i > 3 * n) return { cost: Infinity };
    const key = `${i},${n},${last},${run}`;
    if (!memo.has(key)) {
      let out = { cost: Infinity };
      for (let k = 1; k <= Math.min(3, N - i); k++) {
        const again = k === last ? Math.min(3, run + 1) : 1, c = cost(i, k) + [0, 0, 0.2, 1][again] - (facesMap && !i && k === 1 ? 0.4 : 0) + best(i + k, n - 1, k, again).cost;
        if (c < out.cost) out = { cost: c, k, again };
      }
      memo.set(key, out);
    }
    return memo.get(key);
  };
  let n = Math.ceil(N / PH.perPage);
  while (n < N && best(0, n, 0, 0).cost >= SMALL) n++;
  return { n, max: N, pages: n => {
    const out = [];
    for (let i = 0, last = 0, run = 0; n; n--) { const { k, again } = best(i, n, last, run); out.push(k === 3 ? trio(i) : { photos: list.slice(i, i + k) }); i += k; last = k; run = again; }
    return out;
  } };
}
const bookImg = (p, x, y, w, h) => `<img src="${p.url}" alt="" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px">`;
// The photos of a page, on the left or on the right of the book
function bookPhotoPage(g, left, title) {
  const S = BOOK_SIDE, { side, w: W, gap } = PH, name = `<div class="bk-folio bk-cap">${esc(title)}</div>`;
  const page = (body, foot = name) => `<div class="bk-page bk-photos">${body}${foot}</div>`;
  if (g.left) {   // three
    const shape = g[left ? 'left' : 'right'], { main, others: [a, b], below } = shape, first = left, [bw, bh] = shape.big, [[aw, ah], [cw, ch]] = shape.small;
    const x = (S - shape.w) / 2, y = PH.top + (PH.h - shape.h) / 2;
    if (below) { const ty = first ? y : y + ah + gap, sy = first ? y + bh + gap : y; return page(bookImg(main, x, ty, bw, bh) + bookImg(a, x, sy, aw, ah) + bookImg(b, x + aw + gap, sy, cw, ch)); }
    const bx = first ? x : x + aw + gap, sx = first ? x + bw + gap : x;
    return page(bookImg(main, bx, y, bw, bh) + bookImg(a, sx, y, aw, ah) + bookImg(b, sx, y + ah + gap, cw, ch));
  }
  const [a, b] = g.photos;
  if (!b) {   // alone: an upright one up to the top, the bottom and the outer edge; a wide one up to the top and both sides
    const w = Math.min(S, S * a.r), h = w / a.r, white = S - w, y = a.r > 1.6 ? (S - h) / 2 - 12 : 0;
    const upright = white >= 100 ? `<div class="bk-cap bk-upright" style="${left ? 'right' : 'left'}:${BOOK_ART.bleed}px;width:${(white - BOOK_ART.bleed).toFixed(1)}px"><span>${esc(title)}</span></div>` : '';
    return page(bookImg(a, left ? 0 : white, y, w, h), white > 1 ? upright : S - y - h > 64 ? name : '');
  }
  // Two: the second one lower, on a block of color that goes to the outer edge
  const block = `<div class="bk-block" style="${left ? 'left:0;right:120px' : 'left:120px;right:0'}"></div>`, wideA = a.r >= 1, wideB = b.r >= 1;
  const two = (aw, bw, ay, by) => { const ah = aw / a.r, bh = bw / b.r, x = ay + ah < by ? side : (S - aw - bw - 12) / 2; return page(block + bookImg(a, x, ay, aw, ah) + bookImg(b, S - x - bw, by, bw, bh)); };
  if (a.big !== b.big || wideA !== wideB) {   // a large one (the marked one, else the upright one) and a small one: beside it, or below a wide one
    const isA = a.big !== b.big ? a.big : !wideA, [p, o] = isA ? [a, b] : [b, a];
    const w = p.r < 1 ? Math.min(340, 440 * p.r) : Math.min(W, 340 * p.r), h = w / p.r, most = Math.sqrt(0.6 * w * h * o.r);   // the small one: 6/10 of the large one at most
    const v = p.r < 1 ? Math.min(W - 12 - w, 440 * o.r, most) : Math.min(W, (500 - h) * o.r, most), vh = v / o.r;
    return p.r < 1 ? (isA ? two(w, v, 64, 528 - vh) : two(v, w, 64, 528 - h)) : isA ? two(w, v, 50, 62 + h) : two(v, w, 50, 62 + vh);
  }
  if (wideA) { const h = Math.min(246, 430 / Math.max(a.r, b.r)), y = 52 + (246 - h); return two(h * a.r, h * b.r, y, y + h + 12); }
  const h = Math.min(352, (W - 12) / (a.r + b.r)), y = 64 + (352 - h) / 2;
  return two(h * a.r, h * b.r, y, y + 112);
}
// The first page of a trip: a photo up to the edges, with the title in white. Over the top left corner of an upright photo, above a wide one
function bookOpener(p, title, kicker, line, cls) {
  const S = BOOK_SIDE, w = Math.min(S, S * p.r), h = w / p.r, above = S - h >= 140, strip = S - w - BOOK_ART.bleed;
  const size = above ? Math.max(26, Math.min(40, 1050 / title.length)) : Math.min(31, 350 / Math.max(...title.split(/\s+/).map(x => x.length)));
  return `<div class="bk-page bk-opener bk-photo-open${cls}">${bookImg(p, S - w, S - h, w, h)}
    <div class="bk-title-${above ? `band" style="height:${(S - h - BOOK_ART.bleed).toFixed(1)}px` : 'box'}"><div class="bk-kicker">${kicker.map(esc).join(above ? ' ' : '<br>')}</div><h2 class="bk-h" style="font-size:${size.toFixed(1)}px">${esc(title)}</h2><p class="bk-p">${line}</p></div>
    ${strip >= 50 ? `<div class="bk-strip" style="width:${strip.toFixed(1)}px"><div class="bk-folio"></div></div>` : ''}</div>`;
}
// The order of the pages between the title and the last page: recap, trip, recap, trip... A trip is never cut: its opening photo on
// the left, facing its flights, then its map and all its photos. Between two trips comes a double page of recap, or a
// single page facing the last photo when the trip ends on a left page. The rest goes to the end, with the flights of the year.
// Three things always start on a left page: a trip, the table of the flights, and the achievements with next year beside them
// (news). So each part has an even number of pages. The total fits CEWE's count (26, then by 4).
// The photos of a trip (c) take n pages, and one more when it helps, until each has its own page (max)
function bookOrder(open, chapters, recap, logs, news, lines) {
  const spare = c => c.max - c.n, len = c => 1 + c.facing.length + c.n, sum = f => chapters.reduce((t, c) => t + f(c), 0);
  // q: the recap pages after each trip. Too few of them: one page after the shortest trips, then none
  const gaps = chapters.slice(0, -1), end = chapters[chapters.length - 1], free = c => len(c) % 2 === 0 || spare(c) > 0;
  chapters.forEach(c => { c.q = 0; });
  gaps.forEach(c => { c.q = free(c) ? 2 : 1; });
  while (sum(c => c.q) > recap.length) {
    const list = [...gaps].sort((a, b) => len(a) - len(b));
    const one = list.find(c => c.q === 2 && len(c) % 2) || list.find(c => c.q === 2 && spare(c));
    if (one) one.q = 1;
    else { const c = list.find(x => x.q && free(x)) || list.find(x => x.q > 1); if (!c) break; c.q = 0; }
  }
  gaps.forEach(c => { if ((len(c) + c.q) % 2) c.n++; });
  // More of them than needed: two at a time where there are the fewest, the opening and the end included
  const alone = logs.length % 2, last = logs.length + news.length;
  let more = 0, rest = 0, extra = Math.max(0, recap.length - sum(c => c.q));
  while (extra >= 2) {
    const c = gaps.length ? gaps.reduce((a, b) => (b.q < a.q ? b : a)) : null, least = Math.min(open.length + more, last + rest, c ? c.q : 1e9);
    if (c && c.q === least) c.q += 2; else if (open.length + more === least) more += 2; else rest += 2;
    extra -= 2;
  }
  rest += extra;
  // After the last trip: what is left of the recap, then the flights when they take a single page
  let odd = ((end ? len(end) : 0) + rest + alone) % 2;
  if (odd && end && spare(end)) { end.n++; odd = 0; }
  const oddNews = news.length % 2;
  // CEWE's count: two more pages for the photos of the trip that has the most on each page, else pages for notes at the end
  const short = n => n < BOOK.minPages || (n - BOOK.minPages) % BOOK.step;
  const total = () => 2 + open.length + more + sum(c => len(c) + c.q) + rest + odd + last + oddNews;
  while (short(total())) { const c = chapters.filter(x => spare(x) > 1).sort((a, b) => b.max / b.n - a.max / a.n)[0]; if (!c) break; c.n += 2; }
  const left = [...recap], pages = [...open, ...left.splice(0, more)];
  let fill = 0; const notes = (cost = 1) => { fill += cost; return lines('Notes'); };   // in the middle of the book, one counts for three
  chapters.forEach(c => { pages.push(c.opener, ...c.facing, ...c.photoPages(c.n)); for (let k = 0; k < c.q; k++) pages.push(left.shift() || notes(3)); });
  pages.push(...left);
  if (alone) pages.push(...logs);
  if (odd) pages.push(notes(3));
  if (!alone) pages.push(...logs);
  pages.push(...news);
  if (oddNews) pages.push(notes());
  while (short(pages.length + 2)) pages.push(notes());
  return { pages, fill };
}
// The cover, in one piece: the back, the spine, the front. The spine and the 9 mm that fold on each side stay white,
// like the pages: the photos start after the fold, and a small shift in production does not show.
// The title is in a white band under the photo, never over a face. Without a photo, the title has the whole front.
// CEWE prints its bar code at the bottom of the back: the text stays above it.
async function bookCover(R, pages) {
  const photos = R.chapters.flatMap(c => c.items).filter(x => x.kind === 'photo');
  const bg = R.bgIntro || R.bgOutro || photos[0], bgBack = R.bgOutro && R.bgOutro !== bg ? R.bgOutro : [...photos].reverse().find(x => x !== bg);
  const [url, urlBack] = await Promise.all([bg, bgBack].map(x => (x ? bookURL(x).catch(() => null) : null)));
  const plane = `<svg viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg>`, img = u => (u ? `<img class="bk-cover-img" src="${u}" alt="">` : '');
  return `<div class="bk-page bk-sheet" style="--spine:${bookSpine(pages)}">
    <div class="bk-board bk-back">${img(urlBack)}${urlBack ? `<div class="bk-back-shade"></div><div class="bk-back-foot">${plane} Le Grand Cirque · ${R.Y} · ${esc(R.who)}</div>`
    : `<div class="bk-back-in">${plane}<div class="bk-back-name">Le Grand Cirque</div><div class="bk-kicker">${esc(R.who)} · ${R.Y}</div></div>`}</div>
    <div class="bk-spine"><div><span>Le Grand Cirque</span><span>${esc(R.who)} · ${R.Y}</span></div></div>
    <div class="bk-board bk-cover${url ? ' bk-band' : ''}">${img(url)}
      <div class="bk-cover-in">${url ? '' : `<div class="bk-brand">${plane} Le Grand Cirque</div>`}
        <div class="bk-year">${R.Y}</div><h1 class="bk-h">Ton année en vol</h1><div class="bk-kicker">${url ? 'Le Grand Cirque · ' : ''}${esc(R.who)}</div></div></div></div>`;
}

async function recapMakeBook(opts = {}) {
  if (!RC || RC.making) return null;
  RC.making = true; RC.cancelMaking = false; RC.film = false;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.audio?.pause(); RC.vid.pause();
  const el = RC.el, R = RC.R;
  el.insertAdjacentHTML('beforeend', `<div class="rc-making"><div class="rc-making-box"><b>Fabrication du livre</b>
    <span class="rc-making-p">Préparation…</span><i class="rc-making-bar"><u></u></i>
    <div class="rc-making-btns"><button type="button" data-mk="cancel">Annuler</button></div></div></div>`);
  const ui = el.querySelector('.rc-making');
  const say = (txt, frac) => { ui.querySelector('.rc-making-p').textContent = txt; if (frac != null) ui.querySelector('.rc-making-bar u').style.width = `${Math.round(frac * 100)}%`; };
  ui.querySelector('[data-mk="cancel"]').onclick = e => { e.stopPropagation(); RC.cancelMaking = true; };
  const check = () => { if (!RC || RC.cancelMaking) throw new Error('cancel'); };
  const stage = document.createElement('div'); stage.className = 'bk-stage'; document.body.appendChild(stage);
  let result = null;
  try {
    await Promise.all([needLib(HTML2IMG_URL, 'htmlToImage'), needLib(JSPDF_URL, 'jspdf')]);
    await document.fonts.ready;
    const fontEmbedCSS = await filmFonts();
    await sheetsRead;
    if (!R.frozen) R.ways = recapWays(R.Y);   // the sheets may have come after the recap was opened
    const inner = await bookPages(R), cover = await bookCover(R, inner.length);
    if (inner.length > BOOK.maxPages) throw new Error(`${inner.length} pages, et ${BOOK.maxPages} au maximum : retire des photos de l'album`);
    const small = bookSmall(inner, cover).size, list = inner.slice(0, opts.limit || 1e9), k = BOOK.dpi / 25.4, art = BOOK_ART.page / BOOK.mm, r = k / art;   // art: CSS pixels in a mm
    // The picture of a page or of the cover, at 300 dots per inch
    const draw = async (html, i) => {
      check();
      say(i < list.length ? `Page ${i + 1} sur ${list.length}` : 'La couverture', i / (list.length + 1));
      stage.innerHTML = html;
      const pg = stage.firstElementChild;
      await Promise.all([...pg.querySelectorAll('img')].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
      bookPrep(pg);
      return htmlToImage.toCanvas(pg, { pixelRatio: r, width: pg.offsetWidth, height: pg.offsetHeight, ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }) });
    };
    // A part of a picture (in mm), as another one: the exact size asked by the printer
    const part = (from, x, y, w, h, scale = k) => {
      const c = document.createElement('canvas'), [fw, fh] = from.mm || [from.width / k, from.height / k]; c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      c.getContext('2d').drawImage(from, -x * scale, -y * scale, fw * scale, fh * scale); return c;
    };
    const box = (pdf, l, t, rg, b, w, h) => {   // where the page is cut
      const f = 72 / 25.4; pdf.internal.getCurrentPageInfo().pageContext.trimBox = { bottomLeftX: l * f, bottomLeftY: b * f, topRightX: (w - rg) * f, topRightY: (h - t) * f };
    };
    const newPDF = (w, h) => new jspdf.jsPDF({ unit: 'mm', format: [w, h], orientation: w > h ? 'landscape' : 'portrait', compress: true });
    const w = BOOK.mm + BOOK.bleed, h = BOOK.mm + 2 * BOOK.bleed, pdf = newPDF(w, h), edge = BOOK_ART.bleed / art, thumbs = [];
    const thumb = c => c.toDataURL('image/jpeg', 0.8), tk = (opts.thumbSize || 300) / BOOK.mm;
    for (let i = 0; i < list.length; i++) {
      const canvas = await draw(list[i], i), right = i % 2 === 0;   // page 1 is on the right: the spine is on its left
      if (i) pdf.addPage([w, h], 'portrait');
      pdf.addImage(part(canvas, right ? edge : edge - BOOK.bleed, edge - BOOK.bleed, w, h).toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, w, h, undefined, 'FAST');
      box(pdf, right ? 0 : BOOK.bleed, BOOK.bleed, right ? BOOK.bleed : 0, BOOK.bleed, w, h);
      if (opts.thumbs) thumbs.push(thumb(part(canvas, edge, edge, BOOK.mm, BOOK.mm, tk)));
    }
    const board = BOOK.mm + BOOK.coverMore, cb = BOOK.coverBleed, cw = 2 * board + bookSpine(inner.length) + 2 * cb, ch = board + 2 * cb;
    const sheet = await draw(cover, list.length), pdfCover = newPDF(cw, ch);
    sheet.mm = [cw, ch];   // its exact size: the browser rounds it to a whole pixel
    pdfCover.addImage(part(sheet, 0, 0, cw, ch).toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, cw, ch, undefined, 'FAST');
    box(pdfCover, cb, cb, cb, cb, cw, ch);
    if (opts.thumbs) opts.thumbs.push(thumb(part(sheet, cw - cb - board, cb, board, board, tk * BOOK.mm / board)), ...thumbs, thumb(part(sheet, cb, cb, board, board, tk * BOOK.mm / board)));   // front, pages, back
    say('Finition du fichier…', 1);
    result = { pages: pdf.output('blob'), cover: pdfCover.output('blob') };
    if (!opts.silent) {
      const name = `Le Grand Cirque - ${R.Y} - ${R.who} - livre 21x21`, files = [['pages', 'Les pages'], ['cover', 'La couverture']].map(([id, label]) => ({
        id, label, file: new File([result[id]], `${name} - ${id === 'pages' ? 'pages' : 'couverture'}.pdf`, { type: 'application/pdf' }) }));
      const canShare = !!navigator.canShare?.({ files: files.map(f => f.file) });
      ui.querySelector('.rc-making-box b').textContent = '📖 Livre prêt';
      say(`${list.length} pages (${(result.pages.size / 1048576).toFixed(1)} Mo) et la couverture (${(result.cover.size / 1048576).toFixed(1)} Mo). Enregistre les deux fichiers, puis envoie-les à CEWE : format Kvadratisk, hardcover, papier Digitaltrykk standard.${small ? ` ${plural(small, 'photo est petite', 'photos sont petites')} pour le papier : l'album dit ${small > 1 ? 'lesquelles' : 'laquelle'}.` : ''}`, 1);
      ui.querySelector('.rc-making-btns').innerHTML = `${files.map(f => `<button type="button" data-mk="${f.id}">⬇ ${f.label}</button>`).join('')}${canShare ? '<button type="button" data-mk="share">↗ Partager</button>' : ''}<button type="button" data-mk="send">Page d'envoi de CEWE</button><button type="button" data-mk="close">Fermer</button>`;
      await new Promise(done => {
        files.forEach(f => { ui.querySelector(`[data-mk="${f.id}"]`).onclick = e => { e.stopPropagation(); download(f.file, f.file.name); showToast(`📖 ${f.label} : fichier enregistré dans Téléchargements.`); }; });
        const sh = ui.querySelector('[data-mk="share"]');
        if (sh) sh.onclick = e => { e.stopPropagation(); navigator.share({ files: files.map(f => f.file), title: `Mon année en vol ${R.Y}` }).catch(() => {}); };
        ui.querySelector('[data-mk="send"]').onclick = e => { e.stopPropagation(); window.open(BOOK_SEND, '_blank', 'noopener'); };
        ui.querySelector('[data-mk="close"]').onclick = e => { e.stopPropagation(); done(); };
        const iv = setInterval(() => { if (!RC || RC.el !== el || !el.contains(ui)) { clearInterval(iv); done(); } }, 500);
      });
    }
  } catch (e) {
    if (e.message !== 'cancel') showToast(`Le livre n'a pas pu être fabriqué : ${e.message || e}`, true);
    else showToast('Fabrication annulée.');
  } finally {
    stage.remove(); ui.remove();
    if (RC && RC.el === el) { RC.making = false; RC.cancelMaking = false; recapGo(Math.max(0, RC.i)); }
  }
  return result;
}
// The pages of the book, ready for their picture (as for the video)
function bookPrep(root) {
  keepLines(root.querySelectorAll('*'));
  root.querySelectorAll('svg').forEach(keepSVG);
}

function closeRecap() {
  if (!RC) return;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  if (RC.audio) { RC.audio.pause(); RC.audio.removeAttribute('src'); }
  RC.vid.pause(); RC.vid.removeAttribute('src');
  RC.ac?.close().catch(() => {});
  if (RC.making) RC.cancelMaking = true;
  RC.el.querySelector('.rc-mute')?.remove();
  RC.el.classList.remove('rc-film');
  RC.el.classList.remove('open');
  document.body.style.overflow = '';
  RC = null;
}
// The summary as a picture (story format, 1080 × 1920): shared from the phone, saved on a computer
async function recapShare() {
  if (!RC) return;
  const R = RC.R, W = 1080, H = 1920;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#6b1f6e'); gr.addColorStop(0.6, '#1f1147'); gr.addColorStop(1, '#0b0714');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const bg = R.bgOutro || R.bgIntro;
  if (bg) {
    try {
      const img = await new Promise(async (res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = await mediaURL(bg); });
      const k = Math.max(W / img.width, H / img.height);
      g.globalAlpha = 0.38; g.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k); g.globalAlpha = 1;
      const sh = g.createLinearGradient(0, 0, 0, H); sh.addColorStop(0, 'rgba(11,7,20,.55)'); sh.addColorStop(0.4, 'rgba(11,7,20,.15)'); sh.addColorStop(1, 'rgba(11,7,20,.8)');
      g.fillStyle = sh; g.fillRect(0, 0, W, H);
    } catch (e) { /* no background */ }
  }
  const serif = getComputedStyle(document.documentElement).getPropertyValue('--serif') || 'Georgia, serif';
  const sans = getComputedStyle(document.documentElement).getPropertyValue('--sans') || 'sans-serif';
  g.textAlign = 'center'; g.fillStyle = '#fff';
  g.font = `700 34px ${sans}`; g.fillText(`${R.who.toUpperCase()} · ${R.rankName.toUpperCase()}`, W / 2, 230);
  const yg = g.createLinearGradient(240, 0, 840, 0); yg.addColorStop(0, '#ffd27a'); yg.addColorStop(1, '#e0573a');
  g.fillStyle = yg; g.font = `800 300px ${serif}`; g.fillText(String(R.Y), W / 2, 540);
  g.fillStyle = '#fff'; g.font = `700 76px ${serif}`; g.fillText('Mon année en vol', W / 2, 660);
  const cells = [[R.n, 'vols'], [fmtInt(R.km), 'km'], [R.countries.length, 'pays'], [R.newCountries.length, 'nouveaux pays']];
  cells.forEach(([v, l], i) => {
    const x = 120 + (i % 2) * 440, y = 760 + Math.floor(i / 2) * 260;
    g.fillStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(x, y, 400, 220, 34); g.fill();
    g.fillStyle = '#fff'; g.font = `800 96px ${serif}`; g.fillText(String(v), x + 200, y + 125);
    g.font = `500 36px ${sans}`; g.globalAlpha = 0.85; g.fillText(l, x + 200, y + 180); g.globalAlpha = 1;
  });
  [[R.dests[0]?.[0] || '–', 'destination de l\'année', 1300], [R.profile.name, 'profil de l\'année', 1560]].forEach(([v, l, y]) => {
    g.fillStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(120, y, 840, 220, 34); g.fill();
    g.fillStyle = '#fff'; g.font = `800 72px ${serif}`; g.fillText(String(v), W / 2, y + 115);
    g.font = `500 36px ${sans}`; g.globalAlpha = 0.85; g.fillText(l, W / 2, y + 175); g.globalAlpha = 1;
  });
  g.font = `500 30px ${sans}`; g.globalAlpha = 0.7; g.fillText('Le Grand Cirque', W / 2, H - 50); g.globalAlpha = 1;
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  const file = new File([blob], `le-grand-cirque-${R.Y}-${carnet}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: `Mon année en vol ${R.Y}` }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  download(blob, file.name);
  showToast('🖼 Image du récap enregistrée.');
}
document.addEventListener('keydown', e => {
  if (!RC || RC.making) return;
  if (e.key === 'Escape') { e.preventDefault(); closeRecap(); }
  else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); recapGo(RC.i + 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); recapGo(RC.i - 1); }
});

// The way in: a banner on the passport, for the years that have a recap
// The photos of a recap, from the album (they stay free to change, even in a frozen recap)
function recapAlbumPart(Y) {
  return {
    chapters: yearTrips(Y).map(t => ({ title: t.title, start: t.start, end: t.end, countries: t.countries, flights: t.flights, items: tripItems(t).filter(isPicked) })).filter(c => c.items.length),
    bgIntro: album.items.find(x => x.role?.[carnet] === 'intro'), bgOutro: album.items.find(x => x.role?.[carnet] === 'outro')
  };
}

// The maps of the trips, for the recap and the printed book, as plain data that a frozen recap keeps. A trip of three places or more has its
// main map. A shorter one also has the plan of its town or its surroundings, as in the Voyages tab: two maps at most.
// ground: the trips made without a flight
const WAY_PLACES = 3;
function recapWays(Y) {
  const pack = l => l.map(shape => shape.map(encodeLine).join(' '));
  const keep = (title, { marks, lines, frame, plan: p }, roads) => {
    const [x0, x1, y0, y1] = mapBounds(frame);
    return { title, marks, lines: lines.map(l => ({ cls: l.cls, line: encodeLine(l.pts) })), frame: [unmerc(x0, y0), unmerc(x1, y1)], osm: p ? 'Carte' : roads.some(r => r.by !== 'boat') ? 'Route' : '',
      plan: p && { box: p.box, water: pack(p.water), parks: pack(p.parks), rivers: pack(p.rivers), streets: pack(p.streets) } };
  };
  const maps = s => {
    const places = [...new Set(s.stops.map(x => x.place))], out = hasRoadMap(s) ? [keep(places.join(' et '), roadMapData(s), mainRoads(s))] : [];
    if (places.length < WAY_PLACES) (isTownTrip(s) ? [planStop(s, s.stops[0])] : s.stops).forEach(x => {
      if (x.plan && townPlan(s, x).length) out.push(keep(x.place, townMapData(s, x), []));
      if (x.around && aroundMarks(s, x).length) out.push(keep(`Autour ${ofName(x.place)}`, aroundMapData(s, x), []));
    });
    return out.slice(0, 2);
  };
  return {
    maps: yearTrips(Y).map(t => ({ t, s: sheetOf(t) })).filter(({ s }) => s).map(({ t, s }) => ({ start: t.start, end: t.end, maps: maps(s) })).filter(x => x.maps.length),
    ground: groundTrips(Y).map(t => ({ id: t.sheetId, title: t.title, start: t.start, end: t.end, by: t.sheet.by, countries: t.countries, maps: maps(t.sheet) }))
  };
}
// The fine coasts of the maps of the recap and of the book, as rings of [lon, lat] (coasts.js); without them, the ones of the site
const COASTS_URL = 'coasts.js';
let fineCoasts = null;
const loadCoasts = () => needLib(COASTS_URL, 'COASTS').then(() => { fineCoasts = fineCoasts || window.COASTS.map(l => decodeLine(l).map(([lat, lon]) => [lon * 100, lat * 100])); }).catch(() => {});
// Such a map, drawn: the data of tripMapSVG again
const wayMapSVG = (m, W, H, label) => tripMapSVG({ coasts: fineCoasts, lines: m.lines.map(l => ({ cls: l.cls, pts: decodeLine(l.line) })), marks: m.marks, frame: m.frame, plan: readPlan(m.plan) }, W, H, label);

// ─── Frozen recaps: from 15 January, the recap of the year before is kept as it was ───
// recaps/<year>-<logbook>.json in the data repository holds every figure and text of the recap (flights, map, comparison,
// records, next year, rank, maps of the trips). The recap, its video and its book are then made from it, whatever changes in the code or
// the data later. Only the photos still come from the album. To make a frozen recap again: delete its file.
const RECAP_FREEZE_DAY = '01-15';
const recapFile = (Y, who = carnet) => `recaps/${Y}-${who}.json`;
const frozenRecaps = {};   // 'logbook|year' -> the snapshot, or null when there is none
// The snapshot of a recap: plain data only
function recapSnapshot(R) {
  const fl = f => ({ id: f.id, date: f.date, from: f.from, to: f.to, airline: f.airline || '', flightNumber: f.flightNumber || '', aircraftType: f.aircraftType || '',
    departureTime: f.departureTime || '', arrivalTime: f.arrivalTime || '', schedDep: f.schedDep || '', distKm: f.distKm || getDistance(f.from, f.to), durationMin: durMinutes(f) });
  return {
    schema: 1, frozen: todayISO(), carnet, Y: R.Y, who: R.who, rank: R.rank, rankName: R.rankName,
    n: R.n, km: R.km, mins: R.mins, home: R.home, countries: R.countries,
    dests: R.dests, destCodes: Object.fromEntries(R.dests.map(([c]) => [c, R.destCode(c)])),
    newCountries: R.newCountries, newAirports: R.newAirports, newAirlines: R.newAirlines, newTypes: R.newTypes,
    airlines: R.airlines, types: R.types, people: R.people, trips: R.trips, profile: R.profile,
    earned: R.earned.map(b => ({ icon: b.icon, title: b.title, date: b.f?.date || '', ...(b.kind === 'mystery' ? { kind: 'mystery' } : { sub: b.sub || '', from: b.f?.from || '', to: b.f?.to || '', approx: !!b.approx }) })),
    ticks: R.ticks, total: R.total, ways: R.ways,
    compare: R.compare, records: R.records, next: R.next,
    flights: R.flights.map(fl), longest: fl(R.longest)
  };
}
function recapFromSnapshot(snap) {
  return { ...snap, destCode: c => snap.destCodes?.[c], ...recapAlbumPart(snap.Y) };
}
// The frozen recap of a year: the snapshot, null when there is none, undefined when it could not be read
async function frozenRecap(Y) {
  if (Y >= +todayISO().slice(0, 4)) return null;
  const k = `${carnet}|${Y}`;
  if (!(k in frozenRecaps)) {
    try { frozenRecaps[k] = (await readDataFile(recapFile(Y))).doc || null; } catch (e) { return undefined; }
  }
  return frozenRecaps[k];
}
async function recapFor(Y) {
  const snap = await frozenRecap(Y);
  await sheetsRead;   // the titles and the maps of the trips
  return snap ? recapFromSnapshot(snap) : recapData(Y);
}
// After each loading: freeze the recaps whose 15 January has come (each logbook when it is opened)
let freezing = false;
async function recapFreezeDue() {
  if (freezing || !cfg || DEMO) return;
  freezing = true;
  const who = carnet;
  try {
    const t = todayISO(), y = +t.slice(0, 4);
    for (const Y of recapYears()) {
      if (Y >= y || t < `${Y + 1}-${RECAP_FREEZE_DAY}` || !flights.some(f => f.date.startsWith(String(Y)))) continue;
      if ((await frozenRecap(Y)) !== null) continue;   // already frozen, or not readable now: next time
      if (!albumLoaded) await loadAlbum();
      if (!(await sheetsRead)) return;   // the trips could not be read: their maps would be missing for good
      if (carnet !== who) return;
      const R = recapData(Y);
      const kept = album.ranks?.[String(Y)]?.[carnet];
      if (kept != null) { R.rank = kept; R.rankName = RANK_NAMES()[kept]; }
      const snap = recapSnapshot(R);
      await queue(() => putFile(recapFile(Y, who), utf8ToB64(JSON.stringify(snap, null, 2) + '\n'), `Récap ${Y} figé (${CARNETS[who].label})`));
      frozenRecaps[`${who}|${Y}`] = snap;
    }
  } catch (e) { /* tried again at the next opening */ } finally { freezing = false; }
}

// The rank shown in a recap is the one at the end of its year: kept in album.json while the year runs,
// so a later rank does not change an old recap
function recapKeepRank(R) {
  const key = String(R.Y), kept = album.ranks?.[key]?.[carnet];
  if (todayISO().slice(0, 4) === key) {
    if (albumLoaded && kept !== R.rank) {
      album.ranks = { ...(album.ranks || {}), [key]: { ...(album.ranks?.[key] || {}), [carnet]: R.rank } };
      saveAlbum(`Récap ${key} : rang de l'année`).catch(() => {});
    }
  } else if (kept != null) { R.rank = kept; R.rankName = RANK_NAMES()[kept]; }
}
function recapBanner() {
  const years = recapYears().filter(Y => flights.some(f => f.date.startsWith(String(Y))));
  const Y = years.pop();
  if (!Y) return '';
  const older = years.length ? `<div class="rc-older">Récaps précédents : ${years.reverse().map(y => `<button type="button" onclick="openRecap(${y})">${y}</button>`).join('')}</div>` : '';
  return `<div class="rc-launch-row"><button type="button" class="rc-launch" onclick="openRecap(${Y})"><span class="rc-launch-y">${Y}</span><span><b>Ton année en vol</b><small>Le récap de ${Y}, en quelques écrans</small></span><i aria-hidden="true">▶</i></button>
    <button type="button" class="rc-album-btn" onclick="openAlbum()" title="Photos et vidéos des récaps">📷<small>Photos</small></button></div>${older}`;
}

// ═══════════════════════════════════════
//  ANALYTICS
// ═══════════════════════════════════════
let yearMode = 'flights';   // what the year chart shows: flights, km or hours

// Statistics: the same sections for every logbook. With a history (Arnaud), the flights of the history count too.
// A section that needs a date, a month, an aircraft or a seat uses only the flights where it is known,
// and says how many they are: nothing is placed at random.
const DIST_BUCKETS = [[0, 500, 'moins de 500'], [500, 1000, '500 à 1,000'], [1000, 2500, '1,000 à 2,500'], [2500, 5000, '2,500 à 5,000'], [5000, 10000, '5,000 à 10,000'], [10000, Infinity, 'plus de 10,000']];
const HAULS = [['court', 'Court-courrier', 'moins de 1,500 km', 0, 1500, 'var(--accent)'], ['moyen', 'Moyen-courrier', '1,500 à 4,000 km', 1500, 4000, 'var(--yellow)'], ['long', 'Long-courrier', 'plus de 4,000 km', 4000, Infinity, 'var(--passport)']];
const MONTHS_SHORT = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];

function renderAnalytics() {
  charts.forEach(c => c.destroy());
  charts = [];
  const container = $('charts-container');
  const hist = hasHistory();
  if (!flights.length && !hist) {
    container.innerHTML = '<div class="empty-state"><div class="emoji">📊</div><p>Ajoute des vols pour voir les statistiques.</p></div>';
    return;
  }
  const T = logTotals();
  const legs = T.legs;
  const pct = (x, t) => t ? Math.round(x / t * 100) : 0;
  // "known for X flights out of Y", only when some are missing
  const cov = (x, what) => x < T.n ? `<p class="muted st-cov">${what} pour ${fmtInt(x)} vols sur ${fmtInt(T.n)}.</p>` : '';

  // Flight time: the real one when known, else estimated from the distance
  let estimated = 0;
  const minsOf = f => { if (f.durationMin > 0) return f.durationMin; estimated++; return estFlightMin(f.distKm || 0); };
  let totalMins = flights.reduce((s, f) => s + minsOf(f), 0);
  routes.forEach(r => { totalMins += r.count * estFlightMin(r.distKm); estimated += r.count; });

  // Per year: detailed flights, and flights of the history whose year is remembered
  const byYear = {};
  const addYear = (y, n, km, mins) => { const Y = byYear[y] = byYear[y] || { flights: 0, km: 0, hours: 0 }; Y.flights += n; Y.km += km; Y.hours += mins / 60; };
  flights.forEach(f => addYear(f.date.slice(0, 4), 1, f.distKm || 0, f.durationMin > 0 ? f.durationMin : estFlightMin(f.distKm || 0)));
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) addYear(String(k.year), k.n, k.n * r.distKm, k.n * estFlightMin(r.distKm)); }));
  const ys = Object.keys(byYear).map(Number);
  const years = [];
  if (ys.length) for (let y = Math.min(...ys); y <= Math.max(...ys); y++) years.push(String(y));
  const withYear = Object.values(byYear).reduce((s, Y) => s + Y.flights, 0);

  // Per month: detailed flights, and remembered flights whose month is known
  const byMonth = Array(12).fill(0);
  flights.forEach(f => { byMonth[+f.date.slice(5, 7) - 1]++; });
  memoryTrips.forEach(t => t.legs.forEach(l => { const m = l.date ? +l.date.slice(5, 7) : l.month; if (m) byMonth[m - 1]++; }));
  const withMonth = byMonth.reduce((s, n) => s + n, 0);
  const maxMonth = Math.max(...byMonth), topMonth = byMonth.indexOf(maxMonth);

  const buckets = DIST_BUCKETS.map(([lo, hi]) => legs.filter(l => l.km >= lo && l.km < hi).reduce((s, l) => s + l.n, 0));
  const maxB = Math.max(...buckets), topB = buckets.indexOf(maxB);
  const hauls = HAULS.map(([k, name, range, lo, hi, color]) => {
    const ls = legs.filter(l => l.km >= lo && l.km < hi);
    return { k, name, range, color, n: ls.reduce((s, l) => s + l.n, 0), km: ls.reduce((s, l) => s + l.n * l.km, 0) };
  });

  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const passages = airportPassages();
  const byCountry = {};
  Object.entries(passages).forEach(([c, n]) => { const cc = AIRPORTS[c]?.country; if (cc) byCountry[cc] = (byCountry[cc] || 0) + n; });
  const topAirports = top(passages).filter(([c]) => AIRPORTS[c]);
  const topRoutes = [...legs].sort((a, b) => b.n - a.n || b.km - a.km);
  const topCountries = top(byCountry);
  // Airlines: flights of each one (detailed, remembered or deduced) ...
  const alFlights = {};
  legs.forEach(l => Object.entries(l.al).forEach(([a, v]) => { alFlights[a] = (alFlights[a] || 0) + v.n; }));
  const withAl = Object.values(alFlights).reduce((s, n) => s + n, 0);
  // ... or, with the Excel lists, in how many airports each one was taken or left
  const alAirports = {};
  if (hist) {
    const addAl = (name, code) => { (alAirports[name] = alAirports[name] || new Set()).add(code); };
    Object.entries(airportAirlines).forEach(([c, list]) => list.forEach(a => addAl(a, c)));
    flights.forEach(f => { if (f.airline) { addAl(f.airline, f.from); addAl(f.airline, f.to); } });
    airlinesList.forEach(a => { alAirports[a] = alAirports[a] || new Set(); });
  }
  const byAirports = hist && airlineSort === 'airports';
  const topAirlines = byAirports
    ? Object.entries(alAirports).map(([a, set]) => [a, set.size]).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'fr'))
    : Object.entries(alFlights).filter(([, n]) => n).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'fr'));
  const nAirlines = hist ? Object.keys(alAirports).length : topAirlines.length;
  const byAircraft = {};
  flights.forEach(f => { const ac = f.aircraftType || f.registration; if (ac) byAircraft[ac] = (byAircraft[ac] || 0) + 1; });
  const topAircraft = top(byAircraft);
  const withAircraft = topAircraft.reduce((s, [, n]) => s + n, 0);

  const first = flights.reduce((m, f) => f.date < m ? f.date : m, '9999');
  const span = !years.length ? 0 : hist ? new Date().getFullYear() - +years[0] + 1 : years.length;   // with a history: since the first known year
  const rankCard = (id, title, sub, extra = '') => `<section class="st-card"><div class="st-card-head"><h2>${title}</h2><span>${sub}</span></div>${extra}<ol class="top-list" id="${id}"></ol>`;

  container.innerHTML = `
    <div class="st-head">
      <h1 class="fl-title">Statistiques</h1>
      <span class="muted">${hist
        ? `${fmtInt(T.n)} vols · ${plural(legs.length, 'trajet', 'trajets')}${historyUntil ? ` · historique jusqu'au ${formatDate(historyUntil)}` : ''}${flights.length ? ` · dont ${plural(flights.length, 'vol daté', 'vols datés')}` : ''}`
        : `${plural(flights.length, 'vol', 'vols')} depuis le ${formatDate(first)}`}</span>
    </div>

    <div class="st-avg st-avg6">
      <div><b>${fmtInt(T.km / T.n)} km</b><span>par vol en moyenne</span></div>
      <div><b>${T.n ? fmtDur(Math.round(totalMins / T.n)) : '–'}</b><span>de vol en moyenne${estimated ? (estimated === T.n ? ' (estimé)' : ' (en partie estimé)') : ''}</span></div>
      <div><b>${span ? (T.n / span).toFixed(1) : '–'}</b><span>vols par an${hist && years.length ? ` depuis ${years[0]}` : ''}</span></div>
      <div><b>${legs.length}</b><span>trajets différents</span></div>
      <div><b>${pct(hauls[2].km, T.km)} %</b><span>des kilomètres en long-courrier</span></div>
      <div><b>${withMonth ? MONTHS[topMonth] : '–'}</b><span>mois le plus fréquent${withMonth ? ` (${maxMonth} vols)` : ''}</span></div>
    </div>

    ${years.length ? `<section class="st-card st-wide">
      <div class="st-card-head">
        <h2>Au fil des années</h2>
        <div class="seg" role="tablist" aria-label="Valeur affichée">
          ${[['flights', 'Vols'], ['km', 'Kilomètres'], ['hours', 'Heures']].map(([k, l]) => `<button type="button" role="tab" data-year-mode="${k}" aria-selected="${yearMode === k}" class="${yearMode === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="st-chart"><canvas id="chart-year"></canvas></div>
      ${cov(withYear, 'Année connue')}
    </section>` : ''}

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Mois de départ</h2><span>toutes années</span></div>
      <div class="months">${byMonth.map((n, i) => `<div class="month${n && i === topMonth ? ' best' : ''}" title="${MONTHS[i]} : ${plural(n, 'vol', 'vols')}">
          <span class="mv">${n || ''}</span><span class="mb" style="height:${maxMonth ? Math.max(n ? 6 : 2, Math.round(n / maxMonth * 100)) : 2}%"></span><span class="ml">${MONTHS_SHORT[i]}</span></div>`).join('')}</div>
      ${cov(withMonth, 'Mois connu')}
    </section>

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Court, moyen et long-courrier</h2><span>part des vols et des kilomètres</span></div>
      <div class="haul-bar" aria-hidden="true">${hauls.map(h => `<span style="width:${pct(h.km, T.km)}%;background:${h.color}"></span>`).join('')}</div>
      <div class="hauls">${hauls.map(h => `<div class="haul">
          <div class="haul-name"><i style="background:${h.color}"></i>${h.name}<small>${h.range}</small></div>
          <div class="haul-figs"><b>${fmtInt(h.n)}</b> vols · ${pct(h.n, T.n)} %</div>
          <div class="haul-figs"><b>${fmtInt(h.km)}</b> km · ${pct(h.km, T.km)} %</div>
        </div>`).join('')}</div>
    </section>

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Distance des vols</h2><span>nombre de vols, en km</span></div>
      <div class="months buckets">${buckets.map((n, i) => `<div class="month${n && i === topB ? ' best' : ''}" title="${DIST_BUCKETS[i][2]} km : ${plural(n, 'vol', 'vols')}">
          <span class="mv">${n || ''}</span><span class="mb" style="height:${maxB ? Math.max(n ? 6 : 2, Math.round(n / maxB * 100)) : 2}%"></span><span class="ml">${DIST_BUCKETS[i][2]}</span></div>`).join('')}</div>
    </section>

    ${punctHTML()}
    <div class="st-grid">
      ${rankCard('top-airports', 'Aéroports', 'passages')}</section>
      ${rankCard('top-routes', 'Trajets', 'vols, aller et retour')}</section>
      ${rankCard('top-countries', 'Pays', 'passages dans les aéroports')}</section>
      ${rankCard('top-airlines', 'Compagnies', `${nAirlines} différentes`, hist ? `<div class="pills" role="group" aria-label="Classer les compagnies">${[['flights', 'Par vols'], ['airports', 'Par aéroports']].map(([k, label]) =>
          `<button type="button" class="pill${k === airlineSort ? ' on' : ''}" data-airline-sort="${k}" aria-pressed="${k === airlineSort}">${label}</button>`).join('')}</div>` : '')}
        ${byAirports ? '<p class="muted st-cov">Nombre d\'aéroports où tu as pris ou quitté chaque compagnie.</p>'
          : hist && withAl < T.n ? `<p class="muted st-cov">Compagnie connue pour ${fmtInt(withAl)} vols sur ${fmtInt(T.n)} : saisie, de mémoire, ou déduite des compagnies de chaque aéroport dans l'Excel. Les autres trajets avaient plusieurs compagnies possibles.</p>`
          : cov(withAl, 'Compagnie connue')}</section>
      ${rankCard('top-aircraft', 'Types d\'avion', 'vols')}${topAircraft.length ? '' : '<p class="muted st-cov">Aucun type d\'avion enregistré.</p>'}${topAircraft.length ? cov(withAircraft, 'Type d\'avion connu') : ''}</section>
    </div>

    <section class="st-card st-wide"><div class="st-card-head"><h2>Places à bord</h2><span>d'après le numéro de siège</span></div><div id="seat-summary"></div></section>`;

  if (years.length && typeof Chart !== 'undefined') {
    const val = y => Math.round((byYear[y] || {})[yearMode] || 0);
    charts.push(new Chart($('chart-year'), {
      type: 'bar',
      data: { labels: years, datasets: [{ data: years.map(val), backgroundColor: cssVar('--accent'), hoverBackgroundColor: cssVar('--passport'), borderRadius: 6, maxBarThickness: 46 }] },
      options: {
        responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `${fmtInt(c.raw)} ${{ flights: 'vols', km: 'km', hours: 'h' }[yearMode]}` } } },
        scales: {
          x: { ticks: { color: cssVar('--text3'), font: { family: 'IBM Plex Mono' }, autoSkip: true, maxRotation: 0 }, grid: { display: false } },
          y: { ticks: { color: cssVar('--text3'), precision: 0, callback: v => fmtInt(v) }, grid: { color: cssVar('--border') }, border: { display: false }, beginAtZero: true }
        }
      }
    }));
  }

  const bar = (n, max, color) => `<div class="bar-wrap"><div class="bar" style="width:${(n / (max || 1) * 100).toFixed(0)}%;background:${color}"></div></div>`;
  $('top-airports').innerHTML = topAirports.map(([c, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-code">${esc(c)}</span><span class="rk-name">${esc(city(c))}</span>
      ${bar(n, topAirports[0][1], 'var(--accent)')}<span class="count">${n}</span></li>`).join('');
  $('top-routes').innerHTML = topRoutes.map((l, i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-code">${esc(l.a)} ${l.a === l.b ? '↺' : '↔ ' + esc(l.b)}</span>
      <span class="rk-name">${l.a === l.b ? esc(city(l.a)) + ', vols locaux' : esc(city(l.a)) + ' · ' + esc(city(l.b))}</span>
      ${bar(l.n, topRoutes[0].n, 'var(--yellow)')}<span class="count">${l.n}</span></li>`).join('');
  $('top-countries').innerHTML = topCountries.map(([cc, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${countryFlag(cc)} ${esc(countryName(cc))}</span>
      ${bar(n, topCountries[0][1], 'var(--green)')}<span class="count">${n}</span></li>`).join('');
  $('top-airlines').innerHTML = topAirlines.map(([a, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${esc(a)}</span>
      ${bar(n, topAirlines[0][1], 'var(--accent2)')}<span class="count">${n}</span></li>`).join('');
  $('top-aircraft').innerHTML = topAircraft.map(([a, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${esc(a)}</span>
      ${bar(n, topAircraft[0][1], 'var(--purple)')}<span class="count">${n}</span></li>`).join('');
  ['top-airports', 'top-routes', 'top-countries', 'top-airlines', 'top-aircraft'].forEach(id => addShowMore(id, 8));
  renderSeatSummary();
}

// Statistics: punctuality and real flights (Flightradar24 tracks with planned times)
function punctHTML() {
  const S = punctStats(flights);
  const typed = flights.filter(f => f.aircraftType), wide = typed.filter(f => isWideBody(f.aircraftType)).length;
  if (!S.nArr) return `<section class="st-card st-wide"><div class="st-card-head"><h2>Ponctualité</h2><span>vols réels</span></div>
      <p class="muted st-cov">Pas encore de vol avec des heures réelles et des heures prévues. Ajoute-les dans la fiche d'un vol.</p></section>`;
  const tile = (v, t, sub = '') => `<div><b>${v}</b><span>${t}</span>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const w = S.worst;
  return `<section class="st-card st-wide">
      <div class="st-card-head"><h2>Ponctualité</h2><span>d'après ${plural(S.nArr, 'vol', 'vols')} avec trajet réel</span></div>
      <div class="pu-grid">
        ${tile(`${Math.round(S.onTime / S.nArr * 100)} %`, 'à l\'heure', `${S.onTime} sur ${S.nArr}, arrivée moins de ${ON_TIME_MIN} min après l'heure prévue`)}
        ${tile(signMin(S.arr), 'à l\'arrivée, en moyenne', 'par rapport à l\'heure prévue')}
        ${S.dep != null ? tile(signMin(S.dep), 'au départ de la porte, en moyenne', 'par rapport à l\'heure prévue') : ''}
        ${tile(fmtDur(Math.round(S.lateMin)) || '0 min', 'de retard cumulé', 'à l\'arrivée, vols en retard seulement')}
        ${S.taxiOut != null ? tile(`${Math.round(S.taxiOut)} min`, 'de roulage avant le décollage', S.taxiIn != null ? `et ${Math.round(S.taxiIn)} min après l'atterrissage` : '') : ''}
        ${S.detour != null ? tile(`+${Math.round(S.detour * 100)} %`, 'de distance en plus que la ligne droite', S.speed ? `vitesse moyenne ${fmtInt(S.speed)} km/h` : '') : ''}
      </div>
      ${w && w.arr > 0 ? `<p class="pu-note">Plus gros retard : <button type="button" class="mp-link" onclick="openFlightDetail('${w.f.id}')">${esc(w.f.from)} → ${esc(w.f.to)}, ${esc([w.f.airline, w.f.flightNumber].filter(Boolean).join(' '))}, ${formatDate(w.f.date)}</button> : ${shortDur(w.arr)} à l'arrivée.</p>` : ''}
      ${S.airlines.some(a => a.n >= 2) ? `<table class="pr-table pu-table"><thead><tr><th>Compagnie</th><th>Vols</th><th>Arrivée moyenne</th><th>À l'heure</th></tr></thead><tbody>
        ${S.airlines.filter(a => a.n >= 2).map(a => `<tr><td>${esc(a.a)}</td><td>${a.n}</td><td>${signMin(a.arr)}</td><td>${a.onTime} sur ${a.n}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="muted st-cov">Vols datés avec heures réelles (Flightradar24 ou FlightAware) et heures prévues : ${S.nArr} sur ${plural(flights.length, 'vol daté', 'vols datés')}. Arrivée mesurée à la porte pour ${S.gate} d'entre eux, à l'atterrissage pour les autres.${typed.length ? ` Avions à deux couloirs : ${plural(wide, 'vol', 'vols')} sur ${typed.length} dont l'avion est connu (${Math.round(wide / typed.length * 100)} %).` : ''}</p>
    </section>`;
}

// Shows the first items of a list and a button for the rest. The choice is kept while the page is open.
const expandedLists = new Set();
function addShowMore(id, limit) {
  const ul = $(id);
  if (!ul) return;
  const items = [...ul.children].filter(el => !el.classList.contains('add'));
  if (items.length <= limit) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'more-btn';
  const apply = () => {
    const open = expandedLists.has(id);
    items.forEach((li, i) => { if (i >= limit) li.hidden = !open; });
    btn.textContent = open ? 'Voir moins' : `Voir tout (${items.length})`;
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.onclick = () => { if (expandedLists.has(id)) expandedLists.delete(id); else expandedLists.add(id); apply(); };
  ul.after(btn);
  apply();
}

// Window, middle or aisle: the same letter means different places on different
// aircraft, so the cabin layout is chosen from the aircraft type.
const SEAT_LAYOUTS = {
  // 2 + 2 (Embraer E-Jets, ATR, Dash 8, CRJ). Letters are A C | D F, or A B | C D on some airlines
  regional: { window: 'AF', aisle: 'BCD', middle: '' },
  // 2 + 3 (Airbus A220)
  a220: { window: 'AF', aisle: 'CD', middle: 'E' },
  // 3 + 3 (A318 to A321, Boeing 737 and 757)
  narrow: { window: 'AF', aisle: 'CD', middle: 'BE' },
  // 3 + 3 + 3 (Boeing 787, Airbus A350)
  w333: { window: 'AK', aisle: 'CDFG', middle: 'BEHJ' },
  // 3 + 4 + 3 (Boeing 777 and 747, Airbus A380)
  w343: { window: 'AK', aisle: 'CDGH', middle: 'BEFJ' },
  // 2 + 4 + 2 or 2 + 3 + 2 (Airbus A330 and A340, Boeing 767)
  w242: { window: 'AKL', aisle: 'CDGH', middle: 'EF' }
};
function seatLayout(type) {
  const t = norm(type).replace(/\s+/g, '');
  if (/EMBRAER|^E1[79]\d|^E2|ERJ|EMB|ATR|DASH|DHC|Q400|CRJ/.test(t)) return SEAT_LAYOUTS.regional;
  if (/A220|CS[13]00|BCS/.test(t)) return SEAT_LAYOUTS.a220;
  if (/787|A350/.test(t)) return SEAT_LAYOUTS.w333;
  if (/777|747|A380/.test(t)) return SEAT_LAYOUTS.w343;
  if (/A33\d|A34\d|767/.test(t)) return SEAT_LAYOUTS.w242;
  return SEAT_LAYOUTS.narrow;
}
function seatPosition(f) {
  const m = (f.seat || '').trim().toUpperCase().match(/^(\d{1,3})([A-L])$/);
  if (!m) return null;
  const L = seatLayout(f.aircraftType), letter = m[2];
  const pos = L.window.includes(letter) ? 'window' : L.aisle.includes(letter) ? 'aisle' : L.middle.includes(letter) ? 'middle' : null;
  return { row: +m[1], letter, pos };
}

function renderSeatSummary() {
  const el = $('seat-summary');
  const seated = flights.map(f => ({ f, s: seatPosition(f) })).filter(x => x.s);
  if (!seated.length) {
    el.innerHTML = '<p class="muted" style="padding:8px 0">Aucun siège enregistré. Ajoute le numéro de siège (ex. 14A) dans tes vols.</p>';
    return;
  }
  const count = { window: 0, middle: 0, aisle: 0 };
  seated.forEach(x => { if (x.s.pos) count[x.s.pos]++; });
  const classified = count.window + count.middle + count.aisle;
  const pct = n => classified ? Math.round(n / classified * 100) : 0;
  const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
  // A row of seats seen from above: window, middle, aisle, then the aisle itself
  const seat = (key, label) => `<div class="seat seat-${key}${key === best ? ' best' : ''}">
      <div class="seat-shape"><b>${count[key]}</b><span>${pct(count[key])} %</span></div>
      <div class="seat-label">${label}</div>
    </div>`;

  const bySeat = {};
  seated.forEach(x => { const k = x.s.row + x.s.letter; bySeat[k] = (bySeat[k] || 0) + 1; });
  const [favSeat, favN] = Object.entries(bySeat).sort((a, b) => b[1] - a[1])[0];
  const rows = seated.map(x => x.s.row);
  const avgRow = Math.round(rows.reduce((s, r) => s + r, 0) / rows.length);
  const missing = flights.length - seated.length;
  const unclassified = seated.length - classified;

  el.innerHTML = `<div class="seat-row">
      <div class="seat-window-frame" aria-hidden="true"></div>
      ${seat('window', 'côté hublot')}
      ${seat('middle', 'au milieu')}
      ${seat('aisle', 'côté couloir')}
      <div class="seat-aisle-gap" aria-hidden="true"><span>couloir</span></div>
    </div>
    <div class="seat-kpis">
      <div><span>Siège le plus fréquent</span><b class="mono">${esc(favSeat)}</b><small>${favN > 1 ? `${favN} fois` : ''}</small></div>
      <div><span>Rang moyen</span><b class="mono">${avgRow}</b><small>de ${Math.min(...rows)} à ${Math.max(...rows)}</small></div>
      <div><span>Sièges connus</span><b class="mono">${seated.length}</b><small>${missing ? `${plural(missing, 'vol', 'vols')} sans siège` : 'tous les vols'}</small></div>
    </div>
    ${unclassified ? `<p class="seat-note">${plural(unclassified, 'siège non classé', 'sièges non classés')} (lettre inattendue pour ce type d'avion).</p>` : ''}
    <p class="seat-note">La position dépend de la cabine : sur un Embraer, la lettre B est côté couloir ; sur un Boeing 737, c'est la place du milieu.</p>`;
}

// ═══════════════════════════════════════
//  UPCOMING FLIGHTS
// ═══════════════════════════════════════
// Booked flights, kept apart from the logbooks in a-venir.json (one file for every traveler), so they count nowhere.
// Once the planned arrival is past, the site asks if the flight was taken. "Yes" puts it in the logbook of each traveler
// who took it, and removes it from this file. An older version of the site does not know the file and cannot damage it.
//   { schema: 1, airports, flights: [{ id, from, to, date, arrivalDate, schedDep, schedArr, airline, flightNumber,
//     cabinClass, coTravelers, notes, who: [traveler ids], seats: { traveler id: seat } }] }
const UP_FILE = 'a-venir.json', UP_CACHE = 'carnet_avenir';
let upcoming = [];
let upEdit = null, upReturn = false, upThenReturn = false;   // the form: the upcoming flight being edited, a return being added, "save, then the return"
let upMoved = null;   // times moved to "planned" when the date became a future one

function normalizeUpcoming(u) {
  const f = normalizeFlight(u);
  if (!f || !f.from || !f.to || !f.date) return null;
  const who = [...new Set((Array.isArray(u.who) ? u.who : []).map(String))].filter(id => /^[a-z0-9-]{1,30}$/.test(id));
  const seats = Object.fromEntries(Object.entries(u.seats || {}).map(([id, s]) => [id, String(s || '').trim().toUpperCase().slice(0, 6)]).filter(([id, s]) => who.includes(id) && s));
  return {
    id: f.id, from: f.from, to: f.to, date: f.date, arrivalDate: f.arrivalDate, schedDep: f.schedDep, schedArr: f.schedArr,
    airline: f.airline, flightNumber: f.flightNumber, cabinClass: f.cabinClass, coTravelers: f.coTravelers, notes: f.notes, who, seats
  };
}
function readUpcoming(doc) {
  addAirports(doc?.airports);
  upcoming = (Array.isArray(doc?.flights) ? doc.flights : []).map(normalizeUpcoming).filter(Boolean);
}
function upcomingDoc(list) {
  const sorted = [...list].sort((a, b) => (a.date + a.schedDep).localeCompare(b.date + b.schedDep));
  const codes = [...new Set(sorted.flatMap(u => [u.from, u.to]))].sort().filter(c => AIRPORTS[c]);
  return { schema: 1, airports: Object.fromEntries(codes.map(c => [c, airportDoc(AIRPORTS[c])])), flights: sorted };
}
function cacheUpcoming() { try { localStorage.setItem(UP_CACHE, JSON.stringify(upcomingDoc(upcoming))); } catch (e) {} }
// Read after the logbook, without holding it back. Without an answer, the copy of this device stays
function refreshUpcoming() {
  queue(() => readDataFile(UP_FILE)).then(({ doc }) => { readUpcoming(doc); cacheUpcoming(); renderUpcoming(); }).catch(() => {});
  readSearches().then(renderUpcoming, () => {});
}
// Every change starts from the file as it is now: two devices never erase each other's flights
function changeUpcoming(change, message) {
  return queue(async () => {
    for (let tries = 0; ; tries++) {
      const { doc, sha } = await readDataFile(UP_FILE);
      const before = upcoming;
      readUpcoming(doc);
      const next = change(upcoming);
      try { await putFile(UP_FILE, utf8ToB64(JSON.stringify(upcomingDoc(next), null, 2) + '\n'), message, sha); }
      catch (e) {
        if ((e.status === 409 || e.status === 422) && tries < 2) { await new Promise(r => setTimeout(r, 800)); continue; }
        upcoming = before;
        throw e;
      }
      upcoming = next;
      cacheUpcoming();
      return;
    }
  });
}

const upLabel = u => `${u.from}-${u.to} du ${formatDate(u.date)}`;
const upMs = (date, time, code) => localToUTCDate(date, time, AIRPORTS[code]?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone).getTime();
// Planned departure and arrival. Without an arrival time: estimated from the distance. Without any time: the whole day
function upTimes(u) {
  const day = 864e5, dep = upMs(u.date, u.schedDep || '00:00', u.from);
  if (!u.schedArr) return { dep, arr: u.schedDep ? dep + (estFlightMin(getDistance(u.from, u.to) || 0) + 45) * 6e4 : dep + day };
  const arr = upMs(u.arrivalDate || u.date, u.schedArr, u.to);
  return { dep, arr: arr <= dep ? arr + day : arr };
}
// 'wait' before the departure, 'air' until the planned arrival, then 'ask'
function upState(u) { const { dep, arr } = upTimes(u), now = Date.now(); return now < dep ? 'wait' : now < arr ? 'air' : 'ask'; }
function upWhen(u) {
  const st = upState(u);
  if (st === 'ask') return 'à confirmer';
  if (st === 'air' && u.schedDep) return 'en cours';
  const n = Math.round((Date.parse(u.date + 'T12:00:00Z') - Date.parse(todayISO() + 'T12:00:00Z')) / 864e5);
  return n <= 0 ? 'aujourd\'hui' : n === 1 ? 'demain' : `dans ${n} jours`;
}
// The flights of the open logbook, first departure first
const myUpcoming = () => upcoming.filter(u => u.who.includes(carnet)).sort((a, b) => upTimes(a).dep - upTimes(b).dep);
const upHours = u => (u.schedDep || u.schedArr ? `${u.schedDep || '?'} → ${u.schedArr || '?'}` : '');
// Names of the people on board, seen from one traveler: the other travelers, then the names written by hand
function upMates(u, id, who = u.who) {
  const known = [id, ...u.who].filter(x => CARNETS[x]).flatMap(x => [CARNETS[x].inOther, CARNETS[x].label]).map(norm);
  const others = who.filter(x => x !== id && CARNETS[x]).map(x => CARNETS[x].inOther);
  return namesIn(id, [...others, ...u.coTravelers.split(',').map(p => p.trim()).filter(p => p && !known.includes(norm(p)))]);
}

function upAskHTML(u) {
  return `<div class="up-ask"><b>${u.who.length > 1 ? 'Vous l\'avez pris ?' : 'Tu l\'as pris ?'}</b>
    <button type="button" class="btn btn-primary btn-sm" data-up-yes="${esc(u.id)}">Oui</button>
    <button type="button" class="btn btn-secondary btn-sm" data-up-no="${esc(u.id)}">Non</button>
    <button type="button" class="btn btn-secondary btn-sm" data-up-move="${esc(u.id)}">Reporté</button>${upAskNote(u)}</div>`;
}
function upCard(u) {
  const ask = upState(u) === 'ask', mates = upMates(u, carnet);
  const sub = [upHours(u), mates.length ? `avec ${mates.join(', ')}` : ''].filter(Boolean).join(' · ');
  return `<article class="up-card${ask ? ' ask' : ''}">
    <button type="button" class="up-main" data-up="${esc(u.id)}" aria-label="Vol à venir, ${esc(city(u.from))} vers ${esc(city(u.to))}, ${esc(formatDate(u.date))}, ${esc(upWhen(u))}">
      <span class="fl-date"><b>${esc(u.date.slice(8, 10))}</b><span>${esc(monthShort(u.date))} ${esc(u.date.slice(0, 4))}</span></span>
      <span class="up-route"><span class="fl-codes">${esc(u.from)}<i aria-hidden="true">✈</i>${esc(u.to)}</span><span class="fl-sub">${esc(city(u.from))} → ${esc(city(u.to))}</span></span>
      <span class="up-air"><span>${esc(u.airline || 'Compagnie à préciser')}${u.flightNumber ? ` <span class="fl-mono">${esc(u.flightNumber)}</span>` : ''}</span><span class="fl-sub">${esc(sub || 'Heures à préciser')}</span></span>
      <span class="up-when">${esc(upWhen(u))}</span>
    </button>${ask ? upAskHTML(u) : ''}</article>`;
}
// The Passport shows the flights to confirm and the next one; "Mes vols" shows them all, above the logbook
function renderUpcoming() {
  if ($('app').hidden || !CARNETS[carnet]) return;
  const list = myUpcoming(), ask = list.filter(u => upState(u) === 'ask'), next = list.filter(u => upState(u) !== 'ask');
  const put = (id, html) => { const el = $(id); if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } el.hidden = !html; };
  const more = next.length - 1;
  put('up-passport', list.length ? `${ask.length ? `<h2 class="up-title">À confirmer</h2>${ask.map(upCard).join('')}` : ''}
    ${next.length ? `<h2 class="up-title">Prochain vol</h2>${upCard(next[0])}` : ''}
    ${more > 0 ? `<button type="button" class="up-more" onclick="showView('flights')">${more > 1 ? `Voir les ${more} autres vols à venir` : 'Voir l\'autre vol à venir'}</button>` : ''}` : '');
  put('up-flights', list.length ? `<div class="fl-year-head"><h2>À venir</h2><span>${plural(list.length, 'vol, pas encore compté', 'vols, pas encore comptés')}</span></div>${[...ask, ...next].map(upCard).join('')}` : '');
  document.querySelector('.nav-tab[data-view="flights"]').classList.toggle('has-ask', ask.length > 0);
}
// The countdown and the question follow the clock
setInterval(renderUpcoming, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') renderUpcoming(); });

function openUpcomingSheet(id) {
  const u = upcoming.find(x => x.id === id);
  if (!u) return;
  const st = upState(u), seats = Object.entries(u.seats).filter(([x]) => CARNETS[x]);
  const row = (k, v) => (v ? `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>` : '');
  showStatPopup(`${u.from} → ${u.to}`, `<p class="up-lead">${esc(city(u.from))} → ${esc(city(u.to))}, <b>${esc(upWhen(u))}</b></p>
    <dl class="up-dl">
      ${row('Date', formatDate(u.date) + (u.arrivalDate ? `, arrivée le ${formatDate(u.arrivalDate)}` : ''))}
      ${row('Heures prévues', upHours(u))}
      ${row('Vol', [u.airline, u.flightNumber].filter(Boolean).join(' '))}
      ${row('Classe', CABIN_LABEL[u.cabinClass])}
      ${row('Distance', formatDist(getDistance(u.from, u.to)))}
      ${travelerIds().length > 1 ? row('Qui part', u.who.filter(x => CARNETS[x]).map(x => CARNETS[x].label).join(', ')) : ''}
      ${row('Avec', upMates(u, carnet, []).join(', '))}
      ${row('Siège', seats.map(([x, s]) => (travelerIds().length > 1 ? `${CARNETS[x].label} : ${s}` : s)).join(', '))}
      ${row('Notes', u.notes)}
    </dl>
    ${st === 'wait' ? `<p class="up-note">Ce vol ne compte pas encore. ${u.who.length > 1 ? 'Le site vous demandera si vous l\'avez pris' : 'Le site te demandera si tu l\'as pris'}, une fois l'heure d'arrivée passée.</p>` : upAskHTML(u)}
    <div class="detail-actions">
      <button type="button" class="btn btn-secondary" data-up-edit="${esc(u.id)}">Modifier</button>
      <button type="button" class="btn btn-secondary" data-up-return="${esc(u.id)}">↩ Ajouter le retour</button>
      ${st === 'wait' ? `<button type="button" class="btn btn-danger" style="margin-left:auto" data-up-no="${esc(u.id)}">Retirer</button>` : ''}
    </div>`);
}

// "Yes": a flight booked for several travelers asks who took it
function upcomingTaken(id) {
  const u = upcoming.find(x => x.id === id);
  if (!u) return;
  if (u.who.length < 2) { takeUpcoming(id, u.who); return; }
  showStatPopup('Qui l\'a pris ?', `<p class="up-lead">${esc(city(u.from))} → ${esc(city(u.to))}, ${esc(formatDate(u.date))}</p>
    <div class="up-who-list" id="up-taken">${upWhoHTML(u.who)}</div>
    <p class="up-note">Le vol entre dans le carnet de chaque personne cochée, et il compte à partir de maintenant.</p>
    <div class="detail-actions"><button type="button" class="btn btn-primary" data-up-take="${esc(u.id)}">Ajouter</button></div>`);
}
const upWhoHTML = (on, ids = travelerIds()) => ids.map(id => `<label><input type="checkbox" value="${esc(id)}"${on.includes(id) ? ' checked' : ''}> ${esc(CARNETS[id].label)}</label>`).join('');
const upTicked = boxId => [...document.querySelectorAll(`#${boxId} input:checked`)].map(i => i.value).filter(id => CARNETS[id]);

// The flight as it enters one logbook: planned times only, the real ones come later
function upcomingFlight(u, id, who) {
  const distKm = getDistance(u.from, u.to);
  return normalizeFlight({
    id: uid(), from: u.from, to: u.to, date: u.date, arrivalDate: u.arrivalDate, schedDep: u.schedDep, schedArr: u.schedArr,
    airline: u.airline, flightNumber: u.flightNumber, cabinClass: u.cabinClass, seat: u.seats[id] || '',
    coTravelers: upMates(u, id, who).join(', '), notes: u.notes, distKm, co2kg: calcCO2(distKm, u.cabinClass)
  });
}
// Writes the flight in each logbook, then removes it from the list. If something fails half way, the flight stays
// "to confirm": answering again adds it only where it is still missing.
async function takeUpcoming(id, who) {
  const u = upcoming.find(x => x.id === id);
  if (!u || saving) return;
  who = who.filter(x => CARNETS[x]);
  if (!who.length) { showToast('Coche au moins une personne, ou réponds « Non ».', true); return; }
  saving = true;
  const mine = who.includes(carnet), before = mine ? pgEarned(progression()) : null;
  document.querySelectorAll('[data-up-take],[data-up-yes]').forEach(b => { b.disabled = true; });
  try {
    setStatus('busy', 'Recherche de la météo…');
    const weather = await weatherFor(upcomingFlight(u, who[0], who));
    const flightFor = x => ({ ...upcomingFlight(u, x, who), ...(weather ? { weather } : {}) });
    const same = f => f.date === u.date && f.from === u.from && f.to === u.to;
    const ids = {};   // the flight in each logbook, for the search
    if (mine) {
      const f = flights.find(same) || flightFor(carnet);
      if (!flights.includes(f) && !(await commitChange(() => { flights.push(f); }, `Ajout du vol ${upLabel(u)}`))) return;
      ids[carnet] = f.id;
    }
    for (const x of who.filter(x => x !== carnet)) {
      const f = flightFor(x);
      setStatus('busy', `Ajout au carnet ${CARNETS[x].of}…`);
      await addToCarnet(x, f, `ajout du vol ${upLabel(u)}`);
      ids[x] = f.id;
    }
    const asked = await addSearch(u, ids);
    await changeUpcoming(list => list.filter(x => x.id !== id), `Vol pris : ${upLabel(u)}`);
    setStatus('ok');
    closeModal('stat-popup-modal');
    showToast(`✅ Vol ajouté ${who.length > 1 ? 'aux carnets' : 'au carnet'} ${who.map(x => CARNETS[x].of).join(' et ')}.${asked ? ' FlightAware le complète dans quelques minutes.' : ''}`);
    if (asked) watchSearch(u.id);
    pgQuiet = true;
    try { renderAll(); } finally { pgQuiet = false; }
    celebrateNew(before);
  } catch (e) {
    setStatus('error', e.message);
    showToast(`Le vol reste « à confirmer ». ${e.message || ''}`, true);
    renderAll();
  } finally {
    saving = false;
    document.querySelectorAll('[data-up-take],[data-up-yes]').forEach(b => { b.disabled = false; });
  }
}
async function removeUpcoming(id) {
  const u = upcoming.find(x => x.id === id);
  if (!u || saving) return;
  const asked = upState(u) !== 'wait';
  if (!confirm(`Retirer le vol ${upLabel(u)} ?\n\nIl n'entrera dans aucun carnet.${asked && u.who.length > 1 ? ' Si une seule personne l\'a pris, réponds plutôt « Oui » et décoche les autres.' : ''}`)) return;
  saving = true;
  setStatus('busy', 'Enregistrement…');
  try {
    await changeUpcoming(list => list.filter(x => x.id !== id), `${asked ? 'Vol non pris' : 'Vol à venir retiré'} : ${upLabel(u)}`);
    setStatus('ok');
    closeModal('stat-popup-modal');
    showToast('Vol retiré. Il n\'a été ajouté à aucun carnet.');
  } catch (e) { setStatus('error', e.message); showToast(`Non enregistré. ${e.message || ''}`, true); }
  finally { saving = false; renderUpcoming(); }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-up],[data-up-yes],[data-up-no],[data-up-move],[data-up-edit],[data-up-return],[data-up-take]');
  if (!b) return;
  const d = b.dataset, leave = () => closeModal('stat-popup-modal');
  if (d.up) openUpcomingSheet(d.up);
  else if (d.upYes) upcomingTaken(d.upYes);
  else if (d.upTake) takeUpcoming(d.upTake, upTicked('up-taken'));
  else if (d.upNo) removeUpcoming(d.upNo);
  else if (d.upMove) { leave(); openUpcomingForm(d.upMove, true); }
  else if (d.upEdit) { leave(); openUpcomingForm(d.upEdit); }
  else if (d.upReturn) { leave(); openUpcomingReturn(upcoming.find(x => x.id === d.upReturn)); }
});

// ─── FlightAware, after a "yes" ───
// recherches.json lists the flights to complete. The site adds one at each "yes"; a program of the data repository (outils/apres_vol.py,
// started by GitHub) asks FlightAware, fills the logbooks and writes here what it found. Without this file nothing is asked and nothing is shown.
//   { schema: 1, flights: [{ id, date, from, to, flightNumber, asked, in: { traveler id: flight id }, then written by the program:
//     state (wait, part, done, end), last, tries, until (last morning), missing, note, diffs }] }
const SEARCH_FILE = 'recherches.json', SEARCH_DAYS = 9;   // FlightAware gives the last 10 days only
const SEARCH_PARTS = { horaire: 'les heures prévues', avion: 'l\'avion', heures: 'les heures réelles', 'porte-depart': 'le départ de la porte', 'porte-arrivee': 'l\'arrivée à la porte', trajet: 'le trajet entier' };
let searches = null, searchTimer = null;
async function readSearches() {
  const { doc, sha } = await queue(() => readDataFile(SEARCH_FILE));
  searches = Array.isArray(doc?.flights) ? doc.flights.filter(s => s && typeof s === 'object') : null;
  return { doc, sha };
}
const searchEnd = u => addDays(u.date, SEARCH_DAYS);
// Under the question: until when a "yes" is useful to FlightAware, and what it needs to find the flight
function upAskNote(u) {
  if (!searches || todayISO() > searchEnd(u)) return '';
  const lacks = [!u.flightNumber && 'le numéro du vol', !u.schedDep && 'l\'heure de départ prévue'].filter(Boolean).join(' et ');
  return `<span class="up-ask-note">${lacks ? `Pour le retrouver chez FlightAware, il manque ${lacks}. <button type="button" class="up-more" data-up-edit="${esc(u.id)}">Compléter le vol</button><br>` : ''}Réponds au plus tard le ${esc(formatDate(searchEnd(u)))} : ensuite, FlightAware n'a plus ses heures réelles.</span>`;
}
// Adds the flight to the list, which starts the program. Asking again for the same flight replaces its line
async function addSearch(u, ids) {
  if (!searches || todayISO() > searchEnd(u)) return false;
  for (let tries = 0; ; tries++) {
    const { doc, sha } = await readSearches();
    if (!searches) return false;
    const line = { id: u.id, date: u.date, from: u.from, to: u.to, flightNumber: u.flightNumber, asked: new Date().toISOString().slice(0, 19) + 'Z', in: ids };
    const next = { ...doc, flights: [...searches.filter(s => s.id !== u.id), line] };
    try { await queue(() => putFile(SEARCH_FILE, utf8ToB64(JSON.stringify(next, null, 2) + '\n'), `À compléter : ${upLabel(u)}`, sha)); }
    catch (e) {
      if ((e.status === 409 || e.status === 422) && tries < 2) { await new Promise(r => setTimeout(r, 800)); continue; }
      throw e;
    }
    searches = next.flights;
    return true;
  }
}
// The program needs two or three minutes: while the page is open, the site looks for its answer, and never under a form being filled
function watchSearch(id, left = 16) {
  clearTimeout(searchTimer);
  if (!left) return;
  searchTimer = setTimeout(async () => {
    if (document.visibilityState !== 'visible' || saving || document.querySelector('.modal-overlay.open')) { watchSearch(id, left); return; }
    try { await readSearches(); } catch (e) {}
    const s = searches?.find(x => x.id === id);
    if (!s) return;
    if (!s.last && !s.note) { watchSearch(id, left - 1); return; }
    const before = pgEarned(progression()), n = flights.length;
    pgQuiet = true;
    try { if (!(await reloadData(true))) return; } finally { pgQuiet = false; }
    if (['done', 'part'].includes(s.state)) showToast(`🛰️ FlightAware a complété le vol ${s.from}-${s.to}.`);
    else showToast(`FlightAware n'a pas encore le vol ${s.from}-${s.to}. L'explication est dans sa fiche.`);
    if (flights.length === n) celebrateNew(before);
  }, 20000);
}
function searchHTML(f) {
  const s = searches?.find(x => x.in?.[carnet] === f.id);
  if (!s) return '';
  const parts = (s.missing || []).map(k => SEARCH_PARTS[k]).filter(Boolean), why = s.note ? ` (${s.note})` : '';
  const until = s.until ? ` jusqu'au ${formatDate(s.until)}` : '';
  const check = /numéro|connaît pas|plusieurs/.test(s.note || '') ? ' Vérifie aussi le numéro et la date du vol, avec « Modifier ».' : '';
  const text = !s.last ? (s.note ? `${s.note}. Nouvel essai demain.` : 'Recherche en cours. Les heures réelles, l\'avion et le trajet arrivent dans quelques minutes.')
    : s.state === 'wait' ? `Pas encore complété${why}. Nouvel essai chaque jour${until}.${check}`
      : s.state === 'part' ? `Il manque encore : ${parts.join(', ')}. Nouvel essai demain.`
        : s.state === 'end' ? (parts.length && !(s.missing || []).includes('heures') ? `FlightAware n'a pas : ${parts.join(', ')}.` : `Vol non complété${why}.`) : '';
  // A difference corrected since in the sheet ("carnet 18:00" while the flight now says 18:40) is no longer one
  const diffs = (Array.isArray(s.diffs) ? s.diffs : []).map(String).filter(d => { const m = d.match(/: carnet ([^,]+),/); return !m || Object.values(f).some(v => String(v).replace(/\s/g, '') === m[1].replace(/\s/g, '')); });
  if (!text && !diffs.length) return '';
  return `<div style="margin-top:20px">
      <div class="section-label">🛰️ FlightAware</div>
      ${text ? `<p class="fa-text">${esc(text)}</p>` : ''}
      ${diffs.length ? `<p class="fa-text">Différences avec ta fiche, qui reste comme tu l'as écrite :</p><ul class="fa-diffs">${diffs.map(d => `<li>${esc(d)}</li>`).join('')}</ul>${diffs.some(d => /prévue? :/.test(d)) ? '<p class="fa-text">Si la compagnie a changé l\'horaire après la réservation, mets le nouveau avec « Modifier » : le retard se compte à partir de lui.</p>' : ''}` : ''}
    </div>`;
}

// ─── The form ───
// The same form as a flight taken. A departure in the future switches it to "upcoming": only what a booking tells is shown.
function formUpcoming() {
  if (upEdit) return true;
  if ($('flight-id').value || pendingTrack) return false;
  const date = $('flight-date').value, from = $('from-code').value, time = $('sched-dep').value || $('departure-time').value;
  if (!date) return upReturn;
  if (time && AIRPORTS[from]?.tz) return upMs(date, time, from) > Date.now();
  return date > todayISO();
}
function updateFormMode() {
  const form = $('flight-form'), up = formUpcoming(), was = form.classList.contains('up');
  if (up === was) return;
  form.classList.toggle('up', up);
  const move = (a, b) => { if ($(a).value && !$(b).value) { $(b).value = $(a).value; $(a).value = ''; return true; } return false; };
  const others = document.querySelectorAll('#also-other-list input'), who = document.querySelectorAll('#up-who-list input');
  if (up) {
    // What is typed so far follows: the times are planned ones, and the other logbooks ticked are the people leaving
    upMoved = { dep: move('departure-time', 'sched-dep'), arr: move('arrival-time', 'sched-arr') };
    others.forEach(o => { if (o.checked) who.forEach(w => { if (w.value === o.value) w.checked = true; }); });
  } else {
    if (upMoved?.dep) move('sched-dep', 'departure-time');
    if (upMoved?.arr) move('sched-arr', 'arrival-time');
    upMoved = null;
    others.forEach(o => { o.checked = [...who].some(w => w.value === o.value && w.checked); });
  }
  $('modal-title').textContent = upEdit ? 'Modifier le vol à venir' : up ? 'Vol à venir' : form.dataset.title || 'Ajouter un vol';
  $('up-return-btn').hidden = !!upEdit;
  schedulePgPreview();
}
function fillUpcomingForm(u, back) {
  const from = back ? u.to : u.from, to = back ? u.from : u.to;
  $('from-input').value = airportLabel(from); $('from-code').value = from;
  $('to-input').value = airportLabel(to); $('to-code').value = to;
  $('airline').value = u.airline; $('cabin-class').value = u.cabinClass; $('co-travelers').value = u.coTravelers;
  document.querySelectorAll('#up-who-list input').forEach(i => { i.checked = u.who.includes(i.value); });
}
function openUpcomingForm(id, moved) {
  const u = upcoming.find(x => x.id === id);
  if (!u) return;
  openModal();
  upEdit = id;
  fillUpcomingForm(u, false);
  $('flight-date').value = moved ? '' : u.date;
  $('arrival-date').value = moved ? '' : u.arrivalDate || '';
  $('sched-dep').value = u.schedDep; $('sched-arr').value = u.schedArr;
  $('flight-number').value = u.flightNumber; $('seat').value = u.seats[carnet] || ''; $('notes').value = u.notes;
  updateFormMode();
  if (moved) { setHint('date-hint', `Il était prévu le ${formatDate(u.date)}. Indique la nouvelle date, puis vérifie les heures et le numéro.`); setTimeout(() => $('flight-date').focus(), 50); }
}
function openUpcomingReturn(u) {
  if (!u) return;
  openModal();
  upReturn = true;
  fillUpcomingForm(u, true);
  $('flight-date').value = ''; $('flight-date').min = u.arrivalDate || u.date;
  updateFormMode();
  $('modal-title').textContent = `Vol retour ${u.to} → ${u.from}`;
  setHint('date-hint', `Aller le ${formatDate(u.date)}. Indique la date du retour.`);
  setTimeout(() => $('flight-date').focus(), 50);
}
async function saveUpcoming(thenReturn) {
  const id = upEdit;
  const from = $('from-code').value, to = $('to-code').value;
  const who = travelerIds().length > 1 ? upTicked('up-who-list') : [carnet];
  if (!who.length) { showToast('Coche au moins une personne qui part.', true); return; }
  const old = upcoming.find(x => x.id === id);
  const seat = $('seat').value.trim();
  const u = normalizeUpcoming({
    id: id || uid(), from, to, date: $('flight-date').value, arrivalDate: $('arrival-date').value,
    schedDep: $('sched-dep').value, schedArr: $('sched-arr').value, airline: $('airline').value,
    flightNumber: normFlightNumber($('flight-number').value), cabinClass: $('cabin-class').value,
    coTravelers: $('co-travelers').value, notes: $('notes').value, who, seats: { ...(old?.seats || {}), [carnet]: seat }
  });
  if (!u) { showToast('Indique la date du vol.', true); return; }
  if (u.arrivalDate === u.date) u.arrivalDate = null;
  if (u.schedDep && u.schedArr) {
    const dep = upMs(u.date, u.schedDep, from), arr = upMs(u.arrivalDate || u.date, u.schedArr, to);
    if (arr <= dep && u.arrivalDate) { showToast('L\'arrivée doit être après le départ.', true); return; }
    if (arr <= dep) u.arrivalDate = addDays(u.date, 1);   // it lands the next day
    if (upTimes(u).arr - dep > 864e5) { showToast('Plus de 24 heures de vol : vérifie les dates et les heures.', true); return; }
  }
  const btn = $('save-btn'), back = $('up-return-btn');
  saving = true; btn.disabled = back.disabled = true; btn.textContent = 'Enregistrement…';
  setStatus('busy', 'Enregistrement…');
  let merged = false;
  try {
    await changeUpcoming(list => {
      // The same flight noted from another logbook: one entry, with everyone
      const twin = list.find(x => x.id !== u.id && x.date === u.date && x.from === u.from && x.to === u.to);
      merged = !!twin;
      const typed = Object.fromEntries(Object.entries(u).filter(([k, v]) => v && !(k === 'cabinClass' && v === 'economy')));   // an empty field erases nothing
      const next = twin ? { ...twin, ...typed, id: twin.id, who: [...new Set([...twin.who, ...u.who])], seats: { ...twin.seats, ...u.seats } } : u;
      return [...list.filter(x => x.id !== u.id && x !== twin), next];
    }, `${id ? 'Vol à venir modifié' : 'Vol à venir'} : ${upLabel(u)}`);
    setStatus('ok');
    closeModal('flight-modal');
    showToast(merged ? '🗓️ Ce vol était déjà dans « À venir » : il est complété.' : id ? '🗓️ Vol à venir modifié.' : '🗓️ Vol à venir enregistré. Il ne compte pas encore.');
    renderUpcoming();
    if (thenReturn) openUpcomingReturn(u);
  } catch (e) {
    setStatus('error', e.message);
    showToast(`Non enregistré. ${e.message || ''}`, true);
  } finally { saving = false; btn.disabled = back.disabled = false; btn.textContent = 'Enregistrer'; }
}

// ═══════════════════════════════════════
//  ADD / EDIT
// ═══════════════════════════════════════
function airportLabel(code) { return AIRPORTS[code] ? `${code} · ${AIRPORTS[code].city}` : (code || ''); }

function setHint(id, text, cls = '') {
  const el = $(id);
  el.textContent = text;
  el.className = 'form-hint' + (cls ? ' ' + cls : '');
}

function refreshDatalists() {
  const fill = (id, key) => {
    const counts = {};
    flights.forEach(f => { if (f[key]) counts[f[key]] = (counts[f[key]] || 0) + 1; });
    $(id).innerHTML = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).map(v => `<option value="${esc(v)}">`).join('');
  };
  fill('airline-list', 'airline');
  fill('type-list', 'aircraftType');
}

function openModal(id) {
  $('flight-form').reset();
  ['from-code', 'to-code'].forEach(i => { $(i).value = ''; });
  ['from-list', 'to-list'].forEach(i => $(i).classList.remove('open'));
  setHint('duration-hint', ''); setHint('reg-status', ''); setHint('date-hint', '');
  setHint('fn-status', ''); clearTimeout(fnTimer); fnFound = null;
  setHint('bp-status', ''); setHint('fr-status', ''); schedReminder(false);
  pendingTrack = null;
  upEdit = null; upReturn = false; upThenReturn = false; upMoved = null;
  $('flight-form').classList.remove('up');
  $('flight-date').removeAttribute('min');
  $('remove-photo').value = '0';
  $('photo-preview').innerHTML = '';
  $('photo-filename').textContent = '';
  $('duration').dataset.auto = ''; $('aircraft-type').dataset.auto = '';
  refreshDatalists();

  const f = id ? flights.find(x => x.id === id) : null;
  if (id && !f) return;
  $('modal-title').textContent = $('flight-form').dataset.title = f ? 'Modifier le vol' : `Ajouter un vol · ${CARNETS[carnet].label}`;
  // A new flight can also go to the other logbook (a flight taken together)
  $('also-other-wrap').hidden = !!f;
  $('bp-wrap').hidden = !!f;
  const others = otherCarnets();
  if (!others.length) $('also-other-wrap').hidden = true;
  $('also-other-list').innerHTML = others.map(id => `<label><input type="checkbox" value="${esc(id)}"> ${esc(CARNETS[id].label)}</label>`).join('');
  $('up-who-wrap').classList.toggle('alone', !others.length);
  $('up-who-list').innerHTML = upWhoHTML([carnet]);
  $('co-travelers').placeholder = others.length ? `ex. ${others.slice(0, 2).map(id => CARNETS[id].inOther).join(', ')}` : 'ex. Marie, Paul';
  $('flight-id').value = f ? f.id : '';
  if (f) {
    $('from-input').value = airportLabel(f.from); $('from-code').value = f.from;
    $('to-input').value = airportLabel(f.to); $('to-code').value = f.to;
    $('flight-date').value = f.date;
    $('departure-time').value = f.departureTime;
    $('arrival-date').value = f.arrivalDate || '';
    $('arrival-time').value = f.arrivalTime;
    $('sched-dep').value = f.schedDep || ''; $('sched-arr').value = f.schedArr || '';
    if (f.real) setHint('fr-status', `✓ ${f.real.track ? 'Trajet' : 'Heures réelles'} ${realSource(f.real)} enregistré${f.real.track ? '' : 'es'}${f.real.km ? ` (${formatDist(f.real.km)} parcourus)` : ''}. Importer un fichier Flightradar24 ${f.real.track ? 'le' : 'les'} remplace.`, 'green');
    $('duration').value = fmtDur(f.durationMin);
    $('cabin-class').value = f.cabinClass;
    $('airline').value = f.airline;
    $('flight-number').value = f.flightNumber;
    schedReminder(!!f.real);
    $('registration').value = f.registration;
    $('aircraft-type').value = f.aircraftType;
    $('seat').value = f.seat;
    $('co-travelers').value = f.coTravelers;
    $('notes').value = f.notes;
    if (f.photo) {
      $('photo-filename').textContent = 'Photo actuelle';
      photoURL(f.photo).then(url => { if ($('flight-id').value === f.id && $('remove-photo').value === '0' && !$('flight-photo').files.length) showPhotoThumb(url); }).catch(() => {});
    }
  } else {
    $('flight-date').value = todayISO();
    $('aircraft-type').dataset.auto = '1';
  }
  pgPreviewBase = null;
  if ($('pg-preview')) $('pg-preview').hidden = true;
  const form = $('flight-form');
  if (!form.dataset.pgWired) { ['input', 'change', 'click'].forEach(ev => form.addEventListener(ev, () => { updateFormMode(); schedulePgPreview(); })); form.dataset.pgWired = '1'; }
  schedulePgPreview();
  $('flight-modal').classList.add('open');
}

// New flight in the other direction: airports swapped; airline, class and
// travel companions copied. Date, times, flight number, aircraft, seat and
// notes stay empty because they change on the way back.
function openReturnFlight(id) {
  const f = flights.find(x => x.id === id);
  if (!f) return;
  openModal();
  $('modal-title').textContent = $('flight-form').dataset.title = `Vol retour ${f.to} → ${f.from}`;
  $('from-input').value = airportLabel(f.to); $('from-code').value = f.to;
  $('to-input').value = airportLabel(f.from); $('to-code').value = f.from;
  $('airline').value = f.airline;
  $('cabin-class').value = f.cabinClass;
  $('co-travelers').value = f.coTravelers;

  // The date is required and left empty on purpose, so it cannot be saved with a wrong date by mistake
  const outbound = f.arrivalDate || f.date;
  $('flight-date').value = '';
  $('flight-date').min = outbound;
  const existing = flights
    .filter(x => x.from === f.to && x.to === f.from && x.date >= outbound)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (existing && existing.date <= addDays(outbound, 90)) {
    setHint('date-hint', `Attention : un vol ${existing.from} → ${existing.to} existe déjà le ${formatDate(existing.date)}.`, 'red');
  } else {
    setHint('date-hint', `Aller le ${formatDate(f.date)}. Indique la date du retour.`);
  }
  setTimeout(() => $('flight-date').focus(), 50);
}

function closeModal(id) { if (id === 'travelers-modal' && tvFirst) return; $(id).classList.remove('open'); if (id === 'detail-modal') detailId = null; if (id === 'stat-popup-modal') flushAlbumOrder(); }
function closeModalOnOverlay(e, id) { if (e.target === $(id)) closeModal(id); }

function onDurationTyped() {
  const el = $('duration');
  el.dataset.auto = '';
  const txt = el.value.trim(), mins = parseDuration(txt);
  if (!txt) setHint('duration-hint', '');
  else if (mins == null) setHint('duration-hint', 'Format non reconnu. Exemples : 2h 05m, 2:05, 125 (minutes).', 'red');
  else setHint('duration-hint', `Saisie à la main : ${fmtDur(mins) || '0h 00m'}`);
}

const tzPending = new Set();

// The duration is computed from the local times and the time zone of each airport.
// Without both time zones nothing is computed: a wrong value is worse than an empty field.
function recalcDuration() {
  updateFormMode();   // a date read on a boarding pass does not fire the form's events
  const depDate = $('flight-date').value, depTime = $('departure-time').value;
  const arrDateIn = $('arrival-date').value, arrTime = $('arrival-time').value;
  const from = $('from-code').value, to = $('to-code').value;
  if (!depDate || !depTime || !arrTime || !from || !to) return;

  const A = AIRPORTS[from], B = AIRPORTS[to];
  if (!A?.tz || !B?.tz) {
    if (tzPending.has(from) || tzPending.has(to)) setHint('duration-hint', 'Recherche du fuseau horaire…', 'loading');
    else setHint('duration-hint', 'Fuseau horaire inconnu pour un aéroport. Saisis la durée à la main (ex. 2h 05m).');
    return;
  }
  const dep = localToUTCDate(depDate, depTime, A.tz);
  let arr = localToUTCDate(arrDateIn || depDate, arrTime, B.tz);
  let note = '';
  if (arr <= dep && !arrDateIn) {
    // No arrival date given and the arrival is before the departure: the flight lands the next day
    const next = addDays(depDate, 1);
    arr = localToUTCDate(next, arrTime, B.tz);
    $('arrival-date').value = next;
    note = ' Arrivée le lendemain : date d\'arrivée remplie.';
  }
  const mins = Math.round((arr - dep) / 60000);
  if (mins <= 0) { setHint('duration-hint', 'L\'arrivée doit être après le départ.', 'red'); return; }
  if (mins > 24 * 60) { setHint('duration-hint', 'Plus de 24 heures : vérifie les dates et les heures.', 'red'); return; }
  $('duration').value = fmtDur(mins);
  $('duration').dataset.auto = '1';
  setHint('duration-hint', 'Calculée avec les fuseaux horaires ✓' + note, 'green');
}

async function saveFlight(e) {
  e.preventDefault();
  const thenReturn = upThenReturn;
  upThenReturn = false;
  if (saving) return;
  const from = $('from-code').value, to = $('to-code').value;
  if (!AIRPORTS[from] || !AIRPORTS[to]) { showToast('Choisis les deux aéroports dans la liste proposée.', true); return; }
  if (formUpcoming()) return saveUpcoming(thenReturn);
  if ($('flight-date').value > todayISO() && !pendingTrack) { showToast('Cette date n\'est pas encore passée. Pour un vol à venir, supprime ce vol, puis ajoute-le de nouveau.', true); return; }
  const durText = $('duration').value.trim();
  const durationMin = durText ? parseDuration(durText) : null;
  if (durText && !durationMin) { showToast('La durée n\'est pas reconnue. Exemples : 2h 05m, 2:05.', true); return; }

  const id = $('flight-id').value || uid();
  const existing = flights.find(f => f.id === id);
  const pgBefore = pgEarned(progression());   // to celebrate what this save unlocks
  const cabinClass = $('cabin-class').value;
  let dist = getDistance(from, to);
  if (!dist && existing && existing.from === from && existing.to === to) dist = existing.distKm;

  const flight = normalizeFlight({
    id, from, to,
    date: $('flight-date').value,
    departureTime: $('departure-time').value,
    arrivalDate: $('arrival-date').value,
    arrivalTime: $('arrival-time').value,
    durationMin,
    airline: $('airline').value, flightNumber: normFlightNumber($('flight-number').value), cabinClass,
    registration: $('registration').value, aircraftType: aircraftName($('aircraft-type').value),
    seat: $('seat').value.toUpperCase(), coTravelers: $('co-travelers').value, notes: $('notes').value,
    distKm: dist, co2kg: calcCO2(dist, cabinClass),
    schedDep: $('sched-dep').value, schedArr: $('sched-arr').value,
    real: pendingTrack ? { ...pendingTrack.real, ground: existing?.real?.ground } : existing?.real,
    historic: existing?.historic
  });
  if (flight.arrivalDate === flight.date) flight.arrivalDate = null;
  const label = `${from}-${to} du ${formatDate(flight.date)}`;

  const removePhoto = $('remove-photo').value === '1';
  const file = $('flight-photo').files[0];
  const btn = $('save-btn');
  saving = true; btn.disabled = true; btn.textContent = 'Enregistrement…';
  let uploaded = null;
  try {
    if (!removePhoto && file) {
      let dataUrl;
      try { dataUrl = await resizeImage(file); }
      catch (err) { showToast('Cette image ne peut pas être lue. Essaie un autre fichier.', true); return; }
      setStatus('busy', 'Envoi de la photo…');
      uploaded = `photos/${id}-${Date.now().toString(36)}.jpg`;
      await uploadPhoto(uploaded, dataUrl, `Photo du vol ${label}`);
      flight.photo = uploaded;
    } else if (!removePhoto && existing?.photo) {
      flight.photo = existing.photo;
    }
    let trackUploaded = null;
    if (pendingTrack) {
      setStatus('busy', 'Envoi du trajet…');
      trackUploaded = `traces/${id}-${Date.now().toString(36)}.json`;
      await queue(() => putFile(trackUploaded, utf8ToB64(JSON.stringify(pendingTrack.file) + '\n'), `Trajet Flightradar24 du vol ${label}`));
      flight.real = { ...flight.real, track: trackUploaded };
    }

    const weather = await weatherFor(flight, existing);
    if (weather) flight.weather = weather;

    const ok = await commitChange(() => {
      const idx = flights.findIndex(f => f.id === id);
      if (idx >= 0) flights[idx] = flight; else flights.push(flight);
    }, `${existing ? 'Modification' : 'Ajout'} du vol ${label}`);
    if (!ok) {
      if (uploaded) deletePhoto(uploaded, `Retrait d'une photo non utilisée`);
      if (trackUploaded) deletePhoto(trackUploaded, `Retrait d'un trajet non utilisé`);
      return;
    }
    if (existing?.real?.track && existing.real.track !== flight.real?.track) deletePhoto(existing.real.track, `Retrait de l'ancien trajet du vol ${label}`);
    pendingTrack = null;

    if (existing?.photo && existing.photo !== flight.photo) deletePhoto(existing.photo, `Retrait de l'ancienne photo du vol ${label}`);
    const alsoTo = existing ? [] : [...document.querySelectorAll('#also-other-list input:checked')].map(i => i.value).filter(id => CARNETS[id] && id !== carnet);
    closeModal('flight-modal');
    showToast(existing ? '✅ Vol modifié et enregistré.' : '✅ Vol ajouté et enregistré.');
    pgQuiet = true;
    try { renderAll(); } finally { pgQuiet = false; }
    celebrateNew(pgBefore);
    for (const id of alsoTo) {
      const other = CARNETS[id];
      setStatus('busy', `Ajout au carnet ${other.of}…`);
      copyToOtherCarnet(flight, id)
        .then(r => { setStatus('ok'); showToast(r === 'exists' ? `Ce vol est déjà dans le carnet ${other.of}.` : `✅ Ajouté aussi au carnet ${other.of}.`); })
        .catch(err => { setStatus('error', err.message); showToast(`Non ajouté au carnet ${other.of}. ${err.message || ''}`, true); });
    }
  } catch (err) {
    setStatus('error', err.message);
    showToast(`Non enregistré. ${err.message || ''}`, true);
  } finally {
    saving = false; btn.disabled = false; btn.textContent = 'Enregistrer';
  }
}

// The weather of a flight being saved: the one it has while its airports and times are the same, else asked (weather.js).
// Never blocks the save: without an answer in time, the flight is saved without it (outils/meteo.mjs fills it later)
let wxTable = null;
async function weatherFor(f, before) {
  const key = x => JSON.stringify([x.from, x.to, weatherMoments(x, AIRPORTS[x.from], AIRPORTS[x.to])]);
  const same = before?.weather && key(before) === key(f) ? before.weather : null;
  if (DEMO || (same?.from && same?.to)) return same;
  const get = async (url, ms) => { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(String(r.status)); return r.text(); };
  try {
    wxTable = wxTable || stationTable(await get('stations.txt', 3000));
  } catch (e) {}
  try {
    return normalizeWeather(await flightWeather(f, AIRPORTS[f.from], AIRPORTS[f.to], wxTable || new Map(), (url, kind) => get(url, kind === 'reports' ? 6000 : 4000))) || same;
  } catch (e) { return same; }
}

async function deleteFlight(id) {
  const f = flights.find(x => x.id === id);
  if (!f || saving) return;
  const label = `${f.from}-${f.to} du ${formatDate(f.date)}`;
  if (!confirm(`Supprimer le vol ${label} ?`)) return;
  saving = true;
  try {
    const ok = await commitChange(() => { flights = flights.filter(x => x.id !== id); }, `Suppression du vol ${label}`);
    if (!ok) return;
    if (f.photo) deletePhoto(f.photo, `Retrait de la photo du vol ${label}`);
    if (f.real?.track) deletePhoto(f.real.track, `Retrait du trajet du vol ${label}`);
    closeModal('detail-modal');
    showToast('🗑️ Vol supprimé.');
    renderAll();
  } finally { saving = false; }
}

// ═══════════════════════════════════════
//  WORLD AIRPORT LIST (OurAirports)
// ═══════════════════════════════════════
// 12.8 MB, so it is downloaded only when a search needs it, never at page load.
const extDb = { loaded: false, loading: false, failed: false };

function parseCSVLine(line) {
  const out = [];
  let field = '', inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (inQuote && line[i + 1] === '"') { field += '"'; i++; } else inQuote = !inQuote; }
    else if (c === ',' && !inQuote) { out.push(field); field = ''; }
    else field += c;
  }
  out.push(field);
  return out;
}

async function loadExtAirDb() {
  if (extDb.loaded || extDb.loading) return;
  extDb.loading = true; extDb.failed = false;
  refreshOpenAirportLists();
  try {
    let csv = null;
    for (const url of ['https://davidmegginson.github.io/ourairports-data/airports.csv',
      'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv']) {
      try { const r = await fetch(url); if (r.ok) { csv = await r.text(); break; } } catch (e) {}
    }
    if (!csv) throw new Error('download');
    const lines = csv.split(/\r?\n/);
    const head = parseCSVLine(lines[0]);
    const col = n => head.indexOf(n);
    const iT = col('type'), iN = col('name'), iLat = col('latitude_deg'), iLon = col('longitude_deg'),
      iC = col('iso_country'), iM = col('municipality'), iI = col('iata_code'), iE = col('elevation_ft');
    if ([iT, iN, iLat, iLon, iC, iM, iI].some(i => i < 0)) throw new Error('format');
    const VALID = new Set(['small_airport', 'medium_airport', 'large_airport']);
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const c = parseCSVLine(lines[i]);
      if (!VALID.has(c[iT])) continue;
      const iata = (c[iI] || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{3}$/.test(iata) || AIRPORTS[iata]) continue;   // known airports keep their time zone
      const lat = parseFloat(c[iLat]), lon = parseFloat(c[iLon]);
      if (isNaN(lat) || isNaN(lon)) continue;
      const name = (c[iN] || '').trim();
      const ft = parseFloat(c[iE]);
      AIRPORTS[iata] = { name, city: (c[iM] || '').trim() || name, country: (c[iC] || '').trim(), lat: +lat.toFixed(4), lon: +lon.toFixed(4), tz: null,
        ...(Number.isFinite(ft) ? { elev: Math.round(ft * 0.3048) } : {}) };
      frenchCity(AIRPORTS[iata]);
    }
    extDb.loaded = true;
  } catch (e) {
    extDb.failed = true;
  } finally {
    extDb.loading = false;
    refreshOpenAirportLists();
  }
}
function refreshOpenAirportLists() {
  ['from', 'to'].forEach(w => { if ($(w + '-list').classList.contains('open')) airportSearch(w); });
}

// ═══════════════════════════════════════
//  AIRPORT SEARCH
// ═══════════════════════════════════════
function airportSearch(which) {
  const input = $(which + '-input'), list = $(which + '-list');
  $(which + '-code').value = '';
  const q = norm(input.value).trim();
  if (q.length < 2) { list.classList.remove('open'); return; }

  const scored = [];
  for (const [code, ap] of Object.entries(AIRPORTS)) {
    const c = norm(ap.city), n = norm(ap.name), e = norm(ap.cityEn || '');
    const score = code === q ? 100 : code.startsWith(q) ? 80 : c.startsWith(q) || (e && e.startsWith(q)) ? 50 : n.startsWith(q) ? 40
      : c.includes(q) || (e && e.includes(q)) ? 30 : n.includes(q) ? 20 : 0;
    if (score) scored.push({ score, code, ap });
  }
  scored.sort((a, b) => b.score - a.score);
  const results = scored.slice(0, 12);

  let html = results.map(({ code, ap }) => `<div class="autocomplete-item" data-code="${esc(code)}">
      <span class="iata">${esc(code)}</span>${esc(ap.name)}<span class="city"> · ${esc([ap.city, ap.country].filter(Boolean).join(', '))}</span>
    </div>`).join('');
  if (extDb.loading) html += '<div class="autocomplete-item info">Chargement de la liste mondiale des aéroports…</div>';
  else if (extDb.failed) html += '<div class="autocomplete-item more" data-more="1">La liste mondiale ne se charge pas. Réessayer</div>';
  else if (!extDb.loaded) html += '<div class="autocomplete-item more" data-more="1">Chercher dans tous les aéroports du monde…</div>';
  else if (!results.length) html += '<div class="autocomplete-item info">Aucun aéroport trouvé</div>';
  list.innerHTML = html;
  list.classList.add('open');
  // Nothing in the short list: load the world list without waiting for a click
  if (!results.length && !extDb.loaded && !extDb.loading && !extDb.failed) loadExtAirDb();
}

function selectAirport(which, code) {
  const ap = AIRPORTS[code];
  if (!ap) return;
  $(which + '-input').value = airportLabel(code);
  $(which + '-code').value = code;
  $(which + '-list').classList.remove('open');
  if (!ap.tz) fetchAirportTimezone(code);
  recalcDuration();
}

// Airports from the world list come without a time zone. It is looked up once
// from the coordinates, then saved with the flight.
async function fetchAirportTimezone(code) {
  const ap = AIRPORTS[code];
  if (!ap || ap.tz || tzPending.has(code)) return;
  tzPending.add(code);
  try {
    const r = await fetch(`https://timeapi.io/api/timezone/coordinate?latitude=${ap.lat}&longitude=${ap.lon}`);
    const tz = r.ok ? (await r.json())?.timeZone : null;
    if (tz) { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ap.tz = tz; }   // throws if the name is not a real zone
  } catch (e) {}
  tzPending.delete(code);
  recalcDuration();
}

// ═══════════════════════════════════════
//  AIRCRAFT TYPE FROM REGISTRATION
// ═══════════════════════════════════════
// Type codes (ICAO) written the same way as the types already in the logbook
const TYPE_NAMES = {
  A318: 'Airbus A318', A319: 'Airbus A319', A320: 'Airbus A320', A321: 'Airbus A321',
  A19N: 'Airbus A319neo', A20N: 'Airbus A320neo', A21N: 'Airbus A321neo',
  A332: 'Airbus A330-200', A333: 'Airbus A330-300', A338: 'Airbus A330-800neo', A339: 'Airbus A330-900neo',
  A343: 'Airbus A340-300', A346: 'Airbus A340-600', A359: 'Airbus A350-900', A35K: 'Airbus A350-1000',
  A388: 'Airbus A380', BCS1: 'Airbus A220-100', BCS3: 'Airbus A220-300',
  B736: 'Boeing 737-600', B737: 'Boeing 737-700', B738: 'Boeing 737-800', B739: 'Boeing 737-900',
  B37M: 'Boeing 737 MAX 7', B38M: 'Boeing 737 MAX 8', B39M: 'Boeing 737 MAX 9', B3XM: 'Boeing 737 MAX 10',
  B744: 'Boeing 747-400', B748: 'Boeing 747-8', B752: 'Boeing 757-200', B753: 'Boeing 757-300',
  B763: 'Boeing 767-300', B764: 'Boeing 767-400', B772: 'Boeing 777-200', B77L: 'Boeing 777-200LR',
  B773: 'Boeing 777-300', B77W: 'Boeing 777-300ER', B788: 'Boeing 787-8', B789: 'Boeing 787-9', B78X: 'Boeing 787-10',
  E170: 'Embraer E170', E75L: 'Embraer E175', E75S: 'Embraer E175', E190: 'Embraer E190', E195: 'Embraer E195',
  E290: 'Embraer E190-E2', E295: 'Embraer E195-E2',
  AT72: 'ATR 72', AT75: 'ATR 72-500', AT76: 'ATR 72-600', AT45: 'ATR 42-500', AT46: 'ATR 42-600',
  DH8D: 'De Havilland Dash 8-400', CRJ9: 'Bombardier CRJ900', CRJX: 'Bombardier CRJ1000'
};
// One name per aircraft type, whatever the source wrote: an ICAO code (B738), a maker's model
// (Airbus A320-251N, Boeing 737-8JP, Embraer E195LR) or an older name of this logbook (Boeing B737-8 = a 737-800).
// A name it does not know is kept as written.
const AIRCRAFT_RULES = [
  [/A318/, 'A318'], [/A319(NEO|N$|-1[5-7]\dN)|A19N/, 'A319neo'], [/A319/, 'A319'],
  [/A320(NEO|-2[5-7]\dN)|A20N/, 'A320neo'], [/A320/, 'A320'],
  [/A321(NEO|-2[5-7]\dN)|A21N/, 'A321neo'], [/A321/, 'A321'],
  [/A3(50|5)-?(10|1000|1041)\b|A35K/, 'A350-1000'], [/A350|A359/, 'A350-900'], [/A380|A388/, 'A380'],
  [/A330-?(9|900)NEO|A339/, 'A330-900neo'], [/A330-?(3|300|3\d\d)\b|A333/, 'A330-300'], [/A330-?(2|200|2\d\d)\b|A332/, 'A330-200'],
  // The other MAX before the 8, which also takes a "737 MAX" without its number
  [/737-?7\s*MAX|MAX\s*7|B37M/, '737 MAX 7'], [/737-?9\s*MAX|MAX\s*9|B39M/, '737 MAX 9'], [/737-?10\b|MAX\s*10|B3XM/, '737 MAX 10'], [/737-?(8|800)?\s*MAX\s*8?|MAX\s*8|B38M|737-8-200/, '737 MAX 8'],
  [/737-?(800|8[0-9A-Z]{2}|8)\b|B738/, '737-800'], [/737-?(700|7[0-9A-Z]{2}|7)\b|B737\b/, '737-700'], [/737-?(900|9[0-9A-Z]{2}|9)(ER)?\b|B739/, '737-900'],
  [/747-?8|B748/, '747-8'], [/747-?4|B744/, '747-400'],
  [/777-?3\w*\(?ER|B77W/, '777-300ER'], [/777-?2\w*\(?LR|B77L/, '777-200LR'], [/777-?3\w\w|B773/, '777-300'], [/777-?2\w\w|B772/, '777-200'], [/\b777\b(?!-)/, '777'], [/787-?10|B78X/, '787-10'], [/787-?9|B789/, '787-9'], [/787-?8|B788/, '787-8'],
  [/E-?190-?E2|E290/, 'E190-E2'], [/E-?195-?E2|E295/, 'E195-E2'],
  [/(EMBRAER|ERJ|^E)-?\s*170|E170/, 'E170'], [/(EMBRAER|ERJ|^E)-?\s*175|E75/, 'E175'],
  [/(EMBRAER|ERJ|^E)-?\s*190|E190/, 'E190'], [/(EMBRAER|ERJ|^E)-?\s*195|E195/, 'E195']
];
function aircraftName(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  if (TYPE_NAMES[t.toUpperCase()]) return TYPE_NAMES[t.toUpperCase()];
  const u = t.toUpperCase().replace(/\bB(?=7\d7)/, '');   // "B737" written for "737"
  for (const [re, model] of AIRCRAFT_RULES) {
    if (!re.test(u)) continue;
    const maker = /^A\d/.test(model) ? 'Airbus' : /^E\d/.test(model) ? 'Embraer' : 'Boeing';
    return `${maker} ${model}`;
  }
  return t;
}

// ═══════════════════════════════════════
//  ROUTE FROM FLIGHT NUMBER
// ═══════════════════════════════════════
// adsbdb.com gives the route a flight number flies today. It fills only
// empty fields: an old flight may have used another route.
// ─── Boarding pass: reads its barcode (IATA BCBP standard) from a photo or a screenshot ───
// Everything happens on this device. The passenger name and the booking reference are not kept.
async function needZXing() {
  if (typeof ZXing !== 'undefined') return true;
  try { await loadScript('lib/zxing.min.js'); return typeof ZXing !== 'undefined'; }
  catch (e) { return false; }
}

async function decodeBarcode(file) {
  let img;
  try { img = await createImageBitmap(file); }
  catch (e) {
    img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = URL.createObjectURL(file);
    });
  }
  // The browser's own reader when it has one (Chrome on Android), else the ZXing library
  if ('BarcodeDetector' in window) {
    try {
      const found = await new BarcodeDetector({ formats: ['pdf417', 'aztec', 'qr_code', 'data_matrix'] }).detect(img);
      const text = found.map(b => b.rawValue).find(v => /^M[1-9]/.test(v || ''));
      if (text) return text;
    } catch (e) {}
  }
  if (!await needZXing()) throw new Error('Le lecteur de code-barres ne se charge pas. Vérifie la connexion internet.');
  const hints = new Map([
    [ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.PDF_417, ZXing.BarcodeFormat.AZTEC, ZXing.BarcodeFormat.QR_CODE, ZXing.BarcodeFormat.DATA_MATRIX]],
    [ZXing.DecodeHintType.TRY_HARDER, true]
  ]);
  const reader = new ZXing.MultiFormatReader();
  reader.setHints(hints);
  const w = img.width, h = img.height;
  // Several sizes and both orientations: a photo is rarely as clean as a screenshot
  for (const max of [1600, 1000, 2400]) {
    const k = Math.min(1, max / Math.max(w, h));
    for (const turn of [false, true]) {
      const c = document.createElement('canvas');
      const cw = Math.round(w * k), ch = Math.round(h * k);
      c.width = turn ? ch : cw; c.height = turn ? cw : ch;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (turn) { g.translate(ch, 0); g.rotate(Math.PI / 2); }
      g.drawImage(img, 0, 0, cw, ch);
      try {
        const text = reader.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText();
        if (text) return text;
      } catch (e) {}
    }
  }
  return null;
}

// IATA Resolution 792: 'M', number of legs, name (20), e-ticket flag, then for each leg 37 fixed characters
// (booking reference 7, from 3, to 3, airline 3, flight 5, day of the year 3, cabin 1, seat 4, sequence 5,
// status 1, size of the variable part 2 in hexadecimal) followed by that variable part.
function parseBoardingPass(text) {
  const s = String(text || '');
  if (!/^M[1-9]/.test(s) || s.length < 60) return null;
  const legs = [];
  let pos = 23;
  for (let i = 0; i < +s[1]; i++) {
    const seg = s.slice(pos, pos + 37);
    if (seg.length < 37) break;
    const from = seg.slice(7, 10).trim().toUpperCase(), to = seg.slice(10, 13).trim().toUpperCase();
    const carrier = seg.slice(13, 16).trim().toUpperCase();
    const num = seg.slice(16, 21).trim().toUpperCase().match(/^0*(\d+)([A-Z]?)$/);
    const day = parseInt(seg.slice(21, 24), 10);
    if (/^[A-Z]{3}$/.test(from) && /^[A-Z]{3}$/.test(to)) legs.push({
      from, to,
      flightNumber: carrier && num ? carrier + num[1] + num[2] : '',
      date: day >= 1 && day <= 366 ? boardingPassDate(day) : '',
      cabin: { F: 'first', A: 'first', P: 'first', J: 'business', C: 'business', D: 'business', I: 'business', Z: 'business', R: 'business', W: 'premium', E: 'premium' }[seg[24].toUpperCase()] || 'economy',
      seat: seg.slice(25, 29).trim().replace(/^0+/, '')
    });
    pos += 37 + (parseInt(seg.slice(35, 37), 16) || 0);
  }
  return legs.length ? legs : null;
}

// The barcode gives the day of the year only. A logbook records past flights and the next few:
// the year chosen gives the latest date that is at most 60 days after today.
function boardingPassDate(day) {
  const now = new Date(), y = now.getFullYear(), limit = now.getTime() + 60 * 864e5;
  const dates = [y + 1, y, y - 1].map(year => new Date(Date.UTC(year, 0, day)));
  return (dates.find(d => d.getTime() <= limit) || dates[2]).toISOString().slice(0, 10);
}

async function readBoardingPass(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  setHint('bp-status', '🔍 Lecture du code-barres…', 'loading');
  let legs = null;
  try { legs = parseBoardingPass(await decodeBarcode(file)); }
  catch (e) { setHint('bp-status', e.message || 'Lecture impossible.'); return; }
  if (!legs) { setHint('bp-status', 'Aucun code-barres de carte d\'embarquement trouvé. Essaie une image plus nette, avec le code-barres en entier.'); return; }
  const leg = legs[0];
  if ([leg.from, leg.to].some(c => !AIRPORTS[c])) await loadExtAirDb();
  ['from', 'to'].forEach(w => { if (AIRPORTS[leg[w]]) selectAirport(w, leg[w]); });
  if (leg.date) { $('flight-date').value = leg.date; recalcDuration(); }
  $('cabin-class').value = leg.cabin;
  if (leg.seat) $('seat').value = leg.seat;
  if (leg.flightNumber) {
    $('flight-number').value = leg.flightNumber;
    const airline = airlineForCode(leg.flightNumber);
    if (airline && !$('airline').value.trim()) $('airline').value = airline;
    onFlightNumberInput();   // finds the airline name
  }
  const missing = [leg.from, leg.to].filter(c => !AIRPORTS[c]);
  setHint('bp-status', `✓ Carte lue : ${[leg.flightNumber, `${leg.from} → ${leg.to}`, leg.date && formatDate(leg.date), leg.seat && 'siège ' + leg.seat].filter(Boolean).join(', ')}.`
    + (legs.length > 1 ? ` La carte contient ${legs.length} vols : le premier est rempli.` : '')
    + (missing.length ? ` Aéroport inconnu : ${missing.join(', ')}.` : '')
    + ' Vérifie avant d\'enregistrer.', 'green');
}

// ─── Flight detail: planned against real ───
// Planned times are local; each one is placed on the day (before, same, after) closest to what really happened.
function plannedUTC(f, time, tz, near) {
  if (!time || !tz || !f.date) return null;
  const days = [-1, 0, 1].map(d => localToUTCDate(addDays(f.date, d), time, tz));
  return near ? days.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0] : days[1];
}
const shortDur = m => (m < 60 ? `${m} min` : fmtDur(m));
// Planned door-to-door time, in minutes, from the planned local times and the time zones of the two airports
function plannedMin(f) {
  const A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!f.schedDep || !f.schedArr || !A?.tz || !B?.tz) return null;
  const dep = localToUTCDate(f.date, f.schedDep, A.tz);
  let arr = localToUTCDate(f.arrivalDate || f.date, f.schedArr, B.tz);
  while (arr <= dep) arr = new Date(arr.getTime() + 864e5);
  const m = Math.round((arr - dep) / 60000);
  return m > 0 && m < 24 * 60 ? m : null;
}
// Times and duration as shown on a flight: the real ones, else the planned ones, marked "prévu"
const PV = ' <small class="pv">prévu</small>';
const depShown = f => f.departureTime ? esc(f.departureTime) : f.schedDep ? esc(f.schedDep) + PV : '';
const arrShown = f => f.arrivalTime ? esc(f.arrivalTime) : f.schedArr ? esc(f.schedArr) + PV : '';
const EST = ' <small class="pv">estimé</small>';
function durShown(f) {
  if (f.durationMin) return fmtDur(f.durationMin);
  const m = plannedMin(f);
  if (m) return fmtDur(m) + PV;
  const km = f.distKm || getDistance(f.from, f.to);
  return km ? '≈ ' + fmtDur(Math.round(estFlightMin(km))) + EST : '';
}
// The same rule, in minutes (averages, sorting)
function durMinutes(f) {
  if (f.durationMin) return f.durationMin;
  const m = plannedMin(f);
  if (m) return m;
  const km = f.distKm || getDistance(f.from, f.to);
  return km ? Math.round(estFlightMin(km)) : 0;
}
function gapText(min, late = 'de retard', early = 'd\'avance') {
  if (min == null) return '';
  if (Math.abs(min) <= 2) return '<span class="gap-early">à l\'heure</span>';
  const v = shortDur(Math.abs(min));
  return min > 0 ? `<span class="gap-late">${v} ${late}</span>` : `<span class="gap-early">${v} ${early}</span>`;
}
// ─── Punctuality: one flight with a Flightradar24 track and planned times ───
// Delays in minutes. Departure: leaving the gate against the planned departure. Arrival: at the gate when the
// track goes on to it, else the landing, against the planned arrival (a gate time).
function flightPunct(f) {
  const r = f.real;
  if (!r || (!f.schedDep && !f.schedArr)) return null;
  const tA = AIRPORTS[f.from]?.tz, tB = AIRPORTS[f.to]?.tz;
  const d = iso => (iso ? new Date(iso) : null);
  const offBlock = d(r.offBlock), takeoff = d(r.takeoff), landing = d(r.landing), onBlock = d(r.onBlock);
  const sDep = plannedUTC(f, f.schedDep, tA, offBlock || takeoff), sArr = plannedUTC(f, f.schedArr, tB, onBlock || landing);
  const mins = (a, b) => (a && b ? Math.round((a - b) / 60000) : null);
  const gc = getDistance(f.from, f.to), air = mins(landing, takeoff);
  return {
    f, dep: mins(offBlock, sDep), arr: mins(onBlock || landing, sArr), atGate: !!onBlock,
    taxiOut: mins(takeoff, offBlock), taxiIn: mins(onBlock, landing), air, planned: mins(sArr, sDep),
    detour: gc && r.km ? r.km / gc - 1 : null, speed: r.km && air ? r.km / (air / 60) : null, alt: r.maxAltFt || null
  };
}
const ON_TIME_MIN = 15;   // on time: arrival less than 15 minutes after the planned time (the usual rule, also Flighty's)
const isWideBody = t => /A3[3-8]\d|A35|A38|7[4-8]7|74\d|76\d|77\d|78\d/.test(String(t || '').replace(/\s/g, ''));
function punctStats(list) {
  const P = list.map(flightPunct).filter(Boolean);
  const avg = (k, l = P) => { const v = l.map(p => p[k]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const arr = P.filter(p => p.arr != null);
  const onTime = arr.filter(p => p.arr < ON_TIME_MIN).length;
  const worst = arr.reduce((w, p) => (!w || p.arr > w.arr ? p : w), null);
  const byAl = {};
  arr.forEach(p => { if (p.f.airline) (byAl[p.f.airline] = byAl[p.f.airline] || []).push(p); });
  const airlines = Object.entries(byAl).map(([a, l]) => ({ a, n: l.length, arr: avg('arr', l), onTime: l.filter(p => p.arr < ON_TIME_MIN).length }))
    .sort((x, y) => y.n - x.n || x.arr - y.arr);
  return {
    P, n: P.length, nArr: arr.length, gate: P.filter(p => p.atGate).length, dep: avg('dep'), arr: avg('arr'), onTime,
    lateMin: arr.reduce((s, p) => s + Math.max(0, p.arr), 0), worst, taxiOut: avg('taxiOut'), taxiIn: avg('taxiIn'),
    detour: avg('detour'), speed: avg('speed'), alt: avg('alt'), air: avg('air'), planned: avg('planned'), airlines
  };
}
const signMin = m => (m == null ? '–' : `${m > 0 ? '+' : m < 0 ? '−' : ''}${shortDur(Math.abs(Math.round(m)))}`);
// "On this line": every dated flight in the same direction, with its punctuality when known
function lineHTML(from, to, exceptId) {
  const list = flights.filter(f => f.from === from && f.to === to);
  const mem = [];
  memoryTrips.forEach(t => t.legs.forEach(l => { if (l.from === from && l.to === to) mem.push({ l, y: String(l.date ? l.date.slice(0, 4) : l.year || t.when || t.year) }); }));
  if (list.length + mem.length < 2) return '';
  const S = punctStats(list);
  const count = key => { const c = {}; list.forEach(f => { if (f[key]) c[f[key]] = (c[f[key]] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]); };
  const types = count('aircraftType'), regs = count('registration');
  const alc = {};
  [...list.map(f => f.airline), ...mem.map(m => m.l.airline)].forEach(a => { if (a) alc[a] = (alc[a] || 0) + 1; });
  const als = Object.entries(alc).sort((a, b) => b[1] - a[1]);
  const fmt = l => l.map(([k, n]) => `${esc(k)}${n > 1 ? ` ×${n}` : ''}`).join(', ');
  const rows = [];
  if (list.length) rows.push(['Vols datés', String(list.length)]);
  if (mem.length) rows.push(['Vols de mémoire', `${mem.length} (${[...new Set(mem.map(m => m.y))].sort().join(', ')})`]);
  if (als.length) rows.push(['Compagnies', fmt(als)]);
  if (types.length) rows.push(['Avions', fmt(types)]);
  if (regs.length) rows.push(['Immatriculations', fmt(regs)]);
  if (S.nArr >= 2) {
    rows.push(['Arrivée', `${signMin(S.arr)} en moyenne · ${S.onTime} sur ${S.nArr} à l'heure`]);
    if (S.dep != null) rows.push(['Départ de la porte', `${signMin(S.dep)} en moyenne`]);
    if (S.air != null && S.planned != null) rows.push(['Durée', `${fmtDur(Math.round(S.air))} en vol en moyenne, ${fmtDur(Math.round(S.planned))} prévues porte à porte`]);
    if (S.detour != null) rows.push(['Distance', `+${Math.round(S.detour * 100)} % par rapport à la ligne droite, en moyenne`]);
  }
  return `<div style="margin-top:20px">
      <div class="section-label">🛫 Sur la ligne ${esc(from)} → ${esc(to)}</div>
      <table class="pr-table line-table"><tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody></table>
      <div class="pr-legend">Tous les vols dans ce sens${S.nArr >= 2 ? `, dont ${S.nArr} avec heures réelles et heures prévues` : ''}. Avions et immatriculations : vols datés seulement.</div>
    </div>`;
}
function planVsRealHTML(f) {
  const r = f.real, A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!r && !f.schedDep && !f.schedArr) return '';
  const tA = A?.tz, tB = B?.tz;
  const loc = (iso, tz) => iso && tz ? localParts(new Date(iso), tz).time : '–';
  const offBlock = r?.offBlock ? new Date(r.offBlock) : null, takeoff = r ? new Date(r.takeoff) : null, landing = r ? new Date(r.landing) : null;
  const sDep = plannedUTC(f, f.schedDep, tA, offBlock || takeoff);
  const onBlock = r?.onBlock ? new Date(r.onBlock) : null;
  let sArr = plannedUTC(f, f.schedArr, tB, onBlock || landing);
  if (sDep && sArr && !landing) while (sArr <= sDep) sArr = new Date(sArr.getTime() + 864e5);
  const mins = (a, b) => (a && b ? Math.round((a - b) / 60000) : null);
  const plannedDur = mins(sArr, sDep), airDur = mins(landing, takeoff);
  const gc = getDistance(f.from, f.to);
  const rows = [];
  rows.push(['Départ', f.schedDep || '–', r ? `${r.offBlock ? `porte ${loc(r.offBlock, tA)}, ` : ''}décollage ${loc(r.takeoff, tA)}` : '–',
    gapText(mins(offBlock, sDep)) + (offBlock && takeoff ? `<br><span class="muted">roulage ${shortDur(mins(takeoff, offBlock))}</span>` : '')]);
  rows.push(['Arrivée', f.schedArr || '–', r ? `atterrissage ${loc(r.landing, tB)}${r.onBlock ? `, porte ${loc(r.onBlock, tB)}` : ''}` : '–',
    gapText(mins(onBlock || landing, sArr)) + (onBlock && landing ? `<br><span class="muted">roulage ${shortDur(mins(onBlock, landing))}</span>` : '')]);
  rows.push(['Durée', plannedDur ? `${fmtDur(plannedDur)} <span class="muted">porte à porte</span>` : '–', airDur ? `${fmtDur(airDur)} <span class="muted">en vol</span>` : '–', '']);
  if (gc || r?.km) rows.push(['Distance', gc ? `${formatDist(gc)} <span class="muted">ligne droite</span>` : '–', r?.km ? `${formatDist(r.km)} <span class="muted">parcourus</span>` : '–',
    gc && r?.km ? `${r.km >= gc ? '+' : ''}${Math.round((r.km / gc - 1) * 100)} % de détour` : '']);
  if (r?.km && airDur) rows.push(['Vitesse moyenne', '', `${fmtInt(Math.round(r.km / (airDur / 60)))} km/h`, '']);
  if (r?.maxAltFt) rows.push(['Altitude maximale', '', `${fmtInt(r.maxAltFt)} pieds`, `${fmtInt(Math.round(r.maxAltFt * 0.3048 / 10) * 10)} m`]);
  return `<div style="margin-top:20px">
      <div class="section-label">🕒 Prévu et réel</div>
      <table class="pr-table"><thead><tr><th></th><th>Prévu</th><th>Réel</th><th>Écart</th></tr></thead>
        <tbody>${rows.map(c => `<tr>${c.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <div class="pr-legend">Heures locales de chaque aéroport.${!r ? '' : ` Réel : d'après ${r.source ? 'les données de ' + r.source : 'le trajet Flightradar24'}${r.fr24 ? ` (<a href="https://www.flightradar24.com/data/playback/${esc(r.fr24)}" target="_blank" rel="noopener" style="color:var(--accent2)">voir la page du vol</a>)` : ''}. L'arrivée prévue correspond à la porte : l'écart se mesure à la porte quand le trajet va jusqu'à elle, sinon à l'atterrissage.`}</div>
    </div>`;
}
function groundHTML(f) {
  const g = f.real?.ground;
  if (!g) return '';
  const cols = Object.keys(GROUND).filter(k => g.from[k] || g.to[k]);
  const row = (t, code, x) => `<tr><td>${t} ${esc(code)}</td>${cols.map(k => `<td>${esc(x[k] || '–')}</td>`).join('')}</tr>`;
  return `<div style="margin-top:20px">
      <div class="section-label">🚪 À l'aéroport</div>
      <table class="pr-table"><thead><tr><th></th>${cols.map(k => `<th>${GROUND[k]}</th>`).join('')}</tr></thead>
        <tbody>${row('Départ', f.from, g.from)}${row('Arrivée', f.to, g.to)}</tbody></table>
      <div class="pr-legend">D'après FlightAware${cols.includes('runway') ? ', ou le trajet pour la piste' : ''}.</div>
    </div>`;
}
// The weather at both airports, with its two sources. The licence of Open-Meteo (CC BY 4.0) asks for the link next to its data
const WX_LINK = (url, text) => `<a href="${url}" target="_blank" rel="noopener" style="color:inherit">${text}</a>`;
const WX_CREDIT = {
  report: `relevé de l'aéroport (${WX_LINK('https://mesonet.agron.iastate.edu/', 'Iowa Environmental Mesonet')})`,
  model: `modèle météo, à quelques degrés près (${WX_LINK('https://open-meteo.com/', 'Weather data by Open-Meteo.com')}, ${WX_LINK('https://creativecommons.org/licenses/by/4.0/deed.fr', 'CC BY 4.0')})`
};
const WX_NAME = { storm: '⛈️ orage', snow: '❄️ neige', rain: '🌧️ pluie', fog: '🌫️ brouillard' };
const degTxt = t => { const v = Math.round(Math.abs(t)); return `${t < 0 && v ? '−' : ''}${v}°`; };
function weatherHTML(f) {
  const w = f.weather;
  if (!w) return '';
  const ends = [['Départ', f.from, w.from], ['Arrivée', f.to, w.to]].filter(e => e[2]), wet = ends.some(e => e[2].wx), models = ends.filter(e => e[2].model);
  const text = x => (x.wx ? WX_NAME[x.wx] + (x.model ? ' probable' : '') : '–');
  const source = !models.length ? WX_CREDIT.report : models.length === ends.length ? WX_CREDIT.model
    : `${WX_CREDIT.report} ; pour ${esc(models[0][1])}, ${WX_CREDIT.model}`;
  return `<div style="margin-top:20px">
      <div class="section-label">🌡️ Météo</div>
      <table class="pr-table"><thead><tr><th></th><th>Température</th>${wet ? '<th>Temps</th>' : ''}</tr></thead>
        <tbody>${ends.map(([t, code, x]) => `<tr><td>${t} ${esc(code)}</td><td>${degTxt(x.t)}</td>${wet ? `<td>${text(x)}</td>` : ''}</tr>`).join('')}</tbody></table>
      <div class="pr-legend">Au décollage et à l'atterrissage. Source : ${source}.</div>
    </div>`;
}
const trackCache = new Map();
// The real track of a flight; without one (or when it cannot be read), no points
async function trackOf(f) {
  if (!f.real?.track) return { points: [] };
  try {
    if (!trackCache.has(f.real.track)) {
      const r = await ghFetch(ghUrl(f.real.track) + refQuery(), {}, true);
      trackCache.set(f.real.track, JSON.parse(await r.text()));
    }
    return trackCache.get(f.real.track);
  } catch (e) { return { points: [] }; }
}
// [lat, lon] points with longitudes that do not jump at the 180° meridian
function continuous(points) {
  const pts = points.map(p => [p[0], p[1]]);
  for (let i = 1; i < pts.length; i++) { while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360; while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360; }
  return pts;
}
// The map of a flight: the shortest line between the airports (dashed), and the real track when there is one
async function drawTrackMap(f, stillOpen) {
  const data = await trackOf(f);
  if (!stillOpen() || !$('pr-track')) return;
  const pts = continuous(data.points || []);
  const A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!A || !B) { $('pr-track').innerHTML = '<div class="detail-photo-msg" style="padding:16px">Aéroports sans coordonnées.</div>'; return; }
  const gc = A && B ? greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64) : [];
  // Longitudes kept continuous (a track across the 180° meridian), then framed with a margin
  const all = [...pts, ...gc];
  const lats = all.map(p => p[0]), lons = [...pts, ...gc].map(p => p[1]);
  let x0 = Math.min(...lons), x1 = Math.max(...lons), y0 = Math.min(...lats), y1 = Math.max(...lats);
  const padX = Math.max(1, (x1 - x0) * 0.08), padY = Math.max(1, (y1 - y0) * 0.12);
  x0 -= padX; x1 += padX; y0 -= padY; y1 += padY;
  // At least 2:1 wide, like the panel
  const kx = Math.cos(((y0 + y1) / 2) * D2R) || 1;
  let w = (x1 - x0) * kx, h = y1 - y0;
  if (w < h * 2) { const add = (h * 2 - w) / kx / 2; x0 -= add; x1 += add; w = (x1 - x0) * kx; }
  else { const add = (w / 2 - h) / 2; y0 -= add; y1 += add; h = y1 - y0; }
  const X = lon => ((lon - x0) * kx).toFixed(3), Y = lat => (y1 - lat).toFixed(3);
  const line = list => list.map((p, i) => (i ? 'L' : 'M') + X(p[1]) + ' ' + Y(p[0])).join('');
  // Country shapes come from the passport map (equirectangular, 2 units per degree): rescaled here
  const land = miniWorldPaths().map(p => `<path class="land" d="${p.d}"/>`).join('');
  const m = MINI;
  const t = `translate(${((m.x0 - x0) * kx).toFixed(3)} ${(y1 - m.y0).toFixed(3)}) scale(${(kx / m.k).toFixed(5)} ${(1 / m.k).toFixed(5)})`;
  $('pr-track').innerHTML = `<svg viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}" role="img" aria-label="${pts.length ? 'Trajet réel du vol' : 'Trajet théorique du vol'}">
      <g transform="${t}">${land}</g>
      <path class="gc" d="${line(gc)}"/>${pts.length ? `<path class="trk" d="${line(pts)}"/>` : ''}
      ${[A, B].filter(Boolean).map(a => `<circle class="ap" cx="${X(a.lon)}" cy="${Y(a.lat)}" r="${(Math.max(w, h) / 120).toFixed(3)}"/>`).join('')}
    </svg>`;
}

// ─── Flightradar24 track (CSV file downloaded from the flight's page) ───
// Columns: Timestamp, UTC, Callsign, Position ("lat,lon"), Altitude (ft), Speed (kts), Direction.
// Nothing is read from Flightradar24 itself: the file is the one downloaded with Arnaud's account.
let pendingTrack = null;   // { real, file } read from a CSV, saved with the flight

function parseFlightradarCSV(text) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  const head = parseCSVLine(lines[0] || '').map(h => h.trim().toLowerCase());
  const iT = head.indexOf('timestamp'), iP = head.indexOf('position'), iA = head.indexOf('altitude'), iS = head.indexOf('speed');
  if ([iT, iP, iA, iS].some(i => i < 0)) return null;
  const pts = [];
  for (let i = 1; i < lines.length; i++) {
    const c = parseCSVLine(lines[i]);
    const [lat, lon] = String(c[iP] || '').split(',').map(Number);
    const t = +c[iT], alt = +c[iA], spd = +c[iS];
    if ([t, lat, lon, alt, spd].every(Number.isFinite)) pts.push({ t, lat, lon, alt, spd });
  }
  pts.sort((a, b) => a.t - b.t);
  const firstAir = pts.findIndex(p => p.alt > 0);
  if (firstAir < 0) return null;
  let lastAir = pts.length - 1;
  while (lastAir > firstAir && pts[lastAir].alt <= 0) lastAir--;
  const air = pts.slice(firstAir, lastAir + 1);
  // Leaving the gate: the first move, when the track starts with the aircraft standing still
  const startMove = pts[0].spd === 0 ? pts.findIndex(p => p.spd > 0) : -1;
  const offBlock = startMove > 0 && startMove <= firstAir ? pts[startMove].t : null;
  // Landing: the first point on the ground after the last airborne one, else the last airborne point
  const landing = pts[lastAir + 1] ? pts[lastAir + 1].t : pts[lastAir].t;
  // Arrival at the gate: the last move on the ground after landing, when the track goes on to the gate
  const ground = pts.slice(lastAir + 1), moving = ground.filter(p => p.spd > 2);
  const onBlock = ground.length >= 10 && moving.length && moving[moving.length - 1].t - landing >= 120 ? moving[moving.length - 1].t : null;
  let km = 0;
  for (let i = 1; i < air.length; i++) km += haversineKm(air[i - 1].lat, air[i - 1].lon, air[i].lat, air[i].lon);
  return { pts, air, offBlock, takeoff: air[0].t, landing, onBlock, km, maxAltFt: Math.max(...air.map(p => p.alt)) };
}
function haversineKm(la1, lo1, la2, lo2) {
  const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin((lo2 - lo1) * D2R / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}
// Keeps the shape of the track with a few hundred points (Ramer-Douglas-Peucker on lat/lon)
function simplifyTrack(pts, eps = 0.002) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b], dx = B.lon - A.lon, dy = B.lat - A.lat, len = Math.hypot(dx, dy) || 1e-9;
    let best = -1, bestD = 0;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i].lon - A.lon) - dx * (pts[i].lat - A.lat)) / len;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (bestD > eps) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const isoUTC = t => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
// Local date and time ('YYYY-MM-DD', 'HH:MM') of a UTC moment in an IANA time zone
function localParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function nearestAirport(lat, lon) {
  let best = null, bestD = 40;   // km
  for (const [c, a] of Object.entries(AIRPORTS)) {
    const d = haversineKm(lat, lon, a.lat, a.lon);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

async function readFlightradarCSV(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const tr = parseFlightradarCSV(await file.text());
  if (!tr) { setHint('fr-status', 'Ce fichier n\'est pas un trajet Flightradar24 (CSV) lisible.', 'red'); return; }
  // Airports: kept if already chosen, else the ones under the first and last points of the track
  for (const [w, p] of [['from', tr.pts[0]], ['to', tr.pts[tr.pts.length - 1]]]) {
    if (!$(w + '-code').value) { const c = nearestAirport(p.lat, p.lon); if (c) selectAirport(w, c); }
  }
  const from = $('from-code').value, to = $('to-code').value;
  // Flight number from the file name (TG954_42c3e049.csv), when the field is empty
  const m = file.name.match(/^([A-Z0-9]{2}\d{1,4}[A-Z]?)_([a-z0-9]{6,12})\.csv$/i);
  if (m && !$('flight-number').value.trim()) { $('flight-number').value = m[1].toUpperCase(); onFlightNumberInput(); }
  for (const c of [from, to]) if (c && !AIRPORTS[c]?.tz) await fetchAirportTimezone(c);
  for (let i = 0; i < 60 && [from, to].some(c => tzPending.has(c)); i++) await new Promise(r => setTimeout(r, 100));
  const A = AIRPORTS[from], B = AIRPORTS[to];
  if (!A?.tz || !B?.tz) { setHint('fr-status', 'Choisis d\'abord les deux aéroports (fuseau horaire inconnu).', 'red'); return; }
  const dep = localParts(new Date(tr.takeoff * 1000), A.tz), arr = localParts(new Date(tr.landing * 1000), B.tz);
  // Times already written and different: ask before replacing them
  const before = [$('flight-date').value, $('departure-time').value, $('arrival-time').value];
  // (the date alone is prefilled with today for a new flight: it does not count)
  if ((before[1] || before[2]) && (before[0] !== dep.date || before[1] !== dep.time || before[2] !== arr.time)
    && !confirm(`Remplacer les heures réelles du vol ?\n\nAvant : ${before[0] ? formatDate(before[0]) : '–'}, décollage ${before[1] || '–'}, atterrissage ${before[2] || '–'}\nFlightradar24 : ${formatDate(dep.date)}, décollage ${dep.time}, atterrissage ${arr.time}`)) {
    setHint('fr-status', 'Import annulé : rien n\'a changé.');
    return;
  }
  $('flight-date').value = dep.date;
  $('departure-time').value = dep.time;
  $('arrival-date').value = arr.date !== dep.date ? arr.date : '';
  $('arrival-time').value = arr.time;
  $('duration').value = fmtDur(Math.round((tr.landing - tr.takeoff) / 60));
  $('duration').dataset.auto = '1';
  setHint('duration-hint', 'Durée en vol réelle, d\'après Flightradar24 ✓', 'green');
  const t0 = tr.air[0].t;
  pendingTrack = {
    real: { offBlock: tr.offBlock ? isoUTC(tr.offBlock) : null, takeoff: isoUTC(tr.takeoff), landing: isoUTC(tr.landing),
      onBlock: tr.onBlock ? isoUTC(tr.onBlock) : null,
      km: Math.round(tr.km), maxAltFt: tr.maxAltFt, fr24: m ? m[2].toLowerCase() : null, track: null },
    file: { source: 'Flightradar24', fr24: m ? m[2].toLowerCase() : null, flight: m ? m[1].toUpperCase() : null, from, to,
      takeoff: isoUTC(tr.takeoff), columns: ['lat', 'lon', 'altFt', 'sec'],
      points: simplifyTrack(tr.air).map(p => [+p.lat.toFixed(4), +p.lon.toFixed(4), Math.round(p.alt / 100) * 100, p.t - t0]) }
  };
  if (typeof WORLD !== 'undefined') Object.assign(pendingTrack.real, skyFacts(pendingTrack.file.points, pendingTrack.real.takeoff, pendingTrack.real.landing, A, B));
  setHint('fr-status', `✓ Trajet lu : décollage ${dep.time}, atterrissage ${arr.time} (heures locales), ${formatDist(Math.round(tr.km))} parcourus, `
    + `${fmtInt(tr.maxAltFt)} pieds au plus haut. Vérifie, puis enregistre.`, 'green');
  schedReminder(true);
}
// The CSV holds no planned times: while one is missing, says so and links to the flight's page, which shows them
// (STD and STA, in the local time of each airport; the last 7 days only without a paid plan)
let schedTrack = false;   // the flight in the form has a Flightradar24 track
function schedReminder(track = schedTrack) {
  schedTrack = track;
  const el = $('fr-sched'), missing = [['sched-dep', 'départ'], ['sched-arr', 'arrivée']].filter(([id]) => !$(id).value).map(x => x[1]);
  el.hidden = !track || !missing.length;
  if (el.hidden) return;
  const fn = normFlightNumber($('flight-number').value);
  const page = /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(fn)
    ? `la <a href="https://www.flightradar24.com/data/flights/${fn.toLowerCase()}" target="_blank" rel="noopener">page Flightradar24 du vol ${esc(fn)}</a>` : 'la page Flightradar24 du vol';
  el.innerHTML = `⚠️ <strong>Heures prévues à ajouter (${missing.join(' et ')})</strong> : le fichier CSV ne les contient pas. `
    + `Elles sont sur ${page}, colonnes STD (départ) et STA (arrivée). Sans abonnement, cette page ne montre que les 7 derniers jours.`;
}

let fnTimer = null, fnFound = null;

function normFlightNumber(v) { return String(v || '').toUpperCase().replace(/\s+/g, ''); }

// Airline name as already written in the logbook for the same code (SK -> "SAS")
function airlineForCode(fn) {
  const code = fn.slice(0, 2), counts = {};
  flights.forEach(f => { if (f.airline && normFlightNumber(f.flightNumber).slice(0, 2) === code) counts[f.airline] = (counts[f.airline] || 0) + 1; });
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}

function onFlightNumberInput() {
  clearTimeout(fnTimer);
  schedReminder();   // its link follows the flight number
  fnFound = null;
  const fn = normFlightNumber($('flight-number').value);
  if (!/^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(fn)) { setHint('fn-status', ''); return; }
  setHint('fn-status', '🔍 Recherche de la ligne…', 'loading');
  fnTimer = setTimeout(() => lookupFlightNumber(fn), 800);
}

async function lookupFlightNumber(fn) {
  const current = () => normFlightNumber($('flight-number').value) === fn && $('flight-modal').classList.contains('open');
  let route = null;
  try {
    const r = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(fn)}`);
    if (r.ok) route = (await r.json())?.response?.flightroute || null;
  } catch (e) {
    if (current()) setHint('fn-status', 'Service de recherche indisponible. Remplis les champs à la main.');
    return;
  }
  if (!current()) return;
  const o = route?.origin, d = route?.destination;
  if (!o?.iata_code || !d?.iata_code) { setHint('fn-status', 'Ligne non trouvée pour ce numéro. Remplis les champs à la main.'); return; }

  // Airports not in the built-in list are added from the answer; their time zone is looked up afterwards
  [o, d].forEach(a => {
    const code = String(a.iata_code).toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(code) || AIRPORTS[code] || !Number.isFinite(+a.latitude) || !Number.isFinite(+a.longitude)) return;
    AIRPORTS[code] = frenchCity({ name: String(a.name || code), city: String(a.municipality || a.name || code), country: String(a.country_iso_name || ''), lat: +(+a.latitude).toFixed(4), lon: +(+a.longitude).toFixed(4), tz: null });
  });
  const from = String(o.iata_code).toUpperCase(), to = String(d.iata_code).toUpperCase();
  const airline = airlineForCode(fn) || String(route.airline?.name || '');
  fnFound = { from, to, airline };

  const filled = [];
  if (!$('from-code').value && AIRPORTS[from]) { selectAirport('from', from); filled.push('départ'); }
  if (!$('to-code').value && AIRPORTS[to]) { selectAirport('to', to); filled.push('arrivée'); }
  if (!$('airline').value.trim() && airline) { $('airline').value = airline; filled.push('compagnie'); }

  const sameRoute = $('from-code').value === from && $('to-code').value === to;
  if (sameRoute) {
    setHint('fn-status', `✓ ${from} → ${to}${airline ? ' · ' + airline : ''}${filled.length ? ' (rempli : ' + filled.join(', ') + ')' : ''}`, 'green');
  } else {
    // Another route is already written: never replace it without asking
    const el = $('fn-status');
    el.className = 'form-hint';
    el.innerHTML = `Aujourd'hui, ${esc(fn)} relie ${esc(from)} → ${esc(to)}. C'était peut-être une autre ligne à l'époque. <a href="#" onclick="useFoundRoute();return false" style="color:var(--accent2)">Utiliser ${esc(from)} → ${esc(to)}</a>`;
  }
}

function useFoundRoute() {
  if (!fnFound) return;
  selectAirport('from', fnFound.from);
  selectAirport('to', fnFound.to);
  setHint('fn-status', `✓ ${fnFound.from} → ${fnFound.to}`, 'green');
}

let regTimer = null, foundType = '';

function onRegistrationInput() {
  clearTimeout(regTimer);
  const reg = $('registration').value.trim().toUpperCase();
  if (reg.length < 3) { setHint('reg-status', ''); return; }
  setHint('reg-status', '🔍 Recherche du type…', 'loading');
  regTimer = setTimeout(() => lookupAircraft(reg), 900);
}

async function lookupAircraft(reg) {
  const current = () => $('registration').value.trim().toUpperCase() === reg;
  const apply = (type, source) => {
    if (!current()) return;
    const field = $('aircraft-type');
    type = aircraftName(type);
    foundType = type;
    if (!field.value.trim() || field.dataset.auto === '1' || field.value.trim() === type) {
      field.value = type; field.dataset.auto = '1';
      setHint('reg-status', `✓ ${type} (${source})`, 'green');
    } else {
      // A type is already written: do not replace it without asking
      const el = $('reg-status');
      el.className = 'form-hint green';
      el.innerHTML = `Trouvé : ${esc(type)} (${esc(source)}). <a href="#" onclick="useFoundType();return false" style="color:var(--accent2)">Utiliser</a>`;
    }
  };

  // 1. The same aircraft already in the logbook
  const known = flights.find(f => f.registration === reg && f.aircraftType && f.id !== $('flight-id').value);
  if (known) { apply(known.aircraftType, 'déjà dans tes vols'); return; }

  // 2. adsbdb.com
  try {
    const r = await fetch(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(reg)}`);
    if (r.ok) {
      const a = (await r.json())?.response?.aircraft;
      const type = TYPE_NAMES[a?.icao_type] || [a?.manufacturer, a?.type].filter(Boolean).join(' ').trim();
      if (type) { apply(type, 'adsbdb.com'); return; }
    }
  } catch (e) {}

  // 3. planespotters.net, when the photo record names the aircraft
  try {
    const p = (await (await fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`)).json()).photos?.[0];
    const type = `${p?.aircraft?.manufacturer || ''} ${p?.aircraft?.model || ''}`.trim();
    if (type) { apply(type, 'planespotters.net'); return; }
  } catch (e) {}

  if (current()) setHint('reg-status', 'Type non trouvé. Choisis-le dans la liste ou écris-le.');
}
function useFoundType() {
  if (!foundType) return;
  $('aircraft-type').value = foundType; $('aircraft-type').dataset.auto = '1';
  setHint('reg-status', `✓ ${foundType}`, 'green');
}

// ═══════════════════════════════════════
//  PHOTOS IN THE FORM
// ═══════════════════════════════════════
function resizeImage(file, maxW = 1200, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
function showPhotoThumb(url) {
  const wrap = document.createElement('div');
  wrap.className = 'photo-thumb';
  const img = new Image(); img.src = url; img.alt = '';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = '✕'; btn.title = 'Retirer la photo'; btn.onclick = clearPhoto;
  wrap.append(img, btn);
  $('photo-preview').replaceChildren(wrap);
}
function previewPhoto(input) {
  const file = input.files[0];
  if (!file) return;
  $('photo-filename').textContent = file.name;
  $('remove-photo').value = '0';
  const reader = new FileReader();
  reader.onload = e => showPhotoThumb(e.target.result);
  reader.readAsDataURL(file);
}
function clearPhoto() {
  $('flight-photo').value = '';
  $('photo-preview').innerHTML = '';
  $('photo-filename').textContent = '';
  $('remove-photo').value = '1';
}

// ═══════════════════════════════════════
//  EXPORT / IMPORT
// ═══════════════════════════════════════
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportData() {
  if (!flights.length && !hasHistory()) { showToast('Aucun vol à exporter.', true); return; }
  download(new Blob([JSON.stringify(buildDoc(), null, 2)], { type: 'application/json' }), `carnet-de-vol-${carnet}-${todayISO()}.json`);
  showToast('📦 Fichier JSON exporté. Les photos restent dans le dépôt GitHub.');
}

// Runs fn on another logbook's data, then puts the open logbook back as it was
function withDoc(name, doc, fn) {
  // Everything applyDoc replaces, so the open logbook keeps its trips, homes and photos (an export must not lose them)
  const saved = { carnet, flights, routes, airlinesList, airportAirlines, memoryTrips, homes, historyUntil, countryStatus, aircraftPhotos, milestones };
  try {
    carnet = name;
    applyDoc(doc || { flights: [] });
    return fn();
  } finally {
    ({ carnet, flights, routes, airlinesList, airportAirlines, memoryTrips, homes, historyUntil, countryStatus, aircraftPhotos, milestones } = saved);
  }
}

// The sheets of the logbook in memory: detailed flights, history routes, airports and countries
function logbookSheets() {
  const sheets = [];
  if (flights.length) {
    const rows = [...flights].sort((a, b) => (b.date + b.departureTime).localeCompare(a.date + a.departureTime)).map(f => ({
      'Date': formatDate(f.date),
      'Départ': f.from, 'Ville de départ': AIRPORTS[f.from]?.city || '',
      'Arrivée': f.to, 'Ville d\'arrivée': AIRPORTS[f.to]?.city || '',
      'Compagnie': f.airline, 'N° de vol': f.flightNumber,
      'Immatriculation': f.registration, 'Type d\'avion': f.aircraftType,
      'Classe': CABIN_LABEL[f.cabinClass] || '',
      'Heure de départ': f.departureTime,
      'Date d\'arrivée': f.arrivalDate ? formatDate(f.arrivalDate) : '',
      'Heure d\'arrivée': f.arrivalTime,
      'Durée': fmtDur(f.durationMin),
      'Distance (km)': f.distKm || '',
      'CO2 (kg)': co2Of(f) || '',
      'Siège': f.seat, 'Voyagé avec': f.coTravelers, 'Notes': f.notes,
      'Photo': f.photo ? f.photo.replace(/^photos\//, '') : '',
      'Départ prévu': f.schedDep, 'Arrivée prévue': f.schedArr,
      'Départ de la porte': f.real?.offBlock && AIRPORTS[f.from]?.tz ? localParts(new Date(f.real.offBlock), AIRPORTS[f.from].tz).time : '',
      'Distance parcourue (km)': f.real?.km || '', 'Altitude maximale (pieds)': f.real?.maxAltFt || '',
      'Flightradar24': f.real?.fr24 ? `https://www.flightradar24.com/data/playback/${f.real.fr24}` : ''
    }));
    sheets.push(['Vols', rows, [12, 8, 16, 8, 16, 20, 10, 14, 22, 14, 10, 12, 10, 10, 12, 10, 6, 22, 40, 24, 10, 10, 10, 12, 12, 50]]);
  }
  const legs = allLegs().sort((a, b) => b.n - a.n || b.km - a.km);
  if (hasHistory()) {
    const rows = legs.map(l => {
      const r = routes.find(x => routeKey(x.from, x.to) === l.key);
      const al = Object.entries(l.al).sort((p, q) => q[1].n - p[1].n);
      return {
        'Aéroport A': l.a, 'Ville A': city(l.a), 'Aéroport B': l.b, 'Ville B': city(l.b),
        'Vols': l.n, 'Dont saisis en détail': l.flights,
        'De A vers B': l.unk ? '' : l.ab, 'De B vers A': l.unk ? '' : l.ba,
        'Répartition par sens': l.unk ? 'inconnue' : l.est ? 'estimée' : 'connue',
        'Distance par vol (km)': l.km, 'Distance totale (km)': l.km * l.n,
        'Durée estimée par vol': fmtDur(Math.round(estFlightMin(l.km))),
        'Compagnies': al.map(([name, v]) => al.length > 1 || v.n < l.n ? `${name} ×${v.n}` : name).join(', '),
        'Origine de la compagnie': al.length && !al.some(([, v]) => v.ded) ? (r?.known?.some(k => k.airline) ? 'de mémoire' : 'saisie')
          : !r || !(r.airline || r.airlineMix) ? '' : r.airlineEst ? 'déduite (probable)' : 'déduite (certaine)',
        'Années connues': Object.entries(l.years).sort().map(([y, n]) => n > 1 ? `${y} ×${n}` : y).join(', '),
        'Souvenirs': (r?.known || []).map(k => [k.airline, k.year, k.n > 1 ? `×${k.n}` : ''].filter(Boolean).join(' ')).join(', ')
      };
    });
    sheets.push(['Trajets', rows, [8, 16, 8, 16, 6, 10, 8, 8, 12, 10, 12, 12, 34, 20, 24, 40]]);
  }
  const ap = {};
  legs.forEach(l => {
    const one = (c, out, inn) => { const x = ap[c] = ap[c] || { n: 0, out: 0, inn: 0, unk: false }; x.n += l.n; x.out += out; x.inn += inn; if (l.unk) x.unk = true; };
    if (l.a === l.b) one(l.a, l.n, l.n);
    else { one(l.a, l.ab, l.ba); one(l.b, l.ba, l.ab); }
  });
  const alAt = {};
  Object.entries(airportAirlines).forEach(([c, list]) => { alAt[c] = new Set(list); });
  flights.forEach(f => { if (f.airline) [f.from, f.to].forEach(c => (alAt[c] = alAt[c] || new Set()).add(f.airline)); });
  sheets.push(['Aéroports', Object.entries(ap).sort((p, q) => q[1].n - p[1].n).map(([c, x]) => ({
    'Code': c, 'Nom': AIRPORTS[c]?.name || '', 'Ville': AIRPORTS[c]?.city || '', 'Pays': countryName(AIRPORTS[c]?.country || ''),
    'Latitude': AIRPORTS[c]?.lat ?? '', 'Longitude': AIRPORTS[c]?.lon ?? '',
    'Passages': x.n, 'Décollages': x.unk ? '' : x.out, 'Atterrissages': x.unk ? '' : x.inn,
    'Compagnies': [...(alAt[c] || [])].join(', ')
  })), [8, 40, 18, 18, 10, 10, 9, 10, 12, 60]]);
  const ci = countryInfo();
  sheets.push(['Pays', [...ci.visited, ...ci.stopover].map(r => ({
    'Pays': countryName(r.cc), 'Code': r.cc, 'Statut': STATUS_LABEL[r.status] || r.status,
    'Statut choisi à la main': r.overridden ? 'oui' : '', 'Vols': r.n || ''
  })), [24, 6, 20, 12, 8]]);
  return sheets;
}

function addSheets(wb, sheets, prefix = '') {
  sheets.forEach(([name, rows, widths]) => {
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = widths.map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, (prefix + name).slice(0, 31));
  });
}

async function exportExcel() {
  if (!flights.length && !hasHistory()) { showToast('Aucun vol à exporter.', true); return; }
  if (!await needXLSX()) return;
  const wb = XLSX.utils.book_new();
  addSheets(wb, logbookSheets());
  XLSX.writeFile(wb, `carnet-de-vol-${carnet}-${todayISO()}.xlsx`);
  showToast('📊 Fichier Excel exporté (sans les photos).');
}

// ─── Full backup: both logbooks as saved on GitHub, every photo, and a readable Excel copy, in one ZIP file ───
async function needJSZip() {
  if (typeof JSZip !== 'undefined') return true;
  try { await loadScript('lib/jszip.min.js'); return typeof JSZip !== 'undefined'; }
  catch (e) { showToast('Le module ZIP ne se charge pas. Vérifie la connexion internet.', true); return false; }
}

async function exportBackup() {
  if (!cfg) return;
  if (!await needJSZip() || !await needXLSX()) return;
  setStatus('busy', 'Sauvegarde : lecture des carnets…');
  try {
    const zip = new JSZip();
    const repo = zip.folder('depot-de-donnees');
    const docs = {};
    for (const name of Object.keys(CARNETS)) {
      const { doc } = await queue(() => readDataFile(CARNETS[name].file));
      if (!doc) continue;
      docs[name] = doc;
      repo.file(CARNETS[name].file, JSON.stringify(doc, null, 2) + '\n');
    }
    // The recap album (photos, videos and music of the recaps, for both logbooks)
    const { doc: travelersDoc } = await queue(() => readDataFile('config.json'));
    if (travelersDoc) repo.file('config.json', JSON.stringify(travelersDoc, null, 2) + '\n');
    await flushAlbumOrder();
    const { doc: albumDoc } = await queue(() => readDataFile(ALBUM_FILE));
    if (albumDoc) repo.file(ALBUM_FILE, JSON.stringify(albumDoc, null, 2) + '\n');
    const { doc: upDoc } = await queue(() => readDataFile(UP_FILE));
    if (upDoc) repo.file(UP_FILE, JSON.stringify(upDoc, null, 2) + '\n');
    const { doc: sheetDoc } = await queue(() => readDataFile(SHEET_FILE));
    if (sheetDoc) repo.file(SHEET_FILE, JSON.stringify(sheetDoc, null, 2) + '\n');
    const { doc: searchDoc } = await readSearches();
    if (searchDoc) repo.file(SEARCH_FILE, JSON.stringify(searchDoc, null, 2) + '\n');
    // Every file of the photos, traces, videos and music folders and of their subfolders (photos/album: the recaps),
    // including files nothing uses any more
    const files = [];
    const listDir = async dir => {
      let list = [];
      try { list = await (await ghFetch(ghUrl(dir) + refQuery())).json(); }
      catch (e) { if (e.status !== 404) throw e; }
      for (const x of Array.isArray(list) ? list : []) {
        if (x.type === 'file') files.push(x);
        else if (x.type === 'dir') await listDir(x.path);
      }
    };
    for (const dir of ['photos', 'traces', 'videos', 'music', 'recaps', 'flightaware']) await listDir(dir);
    for (let i = 0; i < files.length; i++) {
      setStatus('busy', `Sauvegarde : fichier ${i + 1} sur ${files.length}…`);
      const r = await ghFetch(ghUrl(files[i].path) + refQuery(), {}, true);
      repo.file(files[i].path, await r.arrayBuffer());
    }
    const nOf = re => files.filter(x => re.test(x.path)).length;
    const nPhotos = nOf(/^photos\/(?!album\/)/), nAlbum = nOf(/^photos\/album\/(?!.*-livre\.)/), nTraces = nOf(/^traces\//), nVideos = nOf(/^videos\//), nMusic = nOf(/^music\//), nRecaps = nOf(/^recaps\//);
    setStatus('busy', 'Sauvegarde : fichier Excel…');
    const wb = XLSX.utils.book_new();
    for (const [name, doc] of Object.entries(docs)) addSheets(wb, withDoc(name, doc, logbookSheets), CARNETS[name].label + ' - ');
    zip.file('carnets-de-vol.xlsx', XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const counts = Object.entries(docs).map(([name, doc]) => {
      const n = (doc.flights || []).length, h = (doc.routes || []).reduce((s, r) => s + (r.count || 0), 0);
      return `- Carnet ${CARNETS[name].of} : ${CARNETS[name].file}, ${n} vol(s) saisi(s)${h ? ` et ${h} vols d'historique` : ''}`;
    });
    zip.file('LISEZ-MOI.txt', [
      `Sauvegarde du carnet de vol, faite le ${formatDate(todayISO())}.`,
      '',
      'carnets-de-vol.xlsx : une copie lisible de tous les carnets (vols, trajets, aéroports, pays).',
      '',
      'depot-de-donnees : une copie exacte du dépôt GitHub de données.',
      ...counts,
      ...(upDoc?.flights?.length ? [`- ${UP_FILE} : ${upDoc.flights.length} vol(s) à venir, pas encore dans un carnet`] : []),
      ...(sheetDoc?.trips?.length ? [`- ${SHEET_FILE} : ${sheetDoc.trips.length} voyage(s) raconté(s), avec leurs étapes et leurs commentaires`] : []),
      `- photos : ${nPhotos} photo(s) des vols et des avions`,
      `- traces : ${nTraces} trajet(s) réel(s)`,
      ...(nOf(/^flightaware\//) ? [`- flightaware : ${nOf(/^flightaware\/brut\//)} réponse(s) de FlightAware, gardées telles quelles`] : []),
      `- album.json, photos/album, videos, music : l'album des récaps, ${nAlbum} photo(s), ${nVideos} vidéo(s), ${nMusic} musique(s)`,
      `- recaps : ${nRecaps} récap(s) figé(s) le 15 janvier de l'année suivante`,
      '',
      'Pour tout restaurer : copier le contenu du dossier depot-de-donnees dans un dépôt GitHub privé,',
      'puis connecter le site à ce dépôt. Pour un seul carnet : menu ☰, « Importer un fichier », avec le fichier JSON.',
      ''
    ].join('\r\n'));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    download(blob, `carnet-de-vol-sauvegarde-${todayISO()}.zip`);
    setStatus('ok');
    showToast(`💾 Sauvegarde complète : ${Object.keys(docs).length} carnets, ${nPhotos + nAlbum} photo(s), ${nVideos} vidéo(s), ${nMusic} musique(s) et ${nTraces} trajet(s).`);
  } catch (e) {
    setStatus('error', e.message);
    showToast(`Sauvegarde impossible. ${e.message || ''}`, true);
  }
}

function handleImport(input) {
  const file = input.files[0];
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  (ext === 'xlsx' || ext === 'xls' ? importExcel(file) : importJSON(file))
    .catch(err => showToast(`Import impossible. ${err.message || ''}`, true));
  input.value = '';
}

async function importJSON(file) {
  let data;
  try { data = JSON.parse(await file.text()); }
  catch (e) { throw new Error('Ce fichier n\'est pas un fichier JSON valide.'); }
  const list = Array.isArray(data) ? data : data?.flights;
  if (!Array.isArray(list)) throw new Error('Ce fichier ne contient pas de liste de vols.');
  addAirports(data.airports);
  await mergeImported(list.map(normalizeFlight).filter(Boolean));
}

function parseAnyDate(v) {
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const s = String(v ?? '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}$/.test(s)) { const d = XLSX.SSF.parse_date_code(parseInt(s)); return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }
  return '';
}

async function importExcel(file) {
  if (!await needXLSX()) return;
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  if (!rows.length) throw new Error('Le fichier Excel est vide.');
  const cabinMap = {};
  Object.entries({ economy: ['economy', 'economy class', 'économique', 'eco'], premium: ['premium economy', 'premium eco', 'premium', 'premium éco'],
    business: ['business', 'business class', 'affaires'], first: ['first', 'first class', 'première'] })
    .forEach(([k, names]) => names.forEach(n => { cabinMap[n] = k; }));
  const list = rows.map(row => {
    const raw = keys => { for (const k of keys) if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') return row[k]; return ''; };
    const g = keys => String(raw(keys)).trim();
    return normalizeFlight({
      from: g(['Départ', 'From', 'from']), to: g(['Arrivée', 'To', 'to']),
      date: parseAnyDate(raw(['Date', 'date'])),
      departureTime: g(['Heure de départ', 'Dep. Time', 'departureTime']),
      arrivalDate: parseAnyDate(raw(['Date d\'arrivée', 'Arr. Date', 'arrivalDate'])),
      arrivalTime: g(['Heure d\'arrivée', 'Arr. Time', 'arrivalTime']),
      duration: g(['Durée', 'Duration', 'duration']),
      airline: g(['Compagnie', 'Airline', 'airline']),
      flightNumber: g(['N° de vol', 'Flight #', 'flightNumber']),
      registration: g(['Immatriculation', 'Registration', 'registration']),
      aircraftType: g(['Type d\'avion', 'Aircraft Type', 'aircraftType']),
      cabinClass: cabinMap[g(['Classe', 'Cabin Class', 'cabinClass']).toLowerCase()] || 'economy',
      seat: g(['Siège', 'Seat', 'seat']),
      coTravelers: g(['Voyagé avec', 'Co-travelers', 'coTravelers']),
      notes: g(['Notes', 'notes']),
      distKm: parseFloat(g(['Distance (km)', 'distKm'])) || null,
      co2kg: parseFloat(g(['CO2 (kg)', 'CO₂ (kg)', 'co2kg'])) || null
    });
  });
  await mergeImported(list);
}

// An import only adds flights. It never replaces or removes the flights already saved.
async function mergeImported(list) {
  const incoming = list.filter(f => f.date && f.from && f.to);
  if (!incoming.length) throw new Error('Aucun vol valide dans ce fichier (il faut une date et deux aéroports).');
  const key = f => `${f.date}|${f.from}|${f.to}|${f.departureTime}`;
  const ids = new Set(flights.map(f => f.id)), keys = new Set(flights.map(key));
  const fresh = incoming.filter(f => !ids.has(f.id) && !keys.has(key(f)));
  if (!fresh.length) { showToast(`Rien à ajouter : les ${incoming.length} vols du fichier sont déjà dans le carnet.`); return; }
  if (!confirm(`Le fichier contient ${incoming.length} vol(s), dont ${fresh.length} nouveau(x).\n\nAjouter ${fresh.length} vol(s) ? Les vols déjà enregistrés ne changent pas.`)) return;

  if (fresh.some(f => !AIRPORTS[f.from] || !AIRPORTS[f.to])) await loadExtAirDb();
  setStatus('busy', 'Import en cours…');
  for (const f of fresh) {
    if (!f.distKm) f.distKm = getDistance(f.from, f.to) || null;
    if (!f.co2kg) f.co2kg = calcCO2(f.distKm, f.cabinClass) || null;
    if (f.photo && f.photo.startsWith('data:')) {
      const path = `photos/${f.id}.jpg`;
      try { await uploadPhoto(path, f.photo, `Photo du vol ${f.from}-${f.to} du ${formatDate(f.date)}`); f.photo = path; }
      catch (e) { f.photo = null; }
    }
  }
  const ok = await commitChange(() => { flights.push(...fresh); }, `Import de ${fresh.length} vol(s)`);
  if (ok) { showToast(`✅ ${fresh.length} vol(s) ajouté(s).`); renderAll(); }
}

// ═══════════════════════════════════════
//  START
// ═══════════════════════════════════════
document.addEventListener('click', e => {
  if (!e.target.closest('.autocomplete-wrap')) document.querySelectorAll('.autocomplete-list').forEach(l => l.classList.remove('open'));
  if (!e.target.closest('#menu')) $('menu').hidden = true;
});
['from', 'to'].forEach(which => {
  $(which + '-list').addEventListener('click', e => {
    const item = e.target.closest('.autocomplete-item');
    if (!item) return;
    if (item.dataset.code) selectAirport(which, item.dataset.code);
    else if (item.dataset.more) loadExtAirDb();
  });
});
// The logo and the name, top left: back to the home page (the passport), from anywhere
$('logo-home').addEventListener('click', e => {
  e.preventDefault();
  if (!cfg) return;
  document.querySelectorAll('.modal-overlay.open').forEach(m => closeModal(m.id));
  closeMapPanel();
  showView('passport');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = document.querySelectorAll('.modal-overlay.open');
  if (open.length) open.forEach(m => closeModal(m.id)); else closeMapPanel();
});
$('passport').addEventListener('click', e => {
  const stamp = e.target.closest('[data-country]');
  if (stamp) openCountrySheet(stamp.dataset.country);
});
// A row of a popup list: the weekday chart redraws the popup; anything else closes it and opens what the row names
function popupGo(t) {
  if (t.dataset.weekday) { showWeekdayPopup(+t.dataset.weekday); return; }
  if (t.dataset.over) { if (t.dataset.over === 'all') showFunPopup('over'); else showOverPopup(t.dataset.over); return; }
  closeModal('stat-popup-modal');
  if (t.dataset.tripGo) openTripCard(t.dataset.tripGo);
  else if (t.dataset.flight) openFlightDetail(t.dataset.flight);
  else if (t.dataset.mem) openMemoryFlight(...t.dataset.mem.split(':').map(Number));
  else if (t.dataset.route) openRouteOnMap(t.dataset.route);
  else if (t.dataset.airport) openAirportOnMap(t.dataset.airport);
  else if (t.dataset.person) openFlightsSearch(t.dataset.person);
}
const POPUP_GO = '[data-flight],[data-mem],[data-route],[data-airport],[data-person],[data-weekday],[data-over],[data-trip-go]';
$('stat-popup-body').addEventListener('click', e => {
  const b = e.target.closest('[data-set-status]');
  if (b && $('stat-popup-body').dataset.country) { setCountryStatus($('stat-popup-body').dataset.country, b.dataset.setStatus); return; }
  const t = e.target.closest(POPUP_GO);
  if (t) popupGo(t);
});
$('stat-popup-body').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target.closest(POPUP_GO);
  if (t && t.tagName === 'LI') { e.preventDefault(); popupGo(t); }
});
// Insolite: the tags of the yearly news
$('fun-container').addEventListener('click', e => {
  const t = e.target.closest('.nt-tag[data-kind]');
  if (!t) return;
  const { kind, key } = t.dataset;
  if (kind === 'country') openCountrySheet(key);
  else if (kind === 'airport') openAirportOnMap(key);
  else if (kind === 'route') openRouteOnMap(key);
  else showUsePopup(kind, key);
});
$('view-journal').addEventListener('click', e => {
  const y = e.target.closest('[data-journal-year]');
  if (y) { journalYear = y.dataset.journalYear; renderJournal(); return; }
  if (e.target.closest('#journal-add')) { openTripForm(); return; }
  if (e.target.closest('#journal-heritage,.j-unesco')) { showHeritage(); return; }
  if (e.target.closest('#journal-all')) {
    const all = [...document.querySelectorAll('#journal .j-trip')], open = !all.every(d => d.open);
    all.forEach(d => { d.open = open; if (open) openTrips.add(d.dataset.trip); else openTrips.delete(d.dataset.trip); });
    updateJournalAllButton();
  }
});
// A trip opened or closed by hand ('toggle' does not bubble: listened to on the way down)
$('journal').addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches?.('.j-trip')) return;
  if (d.open) { openTrips.add(d.dataset.trip); tripEye.observe(d); } else openTrips.delete(d.dataset.trip);
  updateJournalAllButton();
}, true);
$('view-map').addEventListener('click', e => {
  const y = e.target.closest('[data-map-year]');
  if (y) { mapYear = y.dataset.mapYear; closeMapPanel(); renderMap(); return; }
  const x = e.target.closest('[data-ext-airport]');
  if (x) focusAirport(x.dataset.extAirport);
});
$('charts-container').addEventListener('click', e => {
  const b = e.target.closest('[data-year-mode]');
  if (b && b.dataset.yearMode !== yearMode) { yearMode = b.dataset.yearMode; renderAnalytics(); }
  const al = e.target.closest('[data-airline-sort]');
  if (al && al.dataset.airlineSort !== airlineSort) { airlineSort = al.dataset.airlineSort; renderAnalytics(); }
});
$('flights-switch').addEventListener('click', e => {
  const view = e.target.closest('[data-flights-view]');
  if (view && view.dataset.flightsView !== flightsView) { flightsView = view.dataset.flightsView; renderFlightsTable(); }
});
$('flights-table').addEventListener('click', e => {
  const route = e.target.closest('[data-route]');
  if (route) { openRouteOnMap(route.dataset.route); return; }
  const item = e.target.closest('.fl[data-flight],.fl[data-mem]');
  if (item) item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : openFlightDetail(item.dataset.flight);
});
$('flights-table').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const route = e.target.closest('[data-route]');
  if (route) { e.preventDefault(); openRouteOnMap(route.dataset.route); return; }
  const item = e.target.closest('.fl[data-flight],.fl[data-mem]');
  if (item) { e.preventDefault(); item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : openFlightDetail(item.dataset.flight); }
});
// A detailed flight opens its card; a remembered flight opens its route on the map
const openJournalItem = item => item.dataset.flight ? openFlightDetail(item.dataset.flight)
  : item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : item.dataset.route && openRouteOnMap(item.dataset.route);
$('journal').addEventListener('click', e => {
  const ph = e.target.closest('[data-photo]');
  if (ph) { openTripPhoto(ph.dataset.photo); return; }
  const draw = e.target.closest('[data-plan-new]');
  if (draw) { makePlan(...draw.dataset.planNew.split('|')); return; }
  const pics = e.target.closest('[data-trip-album]');
  if (pics) { const t = oneTrip(pics.dataset.tripAlbum); if (t) openAlbum(+t.end.slice(0, 4), pics.dataset.tripAlbum); return; }
  const tell = e.target.closest('[data-trip-tell]');
  if (tell) { openFlownForm(tell.dataset.tripTell, tell); return; }
  const edit = e.target.closest('[data-stop-edit],[data-trip-edit]');
  if (edit) {
    const id = edit.dataset.tripEdit;
    if (!id) openStopForm(...edit.dataset.stopEdit.split('|'));
    else if ((sheets || []).find(x => x.id === id)?.keys.length) openFlownForm(edit.closest('.j-trip').dataset.trip, edit);
    else openTripForm(id);
    return;
  }
  const note = e.target.closest('[data-note-do]');
  if (note) { tripNoteClick(note); return; }
  const item = e.target.closest('.j-flight');
  if (item) openJournalItem(item);
});
$('journal').addEventListener('input', e => {
  const box = e.target.closest('[data-note]');
  if (box) noteDrafts.set(box.dataset.note, e.target.value);
});
$('journal').addEventListener('keydown', e => {
  const item = e.target.closest('.j-flight');
  if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openJournalItem(item); }
});
$('map-panel').addEventListener('click', e => {
  const t = e.target.closest('[data-flight],[data-route],[data-airport],[data-mem],.mp-close');
  if (!t) return;
  if (t.classList.contains('mp-close')) closeMapPanel();
  else if (t.dataset.mem) openMemoryFlight(...t.dataset.mem.split(':').map(Number));
  else if (t.dataset.flight) openFlightDetail(t.dataset.flight);
  else if (t.dataset.route) showRoutePanel(t.dataset.route);
  else if (t.dataset.airport) showAirportPanel(t.dataset.airport);
});

document.addEventListener('click', e => {
  const b = e.target.closest('[data-carnet]');
  if (b) switchCarnet(b.dataset.carnet);
});
window.addEventListener('hashchange', applyRoute);   // an address typed or pasted by hand

// The demo's names in the page, its banner, and no "disconnect" in the menu
function demoUI() {
  document.body.classList.add('demo');
  const bar = document.createElement('div');
  bar.id = 'demo-bar';
  bar.innerHTML = '<span><b>Mode démo</b> · Les carnets d\'exemple de Thomas et Léa, une famille inventée. Rien n\'est enregistré : tout s\'efface en quittant la page.</span> <a href="./">Quitter la démo</a>';
  document.body.prepend(bar);
}

// The travelers' list (config.json): returns false when the data repository has none yet
async function loadTravelers() {
  const { doc } = await queue(() => readDataFile('config.json'));
  if (!doc || !setTravelers(doc)) return false;
  try { localStorage.setItem(TRAVELERS_KEY, JSON.stringify(doc)); } catch (e) {}
  return true;
}
// The logbook to open: the one in the address, else the last one on this device, else the first traveler
function pickCarnet() {
  carnet = hashCarnet() || storedCarnet() || travelerIds()[0] || '';
  if (hashCarnet()) { try { localStorage.setItem(CARNET_KEY, carnet); } catch (e) {} }
}

async function init() {
  updateThemeButton();
  if (DEMO) demoUI();
  cfg = readCfg();
  if (!cfg) { showLanding(); return; }
  // The travelers: this device's copy at once (offline too), else the data repository before anything else
  try { setTravelers(JSON.parse(localStorage.getItem(TRAVELERS_KEY) || 'null')); } catch (e) {}
  if (!travelerIds().length) {
    try { if (!(await loadTravelers())) { firstLaunch(); return; } }
    catch (e) { showSetup(e.message); return; }
  } else {
    // A change made elsewhere (a traveler added or renamed) shows at the next opening, or now
    const before = JSON.stringify(CARNETS);
    loadTravelers().then(ok => {
      if (!ok || JSON.stringify(CARNETS) === before) return;
      renderWho(); showApp();
      if (!CARNETS[carnet]) switchCarnet(travelerIds()[0]); else updateCarnetUI();
    }).catch(() => {});
  }
  renderWho();
  pickCarnet();
  try { readUpcoming(JSON.parse(localStorage.getItem(UP_CACHE) || 'null')); } catch (e) {}
  try { readSheets(JSON.parse(localStorage.getItem(SHEET_CACHE) || 'null')); } catch (e) {}
  const askWho = !hashCarnet() && !storedCarnet() && travelerIds().length > 1;   // a new device: which logbook?
  const home = location.hash === '#accueil';   // the home page's own address, also for a connected device
  showApp();
  showView(hashRoute().view || 'passport', false);
  if (home) { try { history.replaceState(null, '', location.pathname + location.search + '#accueil'); } catch (e) {} showLanding(); }
  else if (!DEMO && askWho) openWhoModal();
  const cached = readCache();
  if (cached?.doc) {
    try { applyDoc(cached.doc); dataSha = cached.sha || null; renderAll(); } catch (e) {}
  }
  await reloadData(true);
}
init();
