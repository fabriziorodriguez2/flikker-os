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
- **`/dashboard/commerce/configurar`:** seis pasos (identidad, entregas, zonas, horarios, pagos y resumen).
  - Autoguardado, validación por paso en el backend, volver atrás, salir y retomar.
  - Sin delivery, el paso de zonas se saltea.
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
- **Zonas:**
  - Las de radio (100 m – 30 km) se recalculan en el servidor; la geometría que mande el cliente se ignora.
  - Los polígonos tienen que ser simples: 3–100 vértices, sin cruces, ≥ 2.000 m² y a ≤ 60 km del local.
  - Tarifas ≥ 0 con dos decimales como máximo; tiempo mínimo ≤ máximo; nombres únicos.
  - Borrar archiva (`archivedAt`).
- **Superposición:** gana la zona activa con menor `priority`, desempate por `createdAt` y después por `id` (`resolveZone`). `POST /commerce/coverage` devuelve una sola zona y una sola tarifa para cualquier punto. Es la función que va a usar el checkout.
- **Horarios:** HH:MM en la zona horaria de la tienda, hasta 4 franjas por día. Se aceptan franjas que cruzan la medianoche y fechas cerradas `YYYY-MM-DD`.
- **Imágenes:** data URI PNG, JPEG o WebP verificado por los bytes (logo ≤ 1,5 MB, portada ≤ 2,5 MB) o una URL https. No se acepta SVG.
- **Tienda ya configurada:** se puede editar paso por paso, pero no queda incompleta. Por ejemplo, no se puede archivar la última zona activa con delivery prendido.
- **Pagos:** en C1 solo se guarda la intención (`paymentIntent`). No hay credenciales ni llamadas a Mercado Pago.

## Mapas y geocodificación

- **Mapa:** `maplibre-gl@6.15.0` (BSD-3, versión exacta).
  - Base OpenFreeMap (datos OSM), sin key ni costo, con atribución automática.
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

`20261119090000_commerce_c1_store_setup` es aditiva: dos tablas y dos enums nuevos, sin tocar tablas existentes.
