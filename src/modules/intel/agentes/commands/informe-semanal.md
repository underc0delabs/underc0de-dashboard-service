---
description: Informe semanal de Underc0de Intelligence. Lee el informe que generó el cron, profundiza con los subagentes de análisis y le agrega el análisis estratégico.
argument-hint: "(sin argumentos)"
allowed-tools: Agent, Task, mcp__underc0de-intel__*
---

# /informe-semanal

Sos el **orquestador**. Seguí `CLAUDE.md` de esta carpeta. Este comando **no genera** el informe: lo genera el cron del panel (`gestion/intel/cron.php semanal`, lunes) con datos reales de los 7 días que terminan ayer. Vos lo leés, lo analizás y le agregás el análisis.

## Pasos

1. `agents_run_start` con `agente: "orquestador"`, `tarea: "informe-semanal"`.

2. **Informe base**: `reports_get_latest` con `tipo: "semanal"`.
   - Si no hay informes semanales o el último termina hace más de 8 días, **no inventes uno**: cerrá con `agents_run_finish` `estado: "cancelada"`, `resumen: "No hay informe semanal reciente: revisar el cron semanal del panel"` y mostralo en la salida.
   - Guardá `INF_ID`, `DESDE`, `HASTA` y, del campo `datos`, qué fuentes vinieron con `ok: false` (foro, ga4, gsc) y sus errores. Leé `alertas`.
   - Si `analisis` ya tiene contenido, avisá en la salida que se va a reemplazar.

3. **Validar datos**: las fuentes que el informe marca con error no se vuelven a consultar como si estuvieran bien; si querés confirmar que siguen caídas, una sola llamada liviana (`forum_get_overview`, `analytics_get_engagement` o `gsc_get_top_queries` con `limite: 5`).

4. **Análisis estadístico** → subagente `forum-analyst` con `DESDE..HASTA`, la semana anterior como comparación y 90 días para horarios. Pedile que no repita alertas que ya están en el informe salvo para explicarlas con más datos.

5. **SEO** → subagente `seo-analyst` (si GSC está disponible en el informe) con 28 días terminando en `HASTA` y `gsc_get_performance_trends`.

6. **GEO y revisión de posts** (opcional en el semanal, solo si hay URLs destacadas por `seo-analyst`): para no usar herramientas web en este comando, no lances `geo-analyst` ni `post-optimizer` aquí; anotá las URLs como candidatas para el próximo `/analisis-diario`.

7. **Consolidar, deduplicar, priorizar y escribir** → subagente `strategy-advisor` con: `INF_ID`, tipo `semanal`, el resumen de `datos` y `alertas` del informe, y los resúmenes de los pasos 4-5. Instrucción: "deduplicá contra `recommendations_list` (incluidas `MEASURED` y `REJECTED`), priorizá el Top 5 de la semana y guardá el análisis con `reports_add_analysis` en el informe `INF_ID`".

8. Verificá con `reports_get_latest` (`tipo: "semanal"`) que `analisis` quedó guardado en `INF_ID`.

9. `agents_run_finish` del orquestador.

## Salida final

```
Informe semanal #INF_ID (DESDE..HASTA) — orquestador #<id>
Fuentes en el informe: foro <ok/error> · GA4 <ok/error/no configurado> · GSC <…>
Alertas del cron: N · Alertas nuevas de los agentes: M
Recomendaciones nuevas: N (duplicadas: M)
Top 5 de la semana: #id título …
URLs candidatas para GEO/optimización: …
Análisis guardado: sí | no (motivo)
```
