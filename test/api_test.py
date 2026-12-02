# Prueba de extremo a extremo contra el Worker local (wrangler dev en :8787, MODO_PRUEBAS=1)
import hashlib, io, json, sys, time, urllib.request, uuid
from PIL import Image, ImageOps, ImageDraw
ZONA = (0, 0.27, 0.29, 0.7)   # misma zona que ZONAS_DIFUMINADO: la web la tapa siempre antes de subir

BASE = "http://127.0.0.1:8787"
ADMIN = "token-de-pruebas-1234567890-abcdefghijk"
ACTA = __import__("os").environ.get("ACTA", "test/acta.jpg")   # foto de un acta real; no se incluye (muestra nombres y firmas)

def tapar(img, zonas=None):
    im = img.copy(); W, H = im.size
    for x, y, w, h in (zonas or [ZONA]):
        ImageDraw.Draw(im).rectangle([int(x * W), int(y * H), int((x + w) * W), int((y + h) * H)], fill=(43, 43, 43))
    return im

def jpeg(img, ancho, q, lectura=None):
    im = img.copy(); im.thumbnail((ancho, ancho * 2)); b = io.BytesIO(); im.save(b, "JPEG", quality=q); d = b.getvalue()
    if lectura is not None:   # lectura automática simulada (solo con IA_SIMULADA): JSON en un comentario JPEG
        t = json.dumps(lectura).encode(); d = d[:2] + b"\xff\xfe" + (len(t) + 2).to_bytes(2, "big") + t + d[2:]
    return d

def lectura_de(cifras, **extra):
    l = {"es_acta": True, "inapropiada": False, "electores": cifras["electores"], "votantes": cifras["votantes"], "nulos": cifras["nulos"], "blanco": cifras["blanco"],
         "votos": [cifras["cand"][c] for c in cands.values()]}
    l.update(extra); return l

UNID = "cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve".split()
DECE = {3: "treinta", 4: "cuarenta", 5: "cincuenta", 6: "sesenta", 7: "setenta", 8: "ochenta", 9: "noventa"}
CENT = {1: "ciento", 2: "doscientos", 3: "trescientos", 4: "cuatrocientos", 5: "quinientos", 6: "seiscientos", 7: "setecientos", 8: "ochocientos", 9: "novecientos"}
def en_letra(n):
    # cifra escrita con palabras, como en la columna «En letra» del acta (hasta 999)
    if n == 100: return "cien"
    c, r = divmod(n, 100); t = [CENT[c]] if c else []
    if r or not c: t.append(UNID[r] if r < 30 else DECE[r // 10] + (" y " + UNID[r % 10] if r % 10 else ""))
    return " ".join(t)

def lectura_pares(cifras, dudosos=()):
    # como la devolvería el modelo: [cifra en número, cifra en letra copiada tal cual]; en "dudosos" la letra no coincide
    par = lambda k, v: [v, en_letra(v + 1 if k in dudosos else v)]
    return {"es_acta": True, "inapropiada": False, **{k: par(k, cifras[k]) for k in ("electores", "votantes", "nulos", "blanco")},
            "votos": [par(cod, cifras["cand"][cod]) for cod in cands.values()]}

def multipart(campos):
    bnd = uuid.uuid4().hex; out = io.BytesIO()
    for k, v in campos.items():
        out.write(f"--{bnd}\r\n".encode())
        if isinstance(v, bytes):
            out.write(f'Content-Disposition: form-data; name="{k}"; filename="{k}.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'.encode()); out.write(v)
        else:
            out.write(f'Content-Disposition: form-data; name="{k}"\r\n\r\n{v}'.encode())
        out.write(b"\r\n")
    out.write(f"--{bnd}--\r\n".encode()); return out.getvalue(), bnd

def post_envio(cifras, variante=0, disp=None, ip="1.1.1.1", mesa="12-002-01-001-U", sin_tapar=False, lectura="auto", imagen=None, dhash=None, origen=None, zonas=None, enderezada=False):
    img = ImageOps.exif_transpose(Image.open(imagen or ACTA)).convert("RGB")
    if variante: img = img.rotate(variante * 0.3, expand=False, fillcolor="white")   # foto distinta => huella distinta
    if not sin_tapar: img = tapar(img, zonas)
    if lectura == "auto": lectura = lectura_de(cifras) if cifras.get("cand") and len(cifras["cand"]) == len(cands) else None
    foto = jpeg(img, 1600, 80, lectura); mini = jpeg(img, 480, 65)
    datos = {"mesa_id": mesa, "cifras": cifras, "hash": hashlib.sha256(foto).hexdigest(), "dhash": dhash or f"{variante:016x}",
             "dispositivo": disp or uuid.uuid4().hex, "geo": None, "ts_foto": None}
    if origen: datos["origen"] = origen
    if zonas: datos["zonas"] = zonas
    if enderezada: datos["enderezada"] = True
    body, bnd = multipart({"foto": foto, "mini": mini, "datos": json.dumps(datos)})
    req = urllib.request.Request(BASE + "/api/envio", data=body, method="POST",
                                 headers={"content-type": f"multipart/form-data; boundary={bnd}", "cf-connecting-ip": ip})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())

def get(path, admin=False, method="GET", body=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"authorization": "Bearer " + ADMIN, "content-type": "application/json"} if admin else {})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")

def cron():
    import time
    urllib.request.urlopen(BASE + "/__scheduled?cron=*+*+*+*+*").read(); time.sleep(2.2)

cands = {c["siglas"]: c["codigo"] for c in json.load(open("public/data/candidaturas/12.json"))["candidaturas"]}
def cifras_ain(**cambios):
    # Cifras reales del acta de Aín (23J) repartidas sobre las candidaturas del 29N en Castellón: suman 94 + 1 blanco + 1 nulo = 96
    v = {k: 0 for k in cands}
    v.update({"PSOE": 31, "PP": 19, "VOX": 9, "COMPROMIS-EUPV-PODEM-ERPV": 33, "PACMA": 1, "SALF": 1})
    v.update(cambios)
    return {"electores": 121, "votantes": 96, "nulos": 1, "blanco": 1, "cand": {cands[k]: n for k, n in v.items()}}

def post_nueva(mesa, variante, ip, disp=None):
    import types
    img = tapar(ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB").rotate(variante * 0.3, fillcolor="white"))
    foto = jpeg(img, 1600, 80, lectura_de(cifras_ain())); mini = jpeg(img, 480, 65)
    datos = {"mesa_id": mesa, "mesa_nueva": True, "cifras": cifras_ain(), "hash": hashlib.sha256(foto).hexdigest(), "dhash": f"{variante:016x}", "dispositivo": disp or uuid.uuid4().hex}
    body, bnd = multipart({"foto": foto, "mini": mini, "datos": json.dumps(datos)})
    req = urllib.request.Request(BASE + "/api/envio", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}", "cf-connecting-ip": ip})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read())

if __name__ == "__main__":
    ok = True
    def check(nombre, cond, extra=""):
        global ok; ok &= bool(cond); print(("OK   " if cond else "FALLO"), nombre, extra)

    s, r = post_envio(cifras_ain(), variante=0, ip="10.0.0.1"); check("envío 1 aceptado y cuadra", s == 200 and r["cuadra"], r)
    s, r2 = post_envio(cifras_ain(), variante=0, ip="10.0.0.2"); check("la misma foto otra vez (reintento) se contesta como enviada, sin duplicarla", s == 200 and r2.get("ya_enviada") and r2["mesa_id"] == r["mesa_id"], r2)
    s, r = post_envio(cifras_ain(), variante=1, ip="10.0.0.2"); check("envío 2 (otra persona) aceptado", s == 200, r)
    cron(); s, p = get("/api/public/prov/12.json"); m = next((x for x in p["mesas"] if x["id"] == "12-002-01-001-U"), None)
    check("mesa de Aín verificada con 2 fuentes", m and m["estado"] == "verificada" and m["indep"] == 2, m and (m["estado"], m["indep"]))
    s, r = post_envio(cifras_ain(PP=29, PSOE=21), variante=2, ip="10.0.0.3"); check("versión alterada que cuadra aceptada", s == 200 and r["cuadra"], r)
    cron(); cron(); s, p = get("/api/public/prov/12.json"); m = next(x for x in p["mesas"] if x["id"] == "12-002-01-001-U")
    check("mesa pasa a conflicto", m["estado"] == "conflicto", m["estado"])
    s, r = post_envio(cifras_ain(VOX=19), variante=3, ip="10.0.0.4"); check("acta que no cuadra RECHAZADA", s == 400 and r["error"] == "no_cuadra", r)
    s, r = post_envio({"electores": 121, "votantes": 96, "nulos": 1, "blanco": 1, "cand": {}}, variante=4, ip="10.0.0.5"); check("cifras incompletas rechazadas", s == 400, r)
    s, r = post_envio(cifras_ain(), variante=5, ip="10.0.0.6", mesa="99-999-99-999-Z"); check("mesa inexistente rechazada", s == 400, r)
    s, r = get("/admin/api/estadisticas"); check("panel sin contraseña rechazado", s == 401)
    s, q = get("/admin/api/cola?estado=conflicto,revision", admin=True); check("cola del panel con la mesa en conflicto", s == 200 and any(x["mesa_id"] == "12-002-01-001-U" for x in q["mesas"]))
    alterada = next(e for m_ in q["mesas"] for e in m_["envios"] if e["cifras"]["cand"][cands["PP"]] == 29)
    s, r = get("/admin/api/decision", admin=True, method="POST", body={"hash": alterada["hash"], "decision": "invalida"})
    check("retirar una foto sin motivo se rechaza", s == 400 and r.get("error") == "falta_motivo", r)
    s, r = get("/admin/api/decision", admin=True, method="POST", body={"hash": alterada["hash"], "decision": "invalida", "motivo": "Cifras mal copiadas respecto a la foto"})
    check("invalidar la versión alterada", s == 200)
    cron(); s, p = get("/api/public/prov/12.json"); m = next(x for x in p["mesas"] if x["id"] == "12-002-01-001-U")
    check("mesa vuelve a verificada tras invalidar", m["estado"] == "verificada", m["estado"])
    check("la foto invalidada sigue visible con motivo", any(f["est"] == "invalida" and f["mot"] for f in m["fotos"]))
    s, d = get("/api/public/decisiones.json"); check("decisión en el registro público", s == 200 and len(d["decisiones"]) >= 1)
    s, res = get("/api/public/resumen.json"); n = res["nacional"]
    check("resumen nacional con el total del INE (61.033)", n["mesas"] == 61033 and n["verificada"] >= 1, {k: n[k] for k in ("mesas", "con_envio", "verificada", "conflicto", "revision")})
    check("totales por siglas", res["nacional"]["votos"].get("PSOE") == 31, res["nacional"]["votos"])
    s, r = post_nueva("12-002-01-001-B", 30, "10.3.0.1"); check("mesa que no está en la lista aceptada como nueva", s == 200 and "mesa_nueva" in r["avisos"], r)
    s, r = post_nueva("12-999-01-001-A", 31, "10.3.0.2"); check("municipio inexistente rechazado", s == 400, r)
    s, r = post_nueva("12-002-01-002-A", 32, "10.3.0.3"); check("otra mesa nueva aceptada", s == 200, r); h_conf = r.get("hash")
    s, r = post_nueva("12-002-01-002-A", 33, "10.3.0.4"); check("segunda foto de esa mesa nueva", s == 200, r)
    cron(); s, p = get("/api/public/prov/12.json"); mn = next((x for x in p["mesas"] if x["id"] == "12-002-01-002-A"), None)
    check("mesa nueva no cuenta hasta confirmarla", mn and mn["estado"] == "revision" and mn["nueva"] == 1, mn and (mn["estado"], mn["nueva"]))
    s, q = get("/admin/api/cola?estado=nuevas", admin=True); ids = [x["mesa_id"] for x in q["mesas"]]
    check("cola de mesas nuevas en el panel", "12-002-01-001-B" in ids and "12-002-01-002-A" in ids, ids)
    s, lm = get("/admin/api/mesas_municipio?prov=12&muni=002", admin=True); check("lista de mesas del municipio para reasignar", any(x["id"] == "12-002-01-001-U" for x in lm["mesas"]), lm)
    hb = next(e["hash"] for x in q["mesas"] if x["mesa_id"] == "12-002-01-001-B" for e in x["envios"])
    s, r = get("/admin/api/reasignar", admin=True, method="POST", body={"hash": hb, "mesa_destino": "12-002-01-001-u"}); check("reasignar la foto a la mesa correcta", s == 200, r)
    s, r = get("/admin/api/reasignar", admin=True, method="POST", body={"hash": hb, "mesa_destino": "28-079-01-001-A"}); check("reasignar a otra provincia rechazado", s == 400, r)
    s, q = get("/admin/api/cola?estado=nuevas", admin=True); check("la mesa nueva vacía desaparece tras reasignar", "12-002-01-001-B" not in [x["mesa_id"] for x in q["mesas"]])
    s, r = get("/admin/api/confirmar_mesa", admin=True, method="POST", body={"mesa_id": "12-002-01-002-A"}); check("confirmar mesa nueva", s == 200, r)
    cron(); s, p = get("/api/public/prov/12.json"); mn = next(x for x in p["mesas"] if x["id"] == "12-002-01-002-A")
    check("mesa confirmada se verifica con sus dos fotos", mn["estado"] == "verificada" and mn["nueva"] == 0, (mn["estado"], mn["nueva"]))
    mu = next(x for x in p["mesas"] if x["id"] == "12-002-01-001-U"); check("la foto reasignada cuenta en su mesa", mu["n"] >= 4, mu["n"])
    otras = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][:18]
    # Dos personas distintas detrás de la misma IP móvil (CGNAT) verifican su mesa
    post_envio(cifras_ain(), variante=40, ip="10.5.5.5", mesa=otras[0]); post_envio(cifras_ain(), variante=41, ip="10.5.5.5", mesa=otras[0])
    cron(); s, p = get("/api/public/prov/12.json"); mx = next(x for x in p["mesas"] if x["id"] == otras[0])
    check("misma IP compartida, dos dispositivos: mesa verificada", mx["estado"] == "verificada" and mx["indep"] == 2, (mx["estado"], mx["indep"]))
    # Una sola red muy activa (8 mesas distintas en una hora) no puede verificar mesas sola cambiando de dispositivo
    for k in range(1, 9): post_envio(cifras_ain(), variante=50 + k, ip="10.6.6.6", mesa=otras[k])
    post_envio(cifras_ain(PP=40, PSOE=10), variante=60, ip="10.6.6.6", mesa=otras[9]); post_envio(cifras_ain(PP=40, PSOE=10), variante=61, ip="10.6.6.6", mesa=otras[9])
    cron(); s, p = get("/api/public/prov/12.json"); my = next(x for x in p["mesas"] if x["id"] == otras[9])
    check("red sospechosa: sus dispositivos cuentan como una sola fuente", my["estado"] == "pendiente" and my["indep"] == 1, (my["estado"], my["indep"]))
    disp_fijo = uuid.uuid4().hex
    codes = [post_envio(cifras_ain(), variante=70 + i, ip=f"10.8.0.{i}", disp=disp_fijo, mesa=otras[i % 3])[0] for i in range(12)]
    check("límite por dispositivo (10 en 10 min)", codes.count(429) >= 1, codes[-3:])
    codes = [post_envio(cifras_ain(), variante=90 + i, ip="10.9.9.9")[0] for i in range(25)]
    check("25 envíos desde una misma IP compartida no se bloquean", codes.count(429) == 0, codes[-3:])
    def codigo_foto(h, tipo="foto"):
        try: return urllib.request.urlopen(BASE + f"/api/{tipo}/{h}.jpg").status
        except urllib.error.HTTPError as e: return e.code
    cron(); s, p = get("/api/public/prov/12.json"); m = next(x for x in p["mesas"] if x["id"] == "12-002-01-001-U")
    pubs = [f["h"] for f in m["fotos"] if f["pub"]]
    check("mesa verificada: sus fotos coincidentes son públicas", len(pubs) >= 2, len(pubs))
    check("foto pública servida", codigo_foto(pubs[0]) == 200)
    check("foto invalidada no se sirve", codigo_foto(alterada["hash"]) == 404)
    pend = next(f for x in p["mesas"] if x["estado"] == "pendiente" for f in x["fotos"])
    check("foto de mesa pendiente (1 fuente) no se sirve", not pend["pub"] and codigo_foto(pend["h"], "mini") == 404)
    rq = urllib.request.Request(BASE + f"/admin/api/foto/{pend['h']}.jpg", headers={"authorization": "Bearer " + ADMIN})
    check("el panel sí ve la foto no pública", urllib.request.urlopen(rq).status == 200)
    def denunciar(h, ip):
        rq = urllib.request.Request(BASE + "/api/denuncia", data=json.dumps({"hash": h}).encode(), method="POST", headers={"content-type": "application/json", "cf-connecting-ip": ip})
        try: return urllib.request.urlopen(rq).status
        except urllib.error.HTTPError as e: return e.code
    victima = pubs[0]
    check("primera denuncia de una conexión: aceptada", denunciar(victima, "10.20.0.1") == 200)
    check("repetir la misma foto desde la misma conexión: no da error", denunciar(victima, "10.20.0.1") == 200)
    otras_fotos = [f["h"] for x in p["mesas"] for f in x["fotos"] if f["pub"] and f["h"] != victima]
    check("hay fotos públicas para probar el límite de denuncias", len(otras_fotos) >= 3, len(otras_fotos))
    check("2.ª y 3.ª foto desde la misma conexión: aceptadas", denunciar(otras_fotos[1], "10.20.0.1") == 200 and denunciar(otras_fotos[2], "10.20.0.1") == 200)
    check("4.ª foto desde la misma conexión antes de 10 minutos: rechazada", denunciar(pubs[1], "10.20.0.1") == 429)
    check("otra conexión sí puede denunciar esa otra foto", denunciar(pubs[1], "10.20.0.9") == 200)
    s, q = get("/admin/api/cola?estado=una_denuncia", admin=True)
    hs = [e["hash"] for x in q["mesas"] for e in x["envios"] if e["denuncias"] >= 1]
    check("con una sola denuncia ya aparece en «Fotos con alguna denuncia»", victima in hs and pubs[1] in hs, hs)
    s, p = get("/api/public/prov/12.json"); cron(); s, p = get("/api/public/prov/12.json")
    check("una sola red denunciando (aunque repita) no oculta", next(f for x in p["mesas"] for f in x["fotos"] if f["h"] == victima)["pub"] == 1)
    denunciar(victima, "10.20.0.2"); cron(); s, p = get("/api/public/prov/12.json")
    fv = next(f for x in p["mesas"] for f in x["fotos"] if f["h"] == victima)
    check("dos redes distintas: la foto se oculta", fv["pub"] == 0 and fv["den"] == 1, fv)
    s, q = get("/admin/api/cola?estado=fotos", admin=True); check("aparece en la cola de fotos sospechosas", any(x["mesa_id"] == "12-002-01-001-U" for x in q["mesas"]))
    s, r = get("/admin/api/aprobar_foto", admin=True, method="POST", body={"hash": victima}); cron()
    s, p = get("/api/public/prov/12.json"); fv = next(f for x in p["mesas"] for f in x["fotos"] if f["h"] == victima)
    check("foto aprobada a mano: vuelve a ser pública", fv["pub"] == 1, fv)
    denunciar(victima, "10.20.0.3"); cron(); s, p = get("/api/public/prov/12.json"); fv = next(f for x in p["mesas"] for f in x["fotos"] if f["h"] == victima)
    check("una foto aprobada ya no se oculta por denuncias", fv["pub"] == 1, fv)

    # ---- Comprobaciones de la imagen
    m2 = otras[10]
    s, r = post_envio(cifras_ain(), variante=300, ip="10.30.0.1", mesa=m2, sin_tapar=True)
    check("foto con los nombres sin tapar: se acepta pero en cuarentena", s == 200 and "nombres_sin_tapar" in r["avisos"] and r["foto_en_revision"], r)
    s, r = post_envio(cifras_ain(), variante=301, ip="10.30.0.2", mesa=m2); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m2)
    check("la foto sin tapar no cuenta (mesa con 1 fuente) ni se publica", mm["estado"] == "pendiente" and mm["indep"] == 1 and sum(f["pub"] for f in mm["fotos"]) == 0, (mm["estado"], [(f["pub"], f["f"]) for f in mm["fotos"]]))
    noacta = "/tmp/no_acta_test.jpg"; Image.new("RGB", (1200, 1600), (220, 40, 120)).save(noacta)
    s, r = post_envio(cifras_ain(), variante=0, ip="10.30.0.3", mesa=m2, imagen=noacta); cron()
    check("imagen que no es un acta: detectada sin IA", s == 200 and "no_parece_acta" in r["avisos"], r)
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m2)
    check("…y no se publica aunque la mesa esté verificada", not any(f["pub"] and "no_parece_acta" in f["f"] for f in mm["fotos"]))
    s, q = get("/admin/api/cola?estado=fotos", admin=True); check("las dos aparecen en Fotos sospechosas", sum(1 for x in q["mesas"] if x["mesa_id"] == m2) == 1 and sum(1 for x in q["mesas"] for e in x["envios"] if e["mesa_id"] == m2 and (set(e["flags"]) & {"no_parece_acta", "nombres_sin_tapar"})) == 2)
    h_sin = next(e["hash"] for x in q["mesas"] if x["mesa_id"] == m2 for e in x["envios"] if "nombres_sin_tapar" in e["flags"])
    img2 = tapar(ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB")); f2 = jpeg(img2, 1600, 80); m2b = jpeg(img2, 480, 65)
    body, bnd = multipart({"hash": h_sin, "foto": f2, "mini": m2b})
    rq = urllib.request.Request(BASE + "/admin/api/retapar", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}", "authorization": "Bearer " + ADMIN})
    r = json.loads(urllib.request.urlopen(rq).read()); cron()
    s, p = get("/api/public/prov/12.json"); fr = next(f for x in p["mesas"] for f in x["fotos"] if f["h"] == h_sin)
    servida = urllib.request.urlopen(BASE + f"/api/foto/{h_sin}.jpg").read()
    check("tapar nombres a mano: se sustituye la foto, se publica y queda en el registro", r["ok"] and fr["pub"] == 1 and hashlib.sha256(servida).hexdigest() == r["huella"] and "nombres_sin_tapar" not in fr["f"], fr["f"])
    s, q = get("/admin/api/mesa?id=" + m2, admin=True); hs_pub = next(e["hash"] for e in q["mesas"][0]["envios"] if e["publica"] and e["hash"] != h_sin)
    body, bnd = multipart({"hash": hs_pub, "foto": f2, "mini": m2b})
    rq = urllib.request.Request(BASE + "/admin/api/retapar", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}", "authorization": "Bearer " + ADMIN})
    r = json.loads(urllib.request.urlopen(rq).read()); cron(); s, d = get("/api/public/decisiones.json")
    check("también se puede tapar una foto ya publicada (queda en el registro)", r["ok"] and any(x["hash"] == hs_pub and x["decision"] == "foto_retapada" for x in d["decisiones"]))

    # ---- Lectura automática (simulada en local)
    m3 = otras[11]
    s, r = post_envio(cifras_ain(), variante=310, ip="10.31.0.1", mesa=m3, lectura=lectura_de(cifras_ain(), es_acta=False, inapropiada=True))
    h_ia = r["hash"]; s, r = post_envio(cifras_ain(), variante=311, ip="10.31.0.2", mesa=m3); cron(); cron()   # el mapa no espera a la lectura: se ve en el minuto siguiente
    s, q = get("/admin/api/mesa?id=" + m3, admin=True); fl = next(e for e in q["mesas"][0]["envios"] if e["hash"] == h_ia)["flags"]
    check("la IA marca imagen inapropiada / no acta: cuarentena", "ia_inapropiada" in fl and "ia_no_acta" in fl, fl)
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m3)
    check("…con solo otra persona más, la mesa NO se verifica", mm["estado"] == "pendiente", mm["estado"])
    # formulario: /api/leer devuelve la lectura de la foto
    img = tapar(ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB").rotate(99, fillcolor="white"))
    leida = lectura_de(cifras_ain(PP=18)); foto = jpeg(img, 1600, 80, leida)
    body, bnd = multipart({"foto": foto, "prov": "12"})
    rq = urllib.request.Request(BASE + "/api/leer", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}"})
    d = json.loads(urllib.request.urlopen(rq).read())
    check("lectura para el formulario: devuelve las cifras de la foto", d["lectura"]["cand"][cands["PP"]] == 18 and d["lectura"]["votantes"] == 96, d["lectura"])
    foto = jpeg(img.rotate(1), 1600, 80, lectura_pares(cifras_ain(), dudosos=(cands["PP"],)))
    body, bnd = multipart({"foto": foto, "prov": "12"})
    d = json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/api/leer", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}"})).read())
    fb = d["lectura"]["fiab"]
    check("fiabilidad: alta si letra y número coinciden, baja si no", fb["votantes"] == "alta" and fb[cands["PSOE"]] == "alta" and fb[cands["PP"]] == "baja" and d["lectura"]["cand"][cands["PP"]] == 19, fb)
    # Si el modelo da la letra como cifra (pudo inventarla copiando el número) o la deja vacía, la fiabilidad es media
    def leer_foto(lectura, giro):
        foto = jpeg(img.rotate(giro), 1600, 80, lectura); body, bnd = multipart({"foto": foto, "prov": "12"})
        return json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/api/leer", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}"})).read())["lectura"]
    c = cifras_ain(); l = lectura_pares(c); l["votantes"] = [c["votantes"], c["votantes"]]; l["nulos"] = [c["nulos"], None]
    d = leer_foto(l, 2)
    check("fiabilidad: media si la letra llega como cifra o vacía", d["fiab"]["votantes"] == "media" and d["fiab"]["nulos"] == "media" and d["fiab"]["blanco"] == "alta", d["fiab"])

    # ---- Conflicto con lectura que delata la versión mala y resolución por mesa
    m4 = otras[12] if len(otras) > 12 else otras[2]
    buena, mala = cifras_ain(), cifras_ain(PP=29, PSOE=21)
    post_envio(buena, variante=320, ip="10.32.0.1", mesa=m4); post_envio(buena, variante=321, ip="10.32.0.2", mesa=m4)
    post_envio(mala, variante=322, ip="10.32.0.3", mesa=m4, lectura=lectura_de(buena)); cron()
    s, q = get("/admin/api/mesa?id=" + m4, admin=True); es = q["mesas"][0]["envios"]
    e_mala = next(e for e in es if e["cifras"]["cand"][cands["PP"]] == 29)
    check("el panel recibe la lectura de la foto de la versión mala", e_mala["ia"]["cand"][cands["PP"]] == 19, e_mala["ia"])
    s, r = get("/admin/api/resolver_mesa", admin=True, method="POST", body={"mesa_id": m4, "firma": next(e for e in es if e["cifras"]["cand"][cands["PP"]] == 19)["firma"]}); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m4)
    check("«Esta es la buena» resuelve la mesa de un clic", s == 200 and mm["estado"] == "validada" and mm["cifras"]["cand"][cands["PP"]] == 19 and sum(1 for f in mm["fotos"] if f["est"] == "invalida") == 1, (mm["estado"], r))
    # ---- Ahorro: con 3 fotos leídas iguales, las siguientes iguales esperan; las distintas se leen
    m5 = otras[13]
    for k in range(5): post_envio(cifras_ain(), variante=400 + k, ip=f"10.50.0.{k}", mesa=m5)
    post_envio(cifras_ain(PP=29, PSOE=21), variante=410, ip="10.50.0.9", mesa=m5); cron()
    s, q = get("/admin/api/mesa?id=" + m5, admin=True); es = q["mesas"][0]["envios"]
    iguales = [e["ia_estado"] for e in es if e["cifras"]["cand"][cands["PP"]] == 19]; distinta = next(e["ia_estado"] for e in es if e["cifras"]["cand"][cands["PP"]] == 29)
    check("3 fotos iguales leídas, 2 más en espera; la distinta se lee", sorted(iguales) == ["en_espera", "en_espera", "hecha", "hecha", "hecha"] and distinta == "hecha", (iguales, distinta))
    s, r = get("/admin/api/leer_en_espera", admin=True, method="POST", body={"mesa_id": m5}); cron()
    s, q = get("/admin/api/mesa?id=" + m5, admin=True)
    check("el panel puede forzar su lectura", r["fotos"] == 2 and all(e["ia_estado"] == "hecha" for e in q["mesas"][0]["envios"]), r)
    m7 = otras[15]
    post_envio(cifras_ain(), variante=430, ip="10.70.0.1", mesa=m7); post_envio(cifras_ain(), variante=431, ip="10.70.0.2", mesa=m7)
    get("/admin/api/recalcular", admin=True, method="POST"); cron(); cron()   # la mesa se verifica ANTES de leer sus fotos
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m7)
    check("dos fotos casi a la vez: se leen igualmente y se publican", mm["estado"] == "verificada" and sum(f["pub"] for f in mm["fotos"]) == 2, [(f["pub"]) for f in mm["fotos"]])
    m6 = otras[14]
    post_envio(cifras_ain(), variante=420, ip="10.60.0.1", mesa=m6); post_envio(cifras_ain(), variante=421, ip="10.60.0.2", mesa=m6); cron(); cron()
    s, r = post_envio(cifras_ain(), variante=422, ip="10.60.0.3", mesa=m6); h3 = r["hash"]; cron()
    s, q = get("/admin/api/mesa?id=" + m6, admin=True); st = {e["hash"]: e["ia_estado"] for e in q["mesas"][0]["envios"]}
    check("mesa ya verificada: la tercera foto no gasta lectura", q["mesas"][0]["estado"] == "verificada" and st[h3] == "en_espera", st)
    s, q = get("/admin/api/cola?estado=espera", admin=True); check("aparece en la cola «Fotos en espera»", any(x["mesa_id"] == m6 for x in q["mesas"]))
    s, r = get("/admin/api/aprobar_foto", admin=True, method="POST", body={"hash": h3}); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m6)
    check("aprobada a mano sin leerla: se publica", next(f for f in mm["fotos"] if f["h"] == h3)["pub"] == 1)
    s, r = post_envio(cifras_ain(PP=29, PSOE=21), variante=423, ip="10.60.0.4", mesa=m6); hx = r["hash"]; cron(); cron()
    s, q = get("/admin/api/mesa?id=" + m6, admin=True); st = {e["hash"]: e["ia_estado"] for e in q["mesas"][0]["envios"]}
    check("si llega otra versión, la mesa deja de estar verificada y se lee", q["mesas"][0]["estado"] == "conflicto" and st[hx] == "hecha", (q["mesas"][0]["estado"], st))
    img = tapar(ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB").rotate(77, fillcolor="white"))
    body, bnd = multipart({"foto": jpeg(img, 1600, 80, lectura_de(cifras_ain())), "prov": "12", "mesa_id": "12-002-01-001-U"})
    d = json.loads(urllib.request.urlopen(urllib.request.Request(BASE + "/api/leer", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}"})).read())
    check("el formulario no gasta lectura en una mesa ya verificada", d.get("omitida") == "mesa_verificada", d)
    # ---- Corregir un error: el registro guarda cada decisión y una mesa resuelta se puede reabrir
    s, r = get("/admin/api/acciones?mesa=" + m4, admin=True)
    check("el registro de la mesa recoge «Esta es la buena»", s == 200 and any(a["decision"] == "valida" for a in r["acciones"]) and any(a["decision"] == "invalida" for a in r["acciones"]), r)
    s, r = get("/admin/api/acciones?limit=5", admin=True); check("registro general: las últimas acciones", s == 200 and 0 < len(r["acciones"]) <= 5)
    s, r = get("/admin/api/reabrir_mesa", admin=True, method="POST", body={"mesa_id": m4}); cron()
    s2, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m4)
    s3, q = get("/admin/api/mesa?id=" + m4, admin=True)
    # (sin la validación vuelve a quedar verificada: la versión mala es un solo envío y su foto no ve esas cifras)
    check("«Volver a revisar esta mesa» deshace la validación", s == 200 and mm["estado"] == "verificada" and all(e["estado"] == "pendiente" for e in q["mesas"][0]["envios"]), (mm["estado"], r))
    s, r = get("/admin/api/acciones?mesa=" + m4, admin=True); check("y queda anotado en el registro", r["acciones"][0]["decision"] == "reabierta", r["acciones"][:1])
    # ---- Registro de decisiones encadenado: se comprueba con el mismo programa que puede usar cualquiera
    import importlib.util
    spec = importlib.util.spec_from_file_location("verificar_registro", "scripts/verificar_registro.py"); vr = importlib.util.module_from_spec(spec); spec.loader.exec_module(vr)
    s, d = get("/api/public/decisiones.json")
    check("registro de decisiones completo y con huella", s == 200 and d["total"] == len(d["decisiones"]) > 5 and d["huella"] == d["decisiones"][0]["huella"], {k: d.get(k) for k in ("total", "huella")})
    check("el registro cuadra al recalcular las huellas", vr.comprobar(d) == [], vr.comprobar(d)[:3])
    alterado = json.loads(json.dumps(d)); alterado["decisiones"][-2]["motivo"] = "cambiado a escondidas"
    check("si se cambia una decisión antigua, se detecta", any("no cuadra" in x for x in vr.comprobar(alterado)))
    borrado = json.loads(json.dumps(d)); del borrado["decisiones"][-3]
    check("si se borra una decisión, se detecta", len(vr.comprobar(borrado)) > 0)
    h_antes = d["huella"]; s, r = get("/admin/api/reabrir_mesa", admin=True, method="POST", body={"mesa_id": m4}); cron()
    s, d2 = get("/api/public/decisiones.json")
    check("una decisión nueva se añade sin cambiar las anteriores", d2["total"] == d["total"] + 1 and d2["decisiones"][1]["huella"] == h_antes and vr.comprobar(d2) == [], (d2["total"], d["total"]))

    # ---- Muchas mesas desde el mismo navegador: hasta 8 en media hora es normal (colegio grande); la 9.ª va a revisión
    mesas_d = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][40:49]
    disp_m = uuid.uuid4().hex
    res = [post_envio(cifras_ain(), variante=500 + i, ip=f"10.40.0.{i}", disp=disp_m, mesa=mesas_d[i])[1] for i in range(9)]
    check("8 mesas distintas desde un navegador: sin aviso", all("muchas_mesas" not in r.get("avisos", []) for r in res[:8]), [r.get("avisos") for r in res[:8]])
    check("la 9.ª mesa desde el mismo navegador va a revisión", "muchas_mesas" in res[8].get("avisos", []), res[8])
    s, r = get("/admin/api/estadisticas", admin=True); check("el panel confirma que la clave SAL_IP está puesta", s == 200 and r.get("clave_ip_ok") is True, r.get("clave_ip_ok"))
    # ---- Dato oficial de Interior: se carga desde el panel, se valida y se publica para compararlo con las actas
    s, r = get("/api/public/oficial/46.json"); check("sin dato oficial cargado, el archivo sale vacío", s == 200 and r["mesas"] == {} and r["municipios"] == {}, r)
    malo = {"tipo": "definitivo", "mesas": {"28-079-01-001-A": {"votantes": 1, "nulos": 0, "blanco": 0, "cand": {}}}}
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": malo}); check("no admite mesas de otra provincia", s == 400 and r.get("error") == "mesa", r)
    malo = {"tipo": "definitivo", "mesas": {"12-002-01-001-U": {"votantes": -3, "nulos": 0, "blanco": 0, "cand": {}}}}
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": malo}); check("no admite cifras negativas", s == 400 and r.get("error") == "cifras", r)
    bueno = {"tipo": "provisional", "fuente": "prueba", "municipios": {"002": {"escrutado": 100, "votantes": 100, "nulos": 1, "blanco": 2, "cand": {"C01": 50, "?OTRA": 3}}},
             "mesas": {"12-002-01-001-U": {"votantes": 100, "nulos": 1, "blanco": 2, "cand": {"C01": 50}}}, "extra": "<script>"}
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": bueno}); check("carga el dato oficial de una provincia", s == 200 and r.get("mesas") == 1 and r.get("municipios") == 1, r)
    s, r = get("/api/public/oficial/12.json")
    check("y se publica tal cual, sin campos desconocidos", s == 200 and r["mesas"]["12-002-01-001-U"]["cand"] == {"C01": 50} and r["municipios"]["002"]["cand"]["?OTRA"] == 3 and "extra" not in r, r)
    s, r = get("/admin/api/oficial", method="POST", body={"prov": "12", "datos": bueno}); check("sin contraseña no se puede cargar", s in (401, 403), s)
    malo = {"tipo": "provisional", "secciones": {"002-01": {"votantes": 1, "nulos": 0, "blanco": 0, "cand": {}}}}
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": malo}); check("no admite claves de sección mal escritas", s == 400 and r.get("error") == "seccion", r)
    con_secc = {"tipo": "provisional", "fuente": "prueba", "secciones": {"002-01-001": {"votantes": 100, "nulos": 1, "blanco": 2, "cand": {"C01": 97}}}}
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": con_secc}); check("carga el dato oficial por sección", s == 200 and r.get("secciones") == 1, r)
    time.sleep(1.5)  # el JSON público tiene 1 s de caché en modo pruebas
    s, r = get("/api/public/oficial/12.json"); check("y se publica la sección", s == 200 and r["secciones"]["002-01-001"]["cand"] == {"C01": 97}, r)
    # ---- Discrepancias: la mesa de Aín (única de su sección) frente a un dato oficial igual y otro distinto
    s, p = get("/api/public/prov/12.json"); ain = next(x for x in p["mesas"] if x["id"] == "12-002-01-001-U")
    c = ain["cifras"]; igual = {"votantes": c["votantes"], "nulos": c["nulos"], "blanco": c["blanco"], "cand": dict(c["cand"])}
    get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": {"tipo": "provisional", "secciones": {"002-01-001": igual}}})
    time.sleep(1.5); s, d = get("/api/public/discrepancias/12.json"); caso = next((x for x in d["casos"] if x["secc"] == "002-01-001"), None)
    check("discrepancias: sección de una mesa con las mismas cifras → coincide", ain["estado"] in ("verificada", "validada") and caso and caso["tipo"] == "coincide" and d["cuenta"]["coincide"] >= 1, caso)
    k1, k2 = sorted(c["cand"], key=lambda k: -c["cand"][k])[:2]; distinto = json.loads(json.dumps(igual)); distinto["cand"][k1] += 3; distinto["cand"][k2] -= 3
    get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": {"tipo": "provisional", "secciones": {"002-01-001": distinto}}})
    time.sleep(1.5); s, d = get("/api/public/discrepancias/12.json"); caso = next((x for x in d["casos"] if x["secc"] == "002-01-001"), None)
    check("…y con 3 votos pasados de una candidatura a otra → no coincide, 3 votos", caso and caso["tipo"] == "difiere" and caso["votos"] == 3, caso and (caso["tipo"], caso["votos"]))
    s, n = get("/api/public/discrepancias.json"); check("el resumen de España cuenta la provincia", n["provincias"].get("12", {}).get("difiere", 0) >= 1, n)
    s, q = get("/admin/api/cola?estado=pendiente&limit=5", admin=True); check("la cola de pendientes responde ordenada por prioridad", s == 200 and "mesas" in q, s)
    s, r = get("/admin/api/oficial", admin=True, method="POST", body={"prov": "12", "datos": bueno}); check("se puede volver a cargar el dato anterior", s == 200, r)
    # ---- Ninguna foto se publica sin lectura automática. Si el servicio está saturado, la foto espera sin gastar intentos;
    #      si el modelo contesta algo ilegible, se reintenta hasta 6 veces y después queda para la revisión manual
    mesas_f = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][60:63]
    m5, m6 = mesas_f[0], mesas_f[2]
    falla = {**lectura_de(cifras_ain()), "_falla": True}; rota = {**lectura_de(cifras_ain()), "_rota": True}
    cron(); cron()   # que no quede ninguna lectura pendiente de las pruebas anteriores
    s, st0 = get("/admin/api/estadisticas", admin=True)
    s, ra = post_envio(cifras_ain(), variante=601, ip="10.60.0.1", mesa=m5, lectura=falla)
    s, rb = post_envio(cifras_ain(), variante=602, ip="10.60.0.2", mesa=m5, lectura=falla); cron(); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m5)
    check("si la IA está saturada, la mesa se verifica igual (las cifras cuentan)", mm["estado"] == "verificada", mm["estado"])
    check("…pero sus fotos no se publican", all(not f["pub"] for f in mm["fotos"]), [f["pub"] for f in mm["fotos"]])
    s, st1 = get("/admin/api/estadisticas", admin=True)
    check("los intentos con la IA saturada no gastan del tope de lecturas", st1["lecturas_ia"] == st0["lecturas_ia"], (st0["lecturas_ia"], st1["lecturas_ia"]))
    s, q = get("/admin/api/cola?estado=sin_leer", admin=True)
    check("las fotos que esperan lectura salen en la cola «Fotos aún sin leer» del panel", any(x["mesa_id"] == m5 for x in q["mesas"]))
    for _ in range(5): cron()
    s, q = get("/admin/api/mesa?id=" + m5, admin=True)
    check("con la IA saturada no se agotan los intentos: sigue esperando su lectura", all(e["ia_estado"] == "pendiente" for e in q["mesas"][0]["envios"]), [e["ia_estado"] for e in q["mesas"][0]["envios"]])
    s, rc = post_envio(cifras_ain(), variante=603, ip="10.60.0.3", mesa=m6, lectura=rota)
    s, rd = post_envio(cifras_ain(), variante=604, ip="10.60.0.4", mesa=m6, lectura=rota)
    for _ in range(2): cron()
    s, q = get("/admin/api/mesa?id=" + m6, admin=True)
    check("si el modelo contesta algo ilegible, la foto vuelve a la cola de lectura", all(e["ia_estado"] == "pendiente" for e in q["mesas"][0]["envios"]), [e["ia_estado"] for e in q["mesas"][0]["envios"]])
    for _ in range(5): cron()
    s, q = get("/admin/api/mesa?id=" + m6, admin=True)
    check("tras 6 respuestas ilegibles se deja de intentar", all(e["ia_estado"] == "error" for e in q["mesas"][0]["envios"]), [e["ia_estado"] for e in q["mesas"][0]["envios"]])
    s, q = get("/admin/api/cola?estado=sin_leer", admin=True)
    check("y queda en la cola para aprobarla a mano", any(x["mesa_id"] == m6 for x in q["mesas"]))
    get("/admin/api/aprobar_foto", admin=True, method="POST", body={"hash": rc["hash"]}); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m6)
    check("al aprobarla a mano, se publica (solo esa)", {f["h"]: f["pub"] for f in mm["fotos"]} == {rc["hash"]: 1, rd["hash"]: 0}, [(f["h"][:8], f["pub"]) for f in mm["fotos"]])
    # ---- Con el tope de lecturas alcanzado, las fotos pasan de golpe a la revisión manual (sin intentar leerlas una a una)
    import subprocess
    sql = lambda q: subprocess.run(["npx", "wrangler", "d1", "execute", "recuento", "--local", "-c", "wrangler.toml", "--command", q], capture_output=True, text=True)
    s, st = get("/admin/api/estadisticas", admin=True); tope = st["tope_lecturas_ia"]
    sql(f"INSERT INTO contador (clave, n) VALUES ('lecturas_ia', {tope}) ON CONFLICT(clave) DO UPDATE SET n = {tope}")
    m7 = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][64]
    s, re1 = post_envio(cifras_ain(), variante=701, ip="10.70.0.1", mesa=m7); s, re2 = post_envio(cifras_ain(), variante=702, ip="10.70.0.2", mesa=m7); cron(); cron()
    s, q = get("/admin/api/mesa?id=" + m7, admin=True)
    check("con el tope alcanzado, las fotos quedan como «omitidas» sin leer", all(e["ia_estado"] == "omitida" for e in q["mesas"][0]["envios"]), [e["ia_estado"] for e in q["mesas"][0]["envios"]])
    s, q = get("/admin/api/cola?estado=sin_leer", admin=True)
    check("y van a la cola «Fotos aún sin leer» para aprobarlas a mano", any(x["mesa_id"] == m7 for x in q["mesas"]))
    s, st2 = get("/admin/api/estadisticas", admin=True)
    check("el contador no pasa del tope", st2["lecturas_ia"] == tope, (st2["lecturas_ia"], tope))
    sql("UPDATE contador SET n = 0 WHERE clave = 'lecturas_ia'")
    # ---- Aviso solo para el panel: la IA ve con seguridad otras cifras en la foto (no frena la verificación ni se publica)
    m8 = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][66]
    leida = cifras_ain(PSOE=34, PP=16)   # en la foto «pone» otra cosa en dos candidaturas (y lo leído sigue cuadrando)
    s, rf1 = post_envio(cifras_ain(), variante=801, ip="10.80.0.1", mesa=m8, lectura=lectura_pares(leida))
    s, rf2 = post_envio(cifras_ain(), variante=802, ip="10.80.0.2", mesa=m8, lectura=lectura_pares(cifras_ain())); cron(); cron()
    s, q = get("/admin/api/mesa?id=" + m8, admin=True); fl = {e["hash"]: e["flags"] for e in q["mesas"][0]["envios"]}
    check("si la IA ve con seguridad otras cifras, el envío lleva el aviso", "ia_cifras_distintas" in fl[rf1["hash"]] and "ia_cifras_distintas" not in fl[rf2["hash"]], fl)
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == m8)
    check("…pero la mesa se verifica igual (solo es un aviso)", mm["estado"] == "verificada", mm["estado"])
    check("…y el aviso no se publica", all("ia_cifras_distintas" not in f["f"] for f in mm["fotos"]), [f["f"] for f in mm["fotos"]])
    s, q = get("/admin/api/cola?estado=cifras_ia", admin=True)
    check("aparece en la cola «Verificadas en las que la IA lee otras cifras»", any(x["mesa_id"] == m8 for x in q["mesas"]), [x["mesa_id"] for x in q["mesas"]])
    # ---- Un acta fotografiada con luz cálida (bombilla, farola) sigue pareciendo un acta
    import tempfile
    im = ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB"); R, G, B = im.split()
    calida = Image.merge("RGB", (R, G.point(lambda v: v * 0.86), B.point(lambda v: v * 0.66)))
    tmp = tempfile.NamedTemporaryFile(suffix=".jpg", delete=False).name; calida.save(tmp, quality=90)
    s, r = post_envio(cifras_ain(), variante=0, ip="10.61.0.1", mesa=mesas_f[1], imagen=tmp)
    check("un acta con luz cálida no se marca como «no parece un acta»", s == 200 and "no_parece_acta" not in r.get("avisos", []), r)
    # ---- «Me apunto»: reservas de colegios con código para cancelar
    def post_ap(ruta, cuerpo, ip):
        req = urllib.request.Request(BASE + ruta, data=json.dumps(cuerpo).encode(), method="POST", headers={"content-type": "application/json", "cf-connecting-ip": ip})
        try:
            with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"{}")
    cols28 = json.load(open("public/data/colegios/28.json"))["municipios"]
    ref28 = json.load(open("public/data/mesas/28.json"))["mesas"]
    grande = next(c for c in cols28["079"] if c[3] >= 3)            # un colegio de Madrid con varias mesas
    segunda = sorted(m[0] for m in ref28 if m[0].startswith("28-079-") and m[2] == grande[1] and (m[0].split("-")[2] + "-" + m[0].split("-")[3]) in grande[4])[1]
    s, c = get("/api/config")
    check("la configuración dice hasta cuándo se puede apuntar", bool(c.get("apuntarse_hasta")) and c.get("minutos_entre_apuntados") == 15, c)
    d1 = uuid.uuid4().hex
    s, a1 = post_ap("/api/apuntarme", {"colegio": segunda, "dispositivo": d1}, "10.70.0.1")
    import re as _re
    check("apuntarse a un colegio devuelve un código de 6 caracteres sin letras confusas", s == 200 and _re.fullmatch(r"[2-9A-HJ-NP-Z]{6}", a1.get("codigo", "")) is not None, a1)
    check("el colegio se identifica por su primera mesa, igual que en la lista de la web", a1.get("colegio") == grande[0], (a1.get("colegio"), grande[0]))
    s, a2 = post_ap("/api/apuntarme", {"colegio": grande[0], "dispositivo": d1}, "10.70.0.1")
    check("si el mismo navegador repite, se le recuerda su código", s == 200 and a2.get("ya_apuntado") and a2.get("codigo") == a1["codigo"], a2)
    otro = cols28["079"][0] if cols28["079"][0][0] != grande[0] else cols28["079"][1]
    s, a3 = post_ap("/api/apuntarme", {"colegio": otro[0], "dispositivo": d1}, "10.70.0.1")
    check("el mismo navegador no puede apuntarse a otro colegio antes de 15 minutos", s == 429 and a3.get("error") == "espera" and 1 <= a3.get("minutos", 0) <= 15, (s, a3))
    s, a4 = post_ap("/api/apuntarme", {"colegio": grande[0], "dispositivo": uuid.uuid4().hex}, "10.70.0.2")
    check("otra persona puede apuntarse al mismo colegio", s == 200 and a4["codigo"] != a1["codigo"], a4)
    s, a5 = post_ap("/api/apuntarme", {"colegio": "28-079-99-999-Z", "dispositivo": uuid.uuid4().hex}, "10.70.0.3")
    check("un colegio que no existe se rechaza", s == 400, (s, a5))
    cron()
    s, pa = get("/api/public/apuntados/28.json"); s2, ra = get("/api/public/apuntados.json")
    check("el cron publica cuántas personas hay en cada colegio", pa["colegios"].get(grande[0]) == 2, pa)
    check("y el resumen de España (personas y colegios con alguien)", ra.get("personas", 0) >= 2 and ra["provincias"].get("28", {}).get("colegios", 0) >= 1, ra)
    check("el resumen trae el censo de los colegios con alguien y el censo total (para el % del censo)",
          0 < ra.get("censo", 0) < ra.get("censo_total", 0) and pa.get("censo") == ra["provincias"]["28"]["censo"], {k: ra.get(k) for k in ("censo", "censo_total")})
    check("la lista pública no contiene códigos ni identificadores", a1["codigo"] not in json.dumps(pa) and d1 not in json.dumps(pa) and a1["codigo"] not in json.dumps(ra))
    s, k1 = post_ap("/api/cancelar", {"codigo": a1["codigo"].lower()[:3] + "-" + a1["codigo"].lower()[3:]}, "10.70.0.9")
    check("se cancela con el código (aunque se escriba en minúsculas o con guion)", s == 200 and k1.get("ok") and k1.get("colegio") == grande[0], (s, k1))
    s, k2 = post_ap("/api/cancelar", {"codigo": a1["codigo"]}, "10.70.0.9")
    check("cancelar dos veces no descuenta dos veces", s == 200 and k2.get("ya_cancelado"), k2)
    s, k3 = post_ap("/api/cancelar", {"codigo": "ZZZZZ2"}, "10.70.0.9")
    check("un código inexistente se rechaza", s == 404, (s, k3))
    cron()
    s, pa = get("/api/public/apuntados/28.json")
    check("tras cancelar, el colegio cuenta una persona menos", pa["colegios"].get(grande[0]) == 1, pa)
    s, a6 = post_ap("/api/apuntarme", {"colegio": grande[0], "dispositivo": d1}, "10.70.0.1")
    check("tras cancelar, el navegador sigue esperando sus 15 minutos para otra reserva", s == 429, (s, a6))
    n_ok = 0
    for i in range(32):
        s, r = post_ap("/api/apuntarme", {"colegio": cols28["079"][i + 2][0], "dispositivo": uuid.uuid4().hex}, "10.70.1.1"); n_ok += s == 200
    check("una misma conexión no puede hacer más de 30 reservas por hora", n_ok == 30, n_ok)
    for i in range(20): post_ap("/api/cancelar", {"codigo": "ZZZZZ3"}, "10.70.2.1")
    s, k4 = post_ap("/api/cancelar", {"codigo": a4["codigo"]}, "10.70.2.1")
    check("tras 20 intentos de cancelar seguidos, la conexión debe esperar", s == 429, (s, k4))
    # El servidor y scripts/colegios.py agrupan igual las mesas en colegios
    import random as _rnd
    _rnd.seed(7); malos = []
    for prov in ("08", "46", "41"):
        cl = json.load(open(f"public/data/colegios/{prov}.json"))["municipios"]
        for muni in _rnd.sample(sorted(cl), 3):
            c = _rnd.choice(cl[muni]); s, r = post_ap("/api/apuntarme", {"colegio": c[0], "dispositivo": uuid.uuid4().hex}, f"10.71.{prov}.{int(muni) % 250}")
            if r.get("colegio") != c[0]: malos.append((c[0], r))
    check("el servidor reconoce como colegio la primera mesa de cada colegio de la lista", not malos, malos)
    # Dos fotos distintas de mesas distintas con la misma huella visual (pasa a menudo: todas las actas tienen la misma
    # maqueta). No es una foto repetida: el envío cuenta con normalidad.
    s1, r1 = post_envio(cifras_ain(), variante=777, mesa="12-003-01-001-A", ip="10.80.0.1", dhash="00000000000000c7")
    s2, r2 = post_envio(cifras_ain(), variante=778, mesa="12-004-01-001-U", ip="10.80.0.2", dhash="00000000000000c7")
    check("misma huella visual en dos mesas distintas: el envío no se descarta", s1 == 200 and not r1.get("ya_enviada") and s2 == 200 and not r2.get("ya_enviada") and "foto_reutilizada" not in r2.get("avisos", []), (r1, r2))
    # ---- Una versión distinta enviada por una sola fuente no quita la verificación a una mesa
    lib = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith(("12-002-", "12-003-", "12-004-"))][40:50]
    ma = lib[0]
    post_envio(cifras_ain(), variante=900, ip="10.90.0.1", mesa=ma); post_envio(cifras_ain(), variante=901, ip="10.90.0.2", mesa=ma); cron(); cron()
    # otras cifras, desde una sola fuente, y la lectura de su foto no ve esas cifras (ve las buenas)
    s, r = post_envio(cifras_ain(PP=29, PSOE=21), variante=902, ip="10.90.0.3", mesa=ma, lectura=lectura_de(cifras_ain())); hd = r.get("hash"); cron(); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == ma)
    check("un único envío con otras cifras: la mesa sigue verificada", mm["estado"] == "verificada", mm["estado"])
    check("y la foto de ese envío no se publica", next(f for f in mm["fotos"] if f["h"] == hd)["pub"] == 0)
    s, q = get("/admin/api/cola?estado=otra_version", admin=True)
    check("la mesa aparece en la cola «Verificadas con otra versión»", s == 200 and any(x["mesa_id"] == ma for x in q["mesas"]), s)
    # la misma versión distinta desde una segunda red y otro navegador: ya tiene peso y abre el conflicto
    post_envio(cifras_ain(PP=29, PSOE=21), variante=903, ip="10.90.0.4", mesa=ma, lectura=lectura_de(cifras_ain())); cron(); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == ma)
    check("la versión distinta desde dos redes abre el conflicto", mm["estado"] == "conflicto", mm["estado"])
    # varios «navegadores» desde la misma red no bastan
    mb = lib[1]
    post_envio(cifras_ain(), variante=910, ip="10.91.0.1", mesa=mb); post_envio(cifras_ain(), variante=911, ip="10.91.0.2", mesa=mb); cron(); cron()
    for k in range(3): post_envio(cifras_ain(PP=29, PSOE=21), variante=912 + k, ip="10.91.0.9", mesa=mb, lectura=lectura_de(cifras_ain()))
    cron(); cron(); s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == mb)
    check("tres navegadores distintos desde una misma red no quitan la verificación", mm["estado"] == "verificada", mm["estado"])
    # ---- En una mesa validada a mano, una foto que llega después no se publica sola
    mc = lib[2]
    post_envio(cifras_ain(), variante=920, ip="10.92.0.1", mesa=mc); post_envio(cifras_ain(PP=29, PSOE=21), variante=921, ip="10.92.0.2", mesa=mc); cron(); cron()
    s, q = get("/admin/api/mesa?id=" + mc, admin=True); buena = next(e["firma"] for e in q["mesas"][0]["envios"] if e["cifras"]["cand"][cands["PP"]] == 19)
    get("/admin/api/resolver_mesa", admin=True, method="POST", body={"mesa_id": mc, "firma": buena}); cron()
    s, r = post_envio(cifras_ain(), variante=922, ip="10.92.0.3", mesa=mc); hn = r.get("hash"); cron(); cron()
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == mc)
    check("mesa validada: la foto validada se publica", mm["estado"] == "validada" and any(f["pub"] == 1 for f in mm["fotos"] if f["h"] != hn), [(f["h"][:6], f["pub"]) for f in mm["fotos"]])
    check("mesa validada: una foto nueva con las mismas cifras no se publica sola", next(f for f in mm["fotos"] if f["h"] == hn)["pub"] == 0)
    # ---- Imagen enorme (que la web nunca manda): se rechaza sin abrirla
    grande = io.BytesIO(); Image.new("RGB", (4000, 4000), (240, 240, 235)).save(grande, "JPEG", quality=50); grande = grande.getvalue()
    mini = jpeg(tapar(ImageOps.exif_transpose(Image.open(ACTA)).convert("RGB")), 480, 65)
    datos = {"mesa_id": lib[3], "cifras": cifras_ain(), "hash": hashlib.sha256(grande).hexdigest(), "dispositivo": uuid.uuid4().hex}
    body, bnd = multipart({"foto": grande, "mini": mini, "datos": json.dumps(datos)})
    try: urllib.request.urlopen(urllib.request.Request(BASE + "/api/envio", data=body, method="POST", headers={"content-type": f"multipart/form-data; boundary={bnd}", "cf-connecting-ip": "10.93.0.1"})); sb, rb = 200, {}
    except urllib.error.HTTPError as e: sb, rb = e.code, json.loads(e.read())
    check(f"foto de 4000×4000 ({len(grande) // 1000} KB) rechazada antes de abrirla", sb == 400 and rb.get("error") == "tamano_foto", (sb, rb))
    # ---- «Mi mesa no aparece»: una mesa nueva por navegador cada 10 minutos
    dn = uuid.uuid4().hex
    s1, r1 = post_nueva("12-005-01-001-X", 930, "10.94.0.1", disp=dn)
    s2, r2 = post_nueva("12-005-01-001-X", 931, "10.94.0.1", disp=dn)
    s3, r3 = post_nueva("12-005-01-001-Y", 932, "10.94.0.1", disp=dn)
    check("mesa nueva: la primera se acepta y otra foto de la misma también", s1 == 200 and s2 == 200, (s1, r1, s2, r2))
    check("mesa nueva: una segunda mesa nueva del mismo navegador espera", s3 == 429 and r3.get("error") == "demasiadas_mesas_nuevas", (s3, r3))
    s, q = get("/admin/api/mesa?id=12-005-01-001-Y", admin=True); check("y esa mesa no llega a crearse", s == 404, s)
    # ---- Foto elegida de la galería: con GALERIA = "1" lleva la marca «galeria» y cuenta igual; con "0" la marca no se acepta
    mg = lib[4]; s, cfg = get("/api/config"); gal = cfg.get("galeria") is True
    check("la configuración dice si se puede subir de la galería", isinstance(cfg.get("galeria"), bool), cfg.get("galeria"))
    post_envio(cifras_ain(), variante=940, ip="10.95.0.1", mesa=mg, origen="galeria"); post_envio(cifras_ain(), variante=941, ip="10.95.0.2", mesa=mg); cron(); cron()
    s, q = get("/admin/api/mesa?id=" + mg, admin=True); fl = [e["flags"] for e in q["mesas"][0]["envios"]]
    check("galería " + ("activada: el envío lleva la marca «galeria»" if gal else "desactivada: la marca se ignora"), sum("galeria" in f for f in fl) == (1 if gal else 0), fl)
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == mg)
    check("una foto de la galería cuenta para verificar la mesa", mm["estado"] == "verificada", mm["estado"])
    # ---- Foto del asistente de cámara: con ASISTENTE = "1" lleva su marca (y cuenta igual); si no, la marca se ignora
    ma = lib[5]; asis = cfg.get("asistente") is True
    check("la configuración dice si el asistente de cámara está encendido", isinstance(cfg.get("asistente"), bool), cfg.get("asistente"))
    post_envio(cifras_ain(), variante=950, ip="10.95.1.1", mesa=ma, origen="asistente"); post_envio(cifras_ain(), variante=951, ip="10.95.1.2", mesa=ma, origen="asistente_sin_reconocer"); cron(); cron()
    s, q = get("/admin/api/mesa?id=" + ma, admin=True); fl = [e["flags"] for e in q["mesas"][0]["envios"]]
    check("asistente " + ("encendido: cada foto lleva su marca" if asis else "apagado: las marcas se ignoran"),
          sum("asistente" in f for f in fl) == (1 if asis else 0) and sum("asistente_sin_reconocer" in f for f in fl) == (1 if asis else 0), fl)
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == ma)
    check("las fotos del asistente cuentan para verificar la mesa", mm["estado"] == "verificada", mm["estado"])
    # ---- Zona ajustada por el asistente: la columna empieza algo más abajo que la zona fija (no tapa el número de electores)
    ajustada = [[0, 0.32, 0.27, 0.68], [0, 0.96, 1, 0.04]]; ma2 = lib[6]
    s, r = post_envio(cifras_ain(), variante=960, ip="10.95.2.1", mesa=ma2, origen="asistente", zonas=ajustada); cron()
    s2, q = get("/admin/api/mesa?id=" + ma2, admin=True); fl = q["mesas"][0]["envios"][0]["flags"]
    check("zona ajustada del asistente: " + ("se comprueba esa zona y no va a cuarentena" if asis else "con el asistente apagado se comprueba la fija"),
          ("nombres_sin_tapar" not in fl) if asis else ("nombres_sin_tapar" in fl), fl)
    # una zona demasiado pequeña no se acepta: se comprueba la fija (y esa foto no la tapa entera)
    s, r = post_envio(cifras_ain(), variante=961, ip="10.95.2.2", mesa=ma2, origen="asistente", zonas=[[0, 0.32, 0.05, 0.1]]); cron()
    s2, q = get("/admin/api/mesa?id=" + ma2, admin=True); fl = [e["flags"] for e in q["mesas"][0]["envios"] if e["hash"] == r.get("hash")][0]
    check("una zona ajustada demasiado pequeña no se acepta", "nombres_sin_tapar" in fl, fl)
    # ---- Foto de la galería que la web ha enderezado: también vale su zona ajustada (y conserva la marca de galería)
    s, r = post_envio(cifras_ain(), variante=962, ip="10.95.2.3", mesa=ma2, origen="galeria", zonas=ajustada, enderezada=True); cron()
    s2, q = get("/admin/api/mesa?id=" + ma2, admin=True); fl = [e["flags"] for e in q["mesas"][0]["envios"] if e["hash"] == r.get("hash")][0]
    check("foto de la galería enderezada: " + ("se comprueba su zona ajustada" if asis else "con el asistente apagado se comprueba la fija"),
          (("nombres_sin_tapar" not in fl) if asis else ("nombres_sin_tapar" in fl)) and (("galeria" in fl) == gal), fl)
    # sin la marca «enderezada», una foto de la galería no puede cambiar la zona que se comprueba
    s, r = post_envio(cifras_ain(), variante=963, ip="10.95.2.4", mesa=ma2, origen="galeria", zonas=ajustada); cron()
    s2, q = get("/admin/api/mesa?id=" + ma2, admin=True); fl = [e["flags"] for e in q["mesas"][0]["envios"] if e["hash"] == r.get("hash")][0]
    check("foto de la galería sin enderezar: se comprueba la zona fija", "nombres_sin_tapar" in fl, fl)
    # ---- Corregir cifras a mano: la foto está bien, pero se copiaron mal dos candidaturas
    mcor = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][200]
    s, r = post_envio(cifras_ain(PP=29, PSOE=21), variante=960, ip="10.96.0.1", mesa=mcor); hcor = r["hash"]; cron()
    s, r = get("/admin/api/corregir_cifras", admin=True, method="POST", body={"hash": hcor, "cifras": cifras_ain(PP=30, PSOE=21)})
    check("corregir cifras: si no cuadran, no se guardan", s == 400 and r.get("error") == "no_cuadra", (s, r))
    s, r = get("/admin/api/corregir_cifras", admin=True, method="POST", body={"hash": hcor, "cifras": cifras_ain(PP=29, PSOE=21)})
    check("corregir cifras: sin cambios, no se guarda nada", s == 400 and r.get("error") == "sin_cambios", (s, r))
    s, r = get("/admin/api/corregir_cifras", admin=True, method="POST", body={"hash": hcor, "cifras": cifras_ain(), "nota": "Prueba"}); cron(); cron()
    check("corregir cifras: se guardan las dos casillas cambiadas", s == 200 and r.get("cambios") == ["PSOE 21 → 31", "PP 29 → 19"], (s, r))
    s, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == mcor)
    check("la mesa queda validada con las cifras corregidas", mm["estado"] == "validada" and mm["cifras"]["cand"][cands["PP"]] == 19 and mm["cifras"]["cand"][cands["PSOE"]] == 31, (mm["estado"], mm["cifras"]))
    fcor = next(f for f in mm["fotos"] if f["h"] == hcor)
    check("la foto pública lleva la marca de cifras corregidas", "cifras_corregidas" in fcor["f"] and fcor["c"]["cand"][cands["PP"]] == 19 and fcor["est"] == "valida", fcor)
    s, d = get("/api/public/decisiones.json"); dc = d["decisiones"][0]
    check("el registro público anota el valor anterior y el nuevo", dc["decision"] == "cifras_corregidas" and dc["mesa_id"] == mcor and "PP 29 → 19" in dc["motivo"] and "PSOE 21 → 31" in dc["motivo"] and dc["motivo"].endswith("Prueba"), dc)
    check("y el registro sigue cuadrando", vr.comprobar(d) == [], vr.comprobar(d)[:3])
    # ---- Cifras validadas con la foto sin publicar: tienen su propia cola, y al aprobar la foto salen de ella
    msp = [m[0] for m in json.load(open("public/data/mesas/12.json"))["mesas"] if not m[0].startswith("12-002-")][220]
    s, r = post_envio(cifras_ain(), variante=980, ip="10.98.0.1", mesa=msp, sin_tapar=True); hsp = r["hash"]; cron()
    get("/admin/api/decision", admin=True, method="POST", body={"hash": hsp, "decision": "valida", "motivo": "Revisada a mano"}); cron(); cron()
    s, q = get("/admin/api/cola?estado=sin_publicar", admin=True)
    check("cifras validadas con la foto sin publicar: aparece en su cola", any(x["mesa_id"] == msp for x in q["mesas"]), [x["mesa_id"] for x in q["mesas"]])
    s, q = get("/admin/api/cola?estado=fotos", admin=True)
    check("(y no sale en «Fotos sospechosas», por eso hacía falta)", not any(x["mesa_id"] == msp for x in q["mesas"]))
    get("/admin/api/aprobar_foto", admin=True, method="POST", body={"hash": hsp}); cron(); cron()
    s, q = get("/admin/api/cola?estado=sin_publicar", admin=True); s2, p = get("/api/public/prov/12.json"); mm = next(x for x in p["mesas"] if x["id"] == msp)
    check("al aprobar la foto se publica y sale de la cola", not any(x["mesa_id"] == msp for x in q["mesas"]) and mm["fotos"][0]["pub"] == 1, mm["fotos"][0])
    # ---- Fotos invalidadas: listado con filtro por motivo, y se puede cambiar el motivo
    s, r = post_envio(cifras_ain(), variante=990, ip="10.99.0.1", mesa=msp); hsen = r["hash"]; cron()
    get("/admin/api/decision", admin=True, method="POST", body={"hash": hsen, "decision": "invalida", "motivo": "No es un acta"})
    s, q = get("/admin/api/cola?estado=invalidadas&motivo=" + urllib.parse.quote("No es un acta"), admin=True)
    check("invalidadas: filtro por motivo", any(e["hash"] == hsen for x in q["mesas"] for e in x["envios"]) and any(m["motivo"] == "No es un acta" for m in q["motivos"]), q["motivos"])
    get("/admin/api/decision", admin=True, method="POST", body={"hash": hsen, "decision": "invalida", "motivo": "Es un acta del Senado"})
    s, q = get("/admin/api/cola?estado=invalidadas&motivo=" + urllib.parse.quote("Es un acta del Senado"), admin=True)
    s2, q2 = get("/admin/api/cola?estado=invalidadas", admin=True)
    check("invalidadas: cambiar el motivo a «Es un acta del Senado»", any(e["hash"] == hsen and e["motivo"] == "Es un acta del Senado" for x in q["mesas"] for e in x["envios"]) and len(q2["mesas"]) >= len(q["mesas"]), q["motivos"])
    s, r = get("/admin/api/acciones?mesa=" + msp, admin=True)
    check("y el cambio de motivo queda en el registro", r["acciones"][0]["motivo"] == "Es un acta del Senado" and r["acciones"][1]["motivo"] == "No es un acta", r["acciones"][:2])
    # ---- Muestra de fotos para descargar: retiradas incluidas, sin las de contenido inapropiado ni datos de quien envía
    s, r = post_envio(cifras_ain(), variante=995, ip="10.99.5.1", mesa=msp); hina = r["hash"]; cron()
    get("/admin/api/decision", admin=True, method="POST", body={"hash": hina, "decision": "invalida", "motivo": "Contenido inapropiado"})
    s, mu = get("/admin/api/muestra?n=300", admin=True); hs = [f["hash"] for f in mu.get("fotos", [])]
    check("muestra: lista fotos al azar y retiradas", s == 200 and any(f["grupo"] == "azar" for f in mu["fotos"]) and any(f["hash"] == hsen and f["grupo"] == "retirada" and f["motivo"] == "Es un acta del Senado" for f in mu["fotos"]), len(hs))
    check("muestra: cada foto una sola vez", len(hs) == len(set(hs)))
    check("muestra: deja fuera las retiradas por contenido inapropiado", hina not in hs)
    check("muestra: no incluye datos de quien envía", all(set(f) == {"grupo", "hash", "mesa_id", "estado", "motivo", "avisos", "ia_es_acta"} for f in mu["fotos"]), mu["fotos"][:1])
    s, _ = get("/admin/api/muestra")
    check("muestra: sin la contraseña del panel no se puede pedir", s == 401, s)
    print("\nRESULTADO:", "todo correcto" if ok else "HAY FALLOS")
