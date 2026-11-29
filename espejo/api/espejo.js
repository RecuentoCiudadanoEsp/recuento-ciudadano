// Espejo: segunda entrada a la web, alojada fuera de Cloudflare.
//
// Por qué existe: durante los partidos de fútbol, algunos operadores españoles bloquean por orden judicial
// direcciones de Cloudflare compartidas con miles de webs, y la web principal deja de cargar para parte de la gente.
// Este pequeño programa corre en Vercel (otras direcciones, que ese bloqueo no afecta): recibe cada petición
// y la reenvía tal cual a la web de verdad, que sigue siendo la única que guarda y publica los datos.
//
// Además añade la IP real de quien visita (cabecera «x-ip-real») y una clave secreta («x-espejo-clave»),
// para que los límites antiabuso sigan funcionando por persona y no traten a todo el espejo como una sola.
//
// Variables que hay que configurar en Vercel (Settings → Environment Variables):
//   DESTINO       dirección de la web de verdad, por ejemplo https://recuento-ciudadano.xxxx.workers.dev
//   ESPEJO_CLAVE  la misma clave secreta que el secreto ESPEJO_CLAVE de la web (mínimo 20 caracteres)

export const config = { runtime: "edge" };

export default async function espejo(peticion) {
  const destino = process.env.DESTINO;
  const clave = process.env.ESPEJO_CLAVE;
  if (!destino || !clave) return new Response("Espejo sin configurar", { status: 500 });

  // Ruta original pedida. Vercel la pasa en «__ruta» al redirigir todo a esta función (ver vercel.json).
  const url = new URL(peticion.url);
  let ruta = url.pathname;
  if (url.searchParams.has("__ruta")) { ruta = "/" + url.searchParams.get("__ruta"); url.searchParams.delete("__ruta"); }
  const consulta = url.searchParams.toString();
  const direccion = destino.replace(/\/+$/, "") + ruta + (consulta ? "?" + consulta : "");

  // Cabeceras que se reenvían: las del navegador, menos las que no deben pasar o que añade el espejo
  const cabeceras = new Headers(peticion.headers);
  for (const c of ["host", "cf-connecting-ip", "x-ip-real", "x-espejo-clave", "x-forwarded-host", "x-forwarded-proto", "connection"]) cabeceras.delete(c);
  for (const c of [...cabeceras.keys()]) if (c.startsWith("x-vercel")) cabeceras.delete(c);
  // IP real de quien visita: Vercel la pone siempre en x-real-ip (y no deja que el navegador la falsee)
  const ip = (peticion.headers.get("x-real-ip") || peticion.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  if (ip) cabeceras.set("x-ip-real", ip);
  cabeceras.set("x-espejo-clave", clave);
  cabeceras.set("accept-encoding", "identity"); // sin comprimir entre la web y el espejo, para no liar las cabeceras

  const conCuerpo = !["GET", "HEAD"].includes(peticion.method);
  const respuesta = await fetch(direccion, {
    method: peticion.method,
    headers: cabeceras,
    body: conCuerpo ? peticion.body : undefined,
    duplex: conCuerpo ? "half" : undefined,
    redirect: "manual",
  });

  // Se devuelve la respuesta tal cual. Si la web redirige a su propia dirección, se cambia por la del espejo.
  const salida = new Headers(respuesta.headers);
  salida.delete("content-encoding"); salida.delete("content-length");
  const destinoLoc = salida.get("location");
  if (destinoLoc && destinoLoc.startsWith(destino)) salida.set("location", destinoLoc.slice(destino.replace(/\/+$/, "").length) || "/");

  // Caché en Vercel: lo que es igual para todo el mundo (la web, el mapa, los datos públicos y las fotos publicadas)
  // se guarda unos minutos en Vercel, para que miles de visitas no pasen cada una por esta función. Así se gasta
  // mucho menos del cupo gratuito de Vercel. Nunca se guarda nada del panel, ni envíos, ni respuestas privadas.
  const cc = salida.get("cache-control") || "";
  const publica = ["GET", "HEAD"].includes(peticion.method) && respuesta.status === 200 && !ruta.startsWith("/admin")
    && !peticion.headers.get("authorization") && !/private|no-store/.test(cc);
  if (publica) {
    // Datos de /api/: el mismo tiempo que indica la web (máximo 5 min). Archivos de la web: 5 min.
    const segundos = Math.min(ruta.startsWith("/api/") ? Number((cc.match(/max-age=(\d+)/) || [])[1] || 0) : 300, 300);
    if (segundos > 0) salida.set("vercel-cdn-cache-control", `max-age=${segundos}`);
  }
  return new Response(respuesta.body, { status: respuesta.status, headers: salida });
}
