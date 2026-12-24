'use strict';

/**
 * Gestión interna (antes underc0de.com/gestion, MySQL): institutos, tipos de donación,
 * proveedores, speakers y merchandising. Mismas columnas y reglas que las tablas de origen:
 *
 * - GestionInstitutos: nombre obligatorio; referente, teléfono y email opcionales.
 *   (pasantes.instituto_id → institutos: ON DELETE SET NULL en el sistema viejo).
 * - GestionTiposDonacion: tipo obligatorio; importe decimal(12,2) >= 0 opcional.
 *   (empresas.tipo_donacion_id → tipos_donacion: ON DELETE SET NULL en el sistema viejo).
 * - GestionProveedores: nombre obligatorio; productos es texto, uno por línea.
 * - GestionSpeakers: modalidad presencial|virtual|ambos y tipoCharla tecnica|soft.
 *   (evento_speakers → speakers: ON DELETE CASCADE en el sistema viejo).
 * - GestionMerchandising: cantidad entera >= 0; responsableId → GestionStaff, al borrar el
 *   miembro queda NULL (como fk_merch_responsable).
 *   (evento_merchandising → merchandising: ON DELETE CASCADE en el sistema viejo).
 * - legacyId: id en el sistema viejo (importación re-ejecutable hasta el corte); NULL en lo que
 *   se crea desde el panel. Único.
 *
 * Postgres 9.2: sin IF NOT EXISTS en índices ni ON CONFLICT; se pregunta antes.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const legacyId = () => ({ type: Sequelize.INTEGER, allowNull: true, unique: true });
    const stamps = () => ({
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false },
    });
    const pk = () => ({ type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false });

    if (!(await queryInterface.tableExists('GestionInstitutos'))) {
      await queryInterface.createTable('GestionInstitutos', {
        id: pk(),
        nombre: { type: Sequelize.STRING(150), allowNull: false },
        referente: { type: Sequelize.STRING(150), allowNull: true },
        telefono: { type: Sequelize.STRING(50), allowNull: true },
        email: { type: Sequelize.STRING(150), allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await queryInterface.addIndex('GestionInstitutos', ['nombre'], { name: 'gestion_institutos_nombre_idx' });
    }

    if (!(await queryInterface.tableExists('GestionTiposDonacion'))) {
      await queryInterface.createTable('GestionTiposDonacion', {
        id: pk(),
        tipo: { type: Sequelize.STRING(120), allowNull: false },
        importe: { type: Sequelize.DECIMAL(12, 2), allowNull: true },
        intercambio: { type: Sequelize.STRING(255), allowNull: true },
        notas: { type: Sequelize.TEXT, allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionTiposDonacion" ADD CONSTRAINT gestion_tipos_donacion_importe_chk CHECK (importe IS NULL OR importe >= 0)`,
      );
    }

    if (!(await queryInterface.tableExists('GestionProveedores'))) {
      await queryInterface.createTable('GestionProveedores', {
        id: pk(),
        nombre: { type: Sequelize.STRING(150), allowNull: false },
        responsable: { type: Sequelize.STRING(150), allowNull: true },
        telefono: { type: Sequelize.STRING(50), allowNull: true },
        email: { type: Sequelize.STRING(150), allowNull: true },
        web: { type: Sequelize.STRING(255), allowNull: true },
        instagram: { type: Sequelize.STRING(255), allowNull: true },
        productos: { type: Sequelize.TEXT, allowNull: true },
        pais: { type: Sequelize.STRING(100), allowNull: true },
        provincia: { type: Sequelize.STRING(100), allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await queryInterface.addIndex('GestionProveedores', ['nombre'], { name: 'gestion_proveedores_nombre_idx' });
    }

    if (!(await queryInterface.tableExists('GestionSpeakers'))) {
      await queryInterface.createTable('GestionSpeakers', {
        id: pk(),
        nombreApellido: { type: Sequelize.STRING(150), allowNull: false },
        temas: { type: Sequelize.TEXT, allowNull: true },
        modalidad: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'presencial' },
        tipoCharla: { type: Sequelize.STRING(10), allowNull: false, defaultValue: 'tecnica' },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionSpeakers" ADD CONSTRAINT gestion_speakers_modalidad_chk CHECK (modalidad IN ('presencial', 'virtual', 'ambos'))`,
      );
      await sequelize.query(
        `ALTER TABLE "GestionSpeakers" ADD CONSTRAINT gestion_speakers_tipo_chk CHECK ("tipoCharla" IN ('tecnica', 'soft'))`,
      );
    }

    if (!(await queryInterface.tableExists('GestionMerchandising'))) {
      await queryInterface.createTable('GestionMerchandising', {
        id: pk(),
        producto: { type: Sequelize.STRING(150), allowNull: false },
        cantidad: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
        responsableId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'GestionStaff', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionMerchandising" ADD CONSTRAINT gestion_merch_cantidad_chk CHECK (cantidad >= 0)`,
      );
      await queryInterface.addIndex('GestionMerchandising', ['responsableId'], { name: 'gestion_merch_responsable_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('GestionMerchandising');
    await queryInterface.dropTable('GestionSpeakers');
    await queryInterface.dropTable('GestionProveedores');
    await queryInterface.dropTable('GestionTiposDonacion');
    await queryInterface.dropTable('GestionInstitutos');
  },
};
