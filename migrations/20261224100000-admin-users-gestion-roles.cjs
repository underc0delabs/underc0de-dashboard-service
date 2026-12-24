'use strict';

const { ensureColumn, ensureIndex, indexExistsByName } = require('../scripts/migration-helpers.cjs');

/**
 * Fusión del sistema de gestión (underc0de.com/gestion) en el panel. Etapa 1: cuentas.
 *
 * - enum_AdminUsers_rol: agrega 'Gestion' (staff de gestión) y 'GestionAdmin' (administra la
 *   gestión y sus cuentas). Ver src/modules/adminUsers/core/domain/adminRoles.ts.
 *   Postgres 9.2: ADD VALUE sin IF NOT EXISTS (se consulta pg_enum antes) y fuera de transacción.
 * - username: para entrar con el usuario de gestión además del email. Único sin distinguir
 *   mayúsculas (índice sobre lower(username)); NULL permitido en muchas filas.
 * - gestionLegacyId: usuarios.id del sistema en PHP, para re-ejecutar la importación sin duplicar.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const [rows] = await sequelize.query(
      `SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid
        WHERE t.typname = 'enum_AdminUsers_rol'`,
    );
    if (!rows.length) throw new Error('No existe el tipo enum_AdminUsers_rol (falta la migración de AdminUsers.rol).');
    const existing = new Set(rows.map((r) => String(r.label)));
    for (const label of ['Gestion', 'GestionAdmin']) {
      if (existing.has(label)) continue;
      await sequelize.query(`ALTER TYPE "enum_AdminUsers_rol" ADD VALUE '${label}'`);
    }

    await ensureColumn(queryInterface, Sequelize, 'AdminUsers', 'username', {
      type: Sequelize.STRING(50),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'AdminUsers', 'gestionLegacyId', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    if (!(await indexExistsByName(queryInterface, 'admin_users_username_lower_uniq'))) {
      await sequelize.query(
        `CREATE UNIQUE INDEX admin_users_username_lower_uniq ON "AdminUsers" (lower("username"))`,
      );
    }
    await ensureIndex(queryInterface, 'AdminUsers', ['gestionLegacyId'], {
      name: 'admin_users_gestion_legacy_uniq',
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS admin_users_username_lower_uniq');
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS admin_users_gestion_legacy_uniq');
    await queryInterface.removeColumn('AdminUsers', 'gestionLegacyId');
    await queryInterface.removeColumn('AdminUsers', 'username');
    // Los valores del enum quedan (Postgres no permite quitarlos de forma simple). Antes de
    // bajar esta migración, pasar a Editor o borrar las cuentas Gestion/GestionAdmin.
  },
};
