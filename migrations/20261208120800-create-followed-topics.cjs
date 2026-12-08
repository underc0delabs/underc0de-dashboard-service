'use strict';

/** FollowedTopics: temas del foro (api-foro, externo) por usuario, con una foto del tema. */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (await queryInterface.tableExists('FollowedTopics')) {
      return;
    }
    await queryInterface.createTable('FollowedTopics', {
      id: {
        allowNull: false,
        primaryKey: true,
        type: Sequelize.UUID,
        defaultValue: Sequelize.UUIDV4,
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Users', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
      },
      topicId: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      title: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      authorName: {
        type: Sequelize.STRING(120),
        allowNull: true,
      },
      snapshot: {
        type: Sequelize.JSONB,
        allowNull: true,
      },
      lastKnownReplyCount: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      lastNotifiedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.DATE,
      },
    });
    await queryInterface.addIndex('FollowedTopics', ['userId', 'topicId'], {
      unique: true,
      name: 'followed_topics_user_topic_unique',
    });
    await queryInterface.addIndex('FollowedTopics', ['topicId'], {
      name: 'followed_topics_topic_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('FollowedTopics');
  },
};
