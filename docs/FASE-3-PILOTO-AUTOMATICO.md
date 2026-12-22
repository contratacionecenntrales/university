# Fase 3 · Piloto automático

Objetivo de la fase (del plan «máquina de ventas autónoma»): **una semana entera sin que tengas que intervenir**.
Tú llamas a los interesados y visitas; el sistema se ocupa del resto y solo te pregunta lo que mueve dinero.

![Objetivo, días sin intervenir y parada de emergencia](fase3-objetivo.png)

## 1. Director con objetivo y límites

En **💰 Negocio → 🎯 Objetivo y piloto automático** fijas:

| Campo | Para qué |
|---|---|
| Interesados por semana | La meta. El director mide el ritmo con los últimos 7 días. |
| Máx. € por interesado | Con el gasto mensual que declaras por motor (fase 2). |
| Envíos/día mínimo y máximo | El margen dentro del que puede mover la cuota **sin preguntarte**. |

Cada día (al cambiar de día lógico en la demo, o de día real en modo real) el director:

- **Va por debajo del 80 % del ritmo y el coste es aceptable:** sube la cuota diaria un 25 %, como mucho hasta tu máximo. Si el email en frío está retenido por la ley del país, no fuerza nada y lo deja escrito: entonces el crecimiento depende de la web, los referidos y los anuncios.
- **Hay demasiados interesados sin llamar (o va por encima del 150 %):** baja la cuota para que no se enfríen, sin bajar de tu mínimo.
- **Un motor gasta mucho y su coste por interesado supera 1,5 veces tu máximo:** te **pregunta** con riesgo **alto** (bajar a la mitad, pararlo o mantenerlo). Solo se resuelve sola si tú subes la autonomía a «alto». Cualquiera de las opciones solo baja el gasto, nunca lo sube.
- **Una fuente de leads acumula 40 contactados sin ninguna respuesta:** propone apagarla con riesgo medio.
- **Cada 7 días:** escribe el informe del objetivo en su diario y en el Shared Brain.

Todo queda en el **diario del director** (⚙️ lo hizo solo, ❓ te pregunta, 📈 informe, 🛑 parada, 👤 intervención tuya).

### Días sin intervenir

Es el indicador de la fase. Se reinicia cuando **una persona** resuelve una decisión, pausa o reanuda un agente, cambia la política, aplica una campaña, autoriza el email en frío o pulsa la parada. Llamar a los interesados y apuntar resultados **no** cuenta como intervenir: ese es tu trabajo. Las decisiones que resuelve la autonomía por política tampoco cuentan.

### Parada de emergencia

Un botón: todos los agentes en pausa y el piloto automático apagado. «Reanudar todo» quita solo esa pausa; las pausas que tuvieras con otro motivo siguen. También por API: `POST /api/engine {"action":"emergency_stop"}` y `{"action":"resume_all"}`.

## 2. Análisis de llamadas

![Llamada analizada en la ficha del interesado](fase3-llamada.png)

En cada ficha de **🔥 Interesados** hay un cuadro «Registrar llamada». Pegas la transcripción o tus notas y eliges el resultado: visita, ganado, interesado, más adelante, no o no contesta. Funciona mejor con hablantes («Yo:» / «Cliente:»).

- **Detecta técnicas:** pregunta por las llamadas perdidas, pone el problema en euros, caso de un negocio parecido, prueba o garantía, visita con día y hora, preguntas abiertas, resumen de lo que gana, pedir permiso.
- **Detecta objeciones:** es caro, ya tenemos a alguien, no tengo tiempo, mándame información, tengo que pensarlo, no me fío de la IA.
- **Mide** quién habla más y extrae el siguiente paso.
- **Actualiza la ficha:** el resultado la mueve sola (visita → «Visita agendada», ganado → cliente, etc.).

Con **5 o más llamadas en un sector**, calcula qué técnicas preceden a un «sí». Usa el *lift*: la tasa de «sí» cuando aparece la técnica, dividida entre la tasa media.

- Las que tienen lift ≥ 1,2 y al menos 3 usos se escriben en el Shared Brain como «Guion que funciona: \<sector\>».
- Esas técnicas van **primero en el guion** de las fichas de los nuevos interesados, con una frase literal tuya que funcionó.
- La bandeja muestra el resumen por sector.

Si tu centralita (Aircall, Ringover, Twilio…) puede mandar transcripciones, envíalas al webhook de eventos con `{"type":"call","leadId":"…","text":"<transcripción>","outcome":"interested"}`. Se analizan igual.

**Honestidad:** el análisis es local, por patrones en español y explicable. No necesita IA ni sube tus llamadas a nadie. No transcribe audio: eso lo hace tu centralita o cualquier servicio de voz a texto. Con pocas llamadas, los porcentajes son orientativos.

## 3. Retención y ventas extra

Cada cliente tiene salud (0-100). En modo real se mueve con **señales** que mandas por el webhook de eventos:

```json
{ "type": "signal", "leadId": "lead_…", "signal": "usage", "value": 92 }
```

| Señal | Efecto en la salud |
|---|---|
| `nps` (0-10) | 9-10 suma 10; 0-6 resta 25 |
| `usage` (% de lo previsto en su plan) | La salud se acerca a ese valor |
| `payment_failed` | Resta 30 |
| `ticket` | Resta 10 |
| `login` | Suma 2 |

Cada día se calcula el **riesgo de baja** (0-100) **con motivos**:

- cae 15 puntos o más en una semana;
- pago fallido este mes;
- detractor;
- varias incidencias;
- uso bajo;
- 14 días sin actividad;
- encaje bajo;
- está en sus primeros 45 días.

Así salta **antes** de que la salud llegue a 40.

- **En la demo:** crea la decisión «Cliente en riesgo» (llamada de éxito).
- **En modo real:** crea una **tarea para una persona** y no da al cliente por salvado hasta que apuntas «Hecha».

**Momento de ampliar:** se propone el Pack Crecimiento cuando el cliente cumple todo esto:

- lleva 21 días o más;
- tiene salud 75 o más y riesgo bajo;
- usa el 85 % o más de su plan, o es promotor (NPS 9-10), o dio testimonio;
- no se le ofreció en los últimos 60 días.

Aparece como tarea («Vendida», «No quiere», «No contesta»). «Vendida» suma la caja una sola vez.

## 4. Aprendizaje entre empresas (anónimo)

Cada hora, la plataforma junta lo que aporta cada espacio **real** que comparte:

- envíos y respuestas por **familia de ángulo** (lo que pierde, ahorro, caso parecido, oferta, curiosidad) y sector;
- técnicas de llamada y sus «sí» por sector.

Las demos nunca aportan. Un dato solo se publica si lo respaldan **al menos 3 empresas distintas**, con al menos 100 envíos para un ángulo, o 10 llamadas y 5 usos para una técnica. No viaja ningún nombre, email, texto ni identificador: solo contadores.

Cada espacio usa la red como **punto de partida**:

- **Bandido:** las variantes de la familia que mejor responde en la red reciben un prior de hasta 30 pseudo-envíos. Tus datos propios lo diluyen enseguida.
- **Copywriter y Estratega:** reciben la pista «Lo que funciona en otras empresas» en el Shared Brain.
- **Guion:** si tu sector aún no tiene llamadas propias suficientes, el guion lleva las técnicas que funcionan en otras empresas (🌐).

En **💰 Negocio → 🌐** ves el panel y dos casillas: «Aportar mis cifras» y «Usar la red». El superadministrador puede recalcularla al momento con `POST /api/admin/network`.

> Antes de vender: añade a tus condiciones de servicio que se usan **estadísticas agregadas y anónimas** del rendimiento para mejorar el servicio, con opción de no participar. Por defecto está activado (ambas casillas), y se puede apagar.

## Límites honestos

- El piloto automático **no garantiza ventas**. Optimiza volumen, coste y guion con los datos que hay. Con poco volumen, las decisiones son prudentes y tardan más.
- El director no cambia nada en tus proveedores (Google Ads, Meta…). Cuando te pregunta por gasto, el cambio se aplica allí y aquí queda registrado.
- Las señales de clientes dependen de que tu CRM, tu pasarela de pago o tu producto las manden por webhook. Sin señales, el riesgo solo usa el encaje y lo que apuntas.
- La red empieza vacía: hasta que haya 3 empresas reales por sector no muestra nada.

## Pruebas

- **Unitarias:** `tests/phase3.test.ts`, 16 pruebas (director, días sin intervenir, parada, riesgo alto, llamadas, retención, red k-anónima, prior del bandido).
- **Integración** contra el servidor real: `tests/integration/autopilot.test.ts` (API, webhooks, superadministrador e interfaz con navegador).
