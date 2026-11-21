# Integración interna Jarvis v1

API interna, exclusivamente de lectura, para que Jarvis analice la salud comercial de Flikker. El prefijo es `/integrations/jarvis/v1`; se mantiene fuera de las APIs de comercios, clientes y administración de plataforma.

## URL base y autenticación

En producción, Jarvis debe configurar:

```text
https://flikker-api-production.up.railway.app/integrations/jarvis/v1
```

Cada solicitud usa una credencial exclusiva:

```http
Authorization: Bearer fkj_<selector>_<secret>
```

El token tiene 256 bits aleatorios de secreto. La base guarda solamente su selector aleatorio y un HMAC-SHA-256 hecho con `JARVIS_TOKEN_PEPPER`; nunca guarda el token recuperable. La integración falla cerrada y responde `503` mientras `JARVIS_INTEGRATION_ENABLED` no sea exactamente `true` o falte el pepper.

El token no es JWT, sesión, token de impersonación ni token de plataforma. Los guards normales no lo reconocen y este guard se usa únicamente en este controlador GET. No existe ninguna ruta POST, PUT, PATCH o DELETE en el módulo.

## Scopes

| Scope                | Acceso                                                        |
| -------------------- | ------------------------------------------------------------- |
| `health:read`        | Salud y versión del contrato                                  |
| `businesses:read`    | Lista, resumen y actividad de cualquier comercio              |
| `metrics:read`       | Métricas globales; también requerido para actividad histórica |
| `subscriptions:read` | Suscripciones y precios de catálogo asociados                 |
| `billing:read`       | Disponibilidad de información de facturación y renovaciones   |
| `product:read`       | Módulos y planes                                              |

Para el set completo, crear la credencial sin `--scopes`. El acceso cross-tenant solo existe dentro de este prefijo y exige los scopes de integración. `TenantGuard` y los guards JWT no fueron modificados.

## Crear, rotar y revocar credenciales

1. Definir `DATABASE_URL` y un `JARVIS_TOKEN_PEPPER` de al menos 32 caracteres en el entorno administrativo del API.
2. Aplicar la migración por el proceso normal de despliegue.
3. Crear una credencial (el token aparece una sola vez):

```bash
npm run jarvis:credentials --workspace=apps/api -- create --name "Jarvis OS local" --token-file <ruta-temporal-inexistente>
```

Scopes limitados y vencimiento opcional:

```bash
npm run jarvis:credentials --workspace=apps/api -- create --name "Jarvis analytics" --scopes businesses:read,metrics:read --expires-at 2027-01-31T00:00:00Z --token-file <ruta-temporal-inexistente>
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

| Método | Ruta                        | Scope                              |
| ------ | --------------------------- | ---------------------------------- |
| GET    | `/health`                   | `health:read`                      |
| GET    | `/businesses`               | `businesses:read`                  |
| GET    | `/businesses/{id}/summary`  | `businesses:read`                  |
| GET    | `/businesses/{id}/activity` | `businesses:read` + `metrics:read` |
| GET    | `/metrics`                  | `metrics:read`                     |
| GET    | `/subscriptions`            | `subscriptions:read`               |
| GET    | `/billing`                  | `billing:read`                     |
| GET    | `/product`                  | `product:read`                     |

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

| Métrica                  | Definición                                                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `businesses[].city`      | Ciudad de la sucursal activa más antigua; `null` si no hay una. No existe una ciudad canónica a nivel `Business`                 |
| `businesses.registered`  | Comercios no archivados, independientemente del estado o suscripción                                                             |
| `enabledActiveStatus`    | `Business.isActive=true`, `status=ACTIVE` y no archivado                                                                         |
| `activeSubscription`     | Suscripción con estado `ACTIVE` o `TRIALING`; no implica pago confirmado                                                         |
| `withActivityInRange`    | Comercios con al menos un `Visit` en el rango                                                                                    |
| `usingProductLast30Days` | Comercios con al menos un `Visit` en los 30 días anteriores a `to`                                                               |
| `checkins`               | Filas `Visit.occurredAt` en `[from,to)`                                                                                          |
| `newCustomers`           | Filas `Customer.createdAt` en `[from,to)`                                                                                        |
| `activeCustomers`        | Clientes distintos con al menos un `Visit` en el rango; “activo” aquí no es `Customer.isActive`                                  |
| `recurringCustomers`     | Clientes distintos con al menos un `Visit.isReturn=true` en el rango                                                             |
| `bonusStampsAwarded`     | Filas `RewardGoalBonusStamp.createdAt` en el rango                                                                               |
| `stampsAwarded`          | `null`: los sellos de visitas se derivan contra ciclos de metas y no existen como eventos independientes                         |
| `rewardsEarned`          | Metas con `CustomerRewardGoal.unlockedAt` en el rango                                                                            |
| `rewardsRedeemed`        | Metas con `CustomerRewardGoal.redeemedAt` en el rango                                                                            |
| `benefitsRedeemed`       | Emisiones con `BenefitParticipation.redeemedAt` en el rango                                                                      |
| `reviewsPublished`       | Reseñas Google cuya fecha verificable `postedAt` cae en el rango; fechas desconocidas no cuentan                                 |
| `campaignsCreated`       | Campañas creadas en el rango; no equivale a campañas enviadas                                                                    |
| `campaignExecutions`     | Ejecuciones de campaña cuyo `executedAt` cae en el rango                                                                         |
| adopción de feature      | Cantidad de comercios con la configuración o al menos una fila histórica de esa feature; el denominador es comercios registrados |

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
  "https://flikker-api-production.up.railway.app/integrations/jarvis/v1/businesses/UUID/activity?from=2026-10-22T00:00:00Z&to=2026-11-21T00:00:00Z&granularity=day"
```

## Disponibilidad y limitaciones actuales

Disponibles: comercios, sucursales agregadas, clientes agregados, visitas, recurrencia, bonus stamps, metas/recompensas, canjes, beneficios, reseñas Google con fecha, campañas creadas, planes y suscripciones.

No disponibles o no confirmables: facturas SaaS, cobros SaaS, fecha real de pago, deuda inferida, precio contractual histórico, ciudad canónica del comercio, eventos independientes para todos los sellos, roadmap futuro estructurado. Estos campos se devuelven como `null`, lista vacía o con un motivo explícito, nunca como cero inventado.

## Auditoria de pruebas previa al despliegue

La corrida original registro 52 suites fallidas y 372 fallos individuales: 294 por limite de conexiones PostgreSQL, 56 por autenticacion SCRAM sin password util y 22 abortos/cascadas de suites de integracion. Al repetir contra PostgreSQL 16 limpio, con las 136 migraciones aplicadas, 51 de esas 52 suites pasaron individualmente. `commerce-media.integration.spec.ts` paso dentro de la primera repeticion, pero otra ejecucion termino con el crash nativo de Windows `0xC0000409`, sin assertion fallida. El mismo crash tambien interrumpio la corrida global despues de varias suites verdes.

Conclusion: no se encontro un fallo funcional reproducible dentro de las 52 suites; los fallos originales fueron de entorno PostgreSQL. No obstante, no se declara la suite global completamente verde: el crash nativo del runner en Windows debe confirmarse en CI Linux con PostgreSQL 16 antes de produccion.

El test aislado de rate limiting de Jarvis paso 5/5. La migracion completa, incluida la version con indices concurrentes, se aplico correctamente desde una base PostgreSQL 16 vacia. Debe repetirse sobre una copia representativa durante el preflight final.

## URL productiva verificada

La API productiva es `https://flikker-api-production.up.railway.app`. El host responde al endpoint publico existente `/plans`. `api.flikker.site` no tiene DNS y `flikker.site` es el frontend, no la URL directa de esta integracion.

## Proceso real de despliegue y bloqueos

Railway arranca actualmente el backend con `start:release`, que ejecuta `prisma generate`, `prisma migrate deploy` y luego `start:prod`. El `Dockerfile` tambien intenta ejecutar `prisma migrate deploy` antes de iniciar.

Hay dos bloqueos que deben resolverse o verificarse antes de autorizar produccion:

1. `migrate deploy` aplica **todas** las migraciones pendientes, no solo `20261121130000_jarvis_integration_credentials`. Este checkout contiene migraciones posteriores. Hay que obtener `prisma migrate status` contra produccion y revisar la lista exacta antes de ejecutar nada.
2. `prisma` esta en `devDependencies`, mientras la etapa productiva del Dockerfile usa `npm ci --omit=dev`. Si Railway usa esa imagen, el comando de migracion puede no tener Prisma CLI. La migracion debe correr como release job con dependencias de desarrollo disponibles, o Prisma CLI debe estar disponible explicitamente en esa etapa.

La migracion Jarvis no contiene `DROP`, `DELETE`, `TRUNCATE`, `UPDATE`, cambios de tipo ni eliminacion de columnas. Crea dos tablas, sus claves/indices y siete indices de lectura. Los indices sobre tablas existentes usan `CREATE INDEX CONCURRENTLY` para no bloquear escrituras; aun asi consumen I/O y deben probarse primero sobre una copia representativa. Si una creacion concurrente se interrumpe, comprobar y retirar cualquier indice `INVALID` antes de reintentar.

## Configuracion segura de produccion

Variables del servicio API en Railway:

```text
JARVIS_INTEGRATION_ENABLED=false
JARVIS_TOKEN_PEPPER=<secreto exclusivo, aleatorio y de 48 bytes codificado en base64>
```

El pepper no se comparte con Jarvis, no se guarda en Git y no debe aparecer en terminales, tickets o logs. Generarlo localmente sin imprimirlo, dejandolo solo en el portapapeles para pegarlo directamente en el secret manager:

```powershell
$pepperBytes = [byte[]]::new(48)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($pepperBytes) } finally { $rng.Dispose() }
[Convert]::ToBase64String($pepperBytes) | Set-Clipboard
[Array]::Clear($pepperBytes, 0, $pepperBytes.Length)
```

Confirmar visualmente en Railway solo que ambas claves existen y que `JARVIS_INTEGRATION_ENABLED` sigue en `false`; no copiar el valor del pepper de vuelta. La integracion debe permanecer desactivada durante migracion, despliegue, creacion de credenciales y preflight.

## Procedimiento previo a autorizacion

Ejecutar estos pasos desde un release job autorizado y conectado al servicio API, sin mostrar valores de variables:

```bash
npm ci
npm run prisma:generate --workspace=apps/api
npm exec --workspace=apps/api -- prisma migrate status
npm run typecheck --workspace=apps/api
npm run build --workspace=apps/api
```

Antes de `migrate deploy`, guardar y presentar para autorizacion:

- commit a desplegar y servicio/entorno Railway seleccionados;
- backup/PITR confirmado y hora del ultimo restore probado;
- lista exacta de migraciones pendientes;
- cantidad de filas y tamano de `Customer`, `visits`, `customer_reward_goals`, `reward_goal_bonus_stamps`, `benefit_participations` y `CampaignExecution`;
- ensayo en una copia y planes `EXPLAIN (ANALYZE, BUFFERS)` de `/metrics` y actividad de 30/90 dias;
- ventana, responsable y rollback disponibles.

Solo despues de autorizacion explicita se permite ejecutar:

```bash
npm run prisma:migrate:deploy --workspace=apps/api
```

Luego se despliega el API todavia con la integracion desactivada. No ejecutar seed en produccion.

## Crear la credencial exclusiva sin registrarla

Usar todos los scopes de lectura para la credencial operativa:

```text
health:read,businesses:read,metrics:read,subscriptions:read,billing:read,product:read
```

Crear un archivo temporal inexistente y pedir al CLI que escriba el token alli. La salida del comando solo contiene metadatos:

```powershell
$tokenPath = Join-Path ([IO.Path]::GetTempPath()) ("jarvis-" + [guid]::NewGuid().ToString("N") + ".secret")
npm run jarvis:credentials --workspace=apps/api -- create --name "Jarvis OS production" --scopes "health:read,businesses:read,metrics:read,subscriptions:read,billing:read,product:read" --token-file $tokenPath
```

Importar el contenido de `$tokenPath` directamente en el secret store local de Jarvis, sin imprimirlo, bajo `FLIKKER_API_TOKEN`. Configurar ademas:

```text
FLIKKER_API_BASE_URL=https://flikker-api-production.up.railway.app/integrations/jarvis/v1
```

Eliminar el archivo temporal en cuanto Jarvis confirme que el secreto fue guardado. En Windows un borrado normal no garantiza borrado forense; por eso el archivo debe vivir solo el tiempo imprescindible y en un volumen cifrado. No incluirlo en backups ni sincronizacion.

Para comprobar scopes insuficientes, crear una segunda credencial temporal solo con `health:read`, cargarla como `JARVIS_LIMITED_TOKEN` durante el smoke test y revocarla inmediatamente al terminar.

## Activacion y pruebas de humo

Primero, con `JARVIS_INTEGRATION_ENABLED=false`, comprobar que `/health` responde `503`. Luego solicitar una segunda autorizacion operativa para cambiarla a `true` y reiniciar/redeployar el API. Ejecutar el smoke test desde una maquina autorizada; no imprime tokens ni cuerpos de respuesta:

```powershell
$env:JARVIS_BASE_URL = "https://flikker-api-production.up.railway.app/integrations/jarvis/v1"
$env:JARVIS_TOKEN = <cargar desde el secret store, sin literal en el historial>
$env:JARVIS_LIMITED_TOKEN = <cargar credencial temporal, opcional>
npm run jarvis:smoke --workspace=apps/api
```

El script cubre autenticacion ausente/invalida, todos los endpoints, paginacion, ausencia de campos PII de consumidores, agregados, semantica de billing y umbral de respuesta. Para verificar `429`, ejecutarlo al final con `JARVIS_SMOKE_RATE_LIMIT=true`; esto consume la cuota de la IP durante esa ventana.

No dejar tokens como variables persistentes en el perfil de shell. Al terminar, limpiar las variables del proceso y revocar la credencial temporal.

## Rendimiento y limites operativos

- Las listas tienen `pageSize <= 100`; los rangos estan limitados a 366 dias; el rate limit es 30 solicitudes/minuto/IP.
- Las consultas por comercio usan indices compuestos `businessId + fecha`; `/metrics` usa ademas `visits(occurred_at)` para rangos globales.
- No hay N+1 por fila. Sin embargo, actividad y evolucion materializan timestamps/eventos del rango en memoria para construir buckets. Por eso la activacion queda condicionada a validar 30 y 90 dias con volumenes productivos representativos.
- Empezar Jarvis con concurrencia 1 y las frecuencias recomendadas; subir como maximo a 2 solo despues de observar latencia, memoria, CPU, conexiones y `pg_stat_statements` durante 24 horas.
- Umbral inicial del smoke: 5 segundos por endpoint (`JARVIS_SMOKE_MAX_RESPONSE_MS`); cualquier exceso bloquea la activacion.

## Revocacion y apagado inmediato

Ante latencia anormal, acceso inesperado o sospecha de filtracion:

1. Cambiar primero `JARVIS_INTEGRATION_ENABLED=false` en Railway y reiniciar/redeployar el API. Esto corta todas las credenciales.
2. Revocar la credencial afectada:

   ```bash
   npm run jarvis:credentials --workspace=apps/api -- revoke --id <credential-id>
   ```

3. Retirar `FLIKKER_API_TOKEN` de Jarvis y detener sus sincronizaciones.
4. Revisar `integration_access_logs` por credential ID, outcome, path e IP seudonimizada; nunca buscar o registrar el token.
5. Si el pepper pudo quedar expuesto, rotarlo **despues** del apagado. Esto invalida todas las credenciales; crear nuevas solo tras cerrar el incidente.

La migracion de esquema no necesita revertirse para apagar la funcion. No borrar tablas durante un incidente: desactivar y revocar es inmediato y preserva auditoria.

## Resumen de despliegue

1. Configurar `JARVIS_TOKEN_PEPPER` con un secreto de alta entropía en el secret manager.
2. Mantener `JARVIS_INTEGRATION_ENABLED=false`.
3. Ejecutar `npm run prisma:generate --workspace=apps/api` y el flujo normal `prisma migrate deploy` en el entorno objetivo.
4. Desplegar el API.
5. Crear la credencial por CLI en el entorno administrativo y guardarla en el secret store de Jarvis.
6. Configurar la URL base y el token en Jarvis.
7. Cambiar `JARVIS_INTEGRATION_ENABLED=true` y reiniciar el API.
8. Verificar `/health`, scopes, `429` y registros de auditoría.

No se requiere ni se autoriza ejecutar esta migración directamente en producción desde el entorno de desarrollo.
