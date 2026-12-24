'use strict';

/**
 * Gestión interna (antes underc0de.com/gestion, MySQL): staff, áreas y la relación N:N.
 *
 * Mismas reglas que las tablas de origen:
 * - GestionStaff: nombre y teléfono obligatorios; email y fecha de nacimiento opcionales;
 *   estado 'activo' | 'inactivo'.
 * - GestionAreas.encargadoId → GestionStaff: al borrar al encargado queda NULL.
 * - GestionStaffAreas: se borra sola si se borra el miembro o el área.
 * - legacyId: id en el sistema viejo (importación re-ejecutable hasta el corte); NULL en lo que
 *   se crea desde el panel. Único.
 *
 * Postgres 9.2: sin IF NOT EXISTS en índices ni ON CONFLICT; se pregunta antes.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;

    if (!(await queryInterface.tableExists('GestionStaff'))) {
      await queryInterface.createTable('GestionStaff', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        nombreApellido: { type: Sequelize.STRING(150), allowNull: false },
        telefono: { type: Sequelize.STRING(50), allowNull: false },
        email: { type: Sequelize.STRING(150), allowNull: true },
        fechaNacimiento: { type: Sequelize.DATEONLY, allowNull: true },
        estado: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'activo' },
        legacyId: { type: Sequelize.INTEGER, allowNull: true, unique: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await sequelize.query(
        `ALTER TABLE "GestionStaff" ADD CONSTRAINT gestion_staff_estado_chk CHECK (estado IN ('activo', 'inactivo'))`,
      );
      await queryInterface.addIndex('GestionStaff', ['nombreApellido'], { name: 'gestion_staff_nombre_idx' });
    }

    if (!(await queryInterface.tableExists('GestionAreas'))) {
      await queryInterface.createTable('GestionAreas', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        nombre: { type: Sequelize.STRING(100), allowNull: false },
        encargadoId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'GestionStaff', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        legacyId: { type: Sequelize.INTEGER, allowNull: true, unique: true },
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('GestionAreas', ['encargadoId'], { name: 'gestion_areas_encargado_idx' });
    }

    if (!(await queryInterface.tableExists('GestionStaffAreas'))) {
      await queryInterface.createTable('GestionStaffAreas', {
        staffId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          primaryKey: true,
          references: { model: 'GestionStaff', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        areaId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          primaryKey: true,
          references: { model: 'GestionAreas', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        createdAt: { type: Sequelize.DATE, allowNull: false },
      });
      await queryInterface.addIndex('GestionStaffAreas', ['areaId'], { name: 'gestion_staff_areas_area_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('GestionStaffAreas');
    await queryInterface.dropTable('GestionAreas');
    await queryInterface.dropTable('GestionStaff');
  },
};
