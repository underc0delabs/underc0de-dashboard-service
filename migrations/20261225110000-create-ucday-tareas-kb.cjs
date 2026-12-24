'use strict';

/**
 * Underc0de Day: tareas (kanban), base de conocimiento y uso del asistente IA. Mismas convenciones que
 * 20261225100100-create-ucday (snake_case, edicion_id, legacy_id único, created_at / updated_at).
 *
 * - ucday_tareas_columnas: columnas del tablero, por edición, ordenadas (orden).
 * - ucday_tareas: responsable → ucday_staff (queda NULL si se borra la persona); se borra con su columna.
 *   prioridad Alta/Media/Baja (CHECK).
 * - ucday_tarea_comentarios: autor = nombre al momento de comentar (texto); autor_admin_id = cuenta del
 *   panel (para que solo su autor o un Admin lo borre; NULL en lo importado).
 * - ucday_tarea_imagenes: archivo = nombre en disco (storage/ucday/tareas, fuera de la web).
 * - ucday_kb_textos: texto libre de la base de conocimiento (antes configuracion.kb_texto), uno por edición.
 * - ucday_kb_archivos: texto extraído de cada documento subido (no se guarda el binario).
 * - ucday_asistente_consultas: registro de consultas al asistente (tokens y costo) para el tope mensual.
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
const id = (Sequelize) => ({ type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false });
const legacy = (Sequelize) => ({ type: Sequelize.INTEGER, allowNull: true, unique: true });

module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const create = async (name, cols, indexes = [], extra = []) => {
      if (await queryInterface.tableExists(name)) return;
      await queryInterface.createTable(name, cols);
      for (const [columns, opts] of indexes) await queryInterface.addIndex(name, columns, opts);
      for (const sql of extra) await sequelize.query(sql);
    };

    await create(
      'ucday_tareas_columnas',
      {
        id: id(Sequelize),
        edicion_id: fk(Sequelize, 'ucday_ediciones', 'CASCADE', false),
        nombre: { type: Sequelize.STRING(80), allowNull: false },
        orden: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id', 'orden'], { name: 'ucday_tareas_columnas_edicion_idx' }]],
    );

    await create(
      'ucday_tareas',
      {
        id: id(Sequelize),
        edicion_id: fk(Sequelize, 'ucday_ediciones', 'CASCADE', false),
        columna_id: fk(Sequelize, 'ucday_tareas_columnas', 'CASCADE', false),
        responsable_id: fk(Sequelize, 'ucday_staff', 'SET NULL'),
        titulo: { type: Sequelize.STRING(200), allowNull: false },
        descripcion: { type: Sequelize.TEXT, allowNull: true },
        prioridad: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'Media' },
        fecha_estimada: { type: Sequelize.DATEONLY, allowNull: true },
        orden: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [
        [['edicion_id'], { name: 'ucday_tareas_edicion_idx' }],
        [['columna_id', 'orden'], { name: 'ucday_tareas_columna_idx' }],
        [['responsable_id'], { name: 'ucday_tareas_responsable_idx' }],
      ],
      [`ALTER TABLE ucday_tareas ADD CONSTRAINT ucday_tareas_prioridad_chk CHECK (prioridad IN ('Alta', 'Media', 'Baja'))`],
    );

    await create(
      'ucday_tarea_comentarios',
      {
        id: id(Sequelize),
        tarea_id: fk(Sequelize, 'ucday_tareas', 'CASCADE', false),
        autor: { type: Sequelize.STRING(120), allowNull: false },
        autor_admin_id: { type: Sequelize.INTEGER, allowNull: true },
        texto: { type: Sequelize.TEXT, allowNull: false },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['tarea_id'], { name: 'ucday_tarea_comentarios_tarea_idx' }]],
    );

    await create(
      'ucday_tarea_imagenes',
      {
        id: id(Sequelize),
        tarea_id: fk(Sequelize, 'ucday_tareas', 'CASCADE', false),
        archivo: { type: Sequelize.STRING(255), allowNull: false },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['tarea_id'], { name: 'ucday_tarea_imagenes_tarea_idx' }]],
    );

    await create('ucday_kb_textos', {
      edicion_id: { ...fk(Sequelize, 'ucday_ediciones', 'CASCADE', false), primaryKey: true },
      texto: { type: Sequelize.TEXT, allowNull: false, defaultValue: '' },
      ...ts(Sequelize),
    });

    await create(
      'ucday_kb_archivos',
      {
        id: id(Sequelize),
        edicion_id: fk(Sequelize, 'ucday_ediciones', 'CASCADE', false),
        nombre: { type: Sequelize.STRING(255), allowNull: false },
        texto: { type: Sequelize.TEXT, allowNull: true },
        chars: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        legacy_id: legacy(Sequelize),
        ...ts(Sequelize),
      },
      [[['edicion_id'], { name: 'ucday_kb_archivos_edicion_idx' }]],
    );

    await create(
      'ucday_asistente_consultas',
      {
        id: id(Sequelize),
        edicion_id: fk(Sequelize, 'ucday_ediciones', 'SET NULL'),
        admin_id: { type: Sequelize.INTEGER, allowNull: true },
        modelo: { type: Sequelize.STRING(60), allowNull: false },
        tokens_entrada: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        tokens_salida: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        costo_usd: { type: Sequelize.DECIMAL(12, 6), allowNull: false, defaultValue: 0 },
        ok: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
        created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('now()') },
      },
      [
        [['created_at'], { name: 'ucday_asistente_consultas_fecha_idx' }],
        [['admin_id', 'created_at'], { name: 'ucday_asistente_consultas_admin_idx' }],
      ],
    );
  },

  async down(queryInterface) {
    for (const t of [
      'ucday_asistente_consultas',
      'ucday_kb_archivos',
      'ucday_kb_textos',
      'ucday_tarea_imagenes',
      'ucday_tarea_comentarios',
      'ucday_tareas',
      'ucday_tareas_columnas',
    ]) {
      await queryInterface.dropTable(t);
    }
  },
};
