# Integración interna Jarvis v1

API interna, exclusivamente de lectura, para que Jarvis analice la salud comercial de Flikker. El prefijo es `/integrations/jarvis/v1`; se mantiene fuera de las APIs de comercios, clientes y administración de plataforma.

## URL base y autenticación

En producción, Jarvis debe configurar:

```text
https://<API_HOST>/integrations/jarvis/v1
```

Cada solicitud usa una credencial exclusiva:

```http
Authorization: Bearer fkj_<selector>_<secret>
```

El token tiene 256 bits aleatorios de secreto. La base guarda solamente su selector aleatorio y un HMAC-SHA-256 hecho con `JARVIS_TOKEN_PEPPER`; nunca guarda el token recuperable. La integración falla cerrada y responde `503` mientras `JARVIS_INTEGRATION_ENABLED` no sea exactamente `true` o falte el pepper.

El token no es JWT, sesión, token de impersonación ni token de plataforma. Los guards normales no lo reconocen y este guard se usa únicamente en este controlador GET. No existe ninguna ruta POST, PUT, PATCH o DELETE en el módulo.

## Scopes

| Scope | Acceso |
|---|---|
| `health:read` | Salud y versión del contrato |
| `businesses:read` | Lista, resumen y actividad de cualquier comercio |
| `metrics:read` | Métricas globales; también requerido para actividad histórica |
| `subscriptions:read` | Suscripciones y precios de catálogo asociados |
| `billing:read` | Disponibilidad de información de facturación y renovaciones |
| `product:read` | Módulos y planes |

Para el set completo, crear la credencial sin `--scopes`. El acceso cross-tenant solo existe dentro de este prefijo y exige los scopes de integración. `TenantGuard` y los guards JWT no fueron modificados.

## Crear, rotar y revocar credenciales

1. Definir `DATABASE_URL` y un `JARVIS_TOKEN_PEPPER` de al menos 32 caracteres en el entorno administrativo del API.
2. Aplicar la migración por el proceso normal de despliegue.
3. Crear una credencial (el token aparece una sola vez):

```bash
npm run jarvis:credentials --workspace=apps/api -- create --name "Jarvis OS local"
```

Scopes limitados y vencimiento opcional:

```bash
npm run jarvis:credentials --workspace=apps/api -- create --name "Jarvis analytics" --scopes businesses:read,metrics:read --expires-at 2027-01-31T00:00:00Z
```

Listar metadatos (nunca muestra tokens):

```bash
npm run jarvis:credentials --workspace=apps/api -- list
```

Revocar:

```bash
npm run jarvis:credentials --workspace=apps/api -- revoke --id <credential-id>
```

Rotación segura: crear una credencial nueva, actualizar Jarvis, comprobar `/health` y revocar la anterior. No cambiar el pepper durante una rotación normal: hacerlo invalida todas las credenciales existentes.

## Endpoints

| Método | Ruta | Scope |
|---|---|---|
| GET | `/health` | `health:read` |
| GET | `/businesses` | `businesses:read` |
| GET | `/businesses/{id}/summary` | `businesses:read` |
| GET | `/businesses/{id}/activity` | `businesses:read` + `metrics:read` |
| GET | `/metrics` | `metrics:read` |
| GET | `/subscriptions` | `subscriptions:read` |
| GET | `/billing` | `billing:read` |
| GET | `/product` | `product:read` |

El contrato de parámetros y respuestas está en [openapi.yaml](./openapi.yaml).

## Paginación, filtros y rangos

- `/businesses`, `/subscriptions` y `/billing`: `page` desde 1 y `pageSize` entre 1 y 100 (default 25).
- Comercios: filtros `search`, `country`, `industry`, `status`, `subscriptionStatus`.
- Suscripciones: filtros `status` y slug de `plan`.
- Actividad: `from` inclusivo, `to` exclusivo, ISO-8601 y máximo 366 días; granularidad `day`, `week` o `month`.
- Métricas globales: rango opcional; por defecto, últimos 90 días.
- Los buckets usan UTC. Semana comienza el lunes y mes el día 1.

Para comparar 7, 14, 30 o 90 días, enviar ese rango a `activity`. La respuesta incluye automáticamente `previousPeriod`, con la misma duración inmediatamente anterior.

## Semántica exacta de métricas

| Métrica | Definición |
|---|---|
| `businesses[].city` | Ciudad de la sucursal activa más antigua; `null` si no hay una. No existe una ciudad canónica a nivel `Business` |
| `businesses.registered` | Comercios no archivados, independientemente del estado o suscripción |
| `enabledActiveStatus` | `Business.isActive=true`, `status=ACTIVE` y no archivado |
| `activeSubscription` | Suscripción con estado `ACTIVE` o `TRIALING`; no implica pago confirmado |
| `withActivityInRange` | Comercios con al menos un `Visit` en el rango |
| `usingProductLast30Days` | Comercios con al menos un `Visit` en los 30 días anteriores a `to` |
| `checkins` | Filas `Visit.occurredAt` en `[from,to)` |
| `newCustomers` | Filas `Customer.createdAt` en `[from,to)` |
| `activeCustomers` | Clientes distintos con al menos un `Visit` en el rango; “activo” aquí no es `Customer.isActive` |
| `recurringCustomers` | Clientes distintos con al menos un `Visit.isReturn=true` en el rango |
| `bonusStampsAwarded` | Filas `RewardGoalBonusStamp.createdAt` en el rango |
| `stampsAwarded` | `null`: los sellos de visitas se derivan contra ciclos de metas y no existen como eventos independientes |
| `rewardsEarned` | Metas con `CustomerRewardGoal.unlockedAt` en el rango |
| `rewardsRedeemed` | Metas con `CustomerRewardGoal.redeemedAt` en el rango |
| `benefitsRedeemed` | Emisiones con `BenefitParticipation.redeemedAt` en el rango |
| `reviewsPublished` | Reseñas Google cuya fecha verificable `postedAt` cae en el rango; fechas desconocidas no cuentan |
| `campaignsCreated` | Campañas creadas en el rango; no equivale a campañas enviadas |
| `campaignExecutions` | Ejecuciones de campaña cuyo `executedAt` cae en el rango |
| adopción de feature | Cantidad de comercios con la configuración o al menos una fila histórica de esa feature; el denominador es comercios registrados |

## Suscripciones y billing

`Subscription` relaciona un comercio con el catálogo actual `Plan`. El esquema no guarda un snapshot contractual del precio. Por eso `priceSource` vale `current_plan_catalog_not_contract_snapshot`.

Flikker no tiene tablas de facturas ni un ledger de pagos del SaaS. `/billing` devuelve:

- `availability.invoices=false`;
- `availability.confirmedPayments=false`;
- listas vacías para facturas y pagos;
- renovaciones derivadas del fin del período de suscripciones activas, con `paymentStatus=null`.

Los pagos de `CommerceOrder` son ventas de cada comercio a sus propios consumidores y no son ingresos de Flikker; se excluyen deliberadamente. `PAST_DUE` es un estado persistido de suscripción, pero esta API no lo infiere desde fechas.

## Privacidad y auditoría

Las respuestas no seleccionan ni serializan nombre, teléfono, email, cumpleaños, sesión, OTP, tokens, conversaciones, reseñadores ni identidades de clientes finales. Solo se exponen IDs y nombres de comercios y agregados de consumidores.

Cada intento guarda método, ruta sin query string, resultado, credential ID cuando puede resolverse e IP seudonimizada con HMAC. No se guarda `Authorization`, token ni valores de filtros. `lastUsedAt` se actualiza en accesos aceptados.

## Rate limit y errores

Límite contractual: 30 solicitudes por minuto por IP de origen. El limiter corre antes de autenticación para cubrir también tokens inválidos. Respuesta de exceso: `429`. Jarvis debe respetar `Retry-After` cuando esté presente y aplicar backoff con jitter.

Errores habituales:

- `400`: DTO, fecha o rango inválido.
- `401`: token inválido, vencido o revocado.
- `403`: scopes insuficientes.
- `404`: comercio inexistente.
- `429`: rate limit.
- `503`: integración desactivada o sin configuración segura.

Los errores globales incluyen `statusCode`, `message`, `timestamp`, `path` y, si existe, `requestId`.

## Sincronización recomendada

- `/health`: al arrancar y cada 5 minutos.
- `/metrics`, `/subscriptions`, `/billing`, `/product`: cada 30–60 minutos.
- lista de comercios: cada 15–30 minutos.
- resumen/actividad de comercios analizados: cada 15 minutos; para backfill usar rangos mensuales y no superar 366 días.
- Evitar paralelismo agresivo; máximo 2–4 solicitudes simultáneas y cachear por la frecuencia anterior.

Ejemplo:

```bash
curl -H "Authorization: Bearer $JARVIS_FLIKKER_TOKEN" \
  "https://api.example.com/integrations/jarvis/v1/businesses/UUID/activity?from=2026-10-22T00:00:00Z&to=2026-11-21T00:00:00Z&granularity=day"
```

## Disponibilidad y limitaciones actuales

Disponibles: comercios, sucursales agregadas, clientes agregados, visitas, recurrencia, bonus stamps, metas/recompensas, canjes, beneficios, reseñas Google con fecha, campañas creadas, planes y suscripciones.

No disponibles o no confirmables: facturas SaaS, cobros SaaS, fecha real de pago, deuda inferida, precio contractual histórico, ciudad canónica del comercio, eventos independientes para todos los sellos, roadmap futuro estructurado. Estos campos se devuelven como `null`, lista vacía o con un motivo explícito, nunca como cero inventado.

## Despliegue

1. Configurar `JARVIS_TOKEN_PEPPER` con un secreto de alta entropía en el secret manager.
2. Mantener `JARVIS_INTEGRATION_ENABLED=false`.
3. Ejecutar `npm run prisma:generate --workspace=apps/api` y el flujo normal `prisma migrate deploy` en el entorno objetivo.
4. Desplegar el API.
5. Crear la credencial por CLI en el entorno administrativo y guardarla en el secret store de Jarvis.
6. Configurar la URL base y el token en Jarvis.
7. Cambiar `JARVIS_INTEGRATION_ENABLED=true` y reiniciar el API.
8. Verificar `/health`, scopes, `429` y registros de auditoría.

No se requiere ni se autoriza ejecutar esta migración directamente en producción desde el entorno de desarrollo.
