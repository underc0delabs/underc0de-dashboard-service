'use strict';

/**
 * Underc0de Intelligence (antes underc0de.com/gestion/intel.php, MySQL): tablas intel_*.
 *
 * - Se conservan los nombres de tabla y de columna del sistema viejo (snake_case): el servidor
 *   MCP y los agentes devuelven estas filas tal cual y las instrucciones de los agentes usan
 *   esos nombres (metrica_exito, creado_en…).
 * - Los ENUM de MySQL son VARCHAR + CHECK; DATETIME/TIMESTAMP → timestamptz.
 * - intel_informes.datos/alertas son TEXT con JSON (Postgres 9.2: sin JSONB).
 * - legacy_id = id en MySQL (importación re-ejecutable hasta el corte); NULL en lo nuevo. Único.
 * - intel_mcp_tokens.creado_por_admin_id: cuenta del panel que creó el token; si esa cuenta se
 *   desactiva o pierde el rol, el token deja de valer.
 * - actualizado_en (recomendaciones y borradores) lo mantiene un trigger, como el ON UPDATE de MySQL,
 *   salvo que el UPDATE lo cambie explícitamente (la importación conserva el valor de origen).
 *
 * Postgres 9.2: sin IF NOT EXISTS en índices ni ON CONFLICT; se pregunta antes.
 */
const TABLES = [
  'intel_borrador_historial',
  'intel_borradores',
  'intel_cache',
  'intel_auditoria',
  'intel_ejecuciones',
  'intel_recomendaciones',
  'intel_oportunidades',
  'intel_informes',
  'intel_mcp_tokens',
  'intel_cambios',
  'intel_agente_trabajos',
];

const inList = (values) => values.map((v) => `'${v}'`).join(', ');

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const exists = (t) => queryInterface.tableExists(t);

    await q(`
      CREATE OR REPLACE FUNCTION intel_touch_actualizado_en() RETURNS trigger AS $$
      BEGIN
        IF NEW.actualizado_en IS NOT DISTINCT FROM OLD.actualizado_en THEN
          NEW.actualizado_en := now();
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);

    if (!(await exists('intel_cache'))) {
      await q(`CREATE TABLE intel_cache (
        clave VARCHAR(64) PRIMARY KEY,
        endpoint VARCHAR(40) NOT NULL,
        respuesta TEXT NOT NULL,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        expira_en TIMESTAMPTZ NOT NULL)`);
      await q(`CREATE INDEX intel_cache_expira_idx ON intel_cache (expira_en)`);
      await q(`CREATE INDEX intel_cache_endpoint_idx ON intel_cache (endpoint)`);
    }

    if (!(await exists('intel_auditoria'))) {
      await q(`CREATE TABLE intel_auditoria (
        id SERIAL PRIMARY KEY,
        usuario_id INTEGER NULL,
        usuario VARCHAR(50) NOT NULL DEFAULT '',
        accion VARCHAR(60) NOT NULL,
        detalle VARCHAR(500) NOT NULL DEFAULT '',
        ip VARCHAR(45) NOT NULL DEFAULT '',
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_auditoria_fecha_idx ON intel_auditoria (creado_en)`);
      await q(`CREATE INDEX intel_auditoria_usuario_idx ON intel_auditoria (usuario, creado_en)`);
    }

    if (!(await exists('intel_ejecuciones'))) {
      await q(`CREATE TABLE intel_ejecuciones (
        id SERIAL PRIMARY KEY,
        agente VARCHAR(40) NOT NULL,
        tarea VARCHAR(120) NOT NULL DEFAULT '',
        estado VARCHAR(10) NOT NULL DEFAULT 'en_curso' CHECK (estado IN (${inList(['en_curso', 'ok', 'error', 'cancelada'])})),
        resumen TEXT NULL,
        error VARCHAR(500) NULL,
        inicio TIMESTAMPTZ NOT NULL,
        fin TIMESTAMPTZ NULL,
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_ejecuciones_agente_idx ON intel_ejecuciones (agente, inicio)`);
      await q(`CREATE INDEX intel_ejecuciones_estado_idx ON intel_ejecuciones (estado, inicio)`);
    }

    if (!(await exists('intel_recomendaciones'))) {
      await q(`CREATE TABLE intel_recomendaciones (
        id SERIAL PRIMARY KEY,
        agente VARCHAR(40) NOT NULL,
        ejecucion_id INTEGER NULL,
        titulo VARCHAR(200) NOT NULL,
        problema TEXT NOT NULL,
        evidencia TEXT NOT NULL,
        impacto VARCHAR(300) NOT NULL DEFAULT '',
        esfuerzo VARCHAR(5) NOT NULL DEFAULT 'medio' CHECK (esfuerzo IN (${inList(['bajo', 'medio', 'alto'])})),
        confianza VARCHAR(5) NOT NULL DEFAULT 'media' CHECK (confianza IN (${inList(['baja', 'media', 'alta'])})),
        accion TEXT NOT NULL,
        responsable VARCHAR(6) NULL CHECK (responsable IS NULL OR responsable IN (${inList(['agente', 'staff'])})),
        prioridad SMALLINT NOT NULL DEFAULT 50,
        metrica_exito VARCHAR(300) NOT NULL DEFAULT '',
        validacion VARCHAR(300) NOT NULL DEFAULT '',
        estado VARCHAR(12) NOT NULL DEFAULT 'NEW' CHECK (estado IN (${inList(['NEW', 'REVIEWED', 'APPROVED', 'IN_PROGRESS', 'IMPLEMENTED', 'MEASURED', 'REJECTED'])})),
        motivo_rechazo VARCHAR(500) NULL,
        metrica_inicial VARCHAR(200) NULL,
        fecha_implementacion DATE NULL,
        objetivo VARCHAR(200) NULL,
        ventana_medicion VARCHAR(60) NULL,
        resultado VARCHAR(500) NULL,
        variacion VARCHAR(60) NULL,
        confianza_resultado VARCHAR(5) NULL CHECK (confianza_resultado IS NULL OR confianza_resultado IN (${inList(['baja', 'media', 'alta'])})),
        factores_externos VARCHAR(500) NULL,
        huella CHAR(64) NOT NULL UNIQUE,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_recomendaciones_estado_idx ON intel_recomendaciones (estado, prioridad)`);
      await q(`CREATE TRIGGER intel_recomendaciones_touch BEFORE UPDATE ON intel_recomendaciones
               FOR EACH ROW EXECUTE PROCEDURE intel_touch_actualizado_en()`);
    }

    if (!(await exists('intel_oportunidades'))) {
      await q(`CREATE TABLE intel_oportunidades (
        id SERIAL PRIMARY KEY,
        titulo VARCHAR(200) NOT NULL,
        categoria VARCHAR(120) NOT NULL DEFAULT '',
        palabra_clave VARCHAR(150) NOT NULL,
        secundarias VARCHAR(500) NOT NULL DEFAULT '',
        intencion VARCHAR(14) NOT NULL DEFAULT 'informacional' CHECK (intencion IN (${inList(['informacional', 'navegacional', 'transaccional', 'comercial', 'mixta'])})),
        evidencia TEXT NOT NULL,
        competencia VARCHAR(300) NULL,
        relacionado TEXT NULL,
        justificacion TEXT NOT NULL,
        prioridad SMALLINT NOT NULL DEFAULT 50,
        estado VARCHAR(12) NOT NULL DEFAULT 'nueva' CHECK (estado IN (${inList(['nueva', 'en_borrador', 'descartada'])})),
        agente VARCHAR(40) NOT NULL DEFAULT '',
        fecha_investigacion DATE NOT NULL,
        huella CHAR(64) NOT NULL UNIQUE,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_oportunidades_estado_idx ON intel_oportunidades (estado, prioridad)`);
    }

    if (!(await exists('intel_borradores'))) {
      await q(`CREATE TABLE intel_borradores (
        id SERIAL PRIMARY KEY,
        oportunidad_id INTEGER NULL,
        titulo VARCHAR(100) NOT NULL,
        contenido TEXT NOT NULL,
        board_id INTEGER NULL,
        fuentes TEXT NULL,
        revision TEXT NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'IDEA' CHECK (estado IN (${inList(['IDEA', 'RESEARCHING', 'DRAFT', 'REVIEW', 'READY_FOR_APPROVAL', 'APPROVED', 'PUBLISHING', 'PUBLISHED', 'REJECTED', 'FAILED', 'CANCELLED'])})),
        version INTEGER NOT NULL DEFAULT 1,
        creado_por VARCHAR(50) NOT NULL DEFAULT '',
        aprobado_por VARCHAR(50) NULL,
        aprobado_en TIMESTAMPTZ NULL,
        version_aprobada INTEGER NULL,
        clave_publicacion CHAR(32) NULL UNIQUE,
        topic_id INTEGER NULL,
        url_publicada VARCHAR(255) NULL,
        publicado_en TIMESTAMPTZ NULL,
        error VARCHAR(500) NULL,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_borradores_estado_idx ON intel_borradores (estado)`);
      await q(`CREATE TRIGGER intel_borradores_touch BEFORE UPDATE ON intel_borradores
               FOR EACH ROW EXECUTE PROCEDURE intel_touch_actualizado_en()`);
    }

    if (!(await exists('intel_borrador_historial'))) {
      await q(`CREATE TABLE intel_borrador_historial (
        id SERIAL PRIMARY KEY,
        borrador_id INTEGER NOT NULL REFERENCES intel_borradores (id) ON DELETE CASCADE,
        usuario VARCHAR(50) NOT NULL,
        accion VARCHAR(40) NOT NULL,
        estado_desde VARCHAR(20) NULL,
        estado_hasta VARCHAR(20) NULL,
        version INTEGER NOT NULL DEFAULT 1,
        detalle VARCHAR(500) NOT NULL DEFAULT '',
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_borrador_historial_borrador_idx ON intel_borrador_historial (borrador_id, id)`);
    }

    if (!(await exists('intel_informes'))) {
      await q(`CREATE TABLE intel_informes (
        id SERIAL PRIMARY KEY,
        tipo VARCHAR(8) NOT NULL CHECK (tipo IN (${inList(['diario', 'semanal', 'mensual'])})),
        desde DATE NOT NULL,
        hasta DATE NOT NULL,
        datos TEXT NOT NULL,
        analisis TEXT NULL,
        alertas TEXT NULL,
        generado_en TIMESTAMPTZ NOT NULL,
        generado_por VARCHAR(50) NOT NULL DEFAULT 'cron',
        legacy_id INTEGER NULL UNIQUE,
        CONSTRAINT intel_informes_periodo_uq UNIQUE (tipo, desde, hasta))`);
    }

    if (!(await exists('intel_mcp_tokens'))) {
      await q(`CREATE TABLE intel_mcp_tokens (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(80) NOT NULL,
        hash CHAR(64) NOT NULL UNIQUE,
        prefijo VARCHAR(12) NOT NULL,
        permite_escritura BOOLEAN NOT NULL DEFAULT true,
        creado_por VARCHAR(50) NOT NULL DEFAULT '',
        creado_por_admin_id INTEGER NULL,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        ultimo_uso TIMESTAMPTZ NULL,
        revocado_en TIMESTAMPTZ NULL,
        legacy_id INTEGER NULL UNIQUE)`);
    }

    if (!(await exists('intel_cambios'))) {
      await q(`CREATE TABLE intel_cambios (
        id SERIAL PRIMARY KEY,
        recomendacion_id INTEGER NOT NULL,
        estado VARCHAR(12) NOT NULL DEFAULT 'BORRADOR' CHECK (estado IN (${inList(['BORRADOR', 'PROPUESTO', 'APROBADO', 'APLICANDO', 'APLICADO', 'RECHAZADO', 'FALLIDO', 'REVIRTIENDO', 'REVERTIDO'])})),
        resumen VARCHAR(1000) NOT NULL,
        acciones TEXT NOT NULL,
        guia_manual TEXT NULL,
        metrica_inicial VARCHAR(500) NOT NULL,
        ventana_medicion VARCHAR(120) NULL,
        huella_propuesta CHAR(64) NULL,
        propuesto_por VARCHAR(100) NOT NULL,
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        aprobado_por VARCHAR(100) NULL,
        aprobado_en TIMESTAMPTZ NULL,
        aplicado_en TIMESTAMPTZ NULL,
        revertido_en TIMESTAMPTZ NULL,
        motivo_rechazo VARCHAR(500) NULL,
        error VARCHAR(1000) NULL,
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_cambios_rec_idx ON intel_cambios (recomendacion_id)`);
      await q(`CREATE INDEX intel_cambios_estado_idx ON intel_cambios (estado, id)`);
    }

    if (!(await exists('intel_agente_trabajos'))) {
      await q(`CREATE TABLE intel_agente_trabajos (
        id SERIAL PRIMARY KEY,
        tarea VARCHAR(40) NOT NULL,
        argumento VARCHAR(40) NOT NULL DEFAULT '',
        estado VARCHAR(10) NOT NULL DEFAULT 'PENDIENTE' CHECK (estado IN (${inList(['PENDIENTE', 'EN_CURSO', 'OK', 'ERROR', 'CANCELANDO', 'CANCELADO'])})),
        origen VARCHAR(20) NOT NULL DEFAULT 'manual',
        solicitado_por VARCHAR(100) NOT NULL,
        modelo VARCHAR(60) NOT NULL DEFAULT '',
        creado_en TIMESTAMPTZ NOT NULL DEFAULT now(),
        inicio TIMESTAMPTZ NULL,
        fin TIMESTAMPTZ NULL,
        progreso VARCHAR(255) NOT NULL DEFAULT '',
        llamadas_api INTEGER NOT NULL DEFAULT 0,
        tokens_entrada INTEGER NOT NULL DEFAULT 0,
        tokens_salida INTEGER NOT NULL DEFAULT 0,
        tokens_cache INTEGER NOT NULL DEFAULT 0,
        costo_usd NUMERIC(8,4) NOT NULL DEFAULT 0,
        resultado TEXT NULL,
        registro TEXT NULL,
        error VARCHAR(1000) NULL,
        legacy_id INTEGER NULL UNIQUE)`);
      await q(`CREATE INDEX intel_agente_trabajos_estado_idx ON intel_agente_trabajos (estado, id)`);
      await q(`CREATE INDEX intel_agente_trabajos_creado_idx ON intel_agente_trabajos (creado_en)`);
    }
  },

  async down(queryInterface) {
    for (const t of TABLES) {
      await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${t}`);
    }
    await queryInterface.sequelize.query(`DROP FUNCTION IF EXISTS intel_touch_actualizado_en()`);
  },
};
