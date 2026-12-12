import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../js/core.js';

const at = (s) => new Date(s).getTime();
const NOW = at('2026-12-12T18:00');
const FIX = { lat: 45.3733, lng: -84.9553, accuracy: 10 };

function withVisit(state, inAt, outAt, address) {
  return c.saveEntry(state, null, { inAt: at(inAt), outAt: at(outAt), address }, NOW);
}

test('clock in and out, one timer at a time', () => {
  const s = c.emptyState();
  c.clockIn(s, at('2026-12-12T08:00'));
  assert.throws(() => c.clockIn(s, at('2026-12-12T09:00')), /already running/);
  assert.throws(() => c.clockOut(s, at('2026-12-12T07:00')), /before/);
  const e = c.clockOut(s, at('2026-12-12T10:30:45'));
  assert.equal(c.minutes(e), 150);
  assert.equal(e.original.outAt, e.outAt);
});

test('manual entries are validated', () => {
  const s = c.emptyState();
  assert.throws(() => withVisit(s, '2026-12-12T10:00', '2026-12-12T09:00', 'x'), /before clock-in/);
  assert.throws(() => withVisit(s, '2026-12-13T10:00', '2026-12-13T11:00', 'x'), /future/);
  c.clockIn(s, at('2026-12-12T12:00'));
  assert.throws(() => c.saveEntry(s, null, { inAt: at('2026-12-12T13:00') }, NOW), /still running/);
});

test('edits keep the original times and a history', () => {
  const s = c.emptyState();
  c.clockIn(s, at('2026-12-12T08:00'));
  const e = c.clockOut(s, at('2026-12-12T09:00'));
  c.saveEntry(s, e.id, { inAt: at('2026-12-12T07:30'), outAt: e.outAt, siteId: null, notes: 'early' }, NOW);
  assert.equal(c.minutes(e), 90);
  assert.equal(e.original.inAt, at('2026-12-12T08:00'));
  assert.deepEqual(e.history.at(-1).changes.inAt, [at('2026-12-12T08:00'), at('2026-12-12T07:30')]);
});

test('untouched time fields keep their seconds', () => {
  const t = at('2026-12-12T08:00:37');
  assert.equal(c.fromInput(c.toInput(t), t), t);
});

test('addresses match across spelling, not across towns', () => {
  assert.ok(c.sameAddress('12 Lake Street, Petoskey, MI 49770', '12 lake st.'));
  assert.ok(!c.sameAddress('12 Lake St, Petoskey', '12 Lake St, Charlevoix'));
});

test('return visits join the same jobsite by address or position', () => {
  const s = c.emptyState();
  const a = c.clockIn(s, at('2026-12-10T08:00'));
  c.attachFix(s, a.id, FIX, NOW);
  c.applyLookup(s, a.id, { address: '12 Lake St, Petoskey, MI', hasNumber: true }, NOW);
  c.clockOut(s, at('2026-12-10T09:00'));
  const b = c.clockIn(s, at('2026-12-11T08:00'));
  c.attachFix(s, b.id, { ...FIX, lat: FIX.lat + 0.0002 }, NOW);
  assert.equal(b.siteId, a.siteId);
  assert.equal(b.matchedBy, 'gps');
  assert.equal(c.siteSummaries(s, NOW)[0].count, 2);
});

test('lookup never overrides a typed address', () => {
  const s = c.emptyState();
  const e = c.clockIn(s, at('2026-12-12T08:00'));
  c.saveEntry(s, e.id, { inAt: e.inAt, address: '9 Bay View Rd' }, NOW);
  c.attachFix(s, e.id, FIX, NOW);
  c.applyLookup(s, e.id, { address: '1 Wrong St', hasNumber: true }, NOW);
  assert.equal(s.sites[e.siteId].address, '9 Bay View Rd');
  assert.equal(s.sites[e.siteId].lat, FIX.lat);
});

test('road-only lookups stay separate jobsites', () => {
  const s = c.emptyState();
  for (const [day, lat] of [['10', 45.3], ['11', 45.4]]) {
    const e = c.clockIn(s, at(`2026-12-${day}T08:00`));
    c.attachFix(s, e.id, { lat, lng: -84.9, accuracy: 10 }, NOW);
    c.applyLookup(s, e.id, { address: 'US 31, Petoskey, MI', hasNumber: false }, NOW);
    c.clockOut(s, at(`2026-12-${day}T09:00`));
  }
  assert.equal(c.sitesOf(s).length, 2);
});

test('filters, totals and deletion', () => {
  const s = c.emptyState();
  withVisit(s, '2026-12-12T08:00', '2026-12-12T09:15', '1 A St');
  withVisit(s, '2026-12-07T08:00', '2026-12-07T09:00', '2 B St'); // Monday
  const sunday = withVisit(s, '2026-12-06T08:00', '2026-12-06T09:00', '2 B St');
  const total = (range) => c.totalMinutes(c.filterEntries(s, { range }, NOW), NOW);
  assert.equal(total('today'), 75);
  assert.equal(total('week'), 135);
  assert.equal(total('month'), 195);
  assert.equal(c.filterEntries(s, { range: 'custom', from: '2026-12-06', to: '2026-12-06' }, NOW).length, 1);
  c.deleteEntry(s, sunday.id, NOW);
  assert.equal(total('month'), 135);
  assert.ok(s.entries[sunday.id].deletedAt);
});

test('CSV quotes text and blocks formulas', () => {
  const s = c.emptyState();
  const e = withVisit(s, '2026-12-12T08:00', '2026-12-12T09:30', '1 A St, Petoskey');
  c.setNotes(s, e.id, '=SUM(1), "hi"', NOW);
  const csv = c.toCSV(s, c.entriesOf(s), NOW);
  assert.match(csv, /2026-12-12,08:00,09:30,1\.50,1h 30m,"1 A St, Petoskey",,"'=SUM\(1\), ""hi""",,,,yes/);
});

test('renaming a jobsite to an existing address merges them', () => {
  const s = c.emptyState();
  const a = withVisit(s, '2026-12-10T08:00', '2026-12-10T09:00', '1 A St');
  const b = withVisit(s, '2026-12-11T08:00', '2026-12-11T09:00', '1 Aye St');
  c.updateSite(s, b.siteId, { address: '1 A Street', name: 'Smith', notes: '' }, NOW);
  assert.equal(c.sitesOf(s).length, 1);
  assert.equal(b.siteId, a.siteId);
});

test('merge keeps the newest version and combines duplicate jobsites', () => {
  const phone = c.emptyState();
  const e = withVisit(phone, '2026-12-10T08:00', '2026-12-10T09:00', '1 A St');
  const laptop = structuredClone(phone);
  c.setNotes(laptop, e.id, 'from laptop', NOW + 1000);
  withVisit(laptop, '2026-12-11T08:00', '2026-12-11T09:00', '5 C St');
  withVisit(phone, '2026-12-12T08:00', '2026-12-12T09:00', '5 C Street');
  c.mergeInto(phone, laptop, NOW + 2000);
  assert.equal(phone.entries[e.id].notes, 'from laptop');
  assert.equal(c.entriesOf(phone).length, 3);
  assert.equal(c.sitesOf(phone).length, 2);
});

test('a weak GPS reading is not trusted, and a sharper one improves the jobsite', () => {
  const s = c.emptyState();
  const a = withVisit(s, '2026-12-01T08:00', '2026-12-01T09:00', '12 Lake St');
  const site = s.sites[a.siteId];
  Object.assign(site, { lat: FIX.lat, lng: FIX.lng, accuracy: 60 });
  const weak = c.clockIn(s, at('2026-12-12T08:00'));
  c.attachFix(s, weak.id, { ...FIX, accuracy: 400 }, NOW);
  assert.equal(weak.siteId, null);
  c.attachFix(s, weak.id, { ...FIX, lat: FIX.lat + 0.0001, accuracy: 8 }, NOW);
  assert.equal(weak.siteId, a.siteId);
  assert.equal(site.accuracy, 8);
  assert.equal(site.lat, FIX.lat + 0.0001);
});
