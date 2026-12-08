export interface WalletPassRow {
  id: number;
  userId: number;
  serialNumber: string;
  authenticationToken: string;
  fingerprint: string | null;
  passUpdatedAt: Date;
  googleObjectIssued: boolean;
}

export interface WalletRegistrationRow {
  deviceLibraryIdentifier: string;
  pushToken: string;
  passTypeIdentifier: string;
  serialNumber: string;
}

export interface IWalletRepository {
  findPassByUserId(userId: number): Promise<WalletPassRow | null>;
  findPassBySerial(serialNumber: string): Promise<WalletPassRow | null>;
  /** Crea el pase del usuario si no existe (serial y token aleatorios). */
  ensurePass(userId: number, fingerprint: string): Promise<WalletPassRow>;
  /** Guarda la huella nueva y mueve passUpdatedAt (el "tag" de PassKit). */
  markPassUpdated(serialNumber: string, fingerprint: string, at: Date): Promise<void>;
  setGoogleObjectIssued(userId: number): Promise<void>;
  /** Guarda el hash del token de descarga de un solo uso. */
  setDownloadToken(userId: number, tokenHash: string, expiresAt: Date): Promise<void>;
  /** Consume el token (borra el hash) y devuelve el userId, o null si no vale. */
  consumeDownloadToken(tokenHash: string, now: Date): Promise<number | null>;

  /** true si el registro es nuevo. */
  upsertRegistration(row: WalletRegistrationRow): Promise<boolean>;
  deleteRegistration(
    deviceLibraryIdentifier: string,
    passTypeIdentifier: string,
    serialNumber: string
  ): Promise<void>;
  listRegistrationsForDevice(
    deviceLibraryIdentifier: string,
    passTypeIdentifier: string
  ): Promise<WalletPassRow[]>;
  listPushTokensForSerial(serialNumber: string): Promise<string[]>;
  /** Borra los registros de un push token que APNs rechazó (410/400 BadDeviceToken). */
  deleteRegistrationsByPushToken(pushToken: string): Promise<void>;
}
