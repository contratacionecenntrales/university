---
description: Workflow D — Autopiloto diario: medir, pausar perdedores, crear pruebas en pausa y proponer escalados
argument-hint: [simular | ejecutar] [ruta CRM opcional]
---
Ejecuta `workflows/D-autopiloto-diario.md` con: $ARGUMENTS

Por defecto simula (`python3 scripts/metaads.py autopilot`). Solo usa `--execute` si el usuario escribió
«ejecutar» en este mensaje. Presenta: acciones AUTO hechas, propuestas pendientes (escalados), More → Better → New
y el enlace al dashboard. Nunca cambies la sección `autopilot` de config/account.json por tu cuenta.
