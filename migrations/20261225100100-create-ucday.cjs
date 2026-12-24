'use strict';

/**
 * Underc0de Day (antes underc0deday.com/backoffice, PHP + MySQL `ucday_sistema`) dentro del panel.
 *
 * Todo pertenece a una EDICIÓN (ucday_ediciones: 2026, 2027…). Las tablas y columnas son las del
 * sistema viejo (mismos nombres, en snake_case) más:
 * - edicion_id: a qué edición pertenece la fila (se borra con la edición).
 * - legacy_id: id en el sistema viejo (importación re-ejecutable hasta el corte); NULL en lo que se
 *   crea desde el panel. Único por tabla.
 * - created_at / updated_at.
 * Datos separados de la gestión interna: las empresas y el staff del evento NO son los de gestión.
 *
 * Relaciones (igual que MySQL): áreas.encargado, egresos.encargado, empresas.area / tipo_stand e
 * ingresos.nivel quedan en NULL si se borra el registro apuntado; area_staff se borra con el área o
 * con la persona; los ingresos se borran con su empresa. La API además exige que el registro
 * apuntado sea de la MISMA edición.
 *
 * ucday_config: configuración global (cotización del dólar: modo, tipo, valor, última
 * actualización). El nombre y la fecha del evento son de cada edición.
 *
 * Postgres 9.2: sin IF NOT EXISTS en índices ni ON CONFLICT; se pregunta antes.
 */
const ts = (Sequelize) => ({
  created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
  updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
});

const fk = (Sequelize, table, onDelete, allowNull = true) => ({
  type: Sequelize.INTEGER,
  allowNull,
  references: { model: table, key: 'id' },
  onUpdate: 'CASCADE',
  onDelete,
});

const edicion = (Sequelize) => fk(Sequelize, 'ucday_ediciones', 'CASCADE', false);
const id = (Sequelize) => ({ type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false });
const legacy = (Sequelize) => ({ type: Sequelize.INTEGER, allowNull: true, unique: true });
const bool = (Sequelize) => ({ type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false });
const money = (Sequelize, p = 15) => ({ type: Sequelize.DECIMAL(p, 2), allowNull: false, defaultValue: 0 });

module.exports = {
  async up(queryInterface, Sequelize) {
    const create = async (name, cols, indexes = []) => {
      if (await queryInterface.tableExists(name)) return;
      await queryInterface.createTable(name, cols);
      for (const [columns, opts] of indexes) await queryInterface.addIndex(name, columns, opts);
    };

    await create(
      'ucday_ediciones',
      {
        id: id(Sequelize),
        nombre: { type: Sequelize.STRING(120), allowNull: false },
        anio: { type: Sequelize.INTEGER, allowNull: false },
        fecha_evento: { type: Sequelize.DATEONLY, allowNull: true },
        event_id: {
          type: Sequelize.UUID,
          allowNull: true,
          references: { model: 'Events', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['anio'], { name: 'ucday_ediciones_anio_idx' }]],
    );

    await create('ucday_config', {
      clave: { type: Sequelize.STRING(64), allowNull: false, primaryKey: true },
      valor: { type: Sequelize.TEXT, allowNull: true },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
    });

    await create(
      'ucday_staff',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        nombre: { type: Sequelize.STRING(120), allowNull: false },
        contacto: { type: Sequelize.STRING(160), allowNull: true },
        notas: { type: Sequelize.STRING(255), allowNull: true },
        necesita_seguro: bool(Sequelize),
        es_voluntario: bool(Sequelize),
        tiene_remera: bool(Sequelize),
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_staff_edicion_idx' }]],
    );

    await create(
      'ucday_niveles_sponsoreo',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        nombre: { type: Sequelize.STRING(120), allowNull: false },
        precio: money(Sequelize),
        descripcion: { type: Sequelize.STRING(255), allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_niveles_edicion_idx' }]],
    );

    await create(
      'ucday_tipos_stand',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        nombre: { type: Sequelize.STRING(120), allowNull: false },
        descripcion: { type: Sequelize.STRING(255), allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_tipos_stand_edicion_idx' }]],
    );

    await create(
      'ucday_areas',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        nombre: { type: Sequelize.STRING(160), allowNull: false },
        cantidad_espacios: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        encargado_id: fk(Sequelize, 'ucday_staff', 'SET NULL'),
        notas: { type: Sequelize.STRING(255), allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [
        [['edicion_id'], { name: 'ucday_areas_edicion_idx' }],
        [['encargado_id'], { name: 'ucday_areas_encargado_idx' }],
      ],
    );

    await create(
      'ucday_area_staff',
      {
        area_id: { ...fk(Sequelize, 'ucday_areas', 'CASCADE', false), primaryKey: true },
        staff_id: { ...fk(Sequelize, 'ucday_staff', 'CASCADE', false), primaryKey: true },
      },
      [[['staff_id'], { name: 'ucday_area_staff_staff_idx' }]],
    );

    await create(
      'ucday_empresas',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        fecha_inscripcion: { type: Sequelize.DATEONLY, allowNull: true },
        nombre: { type: Sequelize.STRING(180), allowNull: false },
        responsable: { type: Sequelize.STRING(160), allowNull: true },
        telefono: { type: Sequelize.STRING(60), allowNull: true },
        // Columna vieja (ya no está en el formulario): se conserva lo importado.
        tipo_stand_id: fk(Sequelize, 'ucday_tipos_stand', 'SET NULL'),
        area_id: fk(Sequelize, 'ucday_areas', 'SET NULL'),
        a_que_se_dedican: { type: Sequelize.TEXT, allowNull: true },
        quiere_ser_sponsor: bool(Sequelize),
        mensaje_bienvenida: bool(Sequelize),
        estado_confirmacion: { type: Sequelize.STRING(40), allowNull: false, defaultValue: 'Esperando respuesta' },
        es_empresa_amiga: bool(Sequelize),
        notas: { type: Sequelize.TEXT, allowNull: true },
        es_polo_tic: bool(Sequelize),
        // Logo: nombre en disco (storage/ucday/logos, fuera de la web) y nombre original.
        logo_archivo: { type: Sequelize.STRING(255), allowNull: true },
        logo_nombre: { type: Sequelize.STRING(255), allowNull: true },
        web: { type: Sequelize.STRING(255), allowNull: true },
        instagram: { type: Sequelize.STRING(255), allowNull: true },
        fecha_pago: { type: Sequelize.DATEONLY, allowNull: true },
        stand_asignado: { type: Sequelize.STRING(100), allowNull: true },
        publicado_redes: bool(Sequelize),
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [
        [['edicion_id'], { name: 'ucday_empresas_edicion_idx' }],
        [['area_id'], { name: 'ucday_empresas_area_idx' }],
      ],
    );

    await create(
      'ucday_ingresos',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        empresa_id: fk(Sequelize, 'ucday_empresas', 'CASCADE', false),
        nivel_id: fk(Sequelize, 'ucday_niveles_sponsoreo', 'SET NULL'),
        monto: money(Sequelize),
        monto_usd: money(Sequelize, 12),
        estado_pago: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'Deuda' },
        envio_factura: bool(Sequelize),
        eleccion_lugar: { type: Sequelize.STRING(180), allowNull: true },
        notas: { type: Sequelize.TEXT, allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [
        [['edicion_id'], { name: 'ucday_ingresos_edicion_idx' }],
        [['empresa_id'], { name: 'ucday_ingresos_empresa_idx' }],
      ],
    );

    await create(
      'ucday_egresos',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        detalle: { type: Sequelize.STRING(200), allowNull: false },
        presupuesto: money(Sequelize),
        gasto_previsto: money(Sequelize),
        estado: { type: Sequelize.STRING(20), allowNull: false, defaultValue: 'Deuda' },
        recibo_factura: bool(Sequelize),
        encargado_id: fk(Sequelize, 'ucday_staff', 'SET NULL'),
        notas: { type: Sequelize.TEXT, allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_egresos_edicion_idx' }]],
    );

    await create(
      'ucday_asistentes',
      {
        id: id(Sequelize),
        edicion_id: edicion(Sequelize),
        nombre_apellido: { type: Sequelize.STRING(180), allowNull: false },
        telefono: { type: Sequelize.STRING(60), allowNull: true },
        mail: { type: Sequelize.STRING(180), allowNull: true },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_asistentes_edicion_idx' }]],
    );
  },

  async down(queryInterface) {
    for (const t of [
      'ucday_asistentes',
      'ucday_egresos',
      'ucday_ingresos',
      'ucday_empresas',
      'ucday_area_staff',
      'ucday_areas',
      'ucday_tipos_stand',
      'ucday_niveles_sponsoreo',
      'ucday_staff',
      'ucday_config',
      'ucday_ediciones',
    ]) {
      await queryInterface.dropTable(t);
    }
  },
};
