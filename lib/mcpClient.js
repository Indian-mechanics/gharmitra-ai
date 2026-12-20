const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const os = require('os');
const CONFIG_FILE = process.env.VERCEL
  ? path.join(os.tmpdir(), 'gharmitra_mcp_servers.json')
  : path.join(__dirname, '..', 'data', 'mcp_servers.json');
const PROTOCOL_VERSION = '2024-11-05';

// In-memory cache of discovered tools and routing table
const toolCache = new Map(); // serverId -> Array<rawMcpTool>
const routeMap = new Map();  // openAiToolName -> { serverId, toolName }
const sessionMap = new Map(); // serverId -> mcp-session-id

function ensureStore() {
  try {
    const dir = path.dirname(CONFIG_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(CONFIG_FILE)) fs.writeFileSync(CONFIG_FILE, '[]', 'utf8');
  } catch {
    // Ignore read-only filesystem errors on serverless
  }
}

function readServers() {
  try {
    ensureStore();
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeServers(servers) {
  ensureStore();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(servers, null, 2), 'utf8');
}

function maskUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    const maskedPath = u.pathname.length > 18
      ? u.pathname.slice(0, 14) + '•••' + u.pathname.slice(-4)
      : u.pathname;
    const maskedSearch = u.search ? '?•••' : '';
    return `${u.origin}${maskedPath}${maskedSearch}`;
  } catch {
    return 'invalid-url';
  }
}

function toPublicServer(s) {
  const tools = toolCache.get(s.id) || s.cachedTools || [];
  return {
    id: s.id,
    name: s.name,
    preset: s.preset || 'custom',
    urlMasked: maskUrl(s.url),
    hasToken: Boolean(s.bearerToken),
    enabled: s.enabled !== false,
    lastStatus: s.lastStatus || 'idle',
    lastError: s.lastError || null,
    toolsCount: tools.length,
    toolNames: tools.slice(0, 12).map(t => t.name),
    updatedAt: s.updatedAt || null
  };
}

function sanitizeToolPart(str) {
  return String(str || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function buildOpenAiName(serverId, toolName) {
  const raw = `mcp_${sanitizeToolPart(serverId)}_${sanitizeToolPart(toolName)}`;
  if (raw.length <= 64) return raw;
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 6);
  return `${raw.slice(0, 57)}_${hash}`;
}

function rebuildRouteMap() {
  routeMap.clear();
  for (const s of readServers()) {
    if (s.enabled === false) continue;
    const tools = toolCache.get(s.id) || s.cachedTools || [];
    for (const tool of tools) {
      const fnName = buildOpenAiName(s.id, tool.name);
      routeMap.set(fnName, { serverId: s.id, toolName: tool.name, serverName: s.name });
    }
  }
}

async function parseMcpResponse(res) {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();

  if (contentType.includes('text/event-stream') || text.startsWith('event:') || text.includes('\ndata:')) {
    const dataLines = text
      .split(/\r?\n/)
      .filter(l => l.startsWith('data:'))
      .map(l => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]);
      } catch {
        // continue searching previous event
      }
    }
    throw new Error('Could not parse SSE response from MCP server.');
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Unexpected non-JSON response (${res.status}): ${text.slice(0, 140)}`);
  }
}

async function mcpRpc(server, method, params = {}, isNotification = false) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream'
  };
  if (server.bearerToken) {
    headers.Authorization = `Bearer ${server.bearerToken}`;
  }
  const existingSession = sessionMap.get(server.id);
  if (existingSession) {
    headers['mcp-session-id'] = existingSession;
  }

  const body = {
    jsonrpc: '2.0',
    method,
    params
  };
  if (!isNotification) {
    body.id = Date.now() + Math.floor(Math.random() * 1000);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let res;
  try {
    res = await fetch(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }

  const newSession = res.headers.get('mcp-session-id');
  if (newSession) sessionMap.set(server.id, newSession);

  if (isNotification) return null;

  if (res.status === 401 || res.status === 403) {
    throw new Error(`Authentication required (${res.status}). Check your bearer token or OAuth authorization.`);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }

  const json = await parseMcpResponse(res);
  if (json?.error) {
    throw new Error(json.error.message || JSON.stringify(json.error));
  }
  return json?.result;
}

async function syncServer(serverId) {
  const servers = readServers();
  const idx = servers.findIndex(s => s.id === serverId);
  if (idx === -1) throw new Error('MCP server not found.');
  const server = servers[idx];

  try {
    sessionMap.delete(server.id);
    await mcpRpc(server, 'initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'gharmitra-ai', version: '2.0.0' }
    });
    await mcpRpc(server, 'notifications/initialized', {}, true).catch(() => {});

    const listRes = await mcpRpc(server, 'tools/list', {});
    const tools = Array.isArray(listRes?.tools) ? listRes.tools : [];

    toolCache.set(server.id, tools);
    servers[idx] = {
      ...server,
      lastStatus: 'connected',
      lastError: null,
      cachedTools: tools.map(t => ({
        name: t.name,
        description: t.description || '',
        inputSchema: t.inputSchema || { type: 'object', properties: {} }
      })),
      updatedAt: new Date().toISOString()
    };
    writeServers(servers);
    rebuildRouteMap();
    return toPublicServer(servers[idx]);
  } catch (err) {
    servers[idx] = {
      ...server,
      lastStatus: err.message.includes('Authentication required') ? 'auth_required' : 'error',
      lastError: err.message,
      updatedAt: new Date().toISOString()
    };
    writeServers(servers);
    rebuildRouteMap();
    return toPublicServer(servers[idx]);
  }
}

async function upsertServer({ id, name, url, bearerToken, preset = 'custom' }) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    throw new Error('Please provide a valid http(s) MCP server URL.');
  }

  const servers = readServers();
  const targetId = id
    ? sanitizeToolPart(id).toLowerCase()
    : `${sanitizeToolPart(preset || 'mcp').toLowerCase()}-${crypto.randomBytes(2).toString('hex')}`;

  const existingIdx = servers.findIndex(s => s.id === targetId || (preset !== 'custom' && s.preset === preset));
  const record = {
    id: existingIdx !== -1 ? servers[existingIdx].id : targetId,
    name: String(name || (preset === 'ottokit' ? 'OttoKit' : preset === 'uplika' ? 'Uplika' : 'Custom MCP')).trim(),
    preset,
    url: cleanUrl,
    bearerToken: bearerToken ? String(bearerToken).trim() : (existingIdx !== -1 ? servers[existingIdx].bearerToken : ''),
    enabled: true,
    lastStatus: 'connecting',
    lastError: null,
    cachedTools: [],
    updatedAt: new Date().toISOString()
  };

  if (existingIdx !== -1) servers[existingIdx] = record;
  else servers.push(record);
  writeServers(servers);

  return await syncServer(record.id);
}

function listServers() {
  return readServers().map(toPublicServer);
}

function toggleServer(serverId, enabled) {
  const servers = readServers();
  const idx = servers.findIndex(s => s.id === serverId);
  if (idx === -1) return null;
  servers[idx].enabled = typeof enabled === 'boolean' ? enabled : servers[idx].enabled === false;
  servers[idx].updatedAt = new Date().toISOString();
  writeServers(servers);
  rebuildRouteMap();
  return toPublicServer(servers[idx]);
}

function removeServer(serverId) {
  const servers = readServers();
  const next = servers.filter(s => s.id !== serverId);
  if (next.length === servers.length) return false;
  toolCache.delete(serverId);
  sessionMap.delete(serverId);
  writeServers(next);
  rebuildRouteMap();
  return true;
}

function getOpenAiTools() {
  rebuildRouteMap();
  const out = [];
  for (const s of readServers()) {
    if (s.enabled === false) continue;
    const tools = toolCache.get(s.id) || s.cachedTools || [];
    for (const tool of tools) {
      out.push({
        type: 'function',
        function: {
          name: buildOpenAiName(s.id, tool.name),
          description: `[${s.name} MCP] ${tool.description || tool.name}`.slice(0, 500),
          parameters: tool.inputSchema && typeof tool.inputSchema === 'object'
            ? tool.inputSchema
            : { type: 'object', properties: {} }
        }
      });
    }
  }
  return out.slice(0, 32); // Keep tool list focused for NIM context window
}

function isMcpToolName(name) {
  return routeMap.has(name);
}

function getMcpToolLabel(name) {
  const route = routeMap.get(name);
  if (!route) return name;
  return `${route.serverName} → ${route.toolName}`;
}

async function callMcpTool(openAiToolName, args = {}) {
  const route = routeMap.get(openAiToolName);
  if (!route) return { ok: false, error: `MCP tool route not found: ${openAiToolName}` };

  const server = readServers().find(s => s.id === route.serverId);
  if (!server) return { ok: false, error: 'MCP server configuration removed.' };

  try {
    const result = await mcpRpc(server, 'tools/call', {
      name: route.toolName,
      arguments: args
    });
    return {
      ok: true,
      server: server.name,
      tool: route.toolName,
      result
    };
  } catch (err) {
    return {
      ok: false,
      server: server.name,
      tool: route.toolName,
      error: err.message
    };
  }
}

function getStats() {
  const servers = readServers();
  const connected = servers.filter(s => s.enabled !== false && s.lastStatus === 'connected').length;
  const toolsCount = getOpenAiTools().length;
  return { serverCount: servers.length, connectedCount: connected, toolsCount };
}

// Initialize route map on boot from persisted cache
rebuildRouteMap();

module.exports = {
  listServers,
  upsertServer,
  syncServer,
  toggleServer,
  removeServer,
  getOpenAiTools,
  isMcpToolName,
  getMcpToolLabel,
  callMcpTool,
  getStats
};
