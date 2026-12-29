// ─── The plan of a town: water, parks and streets around the places of a trip ───
// Drawn once, when a place is put on the map, from OpenStreetMap (Overpass): only the corners of a square are sent, never a
// name. The result is kept in voyages.json, so the map itself calls no service. Also run by Node (tests/verifier.mjs).
const PLAN_API = 'https://overpass-api.de/api/interpreter';
const PLAN_STREETS = [   // from the finest: the widest town, in km, that shows them, then their kinds
  [4.5, 'motorway|trunk|primary|secondary|tertiary|pedestrian|residential|living_street|unclassified'],
  [9, 'motorway|trunk|primary|secondary|tertiary|pedestrian'], [16, 'motorway|trunk|primary|secondary|tertiary'],
  [60, 'motorway|trunk|primary|secondary'], [120, 'motorway|trunk|primary'], [Infinity, 'motorway|trunk']
];
const PLAN_MAX = 26000;   // characters: a dense town keeps only its larger streets
const planKm = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos(a[0] * Math.PI / 180)) * 111.32;

// The square to draw for these places ([lat, lon]), and the ones it holds: a place far from the others is left to an arrow.
// all: the surroundings of a town, that hold every place
function planBox(places, all) {
  const mid = k => { const v = places.map(p => p[k]).sort((a, b) => a - b), n = v.length; return (v[(n - 1) >> 1] + v[n >> 1]) / 2; };
  const c = [mid(0), mid(1)], far = places.map(p => planKm(p, c)).sort((a, b) => a - b);
  const reach = Math.max(3, 3 * far[(far.length - 1) >> 1], far[0]), kept = places.filter(p => all || planKm(p, c) <= reach);
  const lat = kept.map(p => p[0]), lon = kept.map(p => p[1]), y = (Math.min(...lat) + Math.max(...lat)) / 2, x = (Math.min(...lon) + Math.max(...lon)) / 2;
  const tall = (Math.max(...lat) - Math.min(...lat)) * 111.32, wide = (Math.max(...lon) - Math.min(...lon)) * 111.32 * Math.cos(y * Math.PI / 180);
  const km = 2.5 * Math.max(tall, wide, 0.9), dy = km / 2 / 111.32, dx = dy / Math.cos(y * Math.PI / 180);
  return { box: [y - dy, x - dx, y + dy, x + dx].map(v => +v.toFixed(4)), km, kept };
}
const planLevel = km => PLAN_STREETS.findIndex(([most]) => km <= most);
function planQuery({ box, km }) {
  const b = `(${box.join(',')})`;
  // Wider than a town: no parks nor ponds, but the rivers
  if (km > 16) return `[out:json][timeout:40];(way["natural"="water"](if:length()>${Math.round(km * 80)})${b};relation["natural"="water"]${b};way["waterway"="river"]${b};way["natural"="coastline"]${b};way["highway"~"^(${PLAN_STREETS[planLevel(km)][1]})$"]${b};);out tags geom;`;
  return `[out:json][timeout:30];(way["natural"="water"]${b};relation["natural"="water"]${b};way["natural"="coastline"]${b};way["leisure"~"^(park|garden)$"]${b};relation["leisure"="park"]${b};way["highway"~"^(${PLAN_STREETS[planLevel(km)][1]})$"]${b};);out tags geom;`;
}
async function fetchPlan(places, all) {
  const area = planBox(places, all);
  const r = await fetch(PLAN_API, { method: 'POST', body: new URLSearchParams({ data: planQuery(area) }), signal: AbortSignal.timeout(45000) });
  if (!r.ok) throw new Error(`OpenStreetMap ${r.status}`);
  return buildPlan(area, (await r.json()).elements || []);
}

// A line of [lat, lon] as an encoded polyline, five decimals (about 1 m)
function planEncode(pts) {
  let out = '', last = [0, 0];
  for (const p of pts) for (const k of [0, 1]) {
    const v = Math.round(p[k] * 1e5);
    let d = v - last[k];
    last[k] = v;
    d = d < 0 ? ~(d << 1) : d << 1;
    for (; d >= 32; d >>= 5) out += String.fromCharCode((32 | (d & 31)) + 63);
    out += String.fromCharCode(d + 63);
  }
  return out;
}
// Fewer points, never further than tol meters from the line (Douglas-Peucker)
function planSimplify(pts, tol) {
  if (pts.length < 3) return pts;
  const c = Math.cos(pts[0][0] * Math.PI / 180), xy = pts.map(p => [p[1] * 111320 * c, p[0] * 111320]), keep = new Set([0, pts.length - 1]), todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop(), [ax, ay] = xy[a], [bx, by] = xy[b], L = (bx - ax) ** 2 + (by - ay) ** 2;
    let most = tol, at = 0;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = xy[i], t = L ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L)) : 0, d = Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay));
      if (d > most) { most = d; at = i; }
    }
    if (at) { keep.add(at); todo.push([a, at], [at, b]); }
  }
  return pts.filter((p, i) => keep.has(i));
}
const planSame = (a, b) => a[0] === b[0] && a[1] === b[1];
// Pieces put end to end. turn: a piece may be turned round (not a coast: its direction says where the sea is)
function planJoin(lines, turn = true) {
  const all = lines.filter(l => l.length > 1).map(l => [...l]), key = p => p.join(), closed = l => planSame(l[0], l[l.length - 1]);
  for (let i = 0; i < all.length; i++) {
    for (let grown = true; grown && all[i] && !closed(all[i]);) {
      grown = false;
      const end = key(all[i][all[i].length - 1]);
      for (let j = i + 1; j < all.length; j++) {
        if (!all[j] || closed(all[j])) continue;
        const from = key(all[j][0]) === end, back = turn && key(all[j][all[j].length - 1]) === end;
        if (!from && !back) continue;
        all[i].push(...(from ? all[j] : all[j].reverse()).slice(1));
        all[j] = null; grown = true;
        break;
      }
      if (grown) continue;
      const start = key(all[i][0]);
      for (let j = i + 1; j < all.length; j++) {
        if (!all[j] || closed(all[j])) continue;
        const to = key(all[j][all[j].length - 1]) === start, back = turn && key(all[j][0]) === start;
        if (!to && !back) continue;
        all[i] = [...(to ? all[j] : all[j].reverse()), ...all[i].slice(1)];
        all[j] = null; grown = true;
        break;
      }
    }
    if (!all[i]) { all.splice(i, 1); i--; }
  }
  return all.filter(Boolean);
}
// The part of a ring inside the square (Sutherland-Hodgman)
function planClipRing(ring, [s, w, n, e]) {
  let r = planSame(ring[0], ring[ring.length - 1]) ? ring.slice(0, -1) : ring;
  for (const [k, lim, sign] of [[0, s, 1], [0, n, -1], [1, w, 1], [1, e, -1]]) {
    const out = [];
    r.forEach((a, i) => {
      const b = r[(i + 1) % r.length], ia = (a[k] - lim) * sign >= 0, ib = (b[k] - lim) * sign >= 0;
      if (ia) out.push(a);
      if (ia !== ib) { const t = (lim - a[k]) / (b[k] - a[k]), p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; p[k] = lim; out.push(p); }
    });
    r = out;
    if (r.length < 3) return null;
  }
  return [...r, r[0]];
}
// The pieces of a line inside the square, cut exactly on its sides
function planClipLine(pts, [s, w, n, e]) {
  const out = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], d = [b[0] - a[0], b[1] - a[1]];
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-d[0], a[0] - s], [d[0], n - a[0]], [-d[1], a[1] - w], [d[1], e - a[1]]]) {
      if (!p) { if (q < 0) t0 = 2; } else if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
    }
    if (t0 >= t1) { if (cur) { out.push(cur); cur = null; } continue; }
    const at = t => (t === 0 ? a : t === 1 ? b : [Math.min(n, Math.max(s, a[0] + t * d[0])), Math.min(e, Math.max(w, a[1] + t * d[1]))]);
    if (!cur || t0 > 0) { if (cur) out.push(cur); cur = [at(t0)]; }
    cur.push(at(t1));
    if (t1 < 1) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
const planArea = r => r.slice(1).reduce((sum, b, i) => sum + (r[i][1] * b[0] - b[1] * r[i][0]), 0) / 2;   // square degrees, positive when it turns to the left
const planSize = r => Math.abs(planArea(r)) * 111320 ** 2 * Math.cos(r[0][0] * Math.PI / 180);   // square meters
// The sea from the coast lines: they are drawn with the land on their left, so the water closes along the sides, clockwise.
// Returns its shape as rings (the islands are holes), or null without a coast
function planSea(coast, box) {
  const [s, w, n, e] = box, H = n - s, L = e - w, round = 2 * (H + L), lines = planJoin(coast, false), open = [], islands = [];
  const side = ([y, x]) => (n - y < 1e-9 ? x - w : e - x < 1e-9 ? L + n - y : y - s < 1e-9 ? L + H + e - x : x - w < 1e-9 ? 2 * L + H + y - s : null);   // the way along the sides, clockwise from the north-west
  for (const l of lines) {
    const inside = l.every(p => p[0] > s && p[0] < n && p[1] > w && p[1] < e);
    if (inside && planSame(l[0], l[l.length - 1])) { islands.push(l); continue; }
    for (const cut of planClipLine(planSame(l[0], l[l.length - 1]) ? turnTo(l) : l, box)) {
      const a = side(cut[0]), b = side(cut[cut.length - 1]);
      if (a != null && b != null) open.push({ cut, a, b });
    }
  }
  // A closed coast that leaves the square starts from a point outside, so that no piece is cut in two
  function turnTo(l) { const i = l.findIndex(p => p[0] < s || p[0] > n || p[1] < w || p[1] > e); return i > 0 ? [...l.slice(i, -1), ...l.slice(0, i + 1)] : l; }
  if (!open.length) return islands.some(r => planArea(r) > 0) ? [[[n, w], [n, e], [s, e], [s, w], [n, w]], ...islands] : null;
  const corners = [[L, [n, e]], [L + H, [s, e]], [2 * L + H, [s, w]], [round, [n, w]]], rings = [], ahead = (from, to) => (to - from + round) % round;
  while (open.length) {
    const first = open.shift(), ring = [...first.cut];
    for (let last = first; ;) {
      const next = [first, ...open].sort((x, y) => ahead(last.b, x.a) - ahead(last.b, y.a))[0], way = ahead(last.b, next.a);
      ring.push(...corners.map(([t, p]) => [ahead(last.b, t % round), p]).filter(([t]) => t > 0 && t < way).sort((x, y) => x[0] - y[0]).map(([, p]) => p));
      if (next === first) break;
      open.splice(open.indexOf(next), 1);
      ring.push(...next.cut);
      last = next;
    }
    rings.push([...ring, ring[0]]);
  }
  return [...rings, ...islands];
}
// What Overpass answered, as the "plan" of voyages.json. A shape is its rings, one space between them (the others are holes)
function buildPlan({ box, km }, elements) {
  const line = g => (g || []).filter(Boolean).map(p => [p.lat, p.lon]), tol = Math.max(3, km * 1.2), coast = [], shapes = { water: [], parks: [] }, streets = [], rivers = new Map();
  for (const el of elements) {
    const t = el.tags || {};
    if (t.highway) { if (t.area !== 'yes') streets.push({ kind: t.highway, name: t.name || t.highway, pts: line(el.geometry) }); continue; }
    if (t.waterway) { rivers.set(t.name || '', [...(rivers.get(t.name || '') || []), line(el.geometry)]); continue; }
    if (t.natural === 'coastline') { coast.push(line(el.geometry)); continue; }
    const rings = planJoin(el.type === 'relation' ? (el.members || []).filter(m => m.type === 'way').map(m => line(m.geometry)) : [line(el.geometry)]).filter(r => r.length > 3 && planSame(r[0], r[r.length - 1]));
    if (rings.length) shapes[t.natural === 'water' ? 'water' : 'parks'].push(rings);
  }
  const sea = planSea(coast, box), draw = (rings, least) => rings.map(r => planClipRing(r, box)).filter(r => r && planSize(r) > least).map(r => planEncode(planSimplify(r, tol))).join(' ');
  const least = Math.max(150, km * km * 40), plan = { box, water: [...(sea ? [sea] : []), ...shapes.water].map(r => draw(r, least)).filter(Boolean), parks: shapes.parks.map(r => draw(r, least * 8)).filter(Boolean) };
  if (rivers.size) plan.rivers = [...rivers.keys()].sort().flatMap(k => planJoin(rivers.get(k))).flatMap(l => planClipLine(l, box)).map(l => planEncode(planSimplify(l, tol * 1.3)));
  for (let level = planLevel(km); level < PLAN_STREETS.length; level++) {
    const kinds = new Set(PLAN_STREETS[level][1].split('|')), by = new Map();
    streets.filter(x => kinds.has(x.kind)).forEach(x => by.set(x.name, [...(by.get(x.name) || []), x.pts]));
    plan.streets = [...by.keys()].sort().flatMap(k => planJoin(by.get(k))).flatMap(l => planClipLine(l, box)).map(l => planEncode(planSimplify(l, tol * 1.3)));
    if (JSON.stringify(plan).length <= PLAN_MAX) break;
  }
  return plan;
}
