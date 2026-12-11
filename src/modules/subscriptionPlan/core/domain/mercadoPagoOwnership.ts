/**
 * Quién es dueño de una suscripción (preapproval) de Mercado Pago.
 *
 * Una suscripción solo se asocia automáticamente a una cuenta de la app con una prueba fuerte:
 *  - la fila local ya pertenece a ese usuario (la creó él desde la app);
 *  - o el `external_reference` del preapproval es el de ese usuario (lo manda el backend al crear
 *    el checkout con el token de la cuenta cobradora; el pagador no lo puede elegir).
 *
 * Ningún email es prueba: ni el `mercadopago_email` que escribe el usuario ni el email de la
 * cuenta, que viene del foro y SMF no lo verifica (alguien puede registrar en el foro el email de
 * un pagador y darse de alta en la app). Las suscripciones viejas sin dueño ni
 * external_reference se vinculan a mano desde el panel.
 */

/** Ids de preapproval de MP: charset conservador, sin `/`, `?`, `#`, `.` ni espacios. */
const MP_PREAPPROVAL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const isValidMpPreapprovalId = (value: unknown): value is string =>
  typeof value === "string" && MP_PREAPPROVAL_ID_RE.test(value);

const EXTERNAL_REFERENCE_PREFIX = "uc-user:";
const USER_ID_RE = /^[1-9][0-9]{0,15}$/;

/** `external_reference` que se manda a MP al crear el checkout de un usuario. */
export const buildExternalReference = (userId: string | number): string => {
  const id = String(userId ?? "").trim();
  if (!USER_ID_RE.test(id)) throw new Error("userId inválido para external_reference");
  return `${EXTERNAL_REFERENCE_PREFIX}${id}`;
};

/** Id de usuario del `external_reference`, o null si no es una referencia nuestra. */
export const parseExternalReferenceUserId = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const ref = value.trim();
  if (!ref.startsWith(EXTERNAL_REFERENCE_PREFIX)) return null;
  const id = ref.slice(EXTERNAL_REFERENCE_PREFIX.length);
  return USER_ID_RE.test(id) ? id : null;
};

const normalizeEmail = (value: unknown): string =>
  String(value ?? "").trim().toLowerCase();

/** Email del pagador según el detalle o el resultado de búsqueda de MP. */
export const mpPayerEmail = (detail: any): string =>
  normalizeEmail(
    detail?.payer_email || detail?.payer_email_address || detail?.payer?.email
  );

export type OwnershipProof = "owner_row" | "external_reference";

/**
 * Devuelve la prueba de que `userId` es dueño del preapproval, o null si no la hay.
 * Si la fila local o el external_reference apuntan a otro usuario, nunca hay prueba.
 */
export const proveMpOwnership = (params: {
  userId: string | number;
  detail: any;
  linkedUserId: string | number | null | undefined;
}): OwnershipProof | null => {
  const userId = String(params.userId ?? "").trim();
  if (!userId) return null;

  if (params.linkedUserId != null && String(params.linkedUserId).trim() !== "") {
    return String(params.linkedUserId) === userId ? "owner_row" : null;
  }

  const refUserId = parseExternalReferenceUserId(params.detail?.external_reference);
  if (refUserId != null && refUserId === userId) return "external_reference";
  return null;
};
