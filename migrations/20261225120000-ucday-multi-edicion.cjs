'use strict';

/**
 * Underc0de Day multi-edición (E3).
 *
 * ucday_ediciones:
 * - datos_parciales: edición histórica cargada del sitio público (solo empresas, sin montos).
 * - nota: aclaración que muestra el panel (de dónde salen los datos y qué falta).
 * - historico_clave: clave del importador de ediciones históricas (re-ejecutable), única.
 * - cotizacion_dolar: dólar de esa edición para el comparativo (NULL = se usa la cotización actual).
 *
 * ucday_empresas / ucday_staff:
 * - origen_id: fila raíz de la que se copió (misma empresa/persona en otra edición). Si se borra la
 *   raíz queda NULL (el comparativo además une por nombre normalizado).
 * ucday_empresas:
 * - rol_sitio / nivel_sitio: rol y nivel con que figuraba en el sitio público (ediciones históricas).
 *
 * Postgres 9.2: se pregunta antes de agregar (re-ejecutable).
 */
const addCol = async (qi, table, col, def) => {
  const d = await qi.describeTable(table);
  if (!d[col]) await qi.addColumn(table, col, def);
};
const addIdx = async (qi, table, cols, name) => {
  const idx = await qi.showIndex(table);
  if (!idx.some((i) => i.name === name)) await qi.addIndex(table, cols, { name });
};

module.exports = {
  async up(queryInterface, Sequelize) {
    const qi = queryInterface;
    await addCol(qi, 'ucday_ediciones', 'datos_parciales', { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false });
    await addCol(qi, 'ucday_ediciones', 'nota', { type: Sequelize.TEXT, allowNull: true });
    await addCol(qi, 'ucday_ediciones', 'historico_clave', { type: Sequelize.STRING(40), allowNull: true, unique: true });
    await addCol(qi, 'ucday_ediciones', 'cotizacion_dolar', { type: Sequelize.DECIMAL(12, 2), allowNull: true });

    for (const t of ['ucday_empresas', 'ucday_staff']) {
      await addCol(qi, t, 'origen_id', {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: t, key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      });
      await addIdx(qi, t, ['origen_id'], `${t}_origen_idx`);
    }
    await addCol(qi, 'ucday_empresas', 'rol_sitio', { type: Sequelize.STRING(40), allowNull: true });
    await addCol(qi, 'ucday_empresas', 'nivel_sitio', { type: Sequelize.STRING(80), allowNull: true });
  },

  async down(queryInterface) {
    const qi = queryInterface;
    await qi.removeColumn('ucday_empresas', 'nivel_sitio');
    await qi.removeColumn('ucday_empresas', 'rol_sitio');
    await qi.removeColumn('ucday_staff', 'origen_id');
    await qi.removeColumn('ucday_empresas', 'origen_id');
    await qi.removeColumn('ucday_ediciones', 'cotizacion_dolar');
    await qi.removeColumn('ucday_ediciones', 'historico_clave');
    await qi.removeColumn('ucday_ediciones', 'nota');
    await qi.removeColumn('ucday_ediciones', 'datos_parciales');
  },
};
