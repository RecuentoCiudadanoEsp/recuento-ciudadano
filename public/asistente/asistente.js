// Asistente de cámara: abre la cámara a pantalla completa, analiza lo que ve varias veces por segundo y solo hace la
// foto cuando reconoce el acta entera, nítida y sin reflejos. Después la endereza (la deja plana y recta, como un
// escaneo) y la devuelve a la página. Todo ocurre en el móvil: el servidor solo recibe la foto final, como siempre.
//
// Si el acta no se reconoce en un rato, se ofrece «Hacer la foto igualmente» (la foto se envía sin enderezar y con
// una marca para revisarla). Si la cámara no se puede abrir, la página sigue ofreciendo la cámara normal.
import { evaluar, enderezar, proyectar, zonasTapado, A4, MENSAJES } from "./detector.js";
export { zonasTapado };

// Provincias donde el acta lleva «EL/LA PRESIDENTE/A» arriba a la izquierda, por encima de la zona tapada habitual
// (otro modelo de impreso). En ellas se tapa también esa parte.
export const PROVINCIAS_PRESIDENCIA_ARRIBA = ["24"];

const ANCHO_FOTO = 1600;            // ancho de la foto enderezada (el alto sale de la proporción del A4)
const SEGUNDOS_PARA_FORZAR = 15;    // cuándo se ofrece «Hacer la foto igualmente»
const ACIERTOS_PARA_DISPARAR = 3;   // fotogramas seguidos reconocidos y quietos antes de hacer la foto sola
const COLORES = { ok: "#2E8B57", aviso: "#C8963E", mal: "#A3402E" };

export const disponible = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

// Abre el asistente. Devuelve una promesa con { canvas, reconocida } o null si la persona lo cierra.
export function abrir() {
  return new Promise(resolve => {
    const capa = document.createElement("div");
    capa.className = "asis";
    capa.innerHTML = `<style>
      .asis{position:fixed;inset:0;z-index:9999;background:#000;display:flex;flex-direction:column;color:#fff;font-family:Inter,system-ui,sans-serif}
      .asis .asis-vista{position:relative;flex:1;overflow:hidden}
      .asis video,.asis canvas.asis-dib{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
      .asis .asis-msg{position:absolute;left:12px;right:12px;top:calc(12px + env(safe-area-inset-top));padding:12px 14px;border-radius:12px;background:rgba(0,0,0,.65);font-size:17px;font-weight:600;line-height:1.3;display:flex;gap:10px;align-items:flex-start}
      .asis .asis-punto{flex:none;width:14px;height:14px;border-radius:50%;margin-top:4px;background:${COLORES.mal}}
      .asis .asis-pie{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px calc(14px + env(safe-area-inset-bottom));background:#000}
      .asis button{font:inherit;border:0;border-radius:10px;padding:10px 14px;background:#333;color:#fff;font-size:15px}
      .asis .asis-disparo{width:72px;height:72px;border-radius:50%;padding:0;background:#fff;border:5px solid #888;flex:none}
      .asis .asis-disparo:disabled{opacity:.35}
      .asis .asis-lado{width:110px;display:flex}
      .asis .lado.d{justify-content:flex-end}
      .asis .asis-forzar{position:absolute;left:12px;right:12px;bottom:12px;text-align:center}
      .asis .asis-forzar button{background:rgba(0,0,0,.7);border:1px solid #888}
      .asis .asis-ayuda{font-size:13px;font-weight:400;opacity:.85;margin-top:4px}
      .asis .asis-hecho{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.6);font-size:20px;font-weight:700}
    </style>
    <div class="asis-vista"><video playsinline muted autoplay></video><canvas class="asis-dib"></canvas>
      <div class="asis-msg"><span class="asis-punto"></span><div><div class="asis-txt">Abriendo la cámara…</div><div class="asis-ayuda">La zona sombreada (nombres y firmas) se tapará en la foto.</div></div></div>
      <div class="asis-forzar" hidden><button class="asis-btnForzar">Hacer la foto igualmente</button></div>
    </div>
    <div class="asis-pie"><div class="asis-lado"><button class="asis-cerrar">Cerrar</button></div><button class="asis-disparo" disabled aria-label="Hacer la foto"></button><div class="asis-lado d"></div></div>`;
    document.body.appendChild(capa);
    const $ = s => capa.querySelector(s), video = $("video"), dib = $("canvas.asis-dib"), ctx = dib.getContext("2d");
    const peq = document.createElement("canvas"), med = document.createElement("canvas");
    const cp = peq.getContext("2d", { willReadFrequently: true }), cm = med.getContext("2d", { willReadFrequently: true });
    let flujo = null, activo = true, ultimo = null, aciertos = 0, inicio = 0, haciendo = false;

    const terminar = res => {
      activo = false; if (flujo) flujo.getTracks().forEach(t => t.stop());
      capa.remove(); document.body.style.overflow = ""; resolve(res);
    };
    document.body.style.overflow = "hidden";
    $(".asis-cerrar").onclick = () => terminar(null);
    $(".asis-disparo").onclick = () => hacerFoto(false);
    $(".asis-btnForzar").onclick = () => hacerFoto(true);

    const mensaje = (texto, tipo) => { $(".asis-txt").textContent = texto; $(".asis-punto").style.background = COLORES[tipo]; };

    // Cámara trasera con la mayor resolución que dé el móvil
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } })
      .then(s => { flujo = s; video.srcObject = s; return video.play(); })
      .then(() => { inicio = Date.now(); bucle(); })
      .catch(() => { mensaje("No se ha podido abrir la cámara. Cierra esto y usa el botón de la cámara normal.", "mal"); });

    // Copia el fotograma actual en dos tamaños (unos 360 y 1280 px de lado) y devuelve sus píxeles
    function fotograma() {
      const w = video.videoWidth, h = video.videoHeight; if (!w || !h) return null;
      const s1 = 360 / Math.max(w, h), s2 = 1280 / Math.max(w, h);
      peq.width = Math.round(w * s1); peq.height = Math.round(h * s1); med.width = Math.round(w * s2); med.height = Math.round(h * s2);
      cp.drawImage(video, 0, 0, peq.width, peq.height); cm.drawImage(video, 0, 0, med.width, med.height);
      return { p: cp.getImageData(0, 0, peq.width, peq.height), m: cm.getImageData(0, 0, med.width, med.height) };
    }

    // Dibuja encima del vídeo el contorno del acta (verde si todo está bien) y, sombreada, la zona que se tapará
    function pintar(r) {
      const rect = dib.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      dib.width = Math.round(rect.width * dpr); dib.height = Math.round(rect.height * dpr); ctx.clearRect(0, 0, dib.width, dib.height);
      const w = video.videoWidth, h = video.videoHeight; if (!w) return;
      // el vídeo se muestra entero («contain»): escala y márgenes para pasar de píxeles del fotograma a la pantalla
      const esc = Math.min(dib.width / w, dib.height / h), ox = (dib.width - w * esc) / 2, oy = (dib.height - h * esc) / 2;
      const k = w / peq.width, aPantalla = ([x, y]) => [ox + x * k * esc, oy + y * k * esc];
      if (!r || !r.hoja || !r.hoja.ok || r.estado === "buscar" || r.estado === "acercate") {
        // Silueta de ayuda: un A4 vertical en el centro, con la cabecera, la rejilla y la columna que se tapa
        const ah = dib.height * 0.72, aw = ah / A4, x0 = (dib.width - aw) / 2, y0 = (dib.height - ah) / 2;
        ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.lineWidth = 3 * dpr; ctx.setLineDash([12 * dpr, 8 * dpr]); ctx.strokeRect(x0, y0, aw, ah); ctx.setLineDash([]);
        ctx.fillStyle = "rgba(255,255,255,.12)"; ctx.fillRect(x0 + aw * 0.03, y0 + ah * 0.02, aw * 0.94, ah * 0.08); ctx.fillRect(x0 + aw * 0.03, y0 + ah * 0.13, aw * 0.94, ah * 0.13);
        ctx.strokeStyle = "rgba(255,255,255,.25)"; ctx.lineWidth = 1 * dpr;
        for (let i = 0; i < 24; i++) { const y = y0 + ah * (0.33 + i * 0.026); ctx.beginPath(); ctx.moveTo(x0 + aw * 0.31, y); ctx.lineTo(x0 + aw * 0.96, y); ctx.stroke(); }
        ctx.fillStyle = "rgba(0,0,0,.45)"; ctx.fillRect(x0, y0 + ah * 0.27, aw * 0.29, ah * 0.7);
        return;
      }
      const color = r.estado === "ok" ? COLORES.ok : COLORES.aviso;
      const q = r.hoja.esquinas.map(aPantalla);
      if (r.est) {
        for (const z of zonasTapado([[0, 0.27, 0.29, 0.7]])) {
          const pts = [[z[0], z[1]], [z[0] + z[2], z[1]], [z[0] + z[2], z[1] + z[3]], [z[0], z[1] + z[3]]].map(([fx, fy]) => aPantalla(proyectar(r.hoja.esquinas, r.est.giro, fx, fy)));
          ctx.fillStyle = "rgba(0,0,0,.55)"; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.fill();
        }
      }
      ctx.strokeStyle = color; ctx.lineWidth = 5 * dpr; ctx.beginPath(); q.forEach((p, i) => i ? ctx.lineTo(...p) : ctx.moveTo(...p)); ctx.closePath(); ctx.stroke();
    }

    // Análisis continuo: cada vez que termina uno, empieza el siguiente (así se adapta a la velocidad del móvil)
    function bucle() {
      if (!activo || haciendo) return;
      const f = fotograma();
      if (f) {
        const r = evaluar(f.p, f.m);
        // quieto: las esquinas apenas se han movido desde el fotograma anterior (menos de un 2 % del tamaño)
        const quieto = r.estado === "ok" && ultimo && ultimo.estado === "ok" &&
          r.hoja.esquinas.every((p, i) => Math.hypot(p[0] - ultimo.hoja.esquinas[i][0], p[1] - ultimo.hoja.esquinas[i][1]) < peq.width * 0.02);
        aciertos = r.estado === "ok" ? (quieto ? aciertos + 1 : 1) : 0;
        ultimo = r; pintar(r);
        mensaje(r.estado === "ok" && aciertos < ACIERTOS_PARA_DISPARAR ? MENSAJES.ok : r.mensaje, r.estado === "ok" ? "ok" : ["borrosa", "reflejo", "frente", "alejate"].includes(r.estado) ? "aviso" : "mal");
        $(".asis-disparo").disabled = r.estado !== "ok";
        if ((Date.now() - inicio) / 1000 > SEGUNDOS_PARA_FORZAR) $(".asis-forzar").hidden = false;
        if (aciertos >= ACIERTOS_PARA_DISPARAR) { hacerFoto(false); return; }
      }
      setTimeout(() => requestAnimationFrame(bucle), 60);
    }

    // Hace la foto a la máxima resolución del vídeo. Si el acta está reconocida, la endereza; si se fuerza, la deja tal cual.
    async function hacerFoto(forzada) {
      if (haciendo) return; haciendo = true;
      const fondo = document.createElement("div"); fondo.className = "asis-hecho"; fondo.textContent = "Preparando la foto…"; $(".asis-vista").appendChild(fondo);
      await new Promise(r => setTimeout(r, 30));
      const w = video.videoWidth, h = video.videoHeight, total = document.createElement("canvas"); total.width = w; total.height = h;
      const ct = total.getContext("2d", { willReadFrequently: true }); ct.drawImage(video, 0, 0, w, h);
      let r = null;
      if (!forzada) {
        // se vuelve a analizar exactamente este fotograma, para que las esquinas casen con la foto
        const f = fotograma(); r = f ? evaluar(f.p, f.m) : null; if (!r || r.estado !== "ok") r = ultimo && ultimo.estado === "ok" ? ultimo : null;
      }
      if (!r) { terminar({ canvas: total, reconocida: false }); return; }
      const k = w / peq.width, esq = r.hoja.esquinas.map(([x, y]) => [x * k, y * k]);
      const alto = Math.round(ANCHO_FOTO * A4), recta = enderezar(ct.getImageData(0, 0, w, h), esq, ANCHO_FOTO, alto, r.est.giro);
      const salida = document.createElement("canvas"); salida.width = ANCHO_FOTO; salida.height = alto;
      salida.getContext("2d").putImageData(new ImageData(recta.data, ANCHO_FOTO, alto), 0, 0);
      terminar({ canvas: salida, reconocida: true });
    }
  });
}
