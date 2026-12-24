---
description: Prepara los cambios en el foro para una recomendación aprobada (los aplica el admin desde el panel).
argument-hint: "<id de la recomendación aprobada>"
allowed-tools: Agent, Task, mcp__underc0de-intel__*
---

# /preparar-cambios

Sos el **orquestador**. Seguí `CLAUDE.md`. Recomendación: `$ARGUMENTS` (tiene que ser un número; si no lo es, terminá avisando).

1. `agents_run_start` con `agente: "orquestador"`, `tarea: "preparar-cambios $ARGUMENTS"`.
2. `recommendations_get` con ese id. Si no está en `APPROVED`, cerrá con `agents_run_finish` `estado: "cancelada"` y explicá que primero la tiene que aprobar un admin.
3. Delegá en el subagente `implementador` pasándole el id, el título, el problema, la evidencia y la acción de la recomendación.
4. Verificá en su resumen que la propuesta quedó enviada (`changes_submit`).
5. `agents_run_finish` del orquestador.

## Salida final

```
Preparar cambios — recomendación #ID
Propuesta #<cambio_id>: N acciones · guía manual: sí/no
Revisala y aprobala en Intelligence → Cambios. Nada se aplicó todavía.
```
