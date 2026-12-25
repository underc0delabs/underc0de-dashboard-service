export default interface IAdminUser {
  id?: number;
  name: string;
  email: string;
  username?: string | null;
  password: string;
  createdAt?: Date;
  updatedAt?: Date;
  status?: boolean;
  role?: string;
  rol?: string;
  gestionLegacyId?: number | null;
  accesoUcday?: boolean;
  permisos?: string | null;
  ucdayLegacyId?: number | null;
}
