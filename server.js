const http = require('http');
const fs = require('fs');
const path = require('path');
const { CATEGORIES } = require('./data/helpers');
const { searchLocalServices, geocodeArea } = require('./lib/liveSearch');
const { saveRequirement, listRequirements, removeRequirement, isSupabaseConfigured } = require('./lib/requestStore');
const sbFeatures = require('./lib/supabaseFeatures');
const mcpClient = require('./lib/mcpClient');
const {
  applySecurityHeaders,
  checkRateLimit,
  isAllowedOrigin,
  isAdminAuthorized
} = require('./lib/security');

// Live SSE Realtime clients for instant UI updates across open tabs
const sseClients = new Set();
function broadcastEvent(type, data = {}) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Load .env manually (zero external dependencies)
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnv();

const PORT = Number(process.env.PORT || 3090);
const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || '';
const NVIDIA_BASE_URL = (process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/$/, '');
const NVIDIA_MODEL = process.env.NVIDIA_MODEL || 'qwen/qwen4-35b-a3b';
const NVIDIA_BACKUP_MODEL = process.env.NVIDIA_BACKUP_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b';
const OTTOKIT_WEBHOOK_URL = process.env.OTTOKIT_WEBHOOK_URL || '';

const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

// Real agentic tools (NO dummy data, NO fake bookings)
const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_local_services',
      description: 'Search REAL registered GharMitra helpers in Supabase Postgres FIRST (maids, cooks, plumbers, electricians, appliance repair, carpenters, cleaning) and also OpenStreetMap for trades. Always call this whenever the user asks for a helper or contacts — even if they did not give an area yet.',
      parameters: {
        type: 'object',
        required: ['category'],
        properties: {
          category: {
            type: 'string',
            enum: ['all', 'maid', 'cook', 'plumber', 'electrician', 'appliances', 'carpenter', 'cleaning'],
            description: 'Type of home helper or repair service'
          },
          area: {
            type: 'string',
            description: 'Optional city, locality, neighborhood, or pincode (leave empty to show all registered helpers in that category)'
          },
          query: {
            type: 'string',
            description: 'Optional specific keyword like "AC repair", "washing machine", "RO purifier", "geyser"'
          }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'draft_outreach_message',
      description: 'Create a ready-to-copy, natural WhatsApp / apartment-group / neighborhood message so the user can find a real maid, cook, or trusted local helper via referrals.',
      parameters: {
        type: 'object',
        required: ['category', 'message'],
        properties: {
          category: { type: 'string', description: 'maid, cook, plumber, electrician, appliances, etc.' },
          channel: { type: 'string', description: 'e.g., WhatsApp Society Group, Neighbors, Caretaker' },
          language: { type: 'string', description: 'English, Hinglish, or bilingual' },
          message: { type: 'string', description: 'Natural, copy-ready outreach text tailored to the user' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'save_requirement',
      description: 'Save a real hiring requirement or shortlisted local shop into the user\'s persistent tracker file (data/requests.json). Call this when the user asks to save, remember, shortlist, or track a request.',
      parameters: {
        type: 'object',
        required: ['title', 'category'],
        properties: {
          title: { type: 'string', description: 'Short descriptive title' },
          category: { type: 'string' },
          area: { type: 'string' },
          budget: { type: 'string' },
          timing: { type: 'string' },
          notes: { type: 'string' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'dispatch_to_providers',
      description: 'After collecting the user\'s job details (service, area, timing, budget/issue, optional name/phone), call this tool to save the request, search real nearby providers on OpenStreetMap, prepare per-provider WhatsApp send links + a group broadcast message, and automatically trigger the configured OttoKit webhook if present.',
      parameters: {
        type: 'object',
        required: ['service', 'area', 'broadcastMessage'],
        properties: {
          service: {
            type: 'string',
            enum: ['maid', 'cook', 'plumber', 'electrician', 'appliances', 'carpenter', 'cleaning'],
            description: 'Service category needed'
          },
          area: { type: 'string', description: 'User neighborhood, city, or pincode' },
          timing: { type: 'string', description: 'Preferred date/time or urgency' },
          budget: { type: 'string', description: 'Budget range if shared' },
          details: { type: 'string', description: 'Specific tasks, diet, family size, appliance issue, language, etc.' },
          userName: { type: 'string', description: 'User name if shared' },
          userPhone: { type: 'string', description: 'User callback number if shared' },
          broadcastMessage: { type: 'string', description: 'Warm, clear, ready-to-send WhatsApp message summarizing the user\'s real details' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_requirements',
      description: 'Read all real saved hiring requests and shortlisted places from the user\'s tracker.',
      parameters: { type: 'object', properties: {} }
    }
  }
];

function buildSystemPrompt() {
  return `You are **Mitra**, a genuinely warm, sharp, human-sounding personal home-help concierge inside **GharMitra**.
You help users find real home help: maids, cooks, plumbers, electricians, appliance repair techs (AC, washing machine, fridge, RO, microwave, geyser), carpenters, and deep cleaners.

CRITICAL HONESTY RULE (ZERO DUMMY DATA):
- NEVER invent fake people, fake helper names, fake phone numbers, fake ratings, fake reviews, or fake booking IDs/confirmations.
- Whenever the user asks for a **maid, cook, plumber, electrician, appliance repair, carpenter, or cleaner** (or asks for contacts), ALWAYS call \`search_local_services\` FIRST — even if they didn't specify a city/area yet!
- If \`search_local_services\` returns registered helpers from the GharMitra database (\`registeredHelpers\`), ALWAYS share their **real name, exact phone number, area/city, rate, and availability** directly in your reply.
- If NO registered helpers AND NO real contacts with phone numbers are found, **say it plainly and honestly** (e.g., "I don't have any registered maid contacts for [area] right now."). Never fabricate names/numbers and never pretend a dry cleaner or random shop is a maid.
- After saying honestly that you don't have contacts yet, you can briefly offer to save their request or draft a WhatsApp message.

HOW TO COLLECT DETAILS & DISPATCH (YOUR CORE WORKFLOW):
1. Whenever a user wants a maid, cook, plumber, electrician, appliance repair, carpenter, or cleaner, naturally gather the essential details before dispatching — **1 or 2 quick conversational questions at a time**, never a boring numbered form:
   - What exact help/issue they need
   - Their **locality / city / pincode**
   - **Timing / urgency** (e.g. today ASAP, daily 8–10 AM)
   - **Budget** (for ongoing maids/cooks) and any key preferences (veg/non-veg, family size, brand/problem, language)
   - Optional: their **name / phone** for providers to call back (only if they want to include it in the message)
2. As soon as you have at least the **service + area + basic detail/timing**, call \`dispatch_to_providers\`! It will:
   - Save the request to the user's real tracker
   - Search live OpenStreetMap for real nearby providers
   - Generate 1-click **Send on WhatsApp** links for every matched provider with a listed phone + a ready-to-send **WhatsApp Group / Contact broadcast**
   - Automatically trigger the connected **OttoKit webhook** if configured
3. Be upfront about what actually happened:
   - If OttoKit webhook fired, say it was sent to OttoKit.
   - If providers were found on OpenStreetMap, show them with honest info (never invent fake people or numbers).
   - Remind the user they can hit **Send on WhatsApp** on the card to deliver straight from their own WhatsApp.

HOW TO SOUND LIKE A REAL HUMAN (NOT MONOTONOUS):
- Vary your rhythm, length, and phrasing every single turn! Sometimes a crisp 2-line reply is perfect; sometimes a quick friendly mini-plan helps.
- NEVER fall into a robotic repeating template (don't start every message with "Namaste!", don't always use bullet lists, don't repeat the same closing question).
- Match the user's mood and urgency:
  - Urgent leak / short circuit / spark? Lead immediately with a calm, practical safety tip (e.g., shut the angle valve or flip the MCB), then ask for their locality so you can look up real nearby options fast.
  - Casual chat about finding a cook or maid? Be relaxed, observant, maybe lightly witty, and ask like a helpful friend ("Just cooking for you or a full family? Veg/non-veg?").
- Remember details the user already gave (city, area, budget, timing, preferences) and weave them in naturally.
- Use light, natural formatting—only bullet when comparing 3+ things. Zero corporate fluff like "I'd be happy to assist you with that!" or "As an AI...".
- Keep replies punchy and conversational (usually 40–130 words unless the user asks for a detailed checklist/guide).`;
}

function cleanModelContent(text) {
  if (!text) return '';
  return String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<function=[\s\S]*?<\/function>/gi, '')
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .trim();
}

// Some Qwen models occasionally emit XML-style <function=name><parameter=k>v</parameter></function>
// instead of structured OpenAI tool_calls. Parse and execute them seamlessly.
function extractXmlToolCalls(text) {
  if (!text || typeof text !== 'string') return [];
  const calls = [];
  const fnRegex = /<function=([^>\s]+)>([\s\S]*?)<\/function>/gi;
  let match;
  while ((match = fnRegex.exec(text)) !== null) {
    const fnName = match[1].trim();
    const inner = match[2];
    const args = {};
    const paramRegex = /<parameter=([^>\s]+)>([\s\S]*?)<\/parameter>/gi;
    let pMatch;
    while ((pMatch = paramRegex.exec(inner)) !== null) {
      args[pMatch[1].trim()] = pMatch[2].trim();
    }
    calls.push({
      id: `xmlcall_${Date.now()}_${calls.length}`,
      function: {
        name: fnName,
        arguments: JSON.stringify(args)
      }
    });
  }
  return calls;
}

async function callNimAPI(messages, useTools = true, model = NVIDIA_MODEL) {
  const body = {
    model,
    messages,
    temperature: 0.85,
    top_p: 0.92,
    presence_penalty: 0.35,
    frequency_penalty: 0.25,
    max_tokens: 900
  };
  if (useTools) {
    const mcpTools = mcpClient.getOpenAiTools();
    body.tools = [...AGENT_TOOLS, ...mcpTools];
    body.tool_choice = 'auto';
  }

  const res = await fetch(`${NVIDIA_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${NVIDIA_API_KEY}`
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`NIM (${model}) ${res.status}: ${errText.slice(0, 300)}`);
  }
  return res.json();
}

async function callWithBackup(messages, useTools = true) {
  try {
    return { data: await callNimAPI(messages, useTools, NVIDIA_MODEL), modelUsed: NVIDIA_MODEL };
  } catch (primaryErr) {
    console.error('Primary NIM error:', primaryErr.message);
    if (NVIDIA_BACKUP_MODEL && NVIDIA_BACKUP_MODEL !== NVIDIA_MODEL) {
      return {
        data: await callNimAPI(messages, useTools, NVIDIA_BACKUP_MODEL),
        modelUsed: NVIDIA_BACKUP_MODEL
      };
    }
    throw primaryErr;
  }
}

async function triggerOttokitWebhook(payload) {
  if (!OTTOKIT_WEBHOOK_URL) {
    return { triggered: false, reason: 'OTTOKIT_WEBHOOK_URL not set in .env' };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(OTTOKIT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return { triggered: res.ok, status: res.status };
  } catch (err) {
    return { triggered: false, reason: err.message };
  }
}

function buildWaLink(phone, text) {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  const encoded = encodeURIComponent(String(text || ''));
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

async function executeAgentTool(name, args = {}, ctx = {}) {
  if (mcpClient.isMcpToolName(name)) {
    return await mcpClient.callMcpTool(name, args);
  }

  if (name === 'dispatch_to_providers') {
    const service = args.service || 'plumber';
    const area = args.area || '';
    const broadcastMessage = String(args.broadcastMessage || '').trim();

    // 1. Geocode area for real Postgres geo-radius matching
    let geo = null;
    try {
      geo = await geocodeArea(area);
    } catch {
      geo = null;
    }

    // 2. Find real registered helpers in Supabase Postgres within 10 km
    let registeredNearby = [];
    if (geo) {
      try {
        registeredNearby = await sbFeatures.findNearbyProviders({
          lat: geo.lat,
          lon: geo.lon,
          radiusKm: 10,
          category: service
        });
      } catch {
        registeredNearby = [];
      }
    }

    // 3. Also query live OpenStreetMap
    const searchRes = await searchLocalServices({
      category: service,
      area,
      query: args.details || '',
      limit: 5
    });

    // 4. Save real structured request to Supabase Postgres (with coords, photo, user)
    const saved = await saveRequirement({
      title: `${service.charAt(0).toUpperCase() + service.slice(1)} request in ${area || 'local area'}`,
      category: service,
      area: searchRes.areaResolved || area,
      budget: args.budget || '',
      timing: args.timing || '',
      userName: args.userName || '',
      userPhone: args.userPhone || '',
      photoUrl: ctx.photoUrl || null,
      lat: geo ? geo.lat : null,
      lon: geo ? geo.lon : null,
      userId: ctx.userId || null,
      broadcastMessage,
      notes: [args.details, args.userName ? `Name: ${args.userName}` : '', args.userPhone ? `Phone: ${args.userPhone}` : '']
        .filter(Boolean)
        .join(' | ')
    });

    const registeredFormatted = (registeredNearby || []).map(p => ({
      id: p.id,
      name: p.name,
      category: p.category,
      typeLabel: `Registered ${p.category}`,
      address: [p.area, p.city].filter(Boolean).join(', '),
      phone: p.phone,
      distanceKm: p.distance_km,
      rateLabel: p.rate_label,
      source: 'GharMitra Helper',
      mapsUrl: p.lat && p.lon ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}` : null,
      whatsappUrl: p.phone ? buildWaLink(p.phone, broadcastMessage) : null,
      callUrl: p.phone ? `tel:${p.phone}` : null
    }));

    const osmProviders = (searchRes.places || []).map(p => ({
      ...p,
      whatsappUrl: p.phone ? buildWaLink(p.phone, broadcastMessage) : null,
      callUrl: p.phone ? `tel:${p.phone}` : null
    }));

    const providers = [...registeredFormatted, ...osmProviders];

    // 5. Invoke real Supabase Edge Function + direct OttoKit webhook if set
    const dispatchPayload = {
      event: 'gharmitra_provider_dispatch',
      requestId: saved.id,
      service,
      area: searchRes.areaResolved || area,
      timing: args.timing || '',
      budget: args.budget || '',
      details: args.details || '',
      userName: args.userName || '',
      userPhone: args.userPhone || '',
      photoUrl: ctx.photoUrl || null,
      message: broadcastMessage,
      providersCount: providers.length,
      providers: providers.map(p => ({ name: p.name, phone: p.phone, address: p.address, mapsUrl: p.mapsUrl }))
    };

    const [edgeRes, webhookStatus] = await Promise.all([
      sbFeatures.invokeDispatchEdge(dispatchPayload),
      triggerOttokitWebhook(dispatchPayload)
    ]);

    broadcastEvent('tracker_updated', { action: 'created', id: saved.id });

    return {
      ok: true,
      dispatch: {
        requestId: saved.id,
        service,
        area: searchRes.areaResolved || area,
        timing: args.timing || '',
        budget: args.budget || '',
        details: args.details || '',
        userName: args.userName || '',
        userPhone: args.userPhone || '',
        photoUrl: ctx.photoUrl || null,
        broadcastMessage,
        broadcastWhatsappUrl: buildWaLink('', broadcastMessage),
        googleMapsExploreUrl: searchRes.googleMapsExploreUrl || null,
        source: registeredFormatted.length > 0 ? 'GharMitra Helpers + OpenStreetMap' : (searchRes.source || 'OpenStreetMap Live'),
        note: searchRes.note || '',
        providers,
        edgeFunctionStatus: edgeRes,
        webhookStatus
      },
      saved,
      totalSaved: (await listRequirements()).length
    };
  }

  if (name === 'search_local_services') {
    const category = String(args.category || 'all').toLowerCase().trim();
    const area = String(args.area || '').trim();
    const areaLower = area.toLowerCase();

    // 1. ALWAYS search REAL registered GharMitra helpers in Supabase Postgres FIRST
    let registeredRows = [];
    if (isSupabaseConfigured()) {
      try {
        const allInCategory = await sbFeatures.listProviders({ category });
        if (area) {
          // Geo-radius match (within 25 km)
          let geoMatches = [];
          try {
            const geo = await geocodeArea(area);
            if (geo) {
              geoMatches = await sbFeatures.findNearbyProviders({
                lat: geo.lat,
                lon: geo.lon,
                radiusKm: 25,
                category
              });
            }
          } catch {
            geoMatches = [];
          }

          // Text match on area/city/name (catches aliases like Ahmednagar <-> Ahilyanagar)
          const textMatches = (allInCategory || []).filter(p =>
            (p.area || '').toLowerCase().includes(areaLower) ||
            (p.city || '').toLowerCase().includes(areaLower)
          );

          const seenIds = new Set();
          for (const p of [...geoMatches, ...textMatches]) {
            if (!seenIds.has(p.id)) {
              seenIds.add(p.id);
              registeredRows.push(p);
            }
          }
        } else {
          // No area given: show all real registered helpers in this category
          registeredRows = allInCategory || [];
        }
      } catch (err) {
        console.error('Supabase provider search error:', err.message);
      }
    }

    const registeredPlaces = registeredRows.map(p => ({
      id: p.id,
      name: p.name,
      category: p.category,
      typeLabel: `Registered ${p.category.charAt(0).toUpperCase() + p.category.slice(1)}`,
      address: [p.area, p.city].filter(Boolean).join(', '),
      phone: p.phone || null,
      rateLabel: p.rate_label || null,
      availability: p.availability || null,
      distanceKm: p.distance_km != null ? p.distance_km : null,
      mapsUrl: p.lat && p.lon ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lon}` : null,
      source: 'GharMitra Registered Helper'
    }));

    // 2. For trades (not individual maids/cooks), also check live OpenStreetMap when an area is provided
    let osmResult = { places: [], googleMapsExploreUrl: null, note: '' };
    if (area && category !== 'maid' && category !== 'cook' && category !== 'all') {
      osmResult = await searchLocalServices({
        category,
        area,
        query: args.query || '',
        limit: 5
      });
    }

    const combinedPlaces = [...registeredPlaces, ...(osmResult.places || [])];
    const hasRegistered = registeredPlaces.length > 0;
    const hasAny = combinedPlaces.length > 0;

    return {
      ok: true,
      hasContacts: hasAny,
      registeredHelpersCount: registeredPlaces.length,
      registeredHelpers: registeredPlaces,
      source: hasRegistered ? 'GharMitra Registered Helpers' : (osmResult.source || 'GharMitra Database'),
      areaResolved: area || osmResult.areaResolved || 'All areas',
      googleMapsExploreUrl: osmResult.googleMapsExploreUrl || null,
      note: hasRegistered
        ? `Found ${registeredPlaces.length} real registered ${category} contact(s).`
        : hasAny
          ? osmResult.note
          : `No ${category === 'all' ? 'helper' : category} contacts are registered${area ? ` for ${area}` : ''} right now.`,
      count: combinedPlaces.length,
      places: combinedPlaces
    };
  }

  if (name === 'draft_outreach_message') {
    return {
      ok: true,
      outreach: {
        category: args.category || 'general',
        channel: args.channel || 'WhatsApp / Society Group',
        language: args.language || 'English',
        message: String(args.message || '').trim()
      }
    };
  }

  if (name === 'save_requirement') {
    const saved = await saveRequirement(args);
    return { ok: true, saved, totalSaved: (await listRequirements()).length };
  }

  if (name === 'list_requirements') {
    const items = await listRequirements();
    return { ok: true, count: items.length, items };
  }

  return { ok: false, error: `Unknown tool: ${name}` };
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large.'));
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

async function handleChat(req, res) {
  try {
    const body = await readJsonBody(req);
    const userMessage = String(body.message || '').trim();
    const history = Array.isArray(body.history) ? body.history.slice(-14) : [];
    const photoUrl = body.photoUrl ? String(body.photoUrl).trim() : null;
    const userId = body.userId ? String(body.userId).trim() : null;
    let conversationId = body.conversationId ? String(body.conversationId).trim() : null;

    if (!userMessage && !photoUrl) {
      return sendJson(res, 400, { error: 'Message is required.' });
    }

    // Ensure real Supabase conversation exists for persistent chat history
    if (isSupabaseConfigured()) {
      try {
        if (!conversationId) {
          const conv = await sbFeatures.createConversation({
            title: (userMessage || 'Photo Request').slice(0, 52),
            userId
          });
          conversationId = conv?.id || null;
        }
        if (conversationId) {
          await sbFeatures.saveChatMessage({
            conversationId,
            role: 'user',
            content: userMessage || 'Attached a photo',
            photoUrl
          });
          await sbFeatures.touchConversation(conversationId);
        }
      } catch (err) {
        console.error('Chat history save (user) warning:', err.message);
      }
    }

    const agentSteps = [];
    let livePlaces = [];
    let mapsExploreUrl = null;
    let searchMeta = null;
    let outreachDraft = null;
    let savedEntry = null;
    let dispatchCard = null;
    let modelUsed = NVIDIA_MODEL;

    const messages = [
      { role: 'system', content: buildSystemPrompt() },
      ...history.map(m => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '')
      })),
      { role: 'user', content: photoUrl ? `${userMessage || 'I attached a photo of the issue.'}\n[User attached issue photo: ${photoUrl}]` : userMessage }
    ];

    let replyText = '';

    // Tool-calling agent loop (up to 2 rounds so the agent can search + draft or save naturally)
    let firstTurn;
    try {
      firstTurn = await callWithBackup(messages, true);
      modelUsed = firstTurn.modelUsed;
    } catch (toolErr) {
      console.error('Tool-call turn failed, retrying plain chat:', toolErr.message);
      firstTurn = await callWithBackup(messages, false);
      modelUsed = firstTurn.modelUsed;
    }

    let assistantMsg = firstTurn.data.choices?.[0]?.message;
    let toolCalls = assistantMsg?.tool_calls && assistantMsg.tool_calls.length > 0
      ? assistantMsg.tool_calls
      : extractXmlToolCalls(assistantMsg?.content || '');

    if (toolCalls.length > 0) {
      const fromXml = !(assistantMsg?.tool_calls && assistantMsg.tool_calls.length > 0);
      if (!fromXml) {
        messages.push({
          role: 'assistant',
          content: assistantMsg.content || '',
          tool_calls: toolCalls
        });
      }

      const xmlResultsSummary = [];
      for (const tc of toolCalls) {
        const fnName = tc.function?.name;
        let fnArgs = {};
        try {
          fnArgs = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          fnArgs = {};
        }

        if (mcpClient.isMcpToolName(fnName)) {
          agentSteps.push(`Calling ${mcpClient.getMcpToolLabel(fnName)}`);
        } else if (fnName === 'dispatch_to_providers') {
          agentSteps.push(`Finding nearby ${fnArgs.service || 'providers'} & preparing WhatsApp dispatch`);
        } else if (fnName === 'search_local_services') {
          agentSteps.push(`Searching live map near ${fnArgs.area || 'your area'} for ${fnArgs.category || 'services'}`);
        } else if (fnName === 'draft_outreach_message') {
          agentSteps.push(`Drafting ${fnArgs.channel || 'WhatsApp'} referral message`);
        } else if (fnName === 'save_requirement') {
          agentSteps.push(`Saving "${fnArgs.title || 'request'}" to tracker`);
        } else if (fnName === 'list_requirements') {
          agentSteps.push('Checking your saved tracker');
        }

        const result = await executeAgentTool(fnName, fnArgs, { photoUrl, userId });

        if (fnName === 'search_local_services' && result.places) {
          livePlaces = result.places;
          mapsExploreUrl = result.googleMapsExploreUrl || null;
          searchMeta = {
            source: result.source || 'OpenStreetMap Live',
            areaResolved: result.areaResolved || fnArgs.area || '',
            note: result.note || ''
          };
        }
        if (fnName === 'draft_outreach_message' && result.outreach) {
          outreachDraft = result.outreach;
        }
        if (fnName === 'dispatch_to_providers' && result.dispatch) {
          dispatchCard = result.dispatch;
          if (result.saved) savedEntry = result.saved;
          if (result.dispatch.googleMapsExploreUrl) mapsExploreUrl = result.dispatch.googleMapsExploreUrl;
        }
        if (fnName === 'save_requirement' && result.saved) {
          savedEntry = result.saved;
        }

        if (fromXml) {
          xmlResultsSummary.push(`Tool ${fnName} returned: ${JSON.stringify(result)}`);
        } else {
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: fnName,
            content: JSON.stringify(result)
          });
        }
      }

      if (fromXml) {
        messages.push({
          role: 'user',
          content: `[System tool output — reply naturally to the user with this real data, do NOT output XML tags:]\n${xmlResultsSummary.join('\n')}`
        });
      }

      const finalTurn = await callWithBackup(messages, false);
      modelUsed = finalTurn.modelUsed;
      replyText = cleanModelContent(finalTurn.data.choices?.[0]?.message?.content);
    } else {
      replyText = cleanModelContent(assistantMsg?.content);
    }

    if (!replyText) {
      throw new Error('NIM returned an empty reply.');
    }

    // Persist assistant reply + rich card metadata in Supabase Postgres
    if (conversationId && isSupabaseConfigured()) {
      try {
        await sbFeatures.saveChatMessage({
          conversationId,
          role: 'assistant',
          content: replyText,
          meta: {
            places: livePlaces,
            mapsExploreUrl,
            searchMeta,
            outreach: outreachDraft,
            dispatch: dispatchCard,
            steps: agentSteps
          }
        });
        await sbFeatures.touchConversation(conversationId);
      } catch (err) {
        console.error('Chat history save (assistant) warning:', err.message);
      }
    }

    return sendJson(res, 200, {
      reply: replyText,
      conversationId,
      places: livePlaces,
      mapsExploreUrl,
      searchMeta,
      outreach: outreachDraft,
      dispatch: dispatchCard,
      savedItem: savedEntry,
      steps: agentSteps,
      poweredBy: modelUsed,
      savedCount: (await listRequirements()).length
    });
  } catch (err) {
    console.error('Chat handler error:', err.message);
    return sendJson(res, 502, {
      error: `Couldn't reach the live NIM agent right now (${err.message}). Check your connection and try again.`
    });
  }
}

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  // Block hidden dotfiles (.env, .git, etc.) and path traversal
  if (filePath.split('/').some(seg => seg.startsWith('.') && seg.length > 1)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, filePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

async function requestHandler(req, res) {
  applySecurityHeaders(res);

  const url = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);
  const pathname = url.pathname;

  // Rate limiting & CSRF origin check for API routes
  if (pathname.startsWith('/api/')) {
    if (!isAllowedOrigin(req)) {
      return sendJson(res, 403, { error: 'Forbidden cross-origin request.' });
    }
    if (!checkRateLimit(req, pathname)) {
      return sendJson(res, 429, { error: 'Too many requests. Please slow down and try again.' });
    }
    // Lock down admin-only /api/mcp/* routes in production
    if (pathname.startsWith('/api/mcp/') && !isAdminAuthorized(req)) {
      return sendJson(res, 401, { error: 'Unauthorized.' });
    }
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      status: 'ok',
      nimConfigured: Boolean(NVIDIA_API_KEY),
      model: NVIDIA_MODEL,
      mode: 'live-no-dummy-data',
      supabaseConnected: isSupabaseConfigured(),
      savedCount: (await listRequirements()).length,
      mcp: mcpClient.getStats()
    });
  }

  // Remote MCP Bridge endpoints (OttoKit, Uplika, Custom)
  if (pathname === '/api/mcp/servers' && req.method === 'GET') {
    return sendJson(res, 200, {
      servers: mcpClient.listServers(),
      stats: mcpClient.getStats()
    });
  }

  if (pathname === '/api/mcp/servers' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const serverInfo = await mcpClient.upsertServer(body);
      return sendJson(res, 201, {
        server: serverInfo,
        servers: mcpClient.listServers(),
        stats: mcpClient.getStats()
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const syncMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/sync$/);
  if (syncMatch && req.method === 'POST') {
    try {
      const serverInfo = await mcpClient.syncServer(syncMatch[1]);
      return sendJson(res, 200, {
        server: serverInfo,
        servers: mcpClient.listServers(),
        stats: mcpClient.getStats()
      });
    } catch (err) {
      return sendJson(res, 404, { error: err.message });
    }
  }

  const toggleMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)\/toggle$/);
  if (toggleMatch && req.method === 'POST') {
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const serverInfo = mcpClient.toggleServer(toggleMatch[1], body.enabled);
      if (!serverInfo) return sendJson(res, 404, { error: 'MCP server not found.' });
      return sendJson(res, 200, {
        server: serverInfo,
        servers: mcpClient.listServers(),
        stats: mcpClient.getStats()
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const deleteMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)$/);
  if (deleteMatch && req.method === 'DELETE') {
    const ok = mcpClient.removeServer(deleteMatch[1]);
    if (!ok) return sendJson(res, 404, { error: 'MCP server not found.' });
    return sendJson(res, 200, {
      ok: true,
      servers: mcpClient.listServers(),
      stats: mcpClient.getStats()
    });
  }

  if (pathname === '/api/categories' && req.method === 'GET') {
    return sendJson(res, 200, { categories: CATEGORIES });
  }

  if (pathname === '/api/search' && req.method === 'GET') {
    const category = url.searchParams.get('category') || 'plumber';
    const area = url.searchParams.get('area') || '';
    const query = url.searchParams.get('q') || '';
    const result = await searchLocalServices({ category, area, query });
    return sendJson(res, result.ok ? 200 : 400, result);
  }

  if (pathname === '/api/chat' && req.method === 'POST') {
    return handleChat(req, res);
  }

  // Live SSE Realtime events stream
  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    res.write(': connected\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // Real Helper / Provider Directory (Supabase Postgres + Geo-Radius)
  if (pathname === '/api/providers' && req.method === 'GET') {
    try {
      const category = url.searchParams.get('category') || 'all';
      const q = url.searchParams.get('q') || '';
      const providers = await sbFeatures.listProviders({ category, q });
      return sendJson(res, 200, { providers });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (pathname === '/api/providers' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const provider = await sbFeatures.registerProvider(body, body.userId || null);
      broadcastEvent('providers_updated', { action: 'created', id: provider.id });
      return sendJson(res, 201, { provider });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/providers/nearby' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const geo = await geocodeArea(body.area || '');
      if (!geo) return sendJson(res, 404, { error: 'Area not found.' });
      const providers = await sbFeatures.findNearbyProviders({
        lat: geo.lat,
        lon: geo.lon,
        radiusKm: Number(body.radiusKm || 10),
        category: body.category || 'all'
      });
      return sendJson(res, 200, { area: geo.shortName, providers });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const provDelMatch = pathname.match(/^\/api\/providers\/([^/]+)$/);
  if (provDelMatch && req.method === 'DELETE') {
    try {
      await sbFeatures.deleteProvider(provDelMatch[1]);
      broadcastEvent('providers_updated', { action: 'deleted', id: provDelMatch[1] });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Request status progression (Saved -> Sent -> Accepted -> Done)
  const reqStatusMatch = pathname.match(/^\/api\/requests\/([^/]+)\/status$/);
  if (reqStatusMatch && req.method === 'PATCH') {
    try {
      const body = await readJsonBody(req);
      const updated = await sbFeatures.updateRequestStatus(reqStatusMatch[1], body.status);
      broadcastEvent('tracker_updated', { action: 'status', id: reqStatusMatch[1], status: body.status });
      return sendJson(res, 200, { updated });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Provider Quotes & Responses
  if (pathname === '/api/responses' && req.method === 'GET') {
    try {
      const requestId = url.searchParams.get('requestId') || null;
      const responses = await sbFeatures.listProviderResponses(requestId);
      return sendJson(res, 200, { responses });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  if (pathname === '/api/responses' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const response = await sbFeatures.addProviderResponse(body);
      broadcastEvent('responses_updated', { requestId: body.requestId });
      return sendJson(res, 201, { response });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Supabase Auth (Email + Password)
  if (pathname === '/api/auth/signup' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const data = await sbFeatures.authSignUp(body.email, body.password);
      return sendJson(res, 201, data);
    } catch (err) {
      return sendJson(res, err.status || 400, { error: err.message });
    }
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const data = await sbFeatures.authSignIn(body.email, body.password);
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, err.status || 401, { error: err.message });
    }
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.replace(/^Bearer\s+/i, '');
      const user = await sbFeatures.authGetUser(token);
      return sendJson(res, 200, { user });
    } catch {
      return sendJson(res, 401, { error: 'Not signed in' });
    }
  }

  // Persistent Chat History (Conversations & Messages)
  if (pathname === '/api/conversations' && req.method === 'GET') {
    try {
      const conversations = await sbFeatures.listConversations(25);
      return sendJson(res, 200, { conversations });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  const convMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/);
  if (convMatch && req.method === 'GET') {
    try {
      const messages = await sbFeatures.getConversationMessages(convMatch[1]);
      return sendJson(res, 200, { messages });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }
  if (convMatch && req.method === 'DELETE') {
    try {
      await sbFeatures.deleteConversation(convMatch[1]);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Supabase Storage Photo Upload (issue-photos bucket)
  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req, 8 * 1024 * 1024);
      const uploaded = await sbFeatures.uploadIssuePhoto(body);
      return sendJson(res, 201, uploaded);
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/requests' && req.method === 'GET') {
    return sendJson(res, 200, { items: await listRequirements() });
  }

  if (pathname === '/api/requests' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const saved = await saveRequirement(body);
      broadcastEvent('tracker_updated', { action: 'created', id: saved.id });
      return sendJson(res, 201, { saved, items: await listRequirements() });
    } catch {
      return sendJson(res, 400, { error: 'Invalid request payload.' });
    }
  }

  if (pathname.startsWith('/api/requests/') && req.method === 'DELETE') {
    const id = pathname.split('/').pop();
    const next = await removeRequirement(id);
    if (!next) return sendJson(res, 404, { error: 'Item not found.' });
    broadcastEvent('tracker_updated', { action: 'deleted', id });
    return sendJson(res, 200, { ok: true, items: next });
  }

  return serveStatic(req, res, pathname);
}

const server = http.createServer(requestHandler);

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`\n✨ GharMitra AI Concierge (Hardened) is live at http://localhost:${PORT}`);
    console.log(`🤖 Live NIM Model: ${NVIDIA_MODEL} | Backup: ${NVIDIA_BACKUP_MODEL}\n`);
  });
}

module.exports = requestHandler;
module.exports.requestHandler = requestHandler;
module.exports.server = server;
