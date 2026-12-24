'use strict';

const { ensureColumn, ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Fusión del backoffice de Underc0de Day (underc0deday.com/backoffice) en el panel. Cuentas.
 *
 * - enum_AdminUsers_rol: agrega 'UcDay' (equipo de Underc0de Day: solo ve /ucday y su perfil).
 *   El tipo es de `postgres`: el ADD VALUE lo corre el deploy antes con
 *     sudo -u postgres psql -d underc0de_dashboard -c "ALTER TYPE \"enum_AdminUsers_rol\" ADD VALUE 'UcDay'"
 *   Si ya está, esta migración no lo toca; si falta, lo intenta (y falla con un mensaje claro si
 *   el usuario de la API no es dueño del tipo). Postgres 9.2: sin IF NOT EXISTS y fuera de transacción.
 * - accesoUcday: cuentas de otro rol que además ven Underc0de Day (lo da un Admin).
 * - ucdayLegacyId: usuarios.id del backoffice en PHP (importación re-ejecutable). Único.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const [rows] = await sequelize.query(
      `SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON e.enumtypid = t.oid
        WHERE t.typname = 'enum_AdminUsers_rol'`,
    );
    if (!rows.length) throw new Error('No existe el tipo enum_AdminUsers_rol (falta la migración de AdminUsers.rol).');
    if (!rows.some((r) => String(r.label) === 'UcDay')) {
      try {
        await sequelize.query(`ALTER TYPE "enum_AdminUsers_rol" ADD VALUE 'UcDay'`);
      } catch (e) {
        throw new Error(
          `No se pudo agregar 'UcDay' a enum_AdminUsers_rol (${e?.message ?? e}). Correlo como postgres: ` +
            `sudo -u postgres psql -d <base> -c "ALTER TYPE \\"enum_AdminUsers_rol\\" ADD VALUE 'UcDay'"`,
        );
      }
    }

    await ensureColumn(queryInterface, Sequelize, 'AdminUsers', 'accesoUcday', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await ensureColumn(queryInterface, Sequelize, 'AdminUsers', 'ucdayLegacyId', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });
    await ensureIndex(queryInterface, 'AdminUsers', ['ucdayLegacyId'], {
      name: 'admin_users_ucday_legacy_uniq',
      unique: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS admin_users_ucday_legacy_uniq');
    await queryInterface.removeColumn('AdminUsers', 'ucdayLegacyId');
    await queryInterface.removeColumn('AdminUsers', 'accesoUcday');
    // El valor 'UcDay' del enum queda (Postgres no permite quitarlo de forma simple). Antes de
    // bajar esta migración, pasar a otro rol o borrar las cuentas UcDay.
  },
};
