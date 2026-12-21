# Campaña España · Oficinas virtuales con IA

Fase 1 del plan «máquina de ventas»: la misma campaña de Asturias, ahora para **cualquier comunidad y
sector de España**. Además, la oficina cumple las reglas legales de cada país, reparte los envíos entre
variantes con bandidos multibrazo y ajusta la puntuación de los leads según los resultados reales.

## 1. Aplicar la campaña

**Ajustes → Empresa → Campaña**

1. **Comunidades.** Marca una o varias. Si no marcas ninguna, la campaña cubre toda España:
   19 comunidades y ciudades autónomas, las 52 provincias y unos 190 municipios con tejido empresarial.
2. **Sectores.** Por defecto entran todos: clínicas dentales, fisioterapia, veterinarias, gestorías,
   abogados, inmobiliarias, talleres, reformas, industria, hostelería, agroalimentario y academias.
3. **Firma real.** Con nombre, empresa y teléfono. La firma con marcadores sin rellenar se rechaza.
4. **Tope diario de envíos** y **Aplicar**.

Cada combinación tiene un id estable, por ejemplo `espana-oficinas-virtuales:galicia+madrid:asesorias`,
y n8n guarda el avance por campaña. Al cambiar de campaña se empieza desde el primer municipio, sin
mezclar el avance de una campaña con otra.

Los emails hablan de **la provincia del lead** («ayudo a negocios de Toledo…») y nunca de Asturias.
Los ganchos y las objeciones por sector son los mismos que en Asturias.

API: `POST /api/workspace/campaign` con este cuerpo:

```
{ "preset": "espana", "regions": ["madrid", "galicia"], "sectors": ["asesorias"], "signature": "…", "dailySendCap": 30 }
```

`GET` devuelve `{ presets, regions, sectors }`.

## 2. Fuente de leads en n8n (una sola plantilla para cualquier campaña)

Importa `n8n/plantillas/leads-campana.json` y rellena `TOKEN` y `GOOGLE_API_KEY`. Después, apunta la
fuente de leads de la plataforma a `https://n8n.labs24k.com/webhook/labs24k-leads-campana`.

En cada petición, la plataforma envía `{ source, max, campaign: { id, sector, queries, places } }`. El
flujo:

- recorre las búsquedas de cada municipio;
- pide la página siguiente de Google Maps antes de pasar al municipio siguiente;
- no repite empresas.

Al cambiar de campaña no hay que tocar nada en n8n.

## 3. Reglas legales por país (Ajustes → Empresa → Cumplimiento)

| País | Email comercial en frío B2B | Ley |
|---|---|---|
| España, Alemania, Italia, Portugal, Canadá | Necesita consentimiento previo | LSSI art. 21 / UWG / Codice privacy / DL 7/2004 / CASL |
| Francia, EE. UU. | Permitido entre empresas, con baja | CNIL / CAN-SPAM |
| Reino Unido | Solo a direcciones corporativas | PECR |
| Cualquier otro | Se trata como consentimiento | — |

**Comportamiento en modo real** (en la demo no se aplica nada de esto):

- En España, el primer email en frío queda **retenido**. El lead muestra el motivo y la oficina emite una
  alerta. Se libera solo si el titular lo autoriza en Ajustes escribiendo **«ASUMO LA RESPONSABILIDAD»**.
  Esa acción queda en la auditoría y se puede retirar.
- Aun autorizado, **solo se escribe a direcciones genéricas de empresa** (info@, contacto@,
  administracion@…). Las direcciones personales siguen retenidas.
- Quien ya tiene relación con vosotros se puede contactar siempre: los que escribieron, pidieron la
  auditoría, respondieron, dieron su consentimiento o llegaron por referido.
- Las **llamadas con voz de IA** solo se hacen a quien ya tiene relación, en cualquier país.

> Esto es un resumen orientativo, no asesoramiento jurídico. Antes de autorizar el email en frío,
> consulta con tu asesor.
>
> Las alternativas que siempre cumplen son:
> - formulario de auditoría gratuita y anuncios (Meta Ads);
> - referidos;
> - llamadas hechas por una persona;
> - LinkedIn manual.

## 4. Bandidos multibrazo (muestreo de Thompson)

**Cómo se reparten los envíos:**
- Antes, cada variante de asunto y ángulo recibía el 50 % de los envíos hasta el final del A/B.
- Ahora, cada primer email va a la variante que gana en una muestra de su tasa de respuesta (una
  distribución Beta). Lo que funciona recibe más tráfico enseguida y lo dudoso se sigue probando.

**Cuándo se decide la ganadora:**
- El probador A/B calcula la **probabilidad de que cada variante sea la mejor**.
- Decide cuando esa probabilidad llega al **95 %**, con al menos 20 envíos de la ganadora.
- «Ampliar muestra» duplica la muestra total antes de volver a preguntar.

## 5. Puntuación que aprende

Una regresión logística en línea aprende con los resultados reales:

| Resultado | Valor |
|---|---|
| Respuesta con interés | 1 |
| «No», baja, o secuencia agotada sin respuesta | 0 |

- Usa como rasgos el sector, el municipio, el tamaño, los canales, si el email es genérico y si llegó
  por referido.
- A partir de **30 resultados** (con al menos 3 de cada tipo), el Archivista mezcla lo aprendido con la
  puntuación de cliente ideal.
- El peso de lo aprendido crece con la muestra hasta un 60 %.
- Los sectores y las zonas que responden suben; los que no, bajan y dejan de gastar envíos.
- Cada lead guarda su `learnedScore`. Cuando el modelo empieza a pesar, la oficina lo anuncia en el
  registro de eventos.

## Pruebas

| Comando | Qué prueba |
|---|---|
| `npx vitest run tests/phase1.test.ts` | Generador, provincias en los emails, reglas por país, bandidos, puntuación que aprende y retención legal |
| `npm run test:integration` | API de campaña España y API de cumplimiento (frase obligatoria, retirada) |
| `npm run test:n8n` | La plantilla `leads-campana`, con n8n real |
