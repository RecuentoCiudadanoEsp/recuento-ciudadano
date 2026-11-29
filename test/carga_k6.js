// Prueba de carga de Recuento Ciudadano contra la versión de PRUEBAS.
// Se lanza con lanzar_prueba.bat del paquete de la prueba (o: k6 run -e BASE=... -e ADMIN=... -e PICO=24 carga_k6.js).
// Necesita, junto a este archivo, dos fotos como las que manda la web: acta_carga.jpg (foto de un acta con la zona de
// nombres tapada, 1600 px de ancho, calidad 0,8, menos de 2,5 MB) y mini_carga.jpg (la misma, de 480 px de ancho).
// Las fotos de actas no se guardan en el repositorio. Los datos de mesas y candidaturas se leen de ../public/data
// (o de la carpeta que diga DATOS). No usa /api/leer ni envía mesas nuevas: solo mesas de la lista.
//
// Qué hace (unos 26 minutos en total):
//   Fase 1 «IA» (minutos 0-6): 6 envíos por segundo (360 por minuto, más de lo que la IA puede leer). Las fotos las lee
//     la tarea de cada minuto en segundo plano, como en la web real. Sirve para medir cuántas lee de verdad por minuto y
//     cuánto tarda en publicarse la foto de una mesa verificada (y se llega al tope de 2.000 lecturas de pruebas).
//   Fase 2 «Pico» (minutos 6:30-16): envíos a 10, 20 y PICO por segundo, 2 minutos y medio cada uno (la IA ya está en el tope).
//     Sirve para ver si el servidor aguanta (memoria, base de datos) y si el mapa se sigue actualizando.
//   Fase 3 «Calma» (minutos 16-26): ya no se envía nada; se mira cuánto tarda todo en ponerse al día.
//   Durante toda la prueba:
//     - «visitas»: gente mirando la portada, el resumen y los mapas de provincia;
//     - «testigo»: cada 2 minutos, dos personas envían la misma acta de una mesa de Castellón y se mide cuánto tarda en
//       verse verificada en el mapa y cuánto en publicarse su foto (lo que vería la gente);
//     - «monitor»: cada 20 segundos se apuntan las cifras del panel (lecturas hechas, fotos por leer…) en registro.txt.
// Los envíos reparten mesas de Madrid, Barcelona, Valencia, Sevilla y Málaga, por parejas con las mismas cifras (para que
// las mesas se verifiquen), y un 5 % con una cifra distinta (conflictos).

import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";
import { Counter, Trend, Rate, Gauge } from "k6/metrics";
import exec from "k6/execution";
import crypto from "k6/crypto";

const BASE = (__ENV.BASE || "https://recuento-ciudadano-pruebas.recuentociudadanoesp.workers.dev").replace(/\/$/, "");
const ADMIN = __ENV.ADMIN || "";
const PICO = Math.max(10, Math.min(40, Number(__ENV.PICO || 24)));
const ESCALA = Number(__ENV.ESCALA || 1);   // solo para ensayos cortos (por ejemplo 0.1 = todo diez veces más corto)
const PASE = "envio-simulado-de-pruebas";   // la versión de pruebas lo acepta en lugar del antibots real
const RITMO = Number(__ENV.RITMO || 1);    // solo para ensayos: multiplica todos los ritmos (por ejemplo 0.2)
const r_ = (x) => Math.max(1, Math.round(x * RITMO));
const t = (s) => `${Math.max(1, Math.round(s * ESCALA))}s`;

const DATOS = (__ENV.DATOS || "../public/data").replace(/\/$/, "");
const FOTO = open("./acta_carga.jpg", "b");
const MINI = open("./mini_carga.jpg", "b");
const PROVS = ["28", "08", "46", "41", "29"];
const CANDS = {}; for (const p of [...PROVS, "12"]) CANDS[p] = JSON.parse(open(`${DATOS}/candidaturas/${p}.json`)).candidaturas.map(c => c.codigo);
// Mesas mezcladas de las cinco provincias (siempre en el mismo orden, para que las parejas caigan en la misma mesa)
const MESAS = new SharedArray("mesas", () => {
  const todas = []; for (const p of PROVS) for (const m of JSON.parse(open(`${DATOS}/mesas/${p}.json`)).mesas) todas.push([m[0], m[1] || 0]);
  let s = 12345; const azar = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = todas.length - 1; i > 0; i--) { const j = Math.floor(azar() * (i + 1)); [todas[i], todas[j]] = [todas[j], todas[i]]; }
  return todas;
});
const TESTIGOS = new SharedArray("testigos", () => JSON.parse(open(`${DATOS}/mesas/12.json`)).mesas.slice(200, 260).map(m => [m[0], m[1] || 0]));

// ---------------------------------------------------------------- métricas propias (salen en resumen.txt)
const envioOk = new Rate("envio_aceptado");
const tEnvio = new Trend("tiempo_envio_ms", true), tVisita = new Trend("tiempo_visita_ms", true);
const errMemoria = new Counter("errores_memoria_o_limites"), err5xx = new Counter("errores_servidor_5xx"), errRed = new Counter("errores_red");
const errLimite = new Counter("rechazos_por_limite_429");
const iaPorMinuto = new Trend("ia_lecturas_por_minuto"), fotosPorLeer = new Trend("panel_fotos_por_leer_evolucion");
const retrasoVerif = new Trend("testigo_minutos_hasta_verificada"), retrasoFoto = new Trend("testigo_minutos_hasta_foto_publica");
const testigoSinVerif = new Counter("testigo_no_verificada_en_8_min"), testigoSinFoto = new Counter("testigo_foto_no_publica_en_8_min");
const gLecturas = new Gauge("panel_lecturas_ia"), gPorLeer = new Gauge("panel_fotos_por_leer"), gNoLeidas = new Gauge("panel_fotos_no_leidas"), gRecalc = new Gauge("panel_mesas_por_recalcular");

export const options = {
  scenarios: {
    fase1_ia: { executor: "ramping-arrival-rate", exec: "envioFase1", startTime: "0s", startRate: 1, timeUnit: "1s",
      preAllocatedVUs: 60, maxVUs: 300, stages: [{ target: r_(6), duration: t(60) }, { target: r_(6), duration: t(300) }, { target: 0, duration: t(10) }] },
    fase2_pico: { executor: "ramping-arrival-rate", exec: "envioSolo", startTime: t(390), startRate: 1, timeUnit: "1s",
      preAllocatedVUs: 100, maxVUs: 500, stages: [
        { target: r_(10), duration: t(30) }, { target: r_(10), duration: t(150) }, { target: r_(20), duration: t(30) }, { target: r_(20), duration: t(150) },
        { target: r_(PICO), duration: t(30) }, { target: r_(PICO), duration: t(150) }, { target: 0, duration: t(30) }] },
    visitas: { executor: "constant-arrival-rate", exec: "visita", rate: r_(15), timeUnit: "1s", duration: t(1560), preAllocatedVUs: 30, maxVUs: 150 },
    testigo: { executor: "constant-arrival-rate", exec: "testigo", rate: 1, timeUnit: t(120), duration: t(1080), preAllocatedVUs: 5, maxVUs: 8 },
    monitor: { executor: "constant-arrival-rate", exec: "monitor", rate: 1, timeUnit: t(20), duration: t(1590), preAllocatedVUs: 1, maxVUs: 1 },
  },
  thresholds: {
    envio_aceptado: ["rate>0.99"],
    errores_memoria_o_limites: ["count<1"],
    "tiempo_envio_ms": ["p(95)<3000"],
    "tiempo_visita_ms": ["p(95)<1000"],
    testigo_minutos_hasta_verificada: ["p(95)<3"],
  },
  summaryTrendStats: ["avg", "med", "p(95)", "max"],
};

// ---------------------------------------------------------------- utilidades
function cifrasDe(mesa, censo, conflicto) {
  // Cifras siempre iguales para la misma mesa (así dos envíos coinciden); con «conflicto», una cifra distinta
  let s = 0; for (const ch of mesa) s = (s * 31 + ch.charCodeAt(0)) % 1000003;
  const cand = {}; let suma = 0;
  for (const c of CANDS[mesa.slice(0, 2)]) { s = (s * 7919 + 17) % 1000003; const v = s % 60; cand[c] = v; suma += v; }
  const nulos = s % 5, blanco = (s >> 3) % 7;
  if (conflicto) { const c0 = Object.keys(cand)[0]; cand[c0] += 1; suma += 1; }
  const votantes = suma + nulos + blanco;
  return { electores: Math.max(votantes + 20, censo || 0), votantes, nulos, blanco, cand };
}
function fotoUnica() {
  // La misma foto con 8 bytes al final (detrás del cierre del JPEG): se ve igual, pero cada envío tiene su propia huella
  const b = new Uint8Array(FOTO.byteLength + 8); b.set(new Uint8Array(FOTO));
  for (let i = 0; i < 8; i++) b[FOTO.byteLength + i] = Math.floor(Math.random() * 256);
  return b.buffer;
}
const hex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
function anotarError(r, que) {
  if (r.status === 0) { errRed.add(1); return; }
  if (r.status === 429) { errLimite.add(1); return; }
  if (r.status >= 500) {
    const cuerpo = String(r.body || "").slice(0, 3000);
    // Si el Worker se pasa de memoria o de CPU, Cloudflare devuelve su propia página de error (código 1102)
    if (/1102|exceeded|resource limits|memory/i.test(cuerpo)) { errMemoria.add(1); console.error(`MEMORIA ${que} ${r.status} ${cuerpo.slice(0, 200).replace(/\s+/g, " ")}`); }
    else { err5xx.add(1); console.error(`ERROR5XX ${que} ${r.status} ${cuerpo.slice(0, 200).replace(/\s+/g, " ")}`); }
  }
}
function enviar(mesa, censo, foto, conflicto, escenario) {
  const datos = { mesa_id: mesa, cifras: cifrasDe(mesa, censo, conflicto), hash: crypto.sha256(foto, "hex"), dhash: hex(16), dispositivo: "carga-" + hex(12) };
  const r = http.post(`${BASE}/api/envio`, { foto: http.file(foto, "acta.jpg", "image/jpeg"), mini: http.file(MINI, "mini.jpg", "image/jpeg"),
    datos: JSON.stringify(datos), turnstile: PASE }, { tags: { escenario }, timeout: "60s" });
  const ok = r.status === 200; envioOk.add(ok); tEnvio.add(r.timings.duration);
  if (!ok) { anotarError(r, "envio"); if (r.status >= 400 && r.status < 500 && r.status !== 429) console.warn(`RECHAZO envio ${r.status} ${String(r.body).slice(0, 150)}`); }
  return r;
}
function mesaPareja(desplazamiento) {
  const i = exec.scenario.iterationInTest; const m = MESAS[(desplazamiento + Math.floor(i / 2)) % MESAS.length];
  return { mesa: m[0], censo: m[1], conflicto: i % 2 === 1 && Math.random() < 0.05 };
}

// ---------------------------------------------------------------- escenarios
export function envioFase1() {
  const { mesa, censo, conflicto } = mesaPareja(0);
  enviar(mesa, censo, fotoUnica(), conflicto, "envio_fase1");
}
export function envioSolo() {
  const { mesa, censo, conflicto } = mesaPareja(30000);
  enviar(mesa, censo, fotoUnica(), conflicto, "envio");
}
const PAGINAS = ["/", "/api/config", "/api/public/resumen.json", "/api/public/prov/28.json", "/api/public/prov/08.json", "/api/public/prov/46.json", "/data/mesas/28.json"];
export function visita() {
  const p = PAGINAS[Math.floor(Math.random() * PAGINAS.length)];
  const r = http.get(BASE + p, { tags: { escenario: "visita", pagina: p }, timeout: "30s" });
  tVisita.add(r.timings.duration); if (r.status !== 200) anotarError(r, "visita " + p);
}
export function testigo() {
  const m = TESTIGOS[exec.scenario.iterationInTest % TESTIGOS.length]; const t0 = Date.now();
  enviar(m[0], m[1], fotoUnica(), false, "testigo"); enviar(m[0], m[1], fotoUnica(), false, "testigo");
  let verif = null, foto = null;
  while (Date.now() - t0 < 8 * 60 * 1000 && (verif === null || foto === null)) {
    sleep(10);
    const r = http.get(`${BASE}/api/public/prov/12.json`, { tags: { escenario: "testigo_mira" }, timeout: "30s" });
    let d = null; try { d = r.json(); } catch (e) { continue; }
    const x = (d.mesas || []).find(z => z.id === m[0]); if (!x) continue;
    const min = (Date.now() - t0) / 60000;
    if (verif === null && x.estado === "verificada") { verif = min; retrasoVerif.add(min); }
    if (foto === null && (x.fotos || []).some(f => f.pub)) { foto = min; retrasoFoto.add(min); }
  }
  if (verif === null) testigoSinVerif.add(1);
  if (foto === null) testigoSinFoto.add(1);
  console.log(`TESTIGO mesa=${m[0]} verificada_min=${verif === null ? "más de 8" : verif.toFixed(1)} foto_publica_min=${foto === null ? "más de 8" : foto.toFixed(1)}`);
}
let ultimo = null;
export function monitor() {
  if (!ADMIN) return;
  const r = http.get(`${BASE}/admin/api/estadisticas`, { headers: { authorization: "Bearer " + ADMIN }, tags: { escenario: "monitor" }, timeout: "30s" });
  let s = null; try { s = r.json(); } catch (e) {}
  if (r.status !== 200 || !s) { console.warn(`MONITOR sin datos (${r.status})`); return; }
  gLecturas.add(s.lecturas_ia || 0); gPorLeer.add(s.lecturas_pendientes || 0); gNoLeidas.add(s.fotos_no_leidas || 0); gRecalc.add(s.pendientes_recalculo || 0);
  const est = Object.fromEntries((s.estados || []).map(e => [e.estado, e.n]));
  // Lecturas por minuto: diferencia con la muestra anterior (el monitor lo hace siempre el mismo usuario virtual)
  const ahora = Date.now(); let ritmo = "";
  if (ultimo && ahora > ultimo.t) { const pm = (s.lecturas_ia - ultimo.n) / ((ahora - ultimo.t) / 60000); if (pm >= 0) { iaPorMinuto.add(pm); ritmo = ` ia_por_minuto=${pm.toFixed(0)}`; } }
  ultimo = { t: ahora, n: s.lecturas_ia || 0 }; fotosPorLeer.add(s.lecturas_pendientes || 0);
  console.log(`MONITOR envios=${s.envios} mesas=${s.mesas} verificadas=${est.verificada || 0} conflicto=${est.conflicto || 0} lecturas_ia=${s.lecturas_ia} fotos_por_leer=${s.lecturas_pendientes} fotos_no_leidas=${s.fotos_no_leidas || 0} en_espera=${s.fotos_en_espera || 0} por_recalcular=${s.pendientes_recalculo}${ritmo}`);
}

// ---------------------------------------------------------------- resumen en castellano
export function handleSummary(data) {
  const m = data.metrics, v = (k, s = "count") => m[k] && m[k].values ? m[k].values[s] : undefined;
  const ms = (k, s) => v(k, s) === undefined ? "—" : `${Math.round(v(k, s))} ms`;
  const mn = (k, s) => v(k, s) === undefined ? "—" : `${v(k, s).toFixed(1)} min`;
  const pct = (k) => v(k, "rate") === undefined ? "—" : `${(v(k, "rate") * 100).toFixed(2)} %`;
  const n = (k) => v(k) || 0;
  const umbral = (k) => { const th = m[k] && m[k].thresholds; if (!th) return ""; return Object.values(th).every(x => x.ok) ? "  ✔" : "  ✘ NO CUMPLE"; };
  const txt = [
    "RESUMEN DE LA PRUEBA DE CARGA · Recuento Ciudadano (versión de pruebas)",
    `Pico de envíos configurado: ${PICO} por segundo · ${new Date().toISOString()}`,
    "",
    "ENVÍOS",
    `  Aceptados: ${pct("envio_aceptado")}${umbral("envio_aceptado")}`,
    `  Tiempo de envío: mediana ${ms("tiempo_envio_ms", "med")} · 95 % por debajo de ${ms("tiempo_envio_ms", "p(95)")} · máximo ${ms("tiempo_envio_ms", "max")}${umbral("tiempo_envio_ms")}`,
    `  Errores por memoria o límites del Worker: ${n("errores_memoria_o_limites")}${umbral("errores_memoria_o_limites")}`,
    `  Otros errores del servidor (5xx): ${n("errores_servidor_5xx")} · errores de red: ${n("errores_red")} · rechazos por límite (429): ${n("rechazos_por_limite_429")}`,
    "",
    "LECTURA CON IA (en segundo plano)",
    `  Fotos leídas por minuto: máximo ${v("ia_lecturas_por_minuto", "max") === undefined ? "—" : Math.round(v("ia_lecturas_por_minuto", "max"))} (minuto a minuto, en registro.txt: «ia_por_minuto»)`,
    `  Fotos esperando lectura: máximo ${v("panel_fotos_por_leer_evolucion", "max") ?? "—"}`,
    "",
    "LO QUE VE LA GENTE",
    `  Páginas y mapas: mediana ${ms("tiempo_visita_ms", "med")} · 95 % por debajo de ${ms("tiempo_visita_ms", "p(95)")}${umbral("tiempo_visita_ms")}`,
    `  Testigo, de enviar a verse verificada en el mapa: mediana ${mn("testigo_minutos_hasta_verificada", "med")} · máximo ${mn("testigo_minutos_hasta_verificada", "max")}${umbral("testigo_minutos_hasta_verificada")}`,
    `  Testigo, de enviar a publicarse la foto: mediana ${mn("testigo_minutos_hasta_foto_publica", "med")} · máximo ${mn("testigo_minutos_hasta_foto_publica", "max")}`,
    `  Testigos sin verificar a los 8 min: ${n("testigo_no_verificada_en_8_min")} · sin foto pública a los 8 min: ${n("testigo_foto_no_publica_en_8_min")}`,
    "",
    "PANEL AL TERMINAR",
    `  Lecturas IA hechas: ${v("panel_lecturas_ia", "value") ?? "—"} · fotos por leer: ${v("panel_fotos_por_leer", "value") ?? "—"} · fotos que la IA no ha podido leer: ${v("panel_fotos_no_leidas", "value") ?? "—"} · mesas por recalcular: ${v("panel_mesas_por_recalcular", "value") ?? "—"}`,
    "",
    "La evolución minuto a minuto (MONITOR y TESTIGO) y los errores están en registro.txt.",
  ].join("\n");
  return { "resumen.txt": txt + "\n", "resumen.json": JSON.stringify(data, null, 1), stdout: "\n" + txt + "\n" };
}
