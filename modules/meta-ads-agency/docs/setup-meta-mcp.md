# Puesta en marcha: MCP oficial de Meta Ads

Servidor: **`https://mcp.facebook.com/ads`** (MCP remoto por HTTP, autenticación OAuth con tu cuenta de Facebook).

> Meta puede cambiar nombres de pantallas, permisos o herramientas. Si algo no coincide, manda la documentación
> oficial de Meta for Developers / Meta Business Help Center. Este repo no depende de nombres exactos de herramientas.

---

## 1. Requisitos previos (5 min)

| Requisito | Dónde se comprueba |
|---|---|
| Cuenta de Facebook con acceso al **portfolio comercial** (Business Manager) | business.facebook.com → Configuración |
| Rol en la **cuenta publicitaria**: *Analista* para solo lectura · *Anunciante* o *Administrador* para crear en pausa | Configuración del negocio → Cuentas → Cuentas publicitarias → Personas |
| **Página de Facebook** (y cuenta de Instagram vinculada) con permiso de anunciar | Configuración del negocio → Cuentas → Páginas / Cuentas de Instagram |
| **Píxel / dataset** con eventos activos (idealmente con Conversions API) | Administrador de eventos |
| Método de pago válido (aunque todo se cree en pausa, Meta lo exige para crear anuncios) | Facturación y pagos |

**Recomendación de seguridad:** para la primera semana conecta con un usuario con rol de **Analista** (solo lectura).
Cuando el flujo esté validado, pasa a *Anunciante*. El hook de este repo bloquea activaciones igualmente.

## 2. Conectar en Claude Code (este repositorio)

El servidor ya está declarado en [`.mcp.json`](../.mcp.json) con el nombre `meta-ads`:

```json
{ "mcpServers": { "meta-ads": { "type": "http", "url": "https://mcp.facebook.com/ads" } } }
```

1. Abre Claude Code en la raíz del repo y acepta el servidor de proyecto `meta-ads` cuando lo pida
   (`.claude/settings.json` ya lo habilita con `enabledMcpjsonServers`).
2. Ejecuta `/mcp` → selecciona `meta-ads` → **Authenticate**. Se abre el login de Facebook (OAuth).
3. En la pantalla de consentimiento de Meta:
   - Elige el **portfolio comercial** correcto.
   - Selecciona **solo las cuentas publicitarias** con las que vas a trabajar (principio de mínimo privilegio).
   - Acepta los permisos (lectura de anuncios; gestión solo si vas a crear borradores en pausa).
4. Vuelve a Claude Code: `/mcp` debe mostrar `meta-ads · connected` y la lista de herramientas.

Alternativa por CLI (ámbito de usuario en lugar de proyecto):
```bash
claude mcp add --transport http meta-ads https://mcp.facebook.com/ads
```

**Sesiones en la nube (claude.ai/code):** la política de red del entorno debe permitir `mcp.facebook.com`
(y `graph.facebook.com` si usas el fallback). Si ves `403 / no rule allows host`, añade esos hosts en la
configuración del entorno.

## 3. Conectar en Claude (app web / escritorio)

Configuración → **Conectores** → *Añadir conector personalizado* → URL `https://mcp.facebook.com/ads` → Conectar →
login de Facebook y selección de portfolio/cuentas igual que arriba. (En planes de organización, un administrador
puede tener que habilitar conectores personalizados.)

## 4. Verificación (primer arranque — copia y pega en Claude Code)

```
Lista las herramientas disponibles del servidor meta-ads y clasifícalas en: lectura de cuentas, lectura de insights,
lectura de estructura (campañas/ad sets/anuncios), creación, actualización de estado. Después lista mis cuentas
publicitarias con nombre, act_ID, moneda, zona horaria y estado. No escribas nada en la cuenta.
```

Comprueba:
- [ ] Aparece la cuenta correcta con la **moneda** y **zona horaria** esperadas.
- [ ] Puedes leer insights de los últimos 7 días (`/auditoria` con periodo corto).
- [ ] Tu rol es el esperado (si eres Analista, las herramientas de creación deben fallar por permisos: correcto).
- [ ] Rellena `config/account.json` (copia de `config/account.example.json`) con `act_ID`, píxel, evento y KPI.

## 5. Operar de forma segura (sin activaciones accidentales)

Tres capas de protección:

1. **Instrucciones** (`CLAUDE.md`, reglas de oro): todo se crea en `PAUSED`, resumen + aprobación antes de escribir.
2. **Validador** (`scripts/validate_campaign_spec.py`): bloquea specs con cualquier `status ≠ PAUSED`,
   presupuestos por encima de lo aprobado o de los topes de `config/account.json`.
3. **Hook PreToolUse** (`.claude/hooks/guard_meta_spend.py`), ejecutado por Claude Code antes de cada herramienta
   `mcp__meta-ads__*`:
   - `status: ACTIVE` (en cualquier nivel del payload) o herramientas tipo *activate/publish/resume* → **denegado**.
   - Cambios de `daily_budget`, `lifetime_budget`, `bid_amount`, `start_time`… → **pide confirmación**.
   - Creación sin `status: PAUSED` explícito → **pide confirmación**.
   - Lecturas → permitidas.

**Activar una campaña** es siempre una acción humana en Ads Manager tras revisar el borrador. Si de verdad quieres
que Claude lo haga en una sesión supervisada, exporta `META_ALLOW_ACTIVATION=1` antes de abrir Claude Code: el hook
pasará de *denegar* a *pedir confirmación* (no lo dejes activado por defecto).

Buenas prácticas adicionales:
- Fija un **límite de gasto de la cuenta** (Account spending limit) en Facturación como red de seguridad final.
- Revisa en Ads Manager → *Historial de cambios* lo que se ha creado.
- Revoca el acceso cuando no lo uses: Configuración de Facebook → Integraciones empresariales / Apps y sitios web.

## 6. Problemas frecuentes

| Síntoma | Causa probable | Solución |
|---|---|---|
| `meta-ads` no aparece en `/mcp` | Servidor de proyecto no aprobado | Reinicia Claude Code y acepta; o `claude mcp add …` |
| Login OK pero no ves la cuenta | No la seleccionaste en el consentimiento | Reautentica (`/mcp` → Clear auth → Authenticate) y márcala |
| Error de permisos al crear | Rol Analista / falta *ads_management* | Esperado en modo lectura; cambia rol si procede |
| Conversiones a 0 en insights | Evento distinto al configurado | Revisa `conversion_event` en `config/account.json` y los `action_type` reales |
| `403 no rule allows host` (nube) | Política de red del entorno | Permite `mcp.facebook.com` / `graph.facebook.com` |

Si el MCP no está disponible, usa el **fallback de Marketing API**: [`docs/fallback-marketing-api.md`](fallback-marketing-api.md).
