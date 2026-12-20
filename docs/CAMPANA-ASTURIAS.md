# Campaña «Oficinas virtuales con IA · Asturias»

Los agentes buscan empresas asturianas y escriben a cada una con un gancho propio. Luego leen cada
respuesta y **solo te pasan los interesados reales**, cada uno con su ficha de visita. Tú llamas y vas a
verles. Nadie más les escribe ni les llama una vez que son tuyos.

```
Google Maps (n8n, 30 municipios × 12 sectores)
   → Prospector → Enriquecedor (Hunter) → Verificador → Archivista (ICP)
   → Ganchos (frase propia por empresa) → Secuencias (3 emails: día 0, +4, +7, con baja)
   → respuesta (texto) → Analista de interés
        listo ............ → Entrega: ficha de visita → 🔥 Interesados + email + Jarvis
        pregunta ......... → responde por email (máx. 2 veces; luego te lo pasa)
        más adelante ..... → nutrición (se le reescribe pasado el plazo)
        no interesado .... → descartado
        baja ............. → lista de supresión, nunca más
        fuera de oficina . → sigue la secuencia
```

![Bandeja de interesados](campana-interesados.png)

## Los agentes nuevos

| Agente | Zona | Qué hace |
|---|---|---|
| **Ganchos** | Outreach | Escribe una frase de apertura para cada empresa. Parte de su sector, su municipio y su web (temporada alta, llamadas perdidas, presupuestos sin seguimiento…). Así el email no suena a plantilla. |
| **Analista de interés** | Calling | Lee el texto de cada respuesta y la clasifica. Solo es «listo» si pide una llamada o una visita, pregunta precio o plazos, o da un teléfono. |
| **Entrega** | Calling | Prepara la ficha: qué respondió, por qué ahora, qué proponerle, el gancho que funcionó, el guion de llamada, las objeciones probables y la mejor hora. Te avisa en la oficina, por email y por Jarvis. |

Al aplicar la campaña se pausan el Agente de voz, WhatsApp, Agenda, Cierre y Objeciones, porque ese
trabajo lo haces tú. Puedes reactivarlos desde la ficha de cada agente.

## Puesta en marcha

1. **Ajustes → Empresa → Campaña**: escribe tu firma real (nombre, empresa, teléfono y web; la ley
   obliga a identificarte), elige los envíos al día y pulsa **Aplicar campaña**. Empieza con 20–40.
   En una empresa real, las fuentes de leads pasan a ser los 12 sectores.
2. **n8n**: importa estas plantillas de `n8n/plantillas/` y conéctalas en *Ajustes → Conexiones*:
   - `leads-asturias.json` (Fuentes de leads). Necesitas una clave de Google Places API (New).
     Recorre los 30 municipios y las búsquedas de cada sector, y va pasando de página. Guarda por
     dónde va, así que cada llamada trae empresas nuevas.
   - `enrich-hunter.json` (Enriquecimiento) para encontrar el email y el contacto.
   - `email-resend.json` (Email), desde un **dominio propio verificado** (SPF, DKIM y DMARC).
   - `events-resend.json` para los rebotes y las **respuestas**. Un flujo que lea tu buzón (Gmail
     Trigger o IMAP) tiene que enviar `{from, subject, text}`: sin el texto, el Analista no puede
     leer la respuesta.
3. Pide a Jarvis «¿a quién llamo hoy?» o abre **🔥 Interesados**. En cada ficha marca *Llamado*,
   *Visita agendada* (con fecha), *Ganado*, *Más adelante* (vuelve a nutrición) o *Descartar*, y
   añade notas.

Si cambias los sectores o los municipios en `office/src/campaigns/asturias.ts`, regenera la plantilla:
`cd office && npm run campaign:export`.

## Volumen y entregabilidad

- Usa un dominio secundario (p. ej. `tuempresa-ia.es`) y caliéntalo 2–3 semanas: 10/día, luego 20,
  luego 40. Si hay rebotes o quejas, el agente Entregabilidad pausa el email él solo.
- Si una empresa no tiene web o un email corporativo verificable, mejor no escribirle.
- Con 40 envíos al día y un 3–6 % de respuestas, cuenta con unos 5–10 interesados reales por semana.
  Es una estimación: los datos de verdad saldrán en el panel 💰 Negocio.

## ⚠️ Aviso legal (léelo antes de enviar)

En España, el **art. 21 de la LSSI-CE** prohíbe las comunicaciones comerciales por email que no se
hayan solicitado o autorizado antes, **también entre empresas**. La AEPD sanciona esto con
frecuencia. El RGPD se aplica además cuando el email identifica a una persona (p. ej.
`nombre@empresa.es`).

Para reducir el riesgo:

- **Consulta con un abogado** antes de lanzar la campaña. Esta guía no es asesoramiento legal.
- Mejor si empiezas por canales con base legal más clara: llamada a número de empresa (respetando
  la Lista Robinson), visitas, el lead magnet de la web, eventos y referidos. Usa el email sobre
  todo para responder a quien ya mostró interés.
- Si envías emails: volumen bajo, **solo direcciones genéricas de empresa** (info@, contacto@), te
  identificas con claridad (la firma es obligatoria en la plataforma) y das una **baja en un clic**
  (cada email lleva la línea de baja). Toda baja va a la lista de supresión y se respeta para siempre.
- Guarda el origen de cada dato (la plataforma registra la fuente de cada lead) y atiende las
  solicitudes de acceso o supresión.
