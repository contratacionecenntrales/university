# Agencia IA autónoma — Jarvis + agentes especialistas

Sistema para operar una agencia B2B (España) con agentes de IA (Claude): **autónomo en la
ejecución, con guardrails en código y aprobación humana en lo crítico**.

Líneas de negocio incluidas en el catálogo: automatizaciones/IA, agentes de voz, webs/CRM,
marketing/auditorías y oficinas virtuales.

```
                     [ JARVIS · orquestador ]
       métricas · memoria · experimentos · asignación · presupuesto IA
                               │
                ┌──── MOTOR DE POLÍTICAS (config/policies.yaml) ────┐
                ▼                    ▼                              ▼
          [ CAPTACIÓN ]        [ COMERCIAL ]                 [ OPERACIONES ]  [ FINANZAS ]
          ingesta, limpieza,   correos, respuestas,          proyecto,        facturas,
          dedupe, scoring      presupuestos PDF              checklist, KYC   cobros, alertas
                               │
             Postgres/Supabase (fuente de verdad) · registro de cada decisión (agent_runs)
                               │
               PANEL (aprobaciones + KPIs + "Pregunta a Jarvis")  ·  n8n (cron, webhooks, IMAP)
```

## Puesta en producción

- **Despliegue paso a paso** (VPS + Docker + HTTPS + copias): [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md).
  `cp .env.prod.example .env` → rellenar → `docker compose up -d --build`.
- **Campaña Asturias** (oficinas virtuales con IA, «solo te paso los interesados»): [`docs/CAMPANA-ASTURIAS.md`](docs/CAMPANA-ASTURIAS.md).
- **Campaña España** (cualquier comunidad y sector, reglas legales por país, bandidos multibrazo y puntuación que aprende): [`docs/CAMPANA-ESPANA.md`](docs/CAMPANA-ESPANA.md).
- **Fase 2 · Captación sin email en frío** (páginas por sector y ciudad, formulario con consentimiento, referidos, enriquecimiento en cascada y coste por interesado por motor): [`docs/FASE-2-CAPTACION.md`](docs/FASE-2-CAPTACION.md).
- **Fase 3 · Piloto automático** (director con objetivo semanal y límites, parada de emergencia, días sin intervenir, análisis de llamadas, retención y ventas extra, aprendizaje anónimo entre empresas): [`docs/FASE-3-PILOTO-AUTOMATICO.md`](docs/FASE-3-PILOTO-AUTOMATICO.md).
- **Integración continua**: `.github/workflows/ci.yml` (Python, tipos, unitarias con PostgreSQL, build,
  integración y navegador, imágenes Docker; plantillas de n8n con n8n real bajo demanda).
- **Plantillas de n8n por canal** (email, leads, enriquecimiento, calendario, voz y eventos de vuelta):
  [`n8n/plantillas/README.md`](n8n/plantillas/README.md).

## Plataforma SaaS multiempresa — `office/`

Producto listo para vender a empresas: web comercial, alta con prueba de 14 días, un espacio de datos
por empresa (real o de demostración), equipo con roles, conexiones cifradas, facturación con Stripe,
consola de plataforma, auditoría y RGPD. Detalles en [`office/README.md`](office/README.md#plataforma-saas-multiempresa-para-vender-a-empresas).

![Web comercial](docs/saas-landing.png)

## Oficina Virtual Autónoma (Next.js) — `office/`

Aplicación independiente en Next.js + TypeScript + Tailwind, con 20 agentes, Shared Brain, Director,
Autonomy Engine y Lead Vault. Funciona en modo simulación sin claves, y en modo real con Claude y
webhooks. Puede enviar las reuniones agendadas a este backend Python (`AGENCY_API_URL`).
Instrucciones en [`office/README.md`](office/README.md).

![Oficina Next.js](docs/oficina-next.png)

## Agencia de Meta Ads — `modules/meta-ads-agency/`

Módulo de performance de Facebook e Instagram (solo librería estándar de Python, 143 pruebas propias),
conectado al backend y a Jarvis:

- **Analiza** la cuenta: KPIs frente al periodo anterior, qué anuncios **pausar, escalar o iterar** (con el
  motivo), fatiga creativa, POAS y alertas.
- **Laboratorio de oferta** (Ecuación de Valor y oferta Grand Slam de Hormozi) y **hooks**.
- **Planifica** campañas de captación (economía, arquitectura y copies) y las **audita**.
- **Pide crear** la campaña: si pasa la auditoría, queda en la **cola de aprobaciones** (agente «Meta Ads»
  en el panel y en `/oficina`). Solo si una persona la aprueba se crea en Meta, **todo en PAUSA**, y se
  verifica. Si falla sin crear nada, la aprobación sigue pendiente; si falta algo (ID de página o de
  formulario, copies, creatividades), lo dice y guarda el borrador.
- **Autopiloto diario** (n8n, 07:40): mide, pausa perdedores y crea en pausa nuevos hooks, solo si la
  sección `autopilot` de la cuenta lo permite (apagada por defecto).
- **No existe ninguna herramienta para activar campañas ni subir presupuestos**: eso se hace en Ads Manager.

Sin `META_ACCESS_TOKEN` ni cuenta configurada funciona en **modo demo** con datos ficticios.

| Endpoint (`X-API-Key`) | Qué hace |
|---|---|
| `GET /api/meta-ads/status` | Modo demo o real, cuenta y campañas pendientes de aprobar |
| `POST /api/meta-ads/analyze` | Analiza filas de insights (MCP, API o CSV de Ads Manager) o descarga con el token |
| `POST /api/meta-ads/offer` | Auditoría de oferta y hooks |
| `POST /api/meta-ads/plan` · `/validate` | Plan de campaña · auditoría de un spec |
| `POST /api/meta-ads/campaign-request` | Planifica, audita y encola la aprobación (no escribe en Meta) |
| `POST /api/meta-ads/autopilot` | Ciclo diario (solo ejecuta lo que permita la cuenta; en demo nunca) |

Para conectarlo de verdad:
1. Copia `config/account.example.json` a `META_ADS_ACCOUNT` y rellena la cuenta (`act_…`), `page_id`, el píxel,
   el `lead_gen_form_id` del formulario instantáneo, el KPI, los topes de presupuesto y la `offer` (con ella,
   los copies se escriben solos).
2. Define `META_ACCESS_TOKEN` (usuario del sistema con `ads_read`; `ads_management` solo para crear en pausa).

En la oficina Next.js, Jarvis entiende «¿cómo van los anuncios de Meta?» y, con Claude, puede pedir una
campaña. Documentación del módulo: [`modules/meta-ads-agency/README.md`](modules/meta-ads-agency/README.md) e
[`INTEGRACION_JARVIS.md`](modules/meta-ads-agency/INTEGRACION_JARVIS.md).

## Oficina virtual del backend Python (`/oficina`)

![Oficina virtual](docs/oficina-virtual.png)

Mapa isométrico con los agentes repartidos por zonas: **Command**, **Lead Generation**,
**Outreach**, **Calling** y **Cierre y Operaciones**. Todas están conectadas al **Shared Brain**
central. Los estados no son animaciones de adorno: **salen de la actividad real** registrada en
la base de datos y se refrescan cada 4 s.

| Estado | Cuándo aparece |
|---|---|
| Trabajando | el agente ha hecho algo en los últimos 5 min |
| Aprendiendo | el Director está haciendo la revisión, o hay un experimento A/B en marcha |
| Esperando decisión | tiene elementos en la cola de aprobación |
| En pausa | pausa manual, o automática del Director (rebotes/quejas) |
| Sin conectar | puesto sin proveedor (WhatsApp, voz, agenda): visible como hoja de ruta |

- **Inspector**: al hacer clic en un agente se abre su ficha con métricas de los últimos 60 min,
  actividad en vivo, sus decisiones pendientes, las reglas que hereda del Shared Brain, un botón
  de pausar/reanudar y un **chat directo**. Lo que le escribas se puede guardar como regla
  permanente solo para ese agente.
- **Shared Brain**: ICP, ofertas, reglas, scripts, objeciones y aprendizajes del Director. Se
  inyecta en el prompt de cada agente según su ámbito (todos o uno concreto). Desde el panel se
  pueden añadir entradas y activarlas o desactivarlas.
- **Director**: autoprotección. Si los rebotes o las quejas pasan del umbral, pausa el outbound y
  deja en la cola una decisión de "reanudar".
- **Autonomía ganada** (`graduate_after` en `policies.yaml`): tras N aprobaciones humanas
  seguidas sin rechazo, la acción pasa a ser automática. Un solo rechazo reinicia el contador.
  Los límites de importe, KYC e intención (precio/queja/legal) nunca se "ganan".
- **Locks**: los ciclos de n8n no se solapan (`409` si ya hay uno en marcha). Las respuestas que
  llegan con la bandeja en pausa, o que fallan al analizarse, se reintentan en el siguiente ciclo.

## Principios de diseño

| Principio | Dónde está |
|---|---|
| El LLM **nunca inventa precios**: elige SKUs; el importe lo calcula código | `agency/pricing.py`, `config/catalog.yaml` |
| Toda acción externa pasa por **guardrails** (bajas, cuotas, emails personales, rebotes, cooldown) | `agency/guardrails.py` |
| Qué es autónomo y qué requiere humano se decide en un **YAML por fases** | `agency/policy.py`, `config/policies.yaml` |
| La **baja** es determinista, inmediata y definitiva (enlace firmado en cada correo) | `/baja`, `commercial._unsubscribe` |
| **Oficinas virtuales**: KYC obligatorio (Ley 10/2010) antes de activar | `operations.on_quote_accepted` |
| Salidas de Claude **estructuradas** (Pydantic) y con **presupuesto diario** de gasto | `agency/llm.py`, `agents/base.py` |
| **Bucle autodidacta controlado**: prompts versionados, experimentos en lotes pequeños, promoción humana | `agency/prompts.py`, `jarvis.daily_review` |
| `DRY_RUN=true` por defecto: no sale ningún correo hasta que lo decidas | `agency/mailer.py` |

## Fases (cambia `phase` en `config/policies.yaml`)

| Acción | Fase 1 | Fase 2 | Fase 3 |
|---|---|---|---|
| Cualificar leads | auto | auto | auto |
| Primer email / seguimiento | aprobación | auto (con cuota) | auto |
| Responder a un lead | aprobación | aprobación | auto salvo precio/queja/legal |
| Enviar presupuesto | aprobación | auto ≤ 1.500 € 1er año y ≤ 5 % dto. | ídem |
| Emitir factura (cuadra con presupuesto aceptado) | aprobación | auto | auto |
| Arrancar experimento de prompt | aprobación | aprobación | auto |
| Promover prompt, reembolsos, activar oficina virtual, envíos masivos | **siempre humano** | | |

## Puesta en marcha local

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest                                   # 182 pruebas (incluye las 143 del módulo de Meta Ads), sin llamadas reales

# Demo sin coste (respuestas simuladas)
LLM_ENABLED=false python -m agency.cli demo
LLM_ENABLED=false ADMIN_PASSWORD=pw uvicorn agency.api.main:app --reload
# -> http://localhost:8000/oficina  (usuario admin / pw)

# Calculadora de tarifas
python -m agency.cli quote WEB-LANDING OV-CORREO AUT-CHATBOT
```

Con Claude real: `export ANTHROPIC_API_KEY=...` y `LLM_ENABLED=true`. Modelo por defecto:
`claude-opus-5-5` (configurable con `ANTHROPIC_MODEL`), con *fallback* en servidor si una
petición es rechazada por los filtros de seguridad.

## Despliegue en VPS (Docker)

```bash
cp .env.example .env    # rellena claves; deja DRY_RUN=true al principio
docker compose up -d --build
```

- `app` (FastAPI) en `127.0.0.1:8000`, `n8n` en `127.0.0.1:5678`, Postgres+pgvector interno.
- Pon delante un proxy con HTTPS (Caddy/Traefik) para `www.labs24k.com` y `n8n.labs24k.com`.
- ¿Supabase Cloud? Quita el servicio `db` y pon su cadena en `DATABASE_URL`.
- El catálogo y las políticas se montan como volumen: edítalos y reinicia `app`.

## Integración con n8n

Importa `n8n/jarvis-schedules.json` (tick cada 20 min L-V 9-19h + revisión nocturna). Revisa los
nodos al importarlo. Flujos que hay que montar en n8n, todos con la cabecera `X-API-Key`:

| Flujo n8n | Endpoint |
|---|---|
| Captación (Google Places API, directorios, CSV con licencia, formularios inbound) | `POST /api/leads/ingest` `{source, campaign, leads:[{company,email,website,sector,city,...}]}` |
| IMAP: nueva respuesta en el buzón | `POST /api/webhooks/inbound-email` `{from_email, subject, body}` |
| Rebotes/quejas del proveedor SMTP | `POST /api/webhooks/bounce` `{email, kind}` |
| Firma/aceptación del presupuesto | `POST /api/quotes/{id}/accept` |
| Pago recibido (Stripe/banco) | `POST /api/invoices/{id}/paid` |
| Calculadora sin LLM | `POST /api/quotes/preview` |
| KPIs para Telegram/Slack/informes | `GET /api/metrics` |

> Captación: prioriza **APIs y fuentes con licencia**. Si haces scraping, respeta `robots.txt` y los
> términos de uso, limita el ritmo y guarda siempre `source`. Solo emails **corporativos**: los de
> Gmail/Hotmail y similares se descartan automáticamente.

## Estructura

```
agency/
  agents/      prospector · qualifier · commercial · operations · finance · jarvis
  api/         FastAPI + panel (templates/dashboard.html)
  pricing.py   calculadora determinista      policy.py    motor de políticas
  guardrails.py límites y bajas              prompts.py   prompts versionados + experimentos
  llm.py       Claude (salida estructurada, coste, fallback) + FakeLLM
  models.py    leads, mensajes, presupuestos, proyectos, facturas, aprobaciones, auditoría, memoria
  meta_ads.py  puente con el módulo de Meta Ads (cola de aprobación, modo demo)
config/        catalog.yaml (TUS PRECIOS) · policies.yaml (fase y límites)
modules/
  meta-ads-agency/  agencia de Meta Ads (motor, plantillas, agentes de Claude Code, 143 pruebas)
n8n/           flujos importables
tests/         flujo completo de cliente, políticas, tarifas, API, forma de la petición a Claude
```

## Antes de pasar a producción

1. Sustituye los **precios de ejemplo** de `config/catalog.yaml` por tu tarifa real.
2. Revisa `COMPANY_LEGAL_FOOTER` y el texto de base legal con tu asesor (RGPD/LSSI).
3. Usa un **dominio secundario** para outbound con SPF, DKIM y DMARC, y caliéntalo 2-3 semanas.
4. Pasa 2-4 semanas en **fase 1** revisando cada envío y después sube a fase 2.
5. Pon `DRY_RUN=false` solo cuando el panel y los avisos funcionen.

## Hoja de ruta

- Memoria semántica con pgvector (`db/supabase_extras.sql`) + embeddings.
- Avisos y aprobaciones por Telegram (botones aprobar/rechazar que llaman al panel).
- Conectores de los puestos "sin conectar": WhatsApp Business API, proveedor de voz, Cal.com/Google Calendar.
- Agendado automático de reuniones (Cal.com / Google Calendar) desde `meeting_request`.
- Agente de entrega por línea de servicio (plantillas de flujos n8n, alta de agentes de voz).
