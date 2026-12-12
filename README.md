# Jobsite Time Tracker

Phone-first web app for one business owner to record time on jobsites. Plain HTML, CSS and JavaScript; no build step, no accounts.

## Put it online

It must be served over **HTTPS**, or the phone will not share its location.

Live copy: https://jobsite.advanced-treeservice.com. Hostinger redeploys it on every push to this branch. DNS is at Porkbun (`A` record, host `jobsite`).

To host it elsewhere:

1. Upload `.htaccess`, `index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `js/`, `icons/` (and `api/` for sync) to a folder or subdomain on your web host.
2. Open the address on your phone and allow location.
3. Add it to the home screen. iPhone: Share, then **Add to Home Screen**. Android: menu, then **Install app**.
4. Do all your clocking from that home-screen icon. On iPhone it keeps its own records, separate from the Safari tab.

## Cloud sync (optional, needs PHP)

1. On the server, copy `api/config.sample.php` to `api/config.php` and set a random key of 20 characters or more.
2. Enter the same key in the app under **Settings**.

The live site already has its `config.php`; it exists only on the server.

Records are merged both ways; the newest version of each record wins. Anyone with the key can read the records, so keep it private.

## Good to know

- Records are saved on the phone first and work with no signal. Without sync, use **Settings, Download backup** regularly: clearing browser data erases them.
- At clock-in the app watches GPS for up to 15 seconds and keeps the sharpest reading. A reading rougher than 70 m is not turned into an address.
- Address lookup uses OpenStreetMap. Rural house numbers can be missing or wrong, so check the address on your first visit. Later visits within about 60 m reuse your corrected address.
- The long-running timer warning appears when you open the app. It does not send a notification while the app is closed.
- GPS is read only when you open the app or clock in. There is no continuous tracking.
- An entry counts toward the day you clocked in. Weeks start Monday. Times use the phone's time zone.
- Edited entries keep their original times and a change history. Deleted entries are hidden, not erased.

## Development

```bash
python3 -m http.server 8000   # http://localhost:8000
npm test                      # time, matching, filter, CSV and merge rules
```

When you change a file, bump `VERSION` in `sw.js`. Installed phones pick up the update on the next open after that.
