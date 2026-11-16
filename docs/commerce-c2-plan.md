# Flikker Commerce — C2: plan técnico

Estado: **C2.0 a C2.5 implementados en la rama local `commerce/c1`** (sin push ni deploy), con las decisiones del 2026-11-12:

- tiendas en `*.flikker.uy`;
- fotos en Supabase Storage;
- tienda estándar configurable por el comercio;
- diseños a medida como servicio adicional de Flikker.

Pendientes de C2 cerrados antes de C3 (2026-11-16): publicación de fotos todo o nada con reconciliación del bucket público, retiro automático de fotos de productos que dejan de verse, y aviso de cambios sin guardar al navegar dentro del panel. Diseño de C3: `docs/commerce-c3-design.md`.

Fuera de alcance: carrito, checkout, pagos y pedidos (C3+). Nada se publica: `POST /commerce/publish` sigue en 409 hasta que existan pedidos y un pago verificado.

---

## 0. Dependencias reales encontradas (verificado, solo lectura)

### DNS, TLS y enrutamiento de `flikker.uy`

| Qué | Estado actual |
|---|---|
| DNS | Cloudflare (`tate.ns.cloudflare.com`, `dayana.ns.cloudflare.com`) |
| `flikker.uy` | Apunta a **Vercel** (IP 216.198.79.65); responde 308 a `www`. Certificado Let's Encrypt solo para `flikker.uy` |
| `www.flikker.uy` | CNAME a Vercel (sitio institucional) |
| `*.flikker.uy` | **No existe**: un subdominio cualquiera da NXDOMAIN. No hay wildcard ni certificado comodín |
| App (panel y API) | **Railway**, en `flikker.site` (servidor `railway-hikari`) |
| Ruteo en la web | `apps/web/proxy.ts` ya intercepta todos los requests y reenvía `x-forwarded-host`: sirve para detectar el subdominio sin infraestructura nueva |

Lo que hay que agregar, **sin tocar el apex ni `www`**, que siguen en Vercel. Todo requiere tu autorización, porque es DNS de producción:

1. **En Railway** (servicio web): dominio personalizado `*.flikker.uy`. Railway entrega 2 CNAME y 1 TXT:
   - `*.flikker.uy` → destino de Railway (puede ir con proxy de Cloudflare);
   - `_acme-challenge.flikker.uy` → Railway, **sin proxy** (nube gris), para emitir el certificado;
   - TXT de verificación. Sin él, el comodín no se verifica.
2. **En Cloudflare:**
   - SSL **Full**: Railway indica que *Full (Strict) no funciona como se espera* con comodines.
   - El modo SSL es de toda la zona y hoy el apex sirve Vercel. Para no bajar el nivel de `flikker.uy` y `www`, la propuesta es una **Configuration Rule** que fije "Full" solo para `*.flikker.uy`. Hay que revisar el modo actual antes de tocar nada.
   - Universal SSL de Cloudflare cubre el comodín de primer nivel (`*.flikker.uy`). No hace falta Advanced Certificate Manager.
3. **Límite de dominios en Railway:** Hobby admite 2 por servicio y Pro 20. El servicio web ya tiene `flikker.site` (y quizás `www`). **Hay que confirmar el plan**: en Hobby el comodín puede no entrar.
4. **Propagación:** hasta 72 h según Railway. Mientras tanto, la vista previa vive en el panel (`flikker.site`), no en `flikker.uy`.

**Aislamiento por dominio:** la sesión del panel vive en `flikker.site`. Las tiendas en `flikker.uy` no comparten cookies con el panel: una tienda nunca puede leer la sesión del dueño.

### Supabase Storage

- **Hoy Supabase es solo la base Postgres.** El repo no tiene SDK de Supabase, ni variables `SUPABASE_*` o de Storage, ni código de buckets.
- El usuario de la base no tiene permiso sobre el esquema `storage`. No se pudo listar buckets, lo que es consistente con que Storage no se usa.
- **Plan actual: no verificable desde el repo.** Hay que mirarlo en el dashboard.
- Datos de la base hoy (solo lectura):
  - 51 MB en total;
  - 4 logos guardados como data URI (0,4 MB);
  - las tablas de Commerce todavía no existen en producción.

| Límite | Free | Pro |
|---|---|---|
| Almacenamiento incluido | 1 GB | 100 GB |
| Subida máxima por archivo | 50 MB | 500 GB |
| Egress | 5 GB | 250 GB |
| Egress cacheado | 5 GB | 250 GB |
| Image Transformations | **No** | Sí (100 imágenes origen, después USD 5 cada 1.000) |
| Pausa por inactividad | A la semana | Nunca |

**Lo que necesito para C2.1:**
- `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`, **solo en el backend**, nunca en la web.
- Un proyecto o entorno de desarrollo separado, o al menos buckets propios de desarrollo, para no probar contra producción.
- Crear los buckets de producción requiere tu autorización.

### Geoapify (verificado con la clave real, 10 créditos)

`GEOAPIFY_API_KEY` está en `apps/api/.env`. No se mostró ni se registró. **Resultado: 8 de 10 direcciones a 150 m o menos.**

| Dirección | Error | Confianza | Observación |
|---|---|---|---|
| Buenos Aires 678 | 40 m | 1 | OK |
| José Ellauri 350 | 55 m | 1 | OK |
| Bulevar Artigas 1825 | 12 m | 0,9 | OK |
| Av. Luis A. de Herrera 1290 | 40 m | 1 | OK |
| Av. 18 de Julio 1360 | 98 m | 1 | OK |
| Plaza Independencia | 53 m | 1 | OK |
| Palacio Legislativo | 21 m | 1 | OK |
| Estadio Centenario | 20 m | 1 | OK |
| **Av. Brasil 2800** | **302 m** | 0,75 | Interpolado sobre la avenida. Ojo: mi coordenada de referencia también era aproximada |
| **Rambla Gandhi y Ellauri** | **9.713 m** | 0,5 | **Incorrecta.** No interpreta esquinas con "y" y devuelve el centro de Montevideo |

**Corrección propuesta (C2.0, chica, antes de C2.1):**
- descartar resultados de nivel ciudad, departamento o país, o con confianza < 0,6;
- marcar "ubicación aproximada, ajustá el pin" entre 0,6 y 0,95;
- si una búsqueda de esquina no da resultado de calle, pedir una dirección con número.

Es la única dirección incorrecta, y hoy el dueño ya la corrige con el pin. Pero no conviene que el sistema proponga el centro de la ciudad como si fuera una dirección.

---

## Estado de implementación

### C2.0 — Geocodificación (hecho, commit `8428283`)

- **Clasificación de resultados** (`geo/geocode-quality.ts`):
  - se descartan los de ciudad, departamento, país, barrio o código postal, y los de confianza < 0,6;
  - **EXACT**: edificio o lugar con confianza ≥ 0,95, o calle con número;
  - el resto es **APPROXIMATE**;
  - Google y Nominatim nunca son EXACT.
- **Esquinas** ("y", "&", "and", "esq.", "esquina", "/"):
  - Geoapify no las resuelve como texto (devuelve el centro de Montevideo).
  - Se buscan las dos calles por tipo calle y se acepta la esquina solo si se tocan (≤ 120 m). Si no, `intersectionUnresolved` y se marca a mano.
  - **Nunca se devuelve el centro de la ciudad.**
  - Una esquina cuesta 2 créditos.
- **Barrio:** cada resultado trae el barrio oficial donde cae el punto y si coincide con el del proveedor.
- **Pin del local:** `commerce_stores.location_confirmed_at` (migración `20261122090000`). Un resultado aproximado queda pendiente y el paso 1 no se completa hasta confirmar o mover el pin.
- **`POST /commerce/coverage/address`** (el flujo del checkout): decide la cobertura solo con un resultado EXACT y coherente con el barrio. Si no, responde `NEEDS_CONFIRMATION`, `INTERSECTION_UNRESOLVED` o `NOT_FOUND`.
- **Verificado con la clave real:** "Av. Brasil 2800" vuelve como APPROXIMATE (confianza 0,75) y "Rambla Gandhi y Ellauri" como esquina no resuelta. Usó 3 créditos.

### C2.1 — Fotos (hecho, commit `d4e3f10`)

Implementado como se describe en §3, con estos ajustes:

- **Sin SDK de Supabase:** API REST (`storage/supabase-object-storage.ts`), una dependencia menos.
- **Adaptador local** (`storage/local-object-storage.ts`) para desarrollo y tests, con URLs firmadas HMAC.
- **Las URLs firmadas de subida de Supabase duran 2 h y no se pueden acortar.** El vencimiento corto lo aplica Flikker: `uploadExpiresAt` (10 min por defecto). Fuera de plazo se rechaza y se borra.
- **Dueños de fotos enchufables** (`media/media-owners.ts`): hoy logo y portada de la tienda; C2.2 suma productos.
- **Procesamiento:** síncrono en `complete`, con 2 imágenes en paralelo como máximo por proceso, tope de 40 MP y timeout de 20 s. La limpieza corre cada hora con BullMQ cuando hay Redis.
- **Los 4 logos existentes no se migran** (tarea aparte). `logoMediaId` y `coverMediaId` no se agregaron todavía: la asociación usa `ownerType` y `ownerId`.
- **Verificado en Docker:** la imagen de producción (`node:22-slim`), construida desde `git archive`, ejecuta el procesamiento compilado (ver "Integración de Sharp en Docker").

### C2.2 — Catálogo (hecho, commits `145d254`, `8f71dce`, `34f1073`)

- **Modelo** (`commerce_categories`, `commerce_products`, migración aditiva `20261124090000_commerce_catalog`):
  - precio y precio anterior en `Decimal(12,2)`; viajan como texto (`"350.50"`), nunca como float;
  - moneda copiada de la tienda en cada producto; la moneda de la tienda queda bloqueada si ya hay precios en otra;
  - slug único por tienda; `version` para bloqueo optimista (409 si otra pestaña editó);
  - estados `DRAFT`, `ACTIVE`, `INACTIVE`, `ARCHIVED`. "Agotado" es disponibilidad, no estado: `soldOutUntil` (medianoche de la tienda) o stock en 0;
  - `firstActivatedAt`: un producto que estuvo a la venta nunca se borra, solo se archiva. Solo un borrador que nunca se activó se borra de verdad;
  - restaurar un archivado que estaba activo lo deja pausado (nada se publica por sorpresa).
- **API** `/commerce/catalog` (OWNER y ADMIN, mismos guards). Todo se busca por `{ id, businessId }`; categorías y fotos tienen que ser del mismo negocio. Con Commerce desactivado responde 409 y los datos se conservan.
- **Fotos:** hasta 8 por producto (resolver `PRODUCT`), 1 por categoría (`CATEGORY`). Duplicar copia los archivos a rutas nuevas; si el proveedor falla a mitad, el producto se crea igual y se informa cuántas fotos se copiaron. Las miniaturas del listado se firman en lote.
- **Qué podrá ver el público:** `publicProductWhere()` en `catalog/catalog-rules.ts` (activo, no archivado, sin categoría o con categoría visible y no archivada). C2.4 tiene que usar ese filtro y además exigir la tienda publicada.
- **Auditoría:** alta, cambio de precio (de/a), cambio de estado, agotado hoy, archivar, restaurar, duplicar y borrar.
- **Panel:** Commerce → Productos y Categorías (`/dashboard/commerce/productos`, `/categorias`).
- **Para C3 (pedidos):** cada línea de pedido tiene que guardar una copia (nombre, precio, moneda, variante y adicionales elegidos) y referenciar el producto con `onDelete: SetNull` o `Restrict`. Nunca leer el precio del producto al mostrar un pedido viejo.

### C2.3 — Variantes y adicionales (hecho, commits `ca790b2`, `e6202e2`, `5400ae5`, `6132b00`)

- **Modelo** (migración aditiva `20261201090000_commerce_variants_modifiers`):
  - `commerce_products.has_variants`;
  - `commerce_variant_axes`: hoy un eje por producto; la tabla admite varios para combinarlos más adelante;
  - `commerce_product_variants`: precio final propio, SKU opcional (único entre las variantes vivas de la tienda), stock independiente, "se ofrece", "agotada hoy", orden, versión y archivado. El nombre es único dentro del producto, incluidas las archivadas;
  - `commerce_modifier_groups` y `commerce_modifier_options`: grupos reutilizables por tienda, selección única o múltiple, mínimo y máximo, y precio adicional exacto (0 o más);
  - `commerce_product_modifier_groups`: qué grupos usa cada producto y en qué orden.
- **Nunca se destruye nada:**
  - activar variantes conserva el precio y el stock del producto, y desactivarlas los vuelve a usar; las variantes quedan guardadas;
  - quitar una opción la archiva y conserva su ID; un grupo usado no se puede borrar (`Restrict`), solo archivar;
  - un grupo compartido muestra a qué productos afecta. Si el cambio toca precios, disponibilidad o reglas y lo usan 2 o más productos, hay que confirmarlo (`POST modifier-groups/:id/preview`, luego `PUT` con `confirmImpact`).
- **Precio:** `catalog/pricing.ts` → `quoteSelection()` es puro y usa Decimal: precio base o de la variante + adicionales, valida mínimo y máximo, duplicados, opciones agotadas y grupos imposibles. `POST products/:id/quote` lo expone.
  - El resultado trae `snapshot`: producto, variante, opciones, precios unitarios y total, moneda.
  - **C3 tiene que guardar ese snapshot en cada línea y recalcularlo en el backend al confirmar**, nunca aceptar un total del navegador.
- **Disponibilidad:**
  - con variantes, el stock del producto no cuenta y hace falta al menos una variante vendible;
  - un grupo obligatorio sin opciones suficientes disponibles deja el producto agotado y aparece como aviso en el panel.
- **Panel:** variantes y adicionales en la edición del producto, sin tocar la alta rápida; página Commerce → Adicionales; vista previa interactiva con el precio calculado en el backend.

### C2.4 — Tienda online pública y vista previa privada (hecho, rama local)

- **Infraestructura verificada antes de tocar nada:**
  - `proxy.ts` **no** detectaba subdominios: solo protegía `/dashboard`. Ahora resuelve las tiendas.
  - `*.flikker.uy` sigue sin existir en DNS. No se tocó DNS, Cloudflare, Railway ni Vercel.
- **Ruteo** (`apps/web/src/storefront/host.ts` + `proxy.ts`):
  - el tenant sale **solo** del encabezado `Host`; `X-Forwarded-Host` y el marcador interno no se pueden falsificar (el proxy lo borra en cualquier otro host);
  - `{sub}.flikker.uy` con una sola etiqueta válida → rewrite a `/tienda/{sub}`. Reservados (la misma lista que la API, un test lo compara), varios niveles y formatos inválidos → 404;
  - en un host de tiendas no existe el panel: `/dashboard`, `/login` y `/api/proxy` quedan dentro de `/tienda/{sub}` y dan 404. A la tienda no le llega ninguna cookie;
  - desarrollo sin DNS: `{sub}.localhost:3100` o la ruta directa `/tienda/{sub}` (siempre `noindex`);
  - dominios propios: sería otro `kind` de `resolveStoreHost`, con una tabla de dominios verificados (no implementado).
- **API** (`StorefrontModule`, aparte de `CommerceModule` por el throttler):
  - `GET /public/stores/:subdomain`, `GET .../products/:slug`, `POST .../products/:slug/quote`, `GET .../brand/:kind`;
  - **404 idéntico** para una tienda inexistente, no publicada (`≠ ACTIVE`) o de un negocio suspendido o inactivo;
  - contrato `StorefrontData` armado con listas explícitas: sin `businessId`, SKU, stock exacto, versiones ni configuración interna;
  - `/commerce/storefront/preview` (JWT + tenant + OWNER/ADMIN, `no-store`, `X-Robots-Tag: noindex`): los mismos datos que vería el público.
- **Disponibilidad:** `publicProductWhere()`, más variantes ofrecidas y vendibles, stock, "agotado hoy", grupos obligatorios imposibles (`blockedGroupIds()`, con las reglas de `groupIssue`) y opciones archivadas o apagadas. El pendiente de C2.3 quedó corregido: los filtros del panel usan la misma regla.
- **Precio:** siempre `quoteSelection()` en el backend. La web solo formatea. La cotización pública no devuelve el snapshot (lleva SKU).
- **Fotos:**
  - tienda pública: **solo** fotos copiadas al bucket público (`publishedAt`), nunca firmadas;
  - vista previa: URLs firmadas del bucket privado, **en una sola firma en lote** (también en el detalle del panel);
  - logo y portada de C1 (data URI en la base): en la tienda pública se sirven aparte, con caché inmutable por versión; nunca SVG.
- **Rate limit:** la API no confía en `X-Forwarded-For`. Con `STOREFRONT_PROXY_KEY` (la misma en web y API), la cotización se limita por visitante y el render del servidor no consume cupo. Sin la clave, se limita por IP de la conexión.
- **Caché:** los datos públicos se leen **sin caché**. Con revalidación cada 60 s, una tienda despublicada se seguía viendo (verificado en local). C3 tiene que llamar a `revalidateTag("storefront:{sub}")` en cada cambio de estado o catálogo antes de volver a cachear.
- **Tema estándar** (`apps/web/src/storefront/themes/standard`):
  - registro de temas y contrato `HomeProps`/`ProductProps`; un tema no llama a la API ni calcula precios, y nunca hay código del comercio;
  - colores del comercio validados (`#rrggbb`) y con contraste AA garantizado;
  - Fraunces e Instrument Sans; fotos responsive (`srcset` 400/800/1600) y Flikker discreto en el pie;
  - `SelectionPanel` acepta `onAdd` para C3. Hoy nadie lo pasa: no hay botones de compra.
- **SEO:** metadatos y Open Graph por tienda y producto, canónica al subdominio, JSON-LD `Product`, y `robots.txt` y `sitemap.xml` por tienda. Solo se indexa una tienda publicada servida desde su propio host.
- **Verificado con un build de producción** (`next build` + servidor standalone): el rewrite es interno y el marcador llega. En `next dev`, `{sub}.localhost` se reenvía como rewrite externo; solo ahí los links usan `X-Forwarded-Host` como respaldo.
- **Pendiente para publicar de verdad:**
  - DNS y TLS del comodín (§0) y `trustHostHeader` en Railway, verificado con el dominio real;
  - el flujo de publicación (C3), que tiene que copiar las fotos al bucket público e invalidar la caché;
  - el proyecto Supabase de desarrollo, para probar la entrega real de fotos públicas.

### C2.5 — Diseño de la tienda y temas (hecho, rama local)

- **Sin duplicar la identidad:** título, descripción, colores y portada son los campos de C1 (`publicName`, `description`, `primaryColor`, `secondaryColor`, `coverImageUrl`), con la misma validación de imagen. Diseño solo manda los que cambiaron.
- **Migración aditiva** `20261210090000_commerce_design_themes`:
  - `commerce_stores`: `theme_key`, `theme_version`, `theme_settings` (JSON validado), `design_version` (bloqueo optimista) y `design_updated_at`;
  - `commerce_products.featured_position` (0..7);
  - `commerce_theme_grants` (tema a medida × negocio; revocar deja la fecha).
- **Opciones cerradas** (`design/design-rules.ts`, con espejo en la web y un test que compara las listas):
  - 5 fondos claros;
  - 5 tipografías (editorial, moderno, minimalista, elegante, cercano), cargadas con `next/font` sin precarga;
  - portada banner, dividida o mínima, alineada a la izquierda o centrada;
  - tarjetas redondeadas, minimalistas o editoriales;
  - catálogo en cuadrícula o lista, con densidad amplia o compacta;
  - secciones opcionales (portada, destacados, categorías, descripción, contacto). **Horarios y condiciones de retiro y delivery, con la política de cancelación, no se pueden ocultar.**
- **Lectura y escritura:** la lectura es tolerante (completa con valores válidos, así una actualización de tema no rompe nada); la escritura es estricta (claves o valores fuera de lista → 400).
- **Contraste:** el texto de los botones tiene que llegar a 4.5:1 con blanco u oscuro, y el color principal a 3:1 contra el fondo. Diseño no deja guardar colores ilegibles, y en la tienda los colores viejos de C1 se oscurecen al mostrarse.
- **API:**
  - `GET/PUT /commerce/design`: una escritura por "Guardar"; 409 si otra pestaña guardó antes; nunca cambia el estado de la tienda;
  - `PUT /commerce/design/featured`: lista completa y ordenada, hasta 8, misma tienda, sin archivados;
  - `/platform/commerce/themes`: listar, habilitar y revocar temas a medida, solo administradores de Flikker;
  - el contrato de la tienda suma `design` (tema efectivo y opciones) y `featured` (con las reglas públicas: sin pausados ni categorías ocultas; los agotados se marcan).
- **Temas:** el catálogo de temas (API) define clave, versión, acceso (`all` o `granted`), valores propios y `migrate()`; el registro de la web, los componentes.
  - Un permiso revocado o un tema retirado → la tienda vuelve sola al estándar y conserva sus opciones.
  - **Atelier** es un tema a medida de ejemplo, que reutiliza componentes del estándar y no está habilitado para ningún negocio.
- **Commerce → Diseño:**
  - vista previa en vivo con los cambios sin guardar (`postMessage` solo entre el editor y su iframe, mismo origen), escritorio y celular;
  - Guardar, Descartar y Restaurar predeterminado; aviso de cambios sin guardar (también al cerrar la pestaña);
  - selector de destacados.
- **Pendientes de C2.4 revisados:** el JSON-LD ya no declara disponibilidad de compra mientras no se pueda comprar. Los datos públicos siguen sin caché hasta tener la invalidación de C3.

### Límites y costos configurables (API)

| Variable | Default | Para qué |
|---|---|---|
| `COMMERCE_MEDIA_MAX_UPLOAD_BYTES` | 10 MB | Tamaño máximo por archivo |
| `COMMERCE_MEDIA_MAX_PER_BUSINESS` | 500 | Fotos vivas por negocio |
| `COMMERCE_MEDIA_MAX_STORED_BYTES_PER_BUSINESS` | 150 MB | Espacio por negocio (todas las versiones) |
| `COMMERCE_MEDIA_MAX_PENDING_PER_BUSINESS` | 20 | Subidas simultáneas |
| `COMMERCE_MEDIA_UPLOAD_TTL_SECONDS` | 600 | Vencimiento del permiso de subida |
| `COMMERCE_MEDIA_SIGNED_READ_TTL_SECONDS` | 600 | Vida de las URLs privadas (panel, vista previa) |
| `COMMERCE_MEDIA_PUBLIC_CACHE_SECONDS` | 31536000 | Caché de fotos públicas (URL nueva al reemplazar) |
| `COMMERCE_MEDIA_UNATTACHED_TTL_HOURS` | 24 | Fotos sin asociar se descartan |
| `COMMERCE_MEDIA_PURGE_GRACE_DAYS` | 30 | Archivos de fotos borradas se conservan |
| `COMMERCE_MEDIA_MAX_PROCESSING_ATTEMPTS` | 3 | Reintentos ante errores del proveedor |
| `COMMERCE_MEDIA_CLEANUP_CRON` | `17 * * * *` | Frecuencia de la limpieza |
| `COMMERCE_GEOCODER_DAILY_LIMIT` | 2.500 | Tope diario de búsquedas (una esquina = 2) |
| `COMMERCE_MAX_PRODUCTS_PER_STORE` | 1.000 | Productos no archivados por tienda |
| `COMMERCE_MAX_CATEGORIES_PER_STORE` | 100 | Categorías no archivadas por tienda |
| `COMMERCE_MAX_PHOTOS_PER_PRODUCT` | 8 | Fotos por producto (nunca más de 8) |
| `COMMERCE_MAX_VARIANTS_PER_PRODUCT` | 20 | Variantes vivas por producto |
| `COMMERCE_MAX_MODIFIER_GROUPS_PER_PRODUCT` | 10 | Grupos de adicionales por producto |
| `COMMERCE_MAX_OPTIONS_PER_GROUP` | 30 | Opciones por grupo |
| `COMMERCE_MAX_MODIFIER_GROUPS_PER_STORE` | 200 | Grupos vivos por tienda |

**Costo estimado en Supabase Free:** una foto procesada pesa unos 100-250 KB entre las 4 versiones (el original se borra). Con los defaults, un negocio usa como máximo 150 MB, y los 1 GB del plan alcanzan para unos 6 negocios en el tope. Antes de abrir a más comercios o publicar tiendas, conviene pasar a Pro o bajar `COMMERCE_MEDIA_MAX_STORED_BYTES_PER_BUSINESS`.

### Variables de entorno para Supabase Storage (desarrollo)

Se configuran **localmente en `apps/api/.env`**, que no se commitea. Nunca van en la web ni en el chat:

```
COMMERCE_STORAGE_PROVIDER=supabase
SUPABASE_URL=https://<proyecto-de-desarrollo>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service role key del proyecto de desarrollo>
SUPABASE_STORAGE_ENVIRONMENT=development
# opcionales
COMMERCE_STORAGE_PRIVATE_BUCKET=commerce-private
COMMERCE_STORAGE_PUBLIC_BUCKET=commerce-public
```

Después, una sola vez: `node apps/api/scripts/storage-setup.cjs`, con esas variables, para crear los buckets.

Sin estas variables, desarrollo usa el disco local:
- `COMMERCE_STORAGE_PROVIDER=local` (o sin definir);
- `COMMERCE_STORAGE_LOCAL_DIR` (por defecto `apps/api/.storage-local`, ignorado por git);
- `COMMERCE_STORAGE_LOCAL_SECRET` (si falta, usa `JWT_SECRET`).

En producción, sin configuración explícita, el almacenamiento queda desactivado.

### Integración de Sharp en Docker

```
git archive --format=tar HEAD | docker build -t flikker-api-check -
docker run --rm -i --entrypoint node flikker-api-check - < apps/api/scripts/sharp-docker-check.cjs
```

Se construye desde `git archive` por prolijidad. Desde el commit `0daa6a9`, `.dockerignore` excluye los `.env` de todas las carpetas (salvo `.env.example`) y las claves, así que `docker build .` tampoco copia secretos. Se verificó en la etapa de build y en la imagen final.

## 1. Qué se reutiliza de C1

| De C1 | Uso en C2 |
|---|---|
| `CommerceStore`: identidad, colores, subdominio, horarios, moneda, zona horaria, estados y `publicationBlockers` | Encabezado de la tienda, precios, "Abierto ahora". Se suman bloqueos: sin productos activos, fotos pendientes |
| Guards `JwtGuard → TenantGuard → CheckinV2Guard → RolesGuard` | Igual en todo el panel |
| Asistente, autoguardado, `readApiError`, componentes del panel | Editor de productos y "Diseño de la tienda" |
| Barrios y `POST /commerce/coverage` | "¿Llega a tu casa?" en la tienda (solo consulta) |
| `public-experience-theme.ts` (contraste medido) | Colores de la tienda siempre legibles |
| Throttler de `/public`, `AuditService` | API pública, auditoría de precios y estado |
| `COMMERCE_STORE_DOMAIN` (ya vale `flikker.uy`) y reglas de subdominio | Ruteo `*.flikker.uy` |
| BullMQ y Redis (workers existentes) | Procesado de fotos fuera del request |

## 2. Modelo de datos (Prisma, todo aditivo)

Todas las tablas llevan `businessId` (con índice) y `storeId`. Borrar archiva. Los precios son `Decimal(12,2)` en la moneda de la tienda.

```prisma
enum CommerceProductStatus { DRAFT ACTIVE HIDDEN }
enum CommerceAvailability  { AVAILABLE SOLD_OUT }      // "Agotado hoy" manual
enum CommerceMediaStatus   { UPLOADING PROCESSING READY REJECTED }
enum CommerceMediaOwner    { PRODUCT STORE_LOGO STORE_COVER CATEGORY }

model CommerceCategory { id, businessId, storeId, name, slug, description?, position, active, archivedAt  @@unique([storeId, slug]) }

model CommerceProduct {
  id, businessId, storeId, categoryId?
  name, slug, description?
  price           Decimal          // base o "desde" si tiene variantes
  compareAtPrice  Decimal?
  status          CommerceProductStatus @default(DRAFT)
  availability    CommerceAvailability  @default(AVAILABLE)
  trackStock      Boolean @default(false)
  stockQuantity   Int?
  featured        Boolean @default(false)
  variantLabel    String?          // "Tamaño" (un eje en C2)
  position        Int
  version         Int @default(0)  // bloqueo optimista
  archivedAt      DateTime?
  @@unique([storeId, slug])
}

model CommerceProductVariant { id, businessId, productId, name, price Decimal, trackStock, stockQuantity?, active, position, archivedAt }
model CommerceModifierGroup  { id, businessId, storeId, name, minSelect, maxSelect, archivedAt }   // reutilizable
model CommerceModifierOption { id, businessId, groupId, name, priceDelta Decimal, active, position }
model CommerceProductModifierGroup { productId, groupId, position  @@id([productId, groupId]) }

model CommerceMedia {
  id, businessId, storeId
  owner        CommerceMediaOwner
  ownerId      String?
  status       CommerceMediaStatus @default(UPLOADING)
  /// Ruta del original en el bucket privado. La genera el backend.
  originalPath String
  /// Tamaños generados: { thumb, sm, md, lg } → ruta. Sin URLs: se arman al servir.
  renditions   Json?
  /// Si las renditions están copiadas al bucket público (solo producto ACTIVE).
  publishedAt  DateTime?
  version      Int @default(1)     // cambia la URL al reemplazar: caché sin invalidar
  mimeType, sizeBytes, width, height, checksum
  alt          String?
  position     Int
  createdAt, archivedAt
  @@index([ownerId, position])
}
```

Columnas nuevas en `CommerceStore`:

- `logoMediaId?` y `coverMediaId?`;
- `themeKey @default("standard")`;
- `themeSettings Json?`.

## 3. Fotos en Supabase Storage (C2.1)

### Abstracción

```ts
interface ObjectStorage {
  createSignedUpload(bucket, path, opts: { contentType: string }): Promise<{ url: string; token: string; expiresAt: Date }>;
  download(bucket, path): Promise<Buffer>;
  put(bucket, path, bytes, opts: { contentType: string; cacheControl: string; upsert?: boolean }): Promise<void>;
  copy(fromBucket, fromPath, toBucket, toPath): Promise<void>;
  remove(bucket, paths: string[]): Promise<void>;
  signedReadUrl(bucket, path, ttlSeconds): Promise<string>;
  publicUrl(bucket, path): string;
}
```

- **`SupabaseObjectStorage`**: con `@supabase/storage-js`, el cliente oficial solo de Storage, más liviano que el SDK completo. Usa la *service role key*, solo en el backend.
- **`LocalObjectStorage`**: disco, para desarrollo y tests (CI sin red).
- Migrar a R2 = otra implementación de la interfaz. Commerce no cambia.

### Buckets y rutas aisladas

| Bucket | Acceso | Contenido |
|---|---|---|
| `commerce-private` | **Privado**. Límite de bucket 10 MB y tipos `image/jpeg`, `image/png`, `image/webp`, `image/heic` | Originales subidos y versiones de productos en borrador, ocultos o de tiendas no publicadas |
| `commerce-public` | Público, solo lectura | Versiones optimizadas de productos `ACTIVE` de tiendas publicables. Nada más |

- Rutas: `{businessId}/{storeId}/{mediaId}/v{version}/{rendition}.webp`. Todos los segmentos los genera el backend; ningún path viene del cliente.
- En los buckets no hay políticas para `anon` ni `authenticated`: todo pasa por el backend con la service role.

### Flujo

1. `POST /commerce/media/uploads { owner, ownerId?, contentType, sizeBytes }`.
   - Valida rol, pertenencia del producto, tipo declarado, tamaño (≤ 10 MB) y límite de fotos por producto.
   - Crea `CommerceMedia` en `UPLOADING` y devuelve una **URL firmada de subida** (`createSignedUploadUrl`) con su token.
2. El navegador sube directo a `commerce-private`. El bucket rechaza tipos y tamaños fuera de su límite.
3. `POST /commerce/media/:id/complete`. El backend:
   - descarga el original;
   - **verifica formato real por magic bytes** y dimensiones (mínimo 300 px, máximo 8.000 px);
   - pasa a `PROCESSING` y encola el trabajo.
4. El worker usa `sharp`:
   - `rotate()` según EXIF y después **quita todos los metadatos**, GPS incluido (sharp no copia metadatos salvo que se pida);
   - genera versiones WebP: `thumb` 200×200 recortada (miniatura del catálogo), `sm` 400, `md` 800 y `lg` 1600;
   - las guarda en `commerce-private`, borra el original subido y marca `READY`;
   - una imagen inválida queda `REJECTED`, con el motivo visible para el dueño.
5. **Publicar fotos:** cuando el producto pasa a `ACTIVE` y la tienda está `ACTIVE` (C3), las versiones se copian a `commerce-public` con `cacheControl: public, max-age=31536000, immutable`.
   - Si el producto vuelve a `DRAFT` o `HIDDEN`, o se archiva, se borran de `commerce-public`.
   - En C2, como nada se publica, el bucket público queda vacío. La vista previa usa **URLs firmadas** del privado (TTL 1 h).

**Ningún archivo nuevo va a Postgres:** la base solo guarda rutas y metadatos. Los 4 logos en data URI se migran con un script idempotente, y las columnas viejas quedan como respaldo.

### Orden, reemplazo y borrado seguros

- **Orden:** `CommerceMedia.position` y `POST /commerce/products/:id/media/reorder` (lista completa, validada).
- **Reemplazar:** se sube una foto nueva (otro `mediaId`, URL nueva). Cuando está `READY` toma la posición de la anterior, que se archiva. Nunca se sobrescribe un archivo en uso.
- **Borrar:** primero se archiva la fila y deja de servirse. Los archivos se eliminan en un job con reintentos. Las fotos huérfanas (`UPLOADING` de más de 24 h) se limpian solas.

### Caché y optimización sin Image Transformations (compatible con Free)

- Los tamaños se generan al subir (sharp), no al servir: no depende de la función Pro.
- Las URLs públicas cambian con `v{version}`, así que el `max-age` de un año es seguro y no hace falta invalidar.
- En la tienda, `next/image` usa un **loader propio** que elige `sm`, `md` o `lg` según el ancho. Next no reprocesa (`unoptimized` por imagen): se evita pagar dos veces la optimización.
- `remotePatterns` se restringe a `<proyecto>.supabase.co/storage/v1/object/public/commerce-public/**`.

### Presupuesto en Free

Una foto procesada pesa unos 250 KB entre todos sus tamaños, y el original se borra. Con 1 GB entran alrededor de 4.000 fotos. Los 5 GB de egress alcanzan para el piloto con miniaturas de unos 15 KB. Hay que vigilar dos cosas:

- **Cuotas:** se suma una alerta interna al 70 % de uso, con un conteo de bytes por negocio en `CommerceMedia`.
- **Pausa del proyecto Free tras 1 semana sin actividad:** con la app en uso diario no debería pasar. Pero si la base y el storage comparten proyecto, una pausa afecta a toda la plataforma.

Recomiendo pasar a Pro **antes de publicar tiendas reales** (C3).

**Dependencias nuevas:**
- `@supabase/storage-js`: cliente oficial de Storage.
- `sharp`: procesado de imágenes. Binario nativo: hay que validar el build del Dockerfile al inicio de C2.1.

## 4. Catálogo (C2.2) y variantes y adicionales (C2.3)

- **Categorías:** CRUD, orden y slug único por tienda.
- **Productos:**
  - estado y "Agotado hoy";
  - stock opcional por producto o variante (0 = agotado, sin reservas hasta C3);
  - destacados, precio tachado y bloqueo optimista (`version`).
- **Variantes:** un eje ("Tamaño"), con precio absoluto por variante.
- **Adicionales:** grupos reutilizables entre productos, con mínimo y máximo validados (0 ≤ mín ≤ máx ≤ cantidad de opciones) y precio adicional ≥ 0.
- **Límites:**
  - 1.000 productos;
  - 20 variantes por producto;
  - 10 grupos por producto;
  - 30 opciones por grupo;
  - 8 fotos por producto.
- `AuditLog` registra los cambios de precio y estado.

## 5. Tienda pública en `*.flikker.uy` (C2.4)

- **Ruteo:**
  - `proxy.ts` detecta `{sub}.flikker.uy`, sin contar `www` ni el apex, que siguen en Vercel.
  - Hace un rewrite interno a `app/(storefront)/tienda/[subdomain]/...`, un grupo sin sesión ni layout del panel.
  - Los subdominios reservados nunca se rutean.
- **API pública** (con throttler):

  | Endpoint | Devuelve |
  |---|---|
  | `GET /public/stores/:subdomain` | Datos de la tienda |
  | `GET /public/stores/:subdomain/catalog` | Catálogo |
  | `POST /public/stores/:subdomain/coverage` | Cobertura |

  - Solo campos públicos: sin `businessId`, stock exacto, emails ni costos.
  - **404 si la tienda no está `ACTIVE`**: en C2, siempre.
- **Vista previa del dueño:** en el panel (`flikker.site/dashboard/commerce/vista-previa`), con un token HMAC de 24 h para compartir internamente.
  - `noindex`, con una franja "Vista previa".
  - Fotos por URL firmada del bucket privado.
- **Rendimiento y SEO:**
  - Server Components, `revalidateTag` al editar.
  - Metadata y Open Graph por tienda; `sitemap.xml` y `robots.txt` por subdominio, con `noindex` hasta `ACTIVE`.
- **Puesta en marcha del dominio:** se configura cuando lo autorices (§0). Hasta entonces, el ruteo por subdominio se prueba en local con hosts de prueba (`cafelaesquina.localhost`) y tests del proxy.

## 6. Personalización (C2.5)

- **Tienda estándar, configurable por el comercio** (`themeSettings`, validado en el servidor). Página "Diseño de la tienda" con vista previa en vivo:
  - colores de la identidad, con contraste medido;
  - estilo de tarjetas (foto grande o compacta), bordes y densidad;
  - tipografía de una lista cerrada de 4 pares;
  - mostrar u ocultar secciones (destacados, horarios, "¿Llega a tu casa?");
  - orden de categorías.
- **Diseños personalizados (servicio adicional de Flikker):** un registro de temas en código (`storefront/themes/<key>`).
  - Todos reciben el mismo contrato tipado `StorefrontData` y los mismos slots.
  - `themeKey` lo asigna Flikker. El comercio no lo elige ni lo edita.
  - Cada tema pasa tests de contrato y de accesibilidad.
  - **No se acepta HTML, CSS ni JS del comercio.**
  - El cobro del servicio queda fuera del sistema. No se toca facturación.

## 7. Migraciones (todas aditivas, se aplican en producción solo con tu OK)

1. `commerce_c2_media`: `CommerceMedia`, enums, `logoMediaId` y `coverMediaId`.
2. `commerce_c2_catalog`: categorías, productos y variantes.
3. `commerce_c2_modifiers`: grupos, opciones y la tabla puente.
4. `commerce_c2_theme`: `themeKey` y `themeSettings`.

Los buckets **no son migraciones de Prisma**. Se crean con un script idempotente (`scripts/storage-setup.cjs`, con nombres, privacidad, límite de tamaño y tipos). Corre contra desarrollo libremente y contra producción solo con autorización.

## 8. Fases

| Fase | Contenido | Tests clave |
|---|---|---|
| **C2.0** (chica) | Filtro de resultados de Geoapify: descarta nivel ciudad, marca "aproximado" | Respuestas de ciudad descartadas, umbrales |
| **C2.1 Fotos** | `ObjectStorage` (Supabase y local), buckets, subida firmada, verificación, worker sharp, orden, reemplazo, borrado, migración de logos | Magic bytes, EXIF quitado, tamaños, rutas por negocio (tenancy), privado no expuesto, huérfanos, reemplazo sin perder la foto |
| **C2.2 Catálogo** | Categorías y productos, estado, disponibilidad y stock; lista y editor | CRUD, slugs, límites, Decimal, bloqueo optimista, aislamiento |
| **C2.3 Variantes y adicionales** | Eje de variantes, grupos reutilizables | min/max, precios, reutilización |
| **C2.4 Tienda pública** | `(storefront)`, ruteo `*.flikker.uy`, API pública, vista previa, SEO | Solo `ACTIVE` público, contrato de campos, reservados, token |
| **C2.5 Personalización y temas** | `themeSettings`, página Diseño, registro de temas | Contraste, validación, contrato de temas, accesibilidad |

## 9. Riesgos

- ~~**`.dockerignore` no excluía `apps/api/.env`**~~ — resuelto en `0daa6a9` (ver "Integración de Sharp en Docker").
- **Subidas tardías:** la URL firmada de Supabase sigue sirviendo 2 h aunque Flikker la venza a los 10 min. Un archivo que llega tarde nunca se procesa ni se asocia; la limpieza lo vuelve a borrar durante `max(2 h, TTL) + 1 h`. Falta verificarlo contra un proyecto real de desarrollo.
- **Topes y caché por proceso:** los de geocodificación y el semáforo de sharp son por instancia; con varias réplicas se multiplican.

- **Supabase Free:**
  - 1 GB y 5 GB de egress.
  - Pausa del proyecto por inactividad, que comparte la base productiva.
  - Sin transformaciones: mitigado generando los tamaños al subir.
  - Pasar a Pro antes de C3.
- **Comodín en Railway:**
  - posible límite de dominios en Hobby;
  - Cloudflare en "Full" (no Strict) solo para `*.flikker.uy`;
  - hasta 72 h de propagación.
- **`sharp` en el contenedor:** validar el build antes de avanzar.
- **Proyecto único de Supabase:** si desarrollo usa el mismo proyecto que producción, hay riesgo de mezclar datos. Recomiendo buckets o un proyecto de desarrollo separados.
- **Geoapify:** las esquinas con "y" fallan. Se mitiga en C2.0 y con el pin manual.

## 10. Lo que necesito para empezar

1. **Supabase:**
   - plan actual del proyecto;
   - `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` de un entorno de desarrollo (o permiso para crear buckets de desarrollo en el proyecto actual);
   - después, OK para crear los buckets de producción.
2. **Railway:** plan del servicio web, por el límite de dominios.
3. **Cloudflare:** OK para agregar el comodín `*.flikker.uy`, `_acme-challenge` y el TXT, y la regla SSL "Full" solo para el comodín. Lo hacés vos o me das acceso. No se toca nada de producción sin tu autorización.
4. Aprobación de C2.0 (filtro de Geoapify) y de este plan.
