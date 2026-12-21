# Plantillas de n8n — conecta tus canales en 10 minutos

Cada plantilla es un flujo de n8n listo para importar que hace de «puente» entre la plataforma y un
proveedor. Todas funcionan igual:

```
Plataforma ──POST──▶ Webhook ──▶ Procesar (comprueba el token, llama al proveedor) ──▶ Responder
```

Probadas con **n8n 2.48** real (Docker) de extremo a extremo: `cd office && npm run test:n8n`.

| Plantilla | Canal en la plataforma | Proveedor | Ruta del webhook |
|---|---|---|---|
| `leads-google-places.json` | Fuentes de leads | Google Places API (New) | `/webhook/labs24k-leads` |
| `leads-apify.json` | Fuentes de leads (alternativa) | Cualquier actor de Apify | `/webhook/labs24k-leads-apify` |
| `leads-campana.json` | Fuentes de leads (**cualquier campaña**: la plataforma le pasa búsquedas y municipios; no se toca al cambiar de campaña) | Google Places API (New) | `/webhook/labs24k-leads-campana` |
| `leads-asturias.json` | Fuentes de leads (campaña Asturias: 30 municipios × 12 sectores, sin repetir) | Google Places API (New) | `/webhook/labs24k-leads-asturias` |
| `enrich-hunter.json` | Enriquecimiento | Hunter.io | `/webhook/labs24k-enrich` |
| `enrich-cascada.json` | Enriquecimiento en cascada | La web de la empresa (gratis) y, si no, Hunter.io; prefiere info@/contacto@ | `/webhook/labs24k-enrich-cascada` |
| `email-resend.json` | Email | Resend | `/webhook/labs24k-email` |
| `calendar-calcom.json` | Calendario | Cal.com (API v2) | `/webhook/labs24k-calendar` |
| `voice-vapi.json` | Voz / telefonía | Vapi | `/webhook/labs24k-voice` |
| `voice-vapi-result.json` | (vuelta) resultado de llamadas | Vapi → plataforma | `/webhook/labs24k-voice-result` |
| `events-resend.json` | (vuelta) rebotes, quejas y respuestas | Resend / tu buzón → plataforma | `/webhook/labs24k-events` |

## Paso a paso

1. **Importa** en n8n: *Workflows → Import from file* (una por canal que vayas a usar).
2. Abre el nodo **Procesar** y rellena el bloque `CONFIG` del principio:
   - `TOKEN`: el mismo valor que pongas en la plataforma en *Ajustes → Conexiones → Token de salida*
     (recomendado: así nadie más puede usar tu webhook).
   - Las claves del proveedor (Resend, Google, Hunter, Cal.com, Vapi, Apify).
3. **Activa** el flujo y copia la **Production URL** del nodo Webhook.
4. En la plataforma, *Ajustes → Conexiones*: pega la URL en su canal, guarda y pulsa **Probar**.
   La prueba envía `X-Connection-Test: 1` y el flujo responde sin llamar al proveedor (no gasta nada).

## Flujos de vuelta (eventos)

Los resultados que llegan después (rebotes, respuestas, llamadas) vuelven a la plataforma por tus
**webhooks entrantes** (*Ajustes → Conexiones → Webhooks entrantes*). En `events-resend.json` y
`voice-vapi-result.json` rellena `PLATFORM_EVENTS_URL` y `PLATFORM_SECRET` con esos datos.

- **Resend**: en *Resend → Webhooks* añade la URL de `labs24k-events` con los eventos `email.bounced` y
  `email.complained`. Los rebotes descalifican el lead y las quejas lo dan de baja.
- **Respuestas de los leads**: cualquier flujo que lea tu buzón (nodo *Gmail Trigger* o *Email Trigger
  (IMAP)*) y haga `POST {from, subject, text}` a `labs24k-events`. Si la respuesta pide la baja
  («baja», «no me escribáis»…), se da de baja; si no, cuenta como respuesta. Con la campaña de
  Asturias, el **texto** de la respuesta lo lee el Analista de interés ([guía](../../docs/CAMPANA-ASTURIAS.md)).
- **Vapi**: en tu asistente, pon como *Server URL* la de `labs24k-voice-result` y define en
  *Analysis → Structured data* un campo `outcome` con uno de: `interested`, `not_interested`,
  `objection`, `do_not_call` (y `objection` con el texto si aplica). Sin él, se deduce del motivo de fin.
  El asistente debe **presentarse como IA** al empezar la llamada (Ley de IA de la UE).

## Contratos (por si conectas otro proveedor)

| Canal | La plataforma envía | Espera de vuelta |
|---|---|---|
| Fuentes de leads | `{source, max}` | `{leads: [{company, sector?, city?, phone?, website?, email?, contact?}]}` |
| Enriquecimiento | `{company, website, city}` | `{found, email?, contact?, phone?, employees?}` |
| Email / WhatsApp | `{channel, leadId, to, subject?, body, variantId}` | `{status: "queued"\|"delivered"\|"bounced"}` |
| Calendario | `{leadId, email, contact, company}` | `{booked, slot}` |
| Voz | `{leadId, phone, contact, company, script}` | `2xx` (el resultado llega después como evento `call`) |
| CRM | `{event, lead}` | `2xx` |

Eventos entrantes (`POST /api/webhooks/<espacio>/events`, cabecera `x-webhook-secret`):
`{type: "reply"|"bounce"|"spam"|"unsubscribe"|"call"|"meeting"|"payment"|"churn", leadId? | email?, ...}`.

## Mantenimiento

Las plantillas se generan con `python3 n8n/plantillas/generar.py` (una sola fuente para todas).
Edita el generador y vuelve a ejecutarlo; la prueba `tests/n8n-templates.test.ts` comprueba que los
`.json` están al día.
