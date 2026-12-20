const messagesContainer = document.getElementById('messagesContainer');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const categoryList = document.getElementById('categoryList');
const areaInput = document.getElementById('areaInput');
const agentStatusText = document.getElementById('agentStatusText');
const savedCountBadge = document.getElementById('savedCountBadge');
const helpersCountBadge = document.getElementById('helpersCountBadge');
const conversationListEl = document.getElementById('conversationList');

const trackerDrawer = document.getElementById('trackerDrawer');
const trackerDrawerBody = document.getElementById('trackerDrawerBody');
const helpersDrawer = document.getElementById('helpersDrawer');
const providersListEl = document.getElementById('providersList');
const authDrawer = document.getElementById('authDrawer');
const drawerBackdrop = document.getElementById('drawerBackdrop');
const sidebar = document.getElementById('sidebar');
const toastEl = document.getElementById('toast');

const photoInput = document.getElementById('photoInput');
const pendingPhotoBar = document.getElementById('pendingPhotoBar');
const pendingPhotoPreview = document.getElementById('pendingPhotoPreview');
const pendingPhotoLabel = document.getElementById('pendingPhotoLabel');

let chatHistory = [];
let activeConversationId = localStorage.getItem('gm_conv_id') || null;
let pendingPhotoUrl = null;
let authSession = JSON.parse(localStorage.getItem('gm_auth') || 'null');

const WELCOME_OPENERS = [
  "Hey! I'm **Mitra**. Something leaking, humming weirdly, or tired of cooking every night? Tell me what's going on and your area — I'll gather the details, match real nearby helpers, and build a ready-to-send dispatch.",
  "Hi there — **Mitra** here. Need a maid, cook, plumber, electrician, or appliance tech? Tell me naturally (or attach a photo with 📎) and I'll sort the rest.",
  "Welcome back! Tell me what's on your home checklist today and where you're located — I'll check registered local helpers plus live OpenStreetMap listings."
];

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatMarkdown(text) {
  return escapeHtml(text)
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:#0077B6;font-weight:600">$1</a>')
    .replace(/\n- /g, '<br>• ')
    .replace(/\n/g, '<br>');
}

function scrollToBottom() {
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function createPlaceCard(place) {
  const card = document.createElement('div');
  card.className = 'place-card';
  const distText = place.distanceKm != null ? `${place.distanceKm} km away` : (place.source === 'GharMitra Registered Helper' ? 'Registered Helper' : 'Live map match');
  const digits = String(place.phone || '').replace(/[^\d]/g, '');
  card.innerHTML = `
    <div class="place-title">${escapeHtml(place.name)}</div>
    <div class="place-meta">
      <span class="meta-pill rating">${escapeHtml(place.typeLabel)}</span>
      <span class="meta-pill badge">${escapeHtml(distText)}</span>
    </div>
    <div class="place-address">📍 ${escapeHtml(place.address)}</div>
    ${place.rateLabel ? `<div style="font-size:0.78rem;color:#22223B;font-weight:600">💰 ${escapeHtml(place.rateLabel)}</div>` : ''}
    ${place.availability ? `<div style="font-size:0.76rem;color:#5C6078">🕒 ${escapeHtml(place.availability)}</div>` : ''}
    ${place.phone ? `<a class="place-phone" href="tel:${escapeHtml(place.phone)}">📞 ${escapeHtml(place.phone)}</a>` : '<div style="font-size:0.74rem;color:#888">No phone listed</div>'}
    <div class="place-actions" style="flex-wrap:wrap">
      ${digits ? `<a class="wa-open-btn" style="flex:1;justify-content:center" href="https://wa.me/${digits}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : ''}
      ${place.phone ? `<a class="btn-save" style="text-decoration:none" href="tel:${escapeHtml(place.phone)}">Call</a>` : ''}
      ${place.mapsUrl ? `<a class="btn-map" href="${escapeHtml(place.mapsUrl)}" target="_blank" rel="noopener noreferrer">Map</a>` : ''}
      <button type="button" class="btn-save">Save</button>
    </div>
  `;
  card.querySelector('.btn-save').addEventListener('click', () => {
    saveItem({
      kind: 'place',
      title: place.name,
      category: place.category,
      area: place.address,
      phone: place.phone,
      mapsUrl: place.mapsUrl,
      notes: place.typeLabel
    });
  });
  return card;
}

function createOutreachCard(outreach) {
  const div = document.createElement('div');
  div.className = 'outreach-card';
  const waUrl = `https://wa.me/?text=${encodeURIComponent(outreach.message || '')}`;
  div.innerHTML = `
    <div class="outreach-top">
      <strong>📲 Ready for ${escapeHtml(outreach.channel || 'WhatsApp')}</strong>
      <div style="display:flex;gap:6px;align-items:center">
        <a class="wa-open-btn" href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>
        <button type="button" class="copy-btn">Copy</button>
      </div>
    </div>
    <div class="outreach-text">${escapeHtml(outreach.message)}</div>
  `;
  div.querySelector('.copy-btn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(outreach.message).catch(() => {});
    showToast('Copied! Ready to paste on WhatsApp.');
  });
  return div;
}

function createDispatchCard(d) {
  const wrap = document.createElement('div');
  wrap.className = 'dispatch-card';
  const edgeOk = d.edgeFunctionStatus?.ok;
  const badge = d.webhookStatus?.triggered
    ? `<span class="meta-pill rating">✅ Dispatched</span>`
    : edgeOk
      ? `<span class="meta-pill rating">⚡ Logged (${escapeHtml(d.requestId)})</span>`
      : `<span class="meta-pill badge">📌 Saved (${escapeHtml(d.requestId)})</span>`;

  const providersHtml = (d.providers || []).length > 0
    ? d.providers.map(p => `
      <div class="dispatch-provider-row">
        <div>
          <strong>${escapeHtml(p.name)}</strong>
          <div style="font-size:0.74rem;color:#5C6078">${escapeHtml(p.typeLabel || d.service)}${p.distanceKm != null ? ` • ${p.distanceKm} km` : ''}${p.rateLabel ? ` • ${escapeHtml(p.rateLabel)}` : ''}</div>
          ${p.phone ? `<div style="font-size:0.74rem;color:#0077B6">📞 ${escapeHtml(p.phone)}</div>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
          ${p.whatsappUrl ? `<a class="wa-open-btn" href="${escapeHtml(p.whatsappUrl)}" target="_blank" rel="noopener noreferrer">Send WA</a>` : ''}
          ${p.callUrl ? `<a class="btn-save" style="text-decoration:none" href="${escapeHtml(p.callUrl)}">Call</a>` : ''}
          ${p.mapsUrl ? `<a class="btn-save" style="text-decoration:none" href="${escapeHtml(p.mapsUrl)}" target="_blank" rel="noopener noreferrer">Map</a>` : ''}
        </div>
      </div>
    `).join('')
    : `<div class="dispatch-empty-note">${escapeHtml(d.note || 'No direct numbers found yet — use Send on WhatsApp below to reach local groups or contacts instantly.')}</div>`;

  wrap.innerHTML = `
    <div class="dispatch-top">
      <strong>🚀 Ready to Send: ${escapeHtml((d.service || '').toUpperCase())} in ${escapeHtml(d.area || 'your area')}</strong>
      ${badge}
    </div>
    <div class="dispatch-meta-line">
      ${d.timing ? `<span>🕒 ${escapeHtml(d.timing)}</span>` : ''}
      ${d.budget ? `<span>💰 ${escapeHtml(d.budget)}</span>` : ''}
      ${d.userName ? `<span>👤 ${escapeHtml(d.userName)}</span>` : ''}
    </div>
    ${d.photoUrl ? `<img class="chat-photo" src="${escapeHtml(d.photoUrl)}" alt="Issue photo" />` : ''}
    <div class="outreach-text dispatch-msg-box">${escapeHtml(d.broadcastMessage)}</div>
    <div class="dispatch-cta-row">
      <a class="wa-open-btn lg" href="${escapeHtml(d.broadcastWhatsappUrl)}" target="_blank" rel="noopener noreferrer">💬 Send on WhatsApp</a>
      <button type="button" class="copy-btn lg">📋 Copy Message</button>
      ${d.googleMapsExploreUrl ? `<a class="btn-save" style="text-decoration:none;display:inline-flex;align-items:center" href="${escapeHtml(d.googleMapsExploreUrl)}" target="_blank" rel="noopener noreferrer">Google Maps ↗</a>` : ''}
    </div>
    <div class="dispatch-providers-title">Matched Nearby Providers (${(d.providers || []).length})</div>
    <div class="dispatch-providers-list">${providersHtml}</div>
  `;
  wrap.querySelector('.copy-btn').addEventListener('click', async () => {
    await navigator.clipboard.writeText(d.broadcastMessage).catch(() => {});
    showToast('Copied! Ready to send to maids or providers.');
  });
  return wrap;
}

function appendMessage(role, text, extras = {}) {
  const row = document.createElement('div');
  row.className = `message-row ${role}`;

  if (extras.steps?.length) {
    const stepsDiv = document.createElement('div');
    stepsDiv.className = 'step-badges';
    extras.steps.forEach(s => {
      const chip = document.createElement('span');
      chip.className = 'step-badge';
      chip.textContent = `⚡ ${s}`;
      stepsDiv.appendChild(chip);
    });
    row.appendChild(stepsDiv);
  }

  if (extras.photoUrl && role === 'user') {
    const img = document.createElement('img');
    img.src = extras.photoUrl;
    img.className = 'chat-photo';
    img.alt = 'Uploaded issue photo';
    row.appendChild(img);
  }

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.innerHTML = formatMarkdown(text);
  row.appendChild(bubble);

  if (extras.places?.length) {
    const grid = document.createElement('div');
    grid.className = 'helper-cards-grid';
    extras.places.forEach(p => grid.appendChild(createPlaceCard(p)));
    row.appendChild(grid);
  } else if (extras.mapsExploreUrl && !extras.dispatch) {
    const linkDiv = document.createElement('div');
    linkDiv.className = 'places-header';
    linkDiv.innerHTML = `<a class="maps-explore-link" href="${escapeHtml(extras.mapsExploreUrl)}" target="_blank" rel="noopener noreferrer">Open live search on Google Maps ↗</a>`;
    row.appendChild(linkDiv);
  }

  if (extras.outreach) row.appendChild(createOutreachCard(extras.outreach));
  if (extras.dispatch) row.appendChild(createDispatchCard(extras.dispatch));

  messagesContainer.appendChild(row);
  scrollToBottom();
}

function showTyping() {
  const row = document.createElement('div');
  row.className = 'message-row assistant';
  row.id = 'typingRow';
  row.innerHTML = `<div class="typing-bubble"><span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></div>`;
  messagesContainer.appendChild(row);
  scrollToBottom();
}

function removeTyping() {
  const el = document.getElementById('typingRow');
  if (el) el.remove();
}

async function saveItem(payload) {
  try {
    const res = await fetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, userId: authSession?.user?.id || null })
    });
    if (!res.ok) throw new Error();
    showToast(`Saved "${payload.title}" to Tracker`);
    refreshTracker();
  } catch {
    showToast('Could not save item right now.');
  }
}

async function sendMessage(rawText) {
  const text = rawText.trim();
  if (!text && !pendingPhotoUrl) return;

  const photoToSend = pendingPhotoUrl;
  pendingPhotoUrl = null;
  pendingPhotoBar.hidden = true;

  sidebar.classList.remove('open');
  appendMessage('user', text || 'Attached a photo of the issue', { photoUrl: photoToSend });
  chatHistory.push({ role: 'user', content: text || 'Attached a photo of the issue' });
  chatInput.value = '';
  sendBtn.disabled = true;
  showTyping();

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: text,
        history: chatHistory.slice(-14),
        conversationId: activeConversationId,
        photoUrl: photoToSend,
        userId: authSession?.user?.id || null
      })
    });
    const data = await res.json();
    removeTyping();

    if (!res.ok) {
      appendMessage('assistant', data.error || 'Hit a snag — give it another shot!');
      return;
    }

    if (data.conversationId) {
      activeConversationId = data.conversationId;
      localStorage.setItem('gm_conv_id', activeConversationId);
    }

    appendMessage('assistant', data.reply, {
      places: data.places,
      mapsExploreUrl: data.mapsExploreUrl,
      searchMeta: data.searchMeta,
      outreach: data.outreach,
      dispatch: data.dispatch,
      steps: data.steps
    });
    chatHistory.push({ role: 'assistant', content: data.reply });

    if (typeof data.savedCount === 'number') savedCountBadge.textContent = String(data.savedCount);
    if (data.savedItem) {
      showToast(`Saved to tracker: ${data.savedItem.title}`);
      refreshTracker();
    }
    refreshConversations();
  } catch {
    removeTyping();
    appendMessage('assistant', 'Lost connection for a second — make sure the server is running.');
  } finally {
    sendBtn.disabled = false;
    chatInput.focus();
  }
}

// Photo Attach -> Supabase Storage (`issue-photos`)
document.getElementById('attachBtn').addEventListener('click', () => photoInput.click());
photoInput.addEventListener('change', async () => {
  const file = photoInput.files?.[0];
  if (!file) return;
  pendingPhotoLabel.textContent = 'Uploading photo...';
  pendingPhotoBar.hidden = false;

  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base64Data: reader.result,
          filename: file.name,
          contentType: file.type || 'image/jpeg'
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      pendingPhotoUrl = data.publicUrl;
      pendingPhotoPreview.src = data.publicUrl;
      pendingPhotoLabel.textContent = `${file.name} attached`;
      showToast('Photo uploaded & ready to send!');
    } catch (err) {
      pendingPhotoBar.hidden = true;
      showToast(err.message || 'Could not upload photo');
    } finally {
      photoInput.value = '';
    }
  };
  reader.readAsDataURL(file);
});

document.getElementById('removePhotoBtn').addEventListener('click', () => {
  pendingPhotoUrl = null;
  pendingPhotoBar.hidden = true;
});

// Persistent Chat History
async function refreshConversations() {
  try {
    const res = await fetch('/api/conversations');
    const data = await res.json();
    const list = data.conversations || [];
    if (list.length === 0) {
      conversationListEl.innerHTML = '<p class="conv-empty">Your chats save automatically</p>';
      return;
    }
    conversationListEl.innerHTML = '';
    list.slice(0, 12).forEach(c => {
      const item = document.createElement('div');
      item.className = `conv-item ${c.id === activeConversationId ? 'active' : ''}`;
      item.innerHTML = `<span>${escapeHtml(c.title || 'Chat')}</span><button type="button" class="conv-del" title="Delete">✕</button>`;
      item.querySelector('span').addEventListener('click', () => loadConversation(c.id));
      item.querySelector('.conv-del').addEventListener('click', async e => {
        e.stopPropagation();
        await fetch(`/api/conversations/${c.id}`, { method: 'DELETE' });
        if (activeConversationId === c.id) {
          activeConversationId = null;
          localStorage.removeItem('gm_conv_id');
          welcomeUser();
        }
        refreshConversations();
      });
      conversationListEl.appendChild(item);
    });
  } catch { /* ignore */ }
}

async function loadConversation(convId) {
  try {
    const res = await fetch(`/api/conversations/${convId}`);
    const data = await res.json();
    const msgs = data.messages || [];
    activeConversationId = convId;
    localStorage.setItem('gm_conv_id', convId);
    messagesContainer.innerHTML = '';
    chatHistory = [];
    msgs.forEach(m => {
      appendMessage(m.role, m.content, { ...(m.meta || {}), photoUrl: m.photo_url || null });
      chatHistory.push({ role: m.role, content: m.content });
    });
    refreshConversations();
    sidebar.classList.remove('open');
  } catch {
    showToast('Could not load conversation');
  }
}

// Tracker Drawer + Status + Provider Quotes
async function refreshTracker() {
  try {
    const [reqRes, respRes] = await Promise.all([
      fetch('/api/requests'),
      fetch('/api/responses')
    ]);
    const list = (await reqRes.json()).items || [];
    const allResponses = (await respRes.json()).responses || [];
    savedCountBadge.textContent = String(list.length);

    if (list.length === 0) {
      trackerDrawerBody.innerHTML = '<p class="empty-state">Nothing saved yet. Tell Mitra what you need or save a local provider!</p>';
      return;
    }

    trackerDrawerBody.innerHTML = '';
    list.forEach(item => {
      const quotes = allResponses.filter(r => r.request_id === item.id);
      const el = document.createElement('div');
      el.className = 'drawer-booking-card';
      el.innerHTML = `
        <div class="top">
          <strong>${escapeHtml(item.title)}</strong>
          <select class="status-select" data-id="${escapeHtml(item.id)}">
            ${['Saved', 'Sent', 'Accepted', 'Done'].map(st => `<option value="${st}" ${item.status === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
        </div>
        <div style="font-size:0.76rem;color:#5C6078">${escapeHtml(item.category)} • ${escapeHtml(item.id)}</div>
        ${item.area ? `<div style="font-size:0.8rem;margin-top:5px">📍 ${escapeHtml(item.area)}</div>` : ''}
        ${item.budget ? `<div style="font-size:0.8rem">💰 ${escapeHtml(item.budget)}</div>` : ''}
        ${item.timing ? `<div style="font-size:0.8rem">🕒 ${escapeHtml(item.timing)}</div>` : ''}
        ${item.photoUrl ? `<img src="${escapeHtml(item.photoUrl)}" class="chat-photo" style="margin-top:6px;max-height:110px" alt="Issue photo" />` : ''}
        <div class="quote-box">
          <div style="font-size:0.74rem;font-weight:700;color:#5C6078">Provider Quotes (${quotes.length})</div>
          ${quotes.map(q => `<div class="quote-item"><strong>${escapeHtml(q.provider_name)}</strong>${q.quote_amount ? ` — ${escapeHtml(q.quote_amount)}` : ''}${q.message ? `<div>${escapeHtml(q.message)}</div>` : ''}</div>`).join('')}
          <div class="quote-add-row">
            <input type="text" placeholder="Helper name" class="q-name" />
            <input type="text" placeholder="Quote (₹)" class="q-amt" style="max-width:85px" />
            <button type="button" class="mcp-sm-btn q-add">+ Quote</button>
          </div>
        </div>
        <button class="cancel-btn" data-id="${escapeHtml(item.id)}">Remove</button>
      `;

      el.querySelector('.status-select').addEventListener('change', async e => {
        await fetch(`/api/requests/${item.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: e.target.value })
        });
        showToast(`Status updated to ${e.target.value}`);
      });

      el.querySelector('.q-add').addEventListener('click', async () => {
        const providerName = el.querySelector('.q-name').value.trim();
        const quoteAmount = el.querySelector('.q-amt').value.trim();
        if (!providerName) return showToast('Enter helper name');
        await fetch('/api/responses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: item.id, providerName, quoteAmount })
        });
        showToast('Quote logged!');
        refreshTracker();
      });

      el.querySelector('.cancel-btn').addEventListener('click', async () => {
        await fetch(`/api/requests/${item.id}`, { method: 'DELETE' });
        showToast('Removed from tracker');
        refreshTracker();
      });
      trackerDrawerBody.appendChild(el);
    });
  } catch { /* ignore */ }
}

// Local Helpers Directory & Signup
async function refreshProviders(nearbyList = null) {
  try {
    let list = nearbyList;
    if (!list) {
      const res = await fetch('/api/providers');
      list = (await res.json()).providers || [];
    }
    helpersCountBadge.textContent = String(list.length);

    if (list.length === 0) {
      providersListEl.innerHTML = '<p class="empty-state" style="padding:14px 8px">No helpers registered yet. Be the first above!</p>';
      return;
    }

    providersListEl.innerHTML = '';
    list.forEach(p => {
      const card = document.createElement('div');
      card.className = 'drawer-booking-card';
      const digits = String(p.phone || '').replace(/[^\d]/g, '');
      card.innerHTML = `
        <div class="top">
          <strong>${escapeHtml(p.name)}</strong>
          <span class="meta-pill rating">${escapeHtml(p.category)}</span>
        </div>
        <div style="font-size:0.78rem;color:#5C6078">📍 ${escapeHtml(p.area)}${p.distance_km != null ? ` • ${p.distance_km} km` : ''}</div>
        ${p.rate_label ? `<div style="font-size:0.78rem">💰 ${escapeHtml(p.rate_label)}</div>` : ''}
        ${p.availability ? `<div style="font-size:0.78rem">🕒 ${escapeHtml(p.availability)}</div>` : ''}
        <div style="display:flex;gap:6px;margin-top:8px">
          ${digits ? `<a class="wa-open-btn" href="https://wa.me/${digits}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` : ''}
          <a class="btn-save" style="text-decoration:none" href="tel:${escapeHtml(p.phone)}">Call</a>
          <button type="button" class="cancel-btn" style="margin-top:0">Remove</button>
        </div>
      `;
      card.querySelector('.cancel-btn').addEventListener('click', async () => {
        await fetch(`/api/providers/${p.id}`, { method: 'DELETE' });
        showToast('Helper removed');
        refreshProviders();
      });
      providersListEl.appendChild(card);
    });
  } catch { /* ignore */ }
}

document.getElementById('providerForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = document.getElementById('registerProviderBtn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('provName').value.trim(),
        category: document.getElementById('provCategory').value,
        phone: document.getElementById('provPhone').value.trim(),
        area: document.getElementById('provArea').value.trim(),
        rateLabel: document.getElementById('provRate').value.trim(),
        availability: document.getElementById('provAvail').value.trim(),
        userId: authSession?.user?.id || null
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not register helper');
    e.target.reset();
    showToast(`Registered ${data.provider.name}!`);
    refreshProviders();
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('radiusSearchBtn').addEventListener('click', async () => {
  const area = document.getElementById('radiusSearchArea').value.trim();
  if (!area) return refreshProviders();
  const res = await fetch('/api/providers/nearby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ area, radiusKm: 10 })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Area not found');
  showToast(`Found ${(data.providers || []).length} helper(s) within 10 km of ${data.area}`);
  refreshProviders(data.providers || []);
});

// Auth UI
function renderAuthState() {
  const outView = document.getElementById('authSignedOutView');
  const inView = document.getElementById('authSignedInView');
  const btn = document.getElementById('openAuthBtn');
  if (authSession?.user?.email) {
    outView.hidden = true;
    inView.hidden = false;
    document.getElementById('authUserEmail').textContent = authSession.user.email;
    btn.textContent = `👤 ${authSession.user.email.split('@')[0]}`;
  } else {
    outView.hidden = false;
    inView.hidden = true;
    btn.textContent = '👤 Sign In';
  }
}

async function handleAuth(mode) {
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  if (!email || !password) return showToast('Enter email and password');
  const res = await fetch(`/api/auth/${mode}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Auth failed');
  if (data.access_token || data.session?.access_token) {
    authSession = {
      accessToken: data.access_token || data.session.access_token,
      user: data.user || data.session?.user
    };
    localStorage.setItem('gm_auth', JSON.stringify(authSession));
    renderAuthState();
    showToast(mode === 'signup' ? 'Account created & signed in!' : 'Signed in!');
    closeDrawer();
  } else {
    showToast('Account created! Check email to confirm if required.');
  }
}

document.getElementById('loginBtn').addEventListener('click', () => handleAuth('login'));
document.getElementById('signupBtn').addEventListener('click', () => handleAuth('signup'));
document.getElementById('logoutBtn').addEventListener('click', () => {
  authSession = null;
  localStorage.removeItem('gm_auth');
  renderAuthState();
  showToast('Signed out');
});

// Boot categories & health
async function loadCategoriesAndHealth() {
  try {
    const [healthRes, catRes] = await Promise.all([
      fetch('/api/health'),
      fetch('/api/categories')
    ]);
    const health = await healthRes.json();
    const catData = await catRes.json();

    agentStatusText.textContent = health.nimConfigured ? 'Online • Ready to help' : 'Assistant offline';
    savedCountBadge.textContent = String(health.savedCount || 0);

    categoryList.innerHTML = '';
    (catData.categories || []).forEach(cat => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-chip';
      btn.style.setProperty('--chip-color', cat.color);
      btn.innerHTML = `<span>${cat.emoji}</span><span>${cat.label}</span>`;
      btn.addEventListener('click', () => {
        const area = areaInput.value.trim();
        sendMessage(area
          ? `I need a ${cat.label.toLowerCase()} in ${area}.`
          : `I'm looking for a ${cat.label.toLowerCase()}.`);
      });
      categoryList.appendChild(btn);
    });
  } catch {
    agentStatusText.textContent = 'Offline — start server';
  }
}

function welcomeUser() {
  messagesContainer.innerHTML = '';
  chatHistory = [];
  const opener = WELCOME_OPENERS[Math.floor(Math.random() * WELCOME_OPENERS.length)];
  appendMessage('assistant', opener);
}

// Drawer controls
function closeDrawer() {
  trackerDrawer.classList.remove('open');
  helpersDrawer.classList.remove('open');
  authDrawer.classList.remove('open');
  drawerBackdrop.classList.remove('open');
}

document.getElementById('openTrackerBtn').addEventListener('click', () => {
  refreshTracker();
  trackerDrawer.classList.add('open');
  drawerBackdrop.classList.add('open');
});
document.getElementById('openHelpersBtn').addEventListener('click', () => {
  refreshProviders();
  helpersDrawer.classList.add('open');
  drawerBackdrop.classList.add('open');
});
document.getElementById('openAuthBtn').addEventListener('click', () => {
  authDrawer.classList.add('open');
  drawerBackdrop.classList.add('open');
});
document.getElementById('closeTrackerBtn').addEventListener('click', closeDrawer);
document.getElementById('closeHelpersBtn').addEventListener('click', closeDrawer);
document.getElementById('closeAuthBtn').addEventListener('click', closeDrawer);
drawerBackdrop.addEventListener('click', closeDrawer);

chatForm.addEventListener('submit', e => {
  e.preventDefault();
  sendMessage(chatInput.value);
});

document.getElementById('newChatBtn').addEventListener('click', () => {
  activeConversationId = null;
  localStorage.removeItem('gm_conv_id');
  welcomeUser();
  refreshConversations();
  showToast('Fresh chat started!');
});

document.getElementById('mobileMenuBtn').addEventListener('click', () => {
  sidebar.classList.toggle('open');
});

// Live Realtime SSE Updates
try {
  const evt = new EventSource('/api/events');
  evt.addEventListener('tracker_updated', () => refreshTracker());
  evt.addEventListener('responses_updated', () => refreshTracker());
  evt.addEventListener('providers_updated', () => refreshProviders());
} catch { /* ignore */ }

// Boot
renderAuthState();
loadCategoriesAndHealth();
refreshTracker();
refreshProviders();
refreshConversations();
if (activeConversationId) loadConversation(activeConversationId);
else welcomeUser();
