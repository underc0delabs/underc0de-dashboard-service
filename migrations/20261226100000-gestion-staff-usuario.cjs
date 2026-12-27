'use strict';

/**
 * GestionStaff."usuarioId": la cuenta de la app (Users) de cada integrante del staff.
 * Nullable, FK con ON DELETE SET NULL (si se borra la cuenta, el staff queda sin vincular) y un
 * índice único parcial: una cuenta vinculada a lo sumo a un integrante. Postgres 9.2: columna
 * nullable sin DEFAULT (no reescribe la tabla). Idempotente.
 */
const TABLE = 'GestionStaff';
const FK = 'GestionStaff_usuarioId_fkey';
const IDX = 'GestionStaff_usuarioId_unique';

module.exports = {
  async up(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    const desc = await queryInterface.describeTable(TABLE);
    if (!desc.usuarioId) await q(`ALTER TABLE "${TABLE}" ADD COLUMN "usuarioId" INTEGER NULL`);
    const [fk] = await q(`SELECT 1 FROM pg_constraint WHERE conname = '${FK}'`);
    if (!fk.length) {
      await q(`ALTER TABLE "${TABLE}" ADD CONSTRAINT "${FK}" FOREIGN KEY ("usuarioId")
        REFERENCES "Users"(id) ON UPDATE CASCADE ON DELETE SET NULL`);
    }
    const [idx] = await q(`SELECT 1 FROM pg_class WHERE relname = '${IDX}'`);
    if (!idx.length) {
      await q(`CREATE UNIQUE INDEX "${IDX}" ON "${TABLE}" ("usuarioId") WHERE "usuarioId" IS NOT NULL`);
    }
  },

  async down(queryInterface) {
    const q = (sql) => queryInterface.sequelize.query(sql);
    await q(`DROP INDEX IF EXISTS "${IDX}"`);
    await q(`ALTER TABLE "${TABLE}" DROP CONSTRAINT IF EXISTS "${FK}"`);
    const desc = await queryInterface.describeTable(TABLE);
    if (desc.usuarioId) await queryInterface.removeColumn(TABLE, 'usuarioId');
  },
};
