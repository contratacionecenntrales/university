# Checklist Pre-lanzamiento (antes de que un humano active)

Marca todo. Un solo ❌ en **Bloqueantes** = no se activa.

## Bloqueantes de seguridad y gasto
- [ ] Campaña, ad sets y anuncios están en **PAUSED** (verificado leyendo de vuelta vía MCP / Ads Manager)
- [ ] `validate_campaign_spec.py` → sin errores; veredicto del auditor ≠ BLOQUEADO
- [ ] Presupuesto diario total = el aprobado por escrito (≈ mensual = diario × 30.4 comunicado)
- [ ] Moneda y zona horaria de la cuenta correctas
- [ ] Sin presupuesto duplicado (CBO y ad set a la vez) · lifetime con fecha fin
- [ ] Límite de gasto de cuenta configurado (red de seguridad)
- [ ] Método de pago válido

## Tracking
- [ ] Píxel/dataset correcto en cada ad set de conversión · evento correcto (`custom_event_type`)
- [ ] Evento disparando en las últimas 24 h (Administrador de eventos) · Conversions API activa · dedupe OK
- [ ] Dominio verificado y evento priorizado (si aplica iOS/AEM)
- [ ] UTMs en todos los anuncios: `utm_source=meta&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`
- [ ] Compra/lead de prueba registrada correctamente

## Estrategia
- [ ] Objetivo ↔ optimización ↔ evento coherentes
- [ ] Presupuesto por ad set ≥ 1× CPA objetivo/día
- [ ] Nº de ad sets acorde al presupuesto (sin fragmentar señal)
- [ ] Exclusiones: clientes actuales (si es adquisición), sin solapamiento entre ad sets
- [ ] Advantage+ placements / audience salvo motivo documentado
- [ ] Criterios de decisión a 72 h y 7 días acordados (`templates/criterios-decision.md`)

## Creatividades y políticas
- [ ] 3–6 anuncios por ad set · formatos 9:16 y 4:5/1:1 · subtítulos · zona segura de Reels respetada
- [ ] Sin atributos personales, claims garantizados, antes/después engañosos ni urgencia falsa
- [ ] Prueba social real y verificable · marcas/música con permiso
- [ ] Categoría especial declarada si aplica · autorización política si aplica
- [ ] Headline ≤ 40 car. · primera línea ≤ 125 car. · ortografía revisada
- [ ] Vista previa revisada en Feed, Stories y Reels (Ads Manager → Vista previa)

## Landing
- [ ] Carga < 3 s en móvil · mensaje coincide con el anuncio · oferta y precio idénticos
- [ ] Política de privacidad, contacto, aviso legal · sin pop-ups engañosos
- [ ] Formularios / checkout probados en móvil

## Activación (humano)
- [ ] Activación realizada por: ________ · fecha/hora: ________ · presupuesto: ________
- [ ] Revisión agendada a las 24 h, 72 h y 7 días (`/command-center`)
