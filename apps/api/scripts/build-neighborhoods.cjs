/**
 * Genera los archivos de barrios que usa Flikker Commerce a partir de la capa
 * oficial descargada. No se corre en el build: se corre a mano cuando hay
 * datos nuevos y el resultado se versiona.
 *
 *   curl -o barrios.json "https://montevideo.gub.uy/app/geoserver/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=mapstore-tematicas:zon_v_sig_barrios&outputFormat=application/json&srsName=EPSG:4326"
 *   node scripts/build-neighborhoods.cjs barrios.json
 *
 * Salida (src/modules/commerce/geo/data/):
 *   uy-montevideo.json          precisión completa (6 decimales ≈ 10 cm):
 *                               la usa el servidor para saber en qué barrio
 *                               cae una dirección.
 *   uy-montevideo.display.json  simplificada (Douglas-Peucker, ~15 m, menos
 *                               de un píxel con la ciudad entera en pantalla):
 *                               solo para dibujar el mapa.
 */
const fs = require('fs');
const path = require('path');

const NAMES = {
  AGUADA: 'Aguada',
  'AIRES PUROS': 'Aires Puros',
  ATAHUALPA: 'Atahualpa',
  'BARRIO SUR': 'Barrio Sur',
  'BAÑADOS DE CARRASCO': 'Bañados de Carrasco',
  BELVEDERE: 'Belvedere',
  'BRAZO ORIENTAL': 'Brazo Oriental',
  BUCEO: 'Buceo',
  'CAPURRO BELLA VISTA': 'Capurro, Bella Vista',
  CARRASCO: 'Carrasco',
  'CARRASCO NORTE': 'Carrasco Norte',
  'CASABO PAJAS BLANCAS': 'Casabó, Pajas Blancas',
  CASAVALLE: 'Casavalle',
  'CASTRO CASTELLANOS': 'Castro, P. Castellanos',
  CENTRO: 'Centro',
  CERRITO: 'Cerrito',
  CERRO: 'Cerro',
  'CIUDAD VIEJA': 'Ciudad Vieja',
  'COLON CENTRO Y NOROESTE': 'Colón Centro y Noroeste',
  'COLON SURESTE ABAYUBA': 'Colón Sureste, Abayubá',
  CONCILIACION: 'Conciliación',
  CORDON: 'Cordón',
  FIGURITA: 'Figurita',
  'FLOR DE MAROÑAS': 'Flor de Maroñas',
  ITUZAINGO: 'Ituzaingó',
  'JACINTO VERA': 'Jacinto Vera',
  'JARDINES DEL HIPODROMO': 'Jardines del Hipódromo',
  'LA BLANQUEADA': 'La Blanqueada',
  'LA COMERCIAL': 'La Comercial',
  'LA PALOMA TOMKINSON': 'La Paloma, Tomkinson',
  'LA TEJA': 'La Teja',
  LARRAÑAGA: 'Larrañaga',
  'LAS ACACIAS': 'Las Acacias',
  'LAS CANTERAS': 'Las Canteras',
  'LEZICA MELILLA': 'Lezica, Melilla',
  MALVIN: 'Malvín',
  'MALVIN NORTE': 'Malvín Norte',
  MANGA: 'Manga',
  'MANGA TOLEDO CHICO': 'Manga, Toledo Chico',
  'MAROÑAS PARQUE GUARANI': 'Maroñas, Parque Guaraní',
  'MERCADO MODELO Y BOLIVAR': 'Mercado Modelo y Bolívar',
  'NUEVO PARIS': 'Nuevo París',
  PALERMO: 'Palermo',
  'PARQUE RODO': 'Parque Rodó',
  'PASO DE LA ARENA': 'Paso de la Arena',
  'PASO DE LAS DURANAS': 'Paso de las Duranas',
  'PEÑAROL LAVALLEJA': 'Peñarol, Lavalleja',
  'PIEDRAS BLANCAS': 'Piedras Blancas',
  POCITOS: 'Pocitos',
  'PQUE BATLLE VILLA DOLORES': 'Parque Batlle, Villa Dolores',
  'PRADO NUEVA SAVONA': 'Prado, Nueva Savona',
  'PUNTA CARRETAS': 'Punta Carretas',
  'PUNTA GORDA': 'Punta Gorda',
  'PUNTA RIELES BELLA ITALIA': 'Punta de Rieles, Bella Italia',
  REDUCTO: 'Reducto',
  SAYAGO: 'Sayago',
  'TRES CRUCES': 'Tres Cruces',
  'TRES OMBUES PBLO VICTORIA': 'Tres Ombúes, Pueblo Victoria',
  UNION: 'Unión',
  'VILLA ESPAÑOLA': 'Villa Española',
  'VILLA GARCIA MANGA RURAL': 'Villa García, Manga Rural',
  'VILLA MUÑOZ RETIRO': 'Villa Muñoz, Retiro',
};

const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

function perpendicular(p, a, b) {
  const [x, y] = p;
  const [x1, y1] = a;
  const [x2, y2] = b;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function simplify(points, tolerance) {
  if (points.length <= 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let max = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpendicular(points[i], points[s], points[e]);
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > tolerance && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function closeRing(ring) {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return a[0] === b[0] && a[1] === b[1] ? ring : [...ring, a];
}

const input = process.argv[2];
if (!input) {
  console.error('Uso: node scripts/build-neighborhoods.cjs barrios.json');
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
const outDir = path.join(__dirname, '..', 'src', 'modules', 'commerce', 'geo', 'data');
fs.mkdirSync(outDir, { recursive: true });

const source = {
  name: 'Barrios de Montevideo según INE (Censo 2011)',
  publisher: 'Intendencia de Montevideo',
  layer: 'mapstore-tematicas:zon_v_sig_barrios',
  license: 'De uso libre según resolución 640/10 del Intendente Municipal de Montevideo (22/02/2010)',
  url: 'https://geoweb.montevideo.gub.uy/geonetwork/srv/api/records/1277c8cd-3e7a-4afd-8289-aeae893ce0db',
  downloadedAt: new Date().toISOString().slice(0, 10),
};

const full = [];
const display = [];
for (const f of raw.features) {
  const official = String(f.properties.barrio).trim();
  const name = NAMES[official];
  if (!name) throw new Error(`Barrio sin nombre legible: ${official}`);
  const id = `mvd-${String(f.properties.nrobarrio).padStart(2, '0')}`;
  const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const rings = polygons.map((poly) => poly.map((ring) => closeRing(ring.map(([x, y]) => [round(x, 6), round(y, 6)]))));
  full.push({ id, code: f.properties.codba, officialName: official, name, polygons: rings });
  display.push({
    id,
    name,
    polygons: rings.map((poly) =>
      poly.map((ring) => closeRing(simplify(ring, 0.00015).map(([x, y]) => [round(x, 5), round(y, 5)]))),
    ),
  });
}
full.sort((a, b) => a.id.localeCompare(b.id));
display.sort((a, b) => a.id.localeCompare(b.id));

const city = { id: 'uy-montevideo', name: 'Montevideo', country: 'UY', region: 'Montevideo', source };
fs.writeFileSync(path.join(outDir, 'uy-montevideo.json'), JSON.stringify({ city, neighborhoods: full }));
fs.writeFileSync(path.join(outDir, 'uy-montevideo.display.json'), JSON.stringify({ city, neighborhoods: display }));
const count = (list) => list.reduce((n, b) => n + b.polygons.flat().reduce((m, r) => m + r.length, 0), 0);
console.log(`${full.length} barrios · ${count(full)} puntos (completo) · ${count(display)} puntos (para dibujar)`);
