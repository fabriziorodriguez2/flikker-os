/**
 * Verificación de precisión y consumo de Geoapify en Montevideo, antes de
 * activarlo. No se corre en CI (gasta créditos reales).
 *
 *   GEOAPIFY_API_KEY=... node scripts/geocoder-accuracy.cjs
 *
 * Para cada dirección conocida compara el primer resultado con la
 * coordenada de referencia y reporta la distancia, la confianza y los
 * créditos usados (1 por búsqueda en el plan gratuito). Criterio sugerido:
 * ≥ 80 % de las direcciones a ≤ 150 m, el resto se corrige con el pin.
 */
const KEY = process.env.GEOAPIFY_API_KEY;
if (!KEY) {
  console.error('Falta GEOAPIFY_API_KEY');
  process.exit(1);
}

// Puntos de referencia públicos y conocidos (coordenadas de la entrada).
const CASES = [
  ['Avenida Brasil 2800, Montevideo', -34.9105, -56.1505],
  ['Buenos Aires 678, Montevideo', -34.9073, -56.2008], // Teatro Solís
  ['José Ellauri 350, Montevideo', -34.9235, -56.159], // Punta Carretas Shopping
  ['Bulevar Artigas 1825, Montevideo', -34.8939, -56.1664], // Terminal Tres Cruces
  ['Avenida Luis Alberto de Herrera 1290, Montevideo', -34.9036, -56.1365], // Montevideo Shopping
  ['Avenida 18 de Julio 1360, Montevideo', -34.9058, -56.1855], // Intendencia
  ['Plaza Independencia, Montevideo', -34.9067, -56.199],
  ['Palacio Legislativo, Montevideo', -34.8914, -56.1872],
  ['Estadio Centenario, Montevideo', -34.8945, -56.1529],
  ['Rambla Gandhi y Ellauri, Montevideo', -34.9206, -56.1599],
];
const BIAS = 'proximity:-56.1645,-34.9011';

const toRad = (d) => (d * Math.PI) / 180;
function meters(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

(async () => {
  let credits = 0;
  let within = 0;
  for (const [text, lat, lng] of CASES) {
    const params = new URLSearchParams({
      text,
      format: 'json',
      lang: 'es',
      limit: '5',
      filter: 'countrycode:uy',
      bias: BIAS,
      apiKey: KEY,
    });
    credits++;
    const res = await fetch(`https://api.geoapify.com/v1/geocode/search?${params}`);
    if (!res.ok) {
      console.log(`${text}: HTTP ${res.status}`);
      continue;
    }
    const top = (await res.json()).results?.[0];
    if (!top) {
      console.log(`${text}: sin resultados`);
      continue;
    }
    const d = Math.round(meters([lat, lng], [top.lat, top.lon]));
    if (d <= 150) within++;
    console.log(`${d <= 150 ? 'OK ' : '-- '} ${String(d).padStart(5)} m  conf ${top.rank?.confidence ?? '?'}  ${text}  →  ${top.formatted}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log(`\n${within}/${CASES.length} a ≤ 150 m · créditos usados: ${credits}`);
})();
