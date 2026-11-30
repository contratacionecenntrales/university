---
description: Workflow B — Auditoría y reporte de rendimiento de Meta Ads con datos reales y plan de acción
argument-hint: [cuenta act_ID] [periodo]
---
Ejecuta el workflow `workflows/B-auditoria-rendimiento.md` con: $ARGUMENTS

Usa el subagente `meta-analyst` para extraer y calcular (solo lectura). Después aplica criterio de
`meta-strategist` para priorizar acciones y, si hay anuncios en ITERAR, pide a `meta-creative` briefs de iteración.
Las acciones que afectan al gasto se presentan como propuestas pendientes de aprobación.
