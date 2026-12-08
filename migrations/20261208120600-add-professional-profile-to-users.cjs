'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/** Perfil profesional público: título, bio, skills, links y certificaciones. */
module.exports = {
  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'Users', 'headline', {
      type: Sequelize.STRING(120),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'bio', {
      type: Sequelize.STRING(300),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'skills', {
      type: Sequelize.JSONB,
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'githubUrl', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'linkedinUrl', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'websiteUrl', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, 'Users', 'certifications', {
      type: Sequelize.JSONB,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    for (const column of [
      'certifications',
      'websiteUrl',
      'linkedinUrl',
      'githubUrl',
      'skills',
      'bio',
      'headline',
    ]) {
      await queryInterface.removeColumn('Users', column);
    }
  },
};
