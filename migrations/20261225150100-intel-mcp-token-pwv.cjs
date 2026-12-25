'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/**
 * intel_mcp_tokens.pwv: huella (HMAC con el secreto de la API) del hash de la contraseña de la cuenta
 * al crear el token. Si la contraseña cambia, el token deja de valer (como las sesiones del panel).
 * NULL en los tokens de antes: siguen valiendo hasta que se revoquen. Postgres 9.2: columna nullable
 * sin DEFAULT (no reescribe la tabla).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'intel_mcp_tokens', 'pwv', { type: Sequelize.STRING(64), allowNull: true });
  },

  async down(queryInterface) {
    const desc = await queryInterface.describeTable('intel_mcp_tokens');
    if (desc.pwv) await queryInterface.removeColumn('intel_mcp_tokens', 'pwv');
  },
};
