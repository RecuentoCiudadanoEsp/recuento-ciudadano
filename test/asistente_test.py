# Prueba del asistente de cámara en un móvil simulado: se fabrica un vídeo que hace de cámara (primero el acta
# demasiado cerca y cortada, después entera, algo girada y sobre un fondo) y se comprueba que el asistente pide
# alejarse, reconoce el acta, hace la foto sola, la endereza y tapa la columna de nombres y firmas. Después comprueba
# que una foto elegida de la galería (del revés) también se endereza y que una imagen que no es un acta no se toca.
# Necesita el servidor local arrancado con el asistente encendido:  sh test/servidor_local.sh --var ASISTENTE:1
# y ffmpeg instalado. Usa la misma foto que las demás pruebas (test/acta.jpg o la variable ACTA).
import os, subprocess, tempfile, time
from PIL import Image, ImageDraw, ImageOps
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8787"
ACTA = os.environ.get("ACTA", "test/acta.jpg")
fallos = []
def check(nombre, cond, extra=""):
    print(("OK   " if cond else "FALLO"), nombre, extra)
    if not cond: fallos.append(nombre)

# ---- vídeo de la cámara simulada (1920x1080, como da muchas veces la cámara del móvil)
tmp = tempfile.mkdtemp()
acta = ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB")
acta = acta.resize((640, int(640 * acta.height / acta.width))).rotate(3, expand=True, fillcolor=(70, 60, 55))
escena = Image.new("RGB", (1920, 1080), (70, 60, 55)); d = ImageDraw.Draw(escena)
for i in range(-1080, 1920, 40): d.line([(i, 0), (i + 400, 1080)], fill=(82, 72, 64), width=6)
escena.paste(acta.resize((int(acta.width * 1000 / acta.height), 1000)), (960 - int(acta.width * 500 / acta.height), 40))
cerca = escena.crop((560, 200, 1360, 650)).resize((1920, 1080))
for i in range(50): (cerca if i < 20 else escena).save(f"{tmp}/{i:03d}.png")
video = f"{tmp}/camara.y4m"
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", "10", "-i", f"{tmp}/%03d.png", "-pix_fmt", "yuv420p", video], check=True)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox", "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream", f"--use-file-for-fake-video-capture={video}"])
    ctx = b.new_context(viewport={"width": 412, "height": 860}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=["camera"])
    pg = ctx.new_page(); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(BASE + "/#enviar"); pg.wait_for_timeout(2000)
    check("con el asistente encendido se ve su botón", pg.is_visible("#btnAsistente"))
    check("y la cámara normal queda como segunda opción", pg.inner_text("#lblFoto").strip() == "Usar la cámara normal", pg.inner_text("#lblFoto"))
    pg.click("#btnAsistente"); t0 = time.time()
    pg.wait_for_timeout(1200)
    msg = pg.inner_text(".asis-txt")
    check("con el acta cortada pide alejarse o no la reconoce", "Aleja" in msg or "No se reconoce" in msg or "Apunta" in msg, msg)
    pg.screenshot(path="/tmp/asistente_cerca.png")
    # cuando el acta ya se ve entera: la silueta se dibuja encima (amarilla mientras se comprueba, verde si encaja)
    pg.wait_for_function("() => /Encaja|Comprobando/.test(document.querySelector('.asis-txt').textContent)", timeout=15000)
    pg.screenshot(path="/tmp/asistente_silueta.png")
    pg.wait_for_function("() => /Encaja/.test(document.querySelector('.asis-txt').textContent)", timeout=15000)
    pg.screenshot(path="/tmp/asistente_encaja.png")
    pg.wait_for_selector("#editorBox:not(.hide)", timeout=30000)
    check("reconoce el acta y hace la foto sola", True, f"{time.time() - t0:.1f} s")
    tam = pg.evaluate("() => [IMG.width, IMG.height]")
    check("la foto sale enderezada con la forma de un A4", tam[0] == 1600 and abs(tam[1] / tam[0] - 1.414) < 0.01, tam)
    check("se marca como hecha con el asistente", pg.evaluate("() => FOTO_ORIGEN") == "asistente")
    zonas = pg.evaluate("() => AUTO()")
    # la columna se ajusta a donde está la rejilla en la foto: empieza a la altura de la tabla y llega hasta su borde
    check("tapa la columna de nombres y firmas (ajustada a la rejilla) y el pie", len(zonas) >= 2
          and any(z["fx"] == 0 and 0.22 < z["fy"] < 0.36 and 0.2 < z["fw"] < 0.37 and z["fy"] + z["fh"] > 0.97 for z in zonas)
          and any(z["fy"] > 0.9 and z["fw"] == 1 for z in zonas), zonas)
    # el centro de la columna tapada sale oscuro en la foto que se enviaría
    gris = pg.evaluate("() => { const c = lienzo(400), d = c.getContext('2d').getImageData(Math.round(c.width * 0.12), Math.round(c.height * 0.6), 1, 1).data; return d[0] + d[1] + d[2]; }")
    check("en la foto que se envía la columna sale tapada", gris < 200, gris)
    pg.locator("#editorBox").scroll_into_view_if_needed(); pg.screenshot(path="/tmp/asistente_foto.png")
    # ---- Foto elegida de la galería (del revés y sobre la mesa): también se endereza y se tapa solo la columna
    galeria = f"{tmp}/galeria.jpg"; escena.rotate(180).save(galeria, quality=90)
    pg.goto(BASE + "/?galeria#enviar"); pg.wait_for_timeout(1500)   # (otra dirección, para que la página se recargue)
    entrada = "#fotoGaleria" if pg.is_visible("#lblGaleria") else "#foto"
    pg.set_input_files(entrada, galeria); pg.wait_for_selector("#editorBox:not(.hide)", timeout=30000)
    pg.wait_for_function("() => document.getElementById('enderezando').classList.contains('hide')", timeout=30000)
    tam = pg.evaluate("() => [IMG.width, IMG.height]")
    check("foto de la galería: se endereza (y se le da la vuelta) con la forma de un A4", pg.evaluate("() => ENDEREZADA") and tam[0] == 1600, tam)
    zonas = pg.evaluate("() => AUTO()")
    check("foto de la galería: tapa la columna ajustada a la rejilla y el pie", any(z["fx"] == 0 and 0.22 < z["fy"] < 0.41 and 0.2 < z["fw"] < 0.37 and z["fy"] + z["fh"] > 0.97 for z in zonas)
          and any(z["fy"] > 0.9 and z["fw"] == 1 for z in zonas), zonas)
    gris = pg.evaluate("() => { const c = lienzo(400), x = c.getContext('2d'), p = (fx, fy) => { const d = x.getImageData(Math.round(c.width * fx), Math.round(c.height * fy), 1, 1).data; return d[0] + d[1] + d[2]; }; return [p(0.12, 0.6), p(0.75, 0.6)]; }")
    check("foto de la galería: la columna de firmas sale tapada y las cifras no", gris[0] < 200 and gris[1] > 400, gris)
    pg.locator("#editorBox").scroll_into_view_if_needed(); pg.screenshot(path="/tmp/galeria_foto.png")
    # una imagen que no es un acta se queda tal cual, con la zona fija de siempre
    otra = f"{tmp}/otra.jpg"; Image.new("RGB", (1200, 1600), (200, 180, 150)).save(otra)
    pg.goto(BASE + "/?otra#enviar"); pg.wait_for_timeout(1500)
    pg.set_input_files(entrada, otra); pg.wait_for_selector("#editorBox:not(.hide)", timeout=30000)
    pg.wait_for_function("() => document.getElementById('enderezando').classList.contains('hide')", timeout=30000)
    check("una imagen que no es un acta no se toca y lleva la zona fija", not pg.evaluate("() => ENDEREZADA") and pg.evaluate("() => [IMG.width, IMG.height]") == [1200, 1600]
          and pg.evaluate("() => JSON.stringify(zonasFoto()) === JSON.stringify(CFG.zonas_difuminado)"))
    check("sin errores de JavaScript", not errs, errs)
    b.close()
print("\nRESULTADO:", "todo correcto" if not fallos else "HAY FALLOS: " + ", ".join(fallos))
