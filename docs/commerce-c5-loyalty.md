# Flikker Commerce — C5: compras online dentro de la fidelización

Estado: **diseño**, sin implementación. Rama local `commerce/c1`. Fecha: 2026-11-22.

Antecedentes:
- [commerce-c3-design.md](commerce-c3-design.md): §8 y §15.8 dejaron preparado el contrato de fidelización (`order_completed` con `loyalty.eligible`, `claimKey`, `reversalKey` y `localDay`) y el reclamo de compras de invitado (D4).
- [commerce-c4-mercadopago.md](commerce-c4-mercadopago.md): Mercado Pago queda **aplazado** (roadmap en [commerce-launch-readiness.md](commerce-launch-readiness.md) §0).

**Objetivo:** que una compra online y una visita al local sumen en el mismo programa de fidelización del comercio, sin duplicar clientes ni recompensas, y que el cliente vea sus compras en Mi Flikker.

**Fuera de C5:**
- descuentos, promociones y canjes de recompensas dentro del checkout (C6);
- analytics comerciales (C7);
- Intelligence y Autopilot (C8);
- Mercado Pago (C4.2–C4.5).

---

## 1. Inventario: qué existe y qué se reutiliza

### 1.1 Identidad

| Pieza | Qué hace hoy | Uso en C5 |
|---|---|---|
| `Customer` | Cliente **por negocio** (`businessId`, `phoneE164`, `origin`). `flikkerAccountId` se completa solo con teléfono probado por OTP | El pedido apunta a este `Customer`; `origin = 'commerce'` cuando lo crea una compra |
| `FlikkerAccount` | Identidad **global** del cliente; `phoneE164` único | Identidad del comprador logueado |
| `FlikkerAccountVerification` | OTP por WhatsApp: código hasheado, TTL, intentos y espera entre reenvíos | Se reutiliza tal cual para el login desde la tienda y para el reclamo |
| `FlikkerAccountSession` + cookie `flk_account` | Sesión de Mi Flikker, 30 días. Cookie host-only (sin `Domain`) en el host central | **No se comparte** con las tiendas (§2) |
| `FlikkerAccountService.linkExistingCustomers` / `syncLinkedCustomers` | Vincula los `Customer` del teléfono **ya probado** por OTP, con coincidencia exacta | Misma regla al resolver el `Customer` de un comprador logueado (§3.2) |
| `CustomerSession` (`flk_cs`) | Sesión del check-in, por negocio | Sin cambios |
| Proxy web (`proxy.ts`) | En `{sub}.flikker.uy` **borra todas las cookies** entrantes y reescribe a `/tienda/{sub}` | Se habilita **una sola** cookie propia de la tienda, por nombre (§2.3) |

### 1.2 Fidelización

| Pieza | Qué hace hoy | Uso en C5 |
|---|---|---|
| **Flikker Pass** = tarjeta de sellos (`RetentionSettings.rewardGoalsEnabled` + `RetentionIncentiveDefinition.rewardGoalEligible`) | `CustomerRewardGoal`: progreso = visitas desde `activatedAt` + sellos bonus. Desbloqueo con transición guardada `ACTIVE→UNLOCKED`; emite una `BenefitParticipation` | **Lo que acredita una compra online:** un sello |
| `RewardGoalBonusStamp` | Sello extra que **no** es una visita falsa. Hoy tiene 2 causas exclusivas (`feedbackId`, `returnChallengeId`), cada una `@unique`, con el CHECK `bonus_stamp_one_cause` | Se agrega una **tercera causa**: la compra online (§5) |
| `computeGoalProgress` (`reward-goal-progress.ts`) | La aritmética del progreso, en un solo lugar | Sin cambios en la aritmética: solo cambia **qué sellos bonus se cuentan** (§4.4) |
| `RewardGoalOrchestratorService.afterVisit` | Tras una visita: evalúa el desbloqueo o crea una tarjeta nueva | Equivalente nuevo `afterCommerceStamp` (§4.3) |
| `Benefit` / `BenefitParticipation` (`BenefitIssuanceSource`) | Catálogo y emisiones con código de canje | Solo lectura en C5; los canjes en la compra son C6 |
| `Mission` / `CustomerMission` | Progreso derivado **contando `Visit`** | **No** suman compras en C5 (§4.6) |
| `ReturnChallenge`, sorteos, regalo de bienvenida | Atados al check-in | Sin cambios |
| **Puntos** | **No existen en Flikker** (el schema lo aclara: "NOT a points/currency ledger") | **No se construyen en C5.** Si se quieren, son un módulo nuevo con decisión propia |

### 1.3 Commerce

| Pieza | Qué hace hoy | Uso en C5 |
|---|---|---|
| `CommerceOrder.customerId` / `flikkerAccountId` | Existen; hoy **siempre null** (no hay login en la tienda) | Se completan con identidad verificada (§3) |
| `order_completed` / `refund_required` / `refund_completed` (outbox) | Llevan `loyalty.eligible`, `claimKey`, `reversalKey` y `localDay`. Hoy solo hay un consumidor simulado en tests | El consumidor real (§4) |
| `DomainEventClaimService.claimOnce` + `DomainEvent @@unique(eventType, entityId)` | Idempotencia de "procesar una vez" | Primera barrera de idempotencia (§6) |
| Seguimiento con token (C3.4) | Token = HMAC(secreto, id + versión); en la base solo el hash | Punto de partida del reclamo de invitado (§3.4) y enlace desde Mi Flikker |
| `quoteSelection()` / cotización en el servidor | Precios, stock, horarios y mínimos siempre recalculados | "Repetir compra" (§7.3) |
| Devoluciones | Solo **totales**: `REFUND_PENDING` → `REFUNDED`. No hay montos parciales en C3 | La reversión (§8) contempla parciales para cuando existan (C4.4/C6) |

### 1.4 Panel del comercio

- `customers/loyalty/customer-overview.service.ts` (detalle y actividad del cliente) y `loyalty-program.controller.ts` (Programa → Historial): el historial combinado sale de acá (§9).

---

## 2. Autenticación entre Mi Flikker y las tiendas

### 2.1 Problema

- Mi Flikker vive en el host central (`WEB_BASE_URL`), con la cookie host-only `flk_account`.
- Las tiendas viven en `{sub}.flikker.uy` y el proxy les borra todas las cookies.
- Una cookie con `Domain=.flikker.uy` llegaría a **todas** las tiendas: cualquier tienda podría leer la sesión global del cliente. **Prohibido.**

### 2.2 Decisión: sesión propia por tienda, emitida por Mi Flikker

La tienda nunca ve la sesión global. Recibe una **sesión de comprador limitada a esa tienda** (`CommerceBuyerSession`). Solo sirve para:
- prellenar el checkout;
- vincular el pedido con la cuenta;
- ver las compras propias **en esa tienda**.

Dos formas de obtenerla, las dos con el OTP que ya existe:

**A. Código por WhatsApp dentro de la tienda (C5.2).** No cruza dominios.
1. En el checkout, "Ingresá con Mi Flikker" → el comprador escribe su celular.
2. `POST /public/commerce/buyer/verify/start`: reutiliza `FlikkerAccountVerification` (mismos límites: TTL, 5 intentos, espera entre reenvíos), más un límite por IP y por tienda.
3. `POST /public/commerce/buyer/verify/confirm` → crea o obtiene la `FlikkerAccount` y emite una `CommerceBuyerSession` de esa tienda.

**B. "Continuar con Mi Flikker" para quien ya tiene la sesión abierta (C5.3).** Código de autorización de un solo uso + PKCE, el mismo patrón que el OAuth de C4.1, pero con Mi Flikker como emisor:
1. La tienda (route handler del servidor) genera `state` y `code_verifier`. Los guarda en la cookie `flk_store_auth` (host-only del subdominio, httpOnly, `SameSite=Lax`, `Path=/cuenta`, 10 min). Redirige a `WEB_BASE_URL/mi-flikker/conectar?tienda={sub}&state=…&code_challenge=…`.
2. Mi Flikker resuelve la tienda **por subdominio en el servidor**. La URL de vuelta se **deriva** del subdominio (`https://{sub}.{COMMERCE_STORE_DOMAIN}/cuenta/vuelta`); nunca se acepta como parámetro, así que no hay redirección abierta. Una tienda que no está activa → error.
3. Sin sesión de Mi Flikker → login por OTP (existente). Con sesión → pantalla de consentimiento: "Continuar en *Panadería Sol* como +598 9•• ••• 988". Se comparten nombre, celular y las compras **en esa tienda**.
4. La API emite un código: 32 bytes; en la base solo el hash; 60 s; un uso; atado a cuenta + tienda + `code_challenge`.
5. Vuelta a la tienda: el route handler del servidor verifica el `state` contra la cookie, canjea `code + code_verifier` en la API y recibe la sesión. Como en C4.1, el código nunca llega al documento del navegador. Redirige 303 sin parámetros.

**La cookie de la tienda:** `flk_store_session` es host-only del subdominio (sin `Domain`), con `httpOnly`, `Secure`, `SameSite=Lax` y 30 días. El token es opaco; en la base solo el hash.

### 2.3 Cambio en el proxy

- En hosts de tienda, el proxy deja de borrar **todas** las cookies: conserva **solo** `flk_store_session` y `flk_store_auth`, por nombre exacto. El resto (`flk_account`, sesión del panel, `flk_cs`) se sigue borrando.
- Como son host-only, una tienda nunca recibe la cookie de otra tienda.

### 2.4 Cierre de sesión y revocación

- "Salir" en la tienda revoca esa `CommerceBuyerSession`.
- Desde Mi Flikker → Cuenta → "Tiendas conectadas": lista las sesiones activas por tienda y permite cerrarlas.
- Cerrar sesión en Mi Flikker no cierra las de las tiendas, salvo con "Cerrar todas".

---

## 3. Vinculación de pedidos y clientes

### 3.1 Principios

1. Un pedido se vincula **solo** con identidad **probada** por OTP: sesión de tienda, o reclamo verificado.
2. **Nunca** se vincula porque el teléfono escrito en el checkout coincide con un cliente. Un invitado queda con `customerId = null` y `flikkerAccountId = null` aunque su celular exista en el negocio.
3. Nunca se duplica un `Customer`: un `Customer` por `(businessId, persona probada)`.

### 3.2 Compra con sesión de tienda

En la misma transacción de la colocación (`order-placement.service.ts`):
1. Se toma `advisory_xact_lock(hash(businessId, phoneE164 de la cuenta))`, el mismo idiom del check-in.
2. Se resuelve el `Customer`:
   1. `Customer` del negocio con `flikkerAccountId = cuenta` → ese.
   2. Si no, `Customer` del negocio con `phoneE164 = teléfono de la cuenta` y `flikkerAccountId IS NULL` → se vincula a la cuenta. Es exactamente la regla de `linkExistingCustomers`: el teléfono está probado por OTP, no escrito.
   3. Si no, se crea un `Customer` con `origin = 'commerce'`, nombre del checkout y teléfono de la cuenta.
3. `order.customerId` y `order.flikkerAccountId` se completan.

**Teléfono de contacto distinto** (por ejemplo, un regalo):
- se permite como contacto del pedido (`buyerPhoneE164`);
- la identidad sigue siendo la de la cuenta;
- el pedido no se vincula a ningún `Customer` de ese otro teléfono.

### 3.3 Compra de invitado

Sin cambios respecto de C3: `customerId = null`. No se crea `Customer`, porque crearlo con un teléfono sin probar sería exactamente la vinculación por coincidencia que se prohíbe. El comercio igual ve el pedido en Pedidos con los datos de contacto.

### 3.4 Reclamar una compra de invitado (D4)

Desde la página de seguimiento: "Sumá esta compra a Mi Flikker".
1. El código se manda **solo al celular del pedido**, nunca a uno que escriba quien reclama.
2. Al confirmarlo:
   - se crea u obtiene la `FlikkerAccount` de **ese** teléfono;
   - se resuelve el `Customer` como en §3.2;
   - se vincula con una escritura condicional: `UPDATE commerce_orders SET customer_id=…, flikker_account_id=… WHERE id=:id AND customer_id IS NULL`. Si dos reclamos llegan a la vez, gana uno.
3. Si el pedido ya está `COMPLETED` y pagado, se acredita en ese momento con el mismo `claimKey` (§6). Vincular después nunca acredita dos veces.
4. Límites:
   - 5 intentos por código;
   - código de 10 min;
   - ventana de reclamo de 30 días desde `completedAt` (decisión abierta O3);
   - límite por IP y por pedido.
5. Desde Mi Flikker **no** se listan "compras con tu número para reclamar": el contacto de un regalo no es el comprador. El reclamo siempre lo inicia quien tiene el enlace de seguimiento.

---

## 4. Reglas de acreditación

### 4.1 Configuración del comercio

En Commerce → Configuración → **Fidelización**, guardado en `CommerceStore`:
- **Las compras online suman sellos:** sí o no. Por defecto **no**.
- **Monto mínimo** para sumar (opcional, en la moneda de la tienda).
- **Solo disponible si Flikker Pass está activo** (tarjeta de sellos con recompensa). Si no, la opción se muestra deshabilitada con el motivo.
- Regla fija en C5: **1 sello por pedido**. Nada de sellos por monto (decisión abierta O1).

### 4.2 Cuándo un pedido suma

Todas estas condiciones, evaluadas **en el servidor**, al procesar `order_completed`:

| Condición | Motivo |
|---|---|
| `status = COMPLETED` y `paymentStatus = PAID` | Solo completado y cobrado. Efectivo: cuando alguien autorizado confirmó el cobro |
| `test = false` | Ni pruebas ni demostración |
| Pedido con `customerId` (identidad verificada) | Invitado: no suma hasta reclamar |
| Fidelización activada en la tienda **al momento de completar** | Activarla después no acredita pedidos viejos (salvo un reclamo posterior que caiga con la opción activa) |
| Flikker Pass activo | Sin tarjeta no hay a qué sumar |
| `total ≥ monto mínimo` (si hay mínimo) | — |
| Ningún otro sello online del mismo cliente ese `localDay` | 1 sello por día y por canal online |

Nunca suman: `CANCELLED`, `REJECTED`, `EXPIRED`, `PENDING_*`, pagos `FAILED`, `REFUND_PENDING`, `REFUNDED` o `VOIDED`.

**Pruebas locales:** en una base local con la tienda en `ACTIVE`, un pedido real con efectivo, aceptado → entregado → cobrado, recorre el flujo completo sin ningún proveedor. No hace falta ninguna bandera extra.

### 4.3 Qué hace el consumidor

`CommerceLoyaltyConsumer`, en el worker del outbox, al recibir `order_completed`:
1. `claimOnce('commerce_order_reward', orderId)`. Si ya se procesó, termina.
2. Evalúa §4.2 y registra **siempre** una fila en `commerce_loyalty_credits`, también cuando no acredita (`SKIPPED`, con el motivo). Así el comercio y los tests ven por qué no sumó.
3. Si acredita, en una transacción:
   1. obtiene la tarjeta `ACTIVE` del cliente;
   2. si no tiene, aplica el motor existente (`RewardGoalEngineService.evaluate`), igual que tras una visita;
   3. si aun así no hay tarjeta, guarda `SKIPPED/NO_ACTIVE_GOAL`;
   4. crea el `RewardGoalBonusStamp` con `commerceCreditId` y `localDay`.
4. Llama a `RewardGoalUnlockService.evaluateUnlock`: la misma transición guardada y la misma emisión del premio. Si desbloquea, el aviso existente (`reward-goal-unlock-notification`) se envía igual que tras una visita.

### 4.4 Compra online y visita presencial el mismo día

Caso típico: el cliente retira el pedido en el local y escanea el QR.

**Regla:** en un mismo día local del negocio, una visita presencial y una compra online cuentan **un solo sello**.

**Cómo se aplica:** el sello online no se borra ni se crea según el orden en que lleguen. Se **excluye al contar**. Los sellos bonus con causa `commerce` cuyo `localDay` coincide con el `visitDayKey` de una `Visit` del mismo cliente y negocio no se cuentan.
- No depende de qué llegó primero (visita antes o después del pedido), ni del reintento del worker, ni de carreras.
- Las visitas y el check-in **no se tocan**.
- Se aplica en un solo helper de conteo (`countEffectiveBonusStamps`, uno puntual y uno en lote). Lo usan todos los lugares que hoy cuentan sellos bonus para el progreso:
  - `RewardGoalUnlockService.evaluateUnlock`;
  - `RewardGoalOrchestratorService.currentView`;
  - `CustomerLoyaltyRepository` (conteo en lote de la lista de clientes, `groupBy`);
  - `ReturnChallengeService` (conteo dentro de la transacción).
- Los lugares que **listan** sellos (no cuentan progreso) muestran el sello online con su etiqueta, y "no cuenta: sumó la visita del día" cuando corresponde:
  - `place-activity.service.ts` (actividad en Mi Flikker, SQL directo);
  - `loyalty-program.service.ts` (Programa → Historial);
  - `jarvis-integration.service.ts`.
- Un test de coherencia falla si alguno de los cuatro conteos difiere.
- La tarjeta del cliente muestra el desglose: "3 visitas + 1 compra online".

### 4.5 Tarjeta desbloqueada y premio

- El premio es el mismo `BenefitParticipation` de siempre (`source = REWARD_GOAL`), canjeable en el local como hoy.
- Canjearlo dentro de una compra online es C6.

### 4.6 Lo que no suma en C5

- **Misiones:** cuentan `Visit` en su ventana, y una compra online no es una visita. Si el comercio quiere que sumen, se decide en C6, con su propia configuración.
- **Desafíos de vuelta, sorteos y regalo de bienvenida:** siguen siendo del check-in.
- **Puntos:** no existen (§1.2).

---

## 5. Modelos y migraciones

Una migración aditiva, `20261222090000_commerce_loyalty`, solo local hasta tu autorización.

**`CommerceStore`** (columnas nuevas):
- `loyalty_stamps_enabled boolean NOT NULL DEFAULT false`
- `loyalty_min_total numeric(12,2) NULL`

**`commerce_buyer_sessions`** (nueva):
- `id`, `business_id`, `store_id`, `flikker_account_id`;
- `token_hash` único;
- `user_agent`, `last_seen_at`, `expires_at`, `revoked_at`, `created_at`;
- índices: `(flikker_account_id)`, `(store_id)`, `(expires_at)`.

**`commerce_buyer_auth_codes`** (nueva, para el flujo B):
- `code_hash` único;
- `store_id`, `flikker_account_id`, `code_challenge`;
- `expires_at`, `consumed_at`, `created_at`.

**`commerce_order_claims`** (nueva; el diseño de C3 D4):
- `order_id` único, `business_id`;
- `flikker_account_id` (null hasta vincular), `verification_id`;
- `status` (`PENDING_OTP | LINKED | REJECTED | EXPIRED`), `attempts`, `expires_at`, `created_at`, `linked_at`.

**`commerce_loyalty_credits`** (nueva; el libro de decisiones):

| Columna | Detalle |
|---|---|
| `id`, `business_id`, `order_id` **único**, `customer_id` | — |
| `local_day` | `YYYY-MM-DD` del negocio |
| `qualifying_total` | Total que calificó |
| `status` | `CREDITED`, `SKIPPED`, `REVERSED` |
| `skip_reason` | Lista cerrada: `GUEST`, `TEST`, `NOT_PAID`, `DISABLED`, `PASS_OFF`, `BELOW_MIN`, `SAME_DAY_ONLINE`, `NO_ACTIVE_GOAL` |
| `reward_goal_id` | Null si no hubo tarjeta |
| `reversed_at`, `reversal_reason` | — |
| `needs_review` | Lista cerrada: `REWARD_ALREADY_UNLOCKED`, `REWARD_ALREADY_REDEEMED` |
| `created_at` | — |

**`reward_goal_bonus_stamps`** (columnas nuevas):
- `commerce_credit_id` único, FK a `commerce_loyalty_credits`, `ON DELETE CASCADE`;
- `local_day` (solo para la causa `commerce`);
- el CHECK `bonus_stamp_one_cause` pasa a **exactamente una de tres causas**.

**`Customer.origin`** acepta `'commerce'`. Es un string: no hace falta migración.

**Índices extra:**
- `commerce_orders (flikker_account_id, placed_at DESC)` para Mi Flikker;
- `commerce_orders (business_id, customer_id, placed_at)` para el historial combinado.

**Multi-tenant:** toda tabla nueva lleva `business_id`. Las lecturas del panel van siempre por `{ businessId }` del negocio activo; las de Mi Flikker, por `flikker_account_id` de la sesión.

---

## 6. Idempotencia

| Riesgo | Barrera |
|---|---|
| `order_completed` procesado dos veces (reintento, worker doble) | `claimOnce('commerce_order_reward', orderId)` + `commerce_loyalty_credits.order_id` único |
| Dos sellos para el mismo crédito | `reward_goal_bonus_stamps.commerce_credit_id` único |
| Doble desbloqueo | Transición guardada `ACTIVE→UNLOCKED` existente |
| Reclamo y acreditación en paralelo | Vinculación condicional (`customer_id IS NULL`) y después el mismo `claimKey` |
| Reversión dos veces | `claimOnce('commerce_order_reward_reversal', orderId)` + transición condicional `CREDITED→REVERSED` |
| Reversión antes del crédito (eventos desordenados) | La reversión crea el crédito en `REVERSED` si no existía; el crédito posterior lo encuentra y no acredita |
| Dos `Customer` para la misma persona | Advisory lock por negocio + teléfono probado, y la resolución de §3.2 |
| Dos cuentas para el mismo teléfono | `flikker_accounts.phone_e164` único (existente) |
| Código de autorización reutilizado | Consumo atómico `updateMany … WHERE consumed_at IS NULL` |

---

## 7. Experiencia del cliente en Mi Flikker

### 7.1 Pestaña "Compras" (nueva)

- Lista de pedidos de la cuenta (`flikkerAccountId`), en todas las tiendas, del más nuevo al más viejo. Cada uno muestra:
  - tienda (nombre y logo);
  - número, fecha, estado en lenguaje claro, total, retiro o envío;
  - **"+1 sello"**, o el motivo cuando no sumó en lenguaje simple: "Sumó tu visita de ese día", "Compra menor al mínimo", "Esta tienda no suma sellos";
  - si se revirtió: "Sello descontado por devolución".
- **Detalle:** ítems, total, estado y enlace al seguimiento. La API genera el enlace con el token del pedido; Mi Flikker nunca guarda el token.
- **"Ir a la tienda":** enlace a `https://{sub}.flikker.uy`.
- **"Repetir compra":** ver §7.3.
- **Pedidos de prueba:** nunca aparecen.

### 7.2 Recompensas y lugares

- "Mis lugares y premios" ya muestra la tarjeta y los premios por negocio. Se agrega:
  - el desglose "visitas + compras online";
  - el acceso a la tienda si el negocio tiene una activa.
- Las recompensas disponibles son las mismas `BenefitParticipation` de hoy.

### 7.3 Repetir compra

1. Mi Flikker pide a la API un **código de recompra**: opaco, 10 min, un uso, atado a la tienda. Contiene solo producto, variante, opciones y cantidades; nada de datos personales ni precios.
2. Redirige a `https://{sub}.flikker.uy/carrito?recompra=…`.
3. La tienda canjea el código en el servidor. Arma el carrito y **vuelve a cotizar** con `quoteSelection()` (precios, stock, horarios y mínimos actuales).
4. Muestra lo que cambió:
   - producto ya no disponible;
   - variante agotada;
   - precio distinto;
   - opción que ya no existe.

   Nada se compra sin pasar por el checkout normal.

---

## 8. Reversión de recompensas

**Eventos:**
- `refund_required`: devolución pendiente;
- `refund_completed`: devolución confirmada;
- cancelación después de completar, si llega a existir.

Se revierte **una vez**, con `reversalKey`, y **solo si había crédito `CREDITED`**.

| Situación | Acción |
|---|---|
| Devolución **total** y la tarjeta sigue `ACTIVE` | Se borra el sello bonus (el crédito queda `REVERSED` con motivo). El progreso baja solo, porque es derivado |
| Devolución total y la tarjeta ya `UNLOCKED`, premio sin canjear | **No** se anula el premio automáticamente. Crédito `REVERSED` + `needs_review = REWARD_ALREADY_UNLOCKED` + alerta en el panel. Decide el comercio, como toda decisión de C3 |
| Devolución total y premio **canjeado** | Crédito `REVERSED` + `needs_review = REWARD_ALREADY_REDEEMED`, solo informativo |
| Devolución **parcial** (cuando exista: C4.4/C6) | Se recalcula `total pagado − devuelto`. Si queda por debajo del mínimo, o en 0, se revierte como total; si no, el sello se mantiene |
| Sello excluido por visita el mismo día | Igual se marca `REVERSED`; no cambia el progreso efectivo |
| Devolución antes de que se procese el crédito | Ver §6: la reversión gana |

En C5, `refund_*` solo existe para devoluciones totales (C3). Las parciales quedan especificadas y probadas con el consumidor, pero sin flujo de UI hasta que existan.

---

## 9. Experiencia del comercio

### 9.1 Detalle del cliente

- Historial combinado ordenado por fecha: **Visita** (QR, NFC o manual), **Compra online** (#, total, estado, retiro o envío), **Sello por compra**, **Premio desbloqueado** y **Canje**. Cada ítem lleva una etiqueta de canal.
- Resumen: visitas presenciales, compras online completadas, primera compra online (fecha) y última actividad por canal.

### 9.2 Lista de clientes

Filtros nuevos:
- "Compró online";
- "Primera compra online en los últimos 30 días";
- "Recurrente": 2 o más operaciones (visitas o compras) en 60 días (decisión abierta O5).

Columna "Canal": Presencial, Online o Ambos.

### 9.3 Programa → Historial

- Los sellos por compra aparecen con origen "Compra online #1043".
- Los créditos con `needs_review` aparecen arriba, con la acción "Revisar".

### 9.4 Pedidos

- El detalle del pedido muestra el cliente vinculado (enlace a su ficha) o "Invitado".
- También el estado de fidelización: sumó, no sumó (motivo) o revertido.

Las métricas agregadas (conversión, recurrencia y valor por canal) son C7.

---

## 10. Casos excepcionales

| Caso | Comportamiento |
|---|---|
| El comprador logueado escribe otro teléfono de contacto | Identidad = cuenta; contacto = otro número; no se vincula a otro `Customer` |
| Invitado cuyo teléfono ya es cliente del negocio | No se vincula. Puede reclamar con OTP |
| Dos personas reclaman la misma compra | El código va al celular del pedido; gana la primera vinculación condicional |
| Reclamo de un pedido cancelado o de prueba | Se vincula si es real (el historial importa); no acredita. Los de prueba no son reclamables |
| Reclamo fuera de la ventana | "Esta compra ya no se puede sumar"; no se envía código |
| La cuenta tenía un `Customer` sin vincular con el mismo teléfono | Se vincula (teléfono probado, §3.2) |
| El comercio desactiva la fidelización con pedidos en curso | Lo que se completa después no suma (`DISABLED`). Lo acreditado no se revierte |
| Flikker Pass apagado con la tarjeta en curso | `PASS_OFF`. Mismo comportamiento que las visitas con Pass apagado |
| Dos compras online el mismo día | La segunda: `SKIPPED/SAME_DAY_ONLINE` |
| Compra completada a las 23:59 y visita a las 00:01 | Días locales distintos: suman las dos |
| Cambio de zona horaria del negocio | `local_day` queda fijo en el crédito; no se recalcula |
| El cliente borra o anonimiza sus datos (C3 `piiAnonymizedAt`) | El crédito se conserva sin datos personales; Mi Flikker deja de mostrar el detalle |
| Pedido completado sin token de seguimiento (secreto ausente, C3.5) | Mi Flikker muestra el pedido sin el enlace |
| Sesión de tienda de un negocio suspendido | El checkout no opera; Mi Flikker sigue mostrando el historial (solo lectura) |
| Código de recompra de una tienda usado en otra | 404: el código está atado a la tienda |

---

## 11. Seguridad

- **Sin cookies compartidas:**
  - `flk_account` sigue host-only en el host central;
  - `flk_store_session` es host-only por subdominio;
  - el proxy solo deja pasar esos dos nombres en tiendas.

  Test: una tienda nunca recibe `flk_account`, ni la sesión del panel, ni la cookie de otra tienda.
- **Sin redirección abierta:** la vuelta del flujo B se deriva del subdominio y se valida contra `COMMERCE_STORE_DOMAIN` y la lista de subdominios reservados (la misma de C4.1).
- **Códigos y tokens:**
  - 32 bytes aleatorios; en la base solo SHA-256;
  - un uso con consumo atómico;
  - TTL corto (60 s para autorización, 10 min para recompra y OTP);
  - nunca en logs, auditoría ni URLs persistidas;
  - el canje de autorización ocurre en el servidor de la tienda (route handler), nunca en el documento.
- **Alcance mínimo:** la sesión de tienda no lee Mi Flikker global, ni otros negocios, ni recompensas de otros lugares.
- **Tenancy:**
  - endpoints públicos de tienda: por subdominio + sesión, con `store_id` de la sesión igual a la tienda del host, si no 401;
  - panel: `{ businessId }` del negocio activo;
  - Mi Flikker: `flikker_account_id` de la sesión.

  Hay tests cruzados (tienda A con sesión de B; cuenta X pidiendo pedidos de Y).
- **Enumeración:** el reclamo responde igual para "no existe" y "no reclamable"; el número de pedido nunca sirve para buscar.
- **Límites:** OTP (existentes) + por IP y por tienda para login y reclamo; inicio del flujo B limitado por IP.
- **Datos personales:**
  - el comercio ve los datos del pedido como hoy;
  - Mi Flikker solo muestra los pedidos de la propia cuenta;
  - nada de PII en el código de recompra ni en los eventos del outbox (llevan ids).
- **Auditoría:** vinculación por reclamo, reversión con `needs_review` y cambios de configuración de fidelización (como `ProgramAuditEvent`).

---

## 12. Fases de C5

Cada fase es una tanda chica con commits locales.

| Fase | Contenido | Migración | Demostrable |
|---|---|---|---|
| **C5.1** Acreditación con identidad ya vinculada | Configuración de fidelización en la tienda; `commerce_loyalty_credits`; tercera causa de sello; consumidor de `order_completed` y reversión; helper `countEffectiveBonusStamps`; desglose en la tarjeta | Sí (credits, columnas de store, bonus stamp) | Con pedidos vinculados en tests de integración (sin login aún) |
| **C5.2** Login en la tienda por OTP | `commerce_buyer_sessions`; verify start/confirm; cookie de tienda y cambio en el proxy; resolución de `Customer` en la colocación; "Salir" | Sí (sessions, índices de orders) | Compra logueada → sello |
| **C5.3** "Continuar con Mi Flikker" | `commerce_buyer_auth_codes`; `/mi-flikker/conectar`; route handler de vuelta; "Tiendas conectadas" | Sí (auth codes) | Sin reingresar el código si ya tiene sesión |
| **C5.4** Reclamo de compras de invitado | `commerce_order_claims`; UI en el seguimiento; acreditación tardía | Sí (claims) | Invitado → reclama → sello |
| **C5.5** Mi Flikker → Compras | Pestaña, detalle, enlace a seguimiento, ir a la tienda | No | — |
| **C5.6** Repetir compra | Código de recompra y recotización con diferencias | Opcional (tabla de códigos o firma HMAC sin tabla; se decide en la fase) | — |
| **C5.7** Panel del comercio | Historial combinado, filtros, canal, `needs_review` en Historial y Pedidos | No | — |

Orden recomendado: C5.1 → C5.2 → C5.7 → C5.4 → C5.5 → C5.3 → C5.6. C5.1 + C5.2 ya cierran el valor principal: comprar logueado suma un sello.

---

## 13. Tests y criterios de aceptación

### 13.1 Por fase (integración contra Postgres local)

**C5.1**
- Completado + pagado + vinculado → 1 sello, desbloqueo y premio iguales que con visitas.
- Invitado, prueba, cancelado, rechazado, vencido, sin pagar, Pass apagado, fidelización apagada o bajo el mínimo → `SKIPPED` con su motivo y 0 sellos.
- Evento duplicado o worker concurrente (N=6) → 1 crédito, 1 sello.
- Visita el mismo día **antes** y **después** del pedido → progreso efectivo +1 en los dos órdenes.
- Dos compras el mismo día → 1 sello.
- Devolución total con la tarjeta activa → el sello se descuenta. Con la tarjeta desbloqueada → `needs_review` y premio intacto.
- Reversión antes del crédito → nunca acredita.
- Parcial (consumidor) → se mantiene o se revierte según el mínimo.
- Los cuatro conteos coinciden (unlock, `currentView`, lista de clientes y desafíos de vuelta).
- Aislamiento entre negocios.

**C5.2**
- Login OTP → cookie host-only del subdominio, sin `Domain`.
- La tienda B no acepta la sesión de A.
- La colocación resuelve el `Customer` existente, vincula el del teléfono probado sin cuenta o crea uno nuevo, sin duplicar con 10 colocaciones concurrentes.
- Teléfono de contacto distinto → sin vínculo cruzado.
- El proxy deja pasar solo las dos cookies.
- Logout revoca.

**C5.3**
- `state` inválido o reutilizado, código reutilizado o vencido, PKCE incorrecto, tienda inexistente o inactiva → error sin sesión.
- La URL de vuelta nunca sale de un parámetro.
- El código no aparece en el HTML (Playwright, como en C4.1).

**C5.4**
- El código solo va al celular del pedido.
- Dos reclamos concurrentes → uno gana.
- Reclamo de un pedido completado → acredita una vez. Reclamo repetido → no.
- Fuera de ventana, intentos agotados o pedido de prueba → rechazado.
- Las respuestas no permiten enumerar.

**C5.5 / C5.6**
- Solo los pedidos de la cuenta, nunca los de prueba.
- Enlace de seguimiento válido.
- Recompra con producto agotado, precio cambiado u opción eliminada → diferencias visibles y total recotizado.
- Código de recompra usado en otra tienda o dos veces → rechazado.

**C5.7**
- Historial combinado ordenado, con canal.
- Filtros correctos.
- `VIEWER` ve datos enmascarados.
- Otro negocio → 404.

### 13.2 Siempre

- Suites completas de API y web.
- Typecheck y lint.
- Playwright con axe en escritorio y celular, para las pantallas nuevas de tienda y Mi Flikker.
- Ninguna migración fuera de las bases locales.

### 13.3 Aceptación de C5 completo

1. Un cliente logueado compra online en efectivo, el comercio entrega y cobra, y el cliente ve "+1 sello" en Mi Flikker y en la tienda.
2. Si ese día también hizo check-in, la tarjeta suma 1, no 2.
3. Un invitado reclama su compra con el código y suma una vez.
4. Una devolución total descuenta el sello, o deja la decisión al comercio si el premio ya se desbloqueó.
5. El comercio ve en la ficha del cliente las visitas y las compras juntas, con su canal.
6. Ninguna cookie de Mi Flikker ni del panel llega a una tienda.
7. Ningún pedido se vincula por coincidencia de teléfono.

---

## 14. Decisiones abiertas (con recomendación)

| # | Decisión | Recomendación |
|---|---|---|
| O1 | 1 sello por pedido, o por tramos de monto | 1 por pedido, con mínimo opcional. Simple y entendible para el cliente |
| O2 | Una visita y una compra el mismo día: ¿1 o 2 sellos? | 1 (regla §4.4). Evita premiar dos veces el retiro en el local |
| O3 | Ventana de reclamo de invitado | 30 días desde completado |
| O4 | Anular un premio desbloqueado tras una devolución | Nunca automático; `needs_review` y decide el comercio |
| O5 | Definición de "recurrente" | 2 o más operaciones en 60 días; se ajusta en C7 |
| O6 | Las misiones cuentan compras online | No en C5; se revisa en C6 |

---

## 15. Riesgos

- **Cambio en el proxy de tiendas:** es una pieza de seguridad. Allowlist por nombre exacto, con tests dedicados antes de cualquier otra cosa.
- **Conteo de sellos en cuatro lugares (más tres que los listan):** si uno no usa el helper, la lista y el detalle difieren. Lo cubre un test de coherencia.
- **OTP por WhatsApp como único factor:** misma confianza que Mi Flikker hoy. Si WhatsApp no está disponible, el login en la tienda tampoco (el invitado siempre funciona).
- **Migraciones:** con C5 se suman de 1 a 4 migraciones a las 16 de Commerce pendientes en producción.
