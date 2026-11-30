# Fallback: Meta Marketing API (scripts/)

Úsalo cuando el MCP no esté disponible, para automatizar reportes diarios (cron/CI) o para crear en lote desde un spec.
Solo librería estándar de Python ≥ 3.10.

## Credenciales
1. En developers.facebook.com crea una app de tipo *Business* y añade el producto **Marketing API**.
2. En Configuración del negocio → **Usuarios del sistema**, crea uno, asígnale la cuenta publicitaria
   (rol mínimo necesario) y genera un token con `ads_read` (añade `ads_management` solo si vas a crear en pausa).
3. `cp config/env.example .env` y rellena `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID`, `META_API_VERSION`
   (comprueba la versión vigente en el changelog de Graph API). `.env` está en `.gitignore`.

## Comandos
```bash
# Diagnóstico y cuentas accesibles
python3 scripts/metaads.py doctor
python3 scripts/metaads.py fetch --list-accounts

# Todo para el dashboard y las métricas avanzadas (incluye desgloses plataforma/ubicación y edad/sexo)
python3 scripts/metaads.py fetch --account act_XXX --last 7 --compare --daily --with-status --breakdowns

# Lectura (ads_read): últimos 7 días completos vs. 7 anteriores, nivel anuncio, con estado
python3 scripts/fetch_insights.py --account act_XXX --last 7 --level ad --compare --with-status

# Dashboard + decisiones
python3 scripts/command_center.py --input data/raw/<actual>.json --compare data/raw/<anterior>_prev.json \
  --account config/account.json --out reports/

# Auditoría de un spec
python3 scripts/validate_campaign_spec.py specs/mi_campana.json --account config/account.json

# Creación: SIEMPRE primero dry-run; --execute crea todo en PAUSED (el hook pedirá confirmación)
python3 scripts/create_from_spec.py specs/mi_campana.json --account config/account.json
python3 scripts/create_from_spec.py specs/mi_campana.json --account config/account.json --execute
```

Los mismos comandos están en la CLI unificada (`python3 scripts/metaads.py fetch|report|validate|create …`).
Para probar sin tocar Meta, `META_GRAPH_URL` permite apuntar a un servidor simulado (lo usan los tests).

## Garantías de seguridad del cliente (`scripts/meta_ads/api_client.py`)
- `create_campaign / create_adset / create_ad` lanzan `SpendSafetyError` si `status ≠ PAUSED` y fuerzan `PAUSED`.
- No existe método de activación ni de cambio de presupuesto de objetos existentes.
- Tras `--execute` lee de vuelta cada objeto y verifica `status=PAUSED`; si Meta falla a mitad informa de lo creado.
- Reintentos con backoff ante rate limit (códigos 4/17/32/613/80000+) y errores 5xx; el token se oculta en errores.
- `dry_run=True` por defecto: registra las peticiones sin enviarlas.
- Presupuestos: el spec usa unidades mayores (50.0 €); el script convierte a unidad menor (5000 céntimos),
  respetando monedas sin decimales.

## Automatizar el reporte diario
Ejemplo de cron (08:15 cada día):
```cron
15 8 * * * cd /ruta/repo && python3 scripts/fetch_insights.py --account act_XXX --last 7 --level ad --compare --with-status && \
  python3 scripts/command_center.py --input "$(ls -t data/raw/*_ad.json | head -1)" --compare "$(ls -t data/raw/*_ad_prev.json | head -1)" --account config/account.json
```
