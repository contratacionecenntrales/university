---
description: Workflow A — Crea una campaña completa de Meta Ads EN PAUSA (estrategia, creatividades, spec auditado)
argument-hint: [descripción del producto/oferta o ruta a un brief]
---
Ejecuta el workflow `workflows/A-crear-campana.md` al pie de la letra con esta entrada:

$ARGUMENTS

Reglas: empieza por el Paso 0 (gate de datos) y si falta algún dato pregúntalo todo junto y detente.
Orquesta los subagentes `meta-strategist` → `meta-creative` → `meta-auditor`. Guarda el spec en `specs/`.
Todo objeto en `PAUSED`. No llames a ninguna herramienta de escritura hasta que el usuario responda
exactamente con una aprobación del resumen del Paso 5 ("OK, crea en pausa").
