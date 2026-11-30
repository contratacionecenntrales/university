# Workflow A — Crear Campaña Completa (en PAUSA)

**Comando:** `/crear-campana [descripción libre o ruta a un brief]`
**Resultado:** estrategia + creatividades + `specs/<nombre>.json` auditado + (tras aprobación) objetos creados en `PAUSED`.

```
Brief → [0] Gate de datos → [1] Estratega → [2] Creativo → [3] Spec JSON → [4] Auditor + validador
      → [5] RESUMEN AL HUMANO → (aprobación "OK, crea en pausa") → [6] Creación PAUSED → [7] Verificación
```

## Paso 0 — Gate de datos (bloqueante)
Lee `config/account.json` si existe y el brief (`templates/brief-campana.md`). Si falta cualquiera de estos datos,
**pregúntalos todos juntos, numerados, y detente**:

1. Cuenta publicitaria (`act_ID`) y portfolio comercial · moneda
2. Página de Facebook / cuenta de Instagram
3. Píxel/dataset y **evento de conversión** (y volumen aproximado semanal)
4. Producto/servicio, precio/AOV y **margen bruto** (o CPA máximo aceptable)
5. Oferta (precio, garantía, bonus, plazo real)
6. Avatar/público, país e idioma
7. Objetivo de negocio y **KPI objetivo** (CPA o ROAS)
8. **Presupuesto diario** aprobado (y tope mensual)
9. URL de destino (y si tiene UTMs)
10. Categoría especial (crédito, empleo, vivienda, política) o producto restringido
11. Assets disponibles (videos/imágenes, UGC, reseñas, prueba social verificable)

## Paso 0.5 — Oferta (`meta-offer-leads`)
Rellena `templates/oferta-hormozi.json` con datos reales y ejecuta `python3 scripts/metaads.py offer <oferta.json>`.
Si la puntuación Grand Slam es baja, mejora la oferta ANTES de gastar en anuncios. Para leads, diseña el formulario
(`templates/formulario-leads.md`) y consigue su ID.

## Paso 1 — Estrategia (`meta-strategist`)
Primero el cálculo determinista: guarda el brief como JSON y ejecuta
`python3 scripts/metaads.py plan specs/brief_<marca>.json --out specs/` (unidad económica, evento según volumen,
arquitectura y spec en PAUSED). Si el brief incluye `"offer"`, los copies salen ya generados con Hook → Retain →
Reward; si no, quedan PENDIENTE. Leads: `"business_type": "leads"` + `"lead_gen_form_id"` + `"page_id"`. Después invoca al subagente con el brief y ese plan. Debe devolver: unidad económica, arquitectura, presupuesto por nivel,
plan de testing y reglas de escalado. Verifica que el presupuesto total ≤ aprobado.

## Paso 2 — Creatividades (`meta-creative`)
Pasa brief + estrategia (nº de ad sets/conceptos). Debe devolver matriz de ángulos, hooks, copies, guiones y el bloque
`creatives[]`. Mínimo 3 anuncios por ad set de test.

## Paso 3 — Spec JSON
Ensambla `specs/<CAMPAÑA>.json` siguiendo `templates/campaign-spec.schema.json`
(ejemplo: `templates/ejemplo-campaign-spec.json`):
- **Todos los `status` = `PAUSED`.**
- `meta.approved_budget_daily` = presupuesto que el usuario aprobó.
- Nomenclatura `[OBJ]_[ETAPA]_[MERCADO]_[CONCEPTO]_[AAAAMMDD]`.
- UTMs en `url_tags`.

## Paso 4 — Auditoría (`meta-auditor`)
```bash
python3 scripts/metaads.py validate specs/<CAMPAÑA>.json --account config/account.json
```
- Los copies `PENDIENTE` del planificador bloquean: deben sustituirse por los del agente creativo.
- `BLOQUEADO` → corrige y repite. Nunca continúes con errores.
- Riesgos de política → reescribe el copy con el agente creativo y vuelve a validar.

## Paso 5 — Resumen para aprobación humana (formato obligatorio)
```
CAMPAÑA (PAUSED): <nombre> · Objetivo <OBJ> · Evento <EVENTO> · Puja <estrategia>
Presupuesto: <X>/día total (≈ <X×30.4>/mes) · reparto por ad set: ...
Ad sets (PAUSED): <nombre> — señales/segmentación — ubicaciones — presupuesto
Anuncios (PAUSED): <nombre> — ángulo — formato — hook — headline — CTA — URL
Assets pendientes de producir: ...
Auditoría: <veredicto> · advertencias: ...
KPI objetivo y criterio de decisión a 72 h / 7 días: ...
¿Confirmas "OK, crea en pausa"? (No se activará nada.)
```

## Paso 6 — Creación en PAUSED (solo tras "OK, crea en pausa")
**Vía MCP (preferente):** con las herramientas `mcp__meta-ads__*` de creación, en orden campaña → ad sets →
creatividades → anuncios, **pasando siempre `status: "PAUSED"`** y usando los IDs devueltos. Si una herramienta no admite
estado o falla, detente e informa; no improvises.
**Vía fallback:**
```bash
python3 scripts/metaads.py create specs/<CAMPAÑA>.json --account config/account.json            # dry-run
python3 scripts/metaads.py create specs/<CAMPAÑA>.json --account config/account.json --execute  # crea PAUSED
```
El script verifica leyendo de vuelta que cada objeto quedó en PAUSED (código de salida 3 si no) y, si Meta falla a
mitad, informa de lo ya creado (código 4). **Vía app:** el humano pega el spec en *Validar y crear* y confirma.
Anuncios cuyo asset no existe aún: no se crean; quedan listados como pendientes.

## Paso 7 — Verificación
Lee de vuelta vía MCP cada objeto creado y confirma `effective_status`/`configured_status` = `PAUSED`.
Entrega tabla de IDs + enlace a Ads Manager y el checklist `templates/checklist-prelanzamiento.md` para que el humano
revise y active manualmente.
