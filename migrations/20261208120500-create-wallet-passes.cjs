'use strict';

/**
 * Credencial en Wallet.
 * - WalletPasses: un pase por usuario (serial y token de PassKit, huella de lo
 *   que muestra para detectar cambios, link de descarga de un solo uso).
 * - WalletDeviceRegistrations: dispositivos registrados por PassKit para
 *   recibir actualizaciones del pase (web service de Apple Wallet).
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    if (!(await queryInterface.tableExists('WalletPasses'))) {
      await queryInterface.createTable('WalletPasses', {
        id: {
          allowNull: false,
          autoIncrement: true,
          primaryKey: true,
          type: Sequelize.INTEGER,
        },
        userId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          unique: true,
          references: { model: 'Users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        serialNumber: {
          type: Sequelize.STRING(64),
          allowNull: false,
          unique: true,
        },
        authenticationToken: {
          type: Sequelize.STRING(64),
          allowNull: false,
        },
        fingerprint: {
          type: Sequelize.STRING(64),
          allowNull: true,
        },
        passUpdatedAt: {
          type: Sequelize.DATE,
          allowNull: false,
        },
        downloadTokenHash: {
          type: Sequelize.STRING(64),
          allowNull: true,
        },
        downloadTokenExpiresAt: {
          type: Sequelize.DATE,
          allowNull: true,
        },
        googleObjectIssued: {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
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
      await queryInterface.addIndex('WalletPasses', ['downloadTokenHash'], {
        name: 'wallet_passes_download_token_hash_idx',
      });
    }

    if (!(await queryInterface.tableExists('WalletDeviceRegistrations'))) {
      await queryInterface.createTable('WalletDeviceRegistrations', {
        id: {
          allowNull: false,
          primaryKey: true,
          type: Sequelize.UUID,
          defaultValue: Sequelize.UUIDV4,
        },
        deviceLibraryIdentifier: {
          type: Sequelize.STRING(128),
          allowNull: false,
        },
        pushToken: {
          type: Sequelize.STRING(256),
          allowNull: false,
        },
        passTypeIdentifier: {
          type: Sequelize.STRING(255),
          allowNull: false,
        },
        serialNumber: {
          type: Sequelize.STRING(64),
          allowNull: false,
          references: { model: 'WalletPasses', key: 'serialNumber' },
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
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
      await queryInterface.addIndex(
        'WalletDeviceRegistrations',
        ['deviceLibraryIdentifier', 'passTypeIdentifier', 'serialNumber'],
        { unique: true, name: 'wallet_device_registrations_device_pass_unique' },
      );
      await queryInterface.addIndex('WalletDeviceRegistrations', ['serialNumber'], {
        name: 'wallet_device_registrations_serial_idx',
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.dropTable('WalletDeviceRegistrations');
    await queryInterface.dropTable('WalletPasses');
  },
};
