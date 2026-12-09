import net from "node:net";
import tls from "node:tls";
import { isStrictAddress } from "../core/mimeMessage.js";

/**
 * Cliente SMTP mínimo (sin dependencias: nodemailer se descartó porque las versiones que
 * corren en Node 16 tienen vulnerabilidades conocidas). Una conexión por mail:
 *
 *   220 <- conexión · EHLO · [STARTTLS · EHLO] · [AUTH PLAIN] · MAIL FROM · RCPT TO · DATA · cuerpo · QUIT
 *
 * Clasificación de errores (la usa la cola, ver MailErrorKind):
 *  retry      4xx en cualquier etapa, o corte/timeout ANTES de terminar de mandar el cuerpo:
 *             el relay no aceptó nada, se puede reintentar.
 *  recipient  5xx en RCPT TO: ese destinatario no.
 *  account    5xx en saludo, EHLO, STARTTLS, AUTH, MAIL FROM, DATA o al final del cuerpo; o
 *             falta STARTTLS/AUTH que la configuración exige: hay que mirar la configuración,
 *             se pausa todo.
 *  unknown    corte o timeout DESPUÉS de mandar el punto final: puede haber salido, no se reenvía.
 */

export type SmtpErrorKind = "retry" | "unknown" | "account" | "recipient";

export class SmtpError extends Error {
  constructor(
    message: string,
    readonly kind: SmtpErrorKind,
    readonly stage: string,
    readonly code: number | null = null,
  ) {
    super(message);
  }
}

export type SmtpTarget = {
  /** Socket unix (túnel SSH). Si está, se ignoran host y port. */
  socketPath: string | null;
  host: string;
  port: number;
  startTls: boolean;
  tlsServername: string | null;
  auth: { user: string; password: string } | null;
  timeoutMs: number;
  helo: string;
};

export type SmtpEnvelope = { from: string; to: string };

const MAX_REPLY_BYTES = 16 * 1024;
const MAX_REPLY_LINES = 100;
const MAX_LINE_OCTETS = 998;

/** Texto del servidor, sin direcciones ni controles, para guardar en el error. */
const tidy = (text: string) =>
  text
    .replace(/[^\s@<>"'()]+@[^\s@<>"'()]+/g, "<email>")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim()
    .slice(0, 200);

type Reply = { code: number; lines: string[] };

/** Lector de respuestas SMTP (multilínea "250-..." hasta "250 ..."), con tope de tamaño. */
class ReplyReader {
  private buffer = "";
  private pending: string[] = [];
  private ready: Reply[] = [];
  private waiter: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;

  push(chunk: Buffer) {
    this.buffer += chunk.toString("latin1");
    if (this.buffer.length > MAX_REPLY_BYTES) return this.fail(new Error("respuesta demasiado larga"));
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      this.pending.push(line);
      if (this.pending.length > MAX_REPLY_LINES) return this.fail(new Error("respuesta con demasiadas líneas"));
      const m = /^(\d{3})([ -])/.exec(line) ?? (/^\d{3}$/.test(line) ? [line, line, " "] : null);
      if (!m) return this.fail(new Error("respuesta SMTP mal formada"));
      const code = Number(m[1]);
      if (this.pending.length > 1 && Number(/^\d{3}/.exec(this.pending[0])![0]) !== code) {
        return this.fail(new Error("respuesta multilínea inconsistente"));
      }
      if (m[2] === " ") {
        const reply = { code, lines: this.pending.map((l) => l.slice(4)) };
        this.pending = [];
        if (this.waiter) {
          const w = this.waiter;
          this.waiter = null;
          w.resolve(reply);
        } else {
          this.ready.push(reply);
          // Un servidor que manda respuestas de más (pipelining no pedido) no es de fiar.
          if (this.ready.length > 2) return this.fail(new Error("respuestas no pedidas"));
        }
      }
    }
  }

  /** Hay bytes sin leer (importa justo después de STARTTLS: no se acepta texto plano colado). */
  hasBuffered() {
    return this.buffer.length > 0 || this.pending.length > 0 || this.ready.length > 0;
  }

  fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w.reject(error);
    }
  }

  next(timeoutMs: number): Promise<Reply> {
    const queued = this.ready.shift();
    if (queued) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        reject(new TimeoutError());
      }, timeoutMs);
      this.waiter = {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
  }
}

class TimeoutError extends Error {
  constructor() {
    super("timeout");
  }
}

const isLoopback = (target: SmtpTarget) =>
  Boolean(target.socketPath) || target.host === "127.0.0.1" || target.host === "::1" || target.host === "localhost";

/**
 * Prepara el cuerpo para DATA: fin de línea CRLF, "dot-stuffing" (un punto al inicio de
 * línea se duplica) y el terminador <CRLF>.<CRLF>. Rechaza líneas de más de 998 octetos.
 */
export const dotStuff = (data: string): string => {
  const lines = data.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_OCTETS) throw new SmtpError("Línea de más de 998 octetos", "recipient", "data");
    if (line.includes("\0")) throw new SmtpError("NUL en el cuerpo", "recipient", "data");
  }
  return lines.map((l) => (l.startsWith(".") ? `.${l}` : l)).join("\r\n") + "\r\n.\r\n";
};

/** Manda un mensaje ya armado (RFC 5322 con CRLF). Devuelve la respuesta final del relay. */
export const sendSmtp = async (
  target: SmtpTarget,
  envelope: SmtpEnvelope,
  data: string,
): Promise<{ response: string }> => {
  if (!isStrictAddress(envelope.from)) throw new SmtpError("Remitente del sobre inválido", "account", "envelope");
  if (!isStrictAddress(envelope.to)) throw new SmtpError("Destinatario inválido", "recipient", "envelope");
  const payload = dotStuff(data);
  if (target.auth && !target.startTls && !isLoopback(target)) {
    throw new SmtpError("AUTH sin TLS fuera de loopback: no se mandan credenciales en claro", "account", "auth");
  }

  const timeout = target.timeoutMs;
  const reader = new ReplyReader();
  let socket: net.Socket | tls.TLSSocket;
  let stage = "connect";
  let bodySent = false;
  let closed = false;

  const onData = (chunk: Buffer) => reader.push(chunk);
  const onClose = () => {
    closed = true;
    reader.fail(new Error("conexión cerrada"));
  };
  const onError = (e: Error) => reader.fail(new Error(`red: ${(e as any)?.code ?? e.name}`));

  const attach = (s: net.Socket | tls.TLSSocket) => {
    s.on("data", onData);
    s.on("error", onError);
    s.on("close", onClose);
  };

  const fail = (error: unknown, code: number | null = null): never => {
    if (error instanceof SmtpError) throw error;
    const what = error instanceof TimeoutError ? "timeout" : error instanceof Error ? error.message : "error";
    // Mientras el cuerpo no terminó de salir, el relay no aceptó nada: se puede reintentar.
    throw new SmtpError(
      `SMTP ${stage}: ${tidy(what)}${bodySent ? " (resultado desconocido)" : ""}`,
      bodySent ? "unknown" : "retry",
      stage,
      code,
    );
  };

  // Con tope de tiempo: un relay que deja de leer no puede colgar la cola.
  const write = (line: string) =>
    new Promise<void>((resolve, reject) => {
      if (closed) return reject(new Error("conexión cerrada"));
      const timer = setTimeout(() => reject(new TimeoutError()), timeout * 2);
      socket.write(line, (err) => {
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      });
    });

  const expect = async (accepted: number[], kind5xx: SmtpErrorKind, waitMs = timeout): Promise<Reply> => {
    let reply: Reply;
    try {
      reply = await reader.next(waitMs);
    } catch (e) {
      return fail(e);
    }
    if (accepted.includes(reply.code)) return reply;
    const text = tidy(reply.lines.join(" "));
    if (reply.code >= 400 && reply.code < 500) throw new SmtpError(`SMTP ${stage} ${reply.code}: ${text}`, "retry", stage, reply.code);
    if (reply.code >= 500 && reply.code < 600) throw new SmtpError(`SMTP ${stage} ${reply.code}: ${text}`, kind5xx, stage, reply.code);
    throw new SmtpError(`SMTP ${stage}: respuesta inesperada ${reply.code}`, bodySent ? "unknown" : "retry", stage, reply.code);
  };

  const command = async (line: string, accepted: number[], kind5xx: SmtpErrorKind) => {
    try {
      await write(`${line}\r\n`);
    } catch (e) {
      return fail(e);
    }
    return expect(accepted, kind5xx);
  };

  // ---- conexión ----
  socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = target.socketPath ? net.createConnection({ path: target.socketPath }) : net.createConnection({ host: target.host, port: target.port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new SmtpError(`SMTP connect: timeout`, "retry", "connect"));
    }, timeout);
    s.once("connect", () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once("error", (e: any) => {
      clearTimeout(timer);
      s.destroy();
      reject(new SmtpError(`SMTP connect: ${tidy(String(e?.code ?? e?.name ?? "error"))}`, "retry", "connect"));
    });
  });
  attach(socket);

  try {
    stage = "greeting";
    await expect([220], "account");

    stage = "ehlo";
    let ehlo = await command(`EHLO ${target.helo}`, [250], "account");

    if (target.startTls) {
      stage = "starttls";
      if (!ehlo.lines.some((l) => /^STARTTLS\b/i.test(l))) throw new SmtpError("El relay no ofrece STARTTLS", "account", stage);
      await command("STARTTLS", [220], "account");
      // Texto plano colado después del 220 (inyección de comandos STARTTLS): se corta.
      if (reader.hasBuffered()) throw new SmtpError("Datos inesperados antes de TLS", "account", stage);
      socket.removeListener("data", onData);
      socket.removeListener("close", onClose);
      socket.removeListener("error", onError);
      const raw = socket;
      socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const t = tls.connect({
          socket: raw,
          servername: target.tlsServername ?? (net.isIP(target.host) ? undefined : target.host),
          rejectUnauthorized: true,
          minVersion: "TLSv1.2",
        });
        const timer = setTimeout(() => {
          t.destroy();
          reject(new SmtpError("SMTP starttls: timeout", "retry", stage));
        }, timeout);
        t.once("secureConnect", () => {
          clearTimeout(timer);
          resolve(t);
        });
        t.once("error", (e: any) => {
          clearTimeout(timer);
          reject(new SmtpError(`SMTP starttls: ${tidy(String(e?.code ?? "error"))}`, "account", stage));
        });
      });
      attach(socket);
      stage = "ehlo-tls";
      ehlo = await command(`EHLO ${target.helo}`, [250], "account");
    }

    if (target.auth) {
      stage = "auth";
      if (!ehlo.lines.some((l) => /^AUTH\b.*\bPLAIN\b/i.test(l))) throw new SmtpError("El relay no ofrece AUTH PLAIN", "account", stage);
      const token = Buffer.from(`\0${target.auth.user}\0${target.auth.password}`, "utf8").toString("base64");
      await command(`AUTH PLAIN ${token}`, [235], "account");
    }

    stage = "mail";
    await command(`MAIL FROM:<${envelope.from}>`, [250], "account");
    stage = "rcpt";
    await command(`RCPT TO:<${envelope.to}>`, [250, 251], "recipient");
    stage = "data";
    await command("DATA", [354], "account");

    stage = "body";
    try {
      await write(payload);
    } catch (e) {
      // El terminador pudo no haber salido entero: no se sabe; se trata como desconocido.
      bodySent = true;
      return fail(e);
    }
    bodySent = true;
    const final = await expect([250], "account", timeout * 2);

    stage = "quit";
    try {
      await write("QUIT\r\n");
      await reader.next(Math.min(timeout, 5000));
    } catch {
      /* el mail ya fue aceptado: un QUIT fallido no importa */
    }
    return { response: tidy(`${final.code} ${final.lines.join(" ")}`) };
  } finally {
    socket.destroy();
  }
};
