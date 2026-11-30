# Workflow D — Autopiloto diario (medir → corregir → parar → probar → proponer)

**Comando:** `/autopiloto` · **CLI:** `python3 scripts/metaads.py autopilot [--execute] [--crm crm.csv]`
**Programación:** una vez al día (cron, tarea programada de Claude Code o Jarvis `meta_ads_autopilot`).

## Qué hace cada día
1. **Medir**: descarga (API) o recibe insights del periodo, del periodo anterior, la serie diaria y los desgloses;
   opcionalmente cruza con el CRM. Genera el dashboard con métricas avanzadas.
2. **Decidir** con `config/decision_rules.json` (PAUSAR / ESCALAR / ITERAR / MANTENER / DATOS INSUFICIENTES).
3. **Actuar** según `config/account.json → autopilot` (lo decide la PERSONA):
   | Acción | Interruptor | Qué ocurre |
   |---|---|---|
   | Pausar perdedores | `auto_pause` | Pausa en Meta (reduce gasto). En ad sets de TEST apaga el concepto perdedor; en escalado nunca deja el ad set vacío |
   | Probar nuevos hooks | `auto_create_iterations` | Clona el anuncio (mismo video/imagen) con copy nuevo de la metodología de oferta, **en PAUSA** |
   | Escalar ganadores | — (siempre propuesta) | Queda en `reports/pending_approvals.json` |
   | Activar anuncios | — (no existe) | Lo hace una persona en Ads Manager |
4. **Informar**: `reports/autopilot_<fecha>.md/.json` + dashboard + cola de aprobaciones.

## Salvaguardas (si falla una, todo queda como propuesta)
Autopiloto habilitado · datos con ≤ `max_data_age_days` días · sin alerta de tracking roto · límite de pausas e
iteraciones por ejecución · anuncios protegidos (`protect`) · análisis a nivel anuncio.

## Activarlo (decisión humana)
```json
"autopilot": {"enabled": true, "auto_pause": true, "auto_create_iterations": true,
              "max_pauses_per_run": 3, "max_iterations_per_run": 4, "iterations_per_ad": 2},
"offer": { … ver templates/oferta-hormozi.json … }
```
Empieza 1 semana en simulación (sin `--execute`), revisa los informes, y después activa.

## Para Claude Code
Ejecuta primero en simulación y presenta el informe. `--execute` solo si la persona lo pide en este turno
(el hook pedirá confirmación). Nunca edites `autopilot` en `config/account.json` por iniciativa propia.
