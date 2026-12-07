// Asistente de cámara: abre la cámara a pantalla completa, analiza lo que ve varias veces por segundo y solo hace la
// foto cuando reconoce el acta entera, nítida y sin reflejos. Después la endereza (la deja plana y recta, como un
// escaneo) y la devuelve a la página. Todo ocurre en el móvil: el servidor solo recibe la foto final, como siempre.
//
// Para que el dibujo siga a la cámara sin retraso, el trabajo se reparte en tres:
//  - Seguimiento (rápido, en cada fotograma, con una imagen de 240 px): dónde está la hoja.
//  - Comprobación (lenta, en segundo plano, con una imagen de 1280 px): si es el acta, si está nítida y sin reflejos.
//  - Dibujo (60 veces por segundo): la silueta del acta encima de la hoja, que se mueve suavemente hacia su sitio.
//
// Si el acta no se reconoce en un rato, se ofrece «Hacer la foto igualmente» (la foto se envía sin enderezar y con
// una marca para revisarla). Si la cámara no se puede abrir, la página sigue ofreciendo la cámara normal.
import { evaluarHoja, evaluar, enderezar, proyector, zonasTapado, zonasAjustadas, buscarHojaPorLineas, buscarRejillaEnderezada, reducir, mejorSentido, REJILLA, A4, MENSAJES, SILUETA } from "./detector.js";
export { zonasTapado };

// Provincias donde el acta lleva «EL/LA PRESIDENTE/A» arriba a la izquierda, por encima de la zona tapada habitual
// (otro modelo de impreso). En ellas se tapa también esa parte.
export const PROVINCIAS_PRESIDENCIA_ARRIBA = ["24"];

const ANCHO_FOTO = 1600;            // ancho de la foto enderezada (el alto sale de la proporción del A4)
const SEGUNDOS_PARA_FORZAR = 6;     // cuándo se ofrece «Hacer la foto igualmente»
const MS_QUIETO = 300;              // tiempo con el acta reconocida y quieta antes de hacer la foto sola
const MS_SIN_ESPERAR_QUIETO = 1500; // pasado este tiempo en verde, la foto se hace aunque el móvil se mueva un poco
const TOLERANCIA = 0.07;            // cuánto puede haberse movido la hoja para dar por buena la última comprobación
const MS_GRACIA = 1000;             // un fallo suelto del seguimiento no quita el verde si dura menos que esto
const MS_VERDE = 4000;              // una vez en verde, se mantiene este tiempo mientras la hoja siga en el mismo sitio
const TOLERANCIA_VERDE = 0.12;      // cuánto puede moverse la hoja sin perder el verde
const VERDE = "46,160,90", AMARILLO = "232,182,60", ROJO = "163,64,46";

export const disponible = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

// Distancia máxima entre las esquinas de dos cuadriláteros, en fracción del lado mayor de la imagen
const distancia = (a, b, lado) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1]))) / lado;

const ZONA_FIJA = [[0, 0.27, 0.29, 0.7]];
// La comprobación en segundo plano es más lenta en el móvil que en el ordenador: su resultado se da por bueno durante
// este tiempo (si va por las líneas de la rejilla, que no tienen seguimiento rápido)
const MS_VALE_LENTO = 3000;

// Foto ya hecha (de la galería o de la cámara normal): busca el acta, la endereza y ajusta lo que hay que tapar, igual
// que el asistente después de hacer la foto. Solo se da por buena si, una vez enderezada, la rejilla de candidaturas
// aparece donde debe; si no, devuelve null y la foto se queda como estaba (con la zona fija de siempre).
// «imagen» es cualquier cosa que se pueda dibujar en un canvas (por ejemplo, un ImageBitmap).
const LADO_MAX_FOTO = 2600;
// Comprueba la foto ya enderezada: la rejilla de candidaturas tiene que estar más o menos donde va en el acta (a la
// derecha, empezando por debajo de los recuadros de arriba y llegando casi al pie) y el acta tiene que estar derecha.
// Para saber si está derecha se mira, dentro de la rejilla, la línea vertical entre «Candidaturas» y «En letra»: en el
// acta derecha está hacia el 44 % del ancho de la rejilla; del revés, hacia el 56 %. Se compara lo oscura que es cada
// franja vertical (en la mitad de abajo de la rejilla) con lo que la rodea.
export function actaBienEnderezada(recta) {
  const b = buscarRejillaEnderezada(recta); if (!b.ok) return false;
  const m = reducir(recta, Math.max(b.w, b.h));
  const [tl, tr, br, bl] = b.rej, W = b.w, H = b.h;
  const izq = (tl[0] + bl[0]) / 2 / W, der = (tr[0] + br[0]) / 2 / W, arriba = (tl[1] + tr[1]) / 2 / H, abajo = (bl[1] + br[1]) / 2 / H;
  if (izq < 0.2 || izq > 0.38 || der < 0.85 || der - izq < 0.5 || arriba < 0.2 || arriba > 0.41 || abajo < 0.85) return false;
  const d = m.data, col = new Float32Array(W), y0 = Math.round(H * (arriba + 0.6 * (abajo - arriba))), y1 = Math.round(H * (abajo - 0.02));
  for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; col[x] += 255 - (d[i] + d[i + 1] + d[i + 2]) / 3; }
  const pico = f => { const c = Math.round((izq + f * (der - izq)) * W), a = Math.round(0.012 * W), r = Math.round(0.035 * W);
    let mx = 0; for (let x = c - a; x <= c + a; x++) mx = Math.max(mx, col[x] || 0);
    const alrededor = []; for (let x = c - r; x <= c + r; x++) if (Math.abs(x - c) > a) alrededor.push(col[x] || 0);
    alrededor.sort((p, q) => p - q); return mx - alrededor[alrededor.length >> 1]; };
  const derecha = pico(0.445), reves = pico(0.555);
  return derecha > 0 && derecha > 1.5 * Math.max(0, reves);
}
// Dibuja la imagen girada «vueltas» cuartos de vuelta (en el sentido de las agujas del reloj), con el lado mayor
// como mucho de «lado» píxeles, y devuelve sus píxeles
function pixelesGirados(imagen, vueltas, lado) {
  const s = Math.min(1, lado / Math.max(imagen.width, imagen.height));
  const w0 = Math.round(imagen.width * s), h0 = Math.round(imagen.height * s), tumbada = vueltas % 2 === 1;
  const c = document.createElement("canvas"); c.width = tumbada ? h0 : w0; c.height = tumbada ? w0 : h0;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.translate(c.width / 2, c.height / 2); x.rotate(vueltas * Math.PI / 2); x.drawImage(imagen, -w0 / 2, -h0 / 2, w0, h0);
  return x.getImageData(0, 0, c.width, c.height);
}
export function prepararFoto(imagen) {
  try {
    // Lo normal es que la foto venga derecha. Si no se reconoce, se prueba del revés y tumbada a un lado y al otro
    // (mucha gente hace la foto con el móvil girado sin darse cuenta).
    for (const vueltas of [0, 2, 1, 3]) {
      const r = enderezarPixeles(pixelesGirados(imagen, vueltas, LADO_MAX_FOTO));
      if (r) return r;
    }
    return null;
  } catch (err) { return null; }
}
// El acta tiene que estar casi entera dentro de la foto: puede faltar algo del margen (como mucho un 12 % de la hoja),
// pero la rejilla de candidaturas tiene que verse toda. Si no, lo encontrado es otra cosa o un trozo del acta.
function dentroDeLaFoto(esq, giro, w, h) {
  const P = proyector(esq, giro), fuera = (fx, fy) => { const [x, y] = P(fx, fy); return x < -2 || y < -2 || x > w + 2 || y > h + 2; };
  let hoja = 0, rejilla = 0, n = 0;
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const fx = i / 20, fy = j / 20; n++; if (fuera(fx, fy)) hoja++;
    if (fuera(REJILLA.izq + (REJILLA.der - REJILLA.izq) * fx, REJILLA.arriba + (REJILLA.abajo - REJILLA.arriba) * fy)) rejilla++;
  }
  return hoja / n <= 0.12 && rejilla === 0;
}
// Franja vertical de una imagen, de la columna x0 a la x1
function recortar(img, x0, x1) {
  const w = x1 - x0, o = new Uint8ClampedArray(w * img.height * 4);
  for (let y = 0; y < img.height; y++) o.set(img.data.subarray((y * img.width + x0) * 4, (y * img.width + x1) * 4), y * w * 4);
  return { data: o, width: w, height: img.height };
}
// Busca el acta en «todo» y, si la encuentra y cuadra, la devuelve enderezada con las zonas que hay que tapar.
// «grande» (opcional) da la misma foto a más tamaño, para sacar de ella la foto final.
function enderezarPixeles(todo, grande) {
  const w = todo.width;
  const aTodo = (img, esq) => { const k = w / img.width; return esq.map(([a, b]) => [a * k, b * k]); };
  // Esquinas posibles del acta: 1) por las líneas de la rejilla (sirve también sobre fondo blanco; en una foto ya
  // hecha se acepta aunque el margen de arriba quede fuera: lo que falte sale en blanco) y 2) por el papel.
  const candidatas = [];
  // (las líneas se buscan con dos tamaños de imagen: según la foto, salen mejor en uno o en otro). Si la foto es
  // apaisada, también en cada mitad: muchas veces se fotografía el pliego entero, con el acta en una de sus mitades.
  const trozos = [[0, 1]]; if (todo.width > todo.height * 1.15) trozos.push([0, 0.6], [0.4, 1]);
  for (const [a, b] of trozos) {
    const t = a === 0 && b === 1 ? todo : recortar(todo, Math.round(a * w), Math.round(b * w)), dx = Math.round(a * w);
    for (const lado of [900, 480]) { const m = reducir(t, lado), l = buscarHojaPorLineas(m);
      if (l.ok) { const k2 = t.width / m.width; candidatas.push(l.esquinas.map(([x, y]) => [x * k2 + dx, y * k2])); } }
  }
  const peq = reducir(todo, 360), med = reducir(todo, 1280), hp = evaluarHoja(peq).hoja;
  if (hp && hp.ok) candidatas.push(aTodo(peq, hp.esquinas));
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), k = med.width / w, alto = Math.round(ANCHO_FOTO * A4);
  for (const esq of candidatas) {
    // 3) el sentido, con la estructura del acta (columna de firmas a la izquierda, columna «En número» a la derecha)
    const apaisada = d(esq[0], esq[1]) + d(esq[3], esq[2]) > d(esq[0], esq[3]) + d(esq[1], esq[2]);
    const est = mejorSentido(med, esq.map(([a, b]) => [a * k, b * k]), apaisada, 480);
    if (est.puntos < 0.7) continue;
    // 4) se endereza y se comprueba que la rejilla de candidaturas queda justo donde está en el acta y que el acta
    // está derecha; si no, se prueba media vuelta. Si nada cuadra, la foto no se toca (mejor la zona fija de siempre
    // que tapar mal).
    for (const g of [est.giro, (est.giro + 2) % 4]) {
      if (!dentroDeLaFoto(esq, g, todo.width, todo.height)) continue;
      const recta = enderezar(todo, esq, ANCHO_FOTO, alto, g);
      if (!actaBienEnderezada(recta)) continue;
      const z = zonasAjustadas(recta, ZONA_FIJA);
      if (!z.ajustadas) continue;
      let final = recta;
      if (grande) { const G = grande(), k = G.width / todo.width; final = enderezar(G, esq.map(([a, b]) => [a * k, b * k]), ANCHO_FOTO, alto, g); }
      const salida = document.createElement("canvas"); salida.width = ANCHO_FOTO; salida.height = alto;
      salida.getContext("2d").putImageData(new ImageData(final.data, ANCHO_FOTO, alto), 0, 0);
      return { canvas: salida, zonas: z.zonas };
    }
  }
  return null;
}

// Abre el asistente. Devuelve una promesa con { canvas, reconocida, zonas } o null si la persona lo cierra.
// «zonas» son los rectángulos que hay que tapar, ajustados a la foto (null si la foto no se ha podido enderezar).
export function abrir() {
  return new Promise(resolve => {
    const capa = document.createElement("div");
    capa.className = "asis";
    capa.innerHTML = `<style>
      .asis{position:fixed;inset:0;z-index:9999;background:#000;display:flex;flex-direction:column;color:#fff;font-family:Inter,system-ui,sans-serif}
      .asis .asis-vista{position:relative;flex:1;overflow:hidden}
      .asis video,.asis canvas.asis-dib{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
      .asis .asis-msg{padding:calc(10px + env(safe-area-inset-top)) 14px 10px;background:#000;font-size:17px;font-weight:600;line-height:1.3;display:flex;gap:10px;align-items:flex-start;min-height:72px;box-sizing:border-box}
      .asis .asis-punto{flex:none;width:14px;height:14px;border-radius:50%;margin-top:4px;background:rgb(${ROJO})}
      .asis .asis-pie{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px calc(14px + env(safe-area-inset-bottom));background:#000}
      .asis button{font:inherit;border:0;border-radius:10px;padding:10px 14px;background:#333;color:#fff;font-size:15px}
      .asis .asis-disparo{width:72px;height:72px;border-radius:50%;padding:0;background:#fff;border:5px solid #888;flex:none}
      .asis .asis-disparo:disabled{opacity:.35}
      .asis .asis-lado{width:110px;display:flex}
      .asis .asis-forzar{position:absolute;left:12px;right:12px;bottom:12px;text-align:center}
      .asis .asis-forzar button{background:rgba(0,0,0,.7);border:1px solid #888}
      .asis .asis-ayuda{font-size:13px;font-weight:400;opacity:.85;margin-top:4px}
      .asis .asis-hecho{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);font-size:20px;font-weight:700}
    </style>
    <div class="asis-msg"><span class="asis-punto"></span><div><div class="asis-txt">Abriendo la cámara…</div><div class="asis-ayuda">Haz que el acta encaje en la silueta. La zona sombreada (nombres y firmas) se tapará en la foto.</div></div></div>
    <div class="asis-vista"><video playsinline muted autoplay></video><canvas class="asis-dib"></canvas>
      <div class="asis-forzar" hidden><button class="asis-btnForzar">Hacer la foto igualmente</button></div>
    </div>
    <div class="asis-pie"><div class="asis-lado"><button class="asis-cerrar">Cerrar</button></div><button class="asis-disparo" disabled aria-label="Hacer la foto"></button><div class="asis-lado"></div></div>`;
    document.body.appendChild(capa);
    const $ = s => capa.querySelector(s), video = $("video"), dib = $("canvas.asis-dib"), ctx = dib.getContext("2d");
    const lienzo = () => { const c = document.createElement("canvas"); return [c, c.getContext("2d", { willReadFrequently: true })]; };
    const [cPeq, xPeq] = lienzo(), [cMed, xMed] = lienzo();
    let flujo = null, activo = true, inicio = 0, haciendo = false;
    let rapido = null;            // último resultado del seguimiento (esquinas en píxeles del vídeo)
    let lento = null, lentoAnt = null; // últimos resultados de la comprobación en segundo plano
    let pendiente = false, ultimoEnvio = 0, idEnvio = 0;
    let okDesde = 0;              // desde cuándo está todo bien y quieto
    let ultimoBueno = 0;          // última vez que el seguimiento encontró la hoja
    let verde = null;             // última comprobación buena: { r, esq, t } (para no volver al amarillo por nada)
    let noEsActa = 0;             // comprobaciones seguidas que dicen que lo que se ve no es el acta
    let dibujadas = null;         // esquinas que se están dibujando (se acercan poco a poco a las reales)

    // ---------- trabajo en segundo plano (si el navegador no lo permite, se hace aquí mismo)
    let trabajador = null;
    try { trabajador = new Worker(new URL("./trabajador.js", import.meta.url), { type: "module" }); trabajador.onmessage = e => recibir(e.data); trabajador.onerror = () => { trabajador = null; pendiente = false; }; } catch { trabajador = null; }
    function recibir({ id, r }) {
      pendiente = false; if (id !== idEnvio) return; const k = video.videoWidth / cMed.width;
      if (r.hoja && r.hoja.esquinas) r.hoja = { ...r.hoja, esquinas: r.hoja.esquinas.map(([x, y]) => [x * k, y * k]) };
      lentoAnt = lento; lento = { ...r, t: Date.now() };
      if (r.estado === "ok" && r.hoja && r.hoja.esquinas) { verde = { r: lento, esq: r.hoja.esquinas, t: lento.t }; noEsActa = 0; }
      // solo se quita el verde si dos comprobaciones seguidas dicen que lo que se ve no es el acta
      else if ((r.estado === "estructura" || r.estado === "buscar") && ++noEsActa >= 2) verde = null;
    }
    function comprobar() {
      const w = video.videoWidth, h = video.videoHeight, s = 1280 / Math.max(w, h);
      cMed.width = Math.round(w * s); cMed.height = Math.round(h * s); xMed.drawImage(video, 0, 0, cMed.width, cMed.height);
      const img = xMed.getImageData(0, 0, cMed.width, cMed.height); pendiente = true; ultimoEnvio = Date.now(); const id = ++idEnvio;
      if (trabajador) { trabajador.postMessage({ id, img: { data: img.data, width: img.width, height: img.height } }, [img.data.buffer]); return; }
      setTimeout(() => {
        const s2 = 360 / Math.max(img.width, img.height), [c, x] = lienzo(); c.width = Math.round(img.width * s2); c.height = Math.round(img.height * s2);
        x.drawImage(cMed, 0, 0, c.width, c.height); const p = x.getImageData(0, 0, c.width, c.height), r = evaluar(p, img), k = img.width / p.width;
        if (r.hoja && r.hoja.esquinas) r.hoja = { ...r.hoja, esquinas: r.hoja.esquinas.map(([a, b]) => [a * k, b * k]) };
        recibir({ id, r });
      }, 0);
    }

    const terminar = res => {
      activo = false; if (flujo) flujo.getTracks().forEach(t => t.stop()); if (trabajador) trabajador.terminate();
      capa.remove(); document.body.style.overflow = ""; resolve(res);
    };
    document.body.style.overflow = "hidden";
    $(".asis-cerrar").onclick = () => terminar(null);
    $(".asis-disparo").onclick = () => hacerFoto(false);
    $(".asis-btnForzar").onclick = () => hacerFoto(true);
    let ultimoMsg = "";
    const mensaje = (texto, color) => { if (texto !== ultimoMsg) { $(".asis-txt").textContent = texto; ultimoMsg = texto; } $(".asis-punto").style.background = `rgb(${color})`; };

    // Cámara trasera con la mayor resolución que dé el móvil
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } })
      .then(s => { flujo = s; video.srcObject = s; return video.play(); })
      .then(() => { inicio = Date.now(); seguir(); requestAnimationFrame(pintar); })
      .catch(() => { mensaje("No se ha podido abrir la cámara. Cierra esto y usa el botón de la cámara normal.", ROJO); });

    // ---------- estado actual, juntando el seguimiento y la última comprobación
    function estado() {
      // Una vez en verde, sigue en verde unos segundos mientras la hoja no se mueva mucho, aunque alguna comprobación
      // posterior salga peor (un reflejo, un fotograma algo movido): así no salta al amarillo a la mínima.
      if (verde && Date.now() - verde.t < MS_VERDE) {
        const lado = Math.max(video.videoWidth, video.videoHeight);
        // vale que el seguimiento rápido o la última comprobación vean la hoja cerca de donde estaba (aunque pidan algo)
        const porPapel = !!(rapido && rapido.hoja && rapido.hoja.esquinas
          && distancia(verde.esq, rapido.hoja.esquinas, lado) < TOLERANCIA_VERDE);
        const porLineas = !!(lento && lento.hoja && lento.hoja.esquinas
          && distancia(verde.esq, lento.hoja.esquinas, lado) < TOLERANCIA_VERDE);
        if (porPapel || porLineas) return { ...verde.r, hoja: porPapel ? rapido.hoja : verde.r.hoja, esquinasFinas: porPapel ? rapido.hoja.esquinas : verde.esq };
      }
      // Si la comprobación en segundo plano ha encontrado el acta por las líneas de la rejilla (por ejemplo, sobre un
      // fondo blanco, donde el papel no se distingue), manda ella: el seguimiento rápido solo mira el papel.
      if (lento && lento.hoja && lento.hoja.porLineas && Date.now() - lento.t < MS_VALE_LENTO) return { ...lento, esquinasFinas: lento.hoja.esquinas };
      if (!rapido) return { estado: "buscar", mensaje: MENSAJES.buscar };
      // por el papel sale una mancha que ocupa casi toda la imagen (fondo blanco): no se dibuja; se espera a las líneas
      if (rapido.hoja && rapido.hoja.ok && rapido.hoja.area > 0.85) return { estado: "comprobando", mensaje: MENSAJES.comprobando };
      if (rapido.estado !== "hoja") return rapido;
      const lado = Math.max(video.videoWidth, video.videoHeight);
      // la comprobación vale si se hizo hace poco y con la hoja casi en el mismo sitio
      if (lento && Date.now() - lento.t < 3000) {
        const esq = lento.hoja && lento.hoja.esquinas;
        if (esq && distancia(esq, rapido.hoja.esquinas, lado) < TOLERANCIA) return { ...lento, hoja: rapido.hoja, esquinasFinas: esq };
      }
      return { estado: "comprobando", mensaje: MENSAJES.comprobando, hoja: rapido.hoja };
    }

    // ---------- seguimiento: en cada vuelta, con un fotograma pequeño
    function seguir() {
      if (!activo || haciendo) return;
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h) {
        const s = 240 / Math.max(w, h); cPeq.width = Math.round(w * s); cPeq.height = Math.round(h * s);
        xPeq.drawImage(video, 0, 0, cPeq.width, cPeq.height);
        const r = evaluarHoja(xPeq.getImageData(0, 0, cPeq.width, cPeq.height)), k = w / cPeq.width;
        if (r.hoja && r.hoja.esquinas) r.hoja = { ...r.hoja, esquinas: r.hoja.esquinas.map(([x, y]) => [x * k, y * k]) };
        // un fallo suelto (un fotograma movido, un reflejo) no borra lo que ya se había encontrado
        if (r.estado !== "hoja" && rapido && rapido.estado === "hoja" && Date.now() - ultimoBueno < MS_GRACIA) {
          if (!pendiente && Date.now() - ultimoEnvio > 150) comprobar(); setTimeout(seguir, 30); return; }
        if (r.estado === "hoja") ultimoBueno = Date.now();
        const antes = rapido; rapido = r;
        if (!pendiente && Date.now() - ultimoEnvio > 150) comprobar();
        const e = estado(), lado = Math.max(w, h);
        // quieto: la hoja apenas se ha movido (entre dos fotogramas, o entre dos comprobaciones si va por las líneas)
        const quieto = e.hoja && e.hoja.porLineas
          ? !!(lentoAnt && lentoAnt.hoja && lentoAnt.hoja.esquinas && distancia(lentoAnt.hoja.esquinas, lento.hoja.esquinas, lado) < 0.05)
          : !!(antes && antes.hoja && antes.hoja.esquinas && r.hoja && r.hoja.esquinas && distancia(antes.hoja.esquinas, r.hoja.esquinas, lado) < 0.04);
        // la foto se hace tras un rato seguido con el acta reconocida, en un momento en que el móvil está quieto
        if (e.estado === "ok") { if (!okDesde) okDesde = Date.now(); } else okDesde = 0;
        mensaje(e.mensaje || MENSAJES.buscar, e.estado === "ok" ? VERDE : e.hoja && e.hoja.ok ? AMARILLO : ROJO);
        $(".asis-disparo").disabled = e.estado !== "ok";
        if ((Date.now() - inicio) / 1000 > SEGUNDOS_PARA_FORZAR) $(".asis-forzar").hidden = false;
        if (okDesde && ((quieto && Date.now() - okDesde > MS_QUIETO) || Date.now() - okDesde > MS_SIN_ESPERAR_QUIETO)) { hacerFoto(false, e); return; }
      }
      setTimeout(seguir, 30);
    }

    // ---------- dibujo: silueta del acta sobre la hoja encontrada
    function pintar() {
      if (!activo) return;
      const rect = dib.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      const W = Math.round(rect.width * dpr), H = Math.round(rect.height * dpr);
      if (dib.width !== W || dib.height !== H) { dib.width = W; dib.height = H; }
      ctx.clearRect(0, 0, W, H);
      const w = video.videoWidth, h = video.videoHeight;
      if (w) {
        // el vídeo se muestra entero («contain»): escala y márgenes para pasar de píxeles del vídeo a la pantalla
        const esc = Math.min(W / w, H / h), ox = (W - w * esc) / 2, oy = (H - h * esc) / 2;
        const aPantalla = ([x, y]) => [ox + x * esc, oy + y * esc];
        const e = estado(), hoja = e.hoja && e.hoja.ok && !["buscar", "acercate"].includes(e.estado) ? e.hoja : null;
        if (hoja) {
          // las esquinas dibujadas se acercan a las reales poco a poco: el dibujo sigue a la cámara sin dar saltos
          const real = hoja.esquinas.map(aPantalla);
          dibujadas = dibujadas ? dibujadas.map((p, i) => [p[0] + (real[i][0] - p[0]) * 0.5, p[1] + (real[i][1] - p[1]) * 0.5]) : real;
          const giro = e.est ? e.est.giro : (hoja.ancho > hoja.alto ? 1 : 0);
          // verde fijo si todo encaja; si no, amarillo que parpadea suavemente
          const alfa = e.estado === "ok" ? 1 : 0.55 + 0.45 * Math.sin(Date.now() / 160);
          dibujarSilueta(proyector(dibujadas, giro), e.estado === "ok" ? VERDE : AMARILLO, alfa, dpr);
        } else { dibujadas = null; guia(W, H, dpr); }
      }
      requestAnimationFrame(pintar);
    }

    // Silueta proyectada sobre la hoja: contorno, cabecera, recuadros, rejilla y la zona que se tapará
    function dibujarSilueta(P, color, alfa, dpr) {
      const pol = pts => { ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); };
      const caja = ([x, y, ancho, alto]) => pol([P(x, y), P(x + ancho, y), P(x + ancho, y + alto), P(x, y + alto)]);
      const linea = (a, b) => { ctx.beginPath(); ctx.moveTo(...P(...a)); ctx.lineTo(...P(...b)); ctx.stroke(); };
      ctx.fillStyle = "rgba(0,0,0,.55)"; for (const z of zonasTapado([[0, 0.27, 0.29, 0.7]])) { caja(z); ctx.fill(); }
      const S = SILUETA;
      ctx.strokeStyle = `rgba(${color},${0.75 * alfa})`; ctx.lineWidth = 1.5 * dpr;
      caja(S.cabecera); ctx.stroke(); for (const x of S.divisiones) linea([x, S.cabecera[1]], [x, S.cabecera[1] + S.cabecera[3]]);
      for (const r of S.recuadros) { caja(r); ctx.stroke(); }
      const [rx, ry, rw, rh] = S.rejilla; caja(S.rejilla); ctx.stroke();
      for (const x of S.columnas) linea([x, ry], [x, ry + rh]);
      linea([rx, S.titulos], [rx + rw, S.titulos]);
      ctx.strokeStyle = `rgba(${color},${0.3 * alfa})`; ctx.lineWidth = 1 * dpr;
      for (let y = S.titulos + 0.04; y < ry + rh - 0.01; y += 0.04) linea([rx, y], [rx + rw, y]);
      ctx.strokeStyle = `rgba(${color},${alfa})`; ctx.lineWidth = 5 * dpr; caja([0, 0, 1, 1]); ctx.stroke();
    }
    // Sin hoja a la vista: un A4 vertical en el centro con la misma silueta, como guía de encuadre
    function guia(W, H, dpr) {
      const aw = Math.min(H * 0.72 / A4, W * 0.9), alto = aw * A4, x0 = (W - aw) / 2, y0 = (H - alto) / 2;
      dibujarSilueta((fx, fy) => [x0 + fx * aw, y0 + fy * alto], "255,255,255", 0.6, dpr);
    }

    // ---------- foto: a la máxima resolución del vídeo
    // Con el acta reconocida, se endereza con lo encontrado. Si se ha hecho «igualmente», se vuelve a buscar el acta
    // con calma en la foto ya hecha (por la rejilla y, si no, por el papel) y, si aparece, también se endereza.
    // Después, sobre la foto enderezada, se ajusta lo que hay que tapar a donde de verdad está la rejilla.
    async function hacerFoto(forzada, e0) {
      if (haciendo) return; haciendo = true;
      const fondo = document.createElement("div"); fondo.className = "asis-hecho"; fondo.textContent = "Preparando la foto…"; $(".asis-vista").appendChild(fondo);
      await new Promise(r => setTimeout(r, 30));
      const w = video.videoWidth, h = video.videoHeight, [total, ct] = lienzo(); total.width = w; total.height = h; ct.drawImage(video, 0, 0, w, h);
      const pequena = lado => { const s = lado / Math.max(w, h); cPeq.width = Math.round(w * s); cPeq.height = Math.round(h * s); xPeq.drawImage(total, 0, 0, cPeq.width, cPeq.height); return xPeq.getImageData(0, 0, cPeq.width, cPeq.height); };
      const aVideo = esq => { const k = w / cPeq.width; return esq.map(([x, y]) => [x * k, y * k]); };
      const e = e0 || estado(); let esq = null, giro = 0;
      if (!forzada && e.estado === "ok") {
        esq = e.esquinasFinas || e.hoja.esquinas; giro = e.est.giro;
        // esquinas precisas de este mismo fotograma, si salen parecidas
        let nuevas = null;
        if (e.hoja.porLineas) { const l = buscarHojaPorLineas(pequena(480)); if (l.ok) nuevas = aVideo(l.esquinas); }
        else { const f = evaluarHoja(pequena(360)); if (f.estado === "hoja") nuevas = aVideo(f.hoja.esquinas); }
        if (nuevas && distancia(nuevas, esq, Math.max(w, h)) < 0.04) esq = nuevas;
      } else {
        const l = buscarHojaPorLineas(pequena(900));
        if (l.ok && !l.cortaActa) esq = aVideo(l.esquinas);
        else { const f = evaluarHoja(pequena(360)); if (f.estado === "hoja") esq = aVideo(f.hoja.esquinas); }
      }
      const pixeles = ct.getImageData(0, 0, w, h);
      let salida = null, z = null;
      if (esq) {
        const alto = Math.round(ANCHO_FOTO * A4), recta = enderezar(pixeles, esq, ANCHO_FOTO, alto, giro);
        let cs; [salida, cs] = lienzo(); salida.width = ANCHO_FOTO; salida.height = alto;
        cs.putImageData(new ImageData(recta.data, ANCHO_FOTO, alto), 0, 0);
        z = zonasAjustadas(recta, ZONA_FIJA);
        if (z.ajustadas) { terminar({ canvas: salida, reconocida: true, zonas: z.zonas }); return; }
      }
      // Si así no ha cuadrado, se busca el acta en la foto igual que en una foto de la galería (más a fondo)
      const g = enderezarPixeles(pixeles);
      if (g) { terminar({ canvas: g.canvas, reconocida: true, zonas: g.zonas }); return; }
      if (salida) terminar({ canvas: salida, reconocida: !forzada, zonas: z.zonas });
      else terminar({ canvas: total, reconocida: false, zonas: null });
    }
  });
}
