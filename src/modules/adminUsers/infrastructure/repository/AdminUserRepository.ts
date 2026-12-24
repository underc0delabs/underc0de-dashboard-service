import { Op, fn, col, where as sqlWhere } from "sequelize";
import configs from "../../../../configs.js";
import IAdminUser from "../../core/entities/IAdminUser.js";
import { IAdminUserRepository } from "../../core/repository/IAdminUserRepository.js";
import AdminUserModel from "../models/AdminUserModel.js";

/** Columnas que nunca salen de la API (hash de la contraseña e ids de los sistemas viejos). */
const HIDDEN = ["password", "gestionLegacyId", "ucdayLegacyId"];

export const AdminUserRepository = (): IAdminUserRepository => ({
  async save(user) {
    const newUser = await AdminUserModel.create(user as any);
    const userJson = newUser.toJSON() as any;
    for (const k of HIDDEN) delete userJson[k];
    return userJson as IAdminUser;
  },
  async edit(user, id) {
    return await AdminUserModel.update(user, { where: { id } });
  },
  async remove(id) {
    return await AdminUserModel.destroy({ where: { id } });
  },
  async get(query, scope) {
    const {
      page_count = configs.api.default_page_count,
      page_number = 0,
      ...rest
    } = query ?? {};

    const validFields = ['id', 'name', 'rol', 'email', 'username', 'status', 'accesoUcday', 'createdAt', 'updatedAt'];
    const whereClause: any = {};

    Object.keys(rest).forEach(key => {
      const value = rest[key];
      // Solo valores simples: un objeto en el query string ({ "$ne": … }) no llega al where.
      if (validFields.includes(key) && value !== undefined && value !== null && value !== '' && typeof value !== 'object') {
        whereClause[key] = value;
      }
    });
    if (scope?.roles) {
      // GestionAdmin solo ve cuentas de gestión, pida lo que pida en ?rol=.
      const requested = whereClause.rol;
      whereClause.rol =
        requested !== undefined
          ? scope.roles.includes(String(requested)) ? requested : { [Op.in]: [] }
          : { [Op.in]: [...scope.roles] };
    }

    const defaultPageCount = Number(configs.api.default_page_count) || 10;
    const pageCountNum = Number(page_count);
    const pageNumberNum = Number(page_number);

    const total = await AdminUserModel.count({ where: whereClause });
    const users = await AdminUserModel.findAll({
      where: whereClause,
      attributes: { exclude: HIDDEN },
      order: [['id', 'ASC']],
      limit: isNaN(pageCountNum) ? defaultPageCount : pageCountNum,
      offset: isNaN(pageNumberNum) ? 0 : pageNumberNum,
    });
    const pagination = {
      total,
      page_number: isNaN(pageNumberNum) ? 0 : pageNumberNum,
      page_count: isNaN(pageCountNum) ? defaultPageCount : pageCountNum,
      records: users.length,
    };
    return {
      users,
      pagination,
    };
  },
  async getById(id) {
    return await AdminUserModel.findByPk(id, {
      attributes: { exclude: HIDDEN },
    });
  },
  async getOne(query, includePassword = false) {
    const options: any = {
      where: query,
    };
    if (!includePassword) {
      options.attributes = { exclude: HIDDEN };
    }
    return await AdminUserModel.findOne(options);
  },
  async getByUsername(username, includePassword = false) {
    const value = String(username ?? "").trim().toLowerCase();
    if (!value) return null;
    return await AdminUserModel.findOne({
      where: sqlWhere(fn("lower", col("username")), value),
      ...(includePassword ? {} : { attributes: { exclude: HIDDEN } }),
    });
  },
  async getByEmailLogin(email, includePassword = false) {
    const value = String(email ?? "").trim();
    if (!value) return null;
    const attrs = includePassword ? {} : { attributes: { exclude: HIDDEN } };
    const exact = await AdminUserModel.findOne({ where: { email: value }, ...attrs });
    if (exact) return exact;
    // Como el backoffice viejo de Underc0de Day (MySQL, sin distinguir mayúsculas).
    const ci = await AdminUserModel.findAll({ where: sqlWhere(fn("lower", col("email")), value.toLowerCase()), limit: 2, ...attrs });
    return ci.length === 1 ? ci[0] : null;
  },
  async findConflict({ email, username, excludeId }) {
    const or: any[] = [];
    if (email) or.push({ email: String(email).trim() });
    if (username) or.push(sqlWhere(fn("lower", col("username")), String(username).trim().toLowerCase()));
    if (!or.length) return null;
    const whereClause: any = { [Op.or]: or };
    if (excludeId !== undefined && excludeId !== null) whereClause.id = { [Op.ne]: Number(excludeId) };
    const found: any = await AdminUserModel.findOne({ where: whereClause, attributes: ["id", "email", "username"] });
    if (!found) return null;
    const row = found.toJSON ? found.toJSON() : found;
    if (email && String(row.email).trim() === String(email).trim()) return "email";
    return "username";
  },
  async countActiveByRole(rol, excludeId) {
    const whereClause: any = { rol, status: true };
    if (excludeId !== undefined && excludeId !== null) whereClause.id = { [Op.ne]: Number(excludeId) };
    return await AdminUserModel.count({ where: whereClause });
  },
});
