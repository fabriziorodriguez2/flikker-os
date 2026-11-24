# Flikker Commerce — preparación para el lanzamiento

Estado al cierre de C3.5 (2026-11-17), rama local `commerce/c1` (sin push ni merge). Diseño técnico: [commerce-c3-design.md](commerce-c3-design.md), §15 para C3.5.

## 0. Roadmap (actualizado 2026-11-23)

**Mercado Pago queda aplazado hasta terminar las demás funcionalidades.**
- Se conservan C4.0 (contrato de cobro y firma de avisos) y C4.1 (vinculación de cuentas con proveedor simulado). Están hechos y sin cambios.
- No se avanza con la integración financiera real hasta retomar C4.2–C4.5.

| Orden | Fase | Estado |
|---|---|---|
| 1 | **C5** — Commerce + Mi Flikker + fidelización | C5.1 (sellos), C5.2 (login de comprador por OTP, simulado), C5.3 ("Continuar con Mi Flikker"), C5.4 (reclamo de compras de invitado, OTP simulado) y C5.5 (Mis compras) hechos. Siguiente: C5.6. [commerce-c5-loyalty.md](commerce-c5-loyalty.md) |
| 2 | **C6** — Descuentos, promociones y canjes de recompensas en compras online | Pendiente |
| 3 | **C7** — Analytics y métricas comerciales | Pendiente |
| 4 | **C8** — Commerce + Intelligence y Autopilot | Pendiente |
| 5 | **C4.2–C4.5** — Mercado Pago (cobro, avisos, devoluciones, validación real) | Aplazado. Plan en [commerce-c4-mercadopago.md](commerce-c4-mercadopago.md) §11; requiere app de prueba (P0–P9) |
| 6 | Preparación para el lanzamiento | Este documento |

Hasta retomar C4.2, el único medio de pago es el efectivo, y Mercado Pago sigue "Próximamente" en el checkout.

---

**Criterio:** algo probado solo con simuladores (pagos, email, storage local) **no** está listo para vender. Está listo para probarse con el proveedor real en un entorno de desarrollo.

---

## 1. Implementado y probado localmente

Probado contra Postgres real (Docker), con proveedor de pagos simulado, mailer simulado y storage local. Sin servicios externos.

| Área | Qué está | Evidencia |
|---|---|---|
| **Tienda y catálogo (C1–C2)** | Configuración, zonas por barrio, catálogo, variantes y modificadores, fotos, temas, vista previa | Suites `commerce/*` |
| **Carrito y checkout (C3.1–C3.2)** | Cotización en el servidor, cambios de precio, horarios, cobertura, mínimos y capacidad | `checkout.*.spec` |
| **Motor de pedidos (C3.3)** | Colocación transaccional e idempotente, stock condicional, estados, efectivo (D1), vencimientos (D3), pausa, panel Pedidos | `orders.integration.spec` |
| **Avisos y seguimiento (C3.4)** | Outbox con arrendamiento, SSE, alertas, seguimiento privado, solicitudes y arrepentimiento | `notifications.integration.spec` |
| **Delivery** | En preparación → **Listo para salir** → En camino → Entregado; CHECK de coherencia en la base | `resilience.integration.spec` |
| **Seguimiento sin publicar** | Funciona con la tienda despublicada o pausada; **solo lectura** con el negocio suspendido | Ídem + web |
| **Falla segura del seguimiento** | Sin `COMMERCE_TRACKING_SECRET` la API arranca, los pedidos se crean sin enlace y el seguimiento responde 503 | Ídem |
| **Rotación de la clave** | Rehash auditado desde admin | Ídem |
| **Compradores sin email** | Comprobante con enlace (copiar, descargar, imprimir); recuperación asistida por el comercio | Web |
| **Orden de avisos** | Orden por pedido; avisos de avance obsoletos se omiten; idempotencia | Ídem |
| **Conciliación (simulada)** | Duplicados, avisos tardíos, pagado después de vencer, proveedor caído y reinicio, rechazado, ambiguo, devolución | Ídem |
| **Integridad** | Última unidad (producto y variante) concurrente; reintentos con la misma clave; falla a mitad de transacción sin restos; aceptado nunca vence; demo nunca toca stock; efectivo entregado y cobrado | `orders.*` + `resilience.*` |
| **Fidelización (C5.1)** | Compras completadas y cobradas suman 1 sello en Flikker Pass (configurable, con mínimo). Un solo sello por día con visita; reversión por devolución total o parcial; incidencia si el premio ya se desbloqueó. Consumidor **real** sobre el outbox, probado con clientes y pedidos de prueba en base local. Sin login en tiendas todavía (C5.2): solo suman pedidos ya vinculados | `commerce-loyalty.*`, suites de fidelización |
| **Pedidos con problemas (admin)** | Detección, invariantes, salud del motor, reparaciones confirmadas, auditadas e idempotentes | `resilience.*` + `/platform/commerce` |
| **Seguridad** | Aislamiento entre comercios, sin enumeración, tokens fuera de logs, el comprador no cambia estados del comercio, simuladores bloqueados en producción | `resilience.*`, `orders.*` |
| **Rendimiento local** | p95 de colocación 36 ms; 20 concurrentes en 472 ms con 10 conexiones; consultas calientes indexadas | Test "rendimiento local" |
| **Mantenimiento** | Poda horaria de tablas operativas | `resilience.*` |

---

## 2. Pendiente de verificar en desarrollo con proveedores reales

Cada ítem necesita **credenciales de desarrollo o sandbox** (nunca las de producción) y tu autorización.

| Ítem | Qué verificar | Hoy |
|---|---|---|
| **Supabase Storage (proyecto de desarrollo)** | Subida firmada, procesamiento, buckets público y privado, purga, caché pública | Probado con storage **local**; la integración Supabase tiene tests unitarios, no e2e real |
| **Buckets** | `COMMERCE_STORAGE_PUBLIC_BUCKET` y `_PRIVATE_BUCKET` creados con las políticas correctas (lectura pública solo en el público) y `SUPABASE_STORAGE_ENVIRONMENT` separado por entorno | No creados en ningún entorno real |
| **Email (Resend, cuenta de prueba)** | Envío real a casillas propias, `Idempotency-Key`, rebotes, dominio remitente (SPF/DKIM) | Solo mailer simulado |
| **Mercado Pago (sandbox, C4)** | OAuth del comercio, order/preferencia, webhook firmado, consulta del pago, devoluciones | **C4.1**: vinculación OAuth + PKCE de cada comercio implementada y probada con proveedor OAuth **simulado**; contratos de cobro y firma de webhooks definidos. Sin app de Mercado Pago de prueba: nada validado contra Mercado Pago (ver `docs/commerce-c4-mercadopago.md` §10) |
| **Conciliación con MP sandbox** | Los 9 casos de §15.6 contra el sandbox, incluidos avisos repetidos y fuera de orden reales | Solo simulado |
| **Geocodificación (Geoapify)** | Límites diarios y fallback | Clave de desarrollo, uso bajo |
| **Dominio wildcard en staging** | `*.staging…` → web; cookies y CSP por subdominio; `STOREFRONT_PROXY_KEY` | Solo `localhost` |
| **Recorrido piloto e2e** | Un comercio real en staging: publicar, pedir desde un celular, aceptar, entregar, cobrar en efectivo, seguimiento, solicitud, comprobante | Hecho solo en local con Playwright |

---

## 3. Pendiente de autorización de producción

Nada de esto se hizo. Cada paso necesita tu OK explícito.

| Ítem | Detalle |
|---|---|
| **Migraciones** | 19 migraciones de Commerce, en orden: `20261119090000_commerce_c1_store_setup` → `20261223100000_commerce_buyer_sessions` (ver §5). Todas aditivas salvo los CHECK de `20261220090100`, que fallan si ya hubiera filas incoherentes (en producción no hay pedidos). Se aplican con `prisma migrate deploy` contra una **copia** primero. |
| **Rollback** | Las migraciones no tienen `down` automático. Plan: (1) backup/PITR inmediatamente antes; (2) Commerce queda apagado por negocio (`CommerceStore.status`), así que las tablas nuevas sin uso no afectan al resto; (3) si hay que revertir, restaurar o bajar tablas `commerce_*` con un script revisado. Los CHECK se pueden quitar con `ALTER TABLE … DROP CONSTRAINT`. |
| **Variables de entorno (API)** | Obligatorias para vender: `COMMERCE_TRACKING_SECRET` (32+), `COMMERCE_STORE_DOMAIN`, `COMMERCE_TRACKING_BASE_URL`, `COMMERCE_STORAGE_PROVIDER=supabase` + `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / buckets / `SUPABASE_STORAGE_ENVIRONMENT`, `STOREFRONT_PROXY_KEY`, `GEOAPIFY_API_KEY`. Para emails reales, `COMMERCE_EMAIL_PROVIDER=resend` (con su clave). **Nunca** `COMMERCE_PAYMENTS_SIMULATED` (la API no arranca si está en producción). |
| **Variables de entorno (web)** | `API_URL`, `STOREFRONT_PROXY_KEY` (la misma), `NEXT_PUBLIC_MAP_STYLE_URL` |
| **DNS wildcard** | `*.flikker.app` (o el dominio elegido) → web, en Cloudflare |
| **Railway / TLS** | Dominio wildcard en el servicio web, certificado wildcard (Cloudflare proxy o Railway); verificar HSTS y que la API no quede expuesta por subdominio |
| **Seguridad de endpoints** | Revisar en producción: guard del carrito público (404 si Commerce no está habilitado), límites de `Throttle`, CORS, `/platform/*` solo admins |
| **Workers** | `COMMERCE_WORKER` encendido en **una** réplica como mínimo (el claim por base permite varias). Confirmar que Railway no corra réplicas con `NODE_ENV=test` |
| **Monitoreo** | Alertas sobre `/platform/commerce/ops` (atraso del outbox, `DEAD`, avisos agotados) y sobre invariantes no vacías |
| **Backups** | PITR de Supabase activo y probado (restaurar a un proyecto aparte), retención acordada |

---

## 4. Bloqueantes del lanzamiento

Sin esto **no** se activan compras públicas.

| # | Bloqueante | Por qué |
|---|---|---|
| B1 | **Mercado Pago real (C4)** en la cuenta de cada comercio, probado en sandbox | Hoy solo hay efectivo; el pago online está simulado |
| B2 | **Validación legal**: arrepentimiento por rubro y sus excepciones, plazos de conservación (D5), textos de consentimiento y términos, resoluciones Mercosur 17/26 y 31/26 (datos del proveedor, resumen previo, reclamos en línea), política de devoluciones | Obligaciones del consumidor; los textos son borradores técnicos |
| B3 | **Migraciones en producción** con backup y plan de rollback (§3) | Sin tablas no hay Commerce |
| B4 | **`COMMERCE_TRACKING_SECRET`** configurado | Sin clave, los compradores no tienen seguimiento ni avisos |
| B5 | **Storage real** (Supabase) con buckets y políticas | El storage local no sirve en producción |
| B6 | **Emails reales** verificados (dominio, SPF/DKIM, idempotencia) | Los compradores dependen del email para el enlace |
| B7 | **DNS wildcard + TLS** | Las tiendas viven en subdominios |
| B8 | **Piloto e2e en staging** con un comercio real | Ningún recorrido real todavía |
| B9 | **Monitoreo y alertas** del motor y procedimiento de guardia (§15.7 del diseño) | Un outbox trabado no avisa solo |
| B10 | **Política de devoluciones operativa**: cómo devuelve el comercio el dinero de un pago online (manual en MP o por API en C4) y quién lo controla | Hoy la devolución se registra a mano |
| B11 | **Configuración de C5.3**: `MI_FLIKKER_ORIGIN` (web, https del host central) y `COMMERCE_STORE_DOMAIN` (API). Sin `MI_FLIKKER_ORIGIN`, "Continuar con Mi Flikker" no aparece | La vuelta y el host central se derivan de la configuración del servidor |

### Mejoras posteriores (no bloquean)

- Índice `(store_id, status, placed_at)` cuando una tienda tenga miles de pedidos.
- SSE con LISTEN/NOTIFY o Redis en lugar de una consulta cada 2 s por panel abierto.
- OTP por SMS/WhatsApp para recuperar el enlace sin email (hoy es asistido).
- Integración de fidelización real (Flikker Pass) sobre el contrato de §15.8.
- Push al comprador (preparado en C3.4, sin enviar).
- Pedidos programados (D2).

---

## 5. Migraciones pendientes (en orden)

| Migración | Tipo |
|---|---|
| `20261119090000_commerce_c1_store_setup` | Aditiva |
| `20261120090000_commerce_neighborhood_zones` | Aditiva |
| `20261121090000_commerce_delivery_city` | Aditiva |
| `20261122090000_commerce_location_confirmation` | Aditiva |
| `20261123090000_commerce_media` | Aditiva |
| `20261124090000_commerce_catalog` | Aditiva |
| `20261201090000_commerce_variants_modifiers` | Aditiva |
| `20261210090000_commerce_design_themes` | Aditiva |
| `20261216090000_commerce_media_public_sync` | Aditiva |
| `20261217090000_commerce_checkout` | Aditiva (incluye `ConsentSource.COMMERCE_CHECKOUT`) |
| `20261218090000_commerce_orders` | Aditiva |
| `20261219090000_commerce_notifications` | Aditiva |
| `20261219100000_commerce_test_order_numbering` | Datos (numeración de pedidos de prueba) |
| `20261220090000_commerce_resilience` | Aditiva + completa `event_seq` |
| `20261220090100_commerce_status_consistency` | CHECK (estado/modalidad, completado/pagado) |
| `20261221090000_commerce_mp_accounts` | Aditiva: cuentas de Mercado Pago (tokens cifrados), states OAuth, referencias de cobro opcionales en `commerce_payments`; índice único parcial y CHECKs |
| `20261222090000_commerce_loyalty` | Aditiva: `commerce_loyalty_credits` (estado por pedido) y `commerce_loyalty_entries` (movimientos, append-only con trigger), configuración de sellos en `commerce_stores`, `refunded_amount` en `commerce_orders`; CHECKs e índice parcial |
| `20261223090000_commerce_loyalty_integrity` | Aditiva: `loyalty_snapshot` y `buyer_linked_at` en `commerce_orders`, `unlock_evaluated_at` en créditos; índice de desbloqueos pendientes; CHECK `0 ≤ refunded_amount ≤ total` |
| `20261223100000_commerce_buyer_sessions` | Aditiva: `commerce_buyer_sessions` (sesión de comprador por tienda, solo hash del token), `store_id` en `flikker_account_verifications`; CHECK de forma |
| `20261224090000_commerce_buyer_auth_codes` | Aditiva: `commerce_buyer_auth_codes` (código de autorización de "Continuar con Mi Flikker": solo hash, `code_challenge` PKCE, un uso); CHECK de forma y vida máxima de 60 s |
| `20261225090000_commerce_order_claims` | Aditiva: `ordered_for` y `purchaser_phone_e164` en `commerce_orders` (CHECK + trigger de inmutabilidad), `order_id` en `flikker_account_verifications` (CHECK de ámbito), `commerce_order_claims` (comprobante único e inmutable) |
| `20261226090000_commerce_orders_account_index` | Índice de `commerce_orders` por cuenta (Mis compras) |

Aplicadas solo en las bases locales `flikker_ci_c2` y `flikker_e2e_demo`.

---

## 6. Checklist de lanzamiento (orden sugerido)

1. [ ] Validación legal (B2) en paralelo con todo lo demás.
2. [ ] Staging: proyecto Supabase de desarrollo, buckets, migraciones, variables (incl. `COMMERCE_TRACKING_SECRET` propio de staging).
3. [ ] Staging: DNS wildcard y TLS de staging.
4. [ ] Staging: Resend con dominio de prueba; emails a casillas propias.
5. [ ] C4: Mercado Pago sandbox (OAuth del comercio — C4.1 hecho con simulado —, cobro, webhook firmado, conciliación, devoluciones). Variables `COMMERCE_MP_*` y claves de cifrado por entorno (ver `docs/commerce-c4-mercadopago.md` §6).
6. [ ] Staging: recorrido piloto completo, desktop y celular, con efectivo y con MP sandbox.
7. [ ] Monitoreo y alertas; procedimiento de guardia escrito.
8. [ ] Producción (con tu OK): backup y migraciones, variables, DNS y TLS, workers.
9. [ ] Producción: un comercio piloto, primero solo efectivo; MP real cuando C4 esté verificado.
10. [ ] Revisión a la semana: `/platform/commerce` sin problemas abiertos, invariantes OK.
