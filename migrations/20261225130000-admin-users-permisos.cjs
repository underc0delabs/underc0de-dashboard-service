'use strict';

const { ensureColumn } = require('../scripts/migration-helpers.cjs');

/**
 * Permisos por página para las cuentas del panel (ver src/modules/adminUsers/core/domain/permissions.ts).
 *
 * - AdminUsers.permisos (TEXT, claves separadas por coma). NULL = la plantilla de `rol`.
 * - Cada cuenta que no es Admin recibe exactamente lo que veía con su rol (la plantilla) más
 *   "ucday" si tenía accesoUcday: nadie gana ni pierde secciones con el cambio.
 * - Admin queda con '' (tiene todo por el rol).
 * - Re-ejecutable: solo completa las filas con permisos NULL.
 *
 * PRESETS tiene que ser igual a PRESETS de permissions.ts (lo revisa permissions.test.ts).
 */
const GESTION = [
  'gestion-dashboard', 'gestion-calendario', 'gestion-staff', 'gestion-areas', 'gestion-empresas',
  'gestion-tipos-donacion', 'gestion-pasantes', 'gestion-institutos', 'gestion-pasantias',
  'gestion-proveedores', 'gestion-speakers', 'gestion-merchandising', 'gestion-publicaciones',
];
const INTEL = [
  'intel-plan', 'intel-resumen', 'intel-actividad', 'intel-horarios', 'intel-temas', 'intel-usuarios',
  'intel-errores', 'intel-analytics', 'intel-search', 'intel-recomendaciones', 'intel-cambios',
  'intel-seo', 'intel-oportunidades', 'intel-estudio', 'intel-agentes', 'intel-informes',
  'intel-configuracion', 'intel-auditoria',
];
const PRESETS = {
  Editor: ['dashboard', 'usuarios', 'cumpleanos', 'whatsapp-bot', 'comercios', 'categorias', 'sorteos', 'bingo', 'eventos'],
  GestionAdmin: ['eventos-gestion', ...GESTION, ...INTEL, 'admins'],
  Gestion: ['eventos-gestion', ...GESTION],
  UcDay: ['ucday'],
};

/** Lista para una fila (mismo orden que en la API no hace falta: la API ordena al leer). */
const permisosPara = (rol, accesoUcday) => {
  if (rol === 'Admin') return '';
  const base = [...(PRESETS[rol] || [])];
  if (accesoUcday === true && !base.includes('ucday')) base.push('ucday');
  return base.join(',');
};

module.exports = {
  PRESETS,
  permisosPara,

  async up(queryInterface, Sequelize) {
    await ensureColumn(queryInterface, Sequelize, 'AdminUsers', 'permisos', {
      type: Sequelize.TEXT,
      allowNull: true,
    });
    const sequelize = queryInterface.sequelize;
    await sequelize.transaction(async (transaction) => {
      const [rows] = await sequelize.query(
        `SELECT id, rol::text AS rol, "accesoUcday" FROM "AdminUsers" WHERE permisos IS NULL ORDER BY id`,
        { transaction },
      );
      for (const r of rows) {
        await sequelize.query(`UPDATE "AdminUsers" SET permisos = :p WHERE id = :id AND permisos IS NULL`, {
          replacements: { p: permisosPara(r.rol, r.accesoUcday === true), id: r.id },
          transaction,
        });
      }
    });
  },

  async down(queryInterface) {
    const d = await queryInterface.describeTable('AdminUsers');
    if (d.permisos) await queryInterface.removeColumn('AdminUsers', 'permisos');
  },
};
