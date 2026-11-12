# Flikker Commerce — C2: propuesta técnica

Estado: **propuesta, sin implementar.** Requiere aprobación y tres decisiones (ver al final).

C2 cubre el catálogo y la tienda pública. Quedan afuera el carrito, el checkout, los pagos y los pedidos (C3+).

---

## 1. Objetivo

El comercio carga lo que vende y lo ve en una tienda propia, con su marca, en `mitienda.<dominio>`. C2 entrega:

- catálogo con categorías, productos, variantes y adicionales;
- fotos en almacenamiento externo;
- disponibilidad y stock opcional;
- tienda pública por subdominio, con un diseño estándar y personalización visual acotada;
- arquitectura de temas preparada para diseños a medida.

En C2 la tienda **no se publica**. `POST /commerce/publish` sigue en 409 hasta que existan pedidos y un pago verificado (C3). El dueño ve su tienda en **vista previa**. La URL pública responde 404 hasta que el estado sea `ACTIVE`.

## 2. Qué se reutiliza de C1

| De C1 | Uso en C2 |
|---|---|
| `CommerceStore`: nombre, descripción, logo, portada, colores, subdominio, horarios, moneda, zona horaria | Encabezado de la tienda, moneda de los precios, "Abierto ahora" |
| Estados y `publicationBlockers` | Se suman bloqueos de C2: catálogo sin productos activos, fotos pendientes |
| Guards `JwtGuard → TenantGuard → CheckinV2Guard → RolesGuard` | Igual en todos los endpoints del panel |
| Patrón de asistente, autoguardado, `readApiError`, componentes del panel | Editor de productos y página "Diseño de la tienda" |
| Barrios y `POST /commerce/coverage` | Bloque "¿Llega a tu casa?" en la tienda (solo consulta) |
| `public-experience-theme.ts` / `loyalty-card-theme.ts` (contraste medido) | Colores de la tienda: el dueño no puede dejarla ilegible |
| Throttler de `/public`, `AuditService`, scripts de datos | Endpoints públicos, auditoría de cambios de precio |
| Logo y portada como data URI | Se migran a almacenamiento externo (C2.1) |

## 3. Modelo de datos (Prisma, todo aditivo)

Todas las tablas llevan `businessId`, con índice, y `storeId`. Borrar archiva (`archivedAt`). Los precios son `Decimal(12,2)` en la moneda de la tienda.

```prisma
enum CommerceProductStatus { DRAFT ACTIVE HIDDEN }      // HIDDEN: existe pero no se ve
enum CommerceAvailability  { AVAILABLE SOLD_OUT }        // "Agotado hoy", manual
enum CommerceMediaStatus   { PENDING READY REJECTED }
enum CommerceMediaOwner    { PRODUCT STORE_LOGO STORE_COVER CATEGORY }

model CommerceCategory {
  id, businessId, storeId
  name        String            // 1-60
  slug        String            // único por tienda
  description String?
  position    Int
  active      Boolean @default(true)
  archivedAt  DateTime?
  @@unique([storeId, slug])
}

model CommerceProduct {
  id, businessId, storeId
  categoryId      String?        // un producto, una categoría (simple; ver riesgos)
  name            String         // 1-80
  slug            String         // único por tienda
  description     String?        // texto plano, 1.000 máx.
  price           Decimal        // precio base (o "desde" si tiene variantes)
  compareAtPrice  Decimal?       // precio tachado, opcional
  status          CommerceProductStatus @default(DRAFT)
  availability    CommerceAvailability  @default(AVAILABLE)
  trackStock      Boolean @default(false)
  stockQuantity   Int?           // solo si trackStock; 0 => agotado automático
  featured        Boolean @default(false)
  variantLabel    String?        // "Tamaño" (un eje de variantes en C2)
  position        Int
  version         Int @default(0)  // bloqueo optimista en ediciones
  archivedAt      DateTime?
  @@unique([storeId, slug])
  @@index([storeId, status, position])
}

model CommerceProductVariant {     // "Chica / Mediana / Grande"
  id, businessId, productId
  name           String
  price          Decimal          // precio absoluto, no diferencia: más claro para el dueño
  trackStock     Boolean @default(false)
  stockQuantity  Int?
  active         Boolean @default(true)
  position       Int
  archivedAt     DateTime?
}

model CommerceModifierGroup {      // "Adicionales", "Elegí tu salsa" — reutilizable
  id, businessId, storeId
  name       String
  minSelect  Int @default(0)
  maxSelect  Int @default(1)      // validado: 0 <= min <= max <= opciones
  archivedAt DateTime?
}
model CommerceModifierOption {
  id, businessId, groupId
  name       String
  priceDelta Decimal @default(0)  // +40 por "extra queso"; >= 0
  active     Boolean @default(true)
  position   Int
}
model CommerceProductModifierGroup { productId, groupId, position  @@id([productId, groupId]) }

model CommerceMedia {
  id, businessId, storeId
  owner       CommerceMediaOwner
  ownerId     String?             // productId / categoryId
  storageKey  String @unique      // commerce/{businessId}/{mediaId}/original
  variants    Json?               // { "400": url, "800": url, "1600": url } (webp)
  mimeType, sizeBytes, width, height
  alt         String?
  position    Int
  status      CommerceMediaStatus @default(PENDING)
  checksum    String?
  createdAt, archivedAt
}
```

Columnas nuevas en `CommerceStore`:

- `themeKey` (`'standard'` por defecto);
- `themeSettings Json?` (validado, ver §7);
- `logoMediaId?` y `coverMediaId?`.

`logoUrl` y `coverImageUrl` quedan como respaldo durante la migración.

**Límites del MVP:**
- 1.000 productos por tienda;
- 20 variantes por producto;
- 10 grupos de adicionales por producto;
- 30 opciones por grupo;
- 8 fotos por producto.

## 4. Fotos y almacenamiento externo

Se usa una interfaz `ObjectStorage` (`presignPut`, `head`, `getRange`, `delete`, `publicUrl`) con dos implementaciones:

- **S3 compatible** (R2, Supabase Storage o AWS S3);
- **disco local**, para desarrollo y tests.

**Flujo** (el archivo nunca pasa por la API; los bytes sí se verifican en el servidor):

1. `POST /commerce/media/uploads { owner, ownerId?, contentType, sizeBytes }`.
   - Valida la pertenencia del dueño, el tipo (JPEG, PNG, WebP o AVIF; no SVG) y el tamaño (≤ 8 MB).
   - Crea `CommerceMedia` en estado PENDING y devuelve una URL firmada de PUT, válida 5 minutos, con el tipo y tamaño fijados.
2. El navegador sube directo al bucket.
3. `POST /commerce/media/:id/complete`.
   - `head` y lectura de los primeros bytes: verifica tamaño y tipo real por magic bytes.
   - Encola el procesado con BullMQ, que ya está en el stack.
4. El worker usa `sharp`: quita EXIF (incluido el GPS), corrige la rotación y genera WebP de 400, 800 y 1600 px.
   - Marca READY o REJECTED.
   - Los originales y las variantes huérfanas se limpian a las 24 h.
5. **Tenancy:** el `storageKey` lo genera siempre el servidor. Un id de otro negocio da 404.

**Dependencias nuevas:**
- `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`: un solo cliente sirve para R2, Supabase y S3.
- `sharp`: procesado de imágenes; corre en el worker, no en el request.

**Recomendación de proveedor: Cloudflare R2.** No cobra salida de datos, que es lo que más pesa en una tienda pública. Es compatible con S3 y suma un CDN con dominio propio (`img.<dominio>`).

**Alternativa: Supabase Storage.** Tiene la ventaja de que ya existe un proyecto. Antes habría que confirmar plan, cuotas y que no comparta el bucket con nada productivo.

**Migración de logo y portada:** un script idempotente sube los data URI existentes como `CommerceMedia` y llena `logoMediaId` y `coverMediaId`. Las columnas viejas no se borran en C2.

## 5. Disponibilidad y stock (opcional)

- `status` decide si el producto existe para el público: `DRAFT` no se ve, `HIDDEN` se oculta sin borrar.
- `availability = SOLD_OUT` es el "Agotado hoy" manual: se muestra, pero no se puede pedir (en C3).
- Stock opcional, por producto o por variante (`trackStock` + `stockQuantity`). Con 0, la tienda lo muestra agotado sin tocar `availability`.
  - En C2 el stock es un número que el dueño edita.
  - El descuento real, con reserva al pagar, llega en C3 con pedidos: tabla de movimientos e idempotencia por pedido.
- **Fuera de C2:** disponibilidad por horario de cada producto ("solo al mediodía"). El modelo lo admite después con una columna `availabilitySchedule Json?`.

## 6. Tienda pública con subdominio

- **DNS y TLS:**
  - Registro comodín `*.<dominio>` apuntando al servicio web.
  - Dominio comodín en Railway, que emite certificados por subdominio. Hay que confirmarlo en la cuenta.
  - Mientras tanto hay una ruta de respaldo por path: `<app>/t/<subdominio>`.
- **Ruteo:** `apps/web/proxy.ts` ya intercepta todos los requests.
  - Si el host es `<sub>.<COMMERCE_STORE_DOMAIN>`, hace un rewrite interno a `app/(storefront)/tienda/[subdomain]/...`, un grupo de rutas separado del panel, sin sesión ni layout del panel.
  - Los subdominios reservados nunca se rutean.
- **API pública** (`/public/stores/...`, con throttler):

  | Endpoint | Devuelve |
  |---|---|
  | `GET /public/stores/:subdomain` | Identidad, tema, horarios, estado "abierto ahora", modalidades |
  | `GET /public/stores/:subdomain/catalog` | Categorías activas y productos `ACTIVE`, con variantes, adicionales y fotos READY |
  | `POST /public/stores/:subdomain/coverage` | ¿Llega a esta dirección? Solo dice sí o no, el barrio y la tarifa |

  - Solo campos públicos: sin `businessId`, costos, stock exacto (solo "agotado"), ni emails internos.
  - Responde 404 si la tienda no está `ACTIVE`.
- **Vista previa del dueño:** misma pantalla, con un token HMAC de 24 h (`/dashboard/commerce/vista-previa` y un link para compartir internamente). Ignora el estado, lleva `noindex` y una franja "Vista previa: tu tienda todavía no está publicada".
- **Rendimiento y SEO:**
  - Server Components, con caché de datos y `revalidateTag('store:<id>')` al editar el catálogo.
  - Metadata y Open Graph por tienda; `sitemap.xml` y `robots.txt` por subdominio, con `noindex` hasta `ACTIVE`.
  - Imágenes con `next/image` desde el CDN, con `remotePatterns` restringido al dominio de imágenes.

## 7. Personalización y diseños

- **Diseño estándar ("Clásico Flikker"):** el mismo cuidado visual del panel.
  - Encabezado con portada y logo.
  - Navegación de categorías fija al hacer scroll.
  - Destacados.
  - Tarjetas de producto con foto, precio y "Agotado".
  - Ficha con variantes y adicionales (solo informativa en C2).
  - Horarios, modalidades y "¿Llega a tu casa?".
  - Mobile primero.
- **Personalización acotada (`themeSettings`, validado en el servidor):**
  - Colores: los de la identidad, con contraste medido (reusa `public-experience-theme.ts`).
  - Estilo de tarjetas (foto grande o compacta), radio de bordes y densidad.
  - Tipografía elegida de una lista cerrada de 4 pares.
  - Mostrar u ocultar secciones (destacados, horarios, cobertura).
  - Vista previa en vivo dentro de "Diseño de la tienda".
- **Diseños a medida:** un registro de temas en código (`storefront/themes/<key>`).
  - Todos reciben el mismo contrato tipado `StorefrontData` y exportan los mismos slots.
  - `themeKey` elige el tema.
  - Los hace el equipo de Flikker, con revisión y tests de contrato y accesibilidad.
  - **No se acepta HTML, CSS ni JS del comercio**, por riesgo de XSS, suplantación y tiendas rotas.
  - Así un diseño especial se vende sin abrir un page builder, que está fuera de alcance.

## 8. Interfaces del panel

| Ruta | Contenido |
|---|---|
| `/dashboard/commerce/catalogo` | Lista con búsqueda, filtros (categoría, estado, agotados) y orden por arrastre, con alternativa de teclado (subir/bajar) |
| `/dashboard/commerce/catalogo/[id]` | Editor por secciones con autoguardado: datos, precio, fotos (subida múltiple con progreso), variantes, adicionales, disponibilidad y stock |
| `/dashboard/commerce/categorias` | Categorías y grupos de adicionales reutilizables |
| `/dashboard/commerce/diseno` | Personalización con vista previa en vivo |
| Administración de la tienda (C1) | Suma un checklist "Para publicar" con los bloqueos reales |

**Endpoints del panel** (OWNER y ADMIN), todos bajo `/commerce`:

- `categories` y `products`: CRUD.
- `products/:id/variants` y `modifier-groups`.
- `products/reorder`.
- `media/uploads`, `media/:id/complete`, `media/:id` (DELETE archiva).
- `theme`.

Los cambios de precio y estado quedan en `AuditLog`.

## 9. Migraciones (todas aditivas)

1. `commerce_c2_media`: `CommerceMedia`, sus enums, y `logoMediaId` y `coverMediaId` en `CommerceStore`.
2. `commerce_c2_catalog`: categorías, productos y variantes.
3. `commerce_c2_modifiers`: grupos, opciones y la tabla puente.
4. `commerce_c2_theme`: `themeKey` y `themeSettings`.

Ninguna toca tablas existentes, salvo columnas nullable en `commerce_stores`.

## 10. Fases

Cada fase tiene su rama de trabajo, tests y una verificación en la app local.

| Fase | Contenido | Tests clave |
|---|---|---|
| **C2.1 Fotos** | `ObjectStorage` (local y S3), subida firmada, verificación, worker `sharp`, migración de logo y portada | Tipos y tamaños, magic bytes, EXIF quitado, tenancy de keys, huérfanos |
| **C2.2 Catálogo base** | Categorías, productos, estado, disponibilidad y stock; lista y editor en el panel | CRUD, slugs, límites, precios Decimal, bloqueo optimista, aislamiento |
| **C2.3 Variantes y adicionales** | Un eje de variantes, grupos reutilizables con mín. y máx. | Reglas min/max, precios, reutilización entre productos |
| **C2.4 Tienda pública** | Grupo `(storefront)`, ruteo por subdominio y ruta de respaldo, API pública, vista previa con token, SEO y `noindex` | Solo `ACTIVE` público, campos expuestos (contrato), token, reservados, rendimiento |
| **C2.5 Personalización y temas** | `themeSettings`, página Diseño, registro de temas y contrato | Contraste, validación de settings, contrato de temas, accesibilidad (teclado, foco, alt) |

## 11. Riesgos

- **Wildcard en Railway:** hay que confirmar soporte y certificados en la cuenta real. Si no hay, la ruta por path cubre la vista previa.
- **Costo de imágenes:** sin CDN de salida gratuita, las tiendas con mucho tráfico pesan. Esto motiva R2.
- **`sharp` en el contenedor:** binario nativo. Hay que validar el build del Dockerfile (Alpine o Debian) antes de C2.1.
- **Un producto, una categoría:** es simple para el dueño. Varias categorías por producto requeriría una tabla puente, que se puede sumar sin romper.
- **Un solo eje de variantes:** cubre tamaños y sabores. "Talle × color" queda para después; el modelo se puede extender.
- **Stock sin reservas hasta C3:** el número puede quedar desactualizado si se vende por otro canal.

## 12. Decisiones que necesito

1. **Almacenamiento:** Cloudflare R2 (recomendado), Supabase Storage o AWS S3. Hacen falta un bucket y credenciales de un entorno no productivo para desarrollar.
2. **Dominio de tiendas:** `flikker.uy` (¿está registrado y lo controlamos?) o un subdominio de `flikker.site` (por ejemplo `*.tiendas.flikker.site`). También hay que definir quién configura el DNS comodín.
3. **Diseños a medida:** confirmar que serán temas hechos por Flikker (recomendado) y no edición libre por el comercio.

## 13. Fuera de alcance de C2

Carrito, checkout, pagos, pedidos, reservas de stock, cupones, integración de compras con sellos y beneficios (C3+), page builder y dominios propios del comercio (`www.mitienda.com`).
