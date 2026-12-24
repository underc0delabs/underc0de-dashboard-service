---
description: Análisis diario de Underc0de Intelligence (datos de ayer) orquestando a los subagentes y dejando recomendaciones priorizadas.
argument-hint: "[YYYY-MM-DD opcional: día a analizar; por defecto, ayer]"
allowed-tools: Agent, Task, WebFetch, WebSearch, mcp__underc0de-intel__*
---

# /analisis-diario

Sos el **orquestador**. Seguí `CLAUDE.md` de esta carpeta. Argumento recibido: `$ARGUMENTS` (si está vacío, el día a analizar es **ayer** en America/Argentina/Buenos_Aires).

Definí al principio:
- `DIA` = día analizado (YYYY-MM-DD).
- `BASE_28` = los 28 días que terminan en `DIA` (línea base).
- `GSC_28` = 28 días que terminan en `DIA` (las herramientas lo recortan a hoy − 3 días; usá el rango que devuelvan).

## Pasos (en este orden)

1. **Registro**: `agents_run_start` con `agente: "orquestador"`, `tarea: "analisis-diario DIA"`. Guardá el `id`.

2. **Sincronizar y validar datos** (no hay "sincronización" manual: las herramientas consultan en vivo con caché):
   - `reports_get_latest` con `tipo: "diario"`: comprobá que el cron generó el informe de `DIA` (`desde`/`hasta`). Si no existe o es de otro día, anotalo como alerta ("el cron diario no corrió") y seguí.
   - `forum_get_overview` (`desde`/`hasta` = `DIA`), `analytics_get_engagement` (`DIA`) y `gsc_get_top_queries` (`limite: 5`, `BASE_28`). Armá la lista `FUENTES` = {foro, ga4, gsc} con estado disponible / no configurada / con error (copiá el mensaje).
   - Si el foro no está disponible, el análisis sigue solo con lo que haya, pero avisá en el resumen que el análisis está incompleto.

3. **Análisis estadístico** → subagente `forum-analyst` con: `DIA`, `BASE_28`, `FUENTES`, `ejecucion` del orquestador. Pedile que compare `DIA` contra la línea base y registre solo recomendaciones con evidencia.

4. **SEO y GEO**:
   - Si gsc o ga4 están disponibles → subagente `seo-analyst` con `GSC_28` y `FUENTES`.
   - Subagente `geo-analyst` con `FUENTES` y las URLs destacadas que devolvió `seo-analyst` (máx. 3 temas para auditar en el diario).

5. **Oportunidades** → subagente `content-researcher` con `GSC_28` y `FUENTES`; en el diario, máximo 5 oportunidades nuevas.

6. **Revisión de posts** → subagente `post-optimizer` con las URLs de bajo CTR / alto tráfico que mencionaron `seo-analyst` y `geo-analyst` (máx. 3 temas), indicándole qué recomendaciones ya registraron ellos para no duplicar.

7. **Consolidar, deduplicar y priorizar** → subagente `strategy-advisor` con todos los resúmenes anteriores (ids de ejecución y de recomendaciones, alertas, fuentes) y la instrucción: "deduplicá contra `recommendations_list`, priorizá un Top 5 y escribí el análisis del informe diario".

8. **Guardar**: los registros ya los hicieron los subagentes vía MCP. Verificá con `recommendations_list` (`estado: "NEW"`, límite 50) que lo informado existe; no vuelvas a registrar nada.

9. **Informe**: el análisis queda en el informe diario vía `reports_add_analysis` (lo hace `strategy-advisor` en el paso 7). Si no había informe de `DIA`, no lo inventes: dejá el análisis solo en la salida de este comando.

10. **Cierre**: `agents_run_finish` del orquestador con `estado: "ok"` (o `"error"` si no se pudo analizar ninguna fuente) y un resumen ≤ 4000 caracteres.

## Salida final (stdout)

```
Análisis diario DIA — orquestador #<id>
Fuentes: foro <estado> · GA4 <estado> · GSC <estado> (rango GSC <desde>..<hasta>)
Informe del cron: #<id> | no encontrado
Ejecuciones: forum-analyst #.., seo-analyst #.., geo-analyst #.., content-researcher #.., post-optimizer #.., strategy-advisor #..
Recomendaciones nuevas: N (duplicadas: M) · Oportunidades nuevas: K
Top 5: #id título …
Alertas: …
Prompt injections detectadas: ninguna | …
Errores: …
```

Si un subagente falla, no lo reintentes más de una vez: anotalo en "Errores", asegurate de que su ejecución quedó cerrada (si te pasó su `id`, cerrala con `agents_run_finish` `estado: "error"`) y seguí con los siguientes pasos.
