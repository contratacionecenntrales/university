# Workflow B — Auditoría y Reporte de Rendimiento

**Comando:** `/auditoria [cuenta] [periodo, p. ej. "últimos 7 días" o 2026-11-01..2026-11-15]`
**Resultado:** reporte con KPIs vs. objetivo y periodo anterior, ganadores/perdedores, alertas y plan de acción priorizado.

## 1. Contexto
- Cuenta (`act_ID`), moneda, zona horaria, evento de conversión, KPI objetivo → `config/account.json` o pregunta.
- Periodo: por defecto últimos 7 días **completos** (excluye hoy) vs. los 7 anteriores.

## 2. Extracción (agente `meta-analyst`, solo lectura)
Vía MCP, para periodo actual **y** anterior:
- Insights nivel `ad` (incluye campaign/adset ids y nombres) con los campos de `.claude/agents/meta-analyst.md`.
- Insights nivel cuenta con `time_increment=1` (serie diaria).
- Estado (`effective_status`) de campañas, ad sets y anuncios; marca *Learning / Learning limited*.
- Insights nivel cuenta con `breakdowns=publisher_platform,platform_position` y `breakdowns=age,gender` (métricas avanzadas).
Guarda en `data/raw/`. Fallback: `python3 scripts/metaads.py fetch --account act_XXX --last 7 --compare --with-status --daily`.
Sin MCP ni token: pide al usuario un export CSV de Ads Manager (nivel anuncio, periodo actual y anterior); `report` lo lee directamente.

## 3. Cálculo y reglas
```bash
python3 scripts/command_center.py --input data/raw/<actual>.json --compare data/raw/<anterior>.json \
  --daily data/raw/<diario>.json --account config/account.json --out reports/
```
Lee `reports/analysis_<fecha>.json` (decisiones por objeto según `config/decision_rules.json`).

## 4. Diagnóstico (añade criterio experto sobre la salida del script)
1. **Cuenta vs. objetivo:** CPA/ROAS, gasto vs. plan, tendencia diaria (¿empeora al final del periodo?).
2. **Embudo:** CPM → CTR link → CVR → CPA. Localiza el eslabón que explica la variación.
3. **Concentración:** ¿qué % del gasto se lleva el top 3 de anuncios? ¿El algoritmo encontró ganador?
4. **Fatiga:** anuncios con ≥ 2 señales; estima días de vida restante.
5. **Estructura:** ad sets en aprendizaje limitado, solapamiento, exceso de fragmentación.
6. **Métricas avanzadas** (`analysis_<fecha>.json → advanced`): POAS y contribución, paso débil del embudo, ganadores con significancia
   estadística (no declares ganador «no concluyente»), elasticidad (¿hay margen para escalar?), ángulos/formatos ganadores,
   ubicaciones y demografías con CPA peor.
7. **Tracking:** caídas bruscas de conversiones sin caída de clics → revisar píxel/CAPI.

## 5. Entregable (formato)
```
TITULAR: <estado en 1–2 líneas con números>
KPIs (periodo vs. anterior vs. objetivo): tabla
GANADORES (escalar/mantener): objeto · métrica clave · regla
PERDEDORES (pausar): objeto · gasto desperdiciado · regla
ITERAR: objeto · problema (hook/cuerpo/landing) · brief de iteración (lo prepara meta-creative)
ALERTAS: ...
PLAN DE ACCIÓN (priorizado por impacto €):
  1. [PROPUESTA – requiere aprobación] Acción · objeto · motivo · impacto esperado · riesgo
  ...
Dashboard: reports/command-center_<fecha>.html
```
Las acciones que modifican gasto (subir presupuesto, reactivar) **solo se proponen**. Pausar perdedores también se
confirma antes de ejecutarlo vía MCP.
