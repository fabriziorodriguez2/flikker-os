# Flikker Commerce — C1: activación y onboarding

Estado: implementado en la rama `commerce/c1`. Sin catálogo, carrito, pedidos ni pagos (C2+).

## Qué hace

- **Onboarding general (`/comenzar`, paso 2):** tres configuraciones iniciales.
  - Beneficios.
  - Beneficios + tarjeta de sellos.
  - **Flikker completo**: sellos más Commerce en configuración.

  Son la misma arquitectura con distintos módulos prendidos. Los negocios existentes no repiten el onboarding.
- **Menú:** Ventas → Tienda online, solo para OWNER y ADMIN.
  - Muestra "Nuevo" hasta que el dueño ve la presentación.
  - Durante la configuración muestra el paso (`n/6`).
  - Configurada, no muestra nada.
- **`/dashboard/commerce`:** pantalla según el estado.
  - Desactivada: presentación comercial con video, ventajas y "Crear mi tienda".
  - En configuración: retomar.
  - Configurada: administración "Pendiente de publicación".
- **`/dashboard/commerce/configurar`:** seis pasos (identidad, entregas, barrios de reparto, horarios, pagos y resumen).
  - Autoguardado, validación por paso en el backend, volver atrás, salir y retomar.
  - Sin delivery, el paso de barrios se saltea.
- **Configuración → Módulos:** Beneficios y Pass muestran su estado y llevan a Programa. Commerce se prende y apaga desde acá.

## Estados (`CommerceStore.status`)

| Estado | Significa |
|---|---|
| `DISABLED` | Módulo apagado. Si había configuración, sigue guardada (`statusBeforeDisable`). |
| `SETUP_IN_PROGRESS` | Onboarding en curso. `setupStep` = paso más lejano guardado. |
| `CONFIGURED_UNPUBLISHED` | Configuración completa; no recibe pedidos. |
| `ACTIVE` / `PAUSED` | Reservados para C2+. En C1 no se puede llegar: `POST /commerce/publish` siempre responde 409. |

Son tres ejes separados:

- **Entitlement:** `PlansService#getCommerceEntitlement`. Hoy configura cualquier plan y `offer: null`.
- **Habilitación del módulo:** el estado de la tabla anterior.
- **Publicación:** los bloqueos de `publication.blockers`.

Reactivar retoma el estado previo. Nunca vuelve publicada sola.

## Reglas que valida el backend

- **Tenancy:** siempre `TenantGuard` + `CheckinV2Guard` + `RolesGuard` (OWNER/ADMIN). Las zonas se buscan por `{ id, businessId }`, así un id ajeno da 404. La sucursal tiene que ser del mismo negocio.
- **Subdominio:** 3–30 caracteres; minúsculas, números y guiones; sin `--`. Nombres reservados en `subdomain.ts`. Único en la base.
- **Barrios de reparto:**
  - El dueño elige barrios reales; no se pueden pintar áreas.
  - `PUT /commerce/neighborhood-zones` reemplaza la selección completa en una transacción: crea, actualiza y archiva los que salieron.
  - Cada barrio tiene que existir en el catálogo de la ciudad del local; no se aceptan repetidos.
  - Tarifas ≥ 0 con dos decimales como máximo; tiempo mínimo ≤ máximo.
- **Cobertura (checkout):** `POST /commerce/coverage` con `{ lat, lng, orderAmount? }`.
  - Busca en qué barrio cae el punto, con los límites completos. En un borde compartido gana el de menor id, así la respuesta es siempre la misma.
  - Si el barrio está elegido, devuelve la tarifa y las condiciones; con el monto del pedido, aplica el envío gratis y el mínimo.
  - Si no, responde `NEIGHBORHOOD_NOT_COVERED` con el nombre del barrio, o `OUTSIDE_CITY`.
- **Zonas del editor anterior (radio o polígono):**
  - Ya no se crean ni se editan (409).
  - Siguen cubriendo hasta que el dueño guarda barrios; ahí se archivan.
  - "Pasar a barrios" (`GET /commerce/neighborhood-zones/legacy-suggestion`) propone los barrios que tocan esas zonas, con su tarifa.
- **Horarios:** HH:MM en la zona horaria de la tienda, hasta 4 franjas por día. Se aceptan franjas que cruzan la medianoche y fechas cerradas `YYYY-MM-DD`.
- **Imágenes:** data URI PNG, JPEG o WebP verificado por los bytes (logo ≤ 1,5 MB, portada ≤ 2,5 MB) o una URL https. No se acepta SVG.
- **Tienda ya configurada:** se puede editar paso por paso, pero no queda incompleta. Por ejemplo, con delivery prendido no se puede quedar sin barrios.
- **Pagos:** en C1 solo se guarda la intención (`paymentIntent`). No hay credenciales ni llamadas a Mercado Pago.

## Barrios: fuente de datos

- **Montevideo:** "Barrios de Montevideo según INE" (Censo 2011), de la Intendencia de Montevideo, capa `zon_v_sig_barrios`. Son 62 barrios, de uso libre según la resolución 640/10.
- **Archivos en el repo** (`apps/api/src/modules/commerce/geo/data/`): no hay llamadas a la Intendencia en tiempo de uso.
  - `uy-montevideo.json`: precisión completa, para que el servidor decida el barrio.
  - `uy-montevideo.display.json`: simplificado (91 KB), solo para dibujar. Los tests verifican que coincide con el completo en más del 99 % de los puntos.
- **Actualizar o sumar una ciudad:** `node apps/api/scripts/build-neighborhoods.cjs <geojson>` y una línea en `CITY_FILES` (`geo/neighborhoods.ts`).
- **Ciudad del local:** la que lo contiene o una a menos de ~15 km (un local en Ciudad de la Costa ve Montevideo). Si no hay datos, la pantalla lo dice y no inventa límites.

## Mapas y geocodificación

- **Mapa:** `maplibre-gl@6.15.0` (BSD-3, versión exacta).
  - El de barrios es fijo: sin mapa base, sin controles, sin desplazamiento ni zoom, y se re-encuadra solo al cambiar el tamaño de la pantalla.
  - El del paso Identidad usa la base OpenFreeMap (datos OSM), sin key ni costo, con atribución automática.
  - El worker lo publica el bundler en el mismo origen.
- **Geocodificación** (backend, interfaz `GeocoderProvider`):
  - `google`: Places Text Search con `GOOGLE_PLACES_API_KEY`. Se paga por búsqueda.
  - `nominatim`: OSM público. Máximo 1 búsqueda/s, sin autocompletar. Solo para desarrollo o poco volumen.
  - `none`: el dueño ubica el pin a mano.
  - Tope de 30 búsquedas por minuto por negocio.

## Variables de entorno

| Variable | App | Default |
|---|---|---|
| `COMMERCE_GEOCODER` | api | Google si hay key; si no, Nominatim fuera de producción y ninguno en producción |
| `COMMERCE_STORE_DOMAIN` | api | `flikker.uy` |
| `NEXT_PUBLIC_MAP_STYLE_URL` | web | `https://tiles.openfreemap.org/styles/positron` |
| `NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_URL` | web | vacío (portada "Video en preparación") |
| `NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_POSTER_URL` | web | vacío |
| `NEXT_PUBLIC_COMMERCE_INTRO_VIDEO_CAPTIONS_URL` | web | vacío (WebVTT) |
| `NEXT_PUBLIC_COMMERCE_DEMO_STORE_URL` | web | vacío (el link "Ver tienda de ejemplo" no aparece) |

## Migración

Las dos son aditivas:

- `20261119090000_commerce_c1_store_setup`: dos tablas y dos enums nuevos, sin tocar tablas existentes.
- `20261120090000_commerce_neighborhood_zones`: suma el valor `NEIGHBORHOOD` al enum de zonas, agrega `city_id` y `neighborhood_id`, y deja `geometry` opcional.
