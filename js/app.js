import * as core from './core.js';
import * as store from './store.js';
import { getPosition, reverseGeocode } from './geo.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');

let state = core.emptyState();
let here = { status: 'idle' }; // where the phone is while not clocked in
let filters = { range: 'week', from: '', to: '', siteId: '', q: '' };
let siteQuery = '';
let syncNote = '';

// ---------- safe HTML ----------

class Html {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const escape = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const part = (v) => (v == null || v === false ? '' : Array.isArray(v) ? v.map(part).join('') : v instanceof Html ? v.s : escape(v));
const html = (strings, ...values) => new Html(strings.reduce((out, s, i) => out + s + part(values[i]), ''));

// ---------- formatting ----------

const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const fmtTime = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dur = (m) => core.formatMinutes(m);
const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
const siteOf = (e) => state.sites[e.siteId];
const titleOf = (e) =>
  siteOf(e)?.address ?? (core.goodFix(e) ? 'Address pending' : 'No address yet');
const metres = (m) => `${Math.round(m * 3.281)} ft`;
const weakSignal = (fix) =>
  fix.accuracy > 500
    ? 'Your phone is only sharing a rough location. Turn on Precise Location in its settings.'
    : `GPS signal is weak (within ${metres(fix.accuracy)}). Step outside or into the open and try again.`;

// ---------- changes ----------

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 5000);
}

async function change(fn) {
  const result = await store.update(fn);
  state = result.state;
  scheduleSync();
  return result.value;
}

/** Forms are never redrawn behind the user's back; lists and the home screen are. */
function refresh() {
  if (!$('form', view)) render();
}

async function lookUpPending() {
  if (!navigator.onLine) return;
  for (const e of core.entriesOf(state).filter((x) => !x.siteId && core.goodFix(x))) {
    try {
      const found = await reverseGeocode(e);
      if (!found) continue;
      await change((s) => {
        if (s.entries[e.id] && !s.entries[e.id].deletedAt) core.applyLookup(s, e.id, found);
      });
      refresh();
    } catch {
      return; // no signal or service busy: try again later
    }
  }
}

async function locateHere(force = false) {
  if (core.runningEntries(state).length) return;
  if (!force && here.at && Date.now() - here.at < 60_000) return;
  if (here.status === 'locating') return;
  here = { status: 'locating' };
  refresh();
  try {
    const fix = await getPosition();
    const near = core.findSiteNear(state, fix);
    let address = near?.address;
    if (!address && core.goodFix(fix) && navigator.onLine) address = (await reverseGeocode(fix).catch(() => null))?.address;
    here = { status: 'ok', at: Date.now(), fix, address };
  } catch (e) {
    here = { status: 'error', message: e.message };
  }
  refresh();
}

async function doClockIn() {
  // Save the time first; GPS and address can take a while or fail.
  const entry = await change((s) => core.clockIn(s));
  render();
  captureFix(entry); // not awaited: the buttons stay usable while GPS works
}

async function captureFix(entry) {
  try {
    const fix = await getPosition();
    await change((s) => {
      if (s.entries[entry.id] && !s.entries[entry.id].deletedAt) core.attachFix(s, entry.id, fix);
    });
    refresh();
    if (!core.goodFix(fix) && !state.entries[entry.id]?.siteId) toast(weakSignal(fix));
    await lookUpPending();
  } catch (e) {
    toast(`${e.message} Tap "Change address" to type it.`);
  }
}

async function doClockOut() {
  const entry = await change((s) => core.clockOut(s));
  location.hash = `#/done/${entry.id}`;
}

// ---------- views ----------

function entryRow(e, showDate = false) {
  const site = siteOf(e);
  return html`<li><a class="row" href="#/entry/${e.id}">
    <span class="grow">
      <strong>${site?.name || titleOf(e)}</strong>
      ${site?.name && html`<small>${site.address}</small>`}
      <small>${showDate && html`${fmtDate(e.inAt)} · `}${fmtTime(e.inAt)} – ${e.outAt == null ? 'running' : fmtTime(e.outAt)}</small>
      ${e.notes && html`<small class="note">${e.notes}</small>`}
    </span>
    <span class="dur">${dur(core.minutes(e))}</span>
  </a></li>`;
}

function home() {
  const running = core.runningEntries(state);
  const active = running[0];
  const today = core.filterEntries(state, { range: 'today' });
  const { reminderOn, reminderHours } = state.settings;
  const long = active && reminderOn && Date.now() - active.inAt > reminderHours * 3_600_000;

  let where;
  if (active) {
    const site = siteOf(active);
    const pending = core.goodFix(active)
      ? 'Saved your GPS position. Address will be looked up.'
      : active.lat != null ? weakSignal(active) : 'Getting a precise location…';
    where = html`<p class="label">Jobsite</p>
      <p class="address">${site?.address ?? pending}</p>
      ${!site && !core.goodFix(active) && html`<button class="btn small" data-act="retry" data-id="${active.id}">Retry GPS</button>`}
      ${site?.name && html`<p><strong>${site.name}</strong></p>`}
      ${site?.notes && html`<p class="note">${site.notes}</p>`}
      ${site && html`<a class="btn small" href="#/site/${site.id}/edit">${site.name || site.notes ? 'Edit client & notes' : 'Add client name & notes'}</a>`}
      ${active.matchedBy && html`<p class="muted">Matched to a past jobsite.</p>`}
      <a class="btn small" href="#/entry/${active.id}">Change address</a>`;
  } else {
    const text = {
      idle: 'Location not checked yet',
      locating: 'Getting a precise location…',
      error: here.message,
      ok: here.address ?? (here.fix && !core.goodFix(here.fix)
        ? weakSignal(here.fix)
        : `GPS ${here.fix?.lat.toFixed(5)}, ${here.fix?.lng.toFixed(5)} (address needs a connection)`),
    }[here.status];
    where = html`<p class="label">You are at</p><p class="address">${text}</p>
      ${here.status === 'ok' && html`<p class="muted">GPS accurate to about ${metres(here.fix.accuracy)}</p>`}
      <button class="btn small" data-act="locate">Refresh location</button>`;
  }

  return html`
    <p class="now" id="now"></p>
    ${running.length > 1 && html`<div class="alert">${running.length} timers are running. Open each older one and add its clock-out time.
      <ul>${running.map((e) => entryRow(e, true))}</ul></div>`}
    ${long && html`<div class="alert">This timer has run over ${reminderHours} hours. Forgot to clock out?
      <a class="btn small" href="#/entry/${active.id}">Fix the times</a></div>`}
    <section class="card">${where}</section>
    <section class="status ${active ? 'on' : ''}">
      <p>${active ? html`<span class="dot"></span>CLOCKED IN since ${fmtDate(active.inAt) !== fmtDate(Date.now()) && html`${fmtDate(active.inAt)}, `}${fmtTime(active.inAt)}` : 'Not clocked in'}</p>
      ${active && html`<p class="timer" id="timer" data-since="${active.inAt}">${clock(Date.now() - active.inAt)}</p>`}
    </section>
    <button class="punch ${active ? 'out' : 'in'}" data-act="${active ? 'out' : 'in'}">${active ? 'Clock Out' : 'Clock In'}</button>
    <section class="card total"><span>On jobsites today</span><strong id="today">${dur(core.totalMinutes(today))}</strong></section>
    ${today.length > 0 && html`<ul>${today.map((e) => entryRow(e))}</ul>`}
    <div class="pair"><a class="btn" href="#/history">Time history</a><a class="btn" href="#/new">Add entry</a></div>`;
}

function done(id) {
  const e = state.entries[id];
  if (!e || e.deletedAt) return notFound();
  return html`<h1>Saved: ${dur(core.minutes(e))}</h1>
    <section class="card"><p class="address">${titleOf(e)}</p><p>${fmtTime(e.inAt)} – ${e.outAt && fmtTime(e.outAt)}</p></section>
    <form data-form="notes" data-id="${e.id}">
      ${siteOf(e) && html`<label>Client name<input name="client" value="${siteOf(e).name}"></label>
      <label>Jobsite notes (kept for every visit here)<textarea name="siteNotes" rows="3">${siteOf(e).notes}</textarea></label>`}
      <label>Notes for this visit<textarea name="notes" rows="3">${e.notes}</textarea></label>
      <button class="btn primary">Done</button>
    </form>
    <a class="btn" href="#/entry/${e.id}">Edit times or address</a>`;
}

function entryForm(id) {
  const e = id ? state.entries[id] : null;
  if (id && (!e || e.deletedAt)) return notFound();
  const sites = core.sitesOf(state).sort((a, b) => a.address.localeCompare(b.address));
  const chosen = e?.siteId ?? '';
  const log = e?.history.filter((h) => h.action === 'edit' && Object.keys(h.changes).length) ?? [];
  const was = (key, v) => (v == null || v === '' ? 'empty' : key.endsWith('At') ? `${fmtDate(v)} ${fmtTime(v)}` : v);
  const names = { inAt: 'Clock in', outAt: 'Clock out', address: 'Address', notes: 'Notes' };

  return html`<h1>${e ? 'Edit entry' : 'Add entry'}</h1>
    <form data-form="entry" data-id="${e?.id}">
      <label>Clock in<input type="datetime-local" name="inAt" value="${core.toInput(e ? e.inAt : null)}" required></label>
      <label>Clock out<input type="datetime-local" name="outAt" value="${core.toInput(e?.outAt)}"></label>
      <p class="muted">Leave clock out empty if the timer is still running.</p>
      <label>Jobsite
        <select name="siteId">
          <option value="">${e && !e.siteId ? 'Not set yet' : 'Choose a jobsite…'}</option>
          ${sites.map((s) => html`<option value="${s.id}" ${s.id === chosen && new Html('selected')}>${s.name ? `${s.name} – ` : ''}${s.address}</option>`)}
          <option value="new" ${!sites.length && new Html('selected')}>Type a new address</option>
        </select>
      </label>
      <label class="new-address" ${sites.length && new Html('hidden')}>Street address
        <input name="address" autocomplete="street-address" placeholder="123 Main St, Petoskey">
      </label>
      <label>Notes<textarea name="notes" rows="3">${e?.notes}</textarea></label>
      <p class="error" role="alert"></p>
      <button class="btn primary">Save</button>
    </form>
    <a class="btn" href="#/">Cancel</a>
    ${e && html`<button class="btn danger-outline" data-act="delete" data-id="${e.id}">Delete entry</button>`}
    ${e?.lat != null && html`<p class="muted">GPS at clock-in: <a href="https://maps.google.com/?q=${e.lat},${e.lng}" target="_blank" rel="noopener">${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}</a></p>`}
    ${log.length > 0 && html`<details><summary>Change history</summary>
      <ul class="log">${log.map((h) => html`<li><strong>${fmtDate(h.at)} ${fmtTime(h.at)}</strong>
        ${Object.entries(h.changes).map(([k, [a, b]]) => html`<br>${names[k]}: ${was(k, a)} → ${was(k, b)}`)}</li>`)}</ul></details>`}`;
}

function historyList() {
  const list = core.filterEntries(state, filters);
  let day = '';
  return html`<section class="card total"><span>${list.length} ${list.length === 1 ? 'entry' : 'entries'}</span><strong>${dur(core.totalMinutes(list))}</strong></section>
    ${list.length === 0 && html`<p class="muted">Nothing in this period.</p>`}
    <ul>${list.map((e) => {
      const d = fmtDate(e.inAt);
      const heading = d !== day && html`<li class="day">${(day = d)}</li>`;
      return html`${heading}${entryRow(e)}`;
    })}</ul>
    ${list.length > 0 && html`<button class="btn" data-act="csv">Export CSV</button>`}`;
}

function history() {
  const ranges = [['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['all', 'All'], ['custom', 'Custom']];
  const sites = core.sitesOf(state).sort((a, b) => a.address.localeCompare(b.address));
  return html`<h1>Time history</h1>
    <div class="chips">${ranges.map(([k, label]) => html`<button data-act="range" data-range="${k}" aria-pressed="${filters.range === k}">${label}</button>`)}</div>
    ${filters.range === 'custom' && html`<div class="pair">
      <label>From<input type="date" data-filter="from" value="${filters.from}"></label>
      <label>To<input type="date" data-filter="to" value="${filters.to}"></label></div>`}
    <label>Jobsite<select data-filter="siteId"><option value="">All jobsites</option>
      ${sites.map((s) => html`<option value="${s.id}" ${s.id === filters.siteId && new Html('selected')}>${s.name ? `${s.name} – ` : ''}${s.address}</option>`)}</select></label>
    <input type="search" data-filter="q" value="${filters.q}" placeholder="Search address, client, notes" aria-label="Search">
    <div id="results">${historyList()}</div>
    <a class="btn" href="#/new">Add entry</a>`;
}

function siteList() {
  const needle = siteQuery.trim().toLowerCase();
  const list = core.siteSummaries(state).filter((s) => `${s.site.address} ${s.site.name} ${s.site.notes}`.toLowerCase().includes(needle));
  if (!list.length) return html`<p class="muted">No jobsites yet. They appear after your first clock-in.</p>`;
  return html`<ul>${list.map((s) => html`<li><a class="row" href="#/site/${s.site.id}">
    <span class="grow"><strong>${s.site.name || s.site.address}</strong>
      ${s.site.name && html`<small>${s.site.address}</small>`}
      <small>${s.count} ${s.count === 1 ? 'visit' : 'visits'} · last ${fmtDate(s.last)}</small></span>
    <span class="dur">${dur(s.minutes)}</span></a></li>`)}</ul>`;
}

const sites = () => html`<h1>Jobsites</h1>
  <input type="search" data-sitesearch value="${siteQuery}" placeholder="Search jobsites" aria-label="Search jobsites">
  <div id="results">${siteList()}</div>`;

function siteDetail(id, editing) {
  const s = core.siteSummaries(state).find((x) => x.site.id === id);
  if (!s) return notFound();
  return html`<h1>${s.site.name || s.site.address}</h1>
    <section class="card"><p class="address">${s.site.address}</p>
      <dl><dt>Total time</dt><dd>${dur(s.minutes)}</dd><dt>Visits</dt><dd>${s.count}</dd>
      <dt>First visit</dt><dd>${fmtDate(s.first)}</dd><dt>Most recent</dt><dd>${fmtDate(s.last)}</dd></dl>
      ${s.site.notes && html`<p class="note">${s.site.notes}</p>`}
    </section>
    <details ${editing && new Html('open')}><summary>${s.site.name || s.site.notes ? 'Edit client, notes or address' : 'Add client name & notes'}</summary>
      <form data-form="site" data-id="${s.site.id}">
        <label>Client name<input name="name" value="${s.site.name}"></label>
        <label>Jobsite notes<textarea name="notes" rows="3">${s.site.notes}</textarea></label>
        <label>Street address<input name="address" value="${s.site.address}" required></label>
        <p class="error" role="alert"></p>
        <button class="btn primary">Save jobsite</button>
      </form></details>
    <h2>Visits</h2><ul>${s.visits.map((e) => entryRow(e, true))}</ul>`;
}

function settings() {
  const { reminderOn, reminderHours, syncKey } = state.settings;
  return html`<h1>Settings</h1>
    <form data-form="settings">
      <label class="check"><input type="checkbox" name="reminderOn" ${reminderOn && new Html('checked')}> Warn me about long-running timers</label>
      <label>Warn after (hours)<input type="number" name="reminderHours" min="1" max="72" value="${reminderHours}" inputmode="numeric"></label>
      <label>Cloud sync key (optional)<input name="syncKey" value="${syncKey}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <p class="muted">${syncNote || 'Needs the sync script on your web host. See the README.'}</p>
      <button class="btn primary">Save</button>
    </form>
    <h2>Backup</h2>
    <button class="btn" data-act="backup">Download backup</button>
    <label class="btn">Restore from backup<input type="file" id="restore" accept="application/json,.json" hidden></label>
    <p class="muted">Records are stored on this device. Without cloud sync, download a backup now and then.</p>
    <p class="muted">Address lookup © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a></p>`;
}

const notFound = () => html`<p>That record is gone.</p><a class="btn" href="#/">Home</a>`;

// ---------- routing ----------

function route() {
  const [, name = '', id, extra] = location.hash.split('/');
  return { name, id, extra };
}

function render() {
  const { name, id, extra } = route();
  const views = { '': home, history, sites, settings, new: () => entryForm(), entry: () => entryForm(id), done: () => done(id), site: () => siteDetail(id, extra === 'edit') };
  view.innerHTML = (views[name] ?? home)().toString();
  const tab = { '': '', history: 'history', sites: 'sites', site: 'sites', settings: 'settings' }[name];
  for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.dataset.tab === tab);
  tick();
}

function tick() {
  const now = $('#now');
  if (now) now.textContent = new Date().toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const timer = $('#timer');
  if (timer) {
    timer.textContent = clock(Date.now() - Number(timer.dataset.since));
    $('#today').textContent = dur(core.totalMinutes(core.filterEntries(state, { range: 'today' })));
  }
}

// ---------- files ----------

async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (/iP(hone|ad|od)/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- cloud sync ----------

let syncTimer;
let syncing = false;
function scheduleSync(delay = 3000) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, delay);
}

async function sync() {
  const key = state.settings.syncKey;
  if (!key || !navigator.onLine) return;
  if (syncing) return scheduleSync();
  syncing = true;
  try {
    const res = await fetch('api/sync.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sync-Key': key },
      body: JSON.stringify({ entries: state.entries, sites: state.sites }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(res.status === 401 ? 'the key was not accepted' : `server error ${res.status}`);
    const remote = await res.json();
    // Merge inside the transaction so anything recorded during the request survives.
    state = (await store.update((s) => core.mergeInto(s, remote))).state;
    syncNote = `Synced ${fmtTime(Date.now())}`;
    refresh();
  } catch (e) {
    syncNote = `Not synced: ${e.message}. Records are safe on this device.`;
  } finally {
    syncing = false;
  }
}

// ---------- events ----------

let busy = false;
view.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const { act, id, range } = el.dataset;
  const punch = act === 'in' || act === 'out';
  if (punch && busy) return;
  if (punch) busy = true;
  try {
    if (act === 'in') await doClockIn();
    else if (act === 'out') await doClockOut();
    else if (act === 'locate') locateHere(true);
    else if (act === 'retry') {
      el.disabled = true;
      el.textContent = 'Getting a precise location…';
      captureFix({ id });
    }
    else if (act === 'range') { filters.range = range; render(); }
    else if (act === 'csv') await saveFile(`jobsite-hours-${core.localDate(Date.now())}.csv`, '﻿' + core.toCSV(state, core.filterEntries(state, filters)), 'text/csv');
    else if (act === 'backup') await saveFile(`jobsite-backup-${core.localDate(Date.now())}.json`, JSON.stringify({ entries: state.entries, sites: state.sites }), 'application/json');
    else if (act === 'delete' && confirm('Delete this entry?')) {
      await change((s) => core.deleteEntry(s, id));
      location.hash = '#/';
    }
  } catch (e) {
    toast(e.message);
    state = await store.load();
    render();
  } finally {
    // A short lock stops a double tap from clocking in and straight back out.
    if (punch) setTimeout(() => (busy = false), 600);
  }
});

view.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const { form: kind, id } = form.dataset;
  const data = Object.fromEntries(new FormData(form));
  try {
    if (kind === 'notes') {
      const { client, siteNotes } = form.elements;
      // Only write jobsite details that were actually typed here, so nothing newer gets blanked.
      const typed = [client, siteNotes].some((f) => f && f.value !== f.defaultValue);
      await change((s) => {
        core.setNotes(s, id, data.notes);
        if (typed) {
          const site = s.sites[s.entries[id].siteId];
          core.updateSite(s, site.id, { address: site.address, name: client.value, notes: siteNotes.value });
        }
      });
      location.hash = '#/';
    } else if (kind === 'entry') {
      const prev = id ? state.entries[id] : null;
      if (data.siteId === 'new' && !data.address.trim()) throw new Error('Type the street address.');
      if (!id && !data.siteId) throw new Error('Choose a jobsite or type an address.');
      await change((s) => core.saveEntry(s, id || null, {
        inAt: core.fromInput(data.inAt, prev?.inAt),
        outAt: core.fromInput(data.outAt, prev?.outAt),
        notes: data.notes,
        ...(data.siteId === 'new' ? { address: data.address } : { siteId: data.siteId }),
      }));
      location.hash = '#/';
    } else if (kind === 'site') {
      const site = await change((s) => core.updateSite(s, id, data));
      toast('Jobsite saved.');
      if (location.hash === `#/site/${site.id}`) render();
      else location.hash = `#/site/${site.id}`;
    } else if (kind === 'settings') {
      const key = data.syncKey.trim();
      await change((s) => Object.assign(s.settings, {
        reminderOn: data.reminderOn === 'on',
        reminderHours: Number(data.reminderHours) || 10,
        syncKey: key,
      }));
      syncNote = '';
      await sync();
      render();
      toast(syncNote || 'Settings saved.');
    }
  } catch (e) {
    const box = $('.error', form);
    if (box) box.textContent = e.message;
    else toast(e.message);
  }
});

view.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.dataset.filter) {
    filters[el.dataset.filter] = el.value;
    $('#results').innerHTML = historyList().toString();
  } else if ('sitesearch' in el.dataset) {
    siteQuery = el.value;
    $('#results').innerHTML = siteList().toString();
  }
});

view.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.name === 'siteId') $('.new-address', view).hidden = el.value !== 'new';
  if (el.id !== 'restore' || !el.files[0]) return;
  try {
    const backup = JSON.parse(await el.files[0].text());
    const valid = backup?.entries && backup?.sites &&
      Object.values(backup.entries).every((e) => Number.isFinite(e.inAt) && Array.isArray(e.history));
    if (!valid) throw new Error('bad file');
    await change((s) => core.mergeInto(s, backup));
    toast('Backup restored.');
  } catch {
    toast('That file is not a Jobsite Time backup.');
  }
  el.value = '';
});

async function wake() {
  state = await store.load();
  refresh();
  locateHere();
  lookUpPending();
  sync();
}

window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
  if (!route().name) locateHere();
});
window.addEventListener('online', wake);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && wake());
setInterval(tick, 1000);
setInterval(() => { lookUpPending(); sync(); if (!route().name && !$('.alert', view)) refresh(); }, 120_000);

state = await store.load();
render();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
wake();
