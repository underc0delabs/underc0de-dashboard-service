import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { sendSmtp, SmtpError, SmtpTarget, dotStuff } from "./smtpClient.js";
import { buildMimeMessage } from "../core/mimeMessage.js";

/**
 * Servidor SMTP falso en 127.0.0.1 (puerto efímero). `reply(line)` decide la respuesta a cada
 * comando: string = se manda tal cual (con CRLF por línea), null = no contesta (para timeouts),
 * "CLOSE" = corta la conexión. Nunca sale nada a internet.
 */
type Handler = {
  greeting?: string | null;
  reply?: (cmd: string) => string | null;
  afterData?: (body: string) => string | null;
};

type Recorded = { commands: string[]; bodies: string[]; connections: number };

const startServer = async (h: Handler) => {
  const rec: Recorded = { commands: [], bodies: [], connections: 0 };
  const server = net.createServer((sock) => {
    rec.connections++;
    let buf = "";
    let inData = false;
    let body: string[] = [];
    const send = (out: string | null) => {
      if (out === null) return;
      if (out === "CLOSE") return void sock.destroy();
      sock.write(out.split("\n").map((l) => `${l}\r\n`).join(""));
    };
    send(h.greeting === undefined ? "220 fake ESMTP" : h.greeting);
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            const text = body.join("\r\n");
            rec.bodies.push(text);
            body = [];
            send(h.afterData ? h.afterData(text) : "250 2.0.0 Ok: queued as ABC123");
          } else body.push(line);
          continue;
        }
        rec.commands.push(line);
        const custom = h.reply?.(line);
        if (custom !== undefined) {
          send(custom);
          if (custom !== null && /^DATA$/i.test(line) && custom.startsWith("354")) inData = true;
          continue;
        }
        if (/^EHLO /i.test(line)) send("250-fake\n250-PIPELINING\n250-SIZE 10240000\n250 8BITMIME");
        else if (/^MAIL FROM:/i.test(line)) send("250 2.1.0 Ok");
        else if (/^RCPT TO:/i.test(line)) send("250 2.1.5 Ok");
        else if (/^DATA$/i.test(line)) {
          inData = true;
          send("354 End data with <CR><LF>.<CR><LF>");
        } else if (/^QUIT$/i.test(line)) {
          send("221 2.0.0 Bye");
          sock.end();
        } else send("502 5.5.2 Error: command not recognized");
      }
    });
    sock.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const target: SmtpTarget = {
    socketPath: null,
    host: "127.0.0.1",
    port,
    startTls: false,
    tlsServername: null,
    auth: null,
    timeoutMs: 400,
    helo: "test.underc0de.net",
  };
  return { rec, target, close: () => new Promise<void>((r) => server.close(() => r())) };
};

const envelope = { from: "rebotes@r.underc0de.org", to: "ana@example.com" };
const message = () =>
  buildMimeMessage({
    fromEmail: "novedades@underc0de.org",
    fromName: "Underc0de",
    to: "ana@example.com",
    replyTo: null,
    subject: "Volvé a Underc0de",
    html: "<p>Hola</p>\n.punto al inicio",
    text: "Hola\n.punto al inicio\n..dos puntos",
    headers: { "List-Unsubscribe": "<https://api.underc0de.net/api/v1/mail/unsubscribe?t=abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  }).data;

const expectKind = async (p: Promise<unknown>, kind: string, stage?: string) => {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof SmtpError, `no es SmtpError: ${e}`);
    assert.equal(e.kind, kind, `kind ${e.kind} (${e.message})`);
    if (stage) assert.equal(e.stage, stage);
    return true;
  });
};

test("smtp: camino feliz (EHLO, MAIL, RCPT, DATA, QUIT) y dot-stuffing en el cable", async () => {
  const s = await startServer({});
  try {
    const raw = "Subject: x\r\n\r\nlinea\r\n.empieza con punto\r\n..dos\r\n.\r\nfin";
    const r = await sendSmtp(s.target, envelope, raw);
    assert.match(r.response, /^250 /);
    assert.deepEqual(s.rec.commands.slice(0, 4), [
      "EHLO test.underc0de.net",
      "MAIL FROM:<rebotes@r.underc0de.org>",
      "RCPT TO:<ana@example.com>",
      "DATA",
    ]);
    // En el cable cada punto inicial va duplicado; un "." solo no corta el mensaje antes de tiempo.
    assert.equal(s.rec.bodies[0], "Subject: x\r\n\r\nlinea\r\n..empieza con punto\r\n...dos\r\n..\r\nfin");
    // Mensaje MIME real: ninguna línea del cuerpo arranca con un punto sin duplicar.
    await sendSmtp(s.target, envelope, message());
    for (const line of s.rec.bodies[1].split("\r\n")) assert.ok(!/^\.[^.]/.test(line), line);
  } finally {
    await s.close();
  }
});

test("smtp: respuestas multilínea en el saludo y en EHLO", async () => {
  const s = await startServer({ greeting: "220-fake.example ESMTP\n220-segunda línea\n220 listo" });
  try {
    const r = await sendSmtp(s.target, envelope, message());
    assert.match(r.response, /^250 /);
  } finally {
    await s.close();
  }
});

test("smtp: 4xx en cualquier etapa = retry", async () => {
  for (const [match, out, stage] of [
    [/^MAIL/, "451 4.3.0 intente luego", "mail"],
    [/^RCPT/, "450 4.7.650 rate limited", "rcpt"],
    [/^DATA/, "421 4.3.2 cerrando", "data"],
  ] as const) {
    const s = await startServer({ reply: (c) => (match.test(c) ? out : undefined as any) });
    try {
      await expectKind(sendSmtp(s.target, envelope, message()), "retry", stage);
    } finally {
      await s.close();
    }
  }
  const s = await startServer({ afterData: () => "451 4.7.1 greylisted" });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "body");
  } finally {
    await s.close();
  }
});

test("smtp: 5xx en RCPT = recipient; en saludo, MAIL, DATA o final = account", async () => {
  let s = await startServer({ reply: (c) => (/^RCPT/.test(c) ? "550 5.1.1 <ana@example.com> no existe" : (undefined as any)) });
  try {
    await assert.rejects(sendSmtp(s.target, envelope, message()), (e: any) => {
      assert.equal(e.kind, "recipient");
      assert.ok(!e.message.includes("ana@example.com"), "el error no guarda direcciones");
      return true;
    });
  } finally {
    await s.close();
  }
  s = await startServer({ reply: (c) => (/^MAIL/.test(c) ? "553 5.7.1 Sender address rejected" : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "account", "mail");
  } finally {
    await s.close();
  }
  s = await startServer({ reply: (c) => (/^DATA/.test(c) ? "554 5.5.1 no" : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "account", "data");
  } finally {
    await s.close();
  }
  s = await startServer({ afterData: () => "554 5.7.1 rechazado por contenido" });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "account", "body");
  } finally {
    await s.close();
  }
  s = await startServer({ greeting: "554 5.7.1 no te conozco" });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "account", "greeting");
  } finally {
    await s.close();
  }
});

test("smtp: timeouts y cortes: antes del cuerpo = retry, después del punto final = unknown", async () => {
  let s = await startServer({ greeting: null });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "greeting");
  } finally {
    await s.close();
  }
  s = await startServer({ reply: (c) => (/^RCPT/.test(c) ? null : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "rcpt");
  } finally {
    await s.close();
  }
  s = await startServer({ reply: (c) => (/^MAIL/.test(c) ? "CLOSE" : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "mail");
  } finally {
    await s.close();
  }
  s = await startServer({ afterData: () => null });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "unknown", "body");
  } finally {
    await s.close();
  }
  s = await startServer({ afterData: () => "CLOSE" });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "unknown", "body");
  } finally {
    await s.close();
  }
  // Nadie escuchando (túnel caído): retry.
  const closed = await startServer({});
  await closed.close();
  await expectKind(sendSmtp(closed.target, envelope, message()), "retry", "connect");
});

test("smtp: respuesta mal formada o gigante = error, no se sigue", async () => {
  let s = await startServer({ reply: (c) => (/^EHLO/.test(c) ? "hola soy un servidor" : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "ehlo");
  } finally {
    await s.close();
  }
  s = await startServer({ reply: (c) => (/^EHLO/.test(c) ? Array.from({ length: 300 }, () => "250-x").join("\n") : (undefined as any)) });
  try {
    await expectKind(sendSmtp(s.target, envelope, message()), "retry", "ehlo");
  } finally {
    await s.close();
  }
});

test("smtp: STARTTLS exigido y no ofrecido = account; texto colado tras el 220 de STARTTLS = account", async () => {
  let s = await startServer({});
  try {
    await expectKind(sendSmtp({ ...s.target, startTls: true }, envelope, message()), "account", "starttls");
  } finally {
    await s.close();
  }
  s = await startServer({
    reply: (c) =>
      /^EHLO/.test(c) ? "250-fake\n250 STARTTLS" : /^STARTTLS/.test(c) ? "220 adelante\n250 inyectado" : (undefined as any),
  });
  try {
    await expectKind(sendSmtp({ ...s.target, startTls: true }, envelope, message()), "account", "starttls");
  } finally {
    await s.close();
  }
});

test("smtp: AUTH en claro fuera de loopback se rechaza sin conectar; en loopback usa AUTH PLAIN", async () => {
  await expectKind(
    sendSmtp(
      { socketPath: null, host: "relay.example.com", port: 25, startTls: false, tlsServername: null, auth: { user: "u", password: "p" }, timeoutMs: 400, helo: "x.example" },
      envelope,
      message(),
    ),
    "account",
    "auth",
  );
  const s = await startServer({
    reply: (c) => (/^EHLO/.test(c) ? "250-fake\n250 AUTH LOGIN PLAIN" : /^AUTH PLAIN /.test(c) ? "235 2.7.0 ok" : (undefined as any)),
  });
  try {
    await sendSmtp({ ...s.target, auth: { user: "app", password: "secreto" } }, envelope, message());
    const auth = s.rec.commands.find((c) => c.startsWith("AUTH PLAIN "))!;
    assert.equal(Buffer.from(auth.slice(11), "base64").toString(), "\0app\0secreto");
  } finally {
    await s.close();
  }
});

test("smtp: inyección en el sobre (CR/LF, guion inicial, dirección rara) se corta antes de conectar", async () => {
  const s = await startServer({});
  try {
    for (const to of ["ana@example.com\r\nRCPT TO:<otro@example.com>", "-oQ/tmp@example.com", "ana@example.com>", "a..b@example.com", '"a b"@example.com', "ana@example.com\0"]) {
      await expectKind(sendSmtp(s.target, { from: envelope.from, to }, message()), "recipient", "envelope");
    }
    await expectKind(sendSmtp(s.target, { from: "x@y.com\r\nDATA", to: envelope.to }, message()), "account", "envelope");
    assert.equal(s.rec.connections, 0);
  } finally {
    await s.close();
  }
});

test("dotStuff: CRLF, puntos duplicados, terminador y tope de 998 octetos", () => {
  assert.equal(dotStuff("a\n.b\r\nc"), "a\r\n..b\r\nc\r\n.\r\n");
  assert.equal(dotStuff("a\r\n"), "a\r\n.\r\n");
  assert.throws(() => dotStuff("x".repeat(999)));
});
