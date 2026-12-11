import { MpSubscription, MpPayment, MpPreapproval } from "../types/mercadoPagoTypes.js";

export interface MpPreapprovalDetail {
  id: string;
  payer_email?: string;
  payer_id?: number;
  status?: string;
  external_reference?: string | null;
  [key: string]: unknown;
}

export interface MercadoPagoGateway {
  getSuscriptions(): Promise<MpSubscription[]>;
  getPreapprovalById(preapprovalId: string): Promise<MpPreapprovalDetail | null>;
  getPaymentsByPreapprovalId(
    preapprovalId: string
  ): Promise<MpPayment[]>;
  /**
   * Crea el checkout. `externalReference` identifica al usuario de la app que lo inició
   * (ver `buildExternalReference`); se usa como prueba de dueño al vincular.
   */
  createPreapproval(
    payerEmail: string,
    transactionAmount: number,
    externalReference?: string
  ): Promise<MpPreapproval>;
  /**
   * Cancela un preapproval en Mercado Pago (suscripción recurrente).
   * API: `PUT /preapproval/{id}` con cuerpo `{ "status": "cancelled" }` (misma base `https://api.mercadopago.com` que el resto del gateway).
   */
  cancelPreapproval(preapprovalId: string): Promise<void>;
}
