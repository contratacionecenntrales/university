# Fase 2 · Captación sin depender del email en frío

En España, el email comercial en frío necesita consentimiento previo (LSSI art. 21). La fase 2 añade los
motores que traen interesados **que ya han pedido que les contactes**:

- páginas por sector y ciudad;
- un formulario con consentimiento;
- referidos.

También añade un enriquecimiento que prioriza direcciones genéricas y mide cuánto cuesta cada interesado en
cada motor, para saber dónde poner el dinero.

## 1. Páginas por sector y ciudad (SEO programático)

![Página de clínica dental en Gijón](fase2-pagina-sector-ciudad.png)

- **Qué hay:** una página por sector y municipio en `/oficina-virtual/<sector>/<ciudad>`. Son unas 2.200
  (12 sectores × unos 190 municipios), más el índice `/oficina-virtual`.
- **Contenido de cada página:**
  - el gancho, los dolores y las preguntas frecuentes del sector, aplicados a la ciudad;
  - una **calculadora de llamadas perdidas**, con supuestos editables por sector;
  - el **formulario de auditoría gratuita**;
  - enlaces al mismo sector en otras ciudades de la provincia.
- **Para los buscadores:** `sitemap.xml` incluye todas las páginas y `robots.txt` deja fuera `/app`, `/admin`,
  `/api` y los formularios.
- **Activar el formulario de estas páginas:**
  1. Entra en el espacio real de labs24k.
  2. En Ajustes → Empresa → **Captación entrante**, copia la clave.
  3. Ponla en `PUBLIC_FORM_KEY` del `.env` y reinicia.

  Sin la clave, las páginas se ven, pero el formulario aparece como «no activo».

## 2. Formulario de auditoría de cada empresa

![Tarjeta de captación entrante](fase2-captacion.png)

Cada espacio real tiene su formulario en `/f/<clave>`. La tarjeta **Captación entrante** da el enlace y el
código `<iframe>` para pegarlo en su web, en la firma, en los anuncios o en Google Business.

**Qué se guarda de quien lo rellena:**
- Marca una casilla de consentimiento con el nombre de la empresa responsable.
- El lead guarda `consent`, `consentAt`, el texto aceptado y la página de origen. Esa es la prueba de la base
  legal.
- Llega como **interesado entrante** (`engine: contenido`). No recibe la secuencia en frío: el Archivista lo
  pasa directo a 🔥 Interesados, con el mensaje y la cifra de la calculadora.
- Si ya existía (o se había dado de baja), se actualiza ese mismo lead con el nuevo consentimiento, en lugar
  de duplicarlo.

**Antispam:**
- un campo trampa invisible;
- un tiempo mínimo de rellenado de 2,5 s;
- un límite por IP (`PUBLIC_FORM_PER_IP_10MIN`, 5 por defecto) y por formulario.

A los bots se les responde igual que a una persona, para no darles pistas.

## 3. Referidos reales

- Al marcar un interesado como **Ganado**, el cliente recibe un código de recomendación.
- En su ficha aparece su enlace (`/f/<clave>?ref=<código>`), con botones para copiarlo y para preparar un
  mensaje de WhatsApp.
- Quien entra por ese enlace llega como **referido** (`referredBy`), que cuenta como relación previa.
- Los referidos suman en el contador del negocio.

## 4. Enriquecimiento en cascada (n8n)

Plantilla: `n8n/plantillas/enrich-cascada.json`, en `/webhook/labs24k-enrich-cascada`.

1. **Lee la web de la empresa:** la portada, `/contacto`, `/contact` y `/aviso-legal`. Saca el email y el
   teléfono publicados. Entiende `&#64;` y `[at]`, y descarta imágenes y direcciones de terceros.
   - Prefiere **direcciones genéricas del propio dominio** (info@, contacto@…), que son las únicas a las que
     se puede escribir en España con la autorización expresa.
   - Este paso es gratis.
2. **Si no hay email, prueba Hunter**, solo si pones `HUNTER_API_KEY`. También ahí prefiere las genéricas.
3. **Si no encuentra nada, lo dice:** devuelve `found: false` con las páginas leídas y el último error. No se
   inventa nada.

No lee direcciones internas (localhost, IP o `.local`), salvo que actives `ALLOW_PRIVATE_SITES`, que es solo
para pruebas.

## 5. Coste por interesado por motor

![Motores de captación](fase2-motores.png)

En **💰 Negocio → Motores de captación**, cada motor muestra sus datos de los últimos 30 días:

| Columna | Qué cuenta |
|---|---|
| Leads | Leads nuevos |
| Interesados | Entregados a una persona, respuestas con interés o reuniones |
| Visitas | Visitas o reuniones |
| Clientes | Clientes ganados |
| Gasto/mes | Lo escribes tú (anuncios, datos, herramientas) |
| €/interesado y €/cliente | Calculados con tu gasto |

Los motores son: contacto en frío, web y auditoría gratuita, referidos y anuncios.

Con dos o más motores medidos (al menos 3 interesados cada uno), el panel dice hacia dónde mover el
presupuesto. Es el criterio de paso de la fase 2: **coste por reunión medido en cada canal**.

API: `PATCH /api/policy` con `{ "acquisition": { "monthlySpendEur": { "frio": 300, "contenido": 60 } } }`.
Se fusiona con los valores que ya había.

## Pendiente (siguiente iteración)

- **Anuncios en Google y TikTok.** Necesitan cuentas y claves de esas plataformas; el módulo de Meta Ads ya
  existe. Mientras tanto, los leads de anuncios que lleguen por webhook con fuente `meta…`, `google-ads…` o
  `tiktok…`, o con `engine: "anuncios"`, ya se atribuyen a su motor.

## Pruebas

| Comando | Qué prueba |
|---|---|
| `npx vitest run tests/phase2.test.ts` | Páginas, calculadora, validación del formulario, consentimiento, referidos y atribución |
| `npm run test:integration` (`tests/integration/inbound.test.ts`) | Formulario público con bots y límite por IP; envío real en el navegador; páginas, sitemap, robots y gasto por motor |
| `npm run test:n8n` | Enriquecimiento en cascada con n8n real: email genérico de la web y paso a Hunter |
