# Flikker — Traspaso a otra computadora (2026-12-01)

Estado para retomar el desarrollo exactamente donde quedó. Sin secretos: las variables van solo por nombre.

## Rama y repositorio

- **Repositorio:** https://github.com/fabriziorodriguez2/flikker-os (**público**; ver "Seguridad").
- **Rama de trabajo:** `commerce/c1`. Contiene `main` local (Intelligence) + Commerce C1–C5.5. **No está desplegada ni mergeada.**
- **Producción:** sale de `origin/main` (`0dfdf38`). `commerce/c1` va 160+ commits adelante y nunca se mergeó.
- `intelligence/release-prep` e `intelligence/adaptive-limits` ya están en GitHub y dentro de `commerce/c1`.

## Herramientas

- Node **24.x** (CI usa Node 20; las imágenes Docker, Node 22) y npm **11.x**. Docker Desktop, para PostgreSQL 16 y Redis 7.

## Instalar y levantar

```bash
git clone https://github.com/fabriziorodriguez2/flikker-os.git
cd flikker-os
git checkout commerce/c1
npm ci
docker compose up -d            # postgres (localhost:5432, postgres/postgres, base flikker_os) + redis
```

Copiá tus `.env` privados (ver abajo) a `apps/api/.env` y `apps/web/.env.local`.

> ⚠️ `apps/api/.env` apunta a la base de **PRODUCCIÓN**. Para desarrollar, exportá siempre `DATABASE_URL` de una base local antes de cualquier comando de Prisma o de tests. Nunca `migrate dev`, `reset` ni `db push` contra producción.

```bash
# Bases locales (las que usan los tests y la demo)
docker exec flikker-postgres psql -U postgres -c "create database flikker_ci_c2" -c "create database flikker_e2e_demo"
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/flikker_ci_c2?schema=public"
npx prisma migrate deploy --schema apps/api/prisma/schema.prisma   # ídem con flikker_e2e_demo
npm run prisma:generate --workspace=apps/api

npm run dev:api     # API NestJS (PORT, por defecto 3000)
npm run dev:web     # web Next.js (3001)
```

La demo local de Commerce (`flikker_e2e_demo`, tienda `cafelaesquina`, usuario `demo@flikker.local`) **no viaja con git**: es una base local. Si la necesitás, hacé un `pg_dump` de esa base en esta PC y restaurala en la nueva. Es solo de prueba, no tiene datos reales.

## Variables de entorno (solo nombres; ver `.env.example`)

- **API:** `DATABASE_URL`, `JWT_*`, `GOOGLE_*`, `API_BASE_URL`, `WEB_BASE_URL`, `APP_PUBLIC_URL`, `WEB_PUBLIC_URL`, `WIDGET_BASE_URL`, `REDIS_*`, `WHATSAPP_PROVIDER`, `WHAPI_*`, `WASENDER_API_KEY`, `RESEND_*`, `MERCADO_PAGO_*` (suscripciones), `SCRAPE_DO_TOKEN`, `GOOGLE_PLACES_API_KEY`, `GOOGLE_BUSINESS_PROFILE_*`, `CHECKIN_PRESENCE_SECRET`, `AI_*`, `OPENAI_API_KEY`, `SIMULATION_*`, `FLIKKER_OWNER_*`, `PRO_*_CHECKOUT_URL`, `JARVIS_*`.
- **API, Commerce (solo local por ahora):** `COMMERCE_STORE_DOMAIN`, `COMMERCE_TRACKING_SECRET`, `COMMERCE_STORAGE_PROVIDER`, `COMMERCE_LOCAL_PUBLIC_CART`, `COMMERCE_BUYER_OTP_MODE`, `COMMERCE_OTP_SIMULATED_OUTBOX`, `COMMERCE_STORE_DEV_ORIGIN_PORT`, `COMMERCE_MP_*`, `STOREFRONT_PROXY_KEY`.
- **Web:** `API_URL`, `WEB_PUBLIC_URL`, `WIDGET_BASE_URL`, `NEXT_PUBLIC_SUPPORT_WHATSAPP`, `NEXT_PUBLIC_COMMERCE_STORE_DOMAIN`, `STOREFRONT_PROXY_KEY`, `STOREFRONT_ALLOW_LOCALHOST`, `MI_FLIKKER_ORIGIN`, `MAINTENANCE_MODE`.

## Migraciones que NO están en `origin/main` (34)

No se aplicaron en producción por esta tarea. El contenedor de la API ejecuta `prisma migrate deploy` al arrancar, así que **desplegar `commerce/c1` las aplicaría automáticamente**.

- **Fix:** `20260813120000_message_templates_business_fk`.
- **Intelligence (10):** `20261109…` a `20261118090000_policy_adaptive_limits`.
- **Jarvis:** `20261121130000_jarvis_integration_credentials`.
- **Commerce (22):** `20261119090000_commerce_c1_store_setup` … `20261226090000_commerce_orders_account_index`. La lista completa está en `docs/commerce-launch-readiness.md` §5.

## Servicios externos

Supabase (Postgres de producción), Railway (web `flikker.site` y API), Vercel (sitio `flikker.uy`), Redis, Resend (email), Whapi/Wasender (WhatsApp), Mercado Pago (suscripciones), Google (OAuth, Places, Business Profile), Scrape.do, OpenAI. Commerce no usa ninguno real todavía: todo es simulado o local.

## Tests

```bash
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/flikker_ci_c2?schema=public"
npm run test:discovery --workspace=apps/api   # Jest ve todos los archivos (335)
npm test --workspace=apps/api                 # ~4300 tests
npm test --workspace=apps/web                 # ~1060 tests
npm run typecheck && npm run lint
# Recorridos Playwright de Commerce (base demo, servidores en 3100/3101): e2e/commerce/walkthrough-c5*.cjs
```

## Estado de C5 y próxima tarea

- Hechos: **C5.1** (sellos por compras), **C5.2** (login de comprador por OTP simulado), **C5.3** ("Continuar con Mi Flikker"), **C5.4** (reclamo de compras de invitado; D1: elección obligatoria de para quién es el pedido) y **C5.5** (Mis compras en Mi Flikker). Detalle en `docs/commerce-c5-loyalty.md` §16–§21.
- **Próxima tarea: C5.6, "Repetir compra"** (requisitos en §21.7). C5.5 ya está terminada.
- Bloqueantes de lanzamiento: `docs/commerce-launch-readiness.md` §4. OTP real sin validar, límites por IP de C5.3 compartidos detrás del servidor web, 22 migraciones.

## Seguridad (acción pendiente)

`.claude/settings.local.json` estuvo versionado desde agosto de 2026 con cadenas de conexión que incluyen la contraseña de la base de producción, en un repositorio **público**. Desde `commerce/c1` ya no se versiona, pero sigue en el historial. **Hay que rotar la contraseña de la base en Supabase** y actualizar `DATABASE_URL` en Railway y en los `.env` privados. Considerá también hacer el repositorio privado.

## Mantenimiento hasta el 1.º de enero de 2027

- **Código:** rama `maintenance/2027-01` (`5a4d98c`), creada desde `origin/main` (`0dfdf38`). Solo cambia `apps/web/proxy.ts` y agrega `apps/web/src/maintenance.ts` y su test: nada de API, Prisma, migraciones ni dependencias. **No incluye Commerce.**
- **Activar en `flikker.site` (Railway, servicio web):**
  1. Mergear `maintenance/2027-01` en `main` (o apuntar el servicio web a esa rama).
  2. En el servicio **web**, agregar la variable `MAINTENANCE_MODE=1`.
  3. Redesplegar el servicio web.
  4. Verificar: `curl -sI https://flikker.site/dashboard` → `503` con `retry-after`.
  - Si el servicio API también despliega desde `main`, se reconstruye igual que hoy: las mismas migraciones de `origin/main`, ninguna nueva.
- **Activar en `flikker.uy` / `www.flikker.uy` (Vercel):** es otro proyecto, no está en este repo. Opciones: redirigir temporalmente el dominio a `flikker.site`, o publicar una página de mantenimiento en ese proyecto.
- **Retirar:** quitar `MAINTENANCE_MODE` (o ponerla en `0`) y redesplegar el web. Con la variable apagada el comportamiento es idéntico al actual (verificado). No reactiva ventas ni nada automáticamente.
- **Sigue funcionando:** API, PostgreSQL, webhooks (Mercado Pago de suscripciones y otros, que llaman a la API) y jobs programados. Mientras esté activo, la web no atiende login, panel, Mi Flikker, check-in por QR, beneficios ni la redirección de QR (`/l/...`): todo muestra la pantalla. El widget de reseñas embebido en sitios de comercios sigue funcionando.

### Estado al 2026-12-01 (publicado)

- `main` = `adf5432` (rama `maintenance/2027-01`). El mantenimiento viene **encendido por defecto en el código** porque no había acceso a Railway. Railway despliega solo al cambiar `main`.
- **En mantenimiento (503):** `flikker.site` y `app.flikker.uy` (servicio web).
- **Sin cambios:** `flikker.uy` / `www.flikker.uy` (Vercel, otro proyecto). La API no se redesplegó ("watched paths not modified").
- El healthcheck de Railway (`healthcheck.railway.app`) ve la aplicación normal; si viera el 503, el deploy falla, como pasó con `120ff73`.
- **Retirar sin acceso a Railway:**
  ```bash
  git checkout main && git pull
  git revert --no-edit adf5432 120ff73 5a4d98c
  git push origin main
  ```
- **Retirar con acceso a Railway:** variable `MAINTENANCE_MODE=0` en el servicio web y redesplegar.
- **Retomar Commerce:** seguir en `commerce/c1`, que no incluye el mantenimiento. Nunca desplegarla tal cual (migraciones pendientes).
