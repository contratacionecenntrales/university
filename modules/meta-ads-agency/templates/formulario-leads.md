# Formulario instantáneo de alta intención (leads que compran)

Principio (marcos de $100M Leads): **más leads no sirve si no se cualifican**. Un formulario con algo de fricción
reduce volumen pero sube la calidad; el autopiloto mide la calidad con el CRM (`--crm`) y avisa de «leads baratos
pero malos».

## Configuración en Meta (Ads Manager → Formularios instantáneos, o Herramientas de formularios de la página)
| Ajuste | Recomendado | Por qué |
|---|---|---|
| Tipo | **Mayor intención** (pantalla de revisión antes de enviar) | Filtra envíos accidentales |
| Introducción | Titular = resultado soñado + imán de leads | Coherencia con el hook del anuncio |
| Preguntas de contacto | Nombre, teléfono, email (prerrellenados) | Mínimo para contactar |
| **Preguntas de cualificación** | 2–3 de opción múltiple (ver abajo) | Segmenta y prioriza |
| Política de privacidad | URL real | Obligatorio |
| Pantalla final | Siguiente paso concreto + CTA (WhatsApp / agenda / web) | Contacto en minutos |
| Optimización del ad set | `LEAD_GENERATION`; `QUALITY_LEAD` si el CRM envía eventos a Meta (Conversions API para leads) | Optimiza a calidad |

## Preguntas de cualificación (adapta)
1. ¿Cuál es tu situación actual? (opciones que separen avatar ideal / no ideal)
2. ¿Cuándo quieres empezar? Este mes · Próximos 3 meses · Solo me informo
3. ¿Qué presupuesto/volumen manejas? (rangos)

Evita preguntas sobre atributos sensibles (salud, finanzas personales, etc.): Meta las restringe.

## Velocidad de contacto
Contactar en < 5 minutos multiplica la conversión del lead. Conecta el formulario al CRM (integración nativa,
Zapier/Make o webhook) y mide por anuncio: cualificados, ventas e ingresos → exporta como CSV
(`anuncio, cualificados, ventas, ingresos`) para `metaads report|autopilot --crm`.

## Después de crear el formulario
Copia su ID (número) en el brief (`lead_gen_form_id`) o en cada creatividad del spec. Sin ID el auditor bloquea la
campaña.
