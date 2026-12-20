# Oficina Virtual Autónoma — agentes de IA 24/7

Aplicación Next.js (App Router) + TypeScript + Tailwind que **orquesta y visualiza** un equipo de 17
agentes de IA. Trabajan en una oficina isométrica dividida en cuatro departamentos (Command, Lead
Generation, Outreach, Calling) y conectados a una memoria compartida (**Shared Brain**). Un
**Director** audita el rendimiento y un **Autonomy Engine** decide qué se resuelve solo y qué
necesita a un humano.

Funciona de inmediato en **modo simulación**, sin claves ni coste. Para el **modo real** se
conectan Claude y webhooks (n8n, Make, Zapier o tus propios endpoints).

![Oficina virtual](../docs/oficina-next.png)

---

## Plataforma SaaS multiempresa (para vender a empresas)

![Web comercial](../docs/saas-landing.png)

La aplicación es un **SaaS**: cada empresa cliente se registra, tiene su propio espacio de datos, su
equipo con roles, sus conexiones cifradas y su suscripción.

| Qué | Cómo funciona |
|---|---|
| **Web comercial** | `/` (landing), `/pricing`, `/legal/terminos`, `/legal/privacidad` (plantillas a revisar con tu asesor). Marca configurable con `NEXT_PUBLIC_BRAND_NAME`. |
| **Alta y acceso** | `/signup`, `/login`. Contraseñas con scrypt, sesión en cookie HttpOnly + SameSite, límite de intentos, protección CSRF por origen y cabeceras de seguridad. |
| **Espacios de trabajo** | **Real**: empieza vacío, trabaja con datos y canales reales y **nunca simula nada**: si un canal no está conectado, el agente espera y lo dice. **Demostración**: datos simulados para enseñar el producto en ventas, gratis e ilimitado. |
| **Aislamiento** | Un fichero (JSON) o un **esquema de PostgreSQL** por empresa. Nadie accede a un espacio ajeno (404, sin revelar que existe). |
| **Equipo y roles** | Propietario (todo, facturación), Administrador (ajustes y equipo), Operador (decisiones, Jarvis, órdenes), Solo lectura. Invitaciones con enlace de un solo uso. Lo crítico (p. ej. crear campañas en Meta) solo lo aprueba un administrador o el propietario. |
| **Conexiones** | Ajustes → Conexiones: webhooks por canal (fuentes de leads, email, calendario, enriquecimiento, WhatsApp, voz, CRM), IA y Meta Ads, con botón **Probar** (envía `{"test": true}` y la cabecera `X-Connection-Test: 1`). Secretos cifrados con AES-256-GCM y mostrados enmascarados. En producción solo https y nunca direcciones internas (anti-SSRF). |
| **Webhooks entrantes** | Propios de cada empresa: `/api/webhooks/<espacio>/events` y `/leads` con la cabecera `x-webhook-secret` (rotable). |
| **Asistente de alta** | Perfil → canales esenciales (con prueba) → reglas (envíos/día dentro del plan, autonomía, piloto automático). |
| **Planes y facturación** | Starter / Growth / Scale (`src/platform/plans.ts`) con límites de usuarios, envíos diarios y canales. 14 días de prueba. Stripe Checkout y portal de cliente por API REST; webhook firmado e idempotente en `/api/billing/webhook`. Prueba caducada, impago grave o suspensión: se puede leer pero no operar. |
| **Consola de plataforma** | `/admin` para los emails de `PLATFORM_ADMIN_EMAILS`: MRR, empresas, planes, ampliar prueba, suspender y entrar como soporte (queda en la auditoría de la empresa). |
| **Seguridad de las cuentas** | Verificación en dos pasos (app de autenticación, con QR y códigos de recuperación), sesiones abiertas con cierre remoto («Mi cuenta»), verificación del email y recuperación de contraseña por email. `REQUIRE_ADMIN_2FA=1` exige 2FA para la consola. |
| **Uso y límites** | Uso mensual por empresa (coste de IA, envíos, llamadas, leads, reuniones) en Facturación y en la consola. La IA incluida tiene un tope mensual por plan: aviso al 80 % y pausa de los agentes de coste al 100 % (con clave propia no hay tope). |
| **Informes** | Informe semanal por email a los propietarios (reuniones, clientes, caja, MRR, coste por reunión y cuello de botella); desactivable por empresa. |
| **Cumplimiento en llamadas** | Cada llamada empieza con el aviso de que es un asistente de IA y ofrece hablar con una persona (Ley de IA de la UE). |
| **Auditoría y RGPD** | Registro de quién hizo qué; exportación completa de los datos del espacio y baja irreversible con confirmación. |
| **Meta Ads multiempresa** | Cada empresa pone su token y su cuenta publicitaria; el servicio Python (interno, sin estado) analiza y prepara la campaña; la creación es una **decisión crítica** en la bandeja de esa empresa y nace en pausa. |

![Conexiones](../docs/saas-conexiones.png)
![Oficina real sin canales conectados](../docs/saas-oficina-real.png)
![Consola de plataforma](../docs/saas-consola.png)

### Puesta en marcha de la plataforma

```bash
cp .env.example .env      # PLATFORM_SECRET (obligatoria), PLATFORM_ADMIN_EMAILS, PUBLIC_URL, Stripe...
npm ci && npm run build && npm start   # http://localhost:3000
```

En producción sigue [`docs/DESPLIEGUE.md`](../docs/DESPLIEGUE.md): el `docker-compose.yml` de la raíz levanta
plataforma + backend Python + Postgres + n8n + Caddy (HTTPS) + copias diarias. Crea en Stripe los tres precios mensuales y el endpoint
del webhook con los eventos `checkout.session.completed`, `customer.subscription.*` e `invoice.payment_failed`.

**Límites conocidos de esta versión:** un único proceso de servidor (los motores viven en memoria; para
varias réplicas hace falta mover el bucle a un worker y la coordinación a la base de datos); los emails y Stripe se han probado contra servidores simulados.

---

## 💰 Negocio: modelo de dinero (marcos de Hormozi)

![Negocio](../docs/negocio.png)

El sistema no solo mide actividad, mide **dinero**:

- **Escalera de ofertas** (`src/domain/offers.ts`): auditoría gratuita → oferta principal con cuota
  mensual y garantía → **downsell** para quien no llega al precio → **upsell** tras el cierre.
- **Las cuentas:**
  - clientes, caja cobrada y MRR;
  - **LTGP** por cliente (beneficio bruto de toda su vida) y **CAC** (coste de conseguirlo:
    IA + conectores + costes fijos);
  - **LTGP:CAC**, con objetivo de 3:1 o más;
  - meses de recuperación del CAC y caja de 30 días frente al CAC.
- **Cuello de botella:** compara cada etapa del embudo (respuesta, agendado, asistencia, cierre)
  con su referencia, señala UNA restricción y dice qué hacer. Si todo convierte bien, el límite es
  el volumen. El Director lo registra en el Shared Brain cuando cambia.
- **Palancas en los agentes:**
  - **velocidad de respuesta:** primero se llama a quien acaba de responder;
  - **recordatorios** antes de cada reunión (suben la asistencia);
  - **reagendar** una vez a quien no se presenta;
  - **downsell** ante la objeción de precio;
  - **upsell** tras el cierre;
  - **referidos** de cada cliente ganado;
  - **reactivación de la base de datos:** un único mensaje a los leads perdidos "en blando",
    nunca a quien dijo que no ni a quien pidió la baja.
- **Crecimiento y retención** (configurable en ⚙ Autonomía → «Crecimiento»):
  - **lead magnet:** la auditoría gratuita trae leads entrantes que van directos a agendar;
  - **señal para reservar** (opcional): sube la asistencia y se descuenta del alta;
  - **test de oferta** garantía frente a precio: gana la que más **ingresa por oferta presentada**,
    no la que más cierra;
  - **pago anual** (12 meses por el precio de 10): más caja hoy;
  - **testimonios** de clientes sanos que se guardan en el Shared Brain y suben la respuesta en su sector;
  - **salud de cada cliente:** los de peor encaje se desgastan antes; por debajo de 40 se propone una
    llamada de éxito; si se da de baja con garantía en el primer mes se devuelve la cuota;
  - **rendimiento por fuente y por sector** (ingreso por contacto) e **informe semanal** automático de Jarvis.
- En modo real, los cobros y las bajas llegan por webhook (`payment` y `churn` en `/api/webhooks/events`).
- Jarvis responde a «¿cuánto facturamos?», «¿cuál es mi cuello de botella?», «¿qué fuente rinde más?»,
  «clientes en riesgo» e «informe semanal».

- **Meta Ads:** con el backend conectado (`AGENCY_API_URL` y `AGENCY_API_KEY`), Jarvis analiza la cuenta de
  Facebook/Instagram («¿cómo van los anuncios de Meta?») y puede pedir una campaña, que queda pendiente de
  aprobación humana en el backend y se crea en pausa. Sin backend usa la cuenta demo del módulo (avisa de ello).

![Clientes, test de oferta y segmentos](../docs/negocio-clientes.png)
![Segmentos e informe semanal](../docs/negocio-segmentos.png)
![Políticas de crecimiento](../docs/autonomia-crecimiento.png)

## Modo Jarvis (`/jarvis`): asistente por voz

![Modo Jarvis](../docs/jarvis-hud.png)

Pantalla completa con núcleo animado y HUD (rendimiento, embudo, equipo, decisiones, propuestas y
teletipo). Pulsa **Iniciar Jarvis**: te saluda en voz alta con el estado real y queda escuchando.

- **Di «Jarvis, …»** y la orden en la misma frase, o «Jarvis» a secas y la orden después. También
  sirve la barra espaciadora o tocar el núcleo.
- Responde **hablando** (voz en español del navegador) y con subtítulos.
- **«Jarvis, confirmar» / «Jarvis, cancelar»** decide la última propuesta por voz.
- **Se le puede interrumpir:** si está hablando y dices «Jarvis…», se calla y te atiende.
- **«Jarvis, llámame Alex»** personaliza el saludo.
- **Avisos hablados** cuando surge una anomalía o una decisión de riesgo alto.
- Funciona en Chrome y Edge (dictado y voz); en otros navegadores, con teclado (⌨).

## Jarvis: el cerebro con el que hablas

Jarvis es el agente orquestador (en el mapa, en Command) y tiene su consola en la pestaña **🤖 Jarvis**:

- **Te informa con datos reales:** un briefing al abrir y respuestas a «¿cómo vamos?», «¿qué decisiones
  hay?», «¿qué hace el agente de voz?», «¿cómo va el test A/B?» o «busca clínicas en Madrid».
- **Ejecuta órdenes de bajo riesgo:** «lanza 50 ciclos», «activa el piloto automático», «pausa el email»,
  «reanuda el email», «aprueba las de bajo riesgo», «recuerda: no contactar academias los viernes»
  (lo guarda en el Shared Brain).
- **Propone lo arriesgado, nunca lo ejecuta solo:** decisiones de riesgo alto, cambios de política y
  reinicio aparecen como tarjeta con **Confirmar / Cancelar**.
- **Te avisa** cuando surge una anomalía o una decisión de riesgo alto.
- **Voz en español:** dictado con 🎙 y respuestas habladas con 🔊 (Web Speech API del navegador;
  Chrome, Edge y Safari).
- **Sin clave** entiende órdenes concretas con un intérprete local. **Con `ANTHROPIC_API_KEY`**
  (`OFFICE_MODE=live`) razona con Claude y usa las mismas herramientas y salvaguardas
  (`src/jarvis/tools.ts`).

API: `GET /api/jarvis` (briefing y conversación), `POST /api/jarvis {message}` y
`POST /api/jarvis/proposals/:id {approve}`.

## 1. Arquitectura

```
┌───────────────────────────── Navegador (React, cliente) ─────────────────────────────┐
│  TopBar (KPIs, Auto-Pilot, velocidad, filtros)   OfficeMap (SVG isométrico, zoom/pan) │
│  AgentPanel (ficha + chat)   DecisionTray (Decide/Approve/Pick)   Brain/Vault/Autonomía│
│                    ▲ SSE /api/stream (instantánea por tick)   │ fetch (acciones)       │
└────────────────────┼──────────────────────────────────────────┼──────────────────────┘
                     │                                          ▼
┌────────────────────┴──────── Servidor Next.js (Node, un proceso) ─────────────────────┐
│  app/api/*  Route Handlers (validación Zod)                                            │
│        │                                                                               │
│  orchestrator/engine.ts  ── singleton: bucle de ticks, comandos, suscriptores SSE      │
│        ├─ tick.ts        agentes (RUN_ORDER) → respuestas → Director → Autonomía → estados
│        ├─ director.ts    anomalías (caída de respuesta, presupuesto, fuentes), aprendizajes
│        ├─ autonomy.ts    auto-resolución por riesgo, tope de gasto, cambio de día       │
│        ├─ decisions.ts   ejecución de la opción elegida (humano o autonomía)            │
│        └─ context.ts     eventos, costes, locks de leads, decisiones                    │
│  agents/behaviors.ts     comportamiento de los 20 agentes (colas por etapa, capacidad)  │
│  brain/shared-brain.ts   reglas/conocimiento/scripts/aprendizajes con ámbito y prioridad│
│  connectors/             interfaces tipadas · mock (por defecto) · live (Claude/webhooks)│
│  db/store.ts             almacén en memoria con mutex (un único escritor) + guardado    │
│  db/adapters.ts          JSON (por defecto) · PostgreSQL/Supabase · memoria (tests)     │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

**Cómo se comunican las piezas**

1. **Cada tick**, el motor ejecuta a los agentes en orden (de la parte final del embudo hacia el
   principio, para ir vaciando colas). Cada agente toma leads de su etapa con un **lock** (un lead
   nunca lo trabajan dos agentes a la vez), llama a sus **conectores** y deja **eventos**, coste y
   tokens.
2. Los agentes que usan el LLM reciben en el prompt de sistema el bloque del **Shared Brain** que
   les corresponde: entradas activas, por prioridad, filtradas por ámbito (todos o agentes
   concretos).
3. El **Director** (cada N ticks) audita métricas y genera **decisiones**. Entregabilidad y Tests
   A/B también generan decisiones al momento.
4. El **Autonomy Engine** resuelve solo lo de bajo riesgo pasado el periodo de gracia, pausa
   canales degradados y frena el gasto. **Las decisiones críticas nunca se auto-resuelven.**
5. El estado de cada agente (`working`, `idle`, `paused`, `learning`, `needs_decision`) **sale de
   lo que ha hecho en ese tick**. La interfaz lo recibe por **SSE** y lo pinta en el mapa.
6. Todas las mutaciones (ticks y acciones humanas) pasan por `Store.mutate`, que las **serializa**.
   No hay condiciones de carrera.

### Estructura de carpetas

```
office/
├─ src/
│  ├─ domain/        types.ts (todos los tipos) · catalog.ts (zonas, 20 agentes, política, brain semilla)
│  ├─ agents/        behaviors.ts (lógica de cada agente) · schemas.ts (salidas Zod del LLM)
│  ├─ brain/         shared-brain.ts
│  ├─ orchestrator/  engine · tick · director · autonomy · decisions · context · snapshot
│  ├─ connectors/    types · mock · live · index (selección por entorno)
│  ├─ db/            store · adapters (json / postgres / memory)
│  ├─ lib/           sim (RNG, datos realistas) · http · schemas (validación API)
│  ├─ hooks/         useOffice (SSE + sondeo de respaldo)
│  ├─ components/    OfficeMap · TopBar · AgentPanel · DecisionTray · BrainModal · VaultModal · AutonomyModal · ui
│  ├─ app/           page, layout, globals.css, api/*
│  └─ middleware.ts  autenticación básica opcional
├─ tests/            engine.test.ts (Vitest)
└─ scripts/          tick.ts (cron) · reset.ts
```

---

## 2. Esquema de datos

Los tipos completos están en [`src/domain/types.ts`](src/domain/types.ts). Resumen:

| Colección | Campos principales |
|---|---|
| `agents` | id, name, kind, role, zone, position {x,y}, status, currentTask, systemPrompt, baseRules[], capacity, pausedBy/Reason, metrics {tasksTotal, errorsTotal, tokensTotal, costUsdTotal, recent[], kpiLabel/Value}, lastHeartbeat |
| `shared_brain_entries` (`brain`) | id, category `rule│knowledge│learning│script`, title, content, priority 1–5, scope `"all"│agentId[]`, tags, active, updatedBy, timestamps |
| `leads` | id, company, contact, email, phone, sector, city, employees, channel, stage, score, source, variantId, touches, lockedBy/lockUntilTick, history[], metadata |
| `agent_events` (`events`) | id, tick, timestamp, agentId, type, message, payload, costUsd, tokens |
| `decisions` | id, agentId, kind `decide│approve│pick│objection│alert`, title, context, options[{id,label,description,action,recommended}], risk, status `pending│resolved`, resolution {optionId, by `human│autonomy`, note, at} |
| `experiments` | id, name, channel, status, variants[{subject, angle, sent, replies, bounces}], winnerId |
| `sources` | id, name, active, quality, leads, sent, bounces |
| `policy` | autopilot, tickMs, autoResolveMaxRisk, autoResolveAfterTicks, autoPauseDegradedChannels, autoRotateWinners, dailySendCap, dailyBudgetUsd, thresholds{…}, directorEveryTicks |

Etapas de un lead: `sourced → enriched → verified → qualified → contacted → replied → meeting → won`,
con salidas `lost`, `disqualified` y `unsubscribed`. Las bajas y quejas entran en `suppression` y no
se vuelve a contactar a esa persona por ningún canal.

---

## 3. Catálogo de agentes (20)

| Zona | Agente | Qué hace | Genera decisiones |
|---|---|---|---|
| Command | **Director** | Audita métricas cada N ticks: caída de respuesta, presupuesto, fuentes con rebote; escribe aprendizajes; resume con el LLM cada 10 ciclos | Decide / Alert |
| | Estratega | Calcula la respuesta por sector y escribe "Segmentos prioritarios" en el Shared Brain (el Archivista lo usa al puntuar) | — |
| | Investigador | Abre fuentes nuevas, algunas de mala calidad, como en la realidad | — |
| | Analista | Coste por reunión | — |
| Lead Gen | Prospector | Capta empresas de las fuentes activas y quita duplicados por dominio | — |
| | Enriquecedor | Completa contacto, email y teléfono (conector de enriquecimiento) | — |
| | Verificador | Valida emails, descarta personales y bajas | — |
| | Archivista | Puntúa con el ICP y los segmentos prioritarios; custodia el Lead Vault | — |
| Outreach | Copywriter | Crea variantes con el LLM: siempre hay un experimento, y la campeona se enfrenta a una retadora | — |
| | Secuencias Email | Primer contacto y hasta 2 seguimientos, con cuota diaria y espaciado | — |
| | WhatsApp | Solo a leads que ya han respondido (nunca en frío) | — |
| | Entregabilidad | Rebote/spam en ventana deslizante: pausa el email, desactiva la fuente culpable | Decide |
| | Tests A/B | Test z de dos proporciones con muestra mínima | Pick |
| Calling | Agente de voz | Llama a quien respondió o a leads de teléfono con score alto; horario 9–19 en modo real | — |
| | Objeciones | Usa scripts del Shared Brain; si la objeción es nueva, propone una respuesta para guardarla como script | Objeción |
| | Agenda | Reserva en el calendario y avisa al CRM | — |
| | Cierre | Seguimiento tras la reunión; los descuentos siempre necesitan aprobación humana | Approve (riesgo alto) |
| Outreach | Ganchos | Busca un gancho concreto por empresa (sector + municipio + señal) para el primer email de campaña | — |
| Calling | Analista de interés | Lee cada respuesta y la clasifica: listo, pregunta (responde por email), más adelante, no, baja, fuera de oficina | — |
| | Entrega | Prepara la ficha de visita (por qué ahora, propuesta, guion, objeciones) y te la entrega en «🔥 Interesados» | — |

Los prompts y las reglas base de cada agente están en [`src/domain/catalog.ts`](src/domain/catalog.ts).

### Ciclo de aprendizaje real (ejemplos que verás en la simulación)

- Una **objeción nueva** («Nos preocupa la privacidad») crea una decisión. Al aprobarla (o al
  resolverla la autonomía, si es de riesgo bajo) se guarda como script, y la próxima vez el equipo
  la resuelve solo.
- Una **fuente mala** dispara rebotes. Entregabilidad pausa el email y desactiva la fuente. Tú
  decides si reanudar al 50 %, y el Director restaura el 100 % cuando el canal está sano.
- Un **test A/B** con resultado significativo propone la ganadora, que pasa a ser campeona contra
  una nueva retadora. El resultado queda como aprendizaje en el Shared Brain.

---

## 4. Instalación y ejecución

Requisitos: Node 20 o superior.

```bash
cd office
npm install
npm run dev            # http://localhost:3000
```

1. Pulsa **▶ Paso** o **⏩ ×25** para avanzar ciclos, o activa **Auto-Pilot 24/7**.
2. Haz clic en cualquier agente para abrir su ficha. Desde ahí puedes pausarlo o reanudarlo,
   escribirle por chat y guardar la instrucción como regla.
3. Resuelve decisiones en la bandeja inferior. Las marcadas con ★ son la opción recomendada, que la
   autonomía elegirá si nadie decide a tiempo y el riesgo lo permite.
4. Usa **🧠 Shared Brain** para gestionar la memoria, **🗄 Lead Vault** para ver los leads con su
   historial y las fuentes, y **⚙ Autonomía** para ajustar políticas y ver el estado de los
   conectores.

Otros comandos:

```bash
npm run typecheck
npm run build && npm start   # producción
npm run tick -- 10     # 10 ciclos desde la terminal (cron)
npm run reset          # vuelve a los datos semilla (¡borra todo!)
npm run soak           # 5 semillas × 2000 ticks informando de invariantes rotas
```

### Pruebas

| Comando | Qué cubre |
|---|---|
| `npm test` | **186 pruebas** (plataforma SaaS, emails, 2FA, anti-SSRF, uso y límites, plantillas de n8n, modelo de dinero, Meta Ads y PostgreSQL si hay base de datos), incluidas las de Jarvis (intérprete, salvaguardas y bucle real de herramientas con Claude): motor, Shared Brain, decisiones y autonomía; un test de regresión por cada fallo corregido; almacenamiento (JSON en disco, fichero corrupto, migración, concurrencia); conectores reales contra un servidor de webhooks local y el SDK de Claude con `fetch` simulado; y **resistencia**: 6 políticas × 3 semillas × 1.200 ticks comprobando invariantes cada 100 ticks |
| `npm run test:integration` | Compila y arranca el servidor de producción: **13 pruebas de la plataforma SaaS** (aislamiento, roles, real vs demo, conexiones, Stripe, consola y alta completa en el navegador), **pruebas de API** (Jarvis, auth, validación, SSE, decisiones, webhooks con secreto, persistencia tras reiniciar) y **14 E2E en Chromium + 9 del modo Jarvis por voz** (Jarvis por chat y confirmación, mapa, ficha, chat, decisiones, Shared Brain, Lead Vault, autonomía, filtros, zoom/arrastre, móvil, modo claro, cero errores de consola) |
| `TEST_DATABASE_URL=postgresql://… npm run test:postgres` | Adaptador Postgres contra una base real: ida y vuelta (incluidos clientes e informes), archivado, poda, auditoría completa de eventos, reinicio |

Las **invariantes** (`tests/invariants.ts`) definen lo que nunca puede pasar, por ejemplo:
- leads duplicados o atascados sin nadie que los atienda;
- emails a personas dadas de baja;
- decisiones críticas resueltas por la autonomía;
- más de un experimento en curso;
- locks caducados sin liberar;
- un ganado sin ficha de cliente, un MRR que no cuadra con las cuotas activas o un embudo que no es
  monótono (más respuestas que contactos), en total o por fuente y sector.

### Tiempo: simulación frente a modo real

- **Simulación:** el tiempo corre en ticks. Cada `simTicksPerDay` ticks (240 por defecto) empieza un
  "día" nuevo, que reinicia la cuota de envíos y el presupuesto. Los seguimientos, reintentos de
  llamada y cierres se miden en ticks.
- **Modo real:** los plazos son horas reales (`policy.timing`): seguimiento a las 72 h, reintento de
  llamada a las 24 h, cierre 24 h después de la reunión, consulta de fuentes cada 60 min y resumen
  del Director cada 6 h. El día es el de Madrid, y las llamadas solo se hacen de lunes a viernes de
  9 a 19 h. Así, el ritmo del motor no altera el negocio.
- **Archivado:** por encima de `maxActiveLeads` (2.500), los leads **cerrados** más antiguos salen de
  la memoria. Los totales se conservan, la lista de supresión no se toca nunca y en Postgres se
  mueven a `leads_archive`, sin borrarse.

El estado se guarda en `data/office.json`. Para Supabase/Postgres usa `STORAGE_DRIVER=postgres` y
`DATABASE_URL`: las tablas `office_docs` y `office_events` se crean solas.

### Despliegue

- **VPS o contenedor (recomendado):** `npm run build && npm start` detrás de un proxy con HTTPS. El
  piloto automático vive en el proceso del servidor. Ejecuta **una sola instancia**, porque es
  quien escribe el estado.
- **Serverless (Vercel, etc.):** no hay proceso persistente. Programa un cron que llame a
  `POST /api/engine {"action":"tick"}` y usa `STORAGE_DRIVER=postgres`.
- Activa `OFFICE_ADMIN_PASSWORD` para proteger el panel y `WEBHOOK_SECRET` para los webhooks.

---

## 5. Conectar APIs reales

Copia `.env.example` a `.env.local` y pon `OFFICE_MODE=live`. Cada conector pasa a ser real solo si
defines su variable; si no, sigue simulado. El estado de cada uno aparece en ⚙ Autonomía.

| Conector | Variable | Contrato |
|---|---|---|
| LLM | `ANTHROPIC_API_KEY` (+ `ANTHROPIC_MODEL`, por defecto `claude-opus-5-5`) | Salidas estructuradas con Zod. Si Claude rechaza una petición, el servidor la reintenta con otro modelo |
| Fuentes de leads | `LEADS_WEBHOOK_URL` | Recibe `{source,max}` y devuelve `{leads:[{company,email,phone,sector,city,website}]}`. También puedes **empujar** leads a `POST /api/webhooks/leads` |
| Enriquecimiento | `ENRICH_WEBHOOK_URL` | Recibe `{company,website,city}` y devuelve `{contact,email,phone,employees,found}` (Apollo, Hunter, Clearbit…) |
| Email | `EMAIL_WEBHOOK_URL` | Recibe `{to,subject,body,leadId,variantId}` y devuelve `{status}`. El envío lo hace n8n (SMTP, Resend…) |
| WhatsApp | `WHATSAPP_WEBHOOK_URL` | Igual que el email; usa WhatsApp Business API con plantillas aprobadas |
| Voz | `VOICE_WEBHOOK_URL` | Recibe `{leadId,phone,contact,company,script}`. El resultado vuelve a `/api/webhooks/events` |
| Calendario | `CALENDAR_WEBHOOK_URL` | Recibe `{leadId,email,contact,company}` y devuelve `{booked,slot}` (Cal.com, Google Calendar) |
| CRM | `CRM_WEBHOOK_URL` | Recibe `{event,lead}` para `meeting_booked`, `won`, `lost` y `unsubscribed` |
| Backend agencia (Python) | `AGENCY_API_URL` + `AGENCY_API_KEY` | Cuando se agenda una reunión, envía el lead a `POST /api/leads/ingest` del backend Python **en la etapa `reunion`**, para que no reciba un email en frío. Requiere email: los contactos solo telefónicos se quedan en la oficina |

**Desenlaces reales → la oficina** (`POST /api/webhooks/events`, cabecera `x-webhook-secret`):

```json
{ "type": "reply",  "email": "info@empresa.es", "positive": true }
{ "type": "bounce", "leadId": "lead_..." }
{ "type": "spam",   "email": "info@empresa.es" }
{ "type": "unsubscribe", "email": "info@empresa.es" }
{ "type": "call", "leadId": "lead_...", "outcome": "objection", "objection": "Es caro" }
```

**Coste en modo real:** el LLM se usa para crear variantes (dos por experimento, no una por
email), para objeciones nuevas, para el resumen del Director y para el chat. Los emails se generan
con la plantilla de la variante, así que el gasto queda acotado. Además existe el tope
`dailyBudgetUsd`.

### Cumplimiento (España/UE)

Cada lead guarda su `source`. Los emails personales se descartan en frío, las bajas y quejas se
suprimen en todos los canales, WhatsApp solo se usa con leads que ya han respondido, la voz se
presenta como asistente virtual y respeta el horario, y los descuentos requieren humano. Revisa
la base legal (RGPD/LSSI) con tu asesor antes de activar el modo real.

---

## API

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/state` | Instantánea completa |
| GET | `/api/stream` | SSE en tiempo real |
| POST | `/api/engine` | `{action: tick│start│stop│reset, ticks?}` |
| GET/PATCH | `/api/policy` | Políticas de autonomía |
| GET/POST | `/api/agents/:id` | Ficha / `{action: pause│resume}` |
| POST | `/api/agents/:id/command` | `{message, saveAsRule}` |
| GET/POST | `/api/brain` · PATCH/DELETE `/api/brain/:id` | Shared Brain |
| POST | `/api/decisions/:id` | `{optionId, note?}` |
| GET | `/api/leads?stage=&q=` · `/api/leads/:id` | Lead Vault |
| POST | `/api/webhooks/leads` · `/api/webhooks/events` | Entradas reales |
