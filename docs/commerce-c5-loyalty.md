# Flikker Commerce — C5: compras online dentro de la fidelización

Estado: diseño aprobado (O1–O6). **C5.1 implementada** (§16); C5.2 en adelante, pendiente. Rama local `commerce/c1`. Fecha: 2026-11-22.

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

---

## 16. C5.1 — Implementado

Lo que se construyó, y en qué se apartó del diseño de arriba (§4–§8). Donde difieren, vale esta sección.

### 16.1 Cambio respecto del diseño: sin fila de sello

El diseño proponía una tercera causa en `RewardGoalBonusStamp` y borrar esa fila al revertir. Se descartó por dos pedidos explícitos de C5.1:

- **No borrar historial:** las reversiones son movimientos compensatorios.
- **El orden de los eventos no cambia el resultado.**

La compra elegible queda en su propio registro, y el progreso de la tarjeta lo **deriva al contar**:

| Pieza | Qué es |
|---|---|
| `commerce_loyalty_credits` | Una fila por pedido con su estado **actual**: `PENDING` (sin completar, sin cobrar o invitado; se reevalúa), `CREDITED`, `NOT_ELIGIBLE` (final, con motivo) o `REVERSED` (final). Guarda comercio, cliente, programa, día local, importe elegible, mínimo aplicado, clave de idempotencia (`commerce_order_reward:<orderId>`, la del contrato de C3.5) e incidencia |
| `commerce_loyalty_entries` | Movimientos **append-only**: un trigger en la base rechaza cualquier `UPDATE`. `CREDITED` +1, `REVERSED` −1, `EVALUATED`, `ADJUSTED`, `REVIEW_OPENED` y `REVIEW_RESOLVED` con 0. Cada uno registra qué lo disparó (evento del outbox con su id, o acción del panel) |
| `goal-progress-inputs.ts` | **El** conteo, en una sola consulta: visitas (regla histórica, sin cambios), sellos bonus (sin cambios) y compras online, contadas como días locales distintos con un crédito vigente y **sin visita ese día** |

Consecuencias:
- **Visita y compra el mismo día** cuentan un sello, sin importar cuál llegó primero.
- **Dos compras el mismo día** cuentan un sello.
- **Devolver una compra de un día con visita**, o con otra compra válida, no mueve la tarjeta.
- **Nunca se crea una `Visit` ficticia.**

### 16.2 Cálculo unificado

Los cuatro lugares que calculaban progreso por su cuenta ahora piden a `loadGoalProgressInputs`:
- `RewardGoalUnlockService.evaluateUnlock`, el desbloqueo;
- `RewardGoalOrchestratorService.currentView`, que usan el check-in y Mi Flikker;
- la lista de Clientes, en lote;
- el detalle del cliente, que también cubre las tarjetas cerradas: su ventana termina en el desbloqueo o la cancelación.

`ReturnChallengeService` usa lo mismo dentro de su transacción.

La aritmética sigue en `computeGoalProgress`, que ahora devuelve `commerceStamps` como desglose. Las 546 pruebas existentes de fidelización pasan sin cambiar sus números. Solo se agregó el campo nuevo a las expectativas.

### 16.3 Consumidor

- **Disparadores:** `CommerceLoyaltyService.reconcileOrder(orderId)` se llama desde el outbox de C3 con `order_completed`, `payment_confirmed`, `refund_required` y `refund_completed`. Corre en su propia transacción, antes de confirmar el evento; si falla, el evento se reintenta.
- **Lee el pedido, no el evento:** usa el evento solo como aviso y relee el estado real, así que el orden de llegada no cambia el resultado. Nunca acredita por el callback del navegador ni por una confirmación visual del pago.
- **Lock por pedido** (`pg_advisory_xact_lock`): una fila única por pedido y transiciones solo desde el estado esperado.
- **Desbloqueo:** fuera de la transacción, `RewardGoalOrchestratorService.afterCommerceCredit` hace lo mismo que tras una visita.
  - Aplica la transición guardada y el mismo premio y aviso.
  - Si el cliente no tiene tarjeta, el mismo motor decide si arranca una.
  - Si el motor la crea ahora, la compra fundadora cuenta como primer sello, igual que la visita fundadora.

### 16.4 Reglas implementadas (`loyalty-rules.ts`)

**No suma (final):**

| Motivo | Cuándo |
|---|---|
| `TEST_ORDER` | Pedido de prueba |
| `ORDER_CLOSED` | Cancelado, rechazado o vencido |
| `REFUNDED_BEFORE_CREDIT` | Devuelto antes de acreditarse |
| `CLAIM_WINDOW_EXPIRED` | Compra de invitado vinculada (`buyer_linked_at`) más de 30 días después de completarse (O3). Una compra con identidad desde el principio nunca vence, aunque el worker la procese tarde |
| `PASS_INACTIVE` | El comercio no tiene Flikker Pass activo |
| `ONLINE_STAMPS_DISABLED` | El comercio no activó los sellos por compra |
| `BELOW_MINIMUM` | Debajo del importe mínimo |

**Pendiente (se reevalúa con el próximo evento):** `NOT_COMPLETED`, `NOT_PAID`, `GUEST_ORDER` y `REFUND_PENDING` (devolución pendiente antes de acreditar).

**Importe elegible:** productos − descuentos − devuelto, sin envío.

**Devoluciones:**
- Pendiente (`REFUND_PENDING`): **no revierte**. Si la compra ya sumaba, conserva el sello; si se rechaza, falla o cancela (vuelve a `PAID`), no pasa nada.
- Total confirmada (`REFUNDED`): revierte (`FULL_REFUND`).
- Parcial (`commerce_orders.refunded_amount`): ajusta el importe y conserva el sello mientras siga sobre el mínimo **vigente al acreditar**; debajo, revierte (`PARTIAL_REFUND_BELOW_MINIMUM`).
- El flujo que escribe devoluciones parciales llega con C4.4/C6. Hoy C3 solo hace devoluciones totales.

**Premio ya desbloqueado o canjeado (O4):** nunca se anula. Si la compra devuelta fue la única operación de ese día, se abre una incidencia (`REWARD_ALREADY_UNLOCKED` o `REWARD_ALREADY_REDEEMED`) que el comercio ve y marca como revisada en Commerce → Fidelización, con auditoría.

### 16.4.1 Cierre de integridad (correcciones después de la revisión)

| Riesgo | Corrección |
|---|---|
| Una devolución **pendiente** revertía el sello en forma definitiva | La reversión depende solo de lo confirmado (`REFUNDED` o `refunded_amount`). Pendiente: conserva el sello si ya sumaba; si todavía no sumaba, queda `PENDING/REFUND_PENDING` y acredita si la devolución se cancela |
| El plazo de 30 días se medía con la hora del worker | Se mide entre `completedAt` y `commerce_orders.buyer_linked_at`. Solo aplica a compras vinculadas después de completarse |
| Caída entre el crédito y el desbloqueo | `commerce_loyalty_credits.unlock_evaluated_at` marca la evaluación. El worker de Commerce (`recoverPendingUnlocks`, cada 30 s) completa los pendientes. Es idempotente: transición guardada e índice único de tarjeta activa |
| La configuración se leía al procesar, no al completar | `commerce_orders.loyalty_snapshot`: Flikker Pass activo, sellos activos, mínimo y programa, guardados en la misma transacción que completa el pedido. Los pedidos sin foto (anteriores) usan la configuración actual |

Migración `20261223090000_commerce_loyalty_integrity`: esas tres columnas, el índice de pendientes y un CHECK `0 ≤ refunded_amount ≤ total`.

### 16.5 Panel

**Commerce → Fidelización** (`/dashboard/commerce/fidelizacion`):
- interruptor "Las compras online suman sellos": no se activa sin Flikker Pass (409 `PASS_INACTIVE`);
- importe mínimo;
- explicación de las reglas;
- lista "Para revisar".

**API:**

| Endpoint | Quién |
|---|---|
| `GET /commerce/loyalty` | Dueño, admin y operador |
| `PATCH /commerce/loyalty/settings` | Dueño y admin, con auditoría |
| `GET /commerce/loyalty/orders/:orderId` | Dueño, admin y operador. Estado y movimientos de un pedido, para C5.7 |
| `POST /commerce/loyalty/reviews/:id/resolve` | Dueño y admin, con auditoría |

### 16.6 Migración

`20261222090000_commerce_loyalty`, aditiva y aplicada solo en `flikker_ci_c2` y `flikker_e2e_demo`:
- tablas `commerce_loyalty_credits` y `commerce_loyalty_entries`;
- `commerce_stores.loyalty_stamps_enabled` / `loyalty_min_amount`;
- `commerce_orders.refunded_amount`;
- CHECK de coherencia de estados, CHECK de `delta`, trigger append-only e índice parcial para el conteo.

### 16.7 Pruebas

| Suite | Cubre |
|---|---|
| `commerce-loyalty.integration.spec.ts` (25, Postgres real) | Compra elegible; sin completar o sin cobrar; sin Pass; opción apagada; bajo mínimo; demo; cancelado; invitado y vínculo posterior; plazo vencido; eventos duplicados; 6 workers concurrentes; caso obligatorio check-in → compra → reembolso que conserva el sello; orden inverso; dos compras el mismo día; días distintos; reembolso sin otra operación con eventos repetidos; reembolso antes del completado; devolución parcial; premio desbloqueado y canjeado; flujo real del panel (efectivo → completar → devolución aceptada → devolución hecha); aislamiento entre comercios; permisos y auditoría de la configuración; trigger append-only; los cuatro lugares coinciden |
| `loyalty-rules.spec.ts` (14) | Cada regla pura, importes en centésimos |
| Web `fidelizacion/loyalty.test.tsx` (4) | Pantalla de Fidelización |

---

## 17. Contrato para C5.2 (identidad del comprador)

C5.1 acredita cualquier pedido con `commerce_orders.customer_id` de un cliente verificado. C5.2 solo tiene que completar ese campo de forma segura. Lo que necesita:

1. **Al colocar el pedido** (`OrderPlacementService.place`, misma transacción):
   - recibir una `CommerceBuyerSession` válida de **esa** tienda (§2);
   - resolver el `Customer` según §3.2;
   - escribir `customer_id` y `flikker_account_id`.

   Nada más: `order_completed` ya dispara la acreditación.
2. **Nunca** completar `customer_id` desde un teléfono escrito en el checkout (§3.1). Un invitado queda en null y su crédito en `PENDING/GUEST_ORDER`.
3. **Reclamo posterior (C5.4):**
   - la vinculación condicional (`… WHERE customer_id IS NULL`);
   - después, `CommerceLoyaltyService.reconcileOrder(orderId, 'claim:<claimId>')`;
   - el plazo de 30 días (O3) ya lo aplica la regla.
4. **Cuentas de prueba:** C5.2 se valida igual que C5.1, con clientes verificados de prueba en base local y el OTP con un proveedor simulado (nunca WhatsApp real).
5. **Prerrequisitos de C5.2:**
   - el cambio del proxy para dejar pasar solo `flk_store_session`/`flk_store_auth` (§2.3), con sus tests primero;
   - la tabla `commerce_buyer_sessions` (§5);
   - un modo simulado del envío de OTP para tests y desarrollo local.

---

## 18. C5.2 — Implementado: login del comprador en la tienda (OTP)

### 18.1 Sesión y cookie

- **`CommerceBuyerSession`:** una sesión por tienda. Distinta de la de Mi Flikker: el login en la tienda nunca crea `FlikkerAccountSession`. El token tiene 32 bytes aleatorios (base64url, 43 caracteres) y en la base solo se guarda su SHA-256. Vence a los 30 días y se puede revocar (`revoke_reason`).
- **`flk_store_session`:** cookie host-only del subdominio (sin `Domain`), `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS o producción. En desarrollo, `{sub}.localhost` sobre HTTP funciona sin aflojar nada en producción.
- **Dónde existe:** solo en el host real de la tienda. Las rutas `/api/storefront/{sub}/buyer/*` exigen que el `Host` sea esa tienda; desde el panel, la vista previa u otra tienda responden 404.
- **El token no toca el navegador:** lo intercambia el route handler del servidor, nunca viaja en el cuerpo ni en el HTML (verificado con Playwright).
- **Validación en cada operación:** la API resuelve la tienda por subdominio (publicada) y exige que la sesión sea de esa tienda.

### 18.2 Proxy

`filterStoreCookies` deja pasar a los hosts de tienda **solo** `flk_store_session`, con nombre exacto, formato de token y una sola vez (si llega duplicada, no pasa ninguna). La del panel, `flk_account` y `flk_cs` se siguen borrando. `flk_store_auth` queda para C5.3.

Tests:
- primero el proxy, con cookies manipuladas, duplicadas, enormes o con mayúsculas;
- después los route handlers, con hosts inválidos y `X-Forwarded-Host` falsificado.

### 18.3 CSRF

Además de `SameSite=Lax`, toda acción con sesión exige:
- el encabezado propio `x-flikker-csrf: 1`;
- un `Origin` igual al host de la tienda.

Aplica a pedir y confirmar el código, cerrar sesión y confirmar el pedido. Sin cookie de sesión, confirmar un pedido como invitado sigue igual.

### 18.4 OTP

- Reutiliza `FlikkerAccountVerification`, con `store_id`: un código pedido en una tienda solo sirve en esa tienda, y Mi Flikker ahora solo acepta sus propios códigos (`store_id IS NULL`).
- **Verificación endurecida** (`verifyForStore`):
  - el intento se reserva con una escritura condicional, así 12 intentos en paralelo nunca pasan de 5;
  - comparación en tiempo constante;
  - consumo condicional: dos confirmaciones simultáneas dan una sola sesión.
- **Límites:**

  | Por | Límite |
  |---|---|
  | IP (throttler) | 5 pedidos de código y 10 confirmaciones cada 10 min |
  | Teléfono | 60 s entre envíos y 5 por hora, en silencio: misma respuesta |
  | Tienda | 60 cada 10 min, con 429 genérico |

- **Anti-enumeración:** misma respuesta para cualquier celular; mismo rechazo para un código equivocado, vencido, usado o agotado.
- **Envío:**
  - modos `off` (por defecto) y `simulated` (`COMMERCE_BUYER_OTP_MODE`); con `NODE_ENV=production` siempre es `off`;
  - el simulado guarda el código en memoria y, en local, en `COMMERCE_OTP_SIMULATED_OUTBOX`; nunca lo escribe en logs ni manda mensajes.
- **Bloqueante para producción:** el proveedor de WhatsApp actual no está validado para autenticación (entrega, latencia, plantillas de OTP). Hasta validarlo, el login no existe en producción y la compra como invitado sigue disponible.

### 18.5 Vínculo con el pedido

En `OrderPlacementService.place`, dentro de la misma transacción:
- `findBuyerSession` valida la sesión de esa tienda;
- `resolveBuyerCustomer` resuelve el `Customer`:
  1. el ya vinculado a la cuenta;
  2. los del mismo teléfono **verificado** sin cuenta, que se vinculan;
  3. si no hay ninguno, uno nuevo con `origin = 'commerce'`;
- un lock por negocio y teléfono evita clientes duplicados con colocaciones simultáneas;
- se guardan `customer_id`, `flikker_account_id` y `buyer_linked_at`.

Reglas que se mantienen:
- El teléfono del formulario es solo el contacto: nunca decide la identidad.
- Una sesión inválida al confirmar responde `401 BUYER_SESSION_INVALID`; nunca se coloca como invitado en silencio.
- Los pedidos de prueba nunca se vinculan.

### 18.6 Carrito público local

`PUBLIC_CART_ENABLED` sigue en `false`. Para probar compras reales en un entorno **local** aislado, `COMMERCE_LOCAL_PUBLIC_CART=1` habilita el carrito público; con `NODE_ENV=production` se ignora siempre. El login de comprador también depende de él.

### 18.7 Tienda

- El checkout muestra "Ingresar con Mi Flikker" (opcional) → celular → código → estado identificado, con nombre, celular enmascarado y "Cerrar sesión".
- Precarga solo los campos vacíos; todo sigue editable, por ejemplo si retira otra persona.
- La cotización informa si la compra suma un sello (`loyalty.onlineStamps`).
- **Reemplaza el `MiFlikkerBox` de C3**, que no funcionaba en una tienda real: llamaba a `/api/mi-flikker/account` desde el subdominio, donde esa ruta no existe y las cookies se borran.

### 18.8 Variables nuevas (solo local o tests)

| Variable | Valores |
|---|---|
| `COMMERCE_BUYER_OTP_MODE` | `off` \| `simulated` |
| `COMMERCE_OTP_SIMULATED_OUTBOX` | Ruta de archivo local |
| `COMMERCE_LOCAL_PUBLIC_CART` | `1` |

### 18.9 Para C5.3 ("Continuar con Mi Flikker")

- habilitar `flk_store_auth` en `filterStoreCookies`, para `state` y `code_verifier`, con su test;
- tabla `commerce_buyer_auth_codes` (§5) y la pantalla `/mi-flikker/conectar` en el host central;
- reutilizar `BuyerAuthService` para emitir la sesión de tienda a partir de la cuenta de la sesión global, sin OTP;
- la vuelta, con un route handler del servidor en la tienda (patrón de C4.1); el código no debe aparecer en el HTML;
- el envío real de OTP sigue bloqueante para producción; C5.3 no lo necesita para quien ya tiene sesión en Mi Flikker.

---

## 19. C5.3 — Implementado: "Continuar con Mi Flikker"

Una persona con sesión abierta en Mi Flikker entra a una tienda, toca "Continuar con Mi Flikker", confirma en el host central y vuelve a la tienda identificada, sin volver a ingresar un código. Antes se cerraron los tres pendientes de calidad de C5.2 (§19.8).

### 19.1 Flujo

1. **Tienda** (`GET /cuenta/conectar`, route handler del servidor de la tienda):
   - genera `state` y `code_verifier` (32 bytes cada uno) y el `code_challenge` S256;
   - guarda `state.verifier.destino` en `flk_store_auth`: host-only, `HttpOnly`, `SameSite=Lax`, `Secure` en HTTPS, `Path=/cuenta`, 10 minutos;
   - redirige (303) a `MI_FLIKKER_ORIGIN/mi-flikker/conectar?tienda&state&code_challenge&code_challenge_method=S256`. El verificador nunca viaja en la URL.
2. **Host central** (`/mi-flikker/conectar`):
   - sin sesión: el ingreso existente de Mi Flikker, y después vuelve a la misma pantalla;
   - con sesión: el comercio, la identidad enmascarada (`Ana · +598 9•• ••• 988`), qué podrá hacer la tienda y que no suscribe a promociones; "Continuar en {tienda}" o "Cancelar";
   - la pantalla no se puede embeber (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) y no se cachea.
3. **Decisión** (`POST /api/mi-flikker/conectar`, servidor central):
   - CSRF por `Origin` igual al host y `Sec-Fetch-Site`;
   - la API emite el código y **deriva** la vuelta (`https://{sub}.{COMMERCE_STORE_DOMAIN}/cuenta/vuelta`);
   - la web vuelve a validarla (solo `/cuenta/vuelta` de esa tienda, sin query, sin puerto en producción) y redirige 303 con `code` y `state`. El código solo existe en ese `Location`;
   - cancelar vuelve con `error=access_denied` y sin código.
4. **Tienda** (`GET /cuenta/vuelta`):
   - valida `state` contra la cookie (tiempo constante) y recupera el verificador;
   - canjea código + verificador en la API, que verifica PKCE, la tienda y el consumo único;
   - emite `flk_store_session`, borra siempre `flk_store_auth` (también si falla) y redirige a `/checkout` o `/`, sin parámetros de autorización;
   - las fallas solo agregan un aviso: `?miflikker=cancelado|error|no-disponible`.

### 19.2 Código de autorización (`commerce_buyer_auth_codes`)

- 32 bytes aleatorios; en la base solo el SHA-256; vida de 60 s (CHECK en la base).
- Atado a la cuenta, la tienda, el negocio y el `code_challenge`.
- **Canje:** primero se consume con una escritura condicional (no consumido, no vencido); recién después se comparan la tienda y el PKCE. Un verificador equivocado o una tienda distinta queman el código, así que no hay fuerza bruta sobre el verificador. Todas las fallas responden igual: `400 INVALID_GRANT`.
- **Límites:** 20 códigos por cuenta cada 10 minutos (429); por IP, 20 autorizaciones y 20 canjes cada 10 minutos.
- La URL de vuelta nunca viene del navegador. Los DTO rechazan campos extra: un `redirectUri` da 400.
- Autorizar no toca `CustomerConsentEvent`: no hay consentimiento promocional automático.

### 19.3 Sesión de la tienda

- **Un solo camino:** `BuyerAuthService.issueSession` sirve al OTP de la tienda (C5.2) y a C5.3. Emite una `CommerceBuyerSession` de esa tienda y nunca otra `FlikkerAccountSession`.
- **Métodos:** `GET /buyer/session` informa `methods` (`otp`, `connect`). La tienda muestra "Continuar con Mi Flikker" solo si la API lo habilita **y** el servidor tiene `MI_FLIKKER_ORIGIN`.
- **Aislamiento:** una sesión de la tienda A no identifica en la B. La API compara `store_id` en cada operación.

### 19.4 Proxy

`filterStoreCookies(header, pathname)` deja pasar:
- `flk_store_session`, en toda la tienda;
- `flk_store_auth`, **solo** en `/cuenta/*`, con el formato exacto `43.43.[ch]` y una sola vez.

Todo lo demás (`flk_account`, panel, `flk_cs`) se sigue borrando. Los tests del proxy se escribieron antes del cambio.

**Rutas reescritas.** `/cuenta/*` se reescribe a `/tienda/{sub}/cuenta/*`, y ahí el `Host` no sirve:
- en producción vale solo el marcador del proxy (`x-flikker-storefront`, que el proxy borra si viene de afuera);
- en `next dev` la reescritura llega con `Host: localhost` y el host real en `x-forwarded-host` (verificado en local), igual que el resto de la tienda.

### 19.5 Tiendas conectadas (Mi Flikker → Cuenta)

- Cada fila muestra el comercio, la fecha de conexión, la última actividad y el estado (`Conectada`, `Venció`, `Desconectada`). Incluye las sesiones por código de C5.2.
- "Desconectar" (una) y "Desconectar todas" revocan en el servidor (`revoke_reason = ACCOUNT`): la tienda deja de reconocer a la persona aunque su cookie siga en el otro dominio.
- Otra cuenta no puede revocar sesiones ajenas: responde 404.
- Cerrar la sesión de Mi Flikker no desconecta las tiendas.

### 19.6 Logs y navegador

- El código nunca va al HTML, a JSON para el frontend, a analítica ni a logs propios.
- `next dev` registra las URLs con su query, así que `logging.incomingRequests.ignore` excluye `/cuenta/vuelta`. Verificado: cero apariciones en los logs de la web y de la API durante el recorrido. En producción Next no registra los pedidos entrantes.
- **Límite conocido:** que el `code` viaje en una URL de redirección es inherente al flujo. Lo protegen el uso único, los 60 s y el PKCE; además, la vuelta responde con `Referrer-Policy: no-referrer` y sin caché.
- **`Referrer-Policy` del consentimiento:** la pantalla usa `same-origin` en lugar de `no-referrer`. Con `no-referrer`, Chromium manda `Origin: null` en el POST del formulario y el chequeo CSRF lo rechaza. Se encontró en el recorrido.

### 19.7 Variables nuevas

| Variable | Dónde | Valor |
|---|---|---|
| `MI_FLIKKER_ORIGIN` | Web | Origen del host central (`https://…`; `http://localhost:*` solo en desarrollo). Sin ella, el botón no aparece |
| `COMMERCE_STORE_DEV_ORIGIN_PORT` | API | Solo fuera de producción: arma `http://{sub}.localhost:{port}/cuenta/vuelta` |

### 19.8 Pendientes de calidad cerrados antes de C5.3

1. **OTP de Mi Flikker endurecido.** `verify` ahora usa el mismo mecanismo que la tienda (`verifyScoped`):
   - reserva el intento antes de comparar;
   - compara en tiempo constante;
   - consume el código de forma condicional;
   - exige 6 dígitos y `store_id IS NULL`.

   Con el código anterior fallaban 4 de los 10 tests nuevos: 12 intentos en paralelo superaban el máximo y dos confirmaciones correctas emitían dos sesiones. El login no cambia para quien lo usa.

2. **El 404 de la primera compra de C5.2.**
   - **Lo que muestra el log:** el `quote` 404 posterior fue una consecuencia. El script no se detuvo ante la falla, su `finally` despublicó la tienda y recién entonces la página recotizó.
   - **Lo que sigue sin determinar:** la causa del `place` 404. La API no registró "Pedido creado" y el cuerpo de la respuesta no se guardó.
   - **Por qué se borró un pedido:** la primera versión del script esperaba un encabezado `/pedido/i`, que también coincidía con "Tu pedido" del resumen. Por eso tomó "el último pedido" y lo borró.
   - **Instrumentación:** `checkout/place` y `checkout/quote` reenvían un `x-request-id` generado en el servidor y devuelven el de la API. El recorrido registra método, ruta sin query, estado, id de correlación, si el 404 vino de la API o de la ruta de la web, estado de la tienda y sesiones activas. No registra OTP, cookies, tokens ni datos personales.
   - **Reproducción:** en cuatro corridas en frío de C5.3 no se repitió; todas las compras dieron 201.
   - **Guard** (`e2e/commerce/guard.cjs`, con tests):
     - solo usa bases listadas en `E2E_ALLOWED_DBS` dentro del contenedor local;
     - rechaza `NODE_ENV=production` y una `DATABASE_URL` remota;
     - toma un lock por base;
     - borra solo los ids registrados por la propia corrida;
     - los pasos críticos detienen la corrida;
     - la limpieza corre también si el proceso se cae (`onAbort`).
   - El pedido demo borrado en C5.2 no se recreó.

3. **Contraste durante la recotización.** El resumen y el total ya no bajan la opacidad mientras se recalcula. Un aviso aparte, "Actualizando precios…" con `role="status"`, indica la carga. axe con la carga activa: 0 violaciones en escritorio y en celular.

### 19.9 Pruebas

- **API:** `buyer-connect.integration.spec.ts` (16 tests, contra Postgres) y `flikker-account-verifications.integration.spec.ts` (10).
- **Web:** proxy (3 nuevos), rutas de la tienda (11), ruta central y tiendas conectadas (10), componentes (6) y sesión de la tienda (2).
- **Recorrido de dos dominios** (`e2e/commerce/walkthrough-c53.cjs`), sobre `localhost:3100` y `cafelaesquina.localhost:3100`, sin DNS:
  - conexión, consentimiento, vuelta limpia, compra vinculada y sello;
  - tiendas conectadas y revocación;
  - cancelación, `state` manipulado, persona sin sesión central y compra como invitado;
  - celular y axe.

### 19.10 Para C5.4 (reclamo de compras de invitado)

- **Verificación:** reutilizar `verifyScoped` con un ámbito nuevo (el pedido) o una tabla `commerce_order_claims`. El código va **solo al celular del pedido** (§3.4).
- **Vínculo y sello:** vincular con la condición `WHERE customer_id IS NULL` y acreditar tarde con C5.1. La ventana de 30 días ya se mide desde `buyer_linked_at` (§16.4.1).
- **Dónde vive:** en el seguimiento (`/pedido/{token}`), que ya es privado. Hay que sumar el límite por IP y por pedido.
- **Bloqueante:** el envío real de OTP, porque el reclamo manda un código al celular del pedido. Hasta validar el proveedor, solo en modo simulado.
- **Decisión abierta:** si quien ya tiene sesión de tienda (C5.2/C5.3) puede reclamar sin código cuando el celular verificado de su cuenta es el del pedido. El contacto de un regalo no es el comprador (§3.4.5).

---

## 20. C5.4 — Implementado: reclamar compras hechas como invitado

Quien compró como invitado puede sumar después su pedido a Mi Flikker desde el seguimiento. Recibe el sello si la compra cumple las reglas de C5.1. Nadie puede quedarse con un pedido ajeno, porque hacen falta el enlace privado **y** un código enviado al celular que quien compró declaró como suyo al comprar.

### 20.1 Auditoría: comprador y destinatario (antes de C5.4)

El pedido tenía un solo bloque de contacto (`buyer_name`, `buyer_phone_e164`, `buyer_email`), sin distinguir comprador de destinatario:

| Concepto | Antes de C5.4 |
|---|---|
| Persona que compra | No existía como dato separado |
| Teléfono del comprador | Solo `buyer_phone_e164`, el "celular para coordinar tu pedido" |
| Quién recibe o retira | El mismo bloque (desde C5.2, la UI sugería cambiarlo "si lo retira otra persona") |
| Teléfono de entrega | No existía; la entrega solo guarda dirección, apartamento e instrucciones |
| Enlace de seguimiento | Se recupera con número de pedido + contacto, así que el destinatario puede tenerlo |

Conclusión: ni `buyer_phone_e164` ni tener el enlace prueban haber comprado.

### 20.2 Cambio mínimo en el modelo (migración `20261225090000_commerce_order_claims`)

- **`commerce_orders.ordered_for`:** `SELF` ("para mí") u `OTHER` ("para otra persona"); `NULL` en pedidos anteriores.
- **`commerce_orders.purchaser_phone_e164`:** el celular que quien compra declaró como **suyo**.
  - Con `SELF`, es el de contacto.
  - Con `OTHER`, es el campo opcional "Tu celular"; sin él, queda `NULL`.
  - Con sesión de comprador (C5.2/C5.3), es el celular verificado de la cuenta.
- **Garantías en la base:**
  - CHECK de coherencia (`SELF` exige celular; formato E.164);
  - **trigger** que impide cambiar `ordered_for` y `purchaser_phone_e164` una vez creado el pedido: ni el reclamo ni el panel pueden reemplazar al comprador.
- **`flikker_account_verifications.order_id`:** el código queda atado a un pedido. Un CHECK impide `store_id` y `order_id` a la vez.
- **`commerce_order_claims`:** el comprobante.
  - Una fila por pedido (`order_id` UNIQUE), inmutable (trigger).
  - Guarda cuenta, cliente, celular verificado, `RC-XXXXXXXX` y fecha.
- **Pedidos existentes:** siguen válidos (nulos). El checkout de invitado no cambió de pasos y la cuenta sigue siendo opcional.

### 20.3 Checkout

- **"¿Para quién es el pedido?"** con elección obligatoria (desde C5.5, §21.1; antes "Para mí" venía preseleccionado). El celular dice "Tu celular" y aclara qué elegir si es para otra persona.
- **"Para otra persona":** nombre y celular pasan a ser de quien recibe o retira, y aparece "Tu celular (opcional)": "te mandamos el código a este número (nunca al de quien recibe)".
- El resumen muestra "Para otra persona" y "Tu celular" cuando corresponde.
- **Riesgo residual por decisión de producto:** si alguien compra un regalo sin cambiar "Para mí" y escribe el celular del destinatario, el destinatario podría reclamar ese sello. Se mitiga con la etiqueta y la ayuda. Obligar a elegir agregaría un paso a todos los compradores.

### 20.4 Flujo (`/public/stores/{sub}/orders/{token}/claim`)

1. **`GET claim`:** resuelve el pedido como el seguimiento (hash del token + tienda; inválido, de otra tienda o de prueba = 404). Devuelve uno de estos estados:

   | Estado | Cuándo |
   |---|---|
   | `AVAILABLE` | Se puede reclamar. Incluye el celular enmascarado y si ya está completo |
   | `LINKED` | Ya está vinculado. Muestra el estado del sello, sin decir a quién |
   | `EXPIRED` | Pasaron más de 30 días desde `completedAt` |
   | `NOT_ELIGIBLE` | `CLOSED`, `LEGACY` o `NO_PURCHASER_PHONE` |
   | `UNAVAILABLE` | Sin envío de códigos. El enlace se valida igual |

2. **`POST claim/start {confirm: true}`:** confirmación explícita.
   - El código va **solo** a `purchaser_phone_e164`. El cuerpo no acepta un teléfono: cualquier campo extra da 400.
   - Límites:
     - por IP: 5 cada 10 minutos;
     - por pedido: 5 por hora (429);
     - por teléfono: 5 por hora, en silencio (misma respuesta).
3. **`POST claim/confirm {code}`:**
   - verifica el código del pedido; `CODE_INVALID` o `CODE_EXPIRED` (vencido o agotado);
   - en una transacción:
     1. pedido `FOR UPDATE` y relectura;
     2. estado y plazo con la hora de **la confirmación**;
     3. el celular verificado tiene que ser el declarado;
     4. cuenta (`ON CONFLICT`) y `Customer` (`resolveBuyerCustomer`: mismo lock y reglas de C5.2);
     5. vínculo condicional (`customer_id IS NULL AND flikker_account_id IS NULL`), `buyer_linked_at`;
     6. comprobante;
     7. evento `buyer_linked` en el outbox.
4. **Después:** `reconcileOrder` inmediato para mostrar el resultado.
   - Si falla o el proceso se cae, el worker procesa `buyer_linked` (está en `LOYALTY_TRIGGER_EVENTS`) y acredita igual.
   - Vincular no es acreditar: la respuesta trae el comprobante y, aparte, el estado del sello.

**Regalos:**
- "Para otra persona" sin celular propio → `NOT_ELIGIBLE`. Nunca se manda un código al destinatario.
- Con celular propio → el código va a quien compró. El nombre y el email del pedido (que son del destinatario) no se copian a su cliente.

**Pedidos anteriores a C5.4:** no se reclaman solos. La UI explica por qué y propone escribirle al comercio con el número de pedido. No se inventa ninguna verificación.

### 20.5 OTP

Es el mismo mecanismo endurecido (`verifyScoped`) con un tercer ámbito:
- Mi Flikker: `store_id` y `order_id` nulos;
- login de tienda: `store_id`;
- reclamo: `order_id`.

La verificación exige el ámbito exacto: el código de login no sirve para reclamar, y el de reclamo no abre sesión ni sirve para otro pedido. El envío es el simulado (`COMMERCE_BUYER_OTP_MODE=simulated`), que en producción está siempre apagado: **el reclamo no existe en producción hasta validar el proveedor**.

### 20.6 Fidelización (C5.1, sin cambios en el motor)

- Un invitado completado y pagado queda `PENDING` / `GUEST_ORDER`, a la espera del vínculo.
- El vínculo dispara la reevaluación. El sello se acredita si se cumplen las reglas de siempre: un sello por día con visitas, configuración guardada al completar, mínimo, reembolsos, pruebas e idempotencia.
- **Resultados verificados:**

  | Caso | Resultado |
  |---|---|
  | Completado y pagado, después reclamado | `CREDITED`, una sola vez aunque el outbox también lo procese |
  | Reclamado antes de completarse | `PENDING` / `NOT_COMPLETED`; se acredita al completarse |
  | Reembolsado antes del reclamo | Se vincula; `NOT_ELIGIBLE` / `REFUNDED_BEFORE_CREDIT` |
  | Caída entre vincular y evaluar | El worker lo acredita por `buyer_linked` |
  | Plazo vencido entre el inicio y la confirmación | 409 `EXPIRED`; no se vincula |

### 20.7 Seguimiento (tienda)

- Bloque "Sumá esta compra a Mi Flikker", solo en el host real de la tienda (nunca en la vista previa ni para pedidos de prueba). Las acciones tienen CSRF (`x-flikker-csrf` + `Origin`).
- **Estados en pantalla:**
  - disponible;
  - confirmación con el celular enmascarado;
  - "Verificá tu celular";
  - código incorrecto;
  - código vencido, con "Pedir otro código";
  - "¡Listo!", con sello acreditado o "pendiente de completarse";
  - ya vinculada;
  - plazo finalizado;
  - no verificable, con su alternativa.
- No promete un sello que no corresponde; ofrece "Ir a Mi Flikker" (de `MI_FLIKKER_ORIGIN`).
- `next dev` ya no registra URLs con token de seguimiento (`/pedido/{token}`, `/orders/{token}`), que es la llave del pedido. Ese registro existía desde C3.4.

### 20.8 Pruebas

- **API** (`order-claim.integration.spec.ts`, 24 tests contra Postgres):
  - el modelo y su trigger;
  - flujo completo y sello;
  - caída entre vínculo y sello, y reintento tras una falla de la API;
  - regalo sin y con celular propio, y el destinatario con su propio código;
  - pedido anterior a C5.4;
  - token inválido, número de pedido, otra tienda y pedido de prueba;
  - teléfono en el cuerpo (400);
  - ya vinculado;
  - código incorrecto, vencido, agotado, de login de tienda, de Mi Flikker o de otro pedido;
  - límites por pedido y por teléfono;
  - 10 confirmaciones simultáneas;
  - dos pedidos del mismo comprador a la vez;
  - plazo (incluido el vencimiento entre el inicio y la confirmación);
  - reembolso antes y después del reclamo, y cancelado;
  - sesión de otra persona o revocada;
  - aislamiento entre negocios;
  - sin envío.
- **Web:** checkout (para quién, celular propio), bloque del seguimiento (estados, sin prometer sellos, sin datos completos) y rutas (host, CSRF, token).
- **Recorrido** `e2e/commerce/walkthrough-c54.cjs`, escritorio y celular: invitado → el comercio completa y cobra → seguimiento → código simulado → vínculo → sello; regalo sin y con celular propio; ya vinculada; axe en cada estado.

### 20.9 Para C5.5 (Mi Flikker → Compras)

- La pestaña puede listar los pedidos con `flikker_account_id` de la cuenta, vinculados al comprar (C5.2/C5.3) o reclamados (C5.4, con el `receipt` del comprobante).
- El enlace al seguimiento necesita el token: se deriva en el servidor (`trackingToken(orderId, version)`) solo para pedidos de la propia cuenta, sin guardarlo.
- El estado del sello por pedido ya está en `commerce_loyalty_credits`.
- Pendiente de decidir: si se muestran pedidos de otros negocios en una sola lista (como Premios) o agrupados por lugar.

---

## 21. C5.5 — Implementado: Mis compras en Mi Flikker

### 21.1 Cierre de C5.4

- **D1 — elección obligatoria.** Nada preseleccionado. Sin `orderedFor` válido, `validateBuyer` (API) devuelve el error `orderedFor`, la cotización queda bloqueada y el pedido no se coloca. `SELF` con `purchaserPhone` se rechaza. Reemplaza lo dicho en §20.3 sobre "Para mí" preseleccionado.
- **Datos por modalidad.** Cambiar de opción guarda lo escrito y muestra solo lo de la otra. La cuenta de Mi Flikker solo precarga "Para mí".
- **Pedidos anteriores:** sin cambios (`NULL`, no se reclaman solos).
- **Reenvío.** Las respuestas de pedir código (login de tienda y reclamo) traen `retryAfterSeconds` de la política, idéntico se haya mandado o no. Los 429 traen `details.retryAfterSeconds` o `Retry-After`, que la web reenvía. El contador es solo visual: el límite lo aplica la API.
- **Jest.** `npm run test:discovery --workspace=apps/api` compara Jest, disco y git, y falla con los nombres. Hoy: 335 = 335 = 335, antes y después de la suite. La causa del incidente (330 de 334 durante unos minutos) sigue sin determinar: no se reprodujo.

### 21.2 API (`public/flikker-account/purchases`)

| Ruta | Qué devuelve |
|---|---|
| `GET /` | 20 compras, de nueva a vieja; `cursor` y `businessId` opcionales; logos una vez por comercio |
| `GET /merchants` | Comercios con compras (filtro) |
| `GET /:ref` | Detalle del snapshot |
| `POST /:ref/tracking` | Enlace de seguimiento, solo para el servidor central |

- **Acceso:** `flikker_account_id` de la sesión + `test = false`, siempre con AND. Cursor y filtro nunca amplían. Un parámetro extra da 400; una compra ajena responde igual que una inexistente (404). El `Customer` o el teléfono de contacto no dan propiedad.
- **`ref`** es el id del pedido: va en la URL, no se muestra y no autoriza nada por sí solo.
- Todas las respuestas son `private, no-store`.
- **Comercio despublicado o suspendido:** el historial queda, sin enlace a la tienda. Suspendido: seguimiento en solo lectura (C3.5). Eliminado: sus pedidos se borran en cascada (C3).

### 21.3 Sello real (`purchase-stamps.ts`)

Lee los créditos de C5.1 con la misma derivación que `goal-progress-inputs.ts`:

| Estado | Cuándo |
|---|---|
| `EFFECTIVE` | Avanzó una tarjeta |
| `COVERED_BY_VISIT` | Ese día ya sumó la visita |
| `SAME_DAY_PURCHASE` | Ese día ya sumó otra compra |
| `NO_CARD` | No había tarjeta en curso, o se acreditó después de cerrarla |
| `PENDING` / `NOT_ELIGIBLE` / `REVERSED` | Con el motivo de `loyalty-rules.ts` |

Más `needsReview` si hay una incidencia abierta. Solo `EFFECTIVE` dice "Sumó un sello"; un test exige que la cantidad coincida con `commerceStamps` del progreso.

### 21.4 Seguimiento

El token se deriva recién al pedirlo. El formulario (`POST`, CSRF) va al servidor central, que valida que el destino sea `/pedido/{token}` de **esa** tienda y redirige 303. No pasa por JSON, HTML ni almacenamiento de Mi Flikker. Sin enlace seguro (`EXPIRED`, `REVOKED`, `NO_LINK`, `STORE_UNAVAILABLE`, `NOT_CONFIGURED`) se explica y el historial queda. No se renueva un enlace vencido.

### 21.5 Mis lugares

El detalle del lugar muestra visitas, compras online efectivas, sellos extra y recompensas desbloqueadas, más el enlace a la tienda si está publicada. Las reglas de premios no cambian.

### 21.6 Rendimiento (Postgres local, 60.000 pedidos, 20 comercios, cuenta con 600)

| Consulta | Sin índice | Con índice |
|---|---|---|
| Página 1 | 4,46 ms (recorre todos los pedidos) | 0,05 ms |
| Página 30 | — | 0,11 ms |
| Comercios | 4,54 ms | 0,55 ms |
| Sellos de 20 compras | — | 0,58 ms |

Índice `(flikker_account_id, placed_at, id)`: migración `20261226090000_commerce_orders_account_index`. Los sellos salen en una consulta por página; un test fija que la cantidad de llamadas no depende de las compras.

### 21.7 Para C5.6 (repetir compra)

- El detalle ya tiene los ítems históricos; falta exponer `productId`, `variantId` y `optionId` **solo** al servidor que arme el carrito.
- Recotizar con `quoteSelection()` contra el catálogo vigente y mostrar diferencias: precio, sin stock, opción inexistente, tienda cerrada o despublicada.
- Pasar del host central a la tienda sin PII: código de un solo uso (patrón de `commerce_buyer_auth_codes`) que la tienda canjea por líneas.
- Nunca copiar precios viejos ni datos del destinatario; "¿Para quién es?" se vuelve a elegir.
- A decidir: qué hacer si el carrito de esa tienda ya tiene productos (reemplazar o sumar).
