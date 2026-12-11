import { MpSubscription } from "../../../../services/mercadopagoService/core/types/mercadoPagoTypes.js";

export type PayerEmailLookupResult =
  | { kind: "found"; preapprovalId: string }
  | { kind: "not_found" };

const normalize = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .toLowerCase();

/** Máximo de candidatos a verificar por pedido (cada uno consulta el detalle en MP). */
const MAX_CANDIDATES = 5;

/**
 * Busca la suscripción authorized de MP asociada a un email de pagador que el usuario PUEDE
 * reclamar: `isClaimable` decide con prueba de dueño (fila propia, external_reference o email de la
 * cuenta). Entre varias, la más reciente.
 *
 * El resultado es solo "found" o "not_found": no distingue "no existe", "no está activa" ni
 * "es de otro", para no revelar si un email pertenece a alguien que paga.
 */
export const findPreapprovalByPayerEmail = async (
  subscriptions: MpSubscription[],
  payerEmail: string,
  isClaimable: (preapprovalId: string) => Promise<boolean>
): Promise<PayerEmailLookupResult> => {
  const email = normalize(payerEmail);
  if (!email) return { kind: "not_found" };

  const authorized = subscriptions
    .filter(
      (s) =>
        normalize((s as any).payer_email ?? (s as any).payer_email_address) === email &&
        String(s.status ?? "").toLowerCase() === "authorized"
    )
    .sort(
      (a, b) =>
        new Date(b.date_created ?? 0).getTime() -
        new Date(a.date_created ?? 0).getTime()
    )
    .slice(0, MAX_CANDIDATES);

  for (const sub of authorized) {
    if (await isClaimable(String(sub.id))) {
      return { kind: "found", preapprovalId: String(sub.id) };
    }
  }
  return { kind: "not_found" };
};
