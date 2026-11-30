# Arquitectura técnica

```
integration/                   capa para orquestadores externos (Jarvis): tools.json, jarvis_adapter.py, SYSTEM_PROMPT.md
scripts/
├── metaads.py                 CLI unificada (serve · doctor · demo · report · fetch · plan · validate · create · sample)
├── command_center.py          ┐
├── fetch_insights.py          │ scripts individuales (compatibles), delegan en meta_ads/
├── validate_campaign_spec.py  │
├── create_from_spec.py        │
├── make_sample_data.py        ┘
└── meta_ads/
    ├── config.py        rutas, carga y validación de config/account.json
    ├── metrics.py       normalización de filas (API/MCP/CSV) + métricas derivadas + agregación
    ├── csv_import.py    exports de Ads Manager (ES/EN, coma o punto decimal, filas de totales)
    ├── rules.py         motor de decisión (PAUSAR/ESCALAR/ITERAR/MANTENER/DATOS INSUFICIENTES) + fatiga
    ├── analysis.py      análisis de periodo: comparación, alertas, serie diaria, concentración
    ├── hormozi.py       oferta: Ecuación de Valor, Grand Slam, MAGIC, imanes de leads, hooks Hook→Retain→Reward
    ├── autopilot.py     ciclo diario: salvaguardas → pausar perdedores → iterar en PAUSED → proponer escalados
    ├── advanced.py      métricas avanzadas: embudo, POAS, ritmo, Pareto, ángulo/formato/hook, estadística, elasticidad, video, desgloses
    ├── report_html.py   dashboard HTML autocontenido + resumen Markdown
    ├── report_advanced.py  render de la sección «Métricas avanzadas»
    ├── report_html_base.py formato numérico compartido
    ├── reporting.py     servicio: archivos → análisis → html/md/json
    ├── planner.py       estratega determinista: unidad económica → arquitectura → specs PAUSED
    ├── validation.py    auditor determinista del spec (seguridad de gasto, coherencia, políticas, integridad)
    ├── api_client.py    Marketing API: reintentos, paginación segura, errores parseados, solo PAUSED
    ├── fetcher.py       descarga de insights (actual, anterior, diario, estados)
    ├── creator.py       creación campaña→ad sets→creatividades→anuncios + verificación + informe parcial
    ├── webapp.py        servidor HTTP local (API JSON + SPA)
    └── static/app.html  interfaz web
```

## Flujo de datos
```
MCP oficial (Claude) ─┐
Marketing API ────────┼─► filas de insights ─► metrics.normalize ─► aggregate ─► rules.decide ─► analysis ─► HTML/MD/JSON
CSV Ads Manager ──────┘                                                                            │
                                                                                                    └─► app web / agentes
Brief ─► planner ─► spec (PAUSED, copies PENDIENTE) ─► agente creativo ─► validation ─► resumen humano ─► creator (PAUSED)
```

## Decisiones de diseño
- **Sin dependencias**: funciona en cualquier entorno de Claude Code con Python ≥ 3.10.
- **Defensa en profundidad**: instrucciones (CLAUDE.md) → validador → cliente que fuerza PAUSED → hook PreToolUse →
  confirmación humana en la app.
- **Determinismo auditable**: las cifras y decisiones salen del código (testeado), no de cálculos del modelo.
- **Alcance**: si se agregan filas diarias el alcance queda marcado como aproximado (`reach_approx`) porque Meta
  deduplica usuarios; para fatiga se piden insights agregados del periodo.
- **Presupuestos**: el spec usa unidades de moneda; la conversión a unidad menor (céntimos) se hace al enviar,
  respetando monedas sin decimales. El planificador redondea siempre hacia abajo para no superar lo aprobado.

## Tests (`python3 -m unittest discover -s tests`)
| Archivo | Cubre |
|---|---|
| `test_metrics.py`, `test_csv.py` | normalización, alias de eventos, CSV ES/EN, números locales |
| `test_advanced.py` | Wilson y test de proporciones con valores de referencia, embudo, POAS, ritmo, Pareto, nomenclatura, elasticidad, video, desgloses, fuzzing de 400 cuentas aleatorias |
| `test_rules.py` | cada regla de decisión, fatiga, ROAS con CPA implícito, análisis completo y alertas |
| `test_validation.py` | cada control del auditor + fuzzing (1.500 specs corruptos sin excepciones) |
| `test_planner.py` | economía, modos, escalera de eventos, 2.000 planes aleatorios sin superar presupuesto |
| `test_hook.py` | deny/ask/allow del guardarraíl para MCP y Bash |
| `test_api_integration.py` | HTTP real contra `tests/fake_graph.py`: paginación, rate limit, errores, creación PAUSED, fallo parcial, verificación |
| `test_webapp.py` | API de la app: CSRF, Host, path traversal, informes, CSV, plan, validar, crear con frase, cuenta |
| `test_integration_adapter.py` | capa Jarvis: esquemas ↔ implementación, errores sin excepciones, análisis, creación solo con aprobación de la plataforma |
| `test_leads_autopilot.py` | metodología de oferta (no inventa pruebas/garantías), leads con formulario, CRM, autopiloto (salvaguardas, ejecución contra Meta simulada sin activar ni tocar presupuestos) |
| `test_cli.py` | CLI como la usa una persona (subprocess), incluido `serve` |
