# Flikker Commerce — C3: carrito, checkout y pedidos (diseño técnico)

Estado: **diseño aprobado el 2026-11-16 con las decisiones D1–D6 (§14). C3.1 (carrito), C3.2 (checkout), C3.3 (motor de pedidos y Commerce → Pedidos) y C3.4 (avisos, tiempo real, seguimiento y solicitudes del comprador) implementados. Los pedidos solo se crean desde la vista previa privada, como pedidos de prueba aislados; la tienda pública sigue sin vender (`PUBLIC_CART_ENABLED` apagado), no se cobra nada y ningún email sale de verdad. C3.5 sin implementar.** Rama local `commerce/c1`, sin push ni deploy. Antes de este documento se cerraron dos pendientes de C2 (ver §0).

Principios que guían todo el diseño:

1. **El servidor decide.** El navegador solo dice qué se quiere comprar. Precios, envío, disponibilidad, horarios y cobertura los calcula siempre el backend, y lo hace de nuevo al confirmar.
2. **Un pedido es un documento histórico.** Guarda una copia (snapshot) de lo que se vendió. Si mañana el dueño cambia un precio o borra una opción, el pedido no cambia.
3. **Estado del pedido y estado del pago son dos cosas.** Preparar y entregar es operación; cobrar y devolver es dinero. Ninguna acción operativa toca el dinero sin decirlo.
4. **Repetir no duplica.** Reintentos, doble clic, webhooks repetidos y jobs que corren dos veces nunca crean otro pedido, otra reserva, otra notificación ni otra recompensa.
5. **Nada queda colgado.** Toda reserva y todo pedido pendiente tiene vencimiento, y un proceso periódico lo libera aunque falle todo lo demás.

---

## 0. Pendientes de C2 resueltos antes de C3

### Las 2 fotos que no se publicaron (de 12)

**Causa:** las dos son de "Hamburguesa clásica", un producto **archivado** en la base demo. La regla de publicación las rechazó a propósito: era lo correcto, no una falla.

Revisarlo mostró tres huecos reales, ya corregidos (commit `1a703c3`):

| Problema | Riesgo | Corrección |
|---|---|---|
| Publicar copia las 4 versiones de una foto, una por una. Si el almacenamiento fallaba en la 3.ª, quedaban 2 archivos públicos sin registro. | Archivos expuestos para siempre: la limpieza no los veía. | Antes de copiar se guarda una marca `public_sync_pending_at`. Si algo falla se deshace lo copiado; si tampoco se puede, la reconciliación horaria lo borra. `publishedAt`, lo que usa la tienda, recién se escribe con las 4 copiadas. |
| Pausar o archivar un producto, u ocultar su categoría, no retiraba sus fotos del bucket público. | La foto de un producto que ya no se vende seguía accesible por su URL. | El catálogo retira en el acto las fotos que dejaron de poder ser públicas, y el job horario lo repite para todos los negocios. Nunca publica nada por su cuenta. |
| La regla de fotos de producto no miraba la categoría. | Diferente de la tienda pública. | Usa `publicProductWhere`, la misma regla que la tienda. |

Además, despublicar primero deja de referenciar la foto y después borra los archivos. Si el proveedor falla, la tienda igual deja de mostrarla.

Migración aditiva `20261216090000_commerce_media_public_sync`, aplicada solo en las bases locales.

### Aviso de cambios sin guardar al navegar dentro del panel

Commit `26231ed`. El hook `useUnsavedChangesGuard` intercepta los clics en enlaces internos (menú lateral, pestañas, enlaces de la página) y pregunta "¿Salir sin guardar?". También mantiene el aviso del navegador al cerrar o recargar la pestaña. Lo usan Diseño y el editor de producto.

Lo verifiqué con Playwright:
- sin cambios, navega directo;
- con cambios, frena tanto el submenú como el menú lateral;
- Cancelar conserva el cambio;
- "Salir sin guardar" navega.

**Límite conocido:** el botón Atrás del navegador no muestra el aviso, porque Next no ofrece cómo bloquear esa navegación sin trucos frágiles sobre el historial.

---

## 1. Qué se reutiliza (inventario del código actual)

| Necesidad de C3 | Ya existe | Dónde |
|---|---|---|
| Precio de un producto con variante y adicionales | `quoteSelection()` valida la selección, calcula el total exacto (Decimal, sin floats) y devuelve `LineSnapshot` | `commerce/catalog/pricing.ts` |
| Productos vendibles | `publicProductWhere`, `isAvailableNow`, `availabilityOf` | `catalog/catalog-rules.ts`, `pricing.ts` |
| Cobertura de delivery por barrio | `checkCoverage(point, orderAmount)` y `resolveAddressCoverage()`, que nunca adivinan: piden confirmar el pin si la dirección es aproximada | `commerce-setup.service.ts` |
| Costo de envío, mínimo por zona y envío gratis | `deliveryQuote(zone, amount)` | ídem |
| Abierto ahora, fechas cerradas, zona horaria | `openNow()`, `orderHours`, `pickupHours`, `deliveryHours`, `closedDates` | `storefront-views.ts`, `CommerceStore` |
| Parámetros operativos | `prepTimeMinutes`, `minOrderAmount`, `maxConcurrentOrders`, `cancellationPolicy`, `scheduledOrdersEnabled`, `paymentIntent` (cargados en C1, sin uso todavía) | `CommerceStore` |
| Tienda pública y API pública | `StorefrontModule`, `StorefrontThrottlerGuard`, resolución por subdominio | `commerce/storefront` |
| Permisos del panel | `JwtGuard`, `TenantGuard`, `CheckinV2Guard`, `RolesGuard`; roles `OWNER`, `ADMIN`, `OPERATOR`, `VIEWER` | `auth`, `memberships` |
| Cliente del negocio e identidad global | `Customer` (por negocio), `FlikkerAccount` (global, verificado por OTP), sesión de Mi Flikker | `flikker-account` |
| Consentimientos | `CustomerConsentEvent` (registro de solo agregar, con versión del texto) | `policy/consent.service.ts` |
| Mensajería sin duplicados | `MessagingService.send({ idempotencyKey })` y `MessageDeliveryAttempt` | `jobs/messaging` |
| Email transaccional | `EmailService` (Resend) y el sistema de diseño de emails | `jobs/email*.ts` |
| "Procesar una sola vez" | `DomainEventClaimService.claimOnce(type, id)`, con índice único | `domain-events` |
| Jobs periódicos | BullMQ con repeat (ej. `MediaCleanupScheduler`); sin Redis no se programan | `jobs/` |
| Webhooks de Mercado Pago | Verificación de firma `x-signature` (hoy, para suscripciones) | `webhooks/mercado-pago-webhook-security.ts` |
| Auditoría | `AuditService.log()` | `common/services` |

**Lo que no existe y hay que crear:**
- carrito;
- pedidos;
- reservas de stock;
- pagos de compras (los de Mercado Pago de hoy son de la suscripción a Flikker);
- notificaciones del pedido;
- tiempo real en el panel.

---

## 2. Arquitectura propuesta

```mermaid
flowchart LR
  subgraph Web["apps/web"]
    SF["Tienda {sub}.flikker.uy<br/>carrito (localStorage) · checkout · seguimiento"]
    PN["Panel → Commerce → Pedidos"]
  end
  subgraph API["apps/api · NestJS"]
    PUB["StorefrontModule (público)<br/>cart/quote · checkout/preview · checkout/place · track"]
    ORD["CommerceOrdersModule<br/>OrderService · OrderStateMachine · StockReservations"]
    PAY["CommercePaymentsModule<br/>PaymentProvider: Simulated (C3) · MercadoPago (C4)"]
    NOT["CommerceOrderNotifier<br/>outbox → panel (SSE) · email · WhatsApp opcional · push"]
    REC["Reconciliación (cada minuto)<br/>vencimientos · pagos · invariantes"]
    CAT["Catálogo y precios (C2)<br/>quoteSelection · cobertura · horarios"]
  end
  DB[("PostgreSQL")]
  SF --> PUB --> ORD
  PN --> ORD
  ORD --> CAT
  ORD --> PAY
  ORD --> NOT
  REC --> ORD
  REC --> PAY
  ORD --> DB
```

- **`CommerceOrdersModule`** (nuevo, dentro de `commerce/orders`):
  - Servicios: `OrderPlacementService` (crea pedidos), `OrderTransitionService` (cambios de estado), `StockReservationService` y `OrderQueryService` (panel y seguimiento).
  - `order-state-machine.ts` es una tabla pura de transiciones, sin acceso a la base, que se prueba sola.
- **`CommercePaymentsModule`**: la interfaz `PaymentProvider`; en C3, solo el proveedor simulado.
- **Rutas públicas** dentro de `StorefrontModule`, con el mismo limitador por IP y la misma resolución por subdominio de C2.4.
- **Rutas del panel** en `commerce/orders`:
  - operación: `JwtGuard + TenantGuard + CheckinV2Guard + RolesGuard`;
  - acciones sensibles: limitadas por rol (ver §4.4).
- **El carrito no existe en la base** (ver §3.1).

---

## 3. Flujo de compra

### 3.1 Carrito (C3.1)

**Dónde vive:** en el navegador (`localStorage`), con una clave por tienda **y por modo**: `flk-cart:v1:{modo}:{id de la tienda}`. La API entrega ese alcance (`ordering.cartScope`); así el carrito de la vista previa del dueño nunca se mezcla con el de la tienda pública, y dos tiendas nunca comparten carrito aunque cambien de subdominio. Si el almacenamiento no está disponible (navegación privada estricta), el carrito funciona en memoria y lo avisa.

**Por qué no en la base:**
- un carrito abandonado no cuesta nada ni ensucia datos;
- no hay escrituras anónimas que se puedan abusar;
- no reserva stock: reservar al agregar al carrito es la causa clásica de reservas eternas.

**Qué guarda cada línea:** `{ key, productId, slug, variantId, optionIds[], quantity, seen: { name, unitPrice, currency }, addedAt }`. **Ningún dato personal**: ni nombre, ni teléfono, ni dirección.
- `key` sale de producto + variante + adicionales ordenados. Agregar la misma combinación suma cantidad, no crea otra línea; editar una línea hasta igualar otra las une.
- `seenUnitPrice` y `seenName` **solo** sirven para avisar "el precio cambió"; nunca se usan para cobrar.

**Validación:** `POST /public/stores/{sub}/cart/quote` (y su gemela de la vista previa, `POST /commerce/storefront/preview/cart/quote`) recibe las líneas y responde por cada una:
- estado: `OK`, `INVALID` (selección incompleta o inválida), `UNAVAILABLE` (agotado) o `REMOVED` (el producto ya no se vende o no es de esta tienda);
- el resultado de `quoteSelection()`: errores con código, precio unitario y total de la línea, con nombre, variante y adicionales **actuales**;
- la foto principal;
- el subtotal (solo de líneas `OK`, en Decimal), la cantidad total y si el carrito entero es válido.

Además controla el stock **sumando todas las líneas** del mismo producto o variante (dos líneas con adicionales distintos usan el mismo stock), sin revelar cuántas unidades quedan.

No escribe nada. Se llama al abrir la tienda, al abrir el carrito y en cada cambio, con un debounce de 300 ms.

**Lo que ve el comprador:**
- precio unitario, adicionales elegidos, cantidad (−/+), subtotal por línea y total;
- **cambios detectados**:
  - "El precio de *Latte* cambió de $ 150 a $ 170": si **subió**, hay que confirmarlo ("Aceptar precios nuevos") antes de seguir; si bajó, solo se informa;
  - "*Medialuna* se agotó. Quitala para seguir";
  - "La opción *Leche de almendras* ya no está disponible. Elegí otra" (lleva al detalle del producto con la selección precargada);
  - "Este producto ya no se vende" (si fue archivado o pausado).
- Una línea con error bloquea el checkout hasta que se corrige o se quita.
- Si la red falla, se conserva el carrito y el último total calculado se marca "sin actualizar", con "Reintentar"; no se puede seguir hasta tener un total confirmado por el servidor.

**Límites:** hasta 30 líneas, cantidad 1–99 por línea (como ya valida `quoteSelection`) y 200 unidades en total.

**Recargar** conserva el carrito. Se descarta solo:
- si la tienda deja de existir;
- si pasaron 14 días sin tocarlo;
- después de un pedido confirmado.

En la UI, el `SelectionPanel` de C2.4 ya tiene el lugar del botón (`onAdd`). C3.1 lo conecta y suma la cantidad. El carrito es un panel lateral en escritorio y una hoja inferior en el celular, con el total siempre visible.

**Dónde está activo en C3.1:** solo en la **vista previa privada** del comercio, en **modo demostración** ("Así lo verían tus clientes. No se crean pedidos ni se cobra"). En la tienda pública el carrito sigue apagado (`ordering.cart = "off"`) hasta que haya pedidos reales; el botón "Continuar" no existe todavía (llega con C3.2).

### 3.2 Checkout (C3.2)

> **Implementado (2026-11-16), en modo demostración.** Cambios respecto del diseño original, a pedido del producto:
> - **Flujo guiado en 5 pasos** (Tus datos → Entrega → Dirección o Retiro → Pago → Resumen) en vez de una sola página. Cada paso se puede volver a editar; el paso va en `?paso=N` (el botón "atrás" del navegador funciona) y los datos viven **solo en memoria** (nunca en localStorage, sessionStorage, la URL ni logs).
> - Medios de pago por modalidad (`payment_methods`) y "pausar pedidos" (`orders_paused_*`) se adelantaron a C3.2 (migración `20261217090000_commerce_checkout`).
> - Endpoints: `POST commerce/storefront/preview/checkout/quote` y `…/checkout/address` (dueño/admin). Los públicos (`/public/stores/{sub}/checkout/quote|address`) existen pero responden 404 mientras `PUBLIC_CART_ENABLED` sea false.
> - `CheckoutQuote` (`storefront/checkout-quote.ts`, puro) reutiliza la cotización del carrito (`quoteSelection()`) y devuelve totales en Decimal, condiciones de envío, medios de pago de la modalidad, bloqueos por paso, avisos, identidad del comercio, información legal y `quoteHash`. `canPlaceOrder` es siempre false: el botón final dice "Confirmar pedido · Próximamente".
> - El barrio sale **siempre** de las coordenadas confirmadas (`zoneAtPoint`); el DTO rechaza barrio, zona, tarifa, precios, totales y fecha programada.
> - Capacidad: la regla (`capacityAvailable`) está, pero en C3.2 no hay pedidos activos que contar (0). C3.3 pasa el conteo real dentro de la transacción.


Es una sola página con secciones que se completan en orden; no es un asistente de varias pantallas.

1. **Tus datos** (obligatorios):
   - nombre;
   - celular (E.164, Uruguay por defecto);
   - email **opcional**: si no se da, las novedades llegan solo por la página de seguimiento y, si corresponde, por WhatsApp.
2. **Cómo lo recibís:**
   - retiro y/o delivery, según lo que tenga activo el comercio y su horario para cada modalidad;
   - si una modalidad está cerrada ahora, se explica: "El delivery abre a las 19:00".
3. **Dirección** (solo delivery). Reutiliza `resolveAddressCoverage`:
   - dirección exacta y coherente con el barrio oficial → barrio, zona, costo y demora estimada;
   - aproximada, esquina o barrio dudoso → mapa para confirmar el pin (`NEEDS_CONFIRMATION`); nunca se adivina;
   - fuera de cobertura → "No llegamos a *Carrasco*", con la opción de cambiar a retiro.
   - Se pide además: apartamento o referencia (opcional, hasta 120 caracteres) e indicaciones para el repartidor (opcional).
4. **Cuándo:** "Lo antes posible" en C3. Los pedidos programados quedan fuera del primer corte (decisión D2).
5. **Pago:**
   - en C3, solo los medios habilitados para pruebas (ver §7);
   - el texto dice qué pasa en cada caso ("Pagás online ahora" o "Pagás al retirar").
6. **Notas para el comercio:** opcional, hasta 500 caracteres. Se muestran al comercio como texto plano.
7. **Resumen:** líneas, subtotal, envío (calculado por el servidor), total y tiempo estimado.
8. **Consentimientos**, separados del pedido:
   - el pedido solo necesita los datos de contacto para gestionarse; eso se informa en una línea, no en una casilla;
   - una casilla **desmarcada por defecto**: "Quiero recibir novedades y promociones de *Café La Esquina* por WhatsApp" (y otra igual para email si se dio un email). Si se marca, se registra un `CustomerConsentEvent GRANTED` con fuente `COMMERCE_CHECKOUT` y la versión del texto;
   - no marcarla no cambia nada del pedido.
9. **Mi Flikker (opcional):**
   - un recuadro arriba: "¿Tenés Mi Flikker? Iniciá sesión y esta compra suma a tus beneficios en *Café La Esquina* (sellos, puntos o premios, según su programa)";
   - el texto del beneficio sale del programa real del negocio; si no tiene programa, el recuadro no aparece;
   - iniciar sesión precarga nombre y celular;
   - comprar como invitado está siempre disponible y es igual de visible.

**Validación del servidor:** `POST /public/stores/{sub}/checkout/preview` recalcula todo y no escribe nada:
- líneas;
- modalidad;
- horario;
- cobertura y envío;
- mínimos (de la tienda y de la zona);
- capacidad (`maxConcurrentOrders`).

Devuelve el total y un `quoteHash` (resumen de precios y envío). El botón "Confirmar pedido" usa ese preview.

### 3.3 Confirmación del pedido

`POST /public/stores/{sub}/checkout/place` lleva el encabezado `Idempotency-Key`: un UUID que el navegador genera una vez por intento de compra y guarda en `sessionStorage`.

Los pasos, en este orden:

1. **Idempotencia:**
   - si ya existe un pedido con `(storeId, idempotencyKey)` y el mismo contenido, se devuelve ese pedido: un reintento o un doble clic nunca crea otro;
   - misma clave con otro contenido → 409.
2. **Límites:** por IP, por celular (máximo 3 pedidos pendientes a la vez) y un honeypot contra bots.
3. **Transacción** (`READ COMMITTED` con escrituras condicionales; ver §5):
   1. Tienda `ACTIVE`, recibiendo pedidos (no pausada) y negocio operativo.
   2. Abierta ahora para esa modalidad (`openNow` con `closedDates` y zona horaria).
   3. Cada línea pasa por `quoteSelection()` con los datos **leídos dentro de la transacción**.
   4. Cobertura y envío recalculados con el punto confirmado: es geometría pura, no se vuelve a llamar al geocodificador.
   5. Mínimo de compra y capacidad.
   6. **Precio:** si el total recalculado no coincide con el del preview (`quoteHash`), no se crea el pedido. Se responde `409 PRICE_CHANGED` con el preview nuevo, y el comprador ve qué cambió y confirma de nuevo.
   7. **Stock:** reserva atómica de cada línea con stock controlado. Si una falla, se revierte todo → `409 OUT_OF_STOCK` indicando qué línea.
   8. Número público: `UPDATE commerce_stores SET next_order_number = next_order_number + 1 … RETURNING`, que queda bloqueado por fila dentro de la transacción.
   9. Se crean el pedido, sus líneas (snapshot), sus reservas, el evento `PLACED` y las notificaciones en el outbox.
4. **Respuesta:** número público y enlace privado de seguimiento. Si el pago es online, también la instrucción de pago.

**Errores durante el checkout:** cualquier falla antes del commit no deja nada: ni pedido ni reserva. Una falla después del commit (por ejemplo, se corta la conexión) se resuelve reintentando con la misma `Idempotency-Key`, que devuelve el mismo pedido.

---

## 4. Motor de pedidos (C3.3)

> **Implementado (2026-11-16).** Código en `apps/api/src/modules/commerce/orders/`; migración `20261218090000_commerce_orders` (solo local). Diferencias con el diseño de abajo, todas a pedido del producto:
> - **Retiro y delivery no comparten el estado final operativo:** `PICKED_UP` (retiro) y `DELIVERED` (delivery) en lugar de un único `FULFILLED`. El "estado de entrega" de un delivery se deriva del estado del pedido (no es un tercer estado que se pueda desincronizar).
> - **Estados de pago** según lo pedido: `PENDING` (también el efectivo sin cobrar), `PROCESSING`, `PAID`, `FAILED`, `REFUND_PENDING`, `REFUNDED` y `VOIDED` (cerrado sin cobro, nada que devolver). `PENDING_OFFLINE`, `EXPIRED` y `PARTIALLY_REFUNDED` del diseño no se usan: el medio de pago ya dice si es efectivo.
> - **Idempotencia en una tabla propia** (`commerce_idempotency_keys`, por negocio + operación + clave) que se reclama al EMPEZAR la transacción. Con la clave solo en el pedido, un reintento simultáneo podía chocar primero con el stock (la unidad ya tomada por su gemelo) y responder "agotado" en vez de devolver el mismo pedido.
> - **Outbox de eventos de dominio** (`commerce_order_outbox`) ya en C3.3, con `dedupe_key` única; las notificaciones de C3.4 lo consumen. `CommerceOrderNotification`, `CommerceOrderClaim` y `CommercePushSubscription` siguen para C3.4.
> - **Solicitudes del comprador** (`commerce_order_requests`): el modelo, la decisión del comercio (aceptar / rechazar con motivo) y el contrato `OrdersService.openRequest` están hechos; el canal para que el comprador las cree (seguimiento y botón de arrepentimiento) llega en C3.4.
> - **Pago online:** solo un proveedor SIMULADO, para probar pagos tardíos, duplicados y montos distintos. Exige `COMMERCE_PAYMENTS_SIMULATED=1`, la API no arranca si se activa con `NODE_ENV=production` y no tiene ningún endpoint HTTP. Sin él, Mercado Pago sigue "Próximamente".
> - **Pedidos de prueba:** la vista previa del dueño crea pedidos reales del motor, marcados `test = true` (nunca suman fidelización ni cuentan como clientes).

### 4.1 Modelo de datos

Todo es nuevo y aditivo. Los nombres de tabla van en `snake_case`, como el resto. Los importes son `Decimal(12,2)` y siempre viajan como texto.

**`CommerceStore` (columnas nuevas):**

| Columna | Para qué |
|---|---|
| `next_order_number Int @default(1)` | Número público por tienda (#1, #2, …): legible, pero **nunca sirve para buscar un pedido** desde afuera |
| `orders_paused_at`, `orders_paused_until DateTime?`, `orders_paused_reason String?` | **Ya en C3.2.** "Pausar pedidos" por un rato o hasta reabrir. La tienda se sigue viendo y el checkout no deja avanzar. Nunca toca pedidos ya hechos |
| `acceptance_timeout_minutes Int @default(20)` | Cuánto puede esperar un pedido **no cobrado** sin respuesta antes de vencer (D3). Configurable por negocio |
| `attention_alert_minutes Int @default(5)` | A partir de cuándo alertar por un pedido sin atender (D3) |
| `payment_methods Json` | **Ya en C3.2.** Medios aceptados **por modalidad** (D1): `{ pickup: ["CASH_ON_PICKUP","MERCADO_PAGO"], delivery: ["CASH_ON_DELIVERY","MERCADO_PAGO"] }`. Lista cerrada: el efectivo al retirar solo en retiro, el efectivo al recibir solo en delivery; Mercado Pago se puede elegir pero se muestra "Próximamente" hasta C4. Null = sin configurar (el checkout no ofrece ninguno). La intención de C1 (`paymentIntent`) solo se usa como sugerencia en el panel |

**`CommerceOrder`:**

| Campo | Notas |
|---|---|
| `id` (uuid), `business_id`, `store_id` | Toda consulta va por `{ id, businessId }` |
| `number Int` | `@@unique([storeId, number])` |
| `tracking_token_hash` | SHA-256 de un token aleatorio de 32 bytes (base64url). El token solo viaja en el enlace del comprador; nunca se guarda en claro |
| `idempotency_key`, `request_hash` | `@@unique([storeId, idempotencyKey])` |
| `status OrderStatus`, `payment_status PaymentStatus`, `payment_method` | Ver §4.3 |
| `fulfillment` (`PICKUP` \| `DELIVERY`) | |
| `customer_id?`, `flikker_account_id?` | Solo si compró con sesión de Mi Flikker (ver §8). Un invitado queda en null |
| `buyer_name`, `buyer_phone_e164`, `buyer_email?` | Datos para gestionar el pedido (personales; ver §9) |
| `delivery_address Json?` | Snapshot: texto, apartamento o referencia, lat/lng confirmados, barrio (id y nombre), zona (id, nombre, costo y demora en ese momento) |
| `buyer_notes?` | Hasta 500 caracteres |
| `currency`, `subtotal`, `delivery_fee`, `discount_total` (0 en C3), `total` | Calculados por el servidor |
| `pricing_version Int` | Versión del formato del snapshot |
| `store_snapshot Json` | Nombre, teléfono y dirección de retiro en ese momento |
| `placed_at`, `accepted_at`, `preparing_at`, `ready_at`, `out_for_delivery_at`, `fulfilled_at`, `completed_at`, `cancelled_at` | Tiempos operativos (métricas: cuánto tardó en aceptar, preparar, entregar) |
| `expires_at` | Vencimiento del estado pendiente actual (pago o aceptación) |
| `estimated_ready_at` | `placed_at + prepTimeMinutes`, ajustable al aceptar |
| `cancel_reason` (código), `cancel_note`, `cancelled_by` (`BUYER` \| `STORE` \| `SYSTEM`) | |
| `needs_attention` (código, nullable) | `REFUND_REQUIRED`, `PAID_AFTER_CANCEL`, `AMOUNT_MISMATCH`, `PAID_UNANSWERED`, … (ver §11) |
| `requested_for DateTime?` | **Reservado para pedidos programados (D2).** En C3 siempre null ("lo antes posible"). Los vencimientos, la capacidad y la bandeja ya lo consideran opcional, así que agregar programados no cambia el modelo |
| `claimed_at?`, `claim_source?` | Compra de invitado vinculada después a Mi Flikker (D4, §8) |
| `pii_anonymized_at?` | Fecha en que se anonimizaron los datos personales (D5, §9) |
| `version Int` | Bloqueo optimista para las transiciones |
| `created_at`, `updated_at` | |

Índices:
- `(businessId, status, placedAt)` para el panel;
- `(storeId, expiresAt)` para los vencimientos;
- `(buyer_phone_e164, storeId, status)` para el límite de pendientes.

**`CommerceOrderItem`** es el snapshot histórico; nunca se recalcula:

| Campo | Notas |
|---|---|
| `id`, `order_id`, `business_id`, `position` | |
| `product_id?`, `variant_id?` | Solo referencia; null si algún día se borra (un producto que se vendió no se borra, se archiva: regla de C2.2) |
| `product_name`, `variant_name?`, `sku?` | Copiados del `LineSnapshot` |
| `options Json` | `[{ groupName, optionName, priceDelta }]`, con los nombres de ese momento |
| `base_price`, `options_total`, `unit_price`, `quantity`, `line_total` | |
| `snapshot Json` | El `LineSnapshot` completo de `quoteSelection` |

**`CommerceOrderEvent`** es el historial, de solo agregar:
- `id`, `order_id`, `business_id`;
- `type`: `STATUS_CHANGED`, `PAYMENT_CHANGED`, `NOTE_ADDED`, `STOCK_RELEASED`, `ATTENTION_FLAGGED`, `NOTIFICATION_FAILED`;
- `from_status`, `to_status`, `actor_type` (`BUYER` \| `STAFF` \| `SYSTEM` \| `PROVIDER`), `actor_user_id?`, `reason?`, `metadata Json?` y `created_at`.

Es la fuente del historial en el panel y en el seguimiento (filtrado).

**`CommerceStockReservation`:**
- `id`, `business_id`, `store_id`, `order_id`, `product_id`, `variant_id?`, `quantity`;
- `status`: `ACTIVE` → `CONSUMED` | `RELEASED`;
- `expires_at`, `consumed_at?`, `released_at?`, `release_reason?`;
- índice `(status, expiresAt)`.

**`CommercePayment`** es un intento de pago; puede haber más de uno por pedido:
- `id`, `order_id`, `business_id`;
- `provider` (`SIMULATED` \| `OFFLINE` \| `MERCADOPAGO`), `provider_payment_id?` con `@@unique([provider, providerPaymentId])`;
- `status`, `amount`, `currency`, `idempotency_key` (único);
- `raw_status`, `last_checked_at`, `created_at`, `updated_at`.

**`CommercePaymentEvent`** (C4, se diseña ahora):
- `provider`, `provider_event_id` (único), `payload_hash`, `received_at`, `processed_at?`, `result`.

Cada webhook se registra antes de procesarse.

**`CommerceOrderNotification`** es un outbox: se escribe en la **misma transacción** que el cambio de estado.
- `id`, `order_id`, `business_id`;
- `audience` (`STORE` \| `BUYER`), `channel` (`IN_APP` \| `EMAIL` \| `WHATSAPP` \| `PUSH`), `template`;
- `dedupe_key` (único: `{orderId}:{evento}:{audiencia}:{canal}`);
- `status`, `attempts`, `next_attempt_at`, `sent_at?`, `error_class?`.

**`CommerceOrderRequest`** registra lo que el comprador pide después de la aceptación (D6):
- `id`, `order_id`, `business_id`;
- `type`: `CANCELLATION` (antes de entregar), `RETURN` (devolución), `WITHDRAWAL` (derecho de arrepentimiento, §4.6);
- `status`: `OPEN` → `ACCEPTED` | `DECLINED` | `WITHDRAWN_BY_BUYER`;
- `buyer_message`, `store_response`, `decided_by_user_id?`, `decided_at?`, `legal_basis?` (si se rechaza, el motivo elegido de una lista cerrada);
- `created_at`, más un comprobante con número que se le muestra y envía al comprador.

Una solicitud **nunca se rechaza sola**: siempre la decide una persona del comercio, con motivo y auditoría.

**`CommerceOrderClaim`** es la vinculación posterior de una compra de invitado a Mi Flikker (D4):
- `order_id` (único);
- `flikker_account_id`, `verified_phone_hash`;
- `status` (`PENDING_OTP` \| `LINKED` \| `REJECTED`), `attempts`, `expires_at`, `created_at`.

**`CommercePushSubscription`** (C3.4, preparado): `user_id`, `business_id`, `endpoint` (único), `keys`, `created_at`, `revoked_at`.

**Migraciones** (todas aditivas y solo locales hasta tu autorización):

| Fase | Migración | Contenido |
|---|---|---|
| C3.1 | — | Sin base de datos |
| C3.2 | `20261217090000_commerce_checkout` (hecha, solo local) | Valor `COMMERCE_CHECKOUT` en `ConsentSource`; `payment_methods`; `orders_paused_at/until/reason` |
| C3.3 | `20261218090000_commerce_orders` (hecha, solo local) | Pedidos, líneas, historial, outbox, reservas, pagos, claves de idempotencia, solicitudes, enums y columnas de la tienda (`next_order_number`, `acceptance_timeout_minutes`, `attention_alert_minutes`, `operators_can_confirm_cash`), con `CHECK` de montos y cantidades |
| C3.4 | `20261219090000_commerce_notifications` y `20261219100000_commerce_test_order_numbering` (hechas, solo locales) | Avisos, alertas del panel, arrendamiento y dead-letter del outbox, enlace de seguimiento, numeración de prueba, tipo `DELIVERY_ISSUE` y una solicitud abierta por tipo. Suscripciones push y reclamos de compras de invitado quedan para después |
| C3.5 | `…_commerce_payment_events` | Registro de webhooks, para dejarlo listo para C4 |

### 4.2 Snapshot histórico

`quoteSelection()` ya devuelve un `LineSnapshot`: producto, variante (nombre, precio, SKU) y adicionales (grupo, opción, delta), con los totales. El pedido lo copia **tal cual**.

- El panel y el seguimiento leen siempre del pedido, nunca del catálogo.
- Cambiar un precio, renombrar una opción o archivar un producto no altera ningún pedido.
- La foto de una línea se muestra si el producto todavía existe; si no, la línea se ve igual, sin foto.

### 4.3 Máquinas de estado

> **Tal como quedó implementado** (`orders/order-state.ts`, probado con la tabla completa de estados × acciones):
>
> | Acción | Desde | Hacia | Modalidad | Roles | Motivo |
> |---|---|---|---|---|---|
> | Aceptar | Nuevo (`PENDING_ACCEPTANCE`) | `ACCEPTED` | ambas | OWNER, ADMIN, OPERATOR | — |
> | Rechazar | `PENDING_ACCEPTANCE` | `REJECTED` | ambas | OWNER, ADMIN, OPERATOR | obligatorio |
> | Empezar a preparar | `ACCEPTED` | `PREPARING` | ambas | OWNER, ADMIN, OPERATOR | — |
> | Listo para retirar | `ACCEPTED`, `PREPARING` | `READY_FOR_PICKUP` | retiro | OWNER, ADMIN, OPERATOR | — |
> | Salió para entregar | `ACCEPTED`, `PREPARING` | `OUT_FOR_DELIVERY` | delivery | OWNER, ADMIN, OPERATOR | — |
> | Lo retiró | `READY_FOR_PICKUP` | `PICKED_UP` | retiro | OWNER, ADMIN, OPERATOR | — |
> | Entregado | `OUT_FOR_DELIVERY` | `DELIVERED` | delivery | OWNER, ADMIN, OPERATOR | — |
> | Completar | `PICKED_UP`, `DELIVERED` | `COMPLETED` | ambas | OWNER, ADMIN, OPERATOR | exige pago `PAID` |
> | Cancelar | `ACCEPTED`, `PREPARING`, `READY_FOR_PICKUP`, `OUT_FOR_DELIVERY` | `CANCELLED` | ambas | OWNER, ADMIN | obligatorio |
> | (sistema) Vencer | `PENDING_ACCEPTANCE`, `PENDING_PAYMENT` | `EXPIRED` | ambas | — | solo si el pago está `PENDING` o `FAILED` |
> | (proveedor) Pago aprobado | `PENDING_PAYMENT` | `PENDING_ACCEPTANCE` | ambas | — | monto y moneda iguales al total |
>
> Todo lo que no está en la tabla está prohibido (los estados finales no tienen ninguna acción). **Pago, aparte:** registrar el efectivo (`PENDING → PAID`) lo hacen OWNER y ADMIN, y OPERATOR solo si el dueño activó "Los operadores pueden registrar cobros"; una sola vez, con quién y cuándo, sin tocar el estado operativo. Rechazar, cancelar o vencer un pedido `PAID` lo deja `REFUND_PENDING` + `REFUND_REQUIRED` (nunca se simula la devolución); uno sin cobro queda `VOIDED`. "Devolución hecha" (`REFUND_PENDING → REFUNDED`) la registra OWNER o ADMIN. Un pago que llega después de cerrar no revive el pedido: `PAID_AFTER_CLOSE` y devolución pendiente.
>
> **Cada transición:** `UPDATE … WHERE id AND business_id AND status = origen AND version = v` (más `payment_status = 'PAID'` para completar). Si no actualiza y el pedido ya está en el destino, responde 200 (doble clic); si está en otro estado, 409 `ORDER_CHANGED` con el estado actual. En la misma transacción: evento, outbox, efecto sobre el stock y, en rechazos, cancelaciones, cobros y devoluciones, `AuditLog`.

**Estado del pedido** (`OrderStatus`):

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: pago online
  [*] --> PENDING_ACCEPTANCE: pago al retirar/recibir
  PENDING_PAYMENT --> PENDING_ACCEPTANCE: pago aprobado (sistema)
  PENDING_PAYMENT --> EXPIRED: venció el plazo de pago
  PENDING_PAYMENT --> CANCELLED: el comprador desiste
  PENDING_ACCEPTANCE --> ACCEPTED: comercio acepta
  PENDING_ACCEPTANCE --> REJECTED: comercio rechaza (motivo)
  PENDING_ACCEPTANCE --> EXPIRED: nadie respondió a tiempo (solo si NO está cobrado)
  PENDING_ACCEPTANCE --> CANCELLED: el comprador cancela (con gestión del pago)
  ACCEPTED --> PREPARING
  ACCEPTED --> READY_FOR_PICKUP: retiro
  ACCEPTED --> OUT_FOR_DELIVERY: delivery
  PREPARING --> READY_FOR_PICKUP: retiro
  PREPARING --> OUT_FOR_DELIVERY: delivery
  READY_FOR_PICKUP --> FULFILLED: retirado
  OUT_FOR_DELIVERY --> FULFILLED: entregado
  FULFILLED --> COMPLETED: pago confirmado
  ACCEPTED --> CANCELLED: comercio (motivo)
  PREPARING --> CANCELLED: comercio (motivo)
  READY_FOR_PICKUP --> CANCELLED: no lo retiró
  OUT_FOR_DELIVERY --> CANCELLED: no se pudo entregar
  COMPLETED --> [*]
  CANCELLED --> [*]
  REJECTED --> [*]
  EXPIRED --> [*]
```

- **Saltear "En preparación"** está permitido, para comercios simples.
- **`FULFILLED` y `COMPLETED`** se separan para no confundir "lo entregué" con "está cobrado y cerrado". Con pago online, `FULFILLED` pasa solo a `COMPLETED`. Con pago al recibir, pasa cuando el comercio marca "Cobrado".
- **Estados finales:** `COMPLETED`, `CANCELLED`, `REJECTED` y `EXPIRED`. No hay vuelta atrás: un error se corrige con otro pedido, nunca reabriendo uno.

**Estado del pago** (`PaymentStatus`, aparte):

| Estado | Significa |
|---|---|
| `PENDING` | Pago online iniciado, sin resultado |
| `PENDING_OFFLINE` | Se paga al retirar o recibir |
| `PAID` | Cobrado (online, confirmado con el proveedor; offline, marcado por el comercio) |
| `FAILED` | El proveedor lo rechazó (el comprador puede reintentar mientras el pedido siga en `PENDING_PAYMENT`) |
| `EXPIRED` | Nunca se pagó y el pedido venció |
| `VOIDED` | Offline y el pedido se canceló antes de cobrar: no hay nada que devolver |
| `REFUND_REQUIRED` | Se cobró y el pedido se canceló o rechazó: hay que devolver. En C3 la devolución es **manual** y queda la alerta |
| `REFUNDED` / `PARTIALLY_REFUNDED` | Devolución hecha (en C4, por API del proveedor) |

**Reglas que unen los dos estados** (las valida el servidor en cada transición):
- Un pedido online no pasa de `PENDING_PAYMENT` sin `PAID`.
- Cancelar o rechazar un pedido `PAID` lo deja en `REFUND_REQUIRED`, con advertencia en la confirmación: "Este pedido ya está cobrado ($ 870). Cancelarlo no devuelve el dinero automáticamente: vas a tener que hacer la devolución".
- Un pago que llega **después** de que el pedido venció o se canceló no lo revive. Queda `PAID` sobre un pedido cerrado → `needs_attention = PAID_AFTER_CANCEL` → `REFUND_REQUIRED` y alerta.
- `COMPLETED` exige `FULFILLED` y `PAID`.
- **Pedido cobrado sin respuesta (D3):** nunca vence ni se cancela solo. Al pasar `acceptance_timeout_minutes` queda `needs_attention = PAID_UNANSWERED`: alertas que escalan (panel, email al dueño, vista de administradores de Flikker) y la página del comprador explica "El comercio todavía no confirmó tu pedido" con la opción "Pedir la cancelación" (que abre la devolución). Solo los pedidos **no cobrados** (offline, o online sin pago) vencen automáticamente.
- **Pausas y horarios (D3):** no se puede crear un pedido con la tienda cerrada o pausada. Pausar o cerrar no cancela los pendientes: siguen su curso y sus plazos normales.
- **Cancelación del comprador (D6):**
  - antes de que el comercio acepte: la cancela él mismo desde el seguimiento. Si no hay cobro (`PENDING_OFFLINE`, o `PENDING` sin pago), queda cerrada (`VOIDED` / `EXPIRED`). Si está cobrado, se cancela y el pago pasa a `REFUND_REQUIRED` (en C4, devolución automática por API; en C3, manual con alerta). Si el pago está "en proceso" (`PENDING` con el proveedor), se espera la respuesta antes de cerrar, para no dejar un cobro huérfano;
  - después de la aceptación: no cancela directo; **solicita** cancelación o devolución (`CommerceOrderRequest`), y el comercio la acepta o la rechaza con motivo;
  - siempre puede ejercer el derecho de arrepentimiento (§4.6).
- **Pago en efectivo o con tarjeta en el local (D1):** el pedido nace `PENDING_OFFLINE` y **no** se considera pagado. Solo `OWNER` o `ADMIN` (u `OPERATOR` si el dueño se lo habilita explícitamente) marcan "Cobrado", con importe y medio, y queda en `CommerceOrderEvent` y en `AuditLog`. Aceptar, preparar o entregar no cambia el pago, y marcar cobrado no cambia el estado operativo.

### 4.4 Quién puede hacer qué

| Acción | Quién | Requisitos |
|---|---|---|
| Aceptar, marcar en preparación, listo, en camino, entregado o retirado | `OWNER`, `ADMIN`, `OPERATOR` | Estado de origen válido |
| Rechazar (antes de aceptar) | `OWNER`, `ADMIN`, `OPERATOR` | Motivo obligatorio |
| Cancelar un pedido aceptado | `OWNER`, `ADMIN` | Motivo obligatorio; advertencia si está cobrado |
| Marcar "Cobrado" (offline) | `OWNER`, `ADMIN` (y `OPERATOR` solo si el dueño lo habilita) | Pedido no final; importe y medio; auditoría |
| Responder una solicitud de cancelación, devolución o arrepentimiento | `OWNER`, `ADMIN` | Motivo obligatorio si se rechaza |
| Marcar devolución hecha | `OWNER`, `ADMIN` | `REFUND_REQUIRED` |
| Pausar o reanudar pedidos | `OWNER`, `ADMIN` | |
| Ver pedidos | Los cuatro roles | `VIEWER` no ve el celular ni el email completos |
| Cancelar como comprador | Quien tiene el enlace de seguimiento | Solo en `PENDING_PAYMENT` o `PENDING_ACCEPTANCE`, con las reglas de pago de §4.3 |
| Solicitar cancelación, devolución o arrepentimiento | Quien tiene el enlace, o el formulario del botón de arrepentimiento | Cualquier estado posterior a la aceptación |

**Cómo se ejecuta cada transición:**
- El cliente manda `{ from, to, version, reason? }`.
- El servidor hace `UPDATE … WHERE id AND business_id AND status = from AND version = v`.
  - Si no actualiza nada y el pedido ya está en `to`, responde 200 con el pedido: el doble clic es idempotente.
  - Si está en otro estado → 409 "Este pedido cambió: ahora está *Cancelado*".
- En la misma transacción: evento, efecto sobre el stock y notificaciones en el outbox.

### 4.5 Preparación y entrega (Commerce → Pedidos)

**Bandeja principal**, ordenada por urgencia:
- **Nuevos** (`PENDING_ACCEPTANCE`): resaltados, con contador de espera ("hace 4 min"); en rojo si superan `attention_alert_minutes`.
- **En curso** (`ACCEPTED`, `PREPARING`): con el tiempo estimado.
- **Listos / En camino.**
- **Historial:** finales, con filtro por estado, fecha, modalidad y búsqueda por número o nombre.

**Detalle del pedido:**
- líneas con variante y adicionales, notas, modalidad, dirección con barrio y mapa;
- contacto del comprador;
- totales, estado del pago (en un bloque aparte) e historial de eventos.

**Acciones:**
- un botón principal por estado: "Aceptar", "Empezar a preparar", "Listo para retirar", "Salió", "Entregado";
- secundarias: "Rechazar", "Cancelar";
- el dinero va aparte, en el bloque de pago: "Marcar cobrado" y "Marcar devolución hecha".

**Además:**
- **Pausar pedidos:** interruptor en la cabecera de Pedidos ("30 min", "1 hora", "Hasta que lo reactive"). La tienda muestra "No estamos tomando pedidos ahora".
- **Advertencias:** se ven en la tarjeta, en el detalle y en el diálogo de confirmación:
  - "Requiere devolución";
  - "Pago recibido después de cancelar";
  - "El monto cobrado no coincide".
- **Celular:** misma bandeja en una columna; las acciones son botones grandes fijos abajo del detalle.

### 4.6 Derecho de arrepentimiento (Uruguay)

> **Confirmado en fuentes oficiales (2026-11-16):** [Ley 20.531, art. 108 (IMPO)](https://www.impo.com.uy/bases/leyes-originales/20531-2026/108), que sustituye el art. 16 de la Ley 17.250, y el [comunicado del MEF/UDECO del 12/11/2026](https://www.gub.uy/ministerio-economia-finanzas/comunicacion/noticias/udeco-informo-sobre-cambios-compras-web-nuevo-boton-arrepentimiento-10-dias). Vigencia: **1.º de enero de 2027**. Hasta el 31/12/2026 rige el texto anterior (5 días hábiles). Lo que establece:
> - el plazo pasa de 5 días hábiles a **10 días corridos**, contados desde la operación, la entrega o el inicio del servicio;
> - las tiendas online tienen que mostrar un **"Botón de arrepentimiento"**;
> - si no se informa el derecho, el plazo no empieza a correr.
>
> - el proveedor debe informar el derecho por escrito, de forma clara; si no lo hace, el consumidor puede ejercerlo en cualquier momento;
> - excepciones (según el MEF): productos a medida o personalizados, perecederos, salud o higiene desprecintados, grabaciones o software abiertos, diarios y revistas, subastas, y servicios de gastronomía, alojamiento, transporte o esparcimiento para una fecha concreta.
>
> **Implementado en C3.2:** `withdrawalRight(fecha)` en `checkout-rules.ts` elige el régimen según la fecha local de la tienda y el checkout lo muestra antes de confirmar, con las fuentes y una versión descargable. Las excepciones **solo informan**: el sistema nunca rechaza una solicitud por su cuenta. El botón y el flujo de solicitudes se conectan al motor de pedidos (C3.3–C3.4).

Cómo se implementa, sin quitarle ningún derecho al consumidor:

- **Botón visible** en la página inicial de cada tienda (pie y menú, siempre visible, con el mismo peso visual que otros enlaces legales) y en la página de seguimiento. Lleva a `/{sub}/arrepentimiento`:
  - formulario simple: número de pedido + celular o email con el que se compró (o el enlace de seguimiento, que lo completa solo);
  - no exige iniciar sesión ni justificar el motivo;
  - genera una `CommerceOrderRequest WITHDRAWAL` y muestra (y envía, si hay email) un **comprobante con número, fecha y hora**;
  - por privacidad, la respuesta es la misma exista o no el pedido; el comprobante solo se emite si los datos coinciden.
- **Plazo:** el sistema calcula y muestra "Podés arrepentirte hasta el *dd/mm*", desde `fulfilled_at` (o `placed_at` si corresponde). Pasado el plazo, **igual se puede enviar** la solicitud: el sistema la marca "fuera de plazo" como información para el comercio, nunca la bloquea.
- **Excepciones:** el comercio puede marcar productos con una causa de una **lista cerrada** (a definir con asesoría legal: perecederos, hechos a medida, etc.). Eso **no** rechaza solicitudes: solo informa al comprador antes de comprar ("Este producto no admite arrepentimiento por …") y le sugiere un motivo al comercio. La decisión final la toma una persona, con motivo y auditoría.
- **Información previa:** el checkout (C3.2) muestra el derecho y el plazo antes de confirmar, y lo repite en el comprobante del pedido.
- **Dinero:** una solicitud aceptada sobre un pedido cobrado pasa el pago a `REFUND_REQUIRED` (automático por API en C4).
- **Publicación:** el botón y la página son requisito del checklist para publicar (§7). No se publica ninguna tienda que venda sin ellos.

---

## 5. Estrategia de stock

> **Implementado en C3.3** (`orders/order-stock.ts`) tal como se describe abajo, con estos detalles: la demanda se suma por artículo (producto sin variantes o variante) y los artículos se bloquean siempre en el mismo orden; la fila de la tienda se bloquea primero (`FOR UPDATE`), así los pedidos de una tienda se confirman de a uno y la capacidad y el número público son exactos; los conflictos de la base (deadlock, serialización) se reintentan hasta 3 veces; descontar y devolver stock incrementa la `version` del producto o variante, así un editor del panel abierto con un número viejo no pisa una reserva (tiene que recargar). El barrido corre cada minuto con BullMQ (si hay Redis), antes de cada pedido y en cada lectura de la bandeja. Probado con 20 compras simultáneas contra 5 unidades (exactamente 5 pedidos, stock 0, números 1–5) y con vencimientos simultáneos contra un rechazo (el stock vuelve exactamente una vez).

**Qué se controla:** solo productos o variantes con `trackStock = true`. Los adicionales no tienen stock: solo "disponible" o "agotado hoy", como en C2.3.

**Cómo se reserva:** se descuenta del stock **al confirmar el pedido**, con una escritura condicional atómica:

```sql
UPDATE commerce_product_variants
   SET stock_quantity = stock_quantity - :q, version = version + 1
 WHERE id = :id AND track_stock AND stock_quantity >= :q
-- 0 filas = no alcanza → se revierte todo el pedido
```

Lo mismo para productos sin variantes. Postgres bloquea la fila hasta el commit, así que dos compras simultáneas de la última unidad no pueden pasar las dos: **no hay sobreventa**, sin locks globales ni `SERIALIZABLE`.

Para cada línea se crea una `CommerceStockReservation ACTIVE`, que dice exactamente cuánto devolver.

**Vencimiento:**

| Pedido | La reserva vence |
|---|---|
| `PENDING_PAYMENT` | `placed_at` + 15 min (plazo de pago) |
| `PENDING_ACCEPTANCE` | `placed_at` + `acceptance_timeout_minutes` |
| Aceptado | Pasa a `CONSUMED`: el stock ya es del pedido |

**Liberación segura** (una sola vez, pase lo que pase):

```sql
UPDATE commerce_stock_reservations SET status='RELEASED', released_at=now(), release_reason=:r
 WHERE id=:id AND status='ACTIVE'
-- solo si actualizó 1 fila → se devuelve :q al stock
```

Así, un reintento, un job que corre dos veces o una cancelación que coincide con un vencimiento no devuelven stock dos veces.

**Quién libera:**
1. La transición a `CANCELLED`, `REJECTED` o `EXPIRED` (en la misma transacción).
2. El job de vencimientos, cada minuto: pedidos con `expires_at` vencido → `EXPIRED` + liberación.
3. **Sin Redis** (desarrollo, o si la cola cae): el mismo barrido corre antes de cada checkout y de cada lectura de la bandeja, limitado a esa tienda. Nunca depende de un solo mecanismo.
4. Una invariante de la reconciliación: reserva `ACTIVE` de un pedido final → se libera y se registra la anomalía.

**Cancelar después de aceptar:**
- antes de "En preparación", el stock vuelve solo;
- después, el diálogo pregunta "¿Vuelven estas unidades al stock?" (por defecto, no: una comida preparada no vuelve).

**El dueño edita el stock con pedidos pendientes:** el número que ve es "disponible" (ya descontado). Así, editar no pisa reservas.

**"Agotado hoy" o pausa después de un pedido:** no afecta pedidos ya confirmados.

---

## 6. Notificaciones y seguimiento (C3.4)

> **Implementado (2026-11-16)** en `apps/api/src/modules/commerce/notifications/` y `orders/order-tracking.service.ts`; migraciones `20261219090000_commerce_notifications` y `20261219100000_commerce_test_order_numbering` (solo locales). Lo que quedó, y en qué difiere de lo que sigue abajo:
> - **Pedidos de prueba aislados:** no reservan ni descuentan stock, no ocupan capacidad, tienen numeración propia, nunca generan emails (quedan `SKIPPED / TEST_ORDER`) y no son elegibles para fidelización. Las métricas de operación cuentan solo pedidos reales.
> - **Procesador del outbox** (no un worker de BullMQ): un bucle cada 5 s en cada instancia de la API, coordinado en la base (`FOR UPDATE SKIP LOCKED` + arrendamiento `locked_until`), idempotente (alertas y avisos con `dedupe_key` única), backoff 15 s → 1 h, `DEAD` a los 8 intentos y reencolado por un administrador de Flikker. El mismo bucle corre los vencimientos y las alertas por tiempo cada 30 s. No depende de Redis.
> - **Avisos al comprador por email** con una abstracción de proveedor: `simulated` por defecto (no sale nada; la bandeja de pruebas nunca guarda el enlace) y Resend (el que ya usa Flikker) solo con `COMMERCE_EMAIL_PROVIDER=resend`. Clave de idempotencia al proveedor = id del aviso. Un aviso agotado genera la alerta "No pudimos avisarle al comprador".
> - **Alertas del panel** (`commerce_store_alerts`): nuevo pedido, sin responder (minutos configurables), por vencer (3 min antes; solo pedidos que pueden vencer), solicitudes (cancelación, devolución, arrepentimiento, problema con la entrega), pago a revisar y aviso fallido. Estados nuevo → visto → gestionado.
> - **Tiempo real por SSE** (`GET /commerce/orders/events`): lee las alertas de la base por `seq`; al reconectar se recupera desde la base; respaldo por consulta (15 s, o 60 s con el tiempo real activo). Sonido solo si la persona lo activa en la sesión, una vez por alerta.
> - **Seguimiento** en `{sub}.flikker.uy/pedido/{token}`: token = HMAC(secreto del servidor, id del pedido + versión), en la base solo su hash; vence a los 120 días (410); el comercio puede generar uno nuevo (invalida el anterior). La página se actualiza sola por consulta periódica (10 s; espera creciente sin conexión), no por SSE público. **Delivery:** el paso "Listo" se marca al salir el pedido, porque el motor no tiene un estado intermedio "listo para salir".
> - **Solicitudes del comprador** desde el seguimiento, con comprobante y una sola abierta por tipo; nuevo tipo `DELIVERY_ISSUE`. **Botón de arrepentimiento** en el pie de la tienda y su página; la API pública queda apagada (404) hasta que haya compras públicas.
> - **Recuperar el enlace:** número + celular o email; la respuesta siempre es la misma y el enlace se manda solo al email registrado en el pedido. Sin email, el comercio genera uno nuevo desde el panel.
> - **Mi Flikker:** sin cambios de sesión entre dominios. Queda para después la vinculación por código al celular del pedido (D4, §8) con tokens de corta duración.

**Mecanismo único:** el **outbox** (`CommerceOrderNotification`).
- La transición escribe las notificaciones en su propia transacción. Un worker las envía con reintentos y backoff.
- `dedupe_key` única: un reintento de la transición, del job o del webhook **no** genera un segundo aviso.
- El envío por WhatsApp usa además la `idempotencyKey` de `MessagingService` (`order:{id}:{evento}`), que ya evita duplicados contra el proveedor.

### Para el comercio

| Qué | Cómo |
|---|---|
| Pedido nuevo en tiempo real | **SSE**: `GET /commerce/orders/stream`, autenticado como el resto del panel. Con varias instancias de la API, el aviso viaja por Redis pub/sub. **Respaldo**: el panel consulta `GET /commerce/orders/changes?cursor=` cada 15 s si el stream se corta. Nunca depende de una sola vía |
| Alertas en el panel | Contador en el menú "Tienda online" y en la pestaña Pedidos; título de la pestaña del navegador ("(2) Pedidos nuevos"); aviso en cualquier pantalla del panel |
| Sonido opcional | Se activa con "Activar sonido de pedidos" (los navegadores exigen una interacción) y "Probar sonido". La preferencia es por dispositivo. Suena con cada pedido nuevo hasta que alguien lo abre |
| Email operativo | Al `operationalContact`, o al email de notificaciones del dueño, por cada pedido nuevo (Resend) |
| Push | C3.4 deja la suscripción Web Push (VAPID) y el modelo; el envío real se activa cuando lo apruebes |
| Pedido sin atender | El job de cada minuto: `PENDING_ACCEPTANCE` con más de `attention_alert_minutes` → alerta fuerte en el panel + email; a los `acceptance_timeout_minutes`, vence (D3). En curso más allá del tiempo estimado → aviso suave |

### Para el comprador

**Página de seguimiento:** `https://{sub}.flikker.uy/pedido/{token}`.
- Sin iniciar sesión.
- Token de 32 bytes, guardado solo como hash.
- `noindex`, `Cache-Control: no-store` y `Referrer-Policy: no-referrer`.
- Limitada por IP; un token inválido da el mismo 404 que uno inexistente.

**Qué muestra:**
- número, estado en palabras simples con una línea de tiempo ("Recibimos tu pedido" → "Lo están preparando" → "Listo para retirar" / "En camino" → "Entregado");
- líneas, totales, modalidad, demora estimada y contacto del comercio;
- motivo si se canceló o rechazó;
- "Cancelar pedido" mientras está pendiente;
- **nunca** datos de otros pedidos ni el celular completo.

**Actualización:** consulta cada 20 s mientras el pedido no está en un estado final; se detiene en segundo plano y al terminar.

**Avisos transaccionales:** recibido, aceptado, listo o en camino, entregado, cancelado o rechazado.
- **Email:** si dejó email.
- **WhatsApp:** solo si el negocio tiene un remitente activo **y** el número no está bloqueado (`SUPPRESSED`). Es transaccional y no requiere el consentimiento promocional.
- Si WhatsApp (WASender) no está disponible, **Commerce funciona igual**: la página de seguimiento, que se muestra apenas se confirma el pedido, y el email son suficientes.

---

## 7. Pagos: arquitectura intercambiable

```ts
interface PaymentProvider {
  readonly key: 'SIMULATED' | 'MERCADOPAGO';
  /** Inicia el cobro. Idempotente por `idempotencyKey`. */
  createPayment(input: { orderId; amount; currency; description; idempotencyKey; returnUrl })
    : Promise<{ providerPaymentId?: string; redirectUrl?: string }>;
  /** Fuente de verdad: el estado real, consultado al proveedor. */
  getPayment(providerPaymentId: string)
    : Promise<{ status; amount; currency; externalReference: string }>;
  refund(providerPaymentId: string, amount?: string): Promise<{ status }>;
  /** Verifica la autenticidad del webhook (firma) y extrae el id del evento. */
  parseWebhook(req): { eventId: string; providerPaymentId: string } | null;
}
```

**C3 tiene dos medios:**
- **Simulado**:
  - solo con `COMMERCE_PAYMENTS_SIMULATED=1` y nunca con `NODE_ENV=production`; si alguien lo activa en producción, la API no arranca;
  - la página "Pago de prueba" tiene "Aprobar", "Rechazar" y "Dejar pendiente". Envía un webhook firmado con HMAC al **mismo** endpoint y por el **mismo** procesamiento que va a usar Mercado Pago;
  - sirve para probar webhooks repetidos, desordenados, tardíos y con monto distinto, sin dinero real.
- **Pago al retirar o recibir** (offline, D1): cada comercio elige qué medios acepta **en cada modalidad** (por ejemplo, efectivo solo al retirar). El pedido queda `PENDING_OFFLINE` hasta que un usuario autorizado marca "Cobrado" (§4.3).

**Procesamiento de un webhook** (igual en C3 y C4):
1. Se verifica la firma; si es inválida → 401 y se registra.
2. Se guarda `CommercePaymentEvent` con `provider_event_id` único. Si ya existía, 200 y no se hace nada.
3. **Nunca se confía en el contenido del webhook**: se consulta `getPayment()` al proveedor.
4. Se compara con el pedido: `externalReference` = id del pedido, mismo monto, misma moneda. Si algo no coincide → `needs_attention = AMOUNT_MISMATCH`, no se avanza y se alerta.
5. Se aplica la transición de pago con bloqueo optimista. Un pago aprobado sobre un pedido vencido o cancelado sigue la regla de §4.3.

**Mercado Pago en C4:**
- Checkout Pro con `external_reference` = id del pedido y `notification_url` por tienda.
- Firma `x-signature` con el verificador que ya existe.
- Confirmación con `GET /v1/payments/{id}`.
- Devoluciones por API.
- **Cada comercio cobra en su propia cuenta** (OAuth de Mercado Pago, marketplace): Flikker no toca el dinero.
- Los tokens se guardan cifrados y nunca pasan por el chat ni por el repositorio. Se diseña en C4 con tu autorización.

**Publicar una tienda:** `POST /commerce/publish` sigue en 409. C3.5 suma un **checklist de preparación**, visible en el panel:
- pagos configurados y verificados;
- un pedido de prueba completo (simulado) aceptado y entregado desde Pedidos;
- un canal de aviso al comercio probado (sonido o email);
- horarios y cobertura válidos;
- botón y página de arrepentimiento activos, con la información del derecho en el checkout (§4.6).

Aunque el checklist esté completo, publicar queda detrás de `COMMERCE_PUBLISHING_ENABLED`, apagado hasta C4 y tu autorización.

---

## 8. Fidelización (preparado, sin acreditar todavía)

- **Evento:** `commerce.order.completed` se emite **solo** en la transición a `COMPLETED` (que implica `FULFILLED` y `PAID`). Nunca por un carrito, un pedido pendiente, uno sin pagar, uno cancelado o uno rechazado.
- **Una sola recompensa por compra:** el handler hace `DomainEventClaimService.claimOnce('commerce_order_reward', orderId)`. Si el evento se repite (reintento, webhook duplicado, job doble), el segundo intento no hace nada.
- **A quién (D4):** solo a pedidos vinculados a una identidad **verificada** de Mi Flikker (`FlikkerAccount`, verificada por OTP). Comprar como invitado siempre es posible, pero no suma en el momento.
- **Reclamar una compra de invitado (D4)**, desde la página de seguimiento ("Sumá esta compra a Mi Flikker"):
  1. el código se envía **solo al celular con el que se hizo el pedido**, nunca a uno que escriba quien reclama: así nadie se apropia de la compra de otro;
  2. al verificarlo, se vincula con una escritura condicional (`UPDATE … WHERE id = :order AND customer_id IS NULL`): una compra se vincula una sola vez, aunque lleguen dos reclamos a la vez;
  3. si el pedido ya está `COMPLETED`, la recompensa pasa por el mismo `claimOnce('commerce_order_reward', orderId)`: vincular después nunca acredita dos veces;
  4. límites: 5 intentos de código, vencimiento del código en 10 min, ventana de reclamo de 30 días desde la entrega (a confirmar) y límite por IP.
- **Qué acredita:** se decide en la integración con Flikker Pass y Benefits, después de C3. Las opciones son un sello por compra, puntos por monto o una "visita" con fuente `commerce`.
- **Devolución después de acreditar:** se registra `commerce.order.refunded` para que la integración pueda revertir. La reversión se define junto con la integración.

---

## 9. Seguridad y datos personales

**Multi-tenant:**
- **Panel:** toda lectura y escritura va por `{ id, businessId }` con el negocio activo de la sesión. Un id de otro negocio responde 404, igual que uno inexistente. Hay tests por cada ruta con dos negocios.
- **Rutas públicas:** resuelven la tienda por subdominio y buscan el pedido **por hash del token y por tienda**. Un token de la tienda A en la tienda B → 404.

**Sin enumeración:**
- los ids son UUID;
- el número público (#1043) nunca sirve para buscar desde afuera;
- el seguimiento solo funciona con el token;
- las respuestas de error no distinguen "no existe" de "no es tuyo".

**Validación de transiciones:** solo en el servidor, con la tabla de la máquina de estados (§4.3), el rol (§4.4) y el estado de origen (§4.4).

**Datos personales del comprador:**
- solo se piden nombre, celular, email opcional y dirección (si es delivery);
- solo los ven los miembros del negocio; `VIEWER` los ve enmascarados;
- **nunca** van a logs: se registra el hash del destinatario, como ya hace `MessagingService`;
- la exportación queda solo para el dueño.

**Conservación (D5, propuesta inicial sujeta a revisión legal):** cada clase de dato tiene su plazo, y se anonimiza por separado:

| Clase | Ejemplos | Propuesta |
|---|---|---|
| Contacto del comprador | nombre, celular, email | Anonimizar a los **24 meses** del pedido |
| Dirección de entrega | texto, referencia, coordenadas | Anonimizar a los **24 meses**; las coordenadas se pueden redondear antes (decidir con legal) |
| Notas libres | notas al comercio y al repartidor | Igual que el contacto: pueden contener datos personales |
| Pedido y montos | líneas, totales, impuestos, fechas | Se conservan (obligaciones contables y fiscales; plazo exacto a definir con asesoría) |
| Pagos y devoluciones | intentos, ids del proveedor, webhooks, devoluciones | Se conservan para conciliación y reclamos (plazo a definir) |
| Auditoría | `CommerceOrderEvent`, `AuditLog` | Se conservan; los datos personales que contengan se reemplazan por referencias |
| Solicitudes y arrepentimiento | `CommerceOrderRequest`, comprobantes | Se conservan mientras haya plazo de reclamo (a definir) |

**Cómo se anonimiza:**
- un job por lotes reemplaza los campos personales por valores neutros (`"Cliente"`, null), marca `pii_anonymized_at` y registra cuántos pedidos tocó, sin listar datos;
- es idempotente;
- nunca toca pedidos con un reclamo, devolución o solicitud abierta (quedan retenidos hasta que se cierran);
- los montos, las líneas y los ids del proveedor quedan intactos, así que las conciliaciones y devoluciones siguen funcionando.

**Abuso:**
- limitador por IP en `quote`, `preview`, `place` y `track`;
- máximo 3 pedidos pendientes por celular y tienda;
- honeypot. Si aparece abuso real, Cloudflare Turnstile.

**Contenido:** las notas y referencias son texto plano, con longitud máxima, sin HTML y escapadas en el panel, el email y WhatsApp.

**Auditoría:** cada acción de staff queda en `CommerceOrderEvent`, con usuario y motivo; las sensibles (cancelar cobrado, devolución, pausa) también en `AuditLog`.

---

## 10. Observabilidad, reconciliación y recuperación

**Registro:**
- logs estructurados con `orderId`, `storeId` y `event`, sin datos personales;
- contadores: pedidos creados o rechazados por motivo (`PRICE_CHANGED`, `OUT_OF_STOCK`, `CLOSED`, `NOT_COVERED`), tiempo a aceptar, vencidos, notificaciones fallidas.

**Job de reconciliación**, cada minuto con BullMQ; cada paso es idempotente y por lotes:
1. Vence pedidos y reservas con `expires_at` pasado.
2. Pagos `PENDING` con más de 10 min: consulta `getPayment()` al proveedor (por si el webhook no llegó).
3. Invariantes:
   - reserva `ACTIVE` de un pedido final → liberar;
   - pedido `PAID` final no completado → `REFUND_REQUIRED`;
   - `COMPLETED` sin `PAID` → alerta.
4. Notificaciones `FAILED` reintentables cuyo `next_attempt_at` ya pasó → reintento. Las agotadas quedan visibles en el detalle del pedido ("No pudimos avisarle al comprador por email").
5. Alertas de pedidos sin atender.

**Vista para administradores de Flikker:** "Pedidos con problemas" (`needs_attention`), por negocio, sin ver los datos personales completos.

**Recuperación:**
- Cualquier operación interrumpida se retoma con su clave de idempotencia (checkout), su versión (transiciones), su `provider_event_id` (webhooks) o su `dedupe_key` (notificaciones).
- No hay pasos que requieran intervención manual en la base.

---

## 11. Casos excepcionales

| Caso | Qué pasa |
|---|---|
| Doble clic en "Confirmar" o la red se corta después del commit | Misma `Idempotency-Key` → el mismo pedido |
| Dos personas compran la última unidad al mismo tiempo | La escritura condicional deja pasar a una; la otra recibe `OUT_OF_STOCK` sin pedido |
| El precio cambia entre el preview y la confirmación | `409 PRICE_CHANGED`; se muestra el total nuevo; no se crea nada |
| Se agota un adicional durante el checkout | `quoteSelection` falla en esa línea → el comprador corrige |
| El comercio cierra (horario) o pausa pedidos durante el checkout | `409 STORE_CLOSED` o `ORDERS_PAUSED`, con el horario de reapertura |
| La dirección queda fuera de cobertura porque se desactivó la zona | `NOT_COVERED` al confirmar; se ofrece retiro |
| Se alcanza la capacidad (`maxConcurrentOrders`) | "El comercio tiene muchos pedidos ahora; probá en unos minutos" |
| El webhook llega dos veces o desordenado | `provider_event_id` único + consulta al proveedor = estado real |
| Se paga después de vencido o cancelado | El pedido no revive; `REFUND_REQUIRED` + alerta |
| El monto pagado no coincide | `AMOUNT_MISMATCH`, no avanza, alerta |
| El comercio no responde un pedido **no cobrado** | Alerta a los 5 min; vence a los 20 (configurable, D3); se libera el stock y se avisa al comprador |
| El comercio no responde un pedido **cobrado** | No vence ni se cancela solo: `PAID_UNANSWERED`, alertas que escalan y opción del comprador de pedir la cancelación con devolución (D3) |
| El comprador cancela mientras el pago online está "en proceso" | Se espera la respuesta del proveedor (o la reconciliación) antes de cerrar; si se aprueba, pasa a `REFUND_REQUIRED` (D6) |
| Solicitud de arrepentimiento fuera de plazo o de un producto exceptuado | Se recibe igual, con comprobante; el sistema solo informa, decide una persona del comercio (§4.6) |
| Dos personas reclaman la misma compra de invitado | El código va solo al celular del pedido y la vinculación es condicional: gana una sola (D4) |
| Dos personas del staff tocan el mismo pedido | Bloqueo optimista: el segundo ve "Este pedido cambió" |
| El dueño cambia o archiva un producto con pedidos | Los pedidos no cambian (snapshot) |
| Se edita una zona o su costo con pedidos en curso | Los pedidos conservan la zona y el costo de su snapshot |
| La API se reinicia con pedidos pendientes | Los vencimientos son por fecha en la base; el siguiente barrido los resuelve |
| No hay Redis | Sin SSE entre instancias ni jobs programados: el panel consulta cada 15 s y el barrido corre en cada checkout y en cada lectura de la bandeja |
| WhatsApp caído | Commerce sigue: seguimiento + email; el WhatsApp se reintenta por el outbox sin duplicar |
| El comprador pierde el enlace | Está en el email; sin email, el comercio lo encuentra por número y nombre y le reenvía el enlace (se genera uno nuevo y el anterior deja de valer) |
| Pedido de un negocio suspendido o dado de baja | No se puede comprar (C2.4 ya bloquea la tienda); los pedidos en curso se siguen pudiendo cerrar desde el panel |

---

## 12. Tests

**Unitarios (puros):**
- máquina de estados: todas las transiciones válidas e inválidas por rol, y las reglas que unen pedido y pago;
- `lineKey` y fusión de líneas del carrito;
- cálculo del preview: mínimos, envío gratis y redondeos en Decimal;
- vencimientos;
- plantillas de notificación (sin datos de más).

**Integración (API, base local `flikker_ci_c2`):**
- carrito: precios cambiados, productos archivados o pausados, variantes y adicionales agotados, límites;
- checkout:
  - horario y fechas cerradas;
  - cobertura (barrio cubierto, no cubierto, punto a confirmar);
  - mínimos y capacidad;
  - consentimiento promocional desmarcado y marcado (evento con versión);
  - Mi Flikker con y sin sesión;
- `place`:
  - idempotencia (misma clave, clave con otro contenido);
  - `PRICE_CHANGED`;
  - **concurrencia**: 20 compras simultáneas de 5 unidades → exactamente 5 pedidos y stock en 0, nunca negativo;
- reservas: vencimiento, liberación única ante cancelación + vencimiento simultáneos, barrido sin Redis;
- transiciones:
  - permisos por rol;
  - bloqueo optimista;
  - doble clic;
  - cancelar cobrado → `REFUND_REQUIRED`;
- pagos simulados: aprobado, rechazado, pendiente, webhook repetido, desordenado, tardío, monto distinto, firma inválida;
- notificaciones: una por evento aunque la transición o el job se repitan; fallas y reintentos; sin WhatsApp;
- fidelización: `completed` una sola vez; nada por cancelado, rechazado o sin pagar;
- multi-tenant: cada ruta con dos negocios; token de otra tienda → 404; números secuenciales inútiles desde afuera;
- snapshot: cambiar o archivar producto, opción y zona después del pedido → el pedido no cambia;
- tienda sin productos con stock controlado y tienda con 150 productos.

**Web (Jest):** estado del carrito y persistencia, mensajes de cambio de precio, contrato de las respuestas nuevas.

**Visuales (Playwright + axe)**, con la cafetería y la tienda de productos físicos, en escritorio y celular:
1. Agregar con variante y adicionales.
2. Recargar y conservar.
3. Cambiar el precio en el panel y ver el aviso en el carrito.
4. Checkout de retiro y de delivery con un barrio cubierto y otro no.
5. Pagar con el simulador.
6. Ver el pedido aparecer en el panel en tiempo real.
7. Aceptar → preparar → listo → entregado.
8. Seguimiento del comprador actualizándose.
9. Cancelar.
10. Pausar pedidos.

Todo sin errores de accesibilidad ni desbordes, y con la suite completa, el typecheck y el lint al final de cada fase.

---

## 13. División por fases

| Fase | Entrega | Migración | Lo que **no** hace |
|---|---|---|---|
| **C3.1 Carrito** | `cart/quote`; carrito en `localStorage` (panel lateral u hoja); botón "Agregar" en el producto; avisos de precio y disponibilidad | — | No crea pedidos ni reserva stock |
| **C3.2 Checkout** | Página de checkout; `checkout/preview` (modalidad, horario, cobertura, envío, mínimos, capacidad); consentimiento promocional separado; recuadro opcional de Mi Flikker | `ConsentSource.COMMERCE_CHECKOUT` | "Confirmar pedido" visible pero deshabilitado hasta C3.3 |
| **C3.3 Motor de pedidos + Pedidos** | Modelo completo; `place` con idempotencia y reservas; máquina de estados; proveedor de pago simulado y pago offline; Commerce → Pedidos (bandeja, detalle, acciones, pausa); vencimientos | `commerce_orders` | Sin notificaciones externas (solo la bandeja, que se refresca) |
| **C3.4 Notificaciones y seguimiento** | Outbox; SSE + respaldo por consulta; sonido; email operativo y al comprador; WhatsApp opcional; alertas de pedidos sin atender; página de seguimiento; suscripción push preparada | `commerce_order_notifications` | Push sin enviar hasta tu OK |
| **C3.5 Pruebas completas y cierre** | Recorridos punta a punta; casos excepcionales de §11; reconciliación; vista "Pedidos con problemas"; evento de fidelización con `claimOnce`; checklist de preparación para publicar; registro de webhooks listo para C4 | `commerce_payment_events` | Sin Mercado Pago real, sin publicar tiendas |

Cada fase termina con commits locales chicos, la suite completa, typecheck, lint, capturas e informe, como en C2.

---

## 14. Decisiones aprobadas (2026-11-16)

| # | Decisión | Dónde impacta |
|---|---|---|
| D1 | Pago al retirar o recibir, **configurable por comercio y por modalidad**. Un pedido en efectivo no está pagado al crearse; solo un usuario autorizado confirma el cobro, con auditoría. Operación y pago, independientes | `payment_methods` (§4.1), §4.3, §4.4, §7 |
| D2 | Pedidos programados **fuera de C3**, sin impedir agregarlos | `requested_for` reservado (§4.1) |
| D3 | Alerta a los 5 min, vencimiento sugerido a los 20, **configurables por negocio**. Un pedido cobrado nunca vence ni se cancela solo. Se respetan horarios y pausas | §4.1, §4.3, §11 |
| D4 | Compra sin sesión siempre posible. Recompensas solo con identidad verificada de Mi Flikker. Reclamo posterior con código al celular del pedido, sin apropiaciones ni créditos dobles | `CommerceOrderClaim` (§4.1), §8 |
| D5 | 24 meses como propuesta inicial para datos personales operativos, **sujeto a revisión legal**. Clases de datos con plazos separados y anonimización segura | §9 |
| D6 | El comprador cancela solo antes de la aceptación, si el estado del pago lo permite; después, **solicita** cancelación o devolución. Derecho de arrepentimiento con botón visible (reforma vigente desde el 1/1/2027, a confirmar con legal). Ninguna regla elimina derechos del consumidor | `CommerceOrderRequest` (§4.1), §4.3, §4.6 |

**Para revisión legal antes de publicar tiendas que vendan:** cómo aplicar las excepciones del derecho de arrepentimiento a cada rubro (la norma ya está confirmada: §4.6), plazos de conservación por clase de dato (§9), textos de consentimiento del checkout (versión `commerce-checkout-2026-11-v1`) y las obligaciones de las resoluciones Mercosur 17/26 y 31/26 citadas por el MEF (datos mínimos del proveedor, resumen previo, reclamos en línea).

---

## 15. C3.5 — Integración, resiliencia y preparación para Mercado Pago (implementado)

Todo lo de esta sección está implementado y probado **localmente** (Postgres en Docker, proveedor de pagos y mailer simulados). Nada se publicó ni se migró en producción. Estado de lanzamiento: [commerce-launch-readiness.md](commerce-launch-readiness.md).

### 15.1 Seguimiento después de despublicar

| Situación | Seguimiento | Solicitudes y cancelación |
|---|---|---|
| Tienda despublicada (`CONFIGURED_UNPUBLISHED`), pausada o con Commerce apagado (`DISABLED`) | Funciona igual, en una página neutra **sin el marco de la tienda** (que ya no es pública) ni enlaces a ella | Siguen funcionando: el comercio sigue teniendo obligaciones con pedidos ya hechos |
| Negocio suspendido o inactivo | **Solo lectura**: se ve el pedido y el contacto del comercio (`readOnly: true`, sin acciones) | 409 `STORE_UNAVAILABLE`, con el mensaje de contactar al comercio por sus datos |
| Negocio eliminado | Sus pedidos se borran en cascada: 404 | — |

La tienda despublicada no recibe pedidos nuevos (404 en `place`). El token, inválido o de otra tienda, sigue respondiendo igual que uno inexistente.

### 15.2 `COMMERCE_TRACKING_SECRET`: configuración, rotación y recuperación

- **Configuración:** variable de entorno de la API, **32 caracteres o más**, aleatoria (p. ej. `openssl rand -base64 48`). Se guarda en el gestor de secretos del entorno (Railway), nunca en el repo.
- **Falla segura:** si falta (o es corta) en `NODE_ENV=production`, **la API arranca igual**. El worker deja una advertencia en el log. Los pedidos se crean **sin** enlace (`trackingToken: null`, sin hash), los avisos al comprador se omiten (`SKIPPED TRACKING_UNAVAILABLE`), el seguimiento responde **503 `TRACKING_UNAVAILABLE`** y el resto de Flikker y el panel siguen funcionando. Fuera de producción se usa una clave derivada de desarrollo.
- **Habilitar seguimiento real** exige configurar la clave; es un ítem de la checklist de lanzamiento.
- **Rotación** (si se filtró o por política):
  1. cambiar la variable y reiniciar la API: los enlaces viejos dejan de valer (404);
  2. un admin de plataforma ejecuta `POST /platform/commerce/tracking/rehash`: recalcula el hash de los pedidos vigentes con la clave nueva, por lotes, auditado por negocio (`COMMERCE_TRACKING_LINKS_REHASHED`);
  3. los compradores con email recuperan el enlace con "Recuperar mi enlace" en la página de seguimiento (número de pedido + teléfono o email; el enlace nuevo va solo al email del pedido). El resto lo pide al comercio, que lo reenvía desde el panel (*Enlace nuevo*) **después de verificar** que quien pide es el comprador.
- **Recuperación de la clave perdida:** equivale a una rotación. No hay forma de reconstruir los enlaces viejos (solo se guarda el hash), y está bien que así sea.

### 15.3 Compradores sin email

- La confirmación muestra **"Tu comprobante"**: el enlace privado completo, *Copiar enlace*, *Descargar comprobante* (texto con número, fecha, total, pago, modalidad, enlace, teléfono del comercio y cómo recuperarlo) e *Imprimir*. Si el seguimiento está apagado, lo dice y no muestra enlaces rotos.
- **Recuperación solo por teléfono: asistida, sin verificación simulada.** Flikker no envía SMS ni WhatsApp todavía, así que el comprador le escribe al comercio con su número de pedido. El comercio verifica (nombre, qué pidió, teléfono) y genera un enlace nuevo desde el panel; el anterior deja de valer.
- **Integración futura:** OTP por SMS/WhatsApp al **teléfono del pedido** (nunca a uno que escriba quien pide), con los mismos límites que el reclamo de Mi Flikker (§8): 5 intentos, vencimiento en 10 min y límite por IP y por pedido. Va a usar el proveedor de mensajería de Intelligence (`MessagingService`) cuando tenga envío real autorizado.

### 15.4 Orden de los avisos

- Cada evento del outbox tiene una **secuencia global creciente** (`seq`). Cada aviso hereda la de su evento (`event_seq`; los existentes se completaron en la migración).
- **Orden por pedido:** el sender no toma un aviso si hay otro **anterior del mismo pedido** todavía `PENDING`/`FAILED`/`SENDING`. Pedidos distintos no se bloquean entre sí.
- **Obsoletos:** un aviso de avance (`ORDER_ACCEPTED`, `ORDER_READY`, `ORDER_OUT_FOR_DELIVERY`) cuyo pedido ya se cerró (cancelado, rechazado, vencido) se marca `SKIPPED SUPERSEDED`: el comprador nunca recibe "aceptado" después de "cancelado". Los de cierre y los recibos de solicitudes siempre salen.
- **Idempotencia:** la clave de envío es el id del aviso (`idempotencyKey`), un aviso por (evento, plantilla) y el invariante `DUPLICATE_SENT_NOTIFICATION` lo verifica.
- **Riesgo residual (aceptado):**
  - un aviso `DEAD` deja de bloquear a los siguientes (para no trabar el pedido para siempre), así que, si un admin lo reintenta, puede llegar después de uno posterior;
  - si el proveedor de email acepta un envío y la API cae antes de marcarlo `SENT`, al vencer el arrendamiento se reintenta con la misma clave de idempotencia; si el proveedor no deduplica por esa clave, el comprador podría recibirlo dos veces;
  - el orden de **entrega** en la casilla del comprador depende del proveedor.

### 15.5 Estados de delivery

`ACCEPTED → PREPARING → READY_FOR_DELIVERY ("Listo para salir") → OUT_FOR_DELIVERY ("En camino") → DELIVERED`. `DISPATCH` se permite desde `ACCEPTED`, `PREPARING` o `READY_FOR_DELIVERY` (un local sin cocina no está obligado a pasar por todos). "Listo para salir" no le manda email al comprador; "En camino" sí. Sin GPS ni flota.

La base garantiza coherencia aunque el código fallara (migración `20261220090100_commerce_status_consistency`):

- `READY_FOR_PICKUP` y `PICKED_UP` solo valen para retiro, y `READY_FOR_DELIVERY`, `OUT_FOR_DELIVERY` y `DELIVERED` solo para delivery;
- `COMPLETED` exige pago `PAID`, `REFUND_PENDING` o `REFUNDED`.

### 15.6 Conciliación de pagos (simulada, lista para C4)

- **El proveedor es la fuente de verdad, nunca el aviso.** `handleNotice` guarda el aviso en `commerce_payment_events` (único por `provider + providerEventId`, con hash del cuerpo y sin el cuerpo). Después **consulta** `getPayment` y aplica el resultado con `OrderPaymentsService.applyProviderResult`, el mismo camino que ya trataba montos distintos, pagos tardíos y duplicados.
- **Conciliación periódica** (cada 30 s en el worker): pagos `PENDING`/`PROCESSING` de más de 2 min con consulta vencida, y avisos sin procesar de más de 1 min. Espera creciente: 1, 2, 4… hasta 60 min. A los 12 intentos el pedido queda `PAYMENT_STUCK` para revisión.
- **Casos cubiertos por tests:**

  | Caso | Resultado |
  |---|---|
  | Aviso duplicado | `DUPLICATE_NOTICE`, nada cambia |
  | Pago aprobado tarde | Se aplica una vez |
  | Pagado después de vencer | `PAID_AFTER_CLOSE` y `REFUND_PENDING`; **el pedido no se reabre** y el stock no vuelve a tomarse |
  | Proveedor caído al recibir el aviso | Queda pendiente; lo retoma una instancia nueva tras un reinicio |
  | Rechazado | El pedido vence normalmente |
  | Respuesta ambigua o de otro pedido (`externalReference` distinto) | No avanza, `PAYMENT_UNKNOWN` una sola vez |
  | Devolución | Queda pendiente y después registrada a mano |

- **Ningún aviso reactiva un pedido cancelado o vencido:** lo garantiza el motor (transiciones condicionales) y lo verifica el invariante `PAID_ON_CLOSED_ORDER`.

### 15.7 Integridad y "Pedidos con problemas" (Flikker admin)

- **`/platform/commerce`** (solo admins de plataforma) muestra salud del motor (outbox pendiente y atraso, eventos agotados, avisos 24 h), invariantes y grupos de problemas:
  - pagos demorados;
  - cobrados sin respuesta;
  - pagos a revisar;
  - outbox `DEAD`;
  - avisos `DEAD`;
  - devoluciones pendientes;
  - reservas o estados inconsistentes;
  - solicitudes sin responder hace más de 24 h.

  Solo muestra ids, números y motivos, sin datos del comprador.
- **Reparaciones:** son explícitas (con confirmación), auditadas e idempotentes, y **siempre pasan por el motor**:

  | Reparación | Qué hace |
  |---|---|
  | Reintentar aviso | `DEAD → PENDING`; respeta orden y obsoletos |
  | Reprocesar evento | Requeue del outbox; efectos idempotentes |
  | Consultar al proveedor | Lo decide el proveedor |
  | Barrer la tienda | Vencimientos y reservas huérfanas |

  Lo que decide el comercio (aceptar, devolver, responder) **no** tiene botón de admin.
- **Invariantes** (`GET /platform/commerce/integrity`):
  - `COMPLETED_WITHOUT_PAYMENT`;
  - `ACTIVE_RESERVATION_ON_CLOSED_ORDER`;
  - `ACTIVE_RESERVATION_AFTER_ACCEPTANCE`;
  - `RESERVATION_ON_TEST_ORDER`;
  - `PAID_ON_CLOSED_ORDER`;
  - `PENDING_WITHOUT_EXPIRY`;
  - `FULFILLMENT_STATUS_MISMATCH`;
  - `DUPLICATE_SENT_NOTIFICATION`.

  Cada suite de integración de C3.5 termina verificando que no hay ninguna.
- **Poda horaria:**
  - outbox despachado de más de 30 días;
  - claves de idempotencia de más de 7 días;
  - alertas gestionadas de más de 90 días;
  - avisos de pago procesados de más de 180 días.

  El historial de pedidos (`commerce_order_events`) no se poda.
- **Procedimientos de recuperación:**
  1. Si la API o los workers se reiniciaron, no hay que hacer nada. Los arrendamientos vencen (60 s) y otro worker retoma; la conciliación retoma desde la base.
  2. Si hay eventos `DEAD`, ver el error en la vista, corregir la causa y reprocesar.
  3. Si hay avisos `DEAD` por un proveedor de email caído, reintentar cuando vuelva.
  4. Si hay invariantes rotas, no corregir a mano en SQL. Identificar el pedido, barrer la tienda y, si sigue, escalar como bug.

### 15.8 Fidelización: contrato para el consumidor

Lo consume Flikker Pass, que todavía no acredita nada. Probado con un consumidor simulado.

- **`order_completed`** lleva:
  - `loyalty.eligible`, solo para pedidos reales, completados y pagados, con `customerId` o `flikkerAccountId` verificado;
  - `claimKey = commerce_order_reward:<orderId>` y `reversalKey`;
  - `localDay`, el día local de la tienda en que se completó.
- **Una vez:** el consumidor reclama `DomainEvent(eventType, entityId)` antes de acreditar. Procesar el evento dos veces no acredita dos veces.
- **Reversión:** `refund_required` o `refund_completed` llevan el mismo bloque. Se revierte una vez, y solo si se había acreditado.
- **Tienda versus local:** si ese `localDay` el cliente ya tiene una `Visit` presencial en el negocio, el pedido no suma de nuevo. Regla propuesta, a confirmar en la integración.
- **Vincular invitados:** sin cookies entre dominios. La tienda vive en `*.flikker.app` y Mi Flikker en otro origen, así que el vínculo se hace con el reclamo por código al celular del pedido (§8, D4), iniciado desde la página de seguimiento. Nunca leyendo una sesión de otro dominio ni pasando tokens por URL.

### 15.9 Rendimiento (medición local)

Medido en el test "rendimiento local" (Postgres en Docker, misma máquina; orientativo, no un benchmark):

| Medición | Resultado |
|---|---|
| Colocar un pedido (cotización + transacción), secuencial | p50 29 ms · p95 36 ms |
| 20 pedidos a la vez, misma tienda | 472 ms en total (se serializan en la fila de la tienda: ~40 pedidos/s por tienda) · pico de 10 conexiones |
| Carrito de 30 líneas | 88 ms |
| Lista del panel (`GET /commerce/orders`, incluye barrido de vencimientos) | p50 17 ms · p95 26 ms |
| Outbox | ~10 ms por evento (51 eventos en 0,5 s, incluye avisos) |

Las consultas calientes tienen un índice que las sirve:

- lista del panel;
- claims de outbox y de avisos;
- conciliación;
- barrido de vencimientos.

El plan se verificó con seqscan apagado. Con pocas filas Postgres elige seqscan aunque exista el índice.

Mejoras posteriores (no bloqueantes):

- un índice `(store_id, status, placed_at)` para tiendas con miles de pedidos;
- las fotos ya se sirven redimensionadas desde Storage (C2);
- el SSE consulta cada 2 s por conexión abierta; con muchos paneles abiertos conviene LISTEN/NOTIFY o Redis.

### 15.10 Seguridad (probado)

- Otro comercio no ve el pedido (404) ni puede pedir sobre él con un token de otra tienda (404).
- Las rutas públicas no exponen acciones del comercio (404).
- El token y los datos del comprador no aparecen en ningún log durante colocación, seguimiento, envío y conciliación.
- El proveedor simulado no se puede construir en producción.
- El mailer es simulado salvo configuración explícita; tampoco hay emails reales en producción por defecto.
- Los endpoints de demostración siguen detrás de `PublicCartEnabledGuard` y de la vista previa autenticada.
- La consistencia de estados la garantizan los CHECK de la base y los invariantes.
