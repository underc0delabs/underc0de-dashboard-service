'use strict';

/**
 * Eventos fusionados: los eventos de la gestión interna (eventos.php de underc0de.com/gestion)
 * pasan a ser la misma tabla "Events" de la app.
 *
 * - Events.internalNotes: notas internas de gestión ("notas" del PHP). NUNCA se mandan a la app
 *   (la columna "notes" que ya existía sí se ve en la app y se deja como está).
 * - Events.origen: 'app' (creado desde la sección Eventos de la app; todo lo existente) o
 *   'gestion' (creado o importado desde la gestión). Sirve para los permisos de borrado.
 * - Events.legacyId: id en el sistema viejo (importación re-ejecutable). Único.
 * - visibleInApp ya existía y es el "publicado en la app": los eventos existentes siguen
 *   publicados igual; los importados de gestión entran sin publicar.
 * - GestionEventoStaff / GestionEventoMerchandising / GestionEventoSpeakers: asignaciones como
 *   evento_staff, evento_merchandising y evento_speakers (ON DELETE CASCADE de ambos lados).
 *
 * Postgres 9.2: sin IF NOT EXISTS en columnas ni índices; se pregunta antes. No cambia nada de
 * lo que ve la app: solo agrega columnas con NULL o con default.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const sequelize = queryInterface.sequelize;
    const cols = await queryInterface.describeTable('Events');

    if (!cols.internalNotes) {
      await queryInterface.addColumn('Events', 'internalNotes', { type: Sequelize.TEXT, allowNull: true });
    }
    if (!cols.origen) {
      await queryInterface.addColumn('Events', 'origen', {
        type: Sequelize.STRING(10),
        allowNull: false,
        defaultValue: 'app',
      });
      await sequelize.query(
        `ALTER TABLE "Events" ADD CONSTRAINT events_origen_chk CHECK (origen IN ('app', 'gestion'))`,
      );
    }
    if (!cols.legacyId) {
      await queryInterface.addColumn('Events', 'legacyId', { type: Sequelize.INTEGER, allowNull: true });
      await sequelize.query(`CREATE UNIQUE INDEX events_legacy_id_uq ON "Events" ("legacyId")`);
    }

    const link = (otherCol, otherTable) => ({
      eventId: {
        type: Sequelize.UUID,
        allowNull: false,
        primaryKey: true,
        references: { model: 'Events', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      [otherCol]: {
        type: Sequelize.INTEGER,
        allowNull: false,
        primaryKey: true,
        references: { model: otherTable, key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      createdAt: { type: Sequelize.DATE, allowNull: false },
    });

    if (!(await queryInterface.tableExists('GestionEventoStaff'))) {
      await queryInterface.createTable('GestionEventoStaff', link('staffId', 'GestionStaff'));
      await queryInterface.addIndex('GestionEventoStaff', ['staffId'], { name: 'gestion_evento_staff_staff_idx' });
    }
    if (!(await queryInterface.tableExists('GestionEventoMerchandising'))) {
      await queryInterface.createTable('GestionEventoMerchandising', link('merchandisingId', 'GestionMerchandising'));
      await queryInterface.addIndex('GestionEventoMerchandising', ['merchandisingId'], {
        name: 'gestion_evento_merch_merch_idx',
      });
    }
    if (!(await queryInterface.tableExists('GestionEventoSpeakers'))) {
      await queryInterface.createTable('GestionEventoSpeakers', link('speakerId', 'GestionSpeakers'));
      await queryInterface.addIndex('GestionEventoSpeakers', ['speakerId'], { name: 'gestion_evento_speakers_speaker_idx' });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('GestionEventoSpeakers');
    await queryInterface.dropTable('GestionEventoMerchandising');
    await queryInterface.dropTable('GestionEventoStaff');
    const cols = await queryInterface.describeTable('Events');
    if (cols.legacyId) await queryInterface.removeColumn('Events', 'legacyId');
    if (cols.origen) await queryInterface.removeColumn('Events', 'origen');
    if (cols.internalNotes) await queryInterface.removeColumn('Events', 'internalNotes');
  },
};
