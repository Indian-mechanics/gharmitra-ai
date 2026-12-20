const crypto = require('crypto');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self), payment=()',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-XSS-Protection': '0',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://*.supabase.co; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
};

function applySecurityHeaders(res) {
  for (const [key, val] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, val);
  }
}

// Per-IP sliding window rate limiter
const rateBuckets = new Map();

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function checkRateLimit(req, pathname) {
  const ip = getClientIp(req);
  let limit = 80;
  if (pathname === '/api/chat') limit = 20;
  else if (pathname.startsWith('/api/auth/')) limit = 10;
  else if (pathname === '/api/upload') limit = 10;
  else if (pathname.startsWith('/api/mcp/')) limit = 15;

  const bucketKey = `${ip}:${pathname.startsWith('/api/auth/') ? 'auth' : pathname}`;
  const now = Date.now();
  const windowMs = 60_000;
  const timestamps = (rateBuckets.get(bucketKey) || []).filter(t => now - t < windowMs);

  if (timestamps.length >= limit) {
    rateBuckets.set(bucketKey, timestamps);
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(bucketKey, timestamps);

  // Prevent unbounded memory growth
  if (rateBuckets.size > 5000) {
    for (const [k, list] of rateBuckets.entries()) {
      if (!list.length || now - list[list.length - 1] > windowMs) rateBuckets.delete(k);
    }
  }
  return true;
}

// Same-origin check for state-changing API calls (CSRF protection)
function isAllowedOrigin(req) {
  const method = req.method || 'GET';
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser curl/server calls
  try {
    const originHost = new URL(origin).host;
    const reqHost = req.headers['x-forwarded-host'] || req.headers.host || '';
    return originHost === reqHost;
  } catch {
    return false;
  }
}

// Constant-time admin API key check for private /api/mcp/* routes
function isAdminAuthorized(req) {
  const configuredKey = process.env.ADMIN_API_KEY || '';
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);

  if (!configuredKey) {
    // In production without an ADMIN_API_KEY, lock /api/mcp/* completely
    return !isProd;
  }
  const provided = String(req.headers['x-admin-key'] || '');
  const a = Buffer.from(configuredKey);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Verify uploaded image buffer matches real image magic bytes (prevents spoofed HTML/JS uploads)
function isValidImageBuffer(buffer, contentType) {
  const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowedMimes.includes(String(contentType || '').toLowerCase())) return false;
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isGif = buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  return isJpeg || isPng || isGif || isWebp;
}

function isSafePathSegment(seg) {
  return typeof seg === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(seg);
}

module.exports = {
  applySecurityHeaders,
  checkRateLimit,
  isAllowedOrigin,
  isAdminAuthorized,
  isValidImageBuffer,
  isSafePathSegment
};
