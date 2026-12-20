const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const os = require('os');
const STORE_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'gharmitra_requests.json')
  : path.join(__dirname, '..', 'data', 'requests.json');

function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
  return url && key ? { url, key } : null;
}

function supabaseHeaders(key) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json'
  };
}

function toEntry(row = {}) {
  return {
    id: row.id,
    title: row.title || 'Home Help Request',
    category: row.category || 'general',
    area: row.area || '',
    budget: row.budget || '',
    timing: row.timing || '',
    notes: row.notes || '',
    phone: row.phone || null,
    mapsUrl: row.maps_url ?? row.mapsUrl ?? null,
    kind: row.kind === 'place' ? 'place' : 'request',
    status: row.status || 'Saved',
    userName: row.user_name ?? row.userName ?? '',
    userPhone: row.user_phone ?? row.userPhone ?? '',
    broadcastMessage: row.broadcast_message ?? row.broadcastMessage ?? '',
    photoUrl: row.photo_url ?? row.photoUrl ?? null,
    lat: row.lat ?? null,
    lon: row.lon ?? null,
    userId: row.user_id ?? row.userId ?? null,
    createdAt: row.created_at ?? row.createdAt ?? new Date().toISOString()
  };
}

function ensureStore() {
  const dir = path.dirname(STORE_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(STORE_FILE)) fs.writeFileSync(STORE_FILE, '[]', 'utf8');
}

function readLocal() {
  try {
    ensureStore();
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocal(items) {
  ensureStore();
  fs.writeFileSync(STORE_FILE, JSON.stringify(items, null, 2), 'utf8');
}

async function saveRequirement(payload = {}) {
  const entry = toEntry({
    id: 'REQ-' + crypto.randomBytes(2).toString('hex').toUpperCase(),
    title: String(payload.title || 'Home Help Request').trim(),
    category: String(payload.category || 'general').trim(),
    area: String(payload.area || '').trim(),
    budget: String(payload.budget || '').trim(),
    timing: String(payload.timing || '').trim(),
    notes: String(payload.notes || '').trim(),
    phone: payload.phone ? String(payload.phone).trim() : null,
    maps_url: payload.mapsUrl ? String(payload.mapsUrl).trim() : null,
    kind: payload.kind === 'place' ? 'place' : 'request',
    status: 'Saved',
    user_name: String(payload.userName || '').trim(),
    user_phone: String(payload.userPhone || '').trim(),
    broadcast_message: String(payload.broadcastMessage || '').trim(),
    photo_url: payload.photoUrl || null,
    lat: typeof payload.lat === 'number' ? payload.lat : null,
    lon: typeof payload.lon === 'number' ? payload.lon : null,
    user_id: payload.userId || null,
    created_at: new Date().toISOString()
  });

  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const res = await fetch(`${sb.url}/rest/v1/service_requests`, {
        method: 'POST',
        headers: { ...supabaseHeaders(sb.key), Prefer: 'return=representation' },
        body: JSON.stringify({
          id: entry.id,
          title: entry.title,
          category: entry.category,
          area: entry.area,
          budget: entry.budget,
          timing: entry.timing,
          notes: entry.notes,
          phone: entry.phone,
          maps_url: entry.mapsUrl,
          kind: entry.kind,
          status: entry.status,
          user_name: entry.userName,
          user_phone: entry.userPhone,
          broadcast_message: entry.broadcastMessage,
          photo_url: entry.photoUrl,
          lat: entry.lat,
          lon: entry.lon,
          user_id: entry.userId,
          created_at: entry.createdAt
        })
      });
      if (res.ok) {
        const rows = await res.json();
        return Array.isArray(rows) && rows[0] ? toEntry(rows[0]) : entry;
      }
      console.error('Supabase insert error:', res.status, await res.text());
    } catch (err) {
      console.error('Supabase insert failed, using local fallback:', err.message);
    }
  }

  const items = readLocal();
  items.unshift(entry);
  writeLocal(items);
  return entry;
}

async function listRequirements() {
  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const res = await fetch(`${sb.url}/rest/v1/service_requests?select=*&order=created_at.desc&limit=100`, {
        headers: supabaseHeaders(sb.key)
      });
      if (res.ok) {
        const rows = await res.json();
        return Array.isArray(rows) ? rows.map(toEntry) : [];
      }
      console.error('Supabase list error:', res.status, await res.text());
    } catch (err) {
      console.error('Supabase list failed, using local fallback:', err.message);
    }
  }
  return readLocal();
}

async function removeRequirement(id) {
  const sb = getSupabaseConfig();
  if (sb) {
    try {
      const res = await fetch(`${sb.url}/rest/v1/service_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { ...supabaseHeaders(sb.key), Prefer: 'return=representation' }
      });
      if (res.ok) {
        const deleted = await res.json();
        if (!Array.isArray(deleted) || deleted.length === 0) return null;
        return await listRequirements();
      }
      console.error('Supabase delete error:', res.status, await res.text());
    } catch (err) {
      console.error('Supabase delete failed, using local fallback:', err.message);
    }
  }

  const items = readLocal();
  const next = items.filter(i => i.id !== id);
  if (next.length === items.length) return null;
  writeLocal(next);
  return next;
}

function isSupabaseConfigured() {
  return Boolean(getSupabaseConfig());
}

module.exports = { saveRequirement, listRequirements, removeRequirement, isSupabaseConfigured };
