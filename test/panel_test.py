# Recorre el panel de validación en el navegador (después de test/api_test.py, que deja datos en el servidor local):
# entra con la contraseña, prueba cada cola, abre una mesa, la reabre y comprueba que los botones responden.
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8787"
ADMIN = "token-de-pruebas-1234567890-abcdefghijk"
fallos = []
def check(nombre, cond, extra=""):
    print(("OK   " if cond else "FALLO"), nombre, extra)
    if not cond: fallos.append(nombre)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1100, "height": 900}); errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("dialog", lambda d: d.accept())   # confirma «¿Volver a dejar pendientes…?»
    pg.goto(BASE + "/admin/"); pg.fill("#tok", ADMIN); pg.click("#btnLogin")
    pg.wait_for_selector("#app", state="visible"); pg.wait_for_timeout(800)
    check("entra con la contraseña y carga la cola", "envíos" in pg.inner_text("#stats"))
    for valor in ["fotos", "espera", "nuevas", "pendiente", "verificada,validada", "acciones", "conflicto,revision"]:
        pg.select_option("#fEstado", valor); pg.wait_for_timeout(700)
        check(f"la cola «{valor}» se carga sola al elegirla", pg.inner_text("#cola").strip() != "")
    pg.select_option("#fEstado", "acciones"); pg.wait_for_timeout(700)
    check("el registro muestra decisiones", pg.locator("#cola table tr").count() > 1)
    pg.screenshot(path="/tmp/panel_acciones.png", full_page=False)
    mesa = pg.locator("#cola a[data-abrir]").first.get_attribute("data-abrir")
    pg.locator("#cola a[data-abrir]").first.click(); pg.wait_for_timeout(1000)
    check("pulsar una mesa del registro la abre con su historial", mesa in pg.inner_text("#cola") and "Historial de decisiones" in pg.inner_text("#cola"), mesa)
    pg.screenshot(path="/tmp/panel_mesa.png", full_page=True)
    pg.click("button[data-reabrir]"); pg.wait_for_timeout(1500)
    check("«Volver a revisar esta mesa» funciona y sigue en la misma mesa", "Mesa reabierta" in pg.inner_text("#cola") and mesa in pg.inner_text("#cola"))
    pg.fill("#fMesa", "12-002-01-001-U"); pg.click("#btnMesa"); pg.wait_for_timeout(1000)
    check("el botón «Abrir mesa» funciona", "12-002-01-001-U" in pg.inner_text("#cola"))
    pg.fill("#fMesa", "99-999-99-999-Z"); pg.press("#fMesa", "Enter"); pg.wait_for_timeout(800)
    check("con Enter también abre, y avisa si la mesa no existe", "No existe la mesa" in pg.inner_text("#cola"))
    pg.click("#btnRecalc"); pg.wait_for_timeout(1000)
    check("el botón «Recalcular ahora» funciona", not pg.is_disabled("#btnRecalc"))
    # Corregir cifras: una mesa con una sola foto en la que se copiaron mal dos candidaturas
    import json, sys; sys.path.insert(0, "test"); import api_test as at
    mc = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][210]
    s, r = at.post_envio(at.cifras_ain(PP=29, PSOE=21), variante=970, ip="10.97.0.1", mesa=mc); at.cron()
    pg.fill("#fMesa", mc); pg.click("#btnMesa"); pg.wait_for_timeout(1000)
    pg.locator("button[data-corregir]").first.click(); pg.wait_for_selector("#crTabla"); pg.wait_for_timeout(600)
    check("«Corregir cifras» abre la foto y las casillas", pg.locator("#crTabla input[data-k]").count() == 4 + len(at.cands) and pg.is_disabled("#crGuardar"))
    pg.fill(f'#crTabla input[data-k="{at.cands["PP"]}"]', "19")
    check("si solo se cambia una casilla, no cuadra y no deja guardar", pg.is_disabled("#crGuardar") and "✗" in pg.inner_text("#crCuadra"))
    pg.fill(f'#crTabla input[data-k="{at.cands["PSOE"]}"]', "31")
    check("con las dos casillas corregidas cuadra y deja guardar", not pg.is_disabled("#crGuardar") and "PP 29 → 19" in pg.inner_text("#crCambios"))
    pg.fill("#crNota", "Revisado con la foto"); pg.wait_for_timeout(300)
    pg.screenshot(path="/tmp/panel_corregir.png")
    pg.click("#crGuardar"); pg.wait_for_timeout(2500)
    txt = pg.inner_text("#cola")
    check("tras guardar, la mesa queda validada y el historial lo anota", "validada" in txt and "Cifras corregidas a mano" in txt and "PP 29 → 19" in txt, txt[:300])
    pg.screenshot(path="/tmp/panel_corregida.png", full_page=True)
    pg.select_option("#fEstado", "invalidadas"); pg.wait_for_timeout(1000)
    check("cola de invalidadas con desplegable de motivos", pg.is_visible("#fMotivo") and pg.locator("#fMotivo option").count() > 1 and pg.locator("#cola button[data-d=pendiente]").count() > 0)
    pg.select_option("#fMotivo", index=1); pg.wait_for_timeout(1000)
    check("al filtrar por motivo solo salen las de ese motivo", pg.locator("#cola .pill.p-invalida").count() > 0)
    pg.screenshot(path="/tmp/panel_invalidadas.png")
    pg.select_option("#fEstado", "sin_publicar"); pg.wait_for_timeout(1000)
    check("cola de cifras validadas con foto sin publicar se carga", pg.inner_text("#cola").strip() != "" and not pg.is_visible("#fMotivo"))
    pg.screenshot(path="/tmp/panel_sin_publicar.png")
    check("el motivo «Es un acta del Senado» está en el desplegable", pg.evaluate("() => MOTIVOS.includes('Es un acta del Senado')"))
    # Muestra de fotos: el navegador arma un ZIP que se tiene que poder abrir, con las fotos y el índice
    import zipfile, csv, io
    with pg.expect_download(timeout=120000) as dl: pg.click("#btnMuestra")
    ruta = dl.value.path(); z = zipfile.ZipFile(ruta); nombres = z.namelist()
    malas = z.testzip(); filas = list(csv.reader(io.StringIO(z.read("indice.csv").decode("utf-8-sig")), delimiter=";"))
    fotos = [n for n in nombres if n.endswith(".jpg")]
    check("muestra de fotos: el ZIP se abre sin errores", malas is None and len(fotos) > 0, (len(fotos), malas))
    check("muestra de fotos: las fotos son JPEG válidos", all(z.read(n)[:2] == b"\xff\xd8" for n in fotos))
    check("muestra de fotos: el índice tiene una fila por foto", len(filas) == len(fotos) + 1 and filas[0][0] == "archivo", len(filas))
    check("muestra de fotos: hay retiradas con su motivo en el nombre", any(n.startswith("retirada_") for n in fotos), fotos[:3])
    check("sin errores de JavaScript", not errs, errs)
    b.close()
print("\nRESULTADO:", "todo correcto" if not fallos else "HAY FALLOS: " + ", ".join(fallos))
