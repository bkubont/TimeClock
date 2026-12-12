// All time-tracking rules. No DOM, storage or network, so it runs under `node --test`.

export const NEAR_METERS = 60;
export const GOOD_ACCURACY = 70; // metres; anything rougher is not trusted for an address
const FUTURE_SLACK = 5 * 60_000;

export const goodFix = (fix) => fix?.lat != null && (fix.accuracy ?? 0) <= GOOD_ACCURACY;

export const emptyState = () => ({
  version: 1,
  entries: {},
  sites: {},
  settings: { reminderOn: true, reminderHours: 10, syncKey: '' },
});

export const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const alive = (map) => Object.values(map).filter((r) => !r.deletedAt);
export const entriesOf = (state) => alive(state.entries).sort((a, b) => b.inAt - a.inAt);
export const sitesOf = (state) => alive(state.sites);
export const runningEntries = (state) => entriesOf(state).filter((e) => e.outAt == null);

export const minutes = (entry, now = Date.now()) =>
  Math.max(0, Math.floor(((entry.outAt ?? now) - entry.inAt) / 60_000));
export const totalMinutes = (entries, now = Date.now()) => entries.reduce((sum, e) => sum + minutes(e, now), 0);
export const formatMinutes = (m) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

// ---------- addresses and jobsites ----------

const WORDS = {
  street: 'st', road: 'rd', avenue: 'ave', drive: 'dr', lane: 'ln', court: 'ct', boulevard: 'blvd',
  highway: 'hwy', circle: 'cir', trail: 'trl', place: 'pl', terrace: 'ter', parkway: 'pkwy',
  north: 'n', south: 's', east: 'e', west: 'w',
};

const clean = (s) =>
  s.toLowerCase().replace(/[.#]/g, ' ').split(/\s+/).filter(Boolean).map((w) => WORDS[w] ?? w).join(' ');

function addressParts(address) {
  const [street = '', city = ''] = String(address).split(',');
  return { street: clean(street), city: clean(city) };
}

/** Same street line, and same town when both have one. */
export function sameAddress(a, b) {
  const x = addressParts(a);
  const y = addressParts(b);
  return !!x.street && x.street === y.street && (!x.city || !y.city || x.city === y.city);
}

export function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
}

export const findSiteByAddress = (state, address) =>
  sitesOf(state).find((s) => sameAddress(s.address, address)) ?? null;

export function findSiteNear(state, fix) {
  if (!goodFix(fix)) return null;
  let best = null;
  let bestDistance = NEAR_METERS;
  for (const site of sitesOf(state)) {
    if (site.lat == null) continue;
    const d = distanceMeters(site, fix);
    if (d <= bestDistance) [best, bestDistance] = [site, d];
  }
  return best;
}

function createSite(state, address, now) {
  const site = {
    id: newId(), address: address.trim(), name: '', notes: '', lat: null, lng: null, accuracy: null,
    createdAt: now, updatedAt: now, deletedAt: null,
  };
  state.sites[site.id] = site;
  return site;
}

/** A jobsite learns its position from good GPS fixes, and keeps the sharpest one taken there. */
function teachPosition(state, entry, now) {
  const site = state.sites[entry.siteId];
  if (!site || !goodFix(entry)) return;
  const sharper = (entry.accuracy ?? Infinity) < (site.accuracy ?? Infinity);
  // The distance limit stops a visit filed under the wrong jobsite from dragging it away.
  if (site.lat == null || (sharper && distanceMeters(site, entry) <= NEAR_METERS * 2)) {
    Object.assign(site, { lat: entry.lat, lng: entry.lng, accuracy: entry.accuracy, updatedAt: now });
  }
}

/** `choice` is {siteId} for a known jobsite, {address} for typed text, or {} for none yet. */
function resolveSite(state, choice, now) {
  if (choice.siteId) {
    if (!state.sites[choice.siteId] || state.sites[choice.siteId].deletedAt) throw new Error('That jobsite no longer exists.');
    return choice.siteId;
  }
  const address = choice.address?.trim();
  if (!address) return null;
  return (findSiteByAddress(state, address) ?? createSite(state, address, now)).id;
}

// ---------- entries ----------

function getEntry(state, id) {
  const entry = state.entries[id];
  if (!entry || entry.deletedAt) throw new Error('That entry no longer exists.');
  return entry;
}

const snapshot = (state, e) => ({
  inAt: e.inAt,
  outAt: e.outAt,
  address: state.sites[e.siteId]?.address ?? '',
  notes: e.notes,
});

function logChange(state, entry, before, action, now) {
  const after = snapshot(state, entry);
  const changes = {};
  for (const key of Object.keys(after)) {
    if (before[key] !== after[key]) changes[key] = [before[key], after[key]];
  }
  if (Object.keys(changes).length || action === 'delete') entry.history.push({ at: now, action, changes });
  entry.updatedAt = now;
}

function blankEntry(now, inAt) {
  return {
    id: newId(), siteId: null, inAt, outAt: null, lat: null, lng: null, accuracy: null, notes: '',
    manual: false, matchedBy: null, createdAt: now, updatedAt: now, deletedAt: null,
    original: { inAt, outAt: null, address: '' }, history: [],
  };
}

export function clockIn(state, now = Date.now()) {
  if (runningEntries(state).length) throw new Error('A timer is already running. Clock out or fix it first.');
  const entry = blankEntry(now, now);
  state.entries[entry.id] = entry;
  return entry;
}

export function clockOut(state, now = Date.now()) {
  const [entry] = runningEntries(state);
  if (!entry) throw new Error('No timer is running.');
  if (now < entry.inAt) throw new Error('Clock-out would be before clock-in. Edit the clock-in time first.');
  const before = snapshot(state, entry);
  entry.outAt = now;
  entry.original.outAt = now;
  logChange(state, entry, before, 'clock-out', now);
  return entry;
}

/** GPS result for a clock-in. A nearby known jobsite wins over a fresh address lookup. */
export function attachFix(state, id, fix, now = Date.now()) {
  const entry = getEntry(state, id);
  Object.assign(entry, { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, updatedAt: now });
  if (!entry.siteId) {
    const near = findSiteNear(state, fix);
    if (near) {
      entry.siteId = near.id;
      entry.matchedBy = 'gps';
      entry.original.address ||= near.address;
      teachPosition(state, entry, now);
    }
  } else {
    teachPosition(state, entry, now);
  }
  return entry;
}

/** Result of a reverse lookup. Never overrides an address the entry already has. */
export function applyLookup(state, id, found, now = Date.now()) {
  const entry = getEntry(state, id);
  if (entry.siteId) return entry;
  let address = found.address;
  // Without a house number, two places on one road would look identical, so keep them apart.
  // The tag goes on the street line, which is what address matching compares.
  if (!found.hasNumber) address = address.replace(/^[^,]*/, `$& (${entry.lat.toFixed(4)} ${entry.lng.toFixed(4)})`);
  const existing = findSiteByAddress(state, address);
  entry.siteId = (existing ?? createSite(state, address, now)).id;
  entry.matchedBy = existing ? 'address' : null;
  entry.original.address ||= state.sites[entry.siteId].address;
  entry.updatedAt = now;
  teachPosition(state, entry, now);
  return entry;
}

function checkTimes(state, id, inAt, outAt, now) {
  if (!Number.isFinite(inAt)) throw new Error('Enter a clock-in date and time.');
  if (outAt != null && !Number.isFinite(outAt)) throw new Error('Check the clock-out date and time.');
  if (inAt > now + FUTURE_SLACK || (outAt ?? 0) > now + FUTURE_SLACK) throw new Error('Times cannot be in the future.');
  if (outAt != null && outAt < inAt) throw new Error('Clock-out cannot be before clock-in.');
  if (outAt == null && runningEntries(state).some((e) => e.id !== id)) {
    throw new Error('Another timer is still running. Add a clock-out time, or fix that entry first.');
  }
}

/** Create (id = null) or edit an entry by hand. */
export function saveEntry(state, id, { inAt, outAt = null, notes = '', ...choice }, now = Date.now()) {
  const existing = id ? getEntry(state, id) : null;
  checkTimes(state, id, inAt, outAt, now);
  // Leaving the jobsite blank keeps what is there, including one looked up while the form was open.
  const siteId = resolveSite(state, choice, now) ?? existing?.siteId ?? null;
  if (!existing) {
    const entry = { ...blankEntry(now, inAt), outAt, notes: notes.trim(), siteId, manual: true };
    entry.original = snapshot(state, entry);
    state.entries[entry.id] = entry;
    return entry;
  }
  const before = snapshot(state, existing);
  if (siteId !== existing.siteId) Object.assign(existing, { siteId, matchedBy: null });
  Object.assign(existing, { inAt, outAt, notes: notes.trim() });
  teachPosition(state, existing, now);
  logChange(state, existing, before, 'edit', now);
  return existing;
}

export function setNotes(state, id, notes, now = Date.now()) {
  const entry = getEntry(state, id);
  const before = snapshot(state, entry);
  entry.notes = notes.trim();
  logChange(state, entry, before, 'edit', now);
}

/** Soft delete, so the record stays for reference and the deletion syncs. */
export function deleteEntry(state, id, now = Date.now()) {
  const entry = getEntry(state, id);
  entry.deletedAt = now;
  logChange(state, entry, snapshot(state, entry), 'delete', now);
}

function moveVisits(state, fromId, toId, now) {
  for (const e of Object.values(state.entries)) {
    if (e.siteId === fromId) Object.assign(e, { siteId: toId, updatedAt: now });
  }
}

/** Edit a jobsite. Changing its address to one already on file merges the two. */
export function updateSite(state, id, { address, name, notes }, now = Date.now()) {
  const site = state.sites[id];
  if (!site || site.deletedAt) throw new Error('That jobsite no longer exists.');
  if (!address?.trim()) throw new Error('A jobsite needs an address.');
  Object.assign(site, { address: address.trim(), name: name.trim(), notes: notes.trim(), updatedAt: now });
  const twin = sitesOf(state).find((s) => s.id !== id && sameAddress(s.address, site.address));
  if (!twin) return site;
  moveVisits(state, id, twin.id, now);
  twin.name ||= site.name;
  twin.notes = [twin.notes, site.notes].filter(Boolean).join('\n');
  twin.updatedAt = now;
  site.deletedAt = now;
  return twin;
}

// ---------- reporting ----------

const startOfDay = (t) => new Date(t).setHours(0, 0, 0, 0);
const addDays = (t, n) => {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

/** Half-open [from, to) in device local time. Weeks start Monday. Custom takes yyyy-mm-dd. */
export function dateRange(kind, now = Date.now(), from = '', to = '') {
  const today = startOfDay(now);
  if (kind === 'today') return [today, addDays(today, 1)];
  if (kind === 'week') {
    const monday = addDays(today, -((new Date(today).getDay() + 6) % 7));
    return [monday, addDays(monday, 7)];
  }
  if (kind === 'month') {
    const d = new Date(today);
    return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime()];
  }
  if (kind === 'custom') {
    return [
      from ? new Date(`${from}T00:00`).getTime() : -Infinity,
      to ? addDays(new Date(`${to}T00:00`).getTime(), 1) : Infinity,
    ];
  }
  return [-Infinity, Infinity];
}

/** An entry belongs to the day it was clocked in. */
export function filterEntries(state, { range = 'all', from, to, siteId = '', q = '' } = {}, now = Date.now()) {
  const [start, end] = dateRange(range, now, from, to);
  const needle = q.trim().toLowerCase();
  return entriesOf(state).filter((e) => {
    if (e.inAt < start || e.inAt >= end) return false;
    if (siteId && e.siteId !== siteId) return false;
    if (!needle) return true;
    const site = state.sites[e.siteId];
    return [site?.address, site?.name, site?.notes, e.notes].join(' ').toLowerCase().includes(needle);
  });
}

export function siteSummaries(state, now = Date.now()) {
  const bySite = Map.groupBy
    ? Map.groupBy(entriesOf(state), (e) => e.siteId)
    : entriesOf(state).reduce((m, e) => m.set(e.siteId, [...(m.get(e.siteId) ?? []), e]), new Map());
  return sitesOf(state)
    .map((site) => {
      const visits = bySite.get(site.id) ?? [];
      return {
        site, visits, count: visits.length, minutes: totalMinutes(visits, now),
        first: visits.at(-1)?.inAt ?? null, last: visits[0]?.inAt ?? null,
      };
    })
    .filter((s) => s.count)
    .sort((a, b) => b.last - a.last);
}

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const localTime = (t) => `${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}`;
export const toInput = (t) => (t == null ? '' : `${localDate(t)}T${localTime(t)}`);

/** Inputs only hold minutes, so an untouched field keeps its exact original timestamp. */
export function fromInput(value, previous = null) {
  if (!value) return null;
  if (previous != null && value === toInput(previous)) return previous;
  return new Date(value).getTime();
}

function csvCell(value) {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formulas
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCSV(state, entries, now = Date.now()) {
  const rows = [['Date', 'Clock In', 'Clock Out', 'Hours', 'Duration', 'Address', 'Client', 'Visit Notes', 'Jobsite Notes', 'Latitude', 'Longitude', 'Edited or manual']];
  for (const e of [...entries].sort((a, b) => a.inAt - b.inAt)) {
    const site = state.sites[e.siteId];
    const m = minutes(e, now);
    rows.push([
      localDate(e.inAt),
      localTime(e.inAt),
      e.outAt == null ? 'running' : `${localDate(e.outAt) === localDate(e.inAt) ? '' : `${localDate(e.outAt)} `}${localTime(e.outAt)}`,
      (m / 60).toFixed(2),
      formatMinutes(m),
      site?.address ?? '',
      site?.name ?? '',
      e.notes,
      site?.notes ?? '',
      e.lat ?? '',
      e.lng ?? '',
      // Adding a note is not a correction; changing a time or address is.
      e.manual || e.history.some((h) => h.action === 'edit' && Object.keys(h.changes).some((k) => k !== 'notes')) ? 'yes' : 'no',
    ]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ---------- merging (cloud sync and backup restore) ----------

function mergeRecords(into, from = {}) {
  for (const [id, theirs] of Object.entries(from)) {
    const mine = into[id];
    const winner = !mine || theirs.updatedAt > mine.updatedAt ? theirs : mine;
    if (mine?.history || theirs.history) {
      const seen = new Map();
      for (const h of [...(mine?.history ?? []), ...(theirs.history ?? [])]) seen.set(`${h.at}|${h.action}`, h);
      into[id] = { ...winner, history: [...seen.values()].sort((a, b) => a.at - b.at) };
    } else {
      into[id] = winner;
    }
  }
}

/** Newest version of each record wins. Jobsites created twice for one address are combined. */
export function mergeInto(state, incoming, now = Date.now()) {
  mergeRecords(state.sites, incoming.sites);
  mergeRecords(state.entries, incoming.entries);
  const kept = [];
  for (const site of sitesOf(state).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))) {
    const twin = kept.find((k) => sameAddress(k.address, site.address));
    if (!twin) {
      kept.push(site);
      continue;
    }
    moveVisits(state, site.id, twin.id, now);
    Object.assign(site, { deletedAt: now, updatedAt: now });
  }
  // A visit can arrive pointing at a jobsite that was merged away elsewhere.
  for (const e of Object.values(state.entries)) {
    const site = state.sites[e.siteId];
    if (!site?.deletedAt) continue;
    const twin = kept.find((k) => sameAddress(k.address, site.address));
    if (twin) Object.assign(e, { siteId: twin.id, updatedAt: now });
  }
  return state;
}
