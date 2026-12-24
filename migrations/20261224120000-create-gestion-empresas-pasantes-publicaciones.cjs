'use strict';

/**
 * Gestión interna (antes underc0de.com/gestion, MySQL): empresas, pasantes, pasantías y
 * publicaciones. Mismas reglas que las tablas de origen:
 * - GestionEmpresas.tipoDonacionId → GestionTiposDonacion (20261224110001): al borrar el tipo queda NULL.
 * - GestionPasantes.institutoId → GestionInstitutos (20261224110001): al borrar el instituto queda NULL.
 * - GestionPasantias.pasanteId / empresaId: no se puede borrar un pasante o una empresa con pasantías.
 * - GestionPublicaciones.medios: lista separada por comas de los medios conocidos (era un SET).
 * - *Archivo: nombre del archivo en disco (aleatorio, fuera de public/); *Nombre: nombre original.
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

    if (!(await queryInterface.tableExists('GestionEmpresas'))) {
      await queryInterface.createTable('GestionEmpresas', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        nombre: { type: Sequelize.STRING(150), allowNull: false },
        encargado: { type: Sequelize.STRING(150), allowNull: false },
        telefono: { type: Sequelize.STRING(50), allowNull: false },
        web: { type: Sequelize.STRING(255), allowNull: true },
        instagram: { type: Sequelize.STRING(255), allowNull: true },
        logoArchivo: { type: Sequelize.STRING(255), allowNull: true },
        logoNombre: { type: Sequelize.STRING(255), allowNull: true },
        contratoArchivo: { type: Sequelize.STRING(255), allowNull: true },
        contratoNombre: { type: Sequelize.STRING(255), allowNull: true },
        contactada: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        realizaDonacion: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        tipoDonacionId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'GestionTiposDonacion', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        tipoAcuerdo: { type: Sequelize.TEXT, allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await queryInterface.addIndex('GestionEmpresas', ['nombre'], { name: 'gestion_empresas_nombre_idx' });
      await queryInterface.addIndex('GestionEmpresas', ['tipoDonacionId'], { name: 'gestion_empresas_tipo_donacion_idx' });
    }

    if (!(await queryInterface.tableExists('GestionPasantes'))) {
      await queryInterface.createTable('GestionPasantes', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        nombreApellido: { type: Sequelize.STRING(150), allowNull: false },
        telefono: { type: Sequelize.STRING(50), allowNull: false },
        email: { type: Sequelize.STRING(150), allowNull: true },
        institutoId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: { model: 'GestionInstitutos', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        tipoPractica: { type: Sequelize.STRING(15), allowNull: false, defaultValue: 'profesional' },
        insercionLaboral: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        cvArchivo: { type: Sequelize.STRING(255), allowNull: true },
        cvNombre: { type: Sequelize.STRING(255), allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionPasantes" ADD CONSTRAINT gestion_pasantes_practica_chk CHECK ("tipoPractica" IN ('profesional', 'solidaria'))`,
      );
      await queryInterface.addIndex('GestionPasantes', ['nombreApellido'], { name: 'gestion_pasantes_nombre_idx' });
      await queryInterface.addIndex('GestionPasantes', ['institutoId'], { name: 'gestion_pasantes_instituto_idx' });
    }

    if (!(await queryInterface.tableExists('GestionPasantias'))) {
      await queryInterface.createTable('GestionPasantias', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        pasanteId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'GestionPasantes', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        empresaId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: { model: 'GestionEmpresas', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        modalidad: { type: Sequelize.STRING(12), allowNull: false, defaultValue: 'presencial' },
        fechaInicio: { type: Sequelize.DATEONLY, allowNull: false },
        fechaFin: { type: Sequelize.DATEONLY, allowNull: true },
        tieneSeguro: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
        notas: { type: Sequelize.TEXT, allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionPasantias" ADD CONSTRAINT gestion_pasantias_modalidad_chk CHECK (modalidad IN ('presencial', 'remoto', 'hibrido'))`,
      );
      await queryInterface.addIndex('GestionPasantias', ['pasanteId'], { name: 'gestion_pasantias_pasante_idx' });
      await queryInterface.addIndex('GestionPasantias', ['empresaId'], { name: 'gestion_pasantias_empresa_idx' });
      await queryInterface.addIndex('GestionPasantias', ['fechaInicio'], { name: 'gestion_pasantias_inicio_idx' });
    }

    if (!(await queryInterface.tableExists('GestionPublicaciones'))) {
      await queryInterface.createTable('GestionPublicaciones', {
        id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
        titulo: { type: Sequelize.STRING(200), allowNull: false },
        descripcion: { type: Sequelize.TEXT, allowNull: true },
        medios: { type: Sequelize.STRING(120), allowNull: false },
        estado: { type: Sequelize.STRING(12), allowNull: false, defaultValue: 'pendiente' },
        fechaPublicacion: { type: Sequelize.DATEONLY, allowNull: false },
        flyerArchivo: { type: Sequelize.STRING(255), allowNull: true },
        flyerNombre: { type: Sequelize.STRING(255), allowNull: true },
        legacyId: legacyId(),
        ...stamps(),
      });
      await sequelize.query(
        `ALTER TABLE "GestionPublicaciones" ADD CONSTRAINT gestion_publicaciones_estado_chk CHECK (estado IN ('pendiente', 'programada', 'publicada', 'cancelada'))`,
      );
      await sequelize.query(
        `ALTER TABLE "GestionPublicaciones" ADD CONSTRAINT gestion_publicaciones_medios_chk CHECK (medios ~ '^(instagram|facebook|x|linkedin|discord|telegram|youtube|web|email|whatsapp)(,(instagram|facebook|x|linkedin|discord|telegram|youtube|web|email|whatsapp))*$')`,
      );
      await queryInterface.addIndex('GestionPublicaciones', ['fechaPublicacion'], { name: 'gestion_publicaciones_fecha_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('GestionPasantias');
    await queryInterface.dropTable('GestionPublicaciones');
    await queryInterface.dropTable('GestionPasantes');
    await queryInterface.dropTable('GestionEmpresas');
  },
};
