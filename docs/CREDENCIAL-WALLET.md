# Credencial en Apple Wallet y Google Wallet

La credencial de miembro de la app se puede guardar en Apple Wallet (iOS) y en Google Wallet (Android). El pase muestra nombre, usuario, nivel FREE/PRO, "Miembro desde", n.º de miembro del foro y el mismo QR que la credencial de la app (`<PUBLIC_BASE_URL>/connect/<shareCode>`, que abre Conexiones).

Si faltan las variables de entorno, los endpoints responden `UC-WAL-001` (Apple) o `UC-WAL-002` (Google) con status 503, y la app oculta el botón.

## Endpoints

| Método y ruta (`/api/v1`) | Auth | Qué hace |
|---|---|---|
| `GET /users/me/wallet` | Bearer | `{ apple: { available, updates }, google: { available } }`. La app lo usa para decidir qué botón muestra |
| `GET /users/me/wallet/apple` | Bearer | `.pkpass` firmado (`application/vnd.apple.pkpass`) |
| `POST /users/me/wallet/apple/link` | Bearer | `{ url, expiresAt }`: link de descarga de un solo uso que vence a los 5 minutos. La app lo abre en Safari |
| `GET /wallet/apple/download/:token` | token | Entrega el `.pkpass` y consume el token (`UC-WAL-004` si venció o ya se usó) |
| `GET /users/me/wallet/google` | Bearer | `{ saveUrl }`: `https://pay.google.com/gp/v/save/<JWT>` firmado con la service account |
| `POST/DELETE /wallet/passkit/v1/devices/:device/registrations/:passType/:serial` | `ApplePass <token>` | Alta y baja de dispositivos (web service de PassKit) |
| `GET /wallet/passkit/v1/devices/:device/registrations/:passType?passesUpdatedSince=` | — | Pases actualizados del dispositivo (204 si no hay) |
| `GET /wallet/passkit/v1/passes/:passType/:serial` | `ApplePass <token>` | Última versión del pase (304 con `If-Modified-Since`) |
| `POST /wallet/passkit/v1/log` | — | Logs que manda Wallet (quedan en el log como `[wallet] PassKit log`) |

### Por qué un link de un solo uso en iOS

Para agregar el pase, la app pide el link y lo abre con `Linking.openURL`. Safari reconoce el `.pkpass` y muestra la hoja nativa "Agregar a Apple Wallet". Así no hace falta ningún módulo nativo, ni `pod install`, ni un build nuevo de iOS para la lógica. El token de sesión no viaja en la URL. El link tiene 256 bits aleatorios, en la base queda guardado solo su hash, sirve una sola vez y vence en 5 minutos.

## Actualizaciones (detrás de un flag)

Con `APPLE_WALLET_UPDATES_ENABLED=true` y `PUBLIC_BASE_URL` en HTTPS:

1. El pase incluye `webServiceURL` (`<PUBLIC_BASE_URL>/api/v1/wallet/passkit`) y un `authenticationToken` por pase.
2. Wallet registra cada dispositivo (tabla `WalletDeviceRegistrations`).
3. Cuando cambia el nombre, el usuario, `is_pro`, un plan de suscripción o el `shareCode`, los repositorios llaman a `notifyWalletPassMaybeChanged(userId)` (`src/services/wallet/walletPassChangeHook.ts`). El aviso se agrupa 3 segundos por usuario. Después se recalcula la huella de lo que muestra el pase y, **solo si cambió**:
   - Apple: se mueve el tag (`WalletPasses.passUpdatedAt`) y se manda un push vacío por APNs (HTTP/2, con el mismo certificado del Pass Type ID). Wallet pide la lista y baja el pase nuevo. Los push tokens que APNs rechaza se borran.
   - Google: si el usuario ya guardó el pase, se hace `PUT genericObject` por la API REST de Google Wallet.
4. Si un cambio no pasó por el hook (por ejemplo, un PRO que vence solo por fecha), la consulta de la lista recalcula la huella antes de responder. También se actualiza cuando el usuario desliza para refrescar el pase en Wallet.

Si el flag está apagado, el pase se genera sin `webServiceURL` y las rutas de PassKit responden 404 (`UC-WAL-005`). Igual se puede volver a agregar desde la app para tener los datos al día.

Requiere la migración `20261208120500-create-wallet-passes.cjs` (`npm run migrate:up`). Se necesita también para Google, porque ahí se guarda qué usuarios tienen el objeto emitido.

## Variables de entorno

Ver la sección "Credencial en Wallet" de `.env.example`. Los certificados y la service account van **fuera del repo**, por ruta absoluta. `.gitignore` ya ignora `*.pem`, `*.p12`, `*.key`, `*.cer` y `*.json`.

## Lo que tiene que crear el dueño de las cuentas

### Apple Developer (Team ID L7LZDTDRPZ)

1. Certificates, Identifiers & Profiles → Identifiers → **+** → **Pass Type IDs**. Descripción "Underc0de credencial" e identificador `pass.net.underc0de.member` (o el que elijas). Va en `APPLE_WALLET_PASS_TYPE_ID`.
2. Dentro del Pass Type ID → **Create Certificate**. Subí un CSR generado en tu máquina:
   `openssl req -new -newkey rsa:2048 -nodes -keyout pass-key.pem -out pass.csr -subj "/CN=Underc0de Pass"`
3. Descargá el `.cer` y convertilo a PEM:
   `openssl x509 -inform der -in pass.cer -out pass-cert.pem`
   Si lo exportás desde el llavero como `.p12`, usá:
   `openssl pkcs12 -in pass.p12 -clcerts -nokeys -out pass-cert.pem` y `openssl pkcs12 -in pass.p12 -nocerts -out pass-key.pem`. Si la clave tiene passphrase, va en `APPLE_WALLET_KEY_PASSPHRASE`.
4. Bajá el intermedio **Apple Worldwide Developer Relations G4** desde https://www.apple.com/certificateauthority/ y convertilo a PEM:
   `openssl x509 -inform der -in AppleWWDRCAG4.cer -out wwdr.pem`
5. Copiá los tres PEM al servidor (fuera del repo, con permisos 600) y cargá `APPLE_WALLET_CERT_PATH`, `APPLE_WALLET_KEY_PATH`, `APPLE_WALLET_WWDR_PATH`, `APPLE_WALLET_TEAM_ID=L7LZDTDRPZ` y `PUBLIC_BASE_URL`.
6. El certificado vence al año: renovalo antes. Si vence, el pase no se puede firmar y el endpoint responde `UC-WAL-003`.
7. Para las actualizaciones no hace falta otra clave de APNs: se usa el mismo certificado del Pass Type ID.
8. El badge "Agregar a Apple Wallet" de la app hay que bajarlo del sitio de Apple aceptando su licencia de marketing. Ver el README del PR de la app.

### Google Pay & Wallet Console

1. Entrá a https://pay.google.com/business/console → **Google Wallet API** → creá o activá la cuenta de emisor (Issuer). Copiá el **Issuer ID** a `GOOGLE_WALLET_ISSUER_ID`.
2. En Google Cloud (el mismo proyecto o uno nuevo): habilitá **Google Wallet API**, creá una **service account** (sin roles de proyecto) y generá una clave **JSON**.
3. En Pay & Wallet Console → **Users** → invitá el email de la service account con rol **Developer**. Así puede crear la clase y los objetos.
4. Copiá el JSON al servidor (fuera del repo) y cargá `GOOGLE_WALLET_SERVICE_ACCOUNT_PATH`.
5. La clase genérica (`<issuer>.underc0de_member`) la crea el backend la primera vez. Si no puede, la manda dentro del JWT.
6. Mientras la cuenta esté en modo demo, solo los usuarios de prueba (Console → Test accounts) pueden guardar el pase. Para todos, pedí **Publishing access** desde la consola. Google revisa la clase y el logo.
7. El logo del pase se sirve desde `<PUBLIC_BASE_URL>/wallet/logo.png` (`public/wallet/logo.png`). Se puede cambiar con `GOOGLE_WALLET_LOGO_URL`.

## Cómo probar en local

- `npm test` corre los tests del armado del pase, la firma del `.pkpass` y el JWT de Google. Los certificados y las claves se generan dentro del test, nunca son reales.
- Con certificados reales en `.env.local`: `GET /api/v1/users/me/wallet/apple` con un Bearer válido baja el `.pkpass`. Se puede abrir en un iPhone o en el simulador arrastrando el archivo.
- Para probar las actualizaciones en un iPhone con un backend en HTTP: Ajustes → Desarrollador → "Allow HTTP Services". El backend igual exige HTTPS para activar el flag. Para probar en local, usá un túnel HTTPS.
