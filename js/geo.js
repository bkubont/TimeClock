// GPS and address lookup (OpenStreetMap Nominatim: free, no key, max 1 request a second).

export function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This device has no location service.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (err) => reject(new Error(err.code === 1 ? 'Location permission is off.' : 'Could not get a GPS fix.')),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    );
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
