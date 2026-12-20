const crypto = require('crypto');
const { geocodeArea } = require('./liveSearch');
const { isValidImageBuffer } = require('./security');

function getConfig() {
  const url = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
  return url && key ? { url, key } : null;
}

function headers(key, bearerToken = '', extra = {}) {
  return {
    apikey: key,
    Authorization: `Bearer ${bearerToken || key}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

async function restRequest(pathname, options = {}) {
  const cfg = getConfig();
  if (!cfg) throw new Error('Supabase is not configured.');
  const res = await fetch(`${cfg.url}${pathname}`, {
    ...options,
    headers: {
      ...headers(cfg.key, options.bearerToken || ''),
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.msg || json?.message || json?.error_description || json?.error || `HTTP ${res.status}`;
    const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    err.status = res.status;
    throw err;
  }
  return json;
}

// ---------- 1. Real Helper Directory + Geo-Radius Search ----------
async function registerProvider(payload = {}, userId = null) {
  const name = String(payload.name || '').trim();
  const category = String(payload.category || '').trim().toLowerCase();
  const phone = String(payload.phone || '').trim();
  const area = String(payload.area || '').trim();
  if (!name || !category || !phone || !area) {
    throw new Error('Name, category, phone, and area are required.');
  }

  let lat = typeof payload.lat === 'number' ? payload.lat : null;
  let lon = typeof payload.lon === 'number' ? payload.lon : null;
  let resolvedCity = String(payload.city || '').trim();

  if (lat == null || lon == null) {
    try {
      const geo = await geocodeArea(resolvedCity ? `${area}, ${resolvedCity}` : area);
      if (geo) {
        lat = geo.lat;
        lon = geo.lon;
        if (!resolvedCity) resolvedCity = geo.shortName;
      }
    } catch {
      // Geocoding is optional; provider still saves
    }
  }

  const rows = await restRequest('/rest/v1/providers', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      user_id: userId || null,
      name,
      category,
      phone,
      area,
      city: resolvedCity,
      rate_label: String(payload.rateLabel || '').trim(),
      availability: String(payload.availability || '').trim(),
      languages: String(payload.languages || '').trim(),
      bio: String(payload.bio || '').trim(),
      lat,
      lon,
      is_active: true
    })
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function listProviders({ category = 'all', q = '' } = {}) {
  let path = '/rest/v1/providers?select=*&is_active=eq.true&order=created_at.desc&limit=100';
  if (category && category !== 'all') {
    path += `&category=eq.${encodeURIComponent(category.toLowerCase())}`;
  }
  const rows = await restRequest(path);
  if (!q) return rows || [];
  const kw = q.toLowerCase();
  return (rows || []).filter(p =>
    (p.name || '').toLowerCase().includes(kw) ||
    (p.area || '').toLowerCase().includes(kw) ||
    (p.city || '').toLowerCase().includes(kw) ||
    (p.bio || '').toLowerCase().includes(kw)
  );
}

async function deleteProvider(id) {
  await restRequest(`/rest/v1/providers?id=eq.${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });
  return true;
}

async function findNearbyProviders({ lat, lon, radiusKm = 10, category = 'all' }) {
  if (typeof lat !== 'number' || typeof lon !== 'number') return [];
  return await restRequest('/rest/v1/rpc/find_nearby_providers', {
    method: 'POST',
    body: JSON.stringify({
      target_lat: lat,
      target_lon: lon,
      radius_km: Number(radiusKm) || 10,
      cat: category && category !== 'all' ? category : null
    })
  });
}

// ---------- 2. Request Status & Provider Quotes ----------
async function updateRequestStatus(requestId, status) {
  const allowed = ['Saved', 'Sent', 'Accepted', 'Done'];
  const safeStatus = allowed.includes(status) ? status : 'Saved';
  const rows = await restRequest(`/rest/v1/service_requests?id=eq.${encodeURIComponent(requestId)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ status: safeStatus })
  });
  return Array.isArray(rows) ? rows[0] : null;
}

async function addProviderResponse(payload = {}) {
  const requestId = String(payload.requestId || '').trim();
  const providerName = String(payload.providerName || '').trim();
  if (!requestId || !providerName) throw new Error('requestId and providerName are required.');

  const rows = await restRequest('/rest/v1/provider_responses', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      request_id: requestId,
      provider_id: payload.providerId || null,
      provider_name: providerName,
      provider_phone: payload.providerPhone ? String(payload.providerPhone).trim() : null,
      quote_amount: String(payload.quoteAmount || '').trim(),
      message: String(payload.message || '').trim(),
      status: String(payload.status || 'Pending').trim()
    })
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function listProviderResponses(requestId) {
  const filter = requestId ? `&request_id=eq.${encodeURIComponent(requestId)}` : '';
  return (await restRequest(`/rest/v1/provider_responses?select=*&order=created_at.desc${filter}&limit=50`)) || [];
}

// ---------- 3. Supabase Auth (Email + Password) ----------
async function authSignUp(email, password) {
  return await restRequest('/auth/v1/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
}

async function authSignIn(email, password) {
  return await restRequest('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
}

async function authGetUser(accessToken) {
  if (!accessToken) return null;
  return await restRequest('/auth/v1/user', {
    method: 'GET',
    bearerToken: accessToken
  });
}

// ---------- 4. Persistent Chat History ----------
async function createConversation({ title = 'New Chat', userId = null } = {}) {
  const rows = await restRequest('/rest/v1/conversations', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      title: String(title || 'New Chat').slice(0, 80),
      user_id: userId || null
    })
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function listConversations(limit = 20) {
  return (await restRequest(`/rest/v1/conversations?select=*&order=updated_at.desc&limit=${limit}`)) || [];
}

async function touchConversation(conversationId, title = null) {
  const patch = { updated_at: new Date().toISOString() };
  if (title) patch.title = String(title).slice(0, 60);
  await restRequest(`/rest/v1/conversations?id=eq.${encodeURIComponent(conversationId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  }).catch(() => {});
}

async function getConversationMessages(conversationId) {
  if (!conversationId) return [];
  return (await restRequest(
    `/rest/v1/chat_messages?select=*&conversation_id=eq.${encodeURIComponent(conversationId)}&order=created_at.asc&limit=100`
  )) || [];
}

async function saveChatMessage({ conversationId, role, content, photoUrl = null, meta = {} }) {
  if (!conversationId || !content) return null;
  const rows = await restRequest('/rest/v1/chat_messages', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      conversation_id: conversationId,
      role: role === 'assistant' ? 'assistant' : 'user',
      content: String(content),
      photo_url: photoUrl || null,
      meta: meta || {}
    })
  });
  return Array.isArray(rows) ? rows[0] : rows;
}

async function deleteConversation(conversationId) {
  await restRequest(`/rest/v1/conversations?id=eq.${encodeURIComponent(conversationId)}`, {
    method: 'DELETE'
  });
  return true;
}

// ---------- 5. Supabase Storage Photo Upload ----------
async function uploadIssuePhoto({ base64Data, filename = 'photo.jpg', contentType = 'image/jpeg' }) {
  const cfg = getConfig();
  if (!cfg) throw new Error('Supabase Storage is not configured.');

  const cleaned = String(base64Data || '').replace(/^data:[^;]+;base64,/, '');
  if (!cleaned) throw new Error('No image data received.');
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error('Image must be smaller than 5 MB.');
  }
  if (!isValidImageBuffer(buffer, contentType)) {
    throw new Error('Only valid JPEG, PNG, WebP, or GIF images are allowed.');
  }

  const safeExt = (filename.split('.').pop() || 'jpg').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
  const objectPath = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${safeExt}`;

  const res = await fetch(`${cfg.url}/storage/v1/object/issue-photos/${objectPath}`, {
    method: 'POST',
    headers: {
      apikey: cfg.key,
      Authorization: `Bearer ${cfg.key}`,
      'Content-Type': contentType || 'image/jpeg',
      'x-upsert': 'true'
    },
    body: buffer
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Storage upload failed (${res.status}): ${errText.slice(0, 160)}`);
  }

  return {
    path: objectPath,
    publicUrl: `${cfg.url}/storage/v1/object/public/issue-photos/${objectPath}`
  };
}

// ---------- 6. Supabase Edge Function Dispatch ----------
async function invokeDispatchEdge(payload) {
  const cfg = getConfig();
  if (!cfg) return { ok: false, reason: 'Supabase not configured' };
  try {
    const res = await fetch(`${cfg.url}/functions/v1/dispatch-webhook`, {
      method: 'POST',
      headers: headers(cfg.key),
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, ...data };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

module.exports = {
  registerProvider,
  listProviders,
  deleteProvider,
  findNearbyProviders,
  updateRequestStatus,
  addProviderResponse,
  listProviderResponses,
  authSignUp,
  authSignIn,
  authGetUser,
  createConversation,
  listConversations,
  touchConversation,
  getConversationMessages,
  saveChatMessage,
  deleteConversation,
  uploadIssuePhoto,
  invokeDispatchEdge
};
