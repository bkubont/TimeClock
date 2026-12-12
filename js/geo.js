// GPS and address lookup (OpenStreetMap Nominatim: free, no key, max 1 request a second).

const SHARP_METERS = 15; // good enough to stop waiting
const SETTLE_MS = 15_000; // otherwise take the best reading so far
const GIVE_UP_MS = 30_000;

/**
 * A phone's first reading is often a rough cell-tower or Wi-Fi guess that improves as
 * satellites lock on, so watch for a few seconds and keep the sharpest one.
 */
export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This device has no location service.'));
    const start = Date.now();
    let best = null;
    let done = false;
    let watch;
    let settle;
    let giveUp;
    const finish = (error) => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(watch);
      clearTimeout(settle);
      clearTimeout(giveUp);
      if (best) resolve(best);
      else reject(error ?? new Error('Could not get a GPS fix.'));
    };
    watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        // A reading that arrives long after (app was in the background) may be somewhere else.
        if (Date.now() - start > GIVE_UP_MS) return finish();
        if (!best || coords.accuracy < best.accuracy) {
          best = { lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy };
        }
        if (best.accuracy <= SHARP_METERS || Date.now() - start >= SETTLE_MS) finish();
      },
      (err) => {
        // Only a refusal is final; a timeout or lost signal can recover.
        if (err.code === 1) finish(new Error('Location permission is off.'));
      },
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    settle = setTimeout(() => best && finish(), SETTLE_MS);
    giveUp = setTimeout(() => finish(), GIVE_UP_MS);
  });
}

export function formatAddress(result) {
  const a = result?.address;
  if (!a) return null;
  const road = a.road ?? a.pedestrian ?? a.footway ?? a.hamlet;
  if (!road) return null;
  const street = [a.house_number, road].filter(Boolean).join(' ');
  const town = a.city ?? a.town ?? a.village ?? a.township ?? a.municipality ?? a.county;
  const region = a['ISO3166-2-lvl4']?.split('-')[1] ?? a.state;
  return {
    address: [street, town, [region, a.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
    hasNumber: !!a.house_number,
  };
}

let queue = Promise.resolve();

export function reverseGeocode({ lat, lng }) {
  const request = queue.then(async () => {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) throw new Error('Address lookup failed.');
    return formatAddress(await res.json());
  });
  queue = request.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 1100)));
  return request;
}
