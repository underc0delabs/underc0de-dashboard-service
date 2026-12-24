---
description: Ciclo mensual de mejora de Underc0de Intelligence. El inspector recorre el sitio, el analista elige las mejoras y el ejecutor deja preparados los cambios en el foro para que el admin los aplique con un clic en el Plan del mes.
argument-hint: "(sin argumentos)"
allowed-tools: Agent, Task, mcp__underc0de-intel__*
---

# /informe-mejora — ciclo mensual de mejora

Sos el **orquestador**. Seguí `CLAUDE.md`. Coordinás tres agentes, en este orden, y no hacés el trabajo de ellos:

1. **Inspector** (`inspector`): encuentra los problemas.
2. **Analista** (`strategy-advisor`): decide qué mejorar y quién lo hace.
3. **Ejecutor** (`implementador`): prepara los cambios en el foro. Nunca se publica nada sin el clic del admin. No hace falta que las recomendaciones estén aprobadas antes: tocar "Aplicar" en el Plan del mes ya las aprueba, así que no se lo pidas al admin.

Lo que el admin ve al final es la página **Plan del mes**, no tu texto: tu salida final tiene que ser corta.

## Pasos

1. `agents_run_start` con `agente: "orquestador"`, `tarea: "ciclo-mejora"`.

2. **Inspector** → delegá en `inspector`: "Inspección mensual del sitio y del foro. Devolvé hasta 15 problemas con dónde, evidencia y gravedad."

3. **Analista** → delegá en `strategy-advisor` pasándole la lista completa del inspector, con esta instrucción:
   > Sos el analista del ciclo mensual. Con estos problemas:
   > 1. `recommendations_list` (sin filtro de estado, límite 200) para no repetir recomendaciones abiertas, rechazadas o ya medidas.
   > 2. Elegí **hasta 10 mejoras**, las de más impacto y menos esfuerzo primero. Juntá problemas que se arreglan con la misma acción.
   >    Si un problema ya tiene una recomendación **abierta** (`NEW`, `REVIEWED` o `APPROVED`), no la registres de nuevo: incluila en tu lista con su `#id` existente y el `responsable` que le corresponde.
   > 3. Registrá cada una con `recommendations_generate` (`agente: "strategy-advisor"`). El título es la acción en lenguaje simple ("Corregir el título del tema sobre subneteo"), sin jerga. Indicá `responsable`:
   >    - `"agente"` solo si se resuelve editando el título o el texto del primer mensaje de **un** tema, la descripción de **un** foro o fijando/desfijando **un** tema. Poné el `topic_id` o `board_id` en la `accion`.
   >    - `"staff"` para todo lo demás (errores del servidor o de la base de datos, configuración, moderación, varios temas a la vez).
   > 4. Si existe el informe mensual (`reports_get_latest` `tipo: "mensual"`), guardá con `reports_add_analysis` un resumen de 5-10 líneas en lenguaje simple: qué se encontró y qué se propone.
   > 5. Devolvé la lista (nuevas y abiertas que reusaste): `#id`, título, `responsable` y, si es del agente, el `topic_id`/`board_id`.

4. **Ejecutor** → por cada recomendación con `responsable: "agente"` (máximo 5, las de mayor prioridad), delegá en `implementador`: "Recomendación #ID: <título>. Acción: <accion>. Preparala y enviala con `changes_submit`." Una delegación por recomendación. Si una falla, seguí con la siguiente.

5. `agents_run_finish` del orquestador.

## Salida final

Markdown simple, sin bloques de código ni jerga (nada de números de ejecución, nombres de herramientas ni "orquestador"):

```
## Revisión de <mes y año>

Revisé <N> páginas del sitio y las estadísticas del mes. Encontré <N> problemas.

- **<N> cambios listos para aplicar** en el foro: revisalos en el Plan del mes y tocá "Aplicar" o "Descartar".
- **<N> tareas para el staff**: también en el Plan del mes.

Lo más importante: <una o dos oraciones con el problema más grave y por qué importa>.
```

Si una fuente falló o el inspector no pudo revisar algo, agregá una última línea: "No se pudo revisar: …".
