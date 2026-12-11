'use strict';

const { ensureColumn, ensureIndex } = require('../scripts/migration-helpers.cjs');

/**
 * Tipo de plan de Mercado Pago en SubscriptionPlans ("pro" | "empresa_amiga" | null) y las
 * señales con las que se decidió (monto, reason, preapproval_plan_id). Ver mpPlanKind.ts.
 *
 * Backfill: no se hace acá (la base no tiene los datos de MP). Todas las columnas quedan NULL
 * = tipo desconocido = sigue dando PRO (mismo comportamiento que antes). El sync de MP
 * (cron 03:00 ART o POST /api/v1/cron/mercadopago-sync) completa el tipo de todas las
 * suscripciones en su primera corrida. Compatible con PostgreSQL 9.2.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'SubscriptionPlans';
    await ensureColumn(queryInterface, Sequelize, table, 'planKind', {
      type: Sequelize.STRING(20),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, table, 'mpAmount', {
      type: Sequelize.DECIMAL(12, 2),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, table, 'mpReason', {
      type: Sequelize.STRING(255),
      allowNull: true,
    });
    await ensureColumn(queryInterface, Sequelize, table, 'mpPreapprovalPlanId', {
      type: Sequelize.STRING(64),
      allowNull: true,
    });
    // Recordatorio de checkout abandonado: busca PENDING por fecha.
    await ensureIndex(queryInterface, table, ['status', 'createdAt'], {
      name: 'subscription_plans_status_created_at',
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS "subscription_plans_status_created_at"'
    );
    const table = await queryInterface.describeTable('SubscriptionPlans');
    for (const column of ['mpPreapprovalPlanId', 'mpReason', 'mpAmount', 'planKind']) {
      if (table[column]) {
        await queryInterface.removeColumn('SubscriptionPlans', column);
      }
    }
  },
};
