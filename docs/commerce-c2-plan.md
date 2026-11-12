# Flikker Commerce — C2: plan técnico

Estado: **plan actualizado, sin implementar**, con las decisiones del 2026-11-12:

- tiendas en `*.flikker.uy`;
- fotos en Supabase Storage;
- tienda estándar configurable por el comercio;
- diseños a medida como servicio adicional de Flikker.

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
