// Check of the data format (MAINTENANCE.md, section 5), on a folder that holds a copy of the data repository:
//   node tests/donnees.mjs [data folder]
// Also run by tests/verifier.mjs. Reads only, writes nothing.
// "Erreur": something the site would show wrong, or a rule of the project that is broken (private data, a missing file).
// "À vérifier": unusual, but the site copes.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /^[A-Z0-9]{3,4}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CABINS = ['', 'economy', 'premium', 'business', 'first'];
const STATUS = ['visited', 'stopover', 'land'];
// Never stored (project rule): booking references, ticket, loyalty or passport numbers, prices, phones, addresses
const PRIVATE_KEY = /pnr|booking|reservation|ticket|loyalty|frequent|passport|price|prix|fare|phone|telephone|address|adresse|email/i;
const TICKET_NUMBER = /\b\d{3}[- ]?\d{10}\b/;   // 13-digit e-ticket number

const isDate = s => typeof s === 'string' && DATE.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);
const isNum = (v, min = -Infinity, max = Infinity) => typeof v === 'number' && isFinite(v) && v >= min && v <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const validTz = tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch (e) { return false; } };

export function verifierDonnees(dir) {
  const errors = [], warnings = [], counts = {};
  const err = (where, m) => errors.push(`${where} : ${m}`);
  const warn = (where, m) => warnings.push(`${where} : ${m}`);
  const read = f => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { err(f, existsSync(join(dir, f)) ? `JSON illisible (${e.message})` : 'fichier absent'); return null; } };
  const fileThere = (where, p, prefix) => {
    if (typeof p !== 'string' || !p) return err(where, 'chemin de fichier vide');
    if (prefix && !p.startsWith(prefix)) err(where, `chemin « ${p} » hors du dossier ${prefix}`);
    if (!existsSync(join(dir, p)) && !existsSync(join(dir, p + '.json'))) err(where, `fichier « ${p} » absent du dépôt`);
  };
  // Keys that must never exist, at any depth, and e-ticket numbers in any text
  const scanPrivate = (where, v, path = '') => {
    if (Array.isArray(v)) v.forEach((x, i) => scanPrivate(where, x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (PRIVATE_KEY.test(k)) err(where, `champ privé interdit « ${path}${path ? '.' : ''}${k} »`);
      scanPrivate(where, x, `${path}${path ? '.' : ''}${k}`);
    }
    else if (typeof v === 'string' && TICKET_NUMBER.test(v)) err(where, `${path} ressemble à un numéro de billet`);
  };

  // The travelers: config.json lists each logbook ({ schema, travelers: [{ id, name, file, gender, aka }] })
  const CARNETS = {};
  const conf = read('config.json');
  if (conf) {
    if (conf.schema !== 1) err('config.json', `schema = ${JSON.stringify(conf.schema)}, attendu 1`);
    if (!Array.isArray(conf.travelers) || !conf.travelers.length) err('config.json', 'travelers doit être une liste d\'au moins un voyageur');
    for (const [i, t] of (conf.travelers || []).entries()) {
      const w = `config.json, voyageur n° ${i + 1}`;
      if (!/^[a-z0-9-]{1,30}$/.test(t?.id || '')) err(w, `identifiant « ${t?.id} » invalide (lettres minuscules, chiffres, tirets)`);
      else if (CARNETS[t.id]) err(w, `identifiant ${t.id} en double`);
      if (typeof t?.name !== 'string' || !t.name.trim()) err(w, 'prénom manquant');
      if (typeof t?.file !== 'string' || !/^[A-Za-z0-9_.-]+\.json$/.test(t.file) || ['config.json', 'album.json', 'a-venir.json', 'recherches.json', 'voyages.json'].includes(t.file)) err(w, `fichier « ${t?.file} » invalide`);
      if (t?.gender != null && !['f', 'm', ''].includes(t.gender)) err(w, `genre « ${t.gender} » : f ou m attendu`);
      if (t?.id && t?.file) CARNETS[t.id] = t.file;
    }
    counts.voyageurs = Object.keys(CARNETS).length;
    if (conf.people != null && !Array.isArray(conf.people)) err('config.json', 'people doit être une liste');
    for (const [i, p] of (Array.isArray(conf.people) ? conf.people : []).entries()) {
      const w = `config.json, personne n° ${i + 1}`, names = Object.entries(p || {});
      if (names.length < 2) err(w, 'il faut son nom dans au moins deux carnets');
      for (const [id, n] of names) {
        if (!CARNETS[id]) err(w, `voyageur inconnu : ${id}`);
        if (typeof n !== 'string' || !n.trim()) err(w, `nom vide pour ${id}`);
      }
    }
  }
  // The names another logbook gives to someone this one names differently (config.json, people)
  const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const wrongName = (id, name) => (Array.isArray(conf?.people) ? conf.people : []).find(p => p?.[id] && !sameName(p[id], name) && Object.values(p).some(n => sameName(n, name)))?.[id];
  // The airports of a file: { code: airport }
  const checkAirports = (file, ap) => {
    if (!ap || typeof ap !== 'object' || Array.isArray(ap)) err(file, 'airports doit être un objet { code: aéroport }');
    for (const [code, a] of Object.entries(ap || {})) {
      const w = `${file}, aéroport ${code}`;
      if (!CODE.test(code)) err(w, 'code qui n\'est ni IATA (3) ni OACI (4)');
      if (typeof a?.name !== 'string' || !a.name) err(w, 'nom manquant');
      if (typeof a?.city !== 'string') err(w, 'ville manquante');
      if (!/^[A-Z]{2}$/.test(a?.country || '')) err(w, `pays « ${a?.country} » : il faut un code ISO à 2 lettres`);
      if (!isNum(a?.lat, -90, 90) || !isNum(a?.lon, -180, 180)) err(w, 'coordonnées invalides');
      if (a?.tz != null && !validTz(a.tz)) err(w, `fuseau « ${a.tz} » inconnu`);
      if (a?.tz == null) warn(w, 'fuseau horaire manquant (heures et durées moins précises)');
      if (a?.elev != null && !isNum(a.elev, -500, 15000)) err(w, 'altitude invalide');
    }
  };
  const flightKeys = {};   // carnet -> Set of 'date|from|to'
  const flightIds = {};    // carnet -> Set of flight ids
  for (const [carnet, file] of Object.entries(CARNETS)) {
    const d = read(file);
    if (!d) continue;
    scanPrivate(file, d);
    if (d.schema !== 1) err(file, `schema = ${JSON.stringify(d.schema)}, attendu 1`);
    // Airports
    const ap = d.airports;
    checkAirports(file, ap);
    const known = code => !!ap?.[code];
    // Flights
    if (!Array.isArray(d.flights)) { err(file, 'flights doit être un tableau'); d.flights = []; }
    const ids = new Set(); flightKeys[carnet] = new Set(); flightIds[carnet] = ids;
    counts[carnet] = d.flights.length;
    for (const [i, f] of d.flights.entries()) {
      const w = `${file}, vol ${f?.date || '?'} ${f?.from || '?'}-${f?.to || '?'}${f?.id ? ` (${f.id})` : ` (n° ${i + 1})`}`;
      if (typeof f?.id !== 'string' || !/^[a-z0-9]+$/i.test(f.id)) err(w, 'identifiant manquant ou invalide');
      else if (ids.has(f.id)) err(w, 'identifiant en double'); else ids.add(f.id);
      for (const k of ['from', 'to']) {
        if (!CODE.test(f?.[k] || '')) err(w, `${k} « ${f?.[k]} » n'est pas un code d'aéroport`);
        else if (!known(f[k])) err(w, `aéroport ${f[k]} absent de la liste airports du carnet`);
      }
      // from === to is allowed: a local flight (circuit, flying club)
      if (!isDate(f?.date)) err(w, `date « ${f?.date} » invalide (AAAA-MM-JJ)`);
      else if (Date.parse(f.date) > Date.now() + 864e5) warn(w, 'date à venir : ce vol compte déjà, sa place est dans « À venir »');
      if (f?.arrivalDate != null && f.arrivalDate !== '') {
        if (!isDate(f.arrivalDate)) err(w, `date d'arrivée « ${f.arrivalDate} » invalide`);
        else if (isDate(f.date) && (f.arrivalDate < f.date || Date.parse(f.arrivalDate) - Date.parse(f.date) > 2 * 864e5)) err(w, 'date d\'arrivée incohérente avec la date de départ');
      }
      for (const k of ['departureTime', 'arrivalTime', 'schedDep', 'schedArr'])
        if (f?.[k] != null && f[k] !== '' && !TIME.test(f[k])) err(w, `${k} « ${f[k]} » invalide (HH:MM)`);
      if (f?.durationMin != null && !isNum(f.durationMin, 10, 24 * 60)) err(w, `durée ${f.durationMin} min impossible`);
      if (f?.distKm != null && !isNum(f.distKm, 1, 20100)) err(w, `distance ${f.distKm} km impossible`);
      if (f?.co2kg != null && !isNum(f.co2kg, 0, 10000)) err(w, `CO₂ ${f.co2kg} kg invalide`);
      if (!CABINS.includes(f?.cabinClass ?? '')) err(w, `classe « ${f.cabinClass} » inconnue`);
      for (const k of ['airline', 'flightNumber', 'registration', 'aircraftType', 'seat', 'coTravelers', 'notes', 'historic'])
        if (f?.[k] != null && typeof f[k] !== 'string') err(w, `${k} doit être du texte`);
      for (const p of String(f?.coTravelers || '').split(',')) if (wrongName(carnet, p)) warn(w, `« ${p.trim()} » est le nom d'un autre carnet : ici, c'est « ${wrongName(carnet, p)} »`);
      if (f?.photo) fileThere(w, f.photo, 'photos/');
      if (f?.weather != null) {
        const x = f.weather, bad = s => s != null && (!isNum(s.t, -90, 60) || (s.wx != null && !['storm', 'snow', 'rain', 'fog'].includes(s.wx)) || (s.model != null && s.model !== true) || Object.keys(s).some(k => !['t', 'wx', 'model'].includes(k)));
        if (typeof x !== 'object' || (!x.from && !x.to) || bad(x.from) || bad(x.to)) err(w, 'weather doit contenir from et to : { t, wx, model }');
      }
      if (f?.real != null) {
        const r = f.real;
        if (typeof r !== 'object') err(w, 'real doit être un objet');
        else {
          for (const k of ['offBlock', 'takeoff', 'landing', 'onBlock']) if (r[k] != null && r[k] !== '' && isNaN(Date.parse(r[k]))) err(w, `real.${k} n'est pas une heure`);
          if (r.takeoff && r.landing && Date.parse(r.landing) <= Date.parse(r.takeoff)) err(w, 'real : atterrissage avant le décollage');
          if (r.km != null && !isNum(r.km, 1, 25000)) err(w, 'real.km invalide');
          if (r.track) fileThere(w, r.track, 'traces/');
          if (r.source != null && r.source !== 'FlightAware') err(w, `real.source « ${r.source} » inconnue`);
          if (r.over != null && (!Array.isArray(r.over) || r.over.some(c => !/^[A-Z]{2}$/.test(c)) || new Set(r.over).size !== r.over.length)) err(w, 'real.over doit être une liste de codes de pays (2 lettres), sans doublon');
          if (r.sun != null && !['set', 'rise'].every(k => Number.isInteger(r.sun?.[k]) && r.sun[k] >= 0 && r.sun[k] <= 9)) err(w, 'real.sun doit contenir set et rise, de 0 à 9');
          for (const side of ['from', 'to']) for (const [k, v] of Object.entries(r.ground?.[side] || {}))
            if (!['terminal', 'gate', 'runway', 'belt'].includes(k) || typeof v !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 /.-]{0,11}$/.test(v)) err(w, `real.ground.${side}.${k} « ${v} » invalide`);
        }
      }
      if (isDate(f?.date) && f.from && f.to) flightKeys[carnet].add(`${f.date}|${f.from}|${f.to}`);
    }
    // History, memories, homes, statuses, photos of aircraft, milestones
    for (const [i, r] of (d.routes || []).entries()) {
      const w = `${file}, historique n° ${i + 1} ${r?.from}-${r?.to}`;
      if (!CODE.test(r?.from || '') || !CODE.test(r?.to || '')) err(w, 'codes d\'aéroport invalides');
      else for (const c of [r.from, r.to]) if (!known(c)) err(w, `aéroport ${c} absent de la liste airports`);
      if (!isInt(r?.count, 1, 10000)) err(w, `nombre de vols « ${r?.count} » invalide`);
      if (r?.distKm != null && !isNum(r.distKm, 1, 20100)) err(w, 'distance invalide');
    }
    if (d.historyUntil != null && !isDate(d.historyUntil)) err(file, `historyUntil « ${d.historyUntil} » invalide`);
    const thisYear = new Date().getFullYear();
    for (const [i, t] of (d.memoryTrips || []).entries()) {
      const w = `${file}, voyage de mémoire « ${t?.title || i + 1} »`;
      if (typeof t?.title !== 'string' || !t.title) err(w, 'titre manquant');
      if (t?.year != null && !isInt(t.year, 1900, thisYear + 1)) err(w, `année ${t.year} invalide`);
      // A trip holds remembered legs, dated flights of the logbook (dated: [{ id, at }]), or both
      const dated = Array.isArray(t?.dated) ? t.dated : [];
      if (!(t?.legs?.length || dated.length)) err(w, 'ni trajet de mémoire ni vol daté');
      for (const x of dated) {
        if (!ids.has(x?.id)) err(w, `vol daté ${x?.id} introuvable dans le carnet`);
        if (!isInt(x?.at, 0, 1000)) err(w, `vol daté ${x?.id} : position « ${x?.at} » invalide`);
      }
      for (const l of t?.legs || []) {
        if (!CODE.test(l?.from || '') || !CODE.test(l?.to || '')) err(w, `trajet ${l?.from}-${l?.to} : codes invalides`);
        if (l?.year != null && !isInt(l.year, 1900, thisYear + 1)) err(w, `trajet ${l.from}-${l.to} : année ${l.year} invalide`);
        if (l?.month != null && !isInt(l.month, 1, 12)) err(w, `trajet ${l.from}-${l.to} : mois ${l.month} invalide`);
      }
    }
    let prev = '';
    for (const h of d.homes || []) {
      const w = `${file}, lieu de vie ${h?.from} ${h?.airport}`;
      if (!isDate(h?.from)) err(w, 'date invalide');
      if (!CODE.test(h?.airport || '')) err(w, 'aéroport invalide');
      else if (!known(h.airport)) warn(w, `aéroport ${h.airport} absent de la liste airports`);
      if (h?.from < prev) err(w, 'les lieux de vie doivent aller du plus ancien au plus récent');
      prev = h?.from || prev;
    }
    for (const [c, s] of Object.entries(d.countryStatus || {})) {
      if (!/^[A-Z]{2}$/.test(c)) err(file, `countryStatus : « ${c} » n'est pas un code de pays`);
      if (!STATUS.includes(s)) err(file, `countryStatus ${c} : statut « ${s} » inconnu`);
    }
    for (const [reg, list] of Object.entries(d.aircraftPhotos || {})) {
      if (!Array.isArray(list)) { err(file, `aircraftPhotos ${reg} : il faut une liste de chemins`); continue; }
      for (const p of list) fileThere(`${file}, photo d'avion ${reg}`, p, 'photos/');
    }
    for (const m of d.milestones || []) {
      if (!isInt(m?.n, 1, 100000)) err(file, `jalon : numéro ${m?.n} invalide`);
      if (!ids.has(m?.id)) err(file, `jalon n° ${m?.n} : le vol ${m?.id} n'existe pas`);
    }
  }

  // Upcoming flights: booked, in no logbook yet
  const next = existsSync(join(dir, 'a-venir.json')) ? read('a-venir.json') : null;
  if (next) {
    const KEYS = ['id', 'from', 'to', 'date', 'arrivalDate', 'schedDep', 'schedArr', 'airline', 'flightNumber', 'cabinClass', 'coTravelers', 'notes', 'who', 'seats'], ids = new Set();
    scanPrivate('a-venir.json', next);
    if (next.schema !== 1) err('a-venir.json', `schema = ${JSON.stringify(next.schema)}, attendu 1`);
    checkAirports('a-venir.json', next.airports);
    if (!Array.isArray(next.flights)) { err('a-venir.json', 'flights doit être un tableau'); next.flights = []; }
    counts['à venir'] = next.flights.length;
    for (const f of next.flights) {
      const w = `a-venir.json, vol ${f?.date || '?'} ${f?.from || '?'}-${f?.to || '?'}`;
      if (typeof f?.id !== 'string' || !/^[a-z0-9]+$/i.test(f.id)) err(w, 'identifiant manquant ou invalide');
      else if (ids.has(f.id)) err(w, 'identifiant en double'); else ids.add(f.id);
      for (const k of Object.keys(f || {})) if (!KEYS.includes(k)) err(w, `champ « ${k} » inconnu`);
      for (const k of ['from', 'to']) if (!next.airports?.[f?.[k]]) err(w, `aéroport ${f?.[k]} absent de la liste airports`);
      if (!isDate(f?.date)) err(w, `date « ${f?.date} » invalide (AAAA-MM-JJ)`);
      if (f?.arrivalDate && (!isDate(f.arrivalDate) || f.arrivalDate < f.date || Date.parse(f.arrivalDate) - Date.parse(f.date) > 2 * 864e5)) err(w, `date d'arrivée « ${f.arrivalDate} » invalide`);
      for (const k of ['schedDep', 'schedArr']) if (f?.[k] && !TIME.test(f[k])) err(w, `${k} « ${f[k]} » invalide (HH:MM)`);
      if (!CABINS.includes(f?.cabinClass ?? '')) err(w, `classe « ${f.cabinClass} » inconnue`);
      if (!Array.isArray(f?.who) || !f.who.length || f.who.some(x => !CARNETS[x])) err(w, 'who doit être une liste de voyageurs connus');
      for (const [x, v] of Object.entries(f?.seats || {})) if (!f.who?.includes(x) || typeof v !== 'string') err(w, `seats.${x} invalide`);
      if (isDate(f?.date) && Date.parse(f.date) < Date.now() - 10 * 864e5) warn(w, 'à confirmer depuis plus de 10 jours : pris ou non ?');
    }
  }

  // The told trips: hotels, activities and comments, with or without flights
  const told = existsSync(join(dir, 'voyages.json')) ? read('voyages.json') : null;
  if (told) {
    const KEYS = ['id', 'title', 'start', 'end', 'keys', 'by', 'from', 'people', 'story', 'notes', 'roads', 'points', 'plan', 'stops'], STOP = ['id', 'place', 'at', 'country', 'from', 'to', 'stay', 'plan', 'around', 'moments', 'notes'];
    const text = v => typeof v === 'string' && v.trim() !== '', ids = new Set(), sites = new Set();
    const unknown = (w, o, keys) => { for (const k of Object.keys(o || {})) if (!keys.includes(k)) err(w, `champ « ${k} » inconnu`); };
    const position = (w, at) => { if (at != null && !(Array.isArray(at) && at.length === 2 && isNum(at[0], -85, 85) && isNum(at[1], -180, 180))) err(w, 'position invalide ([latitude, longitude])'); };
    const country = (w, c) => { if (c != null && !/^[A-Z]{2}$/.test(c)) err(w, `pays « ${c} » : il faut un code ISO à 2 lettres`); };
    const comments = (w, n) => { for (const [x, v] of Object.entries(n || {})) { if (!CARNETS[x]) err(w, `commentaire d'un voyageur inconnu : ${x}`); if (!text(v)) err(w, `commentaire vide : ${x}`); } };
    // An encoded polyline: only characters 63 to 126, and every point on Earth
    const line = l => {
      if (!text(l) || /[^?-~]/.test(l)) return false;
      const v = [0, 0]; let n = 0;
      for (let i = 0, k = 0; i < l.length; k ^= 1) {
        let b, shift = 0, x = 0;
        do { if (i >= l.length) return false; b = l.charCodeAt(i++) - 63; x |= (b & 31) << shift; shift += 5; } while (b >= 32);
        v[k] += x & 1 ? ~(x >> 1) : x >> 1;
        if (k) { n++; if (Math.abs(v[0]) > 85e5 || Math.abs(v[1]) > 180e5) return false; }
      }
      return n > 1;
    };
    // The background of a map: a shape is one or more lines with a space between them
    const plan = (w, p) => {
      if (p == null) return;
      const b = p.box, LAYERS = ['water', 'parks', 'rivers', 'streets'];
      unknown(`${w}, fond de carte`, p, ['box', ...LAYERS]);
      if (!Array.isArray(b) || b.length !== 4 || !b.every(x => isNum(x, -180, 180)) || b[0] >= b[2] || b[1] >= b[3]) err(w, 'cadre du fond de carte invalide ([sud, ouest, nord, est])');
      for (const k of LAYERS) if (p[k] != null && (!Array.isArray(p[k]) || !p[k].every(x => text(x) && x.split(' ').every(line)))) err(w, `fond de carte : tracé illisible dans ${k}`);
    };
    scanPrivate('voyages.json', told);
    if (told.schema !== 1) err('voyages.json', `schema = ${JSON.stringify(told.schema)}, attendu 1`);
    for (const h of told.heritage || []) {
      const w = `voyages.json, patrimoine mondial ${h?.id}`;
      if (!isInt(h?.id, 1, 99999) || sites.has(h.id)) err(w, 'numéro invalide ou en double'); else sites.add(h.id);
      if (!text(h?.name) || !isInt(h?.year, 1978, 2100)) err(w, 'nom ou année d\'inscription invalide');
      country(w, h?.country);
    }
    if (!Array.isArray(told.trips)) { err('voyages.json', 'trips doit être un tableau'); told.trips = []; }
    counts.voyages = told.trips.length;
    const used = new Map();
    for (const t of told.trips) {
      const w = `voyages.json, « ${t?.title || t?.id || '?'} »`;
      if (typeof t?.id !== 'string' || !/^[a-z0-9-]+$/i.test(t.id) || ids.has(t.id)) err(w, 'identifiant manquant, invalide ou en double'); else ids.add(t.id);
      unknown(w, t, KEYS);
      if (!text(t?.title)) err(w, 'titre manquant');
      if (!isDate(t?.start) || !isDate(t?.end) || t.end < t.start) err(w, 'dates invalides');
      const who = Object.keys(t?.people || {});
      if (!who.length || who.some(x => !CARNETS[x] || !Array.isArray(t.people[x]) || !t.people[x].every(text))) err(w, 'people doit donner, pour chaque voyageur connu, la liste des autres');
      if (Array.isArray(t?.keys) && t.keys.length) {
        // The site finds the trip by its flights: a corrected flight must be corrected here too
        for (const k of t.keys) {
          // Two sheets may share a flight when they are for different travelers (other dates, other stops)
          for (const x of who) { if (used.has(x + k)) err(w, `le vol ${k} est déjà dans « ${used.get(x + k)} » pour ${x}`); else used.set(x + k, t.title); }
          if (!who.some(x => flightKeys[x]?.has(k))) err(w, `le vol ${k} n'est dans aucun carnet de ce voyage`);
        }
        for (const x of who) if (CARNETS[x] && !t.keys.some(k => flightKeys[x]?.has(k))) err(w, `aucun de ses vols n'est dans le carnet ${x}`);
        if (t.by) err(w, 'by est réservé aux voyages sans vol');
      } else if (!['car', 'train', 'bus', 'boat'].includes(t?.by)) err(w, `transport « ${t?.by} » inconnu, et aucun vol`);
      if (t?.from) { unknown(`${w}, départ`, t.from, ['place', 'at', 'country']); if (!text(t.from.place)) err(w, 'ville de départ vide'); position(`${w}, départ`, t.from.at); country(`${w}, départ`, t.from.country); }
      comments(w, t?.notes);
      for (const r of t?.roads || []) if (!line(r?.line)) err(w, 'tracé de route illisible');
      for (const x of t?.points || []) { if (!text(x?.name) || !x.at) err(w, 'lieu de la carte sans nom ou sans position'); position(`${w}, ${x?.name}`, x?.at); }
      plan(w, t?.plan);
      if (!Array.isArray(t?.stops)) { err(w, 'stops doit être un tableau'); continue; }
      const stops = new Set();
      for (const s of t.stops) {
        const ws = `${w}, étape ${s?.place || '?'}`;
        if (typeof s?.id !== 'string' || !/^[a-z0-9-]+$/i.test(s.id) || stops.has(s.id)) err(ws, 'identifiant manquant, invalide ou en double'); else stops.add(s.id);
        unknown(ws, s, STOP);
        if (!text(s?.place)) err(ws, 'lieu manquant');
        position(ws, s?.at); country(ws, s?.country); comments(ws, s?.notes);
        if ((s?.from || s?.to) && (!isDate(s.from) || !isDate(s.to) || s.to < s.from || s.from < t.start || s.to > t.end)) err(ws, 'dates invalides, ou en dehors du voyage');
        if (s?.stay) {
          unknown(`${ws}, logement`, s.stay, ['kind', 'name', 'at']); position(`${ws}, logement`, s.stay.at);
          if (!['hotel', 'rental', 'family', 'friends', 'boat'].includes(s.stay.kind)) err(ws, `logement « ${s.stay.kind} » inconnu`);
          // A private home: no name, and a position of two decimals at most (about 1 km)
          if (['family', 'friends'].includes(s.stay.kind) && (s.stay.name || s.stay.at || (s.at || []).some(v => Math.abs(v * 100 - Math.round(v * 100)) > 1e-6))) err(ws, 'chez la famille ou des amis : pas de nom, et une position à 2 décimales');
        }
        plan(ws, s?.plan); plan(`${ws}, alentours`, s?.around);
        for (const m of s?.moments || []) {
          unknown(`${ws}, activité`, m, ['date', 'what', 'note', 'unesco', 'spot']);
          if (m?.spot != null) { unknown(`${ws}, lieu de « ${m.what} »`, m.spot, ['name', 'at']); if (!text(m.spot.name) || !m.spot.at) err(ws, `lieu de « ${m.what} » sans nom ou sans position`); position(`${ws}, lieu de « ${m.what} »`, m.spot.at); }
          if (!text(m?.what)) err(ws, 'activité vide');
          if (m?.date && (!isDate(m.date) || m.date < t.start || m.date > t.end)) err(ws, `activité « ${m.what} » : date invalide, ou en dehors du voyage`);
          if (m?.unesco != null && !sites.has(m.unesco)) err(ws, `patrimoine mondial ${m.unesco} absent de la liste heritage`);
        }
      }
    }
  }

  // Flights to complete with FlightAware: added by the site at each "yes", then followed by outils/apres_vol.py
  const todo = existsSync(join(dir, 'recherches.json')) ? read('recherches.json') : null;
  if (todo) {
    const KEYS = ['id', 'date', 'from', 'to', 'flightNumber', 'asked', 'in', 'state', 'last', 'tries', 'until', 'missing', 'note', 'diffs'], ids = new Set();
    const PARTS = ['horaire', 'avion', 'heures', 'porte-depart', 'porte-arrivee', 'trajet'], texts = v => Array.isArray(v) && v.every(x => typeof x === 'string');
    scanPrivate('recherches.json', todo);
    if (todo.schema !== 1) err('recherches.json', `schema = ${JSON.stringify(todo.schema)}, attendu 1`);
    if (!Array.isArray(todo.flights)) { err('recherches.json', 'flights doit être un tableau'); todo.flights = []; }
    counts['à compléter'] = todo.flights.filter(s => !['done', 'end'].includes(s?.state)).length;
    for (const s of todo.flights) {
      const w = `recherches.json, vol ${s?.date || '?'} ${s?.from || '?'}-${s?.to || '?'}`;
      if (typeof s?.id !== 'string' || !/^[a-z0-9]+$/i.test(s.id)) err(w, 'identifiant manquant ou invalide');
      else if (ids.has(s.id)) err(w, 'identifiant en double'); else ids.add(s.id);
      for (const k of Object.keys(s || {})) if (!KEYS.includes(k)) err(w, `champ « ${k} » inconnu`);
      for (const k of ['from', 'to']) if (!CODE.test(s?.[k] || '')) err(w, `${k} « ${s?.[k]} » n'est pas un code d'aéroport`);
      if (!isDate(s?.date) || s?.until != null && !isDate(s.until)) err(w, 'date invalide (AAAA-MM-JJ)');
      for (const k of ['asked', 'last']) if (s?.[k] != null && isNaN(Date.parse(s[k]))) err(w, `${k} n'est pas une heure`);
      if (s?.state != null && !['wait', 'part', 'done', 'end'].includes(s.state)) err(w, `state « ${s.state} » inconnu`);
      if (s?.missing != null && (!texts(s.missing) || s.missing.some(k => !PARTS.includes(k))) || s?.diffs != null && !texts(s.diffs) || s?.note != null && typeof s.note !== 'string') err(w, 'missing, diffs ou note invalide');
      const where = Object.entries(s?.in || {});
      if (!where.length || where.some(([c, id]) => !CARNETS[c] || typeof id !== 'string')) err(w, 'in doit donner le vol de chaque voyageur : { voyageur: identifiant }');
      else if (!['done', 'end'].includes(s.state) && !where.some(([c, id]) => flightIds[c]?.has(id))) warn(w, 'vol absent des carnets : la recherche s\'arrêtera au prochain essai');
    }
  }

  // Album of the recaps
  const album = existsSync(join(dir, 'album.json')) ? read('album.json') : null;
  const sheetIds = new Set((Array.isArray(told?.trips) ? told.trips : []).map(t => t?.id));
  if (album) {
    scanPrivate('album.json', album);
    if (!Array.isArray(album.items)) err('album.json', 'items doit être un tableau');
    const ids = new Set(), roles = {};
    counts.album = (album.items || []).length;
    for (const x of album.items || []) {
      const w = `album.json, ${x?.path || x?.id}`;
      if (typeof x?.id !== 'string' || !x.id) err(w, 'identifiant manquant');
      else if (ids.has(x.id)) err(w, 'identifiant en double'); else ids.add(x.id);
      if (!['photo', 'video'].includes(x?.kind)) err(w, `type « ${x?.kind} » : photo ou video attendu`);
      fileThere(w, x?.path, x?.kind === 'video' ? 'videos/' : 'photos/');
      if (!CARNETS[x?.carnet]) err(w, `carnet « ${x?.carnet} » inconnu`);
      if (x?.w != null && !isInt(x.w, 1, 20000) || x?.h != null && !isInt(x.h, 1, 20000)) err(w, 'dimensions invalides');
      if (x?.kind === 'video' && x.dur != null && !isNum(x.dur, 0, 600)) err(w, 'durée de vidéo invalide');
      const t = x?.trip;
      if (!t || !isDate(t.start) || !isDate(t.end) || t.end < t.start) err(w, 'voyage (trip.start, trip.end) invalide');
      if (t?.sheet != null) {   // a trip without a flight: the photo is tied to its sheet
        if (typeof t.sheet !== 'string' || !Array.isArray(t.keys)) err(w, 'trip.sheet ou trip.keys invalide');
        else if (!sheetIds.has(t.sheet)) warn(w, `le voyage « ${t.sheet} » n'est pas dans voyages.json : la photo n'apparaît nulle part`);
      } else if (!Array.isArray(t?.keys) || !t.keys.length) err(w, 'trip.keys vide : la photo ne sera rattachée à aucun vol');
      else if (!t.keys.some(k => Object.values(flightKeys).some(s => s.has(k)))) warn(w, 'aucun vol des carnets ne correspond à ce voyage : la photo n\'apparaît dans aucun récap');
      for (const [c, v] of Object.entries(x?.pick || {})) if (!CARNETS[c] || typeof v !== 'boolean') err(w, `pick.${c} invalide`);
      if (x?.big != null && typeof x.big !== 'boolean') err(w, 'big invalide');
      if (x?.print != null) {   // the large copy of a photo, for the book
        if (x.kind !== 'photo' || !isInt(x.print.w, 1, 20000) || !isInt(x.print.h, 1, 20000) || x.print.w <= x.w) err(w, 'print invalide');
        fileThere(w, x.print.path, 'photos/');
      }
      for (const [c, v] of Object.entries(x?.role || {})) {
        if (!CARNETS[c] || !['intro', 'outro'].includes(v)) err(w, `role.${c} « ${v} » invalide`);
        else if (roles[c + v]) err(w, `deux fonds « ${v} » pour le carnet ${c}`); else roles[c + v] = true;
      }
    }
    for (const [c, m] of Object.entries(album.music || {})) {
      if (!CARNETS[c]) err('album.json', `musique d'un carnet inconnu « ${c} »`);
      else for (const [k, x] of [m || []].flat().entries()) {   // a list of songs, or one song alone (before 31/12/2026)
        const w = `album.json, musique ${c}, chanson ${k + 1}`;
        fileThere(w, x?.path, 'music/');
        if (x?.dur != null && !isNum(x.dur, 0, 7200)) err(w, 'durée invalide');
      }
    }
    for (const [y, r] of Object.entries(album.ranks || {})) {
      if (!/^\d{4}$/.test(y)) err('album.json', `ranks : année « ${y} » invalide`);
      for (const [c, n] of Object.entries(r || {})) if (!CARNETS[c] || !isInt(n, 0, 20)) err('album.json', `ranks ${y}.${c} = ${n} invalide`);
    }
    if (album.removed != null && !Array.isArray(album.removed)) err('album.json', 'removed doit être une liste');
  }

  // Frozen recaps
  const rdir = join(dir, 'recaps');
  for (const f of existsSync(rdir) ? readdirSync(rdir).filter(n => n.endsWith('.json')) : []) {
    const w = `recaps/${f}`, m = f.match(/^(\d{4})-([a-z0-9-]+)\.json$/);
    if (!m || !CARNETS[m[2]]) { err(w, 'nom attendu : <année>-<carnet>.json'); continue; }
    const s = read(`recaps/${f}`);
    if (!s) continue;
    scanPrivate(w, s);
    if (s.schema !== 1) err(w, `schema = ${s.schema}, attendu 1`);
    if (s.Y !== +m[1] || s.carnet !== m[2]) err(w, 'l\'année ou le carnet ne correspondent pas au nom du fichier');
    if (!isDate(s.frozen)) err(w, 'date de gel invalide');
    if (!Array.isArray(s.flights) || s.n !== s.flights.length) err(w, 'nombre de vols incohérent');
    counts.recaps = (counts.recaps || 0) + 1;
  }
  return { errors, warnings, counts };
}

// Run on its own
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'carnet-de-vol-data'));
  const { errors, warnings, counts } = verifierDonnees(dir);
  console.log(`Format des données (${dir})`);
  console.log(`  ${Object.entries(counts).map(([k, v]) => `${k} : ${v}`).join(', ')}`);
  for (const w of warnings) console.log('  ? ' + w);
  for (const e of errors) console.log('  ✗ ' + e);
  console.log(errors.length ? `\n${errors.length} erreur(s).` : `\nFormat correct${warnings.length ? ` (${warnings.length} point(s) à vérifier)` : ''}.`);
  process.exit(errors.length ? 1 : 0);
}
