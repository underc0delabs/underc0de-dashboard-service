import axios, { AxiosInstance } from "axios";
import { MercadoPagoGateway } from "../../core/gateway/mercadoPagoGateway.js";
import { isValidMpPreapprovalId } from "../../../../modules/subscriptionPlan/core/domain/mercadoPagoOwnership.js";
import { PRO_CHECKOUT_REASON } from "../../../../modules/subscriptionPlan/core/domain/mpPlanKind.js";

const MP_BASE_URL = "https://api.mercadopago.com";

const PAGE_LIMIT = 100;
const MAX_PAGES = 60;
const PAYMENTS_MONTH_WINDOW = 12;
const SEARCH_PAGE_LIMIT = 50;
const MAX_RETRIES = 5;
/** Los pagos de la cuenta se descargan una vez y se reutilizan durante una corrida de sync. */
const PAYMENTS_CACHE_TTL_MS = 30 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Id de preapproval al que pertenece un pago (MP lo informa en distintos campos según el origen). */
const paymentPreapprovalIds = (payment: any): string[] =>
  [
    payment?.metadata?.preapproval_id,
    payment?.metadata?.subscription_id,
    payment?.subscription_id,
    payment?.point_of_interaction?.transaction_data?.subscription_id,
  ]
    .filter(Boolean)
    .map(String);

export const MercadoPagoHttpGateway = (): MercadoPagoGateway => {
  const client: AxiosInstance = axios.create({
    baseURL: MP_BASE_URL,
    headers: {
      Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    timeout: 15000,
  });

  /** Reintenta ante 429 (rate limit) y 5xx con backoff exponencial. */
  client.interceptors.response.use(undefined, async (error: any) => {
    const config = error?.config;
    const status = error?.response?.status;
    const retryable = status === 429 || (status >= 500 && status < 600);
    if (!config || !retryable) throw error;
    config.__retryCount = (config.__retryCount ?? 0) + 1;
    if (config.__retryCount > MAX_RETRIES) throw error;
    const retryAfter = Number(error.response?.headers?.["retry-after"]);
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : Math.min(2000 * 2 ** (config.__retryCount - 1), 60000);
    console.warn("[MP Gateway] reintento", {
      url: config.url,
      status,
      intento: config.__retryCount,
      esperaMs: delay,
    });
    await sleep(delay);
    return client.request(config);
  });

  let paymentsCache: { at: number; promise: Promise<Map<string, any[]>> } | null = null;

  /** Descarga una sola vez los pagos aprobados de la ventana y los indexa por preapproval. */
  const loadApprovedPaymentsIndex = async (): Promise<Map<string, any[]>> => {
    const endDate = new Date();
    const beginDate = new Date();
    beginDate.setMonth(endDate.getMonth() - PAYMENTS_MONTH_WINDOW);

    const index = new Map<string, any[]>();
    const seen = new Set<string>();
    let offset = 0;
    let total = Infinity;

    for (let page = 0; page < MAX_PAGES && offset < total; page++) {
      const { data } = await client.get("/v1/payments/search", {
        params: {
          status: "approved",
          sort: "date_created",
          criteria: "asc",
          range: "date_created",
          begin_date: beginDate.toISOString(),
          end_date: endDate.toISOString(),
          limit: PAGE_LIMIT,
          offset,
        },
      });
      const results = data?.results ?? [];
      total = Number(data?.paging?.total ?? 0);
      if (!results.length) break;

      for (const payment of results) {
        const paymentId = String(payment.id);
        if (seen.has(paymentId)) continue;
        seen.add(paymentId);
        if (payment.refunds?.length) continue;
        for (const id of new Set(paymentPreapprovalIds(payment))) {
          const list = index.get(id) ?? [];
          list.push(payment);
          index.set(id, list);
        }
      }
      offset += PAGE_LIMIT;
    }

    if (seen.size < total) {
      console.warn("[MP Gateway] pagos incompletos", { descargados: seen.size, total });
    }
    return index;
  };

  const getApprovedPaymentsIndex = () => {
    if (!paymentsCache || Date.now() - paymentsCache.at > PAYMENTS_CACHE_TTL_MS) {
      const promise = loadApprovedPaymentsIndex();
      paymentsCache = { at: Date.now(), promise };
      promise.catch(() => {
        paymentsCache = null;
      });
    }
    return paymentsCache.promise;
  };

  /**
   * Lista completa de preapprovals. Sin `sort`, la paginación de MP devuelve repetidos y omite
   * registros (medido: 138 de 164 authorized). Con orden fijo + dedupe por id se obtiene completa.
   * Si aun así faltan registros, falla: el sync cancela/revoca en base a esta lista.
   */
  const getSuscriptions = async () => {
    // Cada sync arranca con los pagos frescos.
    paymentsCache = null;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        const byId = new Map<string, any>();
        let offset = 0;
        let total = Infinity;

        while (offset < total) {
          const { data } = await client.get("/preapproval/search", {
            params: {
              limit: SEARCH_PAGE_LIMIT,
              offset,
              sort: "date_created:asc",
            },
          });
          const results = data?.results ?? [];
          total = Number(data?.paging?.total ?? 0);
          if (!results.length) break;
          for (const r of results) byId.set(String(r.id), r);
          offset += SEARCH_PAGE_LIMIT;
        }

        if (byId.size >= total) return [...byId.values()];
        console.warn("[MP Gateway] preapproval/search incompleto, reintentando", {
          intento: attempt,
          unicos: byId.size,
          total,
        });
        await sleep(5000);
      }
      throw new Error("Mercado Pago devolvió la lista de suscripciones incompleta");
    } catch (error: any) {
      if (error.response) {
        const status = error.response.status;
        const body = error.response.data;
        console.error("[MP Gateway] preapproval/search failed", {
          status,
          statusText: error.response.statusText,
          data: body,
        });
      }
      throw error;
    }
  };
  const getPreapprovalById = async (preapprovalId: string) => {
    // El id va en la URL: con otro formato no se consulta (evita path traversal hacia otra API de MP).
    if (!isValidMpPreapprovalId(preapprovalId)) return null;
    try {
      const { data } = await client.get(`/preapproval/${preapprovalId}`);
      return data as import("../../core/gateway/mercadoPagoGateway.js").MpPreapprovalDetail;
    } catch (err: any) {
      if (err.response?.status === 404) return null;
      throw err;
    }
  };

  const getPaymentsByPreapprovalId = async (preapprovalId: string) => {
    try {
      const index = await getApprovedPaymentsIndex();
      return index.get(String(preapprovalId)) ?? [];
    } catch (error: any) {
      console.warn("[MP Gateway] no se pudieron obtener pagos", {
        preapprovalId,
        message: error?.message,
      });
      return [];
    }
  };
  const createPreapproval = async (
    userEmail: string,
    transactionAmount: number,
    externalReference?: string
  ) => {
    try {
      const response = await client.post("/preapproval",
        {
          // Con este reason (y sin preapproval_plan_id) el checkout se clasifica como PRO.
          "reason": PRO_CHECKOUT_REASON,
          "payer_email": userEmail,
          ...(externalReference ? { "external_reference": externalReference } : {}),
          "auto_recurring": {
            "frequency": 1,
            "frequency_type": "months",
            "transaction_amount": transactionAmount || 3000,
            "currency_id": "ARS"
          },
          "back_url": "https://api.underc0de.net/api/v1/subscriptions/success",
          "notification_url": "https://api.underc0de.net/api/v1/webhook/mercadopago"
        }
      );
      return response.data
    } catch (error: any) {
      throw error;
    }
  };

  /** `PUT /preapproval/{id}` — ver referencia de MP: actualizar estado a `cancelled`. */
  const cancelPreapproval = async (preapprovalId: string) => {
    const id = preapprovalId?.trim();
    if (!id) throw new Error("preapprovalId requerido");
    if (!isValidMpPreapprovalId(id)) throw new Error("preapprovalId con formato inválido");
    try {
      await client.put(`/preapproval/${id}`, { status: "cancelled" });
    } catch (error: any) {
      const status = error.response?.status;
      const body = error.response?.data;
      const msg =
        typeof body?.message === "string"
          ? body.message
          : body?.message?.toString?.() || error?.message;
      if (status === 404) {
        const e = new Error("Preapproval no encontrado en Mercado Pago");
        (e as any).name = "MercadoPagoPreapprovalNotFoundError";
        throw e;
      }
      const e = new Error(
        `MercadoPago: ${msg || "Error al cancelar preapproval"}`,
      );
      (e as any).name = "MercadoPagoCancelError";
      (e as any).mpStatus = status;
      throw e;
    }
  };

  return {
    getSuscriptions,
    getPreapprovalById,
    getPaymentsByPreapprovalId,
    createPreapproval,
    cancelPreapproval,
  };
};
