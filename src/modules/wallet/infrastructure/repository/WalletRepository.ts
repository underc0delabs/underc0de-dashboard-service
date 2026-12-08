import { randomBytes, randomUUID } from "node:crypto";
import { Op } from "sequelize";
import {
  IWalletRepository,
  WalletPassRow,
} from "../../core/repository/IWalletRepository.js";
import { WalletDeviceRegistrationModel, WalletPassModel } from "../models/WalletModels.js";

const toPassRow = (model: any): WalletPassRow => {
  const r = model.toJSON();
  return {
    id: Number(r.id),
    userId: Number(r.userId),
    serialNumber: r.serialNumber,
    authenticationToken: r.authenticationToken,
    fingerprint: r.fingerprint ?? null,
    passUpdatedAt: new Date(r.passUpdatedAt),
    googleObjectIssued: Boolean(r.googleObjectIssued),
  };
};

export const WalletRepository = (): IWalletRepository => ({
  async findPassByUserId(userId) {
    const row = await WalletPassModel.findOne({ where: { userId } });
    return row ? toPassRow(row) : null;
  },

  async findPassBySerial(serialNumber) {
    const row = await WalletPassModel.findOne({ where: { serialNumber } });
    return row ? toPassRow(row) : null;
  },

  async ensurePass(userId, fingerprint) {
    const [row] = await WalletPassModel.findOrCreate({
      where: { userId },
      defaults: {
        userId,
        serialNumber: randomUUID(),
        authenticationToken: randomBytes(24).toString("hex"),
        fingerprint,
        passUpdatedAt: new Date(),
      },
    });
    return toPassRow(row);
  },

  async markPassUpdated(serialNumber, fingerprint, at) {
    await WalletPassModel.update(
      { fingerprint, passUpdatedAt: at },
      { where: { serialNumber } }
    );
  },

  async setGoogleObjectIssued(userId) {
    await WalletPassModel.update({ googleObjectIssued: true }, { where: { userId } });
  },

  async setDownloadToken(userId, tokenHash, expiresAt) {
    await WalletPassModel.update(
      { downloadTokenHash: tokenHash, downloadTokenExpiresAt: expiresAt },
      { where: { userId } }
    );
  },

  async consumeDownloadToken(tokenHash, now) {
    const row = await WalletPassModel.findOne({
      where: { downloadTokenHash: tokenHash, downloadTokenExpiresAt: { [Op.gt]: now } },
    });
    if (!row) return null;
    // UPDATE condicionado al hash: si dos pedidos llegan juntos, solo uno lo consume.
    const [affected] = await WalletPassModel.update(
      { downloadTokenHash: null, downloadTokenExpiresAt: null },
      { where: { id: (row.toJSON() as any).id, downloadTokenHash: tokenHash } }
    );
    return affected === 1 ? Number((row.toJSON() as any).userId) : null;
  },

  async upsertRegistration(reg) {
    const existing = await WalletDeviceRegistrationModel.findOne({
      where: {
        deviceLibraryIdentifier: reg.deviceLibraryIdentifier,
        passTypeIdentifier: reg.passTypeIdentifier,
        serialNumber: reg.serialNumber,
      },
    });
    if (existing) {
      await existing.update({ pushToken: reg.pushToken });
      return false;
    }
    await WalletDeviceRegistrationModel.create({ ...reg });
    return true;
  },

  async deleteRegistration(deviceLibraryIdentifier, passTypeIdentifier, serialNumber) {
    await WalletDeviceRegistrationModel.destroy({
      where: { deviceLibraryIdentifier, passTypeIdentifier, serialNumber },
    });
  },

  async listRegistrationsForDevice(deviceLibraryIdentifier, passTypeIdentifier) {
    const regs = await WalletDeviceRegistrationModel.findAll({
      where: { deviceLibraryIdentifier, passTypeIdentifier },
      attributes: ["serialNumber"],
    });
    const serials = regs.map((r: any) => r.toJSON().serialNumber as string);
    if (!serials.length) return [];
    const passes = await WalletPassModel.findAll({
      where: { serialNumber: { [Op.in]: serials } },
    });
    return passes.map(toPassRow);
  },

  async listPushTokensForSerial(serialNumber) {
    const regs = await WalletDeviceRegistrationModel.findAll({
      where: { serialNumber },
      attributes: ["pushToken"],
    });
    return [...new Set(regs.map((r: any) => r.toJSON().pushToken as string))];
  },

  async deleteRegistrationsByPushToken(pushToken) {
    await WalletDeviceRegistrationModel.destroy({ where: { pushToken } });
  },
});
