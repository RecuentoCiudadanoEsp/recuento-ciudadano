// Detector del acta para el asistente de cámara. Todo se calcula en el propio móvil, sin enviar nada al servidor.
// Trabaja con imágenes pequeñas ({data, width, height}, como las de un canvas) para poder analizar varias por segundo.
//
// Pasos:
//  1. buscarHoja: localiza la hoja de papel (zona clara y poco coloreada) y sus cuatro esquinas.
//  2. enderezar: corrige la perspectiva y deja la hoja recta, con la forma de un A4 vertical.
//  3. leerEstructura: sobre la hoja enderezada busca la rejilla de candidaturas (muchas líneas horizontales
//     paralelas a la derecha) y decide si de verdad es un acta, en qué sentido está y dónde empieza la rejilla.
//  4. zonasTapado: calcula qué partes hay que tapar (nombres y firmas), a partir de la rejilla encontrada.

export const A4 = Math.SQRT2;          // proporción alto/ancho de un A4 (29,7 / 21)

// ---------------------------------------------------------------- utilidades
// Gris (luminosidad) de cada píxel, con corrección del tono de la luz: se escala cada color para que el papel salga
// gris neutro aunque la luz sea cálida, azulada o rosada.
export function grises(img) {
  const { data: d, width: w, height: h } = img, n = w * h;
  const k = [0, 1, 2].map(c => {
    const hist = new Uint32Array(256); for (let i = c; i < d.length; i += 4) hist[d[i]]++;
    let a = 0; for (let v = 0; v < 256; v++) { a += hist[v]; if (a >= n * 0.9) return Math.max(v, 1); } return 255;
  });
  const ref = Math.max(...k), f = k.map(v => Math.min(2.5, ref / v));
  const gris = new Uint8ClampedArray(n), sat = new Float32Array(n);
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const r = d[i] * f[0], g = d[i + 1] * f[1], b = d[i + 2] * f[2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    gris[p] = Math.min(255, 0.299 * r + 0.587 * g + 0.114 * b); sat[p] = mx > 0 ? (mx - mn) / mx : 0;
  }
  return { gris, sat, w, h };
}

// Umbral de Otsu: el valor de gris que mejor separa lo claro de lo oscuro
function otsu(gris) {
  const hist = new Float64Array(256); for (const v of gris) hist[v]++;
  const n = gris.length; let suma = 0; for (let v = 0; v < 256; v++) suma += v * hist[v];
  let sB = 0, wB = 0, mejor = 0, umbral = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sB += v * hist[v]; const mB = sB / wB, mF = (suma - sB) / wF, entre = wB * wF * (mB - mF) ** 2;
    if (entre > mejor) { mejor = entre; umbral = v; }
  }
  return umbral;
}

// Dilatación o erosión cuadrada de una máscara (1 = sí): sirve para unir el papel cortado por las líneas y la tinta
function morfologia(m, w, h, r, dilatar) {
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = dilatar ? 0 : 1;
    for (let dx = -r; dx <= r; dx++) { const xx = x + dx; if (xx < 0 || xx >= w) continue; const b = m[y * w + xx]; if (dilatar ? b : !b) { v = dilatar ? 1 : 0; break; } }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = dilatar ? 0 : 1;
    for (let dy = -r; dy <= r; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; const b = tmp[yy * w + x]; if (dilatar ? b : !b) { v = dilatar ? 1 : 0; break; } }
    out[y * w + x] = v;
  }
  return out;
}

// Envolvente convexa (algoritmo de la cadena monótona) de una lista de puntos [x, y]
function envolvente(pts) {
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cruz = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const abajo = [], arriba = [];
  for (const p of pts) { while (abajo.length >= 2 && cruz(abajo[abajo.length - 2], abajo[abajo.length - 1], p) <= 0) abajo.pop(); abajo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (arriba.length >= 2 && cruz(arriba[arriba.length - 2], arriba[arriba.length - 1], p) <= 0) arriba.pop(); arriba.push(p); }
  return abajo.slice(0, -1).concat(arriba.slice(0, -1));
}

const areaPoligono = q => { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], s = q[(i + 1) % q.length]; a += p[0] * s[1] - s[0] * p[1]; } return Math.abs(a) / 2; };

// El cuadrilátero más grande con vértices en la envolvente: así se encuentran las cuatro esquinas de la hoja aunque
// esté torcida o en perspectiva. Se prueba con un subconjunto de vértices para que sea rápido.
function mayorCuadrilatero(hull) {
  let h = hull; if (h.length > 40) { const paso = h.length / 40; h = Array.from({ length: 40 }, (_, i) => hull[Math.floor(i * paso)]); }
  const n = h.length; if (n < 4) return null;
  let mejor = null, max = -1;
  for (let a = 0; a < n; a++) for (let c = a + 2; c < n; c++) {
    // con la diagonal a-c fija, el mejor vértice a cada lado se elige por separado
    let mb = -1, b = -1, md = -1, d = -1;
    for (let i = a + 1; i < c; i++) { const t = areaPoligono([h[a], h[i], h[c]]); if (t > mb) { mb = t; b = i; } }
    for (let i = c + 1; i < n + a; i++) { const j = i % n; if (j === a) continue; const t = areaPoligono([h[a], h[c], h[j]]); if (t > md) { md = t; d = j; } }
    if (b < 0 || d < 0) continue; if (mb + md > max) { max = mb + md; mejor = [h[a], h[b], h[c], h[d]]; }
  }
  return mejor;
}

// Ordena las esquinas: arriba-izquierda, arriba-derecha, abajo-derecha, abajo-izquierda
function ordenar(q) {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const r = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx)); // empieza arriba-izquierda (ángulo más negativo)
  let i0 = 0, m = Infinity; r.forEach((p, i) => { if (p[0] + p[1] < m) { m = p[0] + p[1]; i0 = i; } });
  return [0, 1, 2, 3].map(k => r[(i0 + k) % 4]);
}

// ---------------------------------------------------------------- 1. la hoja
// Devuelve las cuatro esquinas (en píxeles de la imagen) y datos para avisar: qué parte de la foto ocupa y si alguna
// esquina toca el borde (señal de que el acta sale cortada).
export function buscarHoja(img) {
  const { gris, sat, w, h } = grises(img), n = w * h;
  // Papel: claro (por encima del umbral de Otsu) y con poco color
  const u = Math.max(otsu(gris), 90);
  let m = new Uint8Array(n); for (let p = 0; p < n; p++) m[p] = gris[p] > u && sat[p] < 0.3 ? 1 : 0;
  // Cerrar los huecos de las líneas y la tinta (dilatar y erosionar), y abrir un poco para separar el papel del fondo claro
  const r = Math.max(2, Math.round(Math.max(w, h) / 160));
  m = morfologia(morfologia(m, w, h, r, true), w, h, r, false);
  m = morfologia(morfologia(m, w, h, 1, false), w, h, 1, true);
  // Mancha clara más grande que pase cerca del centro de la imagen
  const etiqueta = new Int32Array(n).fill(-1), manchas = []; const pila = new Int32Array(n);
  for (let s = 0; s < n; s++) {
    if (!m[s] || etiqueta[s] >= 0) continue;
    const id = manchas.length; let top = 0, area = 0, centro = 0; pila[top++] = s; etiqueta[s] = id; const borde = [];
    while (top) {
      const p = pila[--top], x = p % w, y = (p - x) / w; area++;
      if (Math.abs(x - w / 2) < w * 0.2 && Math.abs(y - h / 2) < h * 0.2) centro++;
      let esBorde = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) { esBorde = true; continue; }
        const q = yy * w + xx; if (!m[q]) { esBorde = true; continue; } if (etiqueta[q] < 0) { etiqueta[q] = id; pila[top++] = q; }
      }
      if (esBorde) borde.push([x, y]);
    }
    manchas.push({ id, area, centro, borde });
  }
  const cand = manchas.filter(c => c.area > n * 0.04).sort((a, b) => (b.area + b.centro * 4) - (a.area + a.centro * 4));
  if (!cand.length) return { ok: false, motivo: "sin_hoja" };
  const hull = envolvente(cand[0].borde), q = mayorCuadrilatero(hull); if (!q) return { ok: false, motivo: "sin_hoja" };
  const esquinas = ordenar(q), area = areaPoligono(esquinas) / n;
  const margen = Math.max(w, h) * 0.012;
  const tocaBorde = esquinas.filter(([x, y]) => x < margen || y < margen || x > w - 1 - margen || y > h - 1 - margen).length;
  // Si la hoja se sale por algún lado, puede que solo se corte el margen en blanco del papel (lo normal al encuadrar
  // el acta de cerca). Se mira si hay algo impreso o escrito en una franja junto a ese borde de la imagen: si no hay
  // casi nada, el acta en sí está entera.
  const franja = Math.max(3, Math.round(Math.max(w, h) * 0.03)), oscuro = u * 0.7;
  const xs = esquinas.map(p => p[0]), ys = esquinas.map(p => p[1]);
  const xa = Math.max(0, Math.round(Math.min(...xs))), xb = Math.min(w, Math.round(Math.max(...xs))), ya = Math.max(0, Math.round(Math.min(...ys))), yb = Math.min(h, Math.round(Math.max(...ys)));
  // (solo cuentan los píxeles de la propia hoja, no el fondo que pueda quedar en esa franja)
  const tinta = (x0, x1, y0, y1) => { let n = 0, t = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = y * w + x; if (etiqueta[p] !== cand[0].id) continue; n++; if (gris[p] < oscuro) t++; } return n > 20 ? t / n : 0; };
  const cortes = [];
  if (Math.min(...ys) < margen) cortes.push(tinta(xa, xb, 0, franja));
  if (Math.max(...ys) > h - 1 - margen) cortes.push(tinta(xa, xb, h - franja, h));
  if (Math.min(...xs) < margen) cortes.push(tinta(0, franja, ya, yb));
  if (Math.max(...xs) > w - 1 - margen) cortes.push(tinta(w - franja, w, ya, yb));
  const cortaActa = cortes.some(t => t > 0.015);
  // lados: ancho y alto medios, para saber si la hoja está vertical o apaisada
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ancho = (d(esquinas[0], esquinas[1]) + d(esquinas[3], esquinas[2])) / 2, alto = (d(esquinas[0], esquinas[3]) + d(esquinas[1], esquinas[2])) / 2;
  // Forma de las esquinas: en una hoja vista de frente los ángulos son casi rectos; muy lejos de 90° = no es una hoja entera
  const angulos = esquinas.map((p, i) => { const a = esquinas[(i + 3) % 4], b = esquinas[(i + 1) % 4];
    const v1 = [a[0] - p[0], a[1] - p[1]], v2 = [b[0] - p[0], b[1] - p[1]];
    return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1)))) * 180 / Math.PI; });
  return { ok: true, esquinas, area, tocaBorde, cortaActa, ancho, alto, angulos, relleno: cand[0].area / (areaPoligono(esquinas) || 1) };
}

// ---------------------------------------------------------------- 1 bis. la hoja por sus líneas impresas
// Cuando el acta está sobre un fondo blanco (una pared, una puerta, otros papeles), el papel no se distingue del fondo.
// Entonces se busca el recuadro de la rejilla de candidaturas: sus cuatro bordes son líneas largas impresas que se ven
// igual con cualquier fondo. Como el sitio de la rejilla en el acta es conocido (REJILLA, en fracciones de la hoja),
// a partir de sus esquinas se calcula dónde están las del papel. Así, además, la columna de nombres y firmas (a la
// izquierda de la rejilla) queda siempre en su sitio en la foto enderezada, aunque el acta esté impresa más grande o
// más pequeña.
export const REJILLA = { izq: 0.277, der: 0.962, arriba: 0.338, abajo: 0.955 };

// Tinta: píxeles bastante más oscuros que la media de su alrededor (así da igual la luz)
export function mascaraTinta(gris, w, h, r, k) {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let fila = 0; for (let x = 0; x < w; x++) { fila += gris[y * w + x]; integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + fila; } }
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const s = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
    m[y * w + x] = gris[y * w + x] < (s / ((x1 - x0) * (y1 - y0))) * k ? 1 : 0;
  }
  return m;
}

// Líneas rectas largas (transformada de Hough): para cada ángulo cercano a «casi horizontal» o «casi vertical», cuenta
// cuántos píxeles de tinta caen en cada recta. Devuelve las rectas con más apoyo, con sus extremos y su longitud.
export function lineasRectas(m, w, h, vertical) {
  const angs = []; for (let a = -30; a <= 30; a += 1) angs.push((vertical ? a : 90 + a) * Math.PI / 180);
  const diag = Math.ceil(Math.hypot(w, h)), nr = 2 * diag + 1, acc = new Uint16Array(angs.length * nr);
  const cs = angs.map(Math.cos), sn = angs.map(Math.sin);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!m[y * w + x]) continue;
    for (let a = 0; a < angs.length; a++) acc[a * nr + Math.round(x * cs[a] + y * sn[a]) + diag]++;
  }
  // picos: máximos locales con apoyo suficiente
  const min = (vertical ? h : w) * 0.25, picos = [];
  for (let a = 0; a < angs.length; a++) for (let r = 1; r < nr - 1; r++) {
    const v = acc[a * nr + r]; if (v < min) continue; let max = true;
    for (let da = -2; da <= 2 && max; da++) for (let dr = -3; dr <= 3; dr++) { const aa = a + da; if ((da || dr) && aa >= 0 && aa < angs.length && acc[aa * nr + r + dr] > v) { max = false; break; } }
    if (max) picos.push({ t: angs[a], r: r - diag, v });
  }
  picos.sort((p, q) => q.v - p.v);
  // una misma línea da varios picos casi iguales (ángulo o distancia un poco distintos): se queda solo el mejor
  const unicos = [];
  for (const p of picos) { if (unicos.length >= 60) break; if (!unicos.some(q => Math.abs(q.t - p.t) < 0.06 && Math.abs(q.r - p.r) < 5)) unicos.push(p); }
  // para cada recta, el tramo continuo más largo de tinta (con huecos pequeños): sus extremos y su longitud
  return unicos.map(p => {
    const c = Math.cos(p.t), s = Math.sin(p.t), dx = -s, dy = c, x0 = p.r * c, y0 = p.r * s;
    let mejor = null, ini = null, ultimo = null, hueco = 0; const paso = 1, maxHueco = Math.max(w, h) * 0.03;
    for (let t = -diag; t <= diag; t += paso) {
      const x = Math.round(x0 + t * dx), y = Math.round(y0 + t * dy); if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      const tinta = m[y * w + x] || m[(y - 1) * w + x] || m[(y + 1) * w + x] || m[y * w + x - 1] || m[y * w + x + 1];
      if (tinta) { if (ini === null) ini = t; ultimo = t; hueco = 0; }
      else if (ini !== null && ++hueco > maxHueco) { if (!mejor || ultimo - ini > mejor[1] - mejor[0]) mejor = [ini, ultimo]; ini = null; hueco = 0; }
    }
    if (ini !== null && (!mejor || ultimo - ini > mejor[1] - mejor[0])) mejor = [ini, ultimo];
    if (!mejor) return null;
    const a = [x0 + mejor[0] * dx, y0 + mejor[0] * dy], b = [x0 + mejor[1] * dx, y0 + mejor[1] * dy];
    return { t: p.t, r: p.r, a, b, largo: mejor[1] - mejor[0] };
  }).filter(Boolean);
}
const corte = (l1, l2) => { const a1 = Math.cos(l1.t), b1 = Math.sin(l1.t), a2 = Math.cos(l2.t), b2 = Math.sin(l2.t), d = a1 * b2 - a2 * b1;
  return Math.abs(d) < 1e-6 ? null : [(l1.r * b2 - l2.r * b1) / d, (a1 * l2.r - a2 * l1.r) / d]; };

export function buscarRejilla(img) {
  const { gris, w, h } = grises(img);
  const m = mascaraTinta(gris, w, h, Math.max(4, Math.round(Math.max(w, h) / 40)), 0.85);
  const hs = lineasRectas(m, w, h, false), vs = lineasRectas(m, w, h, true);
  const no = { ok: false, motivo: "sin_lineas" };
  if (hs.length < 2 || vs.length < 2) return no;
  const xm = l => (l.a[0] + l.b[0]) / 2, ym = l => (l.a[1] + l.b[1]) / 2;
  const yMin = l => Math.min(l.a[1], l.b[1]), yMax = l => Math.max(l.a[1], l.b[1]), xMin = l => Math.min(l.a[0], l.b[0]), xMax = l => Math.max(l.a[0], l.b[0]);
  const maxV = Math.max(...vs.map(l => l.largo)), largas = vs.filter(l => l.largo > maxV * 0.4);
  // x de una recta casi vertical a la altura y
  const xEn = (l, y) => (l.r - y * Math.sin(l.t)) / Math.cos(l.t);
  // Cuántas líneas horizontales empiezan (lado «a») o terminan (lado «b») en una vertical: las filas de la rejilla
  // empiezan en su borde izquierdo y acaban en el derecho. Así no se confunde con otras líneas largas (un marco
  // alrededor del impreso, el borde de otra hoja).
  const tol = Math.max(w, h) * 0.025;
  const filas = (v, lado) => hs.filter(l => { const p = (l.a[0] < l.b[0]) === (lado === "a") ? l.a : l.b; return Math.abs(p[0] - xEn(v, p[1])) < tol && p[1] > yMin(v) - tol && p[1] < yMax(v) + tol; });
  const puntuadas = largas.map(v => ({ v, ini: filas(v, "a").length, fin: filas(v, "b").length }));
  const der = puntuadas.reduce((p, q) => q.fin > p.fin || (q.fin === p.fin && xm(q.v) > xm(p.v)) ? q : p);
  // borde izquierdo: a la izquierda del derecho, a una distancia propia de la rejilla (su ancho es unas 0,8 veces su
  // alto en la imagen) y con muchas filas que empiezan en él
  const izqs = puntuadas.filter(c => c !== der && xm(der.v) - xm(c.v) > der.v.largo * 0.45 && xm(der.v) - xm(c.v) < der.v.largo * 1.15);
  if (!izqs.length || der.fin < 4) return no;
  // De los candidatos, cuenta el número de filas que van de él al borde derecho (así no se confunde con el borde del
  // papel o de la imagen, donde también «empiezan» otras líneas). La columna de los números de fila tiene dos líneas
  // casi juntas donde empiezan filas: de las que tienen casi tantas, vale la de más a la izquierda.
  const derL = der.v, acaban = filas(derL, "b");
  izqs.forEach(c => { c.cruzan = filas(c.v, "a").filter(l => acaban.includes(l)); });
  const masCruzan = Math.max(...izqs.map(c => c.cruzan.length)); if (masCruzan < 3) return no;
  const izqC = izqs.filter(c => c.cruzan.length >= masCruzan * 0.6).reduce((p, q) => xm(q.v) < xm(p.v) ? q : p);
  const izq = izqC.v;
  // arriba y abajo: entre las filas que van de un borde al otro, la más alta y la más baja
  const cruzan = izqC.cruzan;
  let abajo = cruzan.reduce((p, q) => ym(q) > ym(p) ? q : p); const arriba = cruzan.reduce((p, q) => ym(q) < ym(p) ? q : p);
  // si la última fila no se ha visto, los bordes verticales de la rejilla bajan más: se usa su final
  const fin = Math.min(yMax(izq), yMax(derL));
  if (fin - ym(abajo) > h * 0.015) abajo = { t: abajo.t, r: xm(abajo) * Math.cos(abajo.t) + fin * Math.sin(abajo.t), a: abajo.a, b: abajo.b };
  if (ym(abajo) - ym(arriba) < derL.largo * 0.6) return no;
  const rej = [corte(arriba, izq), corte(arriba, derL), corte(abajo, derL), corte(abajo, izq)];
  if (rej.some(p => !p)) return no;
  return { ok: true, rej, w, h };
}

export function buscarHojaPorLineas(img) {
  const b = buscarRejilla(img); if (!b.ok) return b;
  const { rej, w, h } = b;
  // de las cuatro esquinas de la rejilla a las cuatro esquinas del papel
  const R = REJILLA, P = proyectorDesde(rej, [[R.izq, R.arriba], [R.der, R.arriba], [R.der, R.abajo], [R.izq, R.abajo]]);
  const esquinas = [P(0, 0), P(1, 0), P(1, 1), P(0, 1)], cab = [P(0.03, 0.03), P(0.97, 0.03)];
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const anchoH = (d(esquinas[0], esquinas[1]) + d(esquinas[3], esquinas[2])) / 2, altoH = (d(esquinas[0], esquinas[3]) + d(esquinas[1], esquinas[2])) / 2;
  const angulos = esquinas.map((p, i) => { const a = esquinas[(i + 3) % 4], b = esquinas[(i + 1) % 4];
    const v1 = [a[0] - p[0], a[1] - p[1]], v2 = [b[0] - p[0], b[1] - p[1]];
    return Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1)))) * 180 / Math.PI; });
  // lo impreso (la rejilla y la cabecera) tiene que estar dentro de la imagen; el margen del papel puede salirse
  const fuera = ([x, y]) => x < 1 || y < 1 || x > w - 2 || y > h - 2;
  const cortaActa = [...rej, ...cab].some(fuera);
  return { ok: true, porLineas: true, esquinas, rejilla: rej, area: areaPoligono(esquinas) / (w * h), tocaBorde: cortaActa ? 1 : 0, cortaActa, ancho: anchoH, alto: altoH, angulos };
}

// ---------------------------------------------------------------- 2. enderezar
// Homografía: transforma las cuatro esquinas del rectángulo de destino en las cuatro esquinas encontradas.
function homografia(dst, src) {
  // resuelve el sistema de 8 ecuaciones (eliminación de Gauss)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  const s = b.map((v, i) => v / A[i][i]); return [...s, 1];
}

// Función que lleva puntos del cuadrilátero «desde» (en coordenadas de la hoja) a la imagen, sabiendo que esos puntos
// de la hoja caen en «imagen»
function proyectorDesde(imagen, desde) {
  const H = homografia(desde, imagen);
  return (fx, fy) => { const z = H[6] * fx + H[7] * fy + 1; return [(H[0] * fx + H[1] * fy + H[2]) / z, (H[3] * fx + H[4] * fy + H[5]) / z]; };
}

// Devuelve una función que lleva un punto de la hoja enderezada (fracciones de ancho y alto) a su sitio en la imagen
// original: sirve para dibujar sobre la cámara la silueta del acta y la zona que se va a tapar.
export function proyector(esquinas, giro = 0) {
  const e = [0, 1, 2, 3].map(k => esquinas[(k + giro) % 4]);
  const H = homografia([[0, 0], [1, 0], [1, 1], [0, 1]], e);
  return (fx, fy) => { const z = H[6] * fx + H[7] * fy + 1; return [(H[0] * fx + H[1] * fy + H[2]) / z, (H[3] * fx + H[4] * fy + H[5]) / z]; };
}

// Reduce una imagen promediando los píxeles (como hace el navegador), para que su lado mayor mida «lado»
export function reducir(img, lado) {
  const s = Math.min(1, lado / Math.max(img.width, img.height)), w = Math.round(img.width * s), h = Math.round(img.height * s);
  const o = new Uint8ClampedArray(w * h * 4), f = 1 / s, d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * f), x1 = Math.min(img.width, Math.max(x0 + 1, Math.floor((x + 1) * f))), y0 = Math.floor(y * f), y1 = Math.min(img.height, Math.max(y0 + 1, Math.floor((y + 1) * f)));
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * img.width + xx) * 4; r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
    const j = (y * w + x) * 4; o[j] = r / n; o[j + 1] = g / n; o[j + 2] = b / n; o[j + 3] = 255;
  }
  return { data: o, width: w, height: h };
}

// Silueta aproximada del acta (fracciones de la hoja), para dibujarla sobre la cámara como guía: la fila de casillas
// de la cabecera, los tres recuadros, la rejilla con sus columnas y la columna de nombres y firmas.
export const SILUETA = {
  cabecera: [0.04, 0.047, 0.92, 0.048], divisiones: [0.23, 0.53, 0.72, 0.83],
  recuadros: [[0.04, 0.152, 0.30, 0.13], [0.356, 0.152, 0.31, 0.10], [0.677, 0.14, 0.285, 0.05]],
  rejilla: [0.277, 0.30, 0.685, 0.655], columnas: [0.339, 0.582, 0.88], titulos: 0.338,
};

// Endereza la hoja: devuelve una imagen nueva de ancho x alto con el acta plana. «giro» (0, 1, 2, 3) son cuartos de
// vuelta: sirve para poner derecha un acta fotografiada de lado o del revés.
export function enderezar(img, esquinas, ancho, alto, giro = 0) {
  const e = [0, 1, 2, 3].map(k => esquinas[(k + giro) % 4]);
  const H = homografia([[0, 0], [ancho, 0], [ancho, alto], [0, alto]], e);
  const { data: d, width: w, height: h } = img, out = new Uint8ClampedArray(ancho * alto * 4);
  for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) {
    const z = H[6] * x + H[7] * y + 1, u = (H[0] * x + H[1] * y + H[2]) / z, v = (H[3] * x + H[4] * y + H[5]) / z;
    const o = (y * ancho + x) * 4;
    if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) { out[o] = out[o + 1] = out[o + 2] = 255; out[o + 3] = 255; continue; }
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0, i = (y0 * w + x0) * 4;
    for (let c = 0; c < 3; c++) {
      const a = d[i + c] + (d[i + 4 + c] - d[i + c]) * fx, b = d[i + w * 4 + c] + (d[i + w * 4 + 4 + c] - d[i + w * 4 + c]) * fx;
      out[o + c] = a + (b - a) * fy;
    }
    out[o + 3] = 255;
  }
  return { data: out, width: ancho, height: alto };
}

// ---------------------------------------------------------------- 3. estructura
// Líneas horizontales largas entre las fracciones de ancho xa y xb. Devuelve su altura (fracción del alto).
function lineasHorizontales(gris, w, h, xa, xb) {
  // Las líneas de la rejilla son finas y a veces muy claras, así que no se busca «tinta» píxel a píxel: se calcula el
  // gris medio de cada fila y se buscan las filas algo más oscuras que las de alrededor. Una línea larga oscurece toda
  // su fila; la letra escrita a mano, solo un trozo. La zona se parte en 4 tramos, porque la hoja nunca queda recta del
  // todo y la línea puede subir o bajar unos píxeles de un tramo a otro.
  const x0 = Math.round(w * xa), x1 = Math.round(w * xb), tramos = 4, anchoT = (x1 - x0) / tramos;
  const ventana = Math.max(4, Math.round(h / 90)), holgura = Math.max(2, Math.round(h / 220));
  const caida = Array.from({ length: tramos }, (_, k) => {
    const a = Math.round(x0 + k * anchoT), b = Math.round(x0 + (k + 1) * anchoT), media = new Float32Array(h);
    for (let y = 0; y < h; y++) { let s = 0; for (let x = a; x < b; x++) s += gris[y * w + x]; media[y] = s / (b - a); }
    const c = new Float32Array(h);
    for (let y = 0; y < h; y++) { let s = 0, n = 0; for (let d = -ventana; d <= ventana; d++) { const yy = y + d; if (yy >= 0 && yy < h && Math.abs(d) > 1) { s += media[yy]; n++; } } c[y] = Math.max(0, s / n - media[y]); }
    return c;
  });
  // en cada fila, la caída de cada tramo (buscando unos píxeles arriba y abajo); cuenta la tercera mayor de cuatro,
  // para que una línea tenga que verse en casi todo el ancho
  const fuerza = new Float32Array(h);
  for (let y = 0; y < h; y++) {
    const v = caida.map(c => { let m = 0; for (let d = -holgura; d <= holgura; d++) { const yy = y + d; if (yy >= 0 && yy < h) m = Math.max(m, c[yy]); } return m; }).sort((p, q) => q - p);
    fuerza[y] = Math.min(v[2], caida.reduce((s, c) => s + c[y], 0) / tramos * 2);
  }
  const orden = Array.from(fuerza).sort((p, q) => p - q), umbral = Math.max(1.5, orden[Math.floor(h * 0.5)] * 2.5);
  const lineas = [];
  for (let y = 1; y < h - 1; y++) {
    if (fuerza[y] < umbral) continue; let pico = true;
    for (let d = -3; d <= 3; d++) { const yy = y + d; if (d && yy >= 0 && yy < h && fuerza[yy] > fuerza[y]) { pico = false; break; } }
    if (pico && (!lineas.length || y / h - lineas[lineas.length - 1] > 2.5 / h)) lineas.push(y / h);
  }
  return lineas;
}

// Fuerza de la línea vertical más marcada entre las fracciones de ancho xa y xb, mirando solo entre las alturas ya e
// yb: cuánto más oscura es esa columna que las de al lado (en niveles de gris).
function lineaVertical(gris, w, h, xa, xb, ya, yb) {
  const y0 = Math.round(ya * h), y1 = Math.round(yb * h), col = new Float32Array(w);
  const a = Math.max(6, Math.round(xa * w)), b = Math.min(w - 6, Math.round(xb * w));
  for (let x = a - 6; x < b + 6; x++) { let s = 0; for (let y = y0; y < y1; y++) s += gris[y * w + x]; col[x] = s / (y1 - y0); }
  let max = 0; for (let x = a; x < b; x++) { const lado = (col[x - 4] + col[x - 5] + col[x + 4] + col[x + 5]) / 4; max = Math.max(max, lado - Math.min(col[x - 1], col[x], col[x + 1])); }
  return max;
}

// Busca en la hoja enderezada (pequeña, unos 300 px de ancho) las líneas horizontales largas de la rejilla.
// Devuelve una puntuación (0-1), y la posición de la rejilla en fracciones del ancho y el alto de la hoja.
export function leerEstructura(img) {
  const { gris, w, h } = grises(img);
  const lineas = lineasHorizontales(gris, w, h, 0.36, 0.97);
  // Rejilla: la cadena más larga de líneas seguidas sin huecos grandes (más de un 11 % del alto). Las filas pueden
  // ser más altas o más bajas según la provincia, y alguna línea puede no verse: por eso no se exige que estén a la
  // misma distancia, solo que no haya un salto grande.
  let mejor = { n: 0 };
  for (let i = 0; i < lineas.length;) {
    let j = i; while (j + 1 < lineas.length && lineas[j + 1] - lineas[j] <= 0.11) j++;
    const n = j - i + 1, sep = n > 1 ? (lineas[j] - lineas[i]) / (n - 1) : null;
    if (n > mejor.n) mejor = { n, arriba: lineas[i], abajo: lineas[j], sep };
    i = j + 1;
  }
  // Borde izquierdo de la rejilla: la columna más a la izquierda (entre el 15 % y el 50 % del ancho) bastante más
  // oscura que las de al lado a lo largo de toda la rejilla (la línea vertical que la cierra por la izquierda)
  let izquierda = null;
  if (mejor.n >= 5) {
    const ya = Math.round(mejor.arriba * h), yb = Math.round(mejor.abajo * h), xa = Math.round(w * 0.12), xb = Math.round(w * 0.52);
    const col = new Float32Array(w);
    for (let x = xa - 6; x < xb + 6; x++) { let s = 0; for (let yy = ya; yy <= yb; yy++) s += gris[yy * w + x]; col[x] = s / (yb - ya + 1); }
    const dif = []; for (let x = xa; x < xb; x++) { const lado = (col[x - 4] + col[x - 5] + col[x + 4] + col[x + 5]) / 4; dif.push([x, lado - Math.min(col[x - 1], col[x], col[x + 1])]); }
    const max = Math.max(...dif.map(d => d[1]));
    if (max > 6) { const p = dif.find(d => d[1] > max * 0.5); izquierda = p[0] / w; }
  }
  // Puntuación: muchas líneas paralelas (8 o más da el máximo) que ocupan una buena parte del alto
  const puntos = Math.min(1, mejor.n / 8) * (mejor.n >= 5 ? 1 : 0.5) * (izquierda !== null ? 1 : 0.7);
  // (las líneas de fuera de la rejilla se devuelven también, para poder dibujarlas al depurar)
  return { puntos, lineas: mejor.n, arriba: mejor.arriba ?? null, abajo: mejor.abajo ?? null, separacion: mejor.sep ?? null, izquierda, todas: lineas,
    // líneas largas en la columna de las firmas: en el acta derecha casi no hay; si sale girada, ahí cae la rejilla
    columnaIzq: lineasHorizontales(gris, w, h, 0.04, 0.26),
    // la columna estrecha «En número» de la rejilla queda a la derecha del acta: su línea vertical larga ayuda a saber
    // si la hoja está derecha (a la derecha) o del revés (a la izquierda)
    verticalDer: lineaVertical(gris, w, h, 0.78, 0.95, 0.45, 0.92), verticalIzq: lineaVertical(gris, w, h, 0.05, 0.22, 0.08, 0.55) };
}

// Prueba los sentidos posibles de la hoja y se queda con el que tiene la rejilla bien puesta (a la derecha y en la
// parte de abajo). Una hoja apaisada se prueba girada a un lado y al otro.
export function mejorSentido(img, esquinas, apaisada, ancho = 300, soloDerecha = false) {
  const alto = Math.round(ancho * A4);
  const giros = soloDerecha ? [0] : apaisada ? [1, 3] : [0, 2];
  const r = giros.map(giro => {
    const e = leerEstructura(enderezar(img, esquinas, ancho, alto, giro));
    // En el acta derecha, la columna de las firmas (a la izquierda) tiene pocas líneas largas y la línea vertical de
    // la columna «En número» queda a la derecha. Del revés, la rejilla caería en esa columna y la línea, a la izquierda.
    const sentido = -e.columnaIzq.length + (e.verticalDer - e.verticalIzq);
    const bajas = e.todas.filter(y => y > 0.45 && y < 0.98).length;
    const bienPuesta = e.abajo !== null && e.abajo > 0.7 && bajas >= 6;
    const puntos = bienPuesta ? Math.min(1, bajas / 10) * (e.izquierda !== null ? 1 : 0.8) : 0;
    return { ...e, puntos, bajas, giro, sentido };
  });
  // Casi siempre se fotografía el acta derecha: solo se le da la vuelta si las pistas lo indican con claridad.
  // Si está de lado (apaisada), no hay sentido preferido.
  const margen = apaisada ? 0 : 10;
  return r.length > 1 && r[1].sentido > r[0].sentido + margen ? r[1] : r[0];
}

// ---------------------------------------------------------------- 4. qué tapar
// Rectángulos [x, y, ancho, alto] en fracciones de la hoja ya enderezada. Como la foto final es exactamente el acta,
// la zona fija de siempre (la columna de nombres y firmas) cae justo en su sitio. Se añade:
//  - la franja del pie, por debajo de la frase final, donde a veces firman también (en el acta está en blanco);
//  - en el modelo de acta con «EL/LA PRESIDENTE/A» arriba a la izquierda (el que se usa en alguna provincia), la
//    columna izquierda desde justo debajo de la cabecera.
export function zonasTapado(fija, presidenciaArriba = false) {
  const zonas = (fija || []).map(z => z.slice());
  zonas.push([0, 0.957, 1, 0.043]);
  if (presidenciaArriba) zonas.push([0, 0.165, 0.3, 0.835]);
  return zonas;
}

// La rejilla en una foto ya enderezada: se prueba con varios tamaños de imagen (según el grosor de las líneas y la
// letra, sale mejor en uno o en otro) y vale el primero en que aparece más o menos donde va en el acta.
export function buscarRejillaEnderezada(img) {
  for (const lado of [900, 700, 1100]) {
    const b = buscarRejilla(reducir(img, lado)); if (!b.ok) continue;
    const [tl, tr, br, bl] = b.rej, izq = Math.max(tl[0], bl[0]) / b.w, der = Math.min(tr[0], br[0]) / b.w;
    const arriba = Math.min(tl[1], tr[1]) / b.h, abajo = Math.max(bl[1], br[1]) / b.h;
    if (izq >= 0.18 && izq <= 0.38 && der >= 0.85 && arriba >= 0.2 && arriba <= 0.45 && abajo >= 0.85) return b;
  }
  return { ok: false, motivo: "sin_rejilla" };
}

// ---------------------------------------------------------------- 4 bis. qué tapar, ajustado a la foto hecha
// Con la foto ya hecha y enderezada se vuelve a buscar la rejilla con calma (imagen de 900 px) y la zona tapada se
// ajusta a ella: desde la izquierda hasta el borde izquierdo de la rejilla, y desde el principio de la tabla de
// candidaturas (por debajo de los recuadros con el número de electores) hasta el pie. Así no tapa de más (el
// número de electores, los nombres de las candidaturas) ni de menos. Si la rejilla no sale o sale en un sitio raro,
// se usan las zonas de siempre. Devuelve los rectángulos y si se han podido ajustar.
export function zonasAjustadas(img, fija, presidenciaArriba = false) {
  const reserva = { zonas: zonasTapado(fija, presidenciaArriba), ajustadas: false };
  const b = buscarRejillaEnderezada(img); if (!b.ok) return reserva;
  const [tl, tr, br, bl] = b.rej, W = b.w, H = b.h;
  const izq = Math.max(tl[0], bl[0]) / W, arriba = Math.min(tl[1], tr[1]) / H, abajo = Math.max(bl[1], br[1]) / H, der = Math.min(tr[0], br[0]) / W;
  // la rejilla tiene que estar más o menos donde se espera en un acta derecha y enderezada
  if (izq < 0.18 || izq > 0.38 || der < 0.85 || arriba < 0.2 || arriba > 0.45 || abajo < 0.85) return reserva;
  // un poco por encima de la primera línea de la tabla (los nombres y firmas empiezan a su altura; el número de
  // electores queda justo encima y no se tapa)
  const tabla = Math.max(0.2, arriba - 0.008);
  const pie = Math.min(0.99, abajo + 0.03);
  const zonas = [[0, tabla, Math.min(0.36, izq + 0.004), 1 - tabla], [0, pie, 1, 1 - pie]];
  if (presidenciaArriba) zonas.push([0, 0.165, Math.min(0.36, izq + 0.004), tabla - 0.165]);
  return { zonas, ajustadas: true };
}

// ---------------------------------------------------------------- nitidez y reflejos
// Nitidez: variación de la diferencia entre cada píxel y sus vecinos (laplaciano) en la zona de la rejilla.
// Una foto movida o desenfocada da un valor bajo.
export function nitidez(img, est) {
  const { gris, w, h } = grises(img);
  const ya = Math.round((est?.arriba ?? 0.3) * h), yb = Math.round((est?.abajo ?? 0.95) * h), xa = Math.round(w * 0.4), xb = Math.round(w * 0.95);
  let s = 0, s2 = 0, n = 0;
  for (let y = Math.max(1, ya); y < Math.min(h - 1, yb); y++) for (let x = xa; x < xb; x++) {
    const p = y * w + x, l = 4 * gris[p] - gris[p - 1] - gris[p + 1] - gris[p - w] - gris[p + w];
    s += l; s2 += l * l; n++;
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}
// Reflejos: parte de la rejilla con píxeles «quemados» (blanco puro), que borran lo escrito
export function reflejos(img, est) {
  const { data: d, width: w, height: h } = img;
  const ya = Math.round((est?.arriba ?? 0.3) * h), yb = Math.round((est?.abajo ?? 0.95) * h);
  // si el propio papel sale blanco puro (mucha luz, o un acta casi escaneada), no se puede distinguir un reflejo
  const hist = new Uint32Array(256); let q = 0, n = 0;
  for (let y = ya; y < yb; y++) for (let x = Math.round(w * 0.35); x < w; x++) { const i = (y * w + x) * 4, v = Math.min(d[i], d[i + 1], d[i + 2]); hist[v]++; if (v > 250) q++; n++; }
  let a = 0, mediana = 0; for (let v = 0; v < 256; v++) { a += hist[v]; if (a >= n / 2) { mediana = v; break; } }
  return n && mediana < 235 ? q / n : 0;
}

// ---------------------------------------------------------------- todo junto
// Analiza un fotograma y dice si ya se puede hacer la foto o qué hay que corregir. «peq» es el fotograma reducido
// (unos 360 px de lado) para buscar la hoja y «med» el mismo fotograma algo más grande (unos 1280 px) para ver la
// rejilla, cuyas líneas son finas. Devuelve el estado, el mensaje para la persona y lo encontrado.
export const MENSAJES = {
  buscar: "Apunta al acta y encuádrala entera, con un poco de margen alrededor",
  acercate: "Acércate un poco: el acta tiene que ocupar casi toda la pantalla",
  alejate: "Aleja un poco el móvil: tienen que verse las cuatro esquinas del acta",
  frente: "Pon el móvil más de frente al acta",
  estructura: "No se reconoce el acta. Encuadra solo el acta del Congreso, entera",
  borrosa: "Sale borrosa: sujeta el móvil quieto un momento",
  reflejo: "Hay un reflejo encima de las cifras: inclina un poco el móvil o cambia de sitio",
  comprobando: "Comprobando que es el acta…",
  ok: "¡Encaja! No te muevas…",
};
export const MIN_NITIDEZ = 40;
// Primera parte, rápida: la hoja (se puede hacer en cada fotograma, con una imagen pequeña)
export function evaluarHoja(peq) { return revisarHoja(buscarHoja(peq)); }
// Comprobaciones de la hoja encontrada (por el papel o por las líneas): si se ve entera, de frente y con forma de A4
export function revisarHoja(hoja) {
  const r = (estado, extra = {}) => ({ estado, mensaje: MENSAJES[estado], ...extra });
  if (!hoja.ok) return r("buscar", { hoja });
  if (hoja.area < 0.25) return r("acercate", { hoja });
  // se sale de la imagen algo más que el margen en blanco del papel
  if (hoja.tocaBorde > 0 && hoja.cortaActa) return r("alejate", { hoja });
  const prop = Math.max(hoja.alto, hoja.ancho) / Math.max(1, Math.min(hoja.alto, hoja.ancho));
  if (Math.max(...hoja.angulos.map(a => Math.abs(a - 90))) > 25) return r("frente", { hoja });
  // proporción de un A4 con margen para la perspectiva y para el margen del papel que pueda quedar fuera
  if (prop < 1.15 || prop > 1.8) return r(hoja.tocaBorde ? "alejate" : "buscar", { hoja });
  return r("hoja", { hoja });
}
// Búsqueda completa (en segundo plano): por el papel y, si sale dudoso, por las líneas de la rejilla, con una imagen
// algo más grande (480 px). Una hoja «dudosa» por el papel es la que no sale o la que ocupa casi toda la imagen (el
// papel se ha juntado con un fondo blanco).
export const hojaDudosa = h => h.estado !== "hoja" || h.hoja.area > 0.85;
export function evaluarHojaCompleta(peq, med) {
  // primero por el papel (rápido y fiable cuando el fondo no es blanco); si es dudoso, por las líneas de la rejilla
  const h = evaluarHoja(peq); if (!hojaDudosa(h)) return h;
  const m = reducir(med, 480), l = buscarHojaPorLineas(m); if (!l.ok) return h;
  const k = peq.width / m.width, esc = p => [p[0] * k, p[1] * k];
  const hl = revisarHoja({ ...l, esquinas: l.esquinas.map(esc), rejilla: l.rejilla.map(esc), ancho: l.ancho * k, alto: l.alto * k });
  return hl.estado === "hoja" || hojaDudosa(h) ? hl : h;
}
// Segunda parte, más lenta: la rejilla, la nitidez y los reflejos, con el fotograma más grande
export function evaluarEstructura(med, esq, apaisada, soloDerecha = false) {
  const r = (estado, extra = {}) => ({ estado, mensaje: MENSAJES[estado], ...extra });
  const est = mejorSentido(med, esq, apaisada, 480, soloDerecha);
  if (est.puntos < 0.6) return r("estructura", { est });
  const recta = enderezar(med, esq, 480, Math.round(480 * A4), est.giro);
  const nit = nitidez(recta, est), ref = reflejos(recta, est);
  if (nit < MIN_NITIDEZ) return r("borrosa", { est, nit });
  if (ref > 0.12) return r("reflejo", { est, nit, ref });
  return r("ok", { est, nit, ref });
}
export function evaluar(peq, med) {
  const h = evaluarHojaCompleta(peq, med); if (h.estado !== "hoja") return h;
  const s = med.width / peq.width, esq = h.hoja.esquinas.map(([x, y]) => [x * s, y * s]);
  return { ...evaluarEstructura(med, esq, h.hoja.ancho > h.hoja.alto, !!h.hoja.porLineas), hoja: h.hoja };
}
