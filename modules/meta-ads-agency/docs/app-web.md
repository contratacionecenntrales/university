# App web local — Meta Ads Command Center

```bash
python3 scripts/metaads.py serve --open        # http://127.0.0.1:8765
```
Solo librería estándar de Python. No necesita instalar nada.

## Pantallas

| Pestaña | Qué hace |
|---|---|
| **Panel** | Genera el dashboard desde archivos (actual, anterior, diario y desgloses) (JSON del MCP/API o **CSV de Ads Manager**, español o inglés), desde Meta con token (`Descargar y analizar`: últimos N días + periodo anterior + serie diaria) o con datos de ejemplo. Lista el historial de informes. |
| **Métricas avanzadas** | Elige un informe y verás arriba lo más importante (POAS, contribución, proyección del mes, sobrecoste, elasticidad, ganadores con significancia) y debajo la sección completa: rentabilidad, embudo con benchmarks, ángulo/formato/hook, confianza estadística, elasticidad, retención de video, concentración y desgloses. |
| **Planificador** | Unidad económica (CPA máx., CPA objetivo, ROAS de equilibrio), evento de optimización según volumen, arquitectura (CONSOLIDADA / TESTING / TESTING+ESCALADO) y specs en PAUSED. "Abrir spec" lo lleva al editor. |
| **Validar y crear** | Editor del spec → **Validar** (auditoría + resumen para aprobación) → **Dry-run** (peticiones que se enviarían) → **Crear en PAUSA** (requiere token y escribir `CREAR EN PAUSA`). Tras crear, lee de vuelta cada objeto y verifica que está PAUSED. |
| **Configuración** | Estado (token, versión API, reglas, cuenta) y editor de `config/account.json`. |

## Seguridad
- Escucha solo en `127.0.0.1`; valida la cabecera `Host` (anti DNS-rebinding).
- Todas las peticiones POST exigen el token CSRF de la sesión y `Content-Type: application/json`.
- Sirve únicamente archivos de `reports/` con nombres seguros (sin path traversal).
- La creación real exige `execute: true` + la frase exacta; aun así el cliente fuerza `PAUSED` y no hay endpoint para
  activar ni para cambiar presupuestos de objetos existentes.
- El hook de Claude Code bloquea que Claude llame a `/api/create` con ejecución real: es una acción humana.
- Rechaza guardar tokens en `account.json` (van en `.env`).

## Flujo típico con Claude Code + MCP
1. En Claude Code: `/command-center` → el agente analista lee insights vía MCP y los guarda en `data/raw/`.
2. En la app: Panel → sube esos archivos → dashboard con decisiones.
3. `/crear-campana` en Claude Code genera el spec con copies reales → pégalo en *Validar y crear* → revisa el resumen →
   crea en PAUSA → activa tú en Ads Manager.
