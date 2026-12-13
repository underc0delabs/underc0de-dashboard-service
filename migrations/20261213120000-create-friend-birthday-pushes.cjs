'use strict';

/**
 * Avisos de cumpleaños de amigos ya enviados: una fila por (usuario, amigo, año).
 * El índice único es la deduplicación (jobs/friendBirthdays.cron.ts): el cron inserta
 * antes de mandar y, si la fila ya existe, no vuelve a avisar ese año.
 * Compatible con Postgres 9.2 (sin ON CONFLICT).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('FriendBirthdayPushes', {
      id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
      },
      friendUserId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onDelete: 'CASCADE',
      },
      year: { type: Sequelize.INTEGER, allowNull: false },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('FriendBirthdayPushes', ['userId', 'friendUserId', 'year'], {
      unique: true,
      name: 'friend_birthday_pushes_user_friend_year',
    });
    await queryInterface.addIndex('FriendBirthdayPushes', ['year'], {
      name: 'friend_birthday_pushes_year',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FriendBirthdayPushes');
  },
};
