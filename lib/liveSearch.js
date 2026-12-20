const USER_AGENT = 'GharMitra-AI-Concierge/2.0 (local personal home help assistant)';

const OSM_TAG_FILTERS = {
  plumber: [
    'node["craft"="plumber"]',
    'way["craft"="plumber"]',
    'node["shop"="plumbing"]',
    'way["shop"="plumbing"]',
    'node["shop"="hardware"]',
    'way["shop"="hardware"]'
  ],
  electrician: [
    'node["craft"="electrician"]',
    'way["craft"="electrician"]',
    'node["shop"="electrical"]',
    'way["shop"="electrical"]',
    'node["shop"="electronics"]'
  ],
  appliances: [
    'node["shop"="appliance"]',
    'way["shop"="appliance"]',
    'node["craft"="hvac"]',
    'node["craft"="electronics_repair"]',
    'node["shop"="electronics_repair"]',
    'node["shop"="electronics"]'
  ],
  carpenter: [
    'node["craft"="carpenter"]',
    'way["craft"="carpenter"]',
    'node["shop"="furniture"]'
  ],
  cleaning: [
    'node["shop"="dry_cleaning"]',
    'node["shop"="laundry"]',
    'node["office"="cleaning"]',
    'node["craft"="cleaning"]'
  ],
  cook: [
    'node["craft"="caterer"]',
    'node["amenity"="canteen"]',
    'node["shop"="deli"]'
  ],
  maid: [
    'node["office"="employment_agency"]',
    'node["shop"="dry_cleaning"]',
    'node["shop"="laundry"]'
  ]
};

const NOMINATIM_KEYWORDS = {
  plumber: 'plumber',
  electrician: 'electrician',
  appliances: 'appliance repair',
  carpenter: 'carpenter',
  cleaning: 'cleaning service',
  cook: 'catering tiffin service',
  maid: 'housekeeping placement agency'
};

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options.headers || {})
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function geocodeArea(area) {
  if (!area || !area.trim()) return null;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&q=${encodeURIComponent(area.trim())}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) return null;
  const top = data[0];
  return {
    lat: Number(top.lat),
    lon: Number(top.lon),
    displayName: top.display_name,
    shortName: [
      top.address?.suburb || top.address?.neighbourhood || top.address?.city_district,
      top.address?.city || top.address?.town || top.address?.state_district
    ]
      .filter(Boolean)
      .join(', ') || area.trim()
  };
}

function formatOsmAddress(tags = {}) {
  const parts = [
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'] || tags['addr:neighbourhood'],
    tags['addr:city'] || tags['addr:town'],
    tags['addr:postcode']
  ].filter(Boolean);
  return parts.join(', ');
}

function mapOverpassElement(el, centerLat, centerLon, category) {
  const tags = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (!tags.name || typeof lat !== 'number' || typeof lon !== 'number') return null;

  const distanceKm = Math.round(haversineKm(centerLat, centerLon, lat, lon) * 10) / 10;
  const typeLabel =
    tags.craft?.replace(/_/g, ' ') ||
    tags.shop?.replace(/_/g, ' ') ||
    tags.office?.replace(/_/g, ' ') ||
    tags.amenity?.replace(/_/g, ' ') ||
    category;

  return {
    id: `osm-${el.type}-${el.id}`,
    name: tags.name,
    category,
    typeLabel: typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1),
    address: formatOsmAddress(tags) || tags['addr:full'] || 'Address not listed on OSM (tap map link)',
    phone: tags.phone || tags['contact:phone'] || tags['contact:mobile'] || null,
    website: tags.website || tags['contact:website'] || null,
    openingHours: tags.opening_hours || null,
    distanceKm,
    lat,
    lon,
    mapsUrl: `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`,
    osmUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    source: 'OpenStreetMap Live'
  };
}

async function queryOverpass(category, lat, lon, radiusMeters = 5000) {
  const filters = OSM_TAG_FILTERS[category] || OSM_TAG_FILTERS.plumber;
  const unionLines = filters.map(f => `${f}(around:${radiusMeters},${lat},${lon});`).join('\n');
  const query = `[out:json][timeout:10];(\n${unionLines}\n);out center 25;`;

  const res = await fetchWithTimeout(
    'https://overpass-api.de/api/interpreter',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`
    },
    9500
  );
  if (!res.ok) return [];
  const data = await res.json();
  const seen = new Set();
  const results = [];

  for (const el of data.elements || []) {
    const mapped = mapOverpassElement(el, lat, lon, category);
    if (!mapped) continue;
    const key = mapped.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(mapped);
  }
  results.sort((a, b) => a.distanceKm - b.distanceKm);
  return results;
}

async function queryNominatimFallback(category, queryText, areaLabel, centerLat, centerLon) {
  const kw = queryText || NOMINATIM_KEYWORDS[category] || category;
  const search = `${kw} in ${areaLabel}`;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=8&addressdetails=1&extratags=1&q=${encodeURIComponent(search)}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) return [];
  const data = await res.json();
  const seen = new Set();
  const results = [];

  for (const item of Array.isArray(data) ? data : []) {
    const name = item.name || item.display_name?.split(',')[0];
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const lat = Number(item.lat);
    const lon = Number(item.lon);
    const distanceKm =
      centerLat != null ? Math.round(haversineKm(centerLat, centerLon, lat, lon) * 10) / 10 : null;
    const extra = item.extratags || {};
    results.push({
      id: `nom-${item.place_id}`,
      name,
      category,
      typeLabel: (item.type || category).replace(/_/g, ' '),
      address: item.display_name?.split(',').slice(1, 5).join(',').trim() || areaLabel,
      phone: extra.phone || extra['contact:phone'] || null,
      website: extra.website || extra['contact:website'] || null,
      openingHours: extra.opening_hours || null,
      distanceKm,
      lat,
      lon,
      mapsUrl: `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`,
      osmUrl: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`,
      source: 'OpenStreetMap Live'
    });
  }
  return results;
}

const CATEGORY_ALIASES = {
  electronics_store: 'appliances',
  electronics: 'appliances',
  ac: 'appliances',
  ac_repair: 'appliances',
  hvac: 'appliances',
  appliance: 'appliances',
  plumbing: 'plumber',
  electrical: 'electrician',
  carpentry: 'carpenter',
  cleaner: 'cleaning',
  housekeeping: 'maid',
  chef: 'cook'
};

async function searchLocalServices({ category = 'plumber', area = '', query = '', limit = 5 }) {
  const normalized = String(category || '').toLowerCase().trim();
  const mappedCat = CATEGORY_ALIASES[normalized] || normalized;
  const safeCat = OSM_TAG_FILTERS[mappedCat] ? mappedCat : 'plumber';
  if (!area || !area.trim()) {
    return {
      ok: false,
      needsArea: true,
      message: 'Need a city, locality, or pincode to search real local services.',
      places: []
    };
  }

  try {
    const geo = await geocodeArea(area);
    if (!geo) {
      return {
        ok: false,
        areaNotFound: true,
        area,
        message: `Could not locate "${area}" on OpenStreetMap. Ask the user for a nearby landmark, city, or pincode.`,
        places: []
      };
    }

    let places = [];
    try {
      places = await queryOverpass(safeCat, geo.lat, geo.lon, 5000);
    } catch {
      places = [];
    }

    if (places.length < 3) {
      try {
        const nomPlaces = await queryNominatimFallback(safeCat, query, geo.shortName, geo.lat, geo.lon);
        const existing = new Set(places.map(p => p.name.toLowerCase()));
        for (const np of nomPlaces) {
          if (!existing.has(np.name.toLowerCase())) {
            places.push(np);
            existing.add(np.name.toLowerCase());
          }
        }
      } catch {
        // ignore fallback failure
      }
    }

    const trimmed = places.slice(0, limit);
    const note =
      safeCat === 'maid' || safeCat === 'cook'
        ? 'Individual home maids and cooks are rarely listed on public maps. These are nearby mapped agencies/services, and drafting a local WhatsApp/society-group outreach message usually gets the fastest real referrals.'
        : trimmed.length === 0
          ? `No ${safeCat} businesses were publicly mapped within 5 km of ${geo.shortName} on OpenStreetMap right now.`
          : `Found ${trimmed.length} real mapped place(s) near ${geo.shortName} via OpenStreetMap.`;

    return {
      ok: true,
      source: 'OpenStreetMap Live',
      areaResolved: geo.shortName,
      coordinates: { lat: geo.lat, lon: geo.lon },
      googleMapsExploreUrl: `https://www.google.com/maps/search/${encodeURIComponent(
        `${NOMINATIM_KEYWORDS[safeCat] || safeCat} near ${geo.shortName}`
      )}`,
      note,
      count: trimmed.length,
      places: trimmed
    };
  } catch (err) {
    return {
      ok: false,
      source: 'OpenStreetMap Live',
      message: `Live map lookup error: ${err.message}`,
      places: []
    };
  }
}

module.exports = { searchLocalServices, geocodeArea };
