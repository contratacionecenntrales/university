#!/usr/bin/env python3
"""Genera las plantillas de n8n de la plataforma (una por canal) a partir de este fichero.

Cada flujo: Webhook → Código (validar token, responder pruebas de conexión, llamar al proveedor y adaptar la
respuesta al contrato de la plataforma) → Responder al webhook. La configuración (claves, URLs) va en el bloque
CONFIG al principio del nodo de código: edítalo tras importar.

Uso: python3 n8n/plantillas/generar.py   (reescribe los .json de esta carpeta)
"""
import json
import uuid
from pathlib import Path

OUT = Path(__file__).resolve().parent

COMMON_HEAD = r"""
// ───────────────────────────── comunes ─────────────────────────────
const req = $input.first().json;
const h = Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
const body = req.body || {};
const reply = (status, data) => [{ json: { status, body: data } }];
// Token de salida de la plataforma (Ajustes → Conexiones → Token de salida). Vacío = sin comprobar.
if (CONFIG.TOKEN && (h.authorization || '') !== `Bearer ${CONFIG.TOKEN}`) return reply(401, { error: 'No autorizado' });
// Prueba de conexión desde la plataforma: responder sin hacer nada
if (h['x-connection-test'] === '1' || body.test === true) return reply(200, { ok: true, test: true });
const http = (opts) => this.helpers.httpRequest({ json: true, timeout: 20000, ...opts });
try {
""".strip("\n")

COMMON_TAIL = r"""
} catch (e) {
  const detail = e?.response?.body ?? e?.description ?? e?.message ?? String(e);
  return reply(502, { error: 'Error del proveedor', detail: typeof detail === 'string' ? detail.slice(0, 500) : detail });
}
""".strip("\n")

ASTURIAS = json.loads((OUT / "asturias-campana.json").read_text(encoding="utf-8"))

FLOWS = {
    # ------------------------------------------------------------------ EMAIL
    "email-resend": {
        "name": "labs24k · Email (Resend)",
        "path": "labs24k-email",
        "doc": "Canal Email. La plataforma envía {to, subject, body, leadId}. Resend entrega el email.",
        "config": """const CONFIG = {
  TOKEN: '',                                   // token de salida de la plataforma
  RESEND_API_KEY: 're_xxxxxxxx',               // https://resend.com/api-keys
  FROM: 'Laura de Tu Empresa <laura@envios.tu-dominio.com>', // dominio verificado en Resend (usa uno secundario)
  REPLY_TO: 'laura@tu-dominio.com',
  BASE_URL: 'https://api.resend.com',
};""",
        "code": r"""
  if (!body.to || !body.body) return reply(400, { error: 'Faltan to o body' });
  const html = String(body.body).split('\n').map((l) => l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])).join('<br>');
  const r = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/emails`,
    headers: { Authorization: `Bearer ${CONFIG.RESEND_API_KEY}` },
    body: { from: CONFIG.FROM, to: [body.to], reply_to: CONFIG.REPLY_TO, subject: body.subject || '(sin asunto)',
      text: String(body.body), html, tags: [{ name: 'lead', value: String(body.leadId || 'na').replace(/[^a-zA-Z0-9_-]/g, '_') }] },
  });
  return reply(200, { status: 'queued', providerId: r.id || null, costUsd: 0 });""",
    },
    # ------------------------------------------------------------------ LEADS
    "leads-google-places": {
        "name": "labs24k · Fuente de leads (Google Places)",
        "path": "labs24k-leads",
        "doc": "Fuente de leads. La plataforma pide {source, max}; se buscan negocios en Google Maps (Places API New).",
        "config": """const CONFIG = {
  TOKEN: '',
  GOOGLE_API_KEY: 'AIza...',                    // Google Cloud → Places API (New)
  // Qué buscar por cada fuente declarada en la plataforma (Ajustes → Empresa → Fuentes de leads)
  QUERIES: {
    principal: 'clínica dental en Madrid',
    'google-places': 'clínica dental en Madrid',
  },
  SECTOR: 'clínica dental',
  BASE_URL: 'https://places.googleapis.com',
};""",
        "code": r"""
  const query = CONFIG.QUERIES[body.source] || CONFIG.QUERIES.principal || String(body.source || '');
  const max = Math.min(20, Math.max(1, Number(body.max) || 10));
  const r = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/v1/places:searchText`,
    headers: { 'X-Goog-Api-Key': CONFIG.GOOGLE_API_KEY,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.addressComponents' },
    body: { textQuery: query, languageCode: 'es', regionCode: 'ES', pageSize: max },
  });
  const city = (p) => (p.addressComponents || []).find((c) => (c.types || []).includes('locality'))?.longText || '';
  const leads = (r.places || []).slice(0, max).map((p) => ({
    company: p.displayName?.text || 'Sin nombre', sector: CONFIG.SECTOR, city: city(p),
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null, website: p.websiteUri || undefined, email: null,
  })).filter((l) => l.company);
  return reply(200, { leads });""",
    },
    "leads-asturias": {
        "name": "labs24k · Fuente de leads (Asturias, Google Maps)",
        "path": "labs24k-leads-asturias",
        "doc": "Campaña de Asturias: para cada sector (source) recorre los municipios y las búsquedas, pasando de página para no repetir empresas.",
        "config": "const CONFIG = {\n  TOKEN: '',\n  GOOGLE_API_KEY: 'AIza...',                    // Google Cloud → Places API (New)\n  BASE_URL: 'https://places.googleapis.com',\n"
                  + "  // Generado desde la campaña (office/src/campaigns/asturias.ts)\n"
                  + f"  MUNICIPIOS: {json.dumps(ASTURIAS['municipalities'], ensure_ascii=False)},\n"
                  + f"  SECTORS: {json.dumps(ASTURIAS['sectors'], ensure_ascii=False)},\n}};",
        "code": r"""
  const keys = Object.keys(CONFIG.SECTORS);
  const key = CONFIG.SECTORS[body.source] ? body.source : keys[0];
  const sector = CONFIG.SECTORS[key];
  const max = Math.min(20, Math.max(1, Number(body.max) || 10));
  // Estado persistente del flujo: municipio, búsqueda y página por sector (no se repiten empresas)
  const state = $getWorkflowStaticData('global');
  const st = state[key] || (state[key] = { m: 0, q: 0, token: null });
  const muni = CONFIG.MUNICIPIOS[st.m % CONFIG.MUNICIPIOS.length];
  const query = sector.queries[st.q % sector.queries.length].replace('{municipio}', muni);
  const r = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/v1/places:searchText`,
    headers: { 'X-Goog-Api-Key': CONFIG.GOOGLE_API_KEY,
      'X-Goog-FieldMask': 'places.displayName,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,places.addressComponents,nextPageToken' },
    body: { textQuery: query, languageCode: 'es', regionCode: 'ES', pageSize: max, ...(st.token ? { pageToken: st.token } : {}) },
  });
  st.token = r.nextPageToken || null;
  if (!st.token) { st.q += 1; if (st.q % sector.queries.length === 0) st.m += 1; }
  const city = (p) => (p.addressComponents || []).find((c) => (c.types || []).includes('locality'))?.longText || muni;
  const leads = (r.places || []).slice(0, max).map((p) => ({
    company: p.displayName?.text, sector: sector.label, city: city(p),
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null, website: p.websiteUri || undefined, email: null,
  })).filter((l) => l.company);
  return reply(200, { leads, query });""",
    },
    "leads-campana": {
        "name": "labs24k · Fuente de leads (cualquier campaña, Google Maps)",
        "path": "labs24k-leads-campana",
        "doc": "Para cualquier campaña de la plataforma (p. ej. «Oficinas virtuales con IA · España»): la plataforma envía {source, max, campaign: {id, sector, queries, places}}; el flujo recorre municipios y búsquedas y pasa de página para no repetir empresas. No hay que tocarlo al cambiar de campaña.",
        "config": "const CONFIG = {\n  TOKEN: '',\n  GOOGLE_API_KEY: 'AIza...',                    // Google Cloud → Places API (New)\n  BASE_URL: 'https://places.googleapis.com',\n};",
        "code": r"""
  const c = body.campaign;
  if (!c || !Array.isArray(c.queries) || !c.queries.length || !Array.isArray(c.places) || !c.places.length)
    return reply(400, { error: 'Falta la campaña: aplica una campaña en la plataforma (Ajustes → Empresa)' });
  const max = Math.min(20, Math.max(1, Number(body.max) || 10));
  // Estado persistente por campaña y sector: municipio, búsqueda y página (no se repiten empresas)
  const state = $getWorkflowStaticData('global');
  const key = `${String(c.id).slice(0, 200)}|${String(body.source).slice(0, 80)}`;
  const st = state[key] || (state[key] = { m: 0, q: 0, token: null });
  const place = c.places[st.m % c.places.length];
  const query = String(c.queries[st.q % c.queries.length]).replace('{municipio}', place.municipio).replace('{provincia}', place.provincia);
  const r = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/v1/places:searchText`,
    headers: { 'X-Goog-Api-Key': CONFIG.GOOGLE_API_KEY,
      'X-Goog-FieldMask': 'places.displayName,places.nationalPhoneNumber,places.internationalPhoneNumber,places.websiteUri,nextPageToken' },
    body: { textQuery: query, languageCode: 'es', regionCode: 'ES', pageSize: max, ...(st.token ? { pageToken: st.token } : {}) },
  });
  st.token = r.nextPageToken || null;
  if (!st.token) { st.q += 1; if (st.q % c.queries.length === 0) st.m += 1; }
  const leads = (r.places || []).slice(0, max).map((p) => ({
    company: p.displayName?.text, sector: c.sector, city: place.municipio,
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null, website: p.websiteUri || undefined, email: null,
  })).filter((l) => l.company);
  return reply(200, { leads, query });""",
    },
    "leads-apify": {
        "name": "labs24k · Fuente de leads (Apify)",
        "path": "labs24k-leads-apify",
        "doc": "Fuente de leads con cualquier actor de Apify (p. ej. Google Maps Scraper) en modo síncrono.",
        "config": """const CONFIG = {
  TOKEN: '',
  APIFY_TOKEN: 'apify_api_xxx',
  ACTOR: 'compass~crawler-google-places',       // actor de Apify (usuario~nombre)
  // Entrada del actor por fuente; {max} se sustituye por el máximo pedido
  INPUTS: {
    principal: { searchStringsArray: ['clínica dental'], locationQuery: 'Madrid, España', maxCrawledPlacesPerSearch: '{max}', language: 'es' },
  },
  SECTOR: 'clínica dental',
  BASE_URL: 'https://api.apify.com',
};""",
        "code": r"""
  const max = Math.min(50, Math.max(1, Number(body.max) || 10));
  const input = JSON.parse(JSON.stringify(CONFIG.INPUTS[body.source] || CONFIG.INPUTS.principal).replace(/"\{max\}"/g, String(max)));
  const items = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/v2/acts/${CONFIG.ACTOR}/run-sync-get-dataset-items`,
    qs: { token: CONFIG.APIFY_TOKEN, limit: max }, body: input, timeout: 120000,
  });
  const leads = (Array.isArray(items) ? items : []).slice(0, max).map((x) => ({
    company: x.title || x.name || x.companyName, sector: CONFIG.SECTOR, city: x.city || '',
    phone: x.phone || x.phoneUnformatted || null, website: x.website || x.url || undefined,
    email: (Array.isArray(x.emails) ? x.emails[0] : x.email) || null,
  })).filter((l) => l.company);
  return reply(200, { leads });""",
    },
    # ------------------------------------------------------------------ ENRIQUECIMIENTO
    "enrich-hunter": {
        "name": "labs24k · Enriquecimiento (Hunter)",
        "path": "labs24k-enrich",
        "doc": "Enriquecimiento. La plataforma envía {company, website, city}; Hunter busca el email de contacto del dominio.",
        "config": """const CONFIG = {
  TOKEN: '',
  HUNTER_API_KEY: 'xxxxxxxx',                   // https://hunter.io/api-keys
  BASE_URL: 'https://api.hunter.io',
};""",
        "code": r"""
  const site = String(body.website || '');
  const domain = site.replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  if (!domain) return reply(200, { found: false, costUsd: 0 });
  const r = await http({ method: 'GET', url: `${CONFIG.BASE_URL}/v2/domain-search`, qs: { domain, limit: 5, api_key: CONFIG.HUNTER_API_KEY } });
  const emails = (r.data && r.data.emails) || [];
  // Preferencia: dirección/gerencia, luego la de mayor confianza
  const pick = emails.find((e) => /director|gerente|ceo|owner|propietari|fundador/i.test(e.position || '')) || emails.sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
  if (!pick) return reply(200, { found: false, costUsd: 0 });
  const contact = [pick.first_name, pick.last_name].filter(Boolean).join(' ') || undefined;
  return reply(200, { found: true, email: pick.value, contact, phone: pick.phone_number || null, costUsd: 0 });""",
    },
    "enrich-cascada": {
        "name": "labs24k · Enriquecimiento en cascada (web → Hunter)",
        "path": "labs24k-enrich-cascada",
        "doc": "Enriquecimiento en cascada. 1) Lee la web de la empresa (inicio, contacto y aviso legal) y saca el email y el teléfono publicados, prefiriendo direcciones genéricas (info@, contacto@), que son las que se pueden usar en España. 2) Si no hay, prueba Hunter. Sin coste en el primer paso.",
        "config": """const CONFIG = {
  TOKEN: '',
  HUNTER_API_KEY: '',                           // opcional: https://hunter.io/api-keys (vacío = solo la web)
  HUNTER_URL: 'https://api.hunter.io',
  PATHS: ['/', '/contacto', '/contact', '/aviso-legal'],
  PREFER_GENERIC: true,                         // info@, contacto@… antes que direcciones personales
  ALLOW_PRIVATE_SITES: false,                   // nunca leer direcciones internas (solo para pruebas)
};""",
        "code": r"""
  const site = String(body.website || '').trim();
  // Sin la clase URL (no existe en el entorno de los nodos Code): protocolo, host y puerto a mano
  const m = site.match(/^(?:(https?):\/\/)?([A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:[\/?#]|$)/i);
  if (!m || (/^[a-z]+:\/\//i.test(site) && !/^https?:\/\//i.test(site))) return reply(200, { found: false, costUsd: 0, source: 'none' });
  const host = m[2].toLowerCase();
  const origin = `${(m[1] || 'https').toLowerCase()}://${host}${m[3] ? ':' + m[3] : ''}`;
  const internal = host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':') || /\.(local|internal|lan)$/.test(host);
  if (internal && !CONFIG.ALLOW_PRIVATE_SITES) return reply(200, { found: false, costUsd: 0, source: 'none', reason: 'dirección interna' });
  const domain = host.replace(/^www\./, '');
  const GENERIC = /^(info|contacto|contact|hola|hello|admin|administracion|oficina|recepcion|clinica|reservas|citas|comercial|ventas|atencion|secretaria|despacho|consultas)[.@_-]?/i;
  const JUNK = /(\.(png|jpe?g|gif|svg|webp)$)|sentry|wixpress|example\.|@2x|u00/i;
  const emails = new Map();
  let phone = null, read = 0, lastError = null;
  for (const p of CONFIG.PATHS.slice(0, 5)) {
    let html = '';
    try {
      const page = await http({ method: 'GET', url: origin + (p.startsWith('/') ? p : '/' + p), json: false, timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; labs24k-enrich)' } });
      html = (typeof page === 'string' ? page : (typeof Buffer !== 'undefined' && Buffer.isBuffer(page)) ? page.toString('utf8') : JSON.stringify(page || '')).slice(0, 400000);
      read++;
    } catch (e) { lastError = String((e && e.message) || e).slice(0, 200); continue; }
    const text = html.replace(/&#64;|&commat;|\s?\[at\]\s?|\s?\(at\)\s?/gi, '@');
    for (const m of text.matchAll(/(?:mailto:)?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24})/g)) {
      const e = m[1].toLowerCase().replace(/^mailto:/, '');
      if (!JUNK.test(e)) emails.set(e, (emails.get(e) || 0) + 1);
    }
    if (!phone) {
      const tel = html.match(/href=["']tel:([+\d\s().-]{6,})["']/i) || text.match(/(?:\+34[\s.-]?)?[6789]\d{2}[\s.-]?\d{2,3}[\s.-]?\d{2,3}[\s.-]?\d{0,3}/);
      if (tel) phone = (tel[1] || tel[0]).trim().slice(0, 30);
    }
    if ([...emails.keys()].some((e) => e.endsWith('@' + domain) && GENERIC.test(e))) break;
  }
  const rank = (e) => (e.endsWith('@' + domain) ? 0 : 2) + (CONFIG.PREFER_GENERIC && GENERIC.test(e) ? 0 : 1);
  const best = [...emails.keys()].sort((a, b) => rank(a) - rank(b) || emails.get(b) - emails.get(a))[0];
  if (best) return reply(200, { found: true, email: best, phone, generic: GENERIC.test(best), source: 'web', costUsd: 0 });
  if (CONFIG.HUNTER_API_KEY) {
    const r = await http({ method: 'GET', url: `${CONFIG.HUNTER_URL}/v2/domain-search`, qs: { domain, limit: 10, api_key: CONFIG.HUNTER_API_KEY } });
    const list = (r.data && r.data.emails) || [];
    const generic = list.find((e) => e.type === 'generic' || GENERIC.test(e.value || ''));
    const pick = (CONFIG.PREFER_GENERIC && generic) || list.sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
    if (pick) {
      const contact = [pick.first_name, pick.last_name].filter(Boolean).join(' ') || undefined;
      return reply(200, { found: true, email: pick.value, contact, phone: phone || pick.phone_number || null, generic: pick === generic, source: 'hunter', costUsd: 0.01 });
    }
  }
  return reply(200, { found: !!phone, phone, source: phone ? 'web' : 'none', pagesRead: read, error: lastError, costUsd: 0 });""",
    },
    # ------------------------------------------------------------------ CALENDARIO
    "calendar-calcom": {
        "name": "labs24k · Calendario (Cal.com)",
        "path": "labs24k-calendar",
        "doc": "Agenda. La plataforma envía {leadId, email, contact, company}; se reserva el primer hueco libre del tipo de evento.",
        "config": """const CONFIG = {
  TOKEN: '',
  CALCOM_API_KEY: 'cal_live_xxx',               // Cal.com → Settings → Developer → API keys
  EVENT_TYPE_ID: 123456,                        // id del tipo de evento (p. ej. «Auditoría de 15 min»)
  TIME_ZONE: 'Europe/Madrid',
  DAYS_AHEAD: 7,                                // buscar huecos en los próximos N días
  MIN_HOURS_AHEAD: 20,                          // no reservar con menos de N horas de margen
  BASE_URL: 'https://api.cal.com',
};""",
        "code": r"""
  if (!body.email) return reply(200, { booked: false, slot: null, reason: 'sin email' });
  const now = Date.now();
  const start = new Date(now + CONFIG.MIN_HOURS_AHEAD * 3600e3);
  const end = new Date(now + CONFIG.DAYS_AHEAD * 86400e3);
  const slots = await http({
    method: 'GET', url: `${CONFIG.BASE_URL}/v2/slots`,
    headers: { Authorization: `Bearer ${CONFIG.CALCOM_API_KEY}`, 'cal-api-version': '2024-09-04' },
    qs: { eventTypeId: CONFIG.EVENT_TYPE_ID, start: start.toISOString(), end: end.toISOString(), timeZone: CONFIG.TIME_ZONE },
  });
  const first = Object.values(slots.data || {}).flat().map((s) => s.start).filter(Boolean).sort()[0];
  if (!first) return reply(200, { booked: false, slot: null, reason: 'sin huecos' });
  const b = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/v2/bookings`,
    headers: { Authorization: `Bearer ${CONFIG.CALCOM_API_KEY}`, 'cal-api-version': '2024-08-13' },
    body: { start: first, eventTypeId: CONFIG.EVENT_TYPE_ID,
      attendee: { name: body.contact || body.company || 'Contacto', email: body.email, timeZone: CONFIG.TIME_ZONE, language: 'es' },
      metadata: { leadId: String(body.leadId || '') } },
  });
  const ok = b.status === 'success' || !!(b.data && (b.data.uid || b.data.id));
  return reply(200, { booked: ok, slot: ok ? (b.data?.start || first) : null });""",
    },
    # ------------------------------------------------------------------ VOZ
    "voice-vapi": {
        "name": "labs24k · Agente de voz (Vapi)",
        "path": "labs24k-voice",
        "doc": "Voz. La plataforma envía {leadId, phone, contact, company, script}; Vapi hace la llamada. El resultado vuelve con el flujo «Resultado de llamada (Vapi)».",
        "config": """const CONFIG = {
  TOKEN: '',
  VAPI_API_KEY: 'xxxxxxxx',
  ASSISTANT_ID: 'asst_xxx',                     // asistente de Vapi (debe presentarse como IA al empezar)
  PHONE_NUMBER_ID: 'pn_xxx',                    // número de salida en Vapi
  BASE_URL: 'https://api.vapi.ai',
};""",
        "code": r"""
  if (!body.phone) return reply(400, { error: 'Falta el teléfono' });
  const r = await http({
    method: 'POST', url: `${CONFIG.BASE_URL}/call`,
    headers: { Authorization: `Bearer ${CONFIG.VAPI_API_KEY}` },
    body: { assistantId: CONFIG.ASSISTANT_ID, phoneNumberId: CONFIG.PHONE_NUMBER_ID,
      customer: { number: String(body.phone).replace(/[^+0-9]/g, ''), name: body.contact || body.company || undefined },
      assistantOverrides: { variableValues: { company: body.company || '', contact: body.contact || '', script: body.script || '' } },
      metadata: { leadId: String(body.leadId || '') } },
  });
  return reply(200, { ok: true, callId: r.id || null });""",
    },
    "voice-vapi-result": {
        "name": "labs24k · Resultado de llamada (Vapi → plataforma)",
        "path": "labs24k-voice-result",
        "doc": "Recibe el informe de fin de llamada de Vapi (Server URL) y lo envía a la plataforma como evento «call».",
        "config": """const CONFIG = {
  TOKEN: '',                                    // vacío: Vapi no envía Bearer; usa VAPI_SECRET si lo configuras en Vapi
  VAPI_SECRET: '',                              // «Server URL secret» de Vapi (cabecera x-vapi-secret)
  PLATFORM_EVENTS_URL: 'https://www.labs24k.com/api/webhooks/wXXXX/events', // Ajustes → Conexiones → Webhooks entrantes
  PLATFORM_SECRET: 'xxxxxxxx',                  // secreto de los webhooks entrantes del espacio
};""",
        "code": r"""
  if (CONFIG.VAPI_SECRET && h['x-vapi-secret'] !== CONFIG.VAPI_SECRET) return reply(401, { error: 'No autorizado' });
  const msg = body.message || body;
  if (msg.type !== 'end-of-call-report') return reply(200, { ignored: msg.type || 'desconocido' });
  const leadId = msg.call?.metadata?.leadId || msg.metadata?.leadId;
  if (!leadId) return reply(200, { ignored: 'sin leadId' });
  const s = msg.analysis?.structuredData || {};
  const ended = String(msg.endedReason || '');
  // El asistente de Vapi debe rellenar structuredData.outcome: interested | not_interested | objection | do_not_call
  let outcome = ['interested', 'not_interested', 'objection', 'do_not_call'].includes(s.outcome) ? s.outcome : null;
  if (!outcome) outcome = /no-answer|did-not-answer|voicemail|busy|failed/i.test(ended) ? 'no_answer' : 'not_interested';
  const event = { type: 'call', leadId, outcome, ...(outcome === 'objection' && s.objection ? { objection: String(s.objection).slice(0, 300) } : {}) };
  await http({ method: 'POST', url: CONFIG.PLATFORM_EVENTS_URL, headers: { 'x-webhook-secret': CONFIG.PLATFORM_SECRET }, body: event });
  return reply(200, { forwarded: event });""",
    },
    # ------------------------------------------------------------------ EVENTOS ENTRANTES
    "events-resend": {
        "name": "labs24k · Rebotes, quejas y respuestas → plataforma",
        "path": "labs24k-events",
        "doc": "Reenvía a la plataforma los rebotes y quejas de Resend (webhooks de Resend) y las respuestas de los leads (desde cualquier buzón/parser que haga POST {from, text}).",
        "config": """const CONFIG = {
  TOKEN: '',
  PLATFORM_EVENTS_URL: 'https://www.labs24k.com/api/webhooks/wXXXX/events',
  PLATFORM_SECRET: 'xxxxxxxx',
  // Palabras que indican baja o rechazo en una respuesta
  OPT_OUT: ['baja', 'no me escrib', 'no estoy interesad', 'eliminad', 'unsubscribe', 'stop'],
};""",
        "code": r"""
  const send = (event) => http({ method: 'POST', url: CONFIG.PLATFORM_EVENTS_URL, headers: { 'x-webhook-secret': CONFIG.PLATFORM_SECRET }, body: event });
  const email = (v) => String(Array.isArray(v) ? v[0] : v || '').replace(/^.*<([^>]+)>.*$/, '$1').trim().toLowerCase();
  let event = null;
  // Webhooks de Resend: { type: 'email.bounced' | 'email.complained', data: { to: [...] } }
  if (body.type === 'email.bounced') event = { type: 'bounce', email: email(body.data?.to) };
  else if (body.type === 'email.complained') event = { type: 'spam', email: email(body.data?.to) };
  // Respuesta de un lead: { from, text } (Gmail/IMAP en n8n, Postmark/Mailgun inbound, etc.)
  else if (body.from && (body.text || body.subject)) {
    const t = `${body.subject || ''} ${body.text || ''}`.toLowerCase();
    const optOut = CONFIG.OPT_OUT.some((w) => t.includes(w));
    // El texto viaja a la plataforma: el Analista de interés decide si es un interesado listo
    event = optOut ? { type: 'unsubscribe', email: email(body.from) }
      : { type: 'reply', email: email(body.from), positive: true, subject: String(body.subject || '').slice(0, 500), text: String(body.text || '').slice(0, 10000) };
  }
  if (!event || !event.email) return reply(200, { ignored: true });
  await send(event);
  return reply(200, { forwarded: event });""",
    },
}


def code_node(flow: dict) -> str:
    return "\n".join([
        "// ═════════ CONFIGURA AQUÍ ═════════",
        flow["config"],
        "// ══════════════════════════════════",
        "",
        COMMON_HEAD,
        flow["code"].strip("\n"),
        COMMON_TAIL,
    ])


def workflow(key: str, flow: dict) -> dict:
    ids = {k: str(uuid.uuid5(uuid.NAMESPACE_URL, f"labs24k/{key}/{k}")) for k in ("wh", "code", "resp", "whid", "wf")}
    return {
        "name": flow["name"],
        "nodes": [
            {"id": ids["wh"], "name": "Webhook", "type": "n8n-nodes-base.webhook", "typeVersion": 2, "position": [0, 0],
             "webhookId": ids["whid"],
             "parameters": {"httpMethod": "POST", "path": flow["path"], "responseMode": "responseNode", "options": {}}},
            {"id": ids["code"], "name": "Procesar", "type": "n8n-nodes-base.code", "typeVersion": 2, "position": [260, 0],
             "parameters": {"mode": "runOnceForAllItems", "language": "javaScript", "jsCode": code_node(flow)}},
            {"id": ids["resp"], "name": "Responder", "type": "n8n-nodes-base.respondToWebhook", "typeVersion": 1.1, "position": [520, 0],
             "parameters": {"respondWith": "json", "responseBody": "={{ JSON.stringify($json.body) }}",
                            "options": {"responseCode": "={{ $json.status }}"}}},
            {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"labs24k/{key}/note")), "name": "Instrucciones", "type": "n8n-nodes-base.stickyNote",
             "typeVersion": 1, "position": [0, -240],
             "parameters": {"width": 680, "height": 200, "content": f"## {flow['name']}\n{flow['doc']}\n\n1. Edita el bloque **CONFIG** del nodo «Procesar».\n2. Activa el flujo y copia la *Production URL* del Webhook.\n3. Pégala en la plataforma (Ajustes → Conexiones) y pulsa **Probar**."}},
        ],
        "connections": {
            "Webhook": {"main": [[{"node": "Procesar", "type": "main", "index": 0}]]},
            "Procesar": {"main": [[{"node": "Responder", "type": "main", "index": 0}]]},
        },
        "settings": {"executionOrder": "v1", "timezone": "Europe/Madrid", "saveDataSuccessExecution": "none"},
        "pinData": {},
        "id": ids["wf"].replace("-", "")[:16],
        "active": False,
        "meta": {"templateCredsSetupCompleted": True},
    }


if __name__ == "__main__":
    for key, flow in FLOWS.items():
        (OUT / f"{key}.json").write_text(json.dumps(workflow(key, flow), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"✓ {key}.json → POST /webhook/{flow['path']}")
