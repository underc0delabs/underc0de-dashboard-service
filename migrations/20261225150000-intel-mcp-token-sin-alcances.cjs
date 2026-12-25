'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/**
 * Los tokens del MCP ya no tienen alcances propios: actúan con los permisos actuales de la cuenta del
 * panel que los creó (pedido del dueño). Se BORRA la columna intel_mcp_tokens.alcances (la sumó
 * 20261225140000, que nunca llegó a producción con código que la usara) en vez de dejarla sin uso:
 *  - ningún código la lee ni la escribe;
 *  - una columna "alcances" que no se aplica haría creer, a quien mire la base, que un token está
 *    limitado cuando en realidad tiene todo lo de su cuenta (en seguridad, mejor que no exista).
 * Los tokens que ya existen pasan a valer con los permisos de su cuenta (Admin = todo).
 * Postgres 9.2: DROP COLUMN sin IF EXISTS en el ALTER; se pregunta antes.
 * down: vuelve a crearla como estaba (TEXT NOT NULL DEFAULT 'intel').
 */
module.exports = {
  async up(queryInterface) {
    const desc = await queryInterface.describeTable('intel_mcp_tokens');
    if (desc.alcances) await queryInterface.removeColumn('intel_mcp_tokens', 'alcances');
  },

  async down(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'intel_mcp_tokens', 'alcances', {
      type: Sequelize.TEXT,
      allowNull: false,
      defaultValue: 'intel',
    });
  },
};
