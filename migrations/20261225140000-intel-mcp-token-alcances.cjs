'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/**
 * Alcances (scopes) de los tokens del servidor MCP: "intel", claves de permisos del panel y "pii",
 * separados por coma. Los tokens que ya existen quedan con 'intel' (lo único que veían): nunca se
 * amplían solos. Postgres 9.2: ADD COLUMN con DEFAULT completa las filas existentes.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'intel_mcp_tokens', 'alcances', {
      type: Sequelize.TEXT,
      allowNull: false,
      defaultValue: 'intel',
    });
  },

  async down(queryInterface) {
    const desc = await queryInterface.describeTable('intel_mcp_tokens');
    if (desc.alcances) await queryInterface.removeColumn('intel_mcp_tokens', 'alcances');
  },
};
