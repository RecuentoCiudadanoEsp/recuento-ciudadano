#!/usr/bin/env python3
"""
Convierte resultados provisionales por sección censal (resultados por mesa del Ministerio del Interior,
sumados por sección) en los archivos de «dato oficial» que compara la web.

Sirve mientras Interior no publique en abierto los ficheros por mesa: con el dato de cada sección se pueden
comparar las secciones de una sola mesa (mesa a mesa) y las secciones que tienen todas sus mesas verificadas.

Uso:
    python3 scripts/oficial_desde_secciones.py CARPETA_ENTRADA [carpeta_de_salida] [--fuente "texto"]

CARPETA_ENTRADA tiene un PP.json por provincia, con este formato:
    { "siglas": ["PP", "PSOE", ...],
      "s": { "2807901001": [censo, votantes, blanco, nulos, votos de cada sigla en el mismo orden...] } }
La clave de cada sección son 10 cifras: provincia (2), municipio (3), distrito (2) y sección (3).

Genera una carpeta (por defecto «oficial») con un PP.json por provincia. Se cargan desde el panel con el
botón «Cargar dato oficial…» (se pueden elegir todos a la vez).

Comprobaciones: en cada sección, votantes = blanco + nulos + votos a candidaturas. Las candidaturas se
emparejan con las de la web por sus siglas; las que no se puedan emparejar se guardan con la sigla precedida
de «?» y el script avisa.
"""
import json, pathlib, re, sys, unicodedata
from datetime import datetime, timezone

RAIZ = pathlib.Path(__file__).resolve().parent.parent
CANDS = RAIZ / "public" / "data" / "candidaturas"
MESAS = RAIZ / "public" / "data" / "mesas"


def clave_siglas(t):
    # «PSC-PSOE», «psc psoe» y «PSC·PSOE» dan lo mismo: mayúsculas, sin acentos ni signos
    t = unicodedata.normalize("NFD", t or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Z0-9]", "", t.upper())


def main(entrada, salida, fuente):
    entrada, salida = pathlib.Path(entrada), pathlib.Path(salida)
    salida.mkdir(parents=True, exist_ok=True)
    ahora = datetime.now(timezone.utc).isoformat(timespec="seconds")
    resumen = {"provincias": 0, "secciones": 0, "votantes": 0, "no_cuadran": 0, "sin_emparejar": set(), "desconocidas": 0}

    for f in sorted(entrada.glob("[0-9][0-9].json")):
        prov = f.stem
        datos = json.loads(f.read_text(encoding="utf-8"))
        web = json.loads((CANDS / f"{prov}.json").read_text(encoding="utf-8"))["candidaturas"]
        por_siglas = {clave_siglas(c["siglas"]): c["codigo"] for c in web}
        codigos = []
        for s in datos["siglas"]:
            c = por_siglas.get(clave_siglas(s))
            if not c:
                c = "?" + s
                resumen["sin_emparejar"].add(f"{prov}: {s}")
            codigos.append(c)

        # Secciones que existen en la lista oficial de mesas de la web
        conocidas = {"-".join(m[0].split("-")[1:4]) for m in json.loads((MESAS / f"{prov}.json").read_text(encoding="utf-8"))["mesas"]}

        secciones = {}
        for cod, v in datos["s"].items():
            if len(cod) != 10 or cod[:2] != prov:
                sys.exit(f"Código de sección raro en {f.name}: {cod}")
            clave = f"{cod[2:5]}-{cod[5:7]}-{cod[7:10]}"
            votantes, blanco, nulos, votos = v[1], v[2], v[3], v[4:]
            if len(votos) != len(codigos):
                sys.exit(f"{f.name}, sección {cod}: hay {len(votos)} cifras de votos y {len(codigos)} siglas")
            if votantes != blanco + nulos + sum(votos):
                resumen["no_cuadran"] += 1
                continue  # no se publica una sección cuyas cifras no cuadran
            if clave not in conocidas:
                resumen["desconocidas"] += 1
            secciones[clave] = {"votantes": votantes, "nulos": nulos, "blanco": blanco,
                                "cand": {c: n for c, n in zip(codigos, votos)}}
            resumen["votantes"] += votantes

        out = {"prov": prov, "tipo": "provisional", "fuente": fuente, "actualizado": ahora,
               "municipios": {}, "secciones": secciones, "mesas": {}}
        (salida / f"{prov}.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        resumen["provincias"] += 1
        resumen["secciones"] += len(secciones)

    print(f"Provincias: {resumen['provincias']} · secciones: {resumen['secciones']:,} · votantes: {resumen['votantes']:,}".replace(",", "."))
    if resumen["no_cuadran"]:
        print(f"AVISO: {resumen['no_cuadran']} secciones no cuadran (votantes distinto de blanco + nulos + candidaturas) y se han dejado fuera.")
    if resumen["desconocidas"]:
        print(f"Aviso: {resumen['desconocidas']} secciones no están en la lista de mesas de la web (no se podrán comparar).")
    if resumen["sin_emparejar"]:
        print("AVISO: candidaturas sin emparejar (revisar antes de cargar):", ", ".join(sorted(resumen["sin_emparejar"])))
    print(f"Archivos en: {salida}")


if __name__ == "__main__":
    args = sys.argv[1:]
    fuente = "Ministerio del Interior, resultados provisionales por mesa; suma por sección de mapaelectoral.es"
    if "--fuente" in args:
        i = args.index("--fuente"); fuente = args[i + 1]; del args[i:i + 2]
    if not args:
        sys.exit(__doc__)
    main(args[0], args[1] if len(args) > 1 else "oficial", fuente)
