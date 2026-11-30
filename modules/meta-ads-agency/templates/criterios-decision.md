# Criterios de Decisión: Iterar · Pausar · Escalar

Implementados en `scripts/meta_ads/rules.py`; los números viven en `config/decision_rules.json`
(se pueden sobreescribir por cuenta en `config/account.json → decision_rules_overrides`).
`CPA*` = CPA objetivo. Toda decisión que aumente gasto es una **propuesta** que aprueba un humano.

## Orden de evaluación (primera regla que se cumple gana)

| # | Decisión | Condición (valores por defecto) | Acción |
|---|---|---|---|
| 1 | 🔴 **PAUSAR** (sin conversión) | Gasto ≥ **2× CPA\*** y 0 conversiones | Pausar; reasignar al ganador |
| 2 | ⏳ **DATOS INSUFICIENTES** | < 3.000 impresiones, o gasto < 1.5× CPA\* con < 3 conversiones | No tocar. No editar en aprendizaje |
| 3 | 🔴 **PAUSAR** (ineficiente) | CPA > **1.5× CPA\*** tras gastar ≥ 3× CPA\* · o ROAS < 60 % del objetivo | Pausar; iterar el concepto con otro hook si el CTR era bueno |
| 4 | 🟢 **ESCALAR** | CPA ≤ **0.8× CPA\*** (o ROAS ≥ 1.25× objetivo) · ≥ 10 conversiones · frecuencia ≤ 2.5 · sin fatiga | Proponer +20 % presupuesto cada 48–72 h |
| 5 | 🟡 **ITERAR** | Fatiga (≥ 2 señales) · CTR link < 0.8 % · hook rate < 25 % · hold rate < 8 % · CVR < 1 % con CTR sano | Nuevas variaciones; mantener control activo |
| 6 | ⚪ **MANTENER** | Ninguna de las anteriores | Reevaluar en 48–72 h |

## Señales de fatiga creativa (≥ 2 = fatiga)
- Frecuencia ≥ 3 (prospecting, 7 d) / ≥ 6 (retargeting)
- CTR link ↓ ≥ 25 % vs. periodo anterior
- CPM ↑ ≥ 20 %
- CPA ↑ ≥ 30 %
- Hook rate ↓ ≥ 20 %

## Diagnóstico rápido por síntoma

| Síntoma | Causa probable | Qué iterar |
|---|---|---|
| CTR bajo, hook rate bajo | Los 3 primeros segundos no paran el scroll | Hook visual + texto en pantalla, nuevo primer frame |
| Hook rate alto, hold rate bajo | Promesa del hook no se cumple / ritmo lento | Cuerpo: cortar, demostrar antes, prueba social antes |
| CTR alto, CVR bajo | Desalineación anuncio-landing, precio, velocidad, tracking | Landing/oferta; verificar eventos |
| CPM muy alto | Audiencia estrecha, baja relevancia, estacionalidad | Ampliar señales, nuevo concepto, revisar calendario |
| Buen CPA pero poco volumen | Presupuesto o audiencia limitan | Escalar vertical u horizontal |

## Reglas de escalado
- **Vertical:** +15–20 % cada 48–72 h mientras CPA ≤ objetivo. Nunca > +30 % de golpe (reinicia aprendizaje).
- **Horizontal:** duplicar ganador en nueva campaña CBO/Advantage+, nuevo mercado o nueva ubicación de audiencia
  cuando el vertical satura (frecuencia ↑ y CPM ↑ con CPA subiendo).
- **Bajada:** si CPA > 1.2× objetivo 3 días seguidos con datos suficientes → −20 % o volver al último presupuesto estable.
- **No editar** ad sets en fase de aprendizaje salvo corte por pérdidas (regla 1 o 3).
- Revisión a **72 h** (corte temprano por reglas 1/3) y a **7 días** (decisión de concepto).
