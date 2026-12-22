// What a flight saw on its way: the countries flown over, the sunsets and the sunrises.
// Computed once from the track, when it is imported (app.js) or by carnet-de-vol-data/outils/ciel.mjs, and kept in the
// flight (real.over, real.sun): the pages never have to read every track file. Needs WORLD (world.js).
const SKY_STEP_KM = 5, SKY_MIN_KM = 10;   // a country counts from 10 km inside its borders (the outlines are simplified)
const SKY_GAP_KM = 300;                   // no point for longer than that: the way flown is unknown, no country is counted there
const SKY_CC = { Kosovo: 'XK', Somaliland: 'SO', 'N. Cyprus': 'CY' };   // outlines without an ISO code
const SKY_PART = { AX: 'FI' };                                          // parts counted with their country, as for airports
const SKY_RAD = Math.PI / 180;

let skyLand = null;
function skyCountryAt(lat, lon) {
  if (!skyLand) skyLand = WORLD.countries.map(c => {
    const box = [180, -180, 90, -90];
    const rings = c.r.map(r => {
      const pts = [];
      for (let i = 0, x = 0, y = 0; i < r.length; i += 2) {
        x += r[i]; y += r[i + 1];
        const p = [x / 100, y / 100];
        box[0] = Math.min(box[0], p[0]); box[1] = Math.max(box[1], p[0]); box[2] = Math.min(box[2], p[1]); box[3] = Math.max(box[3], p[1]);
        pts.push(p);
      }
      return pts;
    });
    const cc = c.c || SKY_CC[c.n] || '';
    return { cc: SKY_PART[cc] || cc, box, rings };
  }).filter(c => c.cc);
  const hit = skyLand.find(({ box, rings }) => {
    if (lon < box[0] || lon > box[1] || lat < box[2] || lat > box[3]) return false;
    let inside = false;   // over all the rings of a country, so that a hole (Lesotho in South Africa) is outside
    for (const p of rings) for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i][1] > lat) !== (p[j][1] > lat) && lon < (p[j][0] - p[i][0]) * (lat - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) inside = !inside;
    }
    return inside;
  });
  return hit ? hit.cc : '';
}

function skyKm(a, b) {
  const h = Math.sin((b[0] - a[0]) * SKY_RAD / 2) ** 2 + Math.cos(a[0] * SKY_RAD) * Math.cos(b[0] * SKY_RAD) * Math.sin((b[1] - a[1]) * SKY_RAD / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// The point at a share t (0 to 1) of the shortest way from a to b
function skyBetween(a, b, t) {
  const w = skyKm(a, b) / 6371;
  if (w < 1e-6) return [a[0], a[1]];
  const v = p => [Math.cos(p[0] * SKY_RAD) * Math.cos(p[1] * SKY_RAD), Math.cos(p[0] * SKY_RAD) * Math.sin(p[1] * SKY_RAD), Math.sin(p[0] * SKY_RAD)];
  const A = v(a), B = v(b), ka = Math.sin((1 - t) * w) / Math.sin(w), kb = Math.sin(t * w) / Math.sin(w);
  const [x, y, z] = [0, 1, 2].map(i => ka * A[i] + kb * B[i]);
  return [Math.atan2(z, Math.hypot(x, y)) / SKY_RAD, Math.atan2(y, x) / SKY_RAD];
}
// Height of the sun above the horizon, in degrees (good to about 0.01 degree)
function skySun(lat, lon, ms) {
  const n = ms / 864e5 + 2440587.5 - 2451545, g = (357.528 + 0.9856003 * n) * SKY_RAD;
  const l = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * SKY_RAD, e = (23.439 - 4e-7 * n) * SKY_RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
  const h = (((18.697374558 + 24.06570982441908 * n) % 24) * 15 + lon) * SKY_RAD - ra;
  return Math.asin(Math.sin(lat * SKY_RAD) * Math.sin(dec) + Math.cos(lat * SKY_RAD) * Math.cos(dec) * Math.cos(h)) / SKY_RAD;
}

// Countries under the track, in the order flown: [{lat, lon...}] as in the track files, [lat, lon, altFt, sec]
function skyOver(points) {
  const km = new Map();
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = skyKm(a, b), n = Math.max(1, Math.round(d / SKY_STEP_KM));
    if (d > SKY_GAP_KM) continue;
    for (let k = 0; k < n; k++) {
      const cc = skyCountryAt(...skyBetween(a, b, (k + 0.5) / n));
      if (cc) km.set(cc, (km.get(cc) || 0) + d / n);
    }
  }
  return [...km].filter(([, d]) => d >= SKY_MIN_KM).map(([cc]) => cc);
}

// Sunsets and sunrises seen from the plane, minute by minute from take-off to landing. High up the horizon is lower than on
// the ground, so the sun sets later and rises earlier. Where the track has a hole, or without a track, the shortest way
// between the known points is close enough for the sun. from, to: { lat, lon }.
function skySunEvents(points, takeoff, landing, from, to) {
  const t0 = Date.parse(takeoff), min = (Date.parse(landing) - t0) / 60000;
  if (!(min > 0) || !from || !to) return null;
  const P = [[from.lat, from.lon, 0, 0], ...points.filter(p => p[3] > 0 && p[3] < min * 60), [to.lat, to.lon, 0, min * 60]];
  const S = [];
  for (let m = 0, i = 1; m <= min; m++) {
    while (i < P.length - 1 && P[i][3] < m * 60) i++;
    const a = P[i - 1], b = P[i], long = (b[3] - a[3]) / 60, since = m - a[3] / 60, t = long > 0 ? Math.max(0, Math.min(1, since / long)) : 0;
    const [lat, lon] = skyBetween(a, b, t);
    // In a hole: a usual climb and descent (1,800 ft a minute), up to 36,000 ft
    const ft = long > 10 ? Math.min(a[2] + 1800 * since, b[2] + 1800 * (long - since), Math.max(a[2], b[2], 36000)) : a[2] + (b[2] - a[2]) * t;
    S.push({ h: skySun(lat, lon, t0 + m * 60000), low: -0.833 - 1.76 / 60 * Math.sqrt(Math.max(0, ft) * 0.3048) });
  }
  const out = { set: 0, rise: 0 };
  let day = S[0].h > S[0].low, last = '';
  S.forEach((s, m) => {
    const up = s.h - s.low;
    if (day ? up > -0.2 : up < 0.2) return;   // a margin, so that a small change of altitude is not a sunset
    day = !day;
    // The sun that comes back only because the plane climbs is not a sunrise, and the same sunset is counted once
    const kind = day ? 'rise' : 'set', before = S[Math.max(0, m - 10)].h;
    if ((day ? s.h > before : s.h < before) && kind !== last) { out[kind]++; last = kind; }
  });
  return out;
}

// Both, ready for the data: { over, sun }. Without a track, the countries are unknown and "over" is left out.
function skyFacts(points, takeoff, landing, from, to) {
  const pts = Array.isArray(points) ? points : [], sun = skySunEvents(pts, takeoff, landing, from, to);
  return { ...(pts.length > 1 ? { over: skyOver(pts) } : {}), ...(sun ? { sun } : {}) };
}
