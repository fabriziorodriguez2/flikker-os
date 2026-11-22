# Flikker Commerce — C4: Mercado Pago en la cuenta de cada comercio

Estado: **C4.0 (investigación + contratos) y C4.1 (vinculación de cuentas) implementados y probados localmente con un proveedor OAuth SIMULADO.**
El OAuth real de Mercado Pago **no está validado**: no hay una aplicación de Mercado Pago de prueba disponible en este entorno.
No se crea ninguna orden, preferencia, cobro ni devolución. El método de pago público sigue deshabilitado ("próximamente").

Principio: **el dinero va directo a la cuenta del comercio**. Flikker no recibe, no custodia y no retiene fondos; solo actúa con la autorización OAuth que el comercio le da.

---

## 1. Investigación: Orders API vs Preferences API (Uruguay, vendedores OAuth)

Fuentes: documentación oficial de Mercado Pago Developers (sitio Uruguay y Argentina), consultada el 2026-11-17. Ver §12.

### 1.1 Lo que la documentación oficial confirma

| Tema | Qué dice la documentación | Fuente |
|---|---|---|
| Checkout Pro tiene dos integraciones | "Checkout Pro (vía Preferences API)" y "Checkout Pro (vía Orders API)" | Overview Checkout Pro |
| Orders API en Uruguay | La tabla de disponibilidad de Checkout Pro vía Orders lista UY; el ejemplo de respuesta de `POST /v1/orders` usa `country_code: URY`, `currency: UYU` y `checkout_url` en `mercadopago.com.uy` | Overview y "Crear y configurar una order" (UY) |
| Crear el cobro (Orders) | `POST /v1/orders` con `type: online`, `processing_mode: manual`, `total_amount` (= Σ `unit_price × quantity`), `external_reference`, `items`, `expiration_time`, `config` (URLs de retorno). Header `X-Idempotency-Key` obligatorio (1–128 caracteres). Devuelve `id`, `status: created` y `checkout_url` | Crear order + referencia API |
| Moneda | No se envía: la definen el país y la cuenta del vendedor | Crear order |
| Marketplace en Orders | La referencia de la API muestra un campo `marketplace_fee` en el request y en la respuesta, y `integration_data` (`application_id`, `integrator_id`, `platform_id`, `sponsor`). No los describe | Referencia "Crear order" |
| Estados de una order | `created`, `processing` (`in_process`, `pending_review_manual`), `action_required` (`waiting_capture`), `processed` (`accredited`, `partially_refunded`), `refunded`, `failed` (varios detalles), `canceled` (cancelada o vencida). No hay estado de contracargo en esa tabla | "Estados de la order" |
| Reembolsos (Orders) | `POST /v1/orders/{order_id}/refund`. Total: sin monto en el body. Parcial: monto + id de la transacción en el body. Varios parciales permitidos hasta el total. Plazo: 180 días desde la aprobación. **Requiere saldo disponible en la cuenta**; sin saldo no se procesa | "Reembolsos y cancelaciones" (Orders) |
| Cancelación (Orders) | Solo si el pago todavía no se aprobó | Ídem |
| Notificaciones (Orders) | Tópico `order` (evento "Order (Mercado Pago)"), ejemplo `action: order.processed`, query `data.id` y `type=order`, body con `user_id`, `live_mode`, `application_id`. Responder 200/201 en menos de 22 s; reintenta cada 15 min y después espacia | "Notificaciones" (Orders) y "Webhooks" |
| Firma de Webhooks | Header `x-signature: ts=…,v1=…` + `x-request-id`. Manifest `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, HMAC-SHA256 con la clave secreta de Webhooks de la aplicación | Webhooks (y SDK oficial) |
| Vinculación de cuentas | Tópico `mp-connect`: "vinculación y desvinculación de cuentas conectadas a través de OAuth" | Webhooks |
| OAuth | Authorization code en `https://auth.mercadopago.com/authorization` (`client_id`, `response_type=code`, `platform_id=mp`, `state`, `redirect_uri`); canje en `POST /oauth/token` (`client_id`, `client_secret`, `code`, `grant_type`, `redirect_uri`, `test_token`). PKCE (S256) opcional, recomendado; si se activa en la app pasa a ser obligatorio. `redirect_uri` estático, registrado en la app; nada de parámetros extra (van en `state`). El code vence a los 10 min; el access token dura 180 días | "Obtener Access Token" |
| Renovación | `grant_type=refresh_token`; cada renovación devuelve un access token **y un refresh token nuevos**. Requiere el scope `offline_access` | "Renovar Access Token" |
| Invalidación | Revocar la autorización, cambiar la contraseña del vendedor o borrar la app invalida tokens; se puede recibir Webhook al autorizar/desautorizar | "Gestionar Access Token" |
| Marketplace (Preferences) | "utilizando necesariamente el token de acceso para cada vendedor que fue obtenido a través de OAuth"; comisión con `marketplace_fee` en cada preferencia; el split reparte automáticamente vendedor/marketplace | "Cómo integrar el checkout en marketplace" (Preferences) |
| Producción | Activar producción en la app (rubro, sitio, términos), credenciales productivas, SSL obligatorio; checklist Orders: `checkout_url` válido, Webhooks, `X-Idempotency-Key`, cancelación y reembolso | "Salir a producción" (Orders) |
| Credenciales de prueba | En Orders, las credenciales de prueba de la app empiezan con `APP_USR`; la referencia de `POST /v1/orders` responde 401 "No hay soporte para credenciales de prueba" (las `TEST-`) | "Credenciales" (Orders) + referencia |

### 1.2 Lo que NO está confirmado (y no lo damos por hecho)

1. **Orders API con el access token OAuth de cada vendedor.** La guía de marketplace con OAuth existe solo bajo Preferences API (y Checkout API). Las páginas de Orders no mencionan OAuth ni marketplace en su contenido; la referencia solo muestra `marketplace_fee` e `integration_data` sin describirlos. Es plausible (es la misma API con un Bearer token), pero **no está documentado**. → Requiere prueba (§10, P1–P3).
2. **Si `marketplace_fee` funciona en Orders con un token OAuth** y a qué cuenta se acredita. → P4.
3. **Requisitos de habilitación para una plataforma multi-comercio.** La documentación no describe un tipo de aplicación "marketplace" ni una aprobación previa para usar OAuth con terceros. → Confirmar con Mercado Pago al crear la app (P0).
4. **Credenciales de prueba con OAuth + Orders.** `test_token=true` genera credenciales sandbox (`TEST-`), pero Orders rechaza credenciales `TEST-`. Lo probable es usar **cuentas de prueba** (vendedor y comprador de prueba) con `test_token=false`. → P2.
5. **Unidad del `ts` de la firma** (segundos en unos ejemplos, milisegundos en el de Orders) y regla de minúsculas de `data.id` (la página de Orders no la muestra). → P6.
6. **Si los Webhooks configurados en la app llegan por las operaciones de vendedores vinculados por OAuth**, y con qué `user_id`. → P5.
7. **Endpoint para revocar la autorización desde Flikker.** No hay uno documentado que podamos verificar. → Al desconectar, Flikker borra sus tokens y le indica al comercio cómo quitar el permiso en su cuenta.
8. **Contracargos en Orders**: tienen sección propia; el estado no figura en la tabla de estados. → C4.4.

### 1.3 Diferencias funcionales Orders vs Preferences (para Flikker)

| | Orders API | Preferences API |
|---|---|---|
| Recurso | Una **order** que agrupa el cobro y sus transacciones | Una **preferencia** (configuración del checkout) + **pagos** separados (`/v1/payments`) |
| Estado | Uno solo en la order (`processed/accredited`, `refunded`…) | Hay que leer los pagos asociados (por `external_reference` o por id del aviso) |
| Idempotencia | `X-Idempotency-Key` obligatorio al crear | Opcional |
| Reembolso | `POST /v1/orders/{id}/refund` (total o parcial por transacción) | `POST /v1/payments/{id}/refunds` |
| Vencimiento | `expiration_time` (duración ISO 8601) | `expiration_date_from/to` |
| Avisos | Tópico `order` | Tópicos `payment` / `merchant_order` |
| Marketplace OAuth | No documentado (solo aparece `marketplace_fee` en la referencia) | **Documentado** |
| Recomendación MP | Integraciones nuevas | Integración clásica |

---

## 2. Decisión arquitectónica

1. **Mecanismo preferido: Checkout Pro vía Orders API**, condicionado a que las pruebas P1–P5 lo confirmen con cuentas de prueba vinculadas por OAuth.
2. **Alternativa documentada: Checkout Pro vía Preferences API.** Se usa **solo si** Orders no funciona con tokens OAuth de vendedores en Uruguay (P1/P3 fallan) o si Mercado Pago indica que el modelo marketplace requiere Preferences. **No se reemplaza en silencio**: el cambio se decide explícitamente, se registra en este documento y se activa por configuración del adaptador.
3. **Interfaz independiente del mecanismo** (`CheckoutGateway`, `apps/api/src/modules/commerce/payments/checkout-gateway.ts`): crear, consultar, cancelar, devolver y consultar devolución. El motor de pedidos y el conciliador de C3.5 no saben si abajo hay una order o una preferencia.
4. **Sin comisión de Flikker en el cobro** (`marketplace_fee` en 0 / ausente) en el lanzamiento: Flikker cobra su plan por fuera. Así el dinero es 100 % del comercio menos la comisión de Mercado Pago, y no dependemos de P4 para lanzar.
5. **OAuth con PKCE S256 + `state`**, `offline_access` para renovar sin intervención, y una app de Mercado Pago **distinta** de la que Flikker usa para sus suscripciones (`MERCADO_PAGO_*`), una por entorno.

---

## 3. C4.1 — Vinculación de cuentas (implementado)

### 3.1 Flujo

```
Panel (OWNER/ADMIN)                 API                                  Mercado Pago
POST /commerce/payments/mercadopago/connect
                               ── crea state (32 bytes, se guarda su SHA-256),
                                  code_verifier cifrado, 10 min, atado a
                                  usuario + negocio + entorno
                               ◄─ authorizationUrl (state + code_challenge S256)
navegador → auth.mercadopago.com/authorization ─────────────────────► el comercio autoriza
◄──────────── redirect_uri = <panel>/dashboard/commerce/pagos/mercadopago/callback?code&state
Panel (route handler, servidor, con la sesión de la persona):
POST /commerce/payments/mercadopago/callback {state, code | error}
                               ── consume el state (UPDATE … WHERE no usado,
                                  no vencido, mismo usuario/negocio/entorno)
                               ── POST /oauth/token (code + code_verifier) ─►
                               ── GET /users/me con el token recibido ─────►
                               ── user_id del token == user_id de la cuenta
                               ── producción: live_mode y token no TEST-
                               ── transacción + advisory lock por negocio:
                                  · otra cuenta activa en este negocio → ACCOUNT_DIFFERENT
                                  · cuenta activa en otro negocio → ACCOUNT_LINKED_ELSEWHERE
                                  · guarda tokens cifrados → CONNECTED / RECONNECTED
                               ── auditoría
◄── 303 → /dashboard/commerce/pagos/mercadopago/resultado?r=<código de resultado>
```

La vuelta del OAuth se resuelve **en el servidor del panel** (route handler): el `code` nunca llega a un documento renderizado, a JavaScript del navegador, al historial ni a un Referer. La pantalla de resultado solo recibe un código de una lista cerrada. (La primera versión lo resolvía en el navegador y el recorrido de Playwright mostró que el `code` quedaba embebido en el HTML inicial de la página; aunque ya estaba consumido y protegido por PKCE, se cambió.) Un administrador de Flikker suplantando un negocio no puede vincular cuentas.

### 3.2 Estados visibles

| Estado | Cómo se da |
|---|---|
| No conectado | No hay fila para el negocio y el entorno |
| Conectando | Hay un `state` vigente sin usar (y no hay cuenta conectada) |
| Conectado | `CONNECTED` y el access token no venció |
| Credenciales vencidas | `EXPIRED`, o `CONNECTED` con el token vencido (la renovación se reintenta) |
| Requiere reconexión | `REAUTH_REQUIRED`: refresh rechazado, autorización revocada, cuenta distinta al renovar, credencial ilegible. Se borran los tokens |
| Desconectado | `DISCONNECTED`: el comercio desconectó; tokens borrados |

### 3.3 Protecciones

- **CSRF / login CSRF**: el `state` es aleatorio, de un solo uso, vence en 10 min y está atado al **usuario** que inició, al **negocio** activo y al **entorno**. Un callback con el state de otro usuario u otro negocio se rechaza (403) sin consumirlo. Dos callbacks simultáneos: gana uno (UPDATE atómico).
- **PKCE S256**: el `code_verifier` (64 caracteres) se guarda cifrado y nunca sale del backend; un code interceptado no sirve sin él.
- **Sustitución de cuentas**: la cuenta vinculada es la que devuelve Mercado Pago (`/users/me` con el token recibido), no un dato del navegador; debe coincidir con el `user_id` del token. Un negocio con cuenta vinculada no la cambia por otra sin desconectar antes.
- **Una cuenta, un negocio**: índice único parcial `(environment, mp_user_id) WHERE status <> 'DISCONNECTED'`.
- **Permisos**: OWNER/ADMIN del negocio activo (`JwtGuard, TenantGuard, CheckinV2Guard, RolesGuard`); OPERATOR y VIEWER no ven ni operan.
- **Sin sesiones compartidas con tiendas**: el redirect se valida al arrancar: https, estático, mismo host que `WEB_BASE_URL`, ruta `/mercadopago/callback` y nunca un subdominio de tienda de `COMMERCE_STORE_DOMAIN`. Las tiendas (`<sub>.flikker.uy`) no participan del OAuth. La vuelta se procesa en el servidor y responde 303 con `Referrer-Policy: no-referrer` y `Cache-Control: no-store`.
- **Límites**: 5 intentos de vinculación por negocio cada 10 min; throttling HTTP.
- **Auditoría** (`AuditLog`, sin secretos): `connect_started`, `connected`, `reconnected`, `connect_denied`, `connect_failed` (con motivo), `callback_rejected`, `disconnected`, `credentials_refreshed`, `reauth_required`, `encryption_rotated`.

### 3.4 Renovación y revocación

- Barrido horario (BullMQ, `commerce-mp-credentials`) renueva lo que vence en menos de 30 días y marca `EXPIRED` lo vencido. Además, `credentialsFor()` renueva a demanda si falta menos de un día.
- **Varias instancias**: cada renovación toma un lease en la fila (`refresh_lease_until`, 60 s) con un UPDATE condicional; las demás reciben `IN_PROGRESS`. La escritura de los tokens nuevos es condicional a `credential_version`: si mientras tanto el comercio desconectó o reconectó, los tokens nuevos se descartan. Probado con 6 renovaciones simultáneas → 1 canje.
- Proveedor caído → `RETRY_LATER`, contador de fallas, sigue conectada (o `EXPIRED` si ya venció).
- `invalid_grant` / 401 / cuenta distinta / credencial ilegible → `REAUTH_REQUIRED`, tokens borrados.
- `markRevoked(mpUserId)`: lo usarán C4.2 (401 al usar el token) y C4.3 (aviso `mp-connect` de desvinculación).

### 3.5 Desconexión

Borra access token, refresh token y public key de Flikker, marca `DISCONNECTED`, invalida intentos abiertos y audita. Es idempotente. **No revoca del lado de Mercado Pago** (no hay endpoint documentado verificable): el panel le explica al comercio que quite el permiso desde su cuenta.

---

## 4. Protección de credenciales

| Requisito | Implementación |
|---|---|
| Solo backend | Tokens en `commerce_mp_connections`; ninguna respuesta HTTP incluye access token, refresh token ni public key. `credentialsFor()` es interno (sin endpoint) |
| Cifrado autenticado | AES-256-GCM, IV aleatorio, tag de 16 bytes, **AAD = `conn:<id>:<access|refresh>:<entorno>`**: un token copiado a otra fila, otro campo u otro entorno no descifra |
| Claves fuera del repo | `COMMERCE_MP_TOKEN_KEYS` / `COMMERCE_MP_TOKEN_KEY_ID` en el gestor de secretos. Se rechazan claves triviales. Los tests generan claves aleatorias en cada corrida |
| Rotación | Anillo de claves con id en cada sobre (`v1.<keyId>.…`). Agregar clave → activarla → `POST /platform/commerce/mercadopago/rotate-encryption` (admin de Flikker, auditado por negocio) → retirar la vieja. Lo que no se pueda descifrar pasa a `REAUTH_REQUIRED` |
| Test vs producción | Una instalación opera un entorno (`COMMERCE_MP_ENVIRONMENT`); cada fila guarda el suyo; las consultas filtran por entorno; la AAD incluye el entorno; producción exige `COMMERCE_MP_PRODUCTION_ENABLED=1`, `live_mode` y token no `TEST-`; el modo simulado no arranca con `NODE_ENV=production` |
| Sin secretos en logs | Los errores del cliente OAuth son códigos (`MP_OAUTH_INVALID_GRANT`…), nunca cuerpos ni tokens; la auditoría guarda solo ids. Test dedicado: ningún token emitido aparece en logs, auditoría ni respuestas |
| Fallos explícitos | `lastErrorCode` + estado (`EXPIRED`, `REAUTH_REQUIRED`) visibles en el panel |
| Sin tarjetas | Flikker no recibe ni guarda datos de tarjeta: el comprador paga en Checkout Pro (sitio de Mercado Pago) |

---

## 5. Modelo de datos (migración `20261221090000_commerce_mp_accounts`, aditiva)

- `commerce_mp_connections`: negocio, entorno, estado, `mp_user_id`, nickname, sitio, email enmascarado, `live_mode`, scopes, public key, tokens cifrados, `enc_key_id`, vencimiento, última renovación, lease, fallas, `credential_version`, capacidades (`ordersApi/preferencesApi/refunds: UNVERIFIED`), último error, conexión/desconexión (fecha y usuario). Único `(business_id, environment)`; único parcial de cuenta activa; CHECK: desconectada ⇒ sin tokens, conectada ⇒ con token, cuenta y clave.
- `commerce_mp_oauth_states`: hash del state, negocio, usuario, entorno, verifier cifrado, vencimiento, uso y resultado.
- `commerce_payments` (+ columnas opcionales para C4.2): `connection_id`, `environment`, `provider_checkout_id` (único por proveedor), `external_reference`, `idempotency_key` (único). CHECK: un pago `MERCADOPAGO` siempre tiene cuenta y entorno.

Aplicada solo en las bases locales `flikker_ci_c2` y `flikker_e2e_demo`.

---

## 6. Variables de entorno (API)

| Variable | Obligatoria | Descripción |
|---|---|---|
| `COMMERCE_MP_MODE` | sí | `off` (defecto) · `simulated` (solo desarrollo/tests; prohibido en producción) · `live` |
| `COMMERCE_MP_ENVIRONMENT` | no | `test` (defecto) · `production` |
| `COMMERCE_MP_PRODUCTION_ENABLED` | para producción | `1`. No se habilita en C4.1 |
| `COMMERCE_MP_CLIENT_ID` / `COMMERCE_MP_CLIENT_SECRET` | live | De la app de Mercado Pago **para comercios** del entorno (no las de suscripciones) |
| `COMMERCE_MP_REDIRECT_URI` | live | `https://<panel>/dashboard/commerce/pagos/mercadopago/callback`, registrado igual en la app. Mismo host que `WEB_BASE_URL` |
| `COMMERCE_MP_TOKEN_KEYS` | sí (simulated/live) | `id:<64 hex>[,id:<64 hex>]` (`openssl rand -hex 32`), distintas por entorno |
| `COMMERCE_MP_TOKEN_KEY_ID` | sí | Id de la clave activa |
| `COMMERCE_MP_OAUTH_TEST_TOKEN` | no | `1` pide credenciales sandbox (`test_token=true`); pendiente de validar (Orders no acepta `TEST-`) |
| `COMMERCE_PANEL_SUBDOMAINS` | no | Subdominios del dominio de tiendas que son del panel (defecto `app,panel,www`) |
| `COMMERCE_MP_WEBHOOK_SECRET` | C4.3 | Clave secreta de Webhooks de la app (todavía sin uso) |

Mal configurado, la API arranca igual y la sección muestra "No disponible" (motivo en el log: `DISABLED`, `TOKEN_KEYS_MISSING`, `REDIRECT_URI_INVALID`, `PRODUCTION_NOT_ENABLED`…). Plantilla en `apps/api/.env.example`.

---

## 7. Contrato de cobro para C4.2 (definido, sin implementación real)

`CheckoutGateway` (`create`, `get`, `cancel`, `refund`, `getRefund`) recibe una `MerchantAccount` (`connectionId`, `mpUserId`, `environment`, access token **solo en memoria**). Reglas puras ya probadas:

- `buildCheckoutRequest(order)`: monto y moneda **del pedido guardado**; `external_reference = order.id`; `X-Idempotency-Key = mp:<orderId>:<intento>`; vencimiento = el del pedido; rechaza pedidos que no estén en `PENDING_PAYMENT`, vencidos, de prueba o que no sean Mercado Pago. Si las líneas no suman el total (envío, descuentos) manda una línea con el total.
- `verifyCheckoutState(state, expected)`: antes de tocar un pedido verifica referencia, vendedor (`collector`/`user_id`), entorno (`live_mode`), moneda y monto. Cualquier diferencia → revisión, nunca "pagado".
- `toProviderPaymentState(state)`: traduce al estado que ya usa el conciliador de C3.5 (`OrderPaymentsService.applyProviderResult`). Solo `APPROVED` avanza; devoluciones y contracargos quedan `UNKNOWN` para el conciliador y van por el flujo de devoluciones.
- `mapOrdersApiStatus(status, detail)`: tabla oficial de estados de Orders.

La vuelta del navegador (`back_urls`) **nunca** marca un pago como aprobado: solo muestra "estamos confirmando tu pago" y dispara una consulta.

---

## 8. Webhooks (contrato para C4.3; sin receptor todavía)

Endpoint previsto: `POST /public/commerce/mercadopago/webhooks` (API, no tienda), sin sesión, con throttling. **No** reutilizar `POST /webhooks/mercado-pago`, que ya existe para las suscripciones de Flikker (otra app, otra clave).

1. Verificar firma con `verifyMpSignature` (ya implementado y probado): `x-signature` + `x-request-id` + `data.id` de la query, HMAC-SHA256 con `COMMERCE_MP_WEBHOOK_SECRET`, comparación en tiempo constante, ventana de 5 min sobre `ts`. Firma inválida → 401 y nada más.
2. Registrar en `commerce_payment_events` (único por `provider_event_id` = id del aviso): duplicados no hacen nada.
3. Responder 200 enseguida (límite de 22 s); el procesamiento sigue en el worker.
4. Identificar la cuenta: `user_id` del aviso → `commerce_mp_connections` (entorno según `live_mode`). Sin cuenta conectada → se registra y se descarta.
5. **Consultar el recurso real** (`GET /v1/orders/{id}` con el token del comercio) y verificar con `verifyCheckoutState`.
6. Aplicar con el conciliador de C3.5: idempotente, nunca reabre un pedido vencido o cancelado (pago tardío → devolución pendiente + alerta), respuestas ambiguas → revisión.
7. Desorden: el estado lo da la consulta al proveedor, no el aviso; un aviso viejo que llega tarde consulta y aplica el estado actual.
8. `mp-connect` (desvinculación) → `markRevoked(user_id, 'APP_UNLINKED')`.

---

## 9. Devoluciones (diseño para C4.4)

Hoy (C3) un pedido cobrado y cerrado sin entregar queda en `REFUND_PENDING` y el comercio devuelve por fuera. Con Mercado Pago:

| Caso | Comportamiento |
|---|---|
| Total | `POST /v1/orders/{id}/refund` sin body; idempotencia `mp-refund:<paymentId>:<n>`; `REFUND_PENDING → REFUND_PROCESSING` |
| Parcial | Monto + id de transacción; suma de parciales ≤ cobrado; queda registrado cada parcial |
| Procesándose | Se consulta (`getRefund` / estado de la order) con espera creciente, igual que la conciliación |
| Confirmación | **Solo** con `refunded` (total) o el parcial confirmado por el proveedor se marca `REFUNDED` / parcialmente devuelto |
| Saldo insuficiente | Error explícito `INSUFFICIENT_BALANCE`: alerta al comercio ("cargá saldo y reintentá"), sigue `REFUND_PENDING` |
| Fallo del proveedor | `RETRY_LATER` con espera creciente; tras N intentos → "Pedidos con problemas" |
| Reintento | Mismo pedido de devolución con la misma clave de idempotencia: no duplica |
| Fuera de plazo (180 días) | `NOT_REFUNDABLE`: alerta, devolución por fuera |
| Contracargo | Aviso/consulta de contracargo → alerta al comercio + "Pedidos con problemas"; el pedido no cambia solo |

La devolución la inicia siempre una persona autorizada del comercio (o la regla de C3 ya definida), queda auditada y nunca se ejecuta en esta fase.

---

## 10. Limitaciones y pruebas que requieren una app de Mercado Pago de prueba

Nada de lo siguiente se puede validar sin una aplicación de Mercado Pago y cuentas de prueba. **No están validadas.**

| # | Prueba | Cómo |
|---|---|---|
| P0 | Tipo de app y habilitación | Crear la app "Flikker Commerce – pruebas" (Checkout Pro, Orders), registrar el redirect, activar PKCE, confirmar con Mercado Pago si hay requisitos para operar con terceros por OAuth |
| P1 | OAuth real | Vendedor de prueba de Uruguay autoriza → canje con PKCE → `/users/me` → `scope` incluye `offline_access` → renovación → refresh viejo rechazado |
| P2 | Credenciales de prueba | Confirmar si con cuentas de prueba se usa `test_token=false` (tokens `APP_USR`) y qué `live_mode` devuelve |
| P3 | Orders con token OAuth | `POST /v1/orders` con el token del vendedor de prueba, comprador de prueba paga → `GET /v1/orders/{id}` → el cobro está en la cuenta del vendedor (`user_id`) y no en la de la app |
| P4 | `marketplace_fee` en Orders | Solo si algún día Flikker cobra comisión por transacción |
| P5 | Webhooks de vendedores vinculados | ¿Llegan los avisos `order` de órdenes creadas con tokens OAuth a la URL de la app? ¿Con qué `user_id`? ¿Llega `mp-connect` al desvincular? |
| P6 | Firma | Unidad de `ts`, minúsculas de `data.id` de una order, `x-request-id` |
| P7 | Reembolso total/parcial y cancelación | Con dinero de prueba; saldo insuficiente; estados intermedios |
| P8 | Revocación | Quitar el permiso desde la cuenta del vendedor de prueba → 401 al usar el token / `invalid_grant` al renovar |
| P9 | Alternativa Preferences | Si P3 falla: el mismo recorrido con `/checkout/preferences` + `/v1/payments` |

---

## 11. Plan C4.2–C4.5

> **Aplazado (2026-11-22).** Se retoma después de C5–C8. Ver el roadmap en [commerce-launch-readiness.md](commerce-launch-readiness.md) §0. C4.0 y C4.1 quedan como están.

**C4.2 — Cobro con Mercado Pago (sandbox).** Prerrequisito: P0–P3 OK (o decisión explícita por Preferences tras P9).
- `OrdersApiCheckoutGateway` (y, solo si se decide, `PreferencesApiCheckoutGateway`) detrás de `CHECKOUT_GATEWAY`.
- Al confirmar un pedido con Mercado Pago: `PENDING_PAYMENT` + `CommercePayment` con `connectionId`, `environment`, `idempotencyKey`; crear la order; guardar `providerCheckoutId`; redirigir a `checkout_url`.
- Página de vuelta "confirmando tu pago" (nunca "aprobado" por el redirect); consulta inmediata + conciliación existente.
- Cancelar la order si el pedido vence o se cancela antes del pago.
- 401 al usar el token → `markRevoked`; cuenta no conectada → el checkout no ofrece Mercado Pago.
- Todo detrás de un flag por tienda (`mercadoPagoCheckout`), apagado por defecto.

**C4.3 — Webhooks.** Receptor según §8, worker de procesamiento, `mp-connect`, métricas y "Pedidos con problemas" para avisos inválidos o sin cuenta.

**C4.4 — Devoluciones y contracargos.** Según §9: estados `REFUND_PROCESSING`/parcial, acciones en el panel con confirmación, conciliación de devoluciones, alertas por saldo insuficiente, contracargos en el panel de problemas.

**C4.5 — Validación y salida.** Recorrido completo en sandbox (P1–P8) con Playwright, revisión de seguridad, app de producción (rubro, sitio, términos, SSL), claves de cifrado productivas, `COMMERCE_MP_PRODUCTION_ENABLED=1` solo con autorización, migraciones con backup, piloto con un comercio y monto bajo, monitoreo (renovaciones fallidas, avisos inválidos, pagos sin conciliar). Recién ahí se habilita el método de pago público.

---

## 12. Referencias oficiales

- Checkout Pro — overview (Preferences y Orders): https://www.mercadopago.com.uy/developers/es/docs/checkout-pro/overview
- Checkout Pro vía Orders — overview: https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/overview
- Crear y configurar una order: https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/create-order
- Referencia API — crear order: https://www.mercadopago.com.ar/developers/es/reference/online-payments/checkout-pro/create-order/post
- Estados de la order: https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/payment-management/status/order-status
- Reembolsos y cancelaciones (Orders): https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/refunds-cancellations
- Notificaciones (Orders): https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/notifications
- Webhooks: https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-orders/resources/notifications/webhooks
- Credenciales (Orders): https://www.mercadopago.com.uy/developers/en/docs/checkout-pro-orders/resources/credentials
- Salir a producción (Orders): https://www.mercadopago.com.uy/developers/en/docs/checkout-pro-orders/go-to-production
- Marketplace (Preferences): https://www.mercadopago.com.uy/developers/es/docs/checkout-pro-preferences/how-tos/integrate-marketplace
- OAuth — obtener Access Token: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/security/oauth/creation
- OAuth — renovar: https://www.mercadopago.com.ar/developers/es/docs/checkout-pro/additional-content/security/oauth/renewal
- OAuth — gestionar tokens: https://www.mercadopago.com.ar/developers/es/docs/security/oauth/management
