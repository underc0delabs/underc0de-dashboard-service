import http2 from "node:http2";
import { AppleCertificates } from "./applePassSigner.js";

export interface PushResult {
  pushToken: string;
  status: number;
  /** El token ya no sirve (Wallet borró el pase o el dispositivo): conviene olvidarlo. */
  invalidToken: boolean;
}

const APNS_HOST = "https://api.push.apple.com";

/**
 * Push de actualización de pases: payload vacío, topic = Pass Type ID y
 * autenticación TLS con el mismo certificado del Pass Type ID.
 * Ante el push, Wallet consulta el web service y baja el pase nuevo.
 */
export const sendPassUpdatePushes = async (
  pushTokens: string[],
  passTypeIdentifier: string,
  certificates: AppleCertificates,
  host: string = APNS_HOST
): Promise<PushResult[]> => {
  if (!pushTokens.length) return [];
  const client = http2.connect(host, {
    cert: certificates.signerCert,
    key: certificates.signerKey,
    passphrase: certificates.signerKeyPassphrase,
  });
  client.on("error", (err) => console.error("[wallet] APNs:", err.message));

  const pushOne = (pushToken: string) =>
    new Promise<PushResult>((resolve) => {
      const req = client.request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(pushToken)}`,
        "apns-topic": passTypeIdentifier,
        "apns-push-type": "background",
        "apns-priority": "5",
        "content-type": "application/json",
      });
      let status = 0;
      let body = "";
      req.setEncoding("utf8");
      req.on("response", (headers) => {
        status = Number(headers[":status"]);
      });
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const reason = body ? safeReason(body) : "";
        resolve({
          pushToken,
          status,
          invalidToken: status === 410 || reason === "BadDeviceToken" || reason === "Unregistered",
        });
      });
      req.on("error", () => resolve({ pushToken, status: 0, invalidToken: false }));
      req.setTimeout(10_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
      req.end("{}");
    });

  try {
    return await Promise.all(pushTokens.map(pushOne));
  } finally {
    client.close();
  }
};

const safeReason = (body: string): string => {
  try {
    return String(JSON.parse(body)?.reason ?? "");
  } catch {
    return "";
  }
};
