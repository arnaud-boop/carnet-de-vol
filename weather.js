// Weather at take-off and at landing, read once then kept in the flight (weather): when the flight is saved (app.js), or
// by carnet-de-vol-data/outils/meteo.mjs. Two sources, both free and without a key:
// 1. the report the airport itself made (METAR), from the archive of the Iowa Environmental Mesonet of Iowa State
//    University (public domain): https://mesonet.agron.iastate.edu/request/download.phtml
// 2. without a report within the hour, a weather model, from Open-Meteo (CC BY 4.0): https://open-meteo.com
// Only the airports, their position and the times are sent, never the flight or the person.
// The model was checked on 22/12/2026 against the reports of 12 airports on random days: 1.4 degrees off on average, but
// up to 7. That is why a record (Insolite) is never taken from the model.
// weather = { from, to }, each { t (degrees C), wx?, model? } or null when not known.
//   wx: 'storm', 'snow', 'rain' or 'fog'. model: true when it comes from the model.
const WX_REPORTS = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py', WX_MODEL = 'https://archive-api.open-meteo.com/v1/archive';
const WX_HOUR = 36e5, WX_NEAR = 60 * 6e4;   // a report counts up to one hour away
// Model: rain (mm) and snow (cm) in the hour from which they are worth saying: then the report agrees two times out of
// three. Its fog is wrong four times out of five and it knows no storm: they are never said.
const WX_RAIN = 0.3, WX_SNOW = 0.1;

// A local date and time in an IANA time zone, as a UTC time in ms
function wxUTC(date, time, tz) {
  const local = Date.parse(`${date}T${time}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(local)).map(x => [x.type, x.value]));
  return 2 * local - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
}
// When the flight took off and landed, in ms: the real times, else those of the logbook, else the planned ones. null: unknown
function weatherMoments(f, A, B) {
  const day = 864e5, r = f.real, dep = f.departureTime || f.schedDep, arr = f.arrivalTime || f.schedArr;
  const from = r?.takeoff ? Date.parse(r.takeoff) : dep && A?.tz ? wxUTC(f.date, dep, A.tz) : null;
  let to = r?.landing ? Date.parse(r.landing) : arr && B?.tz ? wxUTC(f.arrivalDate || f.date, arr, B.tz) : null;
  if (!r?.landing && to != null && from != null && to <= from) to += day;   // the arrival date is not written: the next day
  return { from, to };
}

// ── The airport's report ──────────────────────────────────────────────────────
// stations.txt: "OSL ENGM" per line, the station of each airport (from OurAirports, public domain). A 4-letter code is its own station
function stationTable(text) { return new Map(text.split('\n').filter(Boolean).map(l => l.split(' '))); }
const stationOf = (code, table) => table.get(code) || (/^[A-Z]{4}$/.test(code || '') ? code : null);
// One request for both ends of a flight. ends: [{ st, ms }]
function reportsURL(ends) {
  const iso = ms => new Date(ms).toISOString().slice(0, 16) + ':00Z', T = ends.map(e => e.ms);
  return `${WX_REPORTS}?${[...new Set(ends.map(e => e.st))].map(s => 'station=' + encodeURIComponent(s)).join('&')}&data=tmpf&data=wxcodes`
    + `&sts=${iso(Math.min(...T) - WX_NEAR)}&ets=${iso(Math.max(...T) + WX_NEAR + 6e4)}&tz=UTC&format=onlycomma&report_type=3,4`;
}
// The lines of an answer: [{ st, ms, t, codes }]. Throws when the answer is not a table of reports (too many requests, failure)
function readReports(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/);
  if (!/^station,valid,tmpf,wxcodes/.test(head)) throw new Error('not reports');
  return lines.map(l => l.split(',')).map(([st, valid, f, codes]) => ({ st, ms: Date.parse(valid.replace(' ', 'T') + ':00Z'), t: f === '' || f === 'M' || !Number.isFinite(+f) ? null : +((+f - 32) / 1.8).toFixed(1) + 0, codes: codes === 'M' ? '' : codes || '' }))
    .filter(r => r.t != null && Number.isFinite(r.ms));
}
// The weather a report tells. In the vicinity (VC), shallow (MI), in patches (BC), partial (PR), lifted by the wind (DR, BL): not said
function reportWx(codes) {
  const at = codes.split(/\s+/).filter(c => c && !/^[-+]?(VC|MI|BC|PR|DR|BL)/.test(c)), has = re => at.some(c => re.test(c));
  return has(/TS/) ? 'storm' : has(/SN|SG|PL|IC/) ? 'snow' : has(/RA|DZ|GR|GS|UP/) ? 'rain' : has(/FG/) ? 'fog' : '';
}
// The report nearest to a moment. One that differs from the others around it by more than 5 degrees is a typing error: skipped
function reportAt(rows, st, ms) {
  const near = rows.filter(r => r.st === st && Math.abs(r.ms - ms) <= WX_NEAR).sort((a, b) => Math.abs(a.ms - ms) - Math.abs(b.ms - ms));
  const mid = near.map(r => r.t).sort((a, b) => a - b)[near.length >> 1], r = near.find(x => near.length < 3 || Math.abs(x.t - mid) <= 5);
  if (!r) return null;
  const wx = reportWx(r.codes);
  return { t: r.t, ...(wx ? { wx } : {}) };
}

// ── The model ─────────────────────────────────────────────────────────────────
const wxDay = ms => new Date(ms).toISOString().slice(0, 10);
// The days needed to know the weather at a moment (the hour after it may be the next day)
const weatherDays = ms => [wxDay(ms), wxDay(Math.ceil(ms / WX_HOUR) * WX_HOUR)];
// One request for several places on the same days. places: [{ lat, lon }]; first, last: 'YYYY-MM-DD'
function modelURL(places, first, last) {
  return `${WX_MODEL}?latitude=${places.map(p => (+p.lat).toFixed(3)).join(',')}&longitude=${places.map(p => (+p.lon).toFixed(3)).join(',')}`
    + `&start_date=${first}&end_date=${last}&hourly=temperature_2m,rain,snowfall&timezone=GMT`;
}
// The weather at a moment, from the hourly answer of one place: temperature between the two hours, rain and snow of the hour
// that contains the moment (they are sums of the past hour). null: not known
function modelAt(hourly, ms) {
  const T = (hourly?.time || []).map(t => Date.parse(t + ':00Z')), at = (k, t) => { const v = hourly[k]?.[T.indexOf(t)]; return Number.isFinite(v) ? v : null; };
  const h0 = Math.floor(ms / WX_HOUR) * WX_HOUR, h1 = Math.ceil(ms / WX_HOUR) * WX_HOUR;
  const a = at('temperature_2m', h0), b = at('temperature_2m', h1);
  if (a == null || b == null) return null;
  const wx = at('snowfall', h1) >= WX_SNOW ? 'snow' : at('rain', h1) >= WX_RAIN ? 'rain' : '';
  return { t: +(h1 > h0 ? a + (b - a) * (ms - h0) / (h1 - h0) : a).toFixed(1) + 0, ...(wx ? { wx } : {}), model: true };
}

// ── A flight ──────────────────────────────────────────────────────────────────
// The weather of one flight, ready for the data: { from, to }, or null when nothing is known. A moment to come, or an unknown
// time, gives null at that airport. table: see stationTable. get(url, kind) gives the text of an answer, kind 'reports' or 'model'
async function flightWeather(f, A, B, table, get, now = Date.now()) {
  const m = weatherMoments(f, A, B), out = { from: null, to: null };
  const ends = [['from', f.from, A], ['to', f.to, B]].filter(([k]) => m[k] != null && m[k] <= now).map(([k, code, ap]) => ({ k, ap, ms: m[k], st: stationOf(code, table) }));
  const known = ends.filter(e => e.st);
  if (known.length) {
    try {
      const rows = readReports(await get(reportsURL(known), 'reports'));
      known.forEach(e => { out[e.k] = reportAt(rows, e.st, e.ms); });
    } catch (e) {}
  }
  await Promise.all(ends.filter(e => !out[e.k] && Number.isFinite(e.ap?.lat) && Number.isFinite(e.ap?.lon)).map(async e => {
    try { const j = JSON.parse(await get(modelURL([e.ap], ...weatherDays(e.ms)), 'model')); out[e.k] = modelAt((Array.isArray(j) ? j[0] : j)?.hourly, e.ms); } catch (x) {}
  }));
  return out.from || out.to ? out : null;
}
