# Workflow C — Meta Ads Command Center (monitorización diaria)

**Comando:** `/command-center [cuenta]`
**Resultado:** `reports/command-center_<fecha>.html` (dashboard autocontenido, claro/oscuro, móvil) +
`reports/resumen_<fecha>.md` + `reports/analysis_<fecha>.json`, y un parte diario de 10 líneas en el chat.

## Qué muestra el dashboard
- **KPIs de cuenta** (inversión, conversiones, CPA, ROAS, CTR link, CPM, frecuencia, hook rate) con Δ vs. periodo
  anterior coloreado por *mejora/empeora* (CPA y CPM: bajar es mejorar) y objetivo de CPA/ROAS.
- **Alertas**: gasto sin conversión, fatiga creativa, aprendizaje limitado, caída de tracking.
- **Tendencias**: inversión diaria, CPA diario con línea de objetivo, inversión por campaña (tooltips al pasar el ratón).
- **Tabla de decisiones** por anuncio con filtro (Pausar / Escalar / Iterar / Mantener / Datos insuficientes),
  métricas y motivo → acción propuesta.

## Ejecución diaria
1. Extrae vía MCP: insights nivel `ad` de los últimos 7 días completos + 7 anteriores, y serie diaria de cuenta
   (14 días). Guarda en `data/raw/`.
2. Ejecuta:
   ```bash
   python3 scripts/command_center.py --input data/raw/<actual>.json --compare data/raw/<anterior>.json \
     --daily data/raw/<diario>.json --account config/account.json --out reports/
   ```
3. Parte diario en el chat:
   ```
   📊 <cuenta> · <fecha> · últimos 7 d
   Inversión X (Δ) · Conv X (Δ) · CPA X vs. obj Y · ROAS X
   🔴 Pausar: n (gasto en riesgo X) · 🟢 Escalar: n · 🟡 Iterar: n
   Top alerta: ...
   Propuesta #1 (requiere aprobación): ...
   Dashboard: reports/command-center_<fecha>.html
   ```

## App web
`python3 scripts/metaads.py serve --open` → pestaña **Panel**: subir los JSON de `data/raw/` o un CSV de Ads Manager,
o "Descargar y analizar" si hay token. Historial de informes incluido. Ver `docs/app-web.md`.

## Demo sin cuenta conectada
```bash
python3 scripts/metaads.py demo
```
Usa datos **ficticios** de `data/sample/` (regenerables con `python3 scripts/make_sample_data.py`).

## Automatización
- Cron/CI con el fallback de Marketing API (ver `docs/fallback-marketing-api.md`).
- O una tarea programada de Claude Code que ejecute `/command-center` cada mañana.
El dashboard es estático: se puede compartir como archivo o publicar internamente.
