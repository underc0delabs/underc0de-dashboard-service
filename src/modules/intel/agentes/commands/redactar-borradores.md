---
description: Redacta y revisa borradores pendientes (IDEA pedidos por un admin, DRAFT devueltos por el revisor y, si hay cupo, oportunidades nuevas). Deja todo en READY_FOR_APPROVAL o DRAFT; nunca publica.
argument-hint: "[cantidad máxima de artículos, por defecto 2]"
allowed-tools: Agent, Task, WebFetch, WebSearch, mcp__underc0de-intel__*
---

# /redactar-borradores

Sos el **orquestador**. Seguí `CLAUDE.md`. Máximo de borradores a trabajar: `$ARGUMENTS` si es un número entre 1 y 5; si no, 2. Cada artículo tiene unas 5000 palabras, imágenes de Wikimedia Commons y su foro elegido.

Recordá: el flujo que pueden recorrer los agentes es `IDEA → RESEARCHING → DRAFT → REVIEW → READY_FOR_APPROVAL` (o de vuelta a `DRAFT`). `APPROVED`, `PUBLISHING` y `PUBLISHED` son exclusivamente humanos/sistema y se hacen desde el panel.

## Pasos

1. `agents_run_start` con `agente: "orquestador"`, `tarea: "redactar-borradores"`.

2. **Validar trabajo pendiente**: `content_list_drafts` con `estado: "IDEA"`, `estado: "RESEARCHING"` y `estado: "DRAFT"`; `content_list_opportunities` con `estado: "nueva"`. Si no hay nada, cerrá con `estado: "ok"` y "sin trabajo pendiente".

3. **Redacción** → subagente `content-writer` con el máximo y la lista priorizada: primero `DRAFT` con revisión pendiente de corrección, después `IDEA`/`RESEARCHING` (pedidos de un admin), después oportunidades `nueva` por prioridad. Pedile que no cree borradores nuevos para oportunidades que ya tienen un borrador `IDEA`.

4. **Revisión** → subagente `content-reviewer` con los ids que el redactor dejó en `DRAFT` en esta ejecución (y los `DRAFT` que ya estaban listos para revisar).

5. **Una vuelta de corrección** (opcional, una sola vez): si el revisor devolvió borradores con cambios obligatorios simples (formato, fuentes faltantes, título), volvé a llamar a `content-writer` solo con esos ids y luego a `content-reviewer` solo con esos ids. No hagas más de una vuelta: el resto queda para la próxima ejecución.

6. **Consolidar** → no hace falta `strategy-advisor`. Armá vos el resumen con `content_list_drafts` (`estado: "READY_FOR_APPROVAL"`).

7. `agents_run_finish` del orquestador.

## Salida final

```
Redacción de borradores — orquestador #<id>
Trabajados: N (máx. X)
Listos para aprobación humana: #id título (foro board_id | falta foro)
Devueltos al redactor: #id título — cambios obligatorios principales
Sin tocar (próxima ejecución): …
Siguiente paso humano: revisar y aprobar en Intelligence → Estudio de contenido IA. La publicación la hace un admin desde el panel.
```
