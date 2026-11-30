---
description: Workflow C — Genera el dashboard diario Meta Ads Command Center con datos reales
argument-hint: [cuenta act_ID] (o "demo")
---
Ejecuta el workflow `workflows/C-command-center.md` con: $ARGUMENTS

Si el argumento es "demo", ejecuta `python3 scripts/command_center.py --demo --out reports/` y explica que los
datos son ficticios. En otro caso extrae vía MCP (solo lectura), genera el dashboard y entrega el parte diario.
