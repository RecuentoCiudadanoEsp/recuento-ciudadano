# Recuento Ciudadano

Web para que cualquiera fotografíe el acta de escrutinio de su mesa y la suba. Las fotos son públicas,
las mesas se verifican cuando dos personas distintas envían las mismas cifras y los conflictos se
resuelven a mano desde un panel, con un registro público de cada decisión.

Todo corre en Cloudflare: Workers (API), D1 (base de datos), R2 (fotos) y la web estática.
Coste estimado del mes de las elecciones: plan Workers de pago (5 $) + R2 (1–2 $).

## Qué hay en el proyecto

| Ruta | Qué es |
|---|---|
| `public/index.html` | Web pública: inicio con cuenta atrás, envío del acta, resultados, ficha de cada mesa |
| `public/admin/index.html` | Panel de validación (en `/admin/`), protegido con contraseña |
| `public/data/` | Las 61.033 mesas del 29N con su colegio (lista definitiva del INE) y las candidaturas proclamadas del 29N por provincia |
| `src/worker.js` | API: recepción de envíos, antiabuso, consenso, JSON públicos y panel |
| `schema.sql` | Esquema de la base de datos |
| `sql/` | Datos para la base de datos: mesas (01), candidaturas del 29N (02) y mesas oficiales por provincia según el INE (03) |
| `scripts/mesas_desde_ine.py` | Convierte la relación definitiva de mesas y locales del INE (Excel) en `scripts/ref/mesas29n/` |
| `scripts/convertir_interior.py` | Genera `public/data/` y `sql/`: mesas del 29N, censo de referencia del 23J y candidaturas del 29N |
| `scripts/mesas_desde_bop.py` | Alternativa: convierte la relación de un boletín provincial, por si hiciera falta |
| `scripts/candidaturas_desde_boe.py` | Extrae las candidaturas proclamadas del PDF del BOE |
| `scripts/candidaturas_desde_csv.py` | Carga las candidaturas desde un CSV (`scripts/ref/candidaturas_29N.csv`) |
| `scripts/ref/` | Datos de referencia: candidaturas del 29N, mesas del 29N por provincia (`mesas29n/`), totales del INE, nombres de municipios |
| `test/` | Pruebas automáticas y prueba de carga |

## Dos versiones: pública y pruebas

| | Pública | Pruebas |
|---|---|---|
| Dirección | https://recuentociudadano.es | Subdominio `workers.dev` de la cuenta, protegido con Cloudflare Access |
| Worker | `recuento-ciudadano` | `recuento-ciudadano-pruebas` |
| Rama de GitHub | `main` | `pruebas` |
| Base de datos / fotos | `recuento` / `recuento-fotos` | `recuento-pruebas` / `recuento-fotos-pruebas` |
| Modo | Envíos cerrados hasta el 29N a las 20:00 (se puede practicar). Panel con Cloudflare Access | `MODO_PRUEBAS = "1"`: envíos abiertos, panel con contraseña, botón para vaciar datos |

Las dos se publican solas con Workers Builds al subir cambios a su rama (la pública con `npx wrangler deploy`, la de
pruebas con `npx wrangler deploy --env pruebas`). La base de datos, las fotos y los secretos no se tocan al publicar.

**Cómo se trabaja:** todo cambio se sube primero a la rama `pruebas` y se comprueba en la versión de pruebas. Cuando
se da por bueno, se pasa a la pública fusionando `pruebas` en `main`. Así la pública solo recibe lo ya probado.
Si un cambio necesitara tocar la estructura de la base de datos, habría que aplicarlo en las dos bases (se indica en el
propio cambio). El historial de publicaciones está en Cloudflare → Workers & Pages → (worker) → Deployments.

## Desplegar desde cero (unos 30 minutos)

Necesitas una cuenta de Cloudflare con un dominio (o usa el subdominio gratuito `*.workers.dev`) y Node.js 18+.

```bash
npm install
npx wrangler login

# 1. Pasar al plan Workers de pago (5 $/mes) desde el panel de Cloudflare: el gratuito no aguanta la noche electoral.

# 2. Base de datos: crea la base y copia el database_id que te devuelve en wrangler.toml
npx wrangler d1 create recuento
npx wrangler d1 execute recuento --remote --file schema.sql
npx wrangler d1 execute recuento --remote --file sql/01_mesas.sql
npx wrangler d1 execute recuento --remote --file sql/02_candidaturas.sql
npx wrangler d1 execute recuento --remote --file sql/03_provincias.sql
# (las bases creadas antes del 25/11/2026 necesitan además, una sola vez, sql/cambios/2026-11-25_lectura_ia.sql)

# 3. Fotos
npx wrangler r2 bucket create recuento-fotos

# 4. Antibots: crea un widget Turnstile en el panel de Cloudflare (Turnstile > Add widget, modo "Managed"),
#    pon la clave pública en TURNSTILE_SITEKEY de wrangler.toml y la secreta así:
npx wrangler secret put TURNSTILE_SECRET

# 5. Secretos
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # contraseña aleatoria: guárdala en tu gestor
npx wrangler secret put ADMIN_TOKEN   # pega esa contraseña (mínimo 32 caracteres)
npx wrangler secret put SAL_IP        # cualquier texto aleatorio largo

# 6. Publicar
npx wrangler deploy

# 7. Lectura automática (Workers AI): para algunos modelos de Meta hay que aceptar su licencia una vez por cuenta. Desde el panel, en la consola
#    del navegador, o con curl (ver "Lectura automática" más abajo):
#    POST https://tu-dominio/admin/api/aceptar_licencia_ia
```

Después, en el panel de Cloudflare:
- **Cloudflare Access para el panel (obligatorio; sin esto el panel no abre fuera del modo pruebas):**
  1. Zero Trust > Settings: elige el nombre de tu equipo (por ejemplo `recuentociudadano`). Plan Free.
  2. Zero Trust > Access > Applications > Add an application > Self-hosted. Dominio `recuentociudadano.es`, ruta `admin`
     (cubre `/admin/` y `/admin/api/`). Política: Allow, Include > Emails > tu correo. Método de acceso: código por correo
     (One-time PIN).
  3. Copia el "Application Audience (AUD) Tag" de la aplicación y rellena en `wrangler.toml` `ACCESS_TEAM`
     (el nombre del equipo), `ACCESS_AUD` y `ACCESS_EMAIL`. Vuelve a publicar con `npx wrangler deploy`.
  4. Resultado: para entrar al panel hacen falta dos llaves, el código que llega a tu correo y la contraseña `ADMIN_TOKEN`.
     El Worker además comprueba la firma de Access, así que aunque alguien se saltara la pantalla de Access, no entra.
- **Dominio propio:** Workers > recuento-ciudadano > Settings > Domains & Routes.
- **Límite de peticiones (recomendado):** Security > WAF > Rate limiting rules: por ejemplo, 30 peticiones por minuto
  y por IP a `/api/envio`. Es una segunda barrera además de la del propio Worker.

## Antes del día D

1. **Candidaturas del 29N: ya cargadas.** Son las 534 proclamadas al Congreso (BOE núm. 273, de 3/11/2026, con la
   corrección del BOE núm. 278), en el orden en que aparecen en el acta. Las 21 no proclamadas están excluidas.
   Están en `scripts/ref/candidaturas_29N.csv`, y `convertir_interior.py` las usa automáticamente.
2. **Mesas: ya cargadas.** Es la relación definitiva de mesas y locales del 29N publicada por el INE
   (`elecgen2026_mesas_y_locales.xlsx`): 61.033 mesas de las 52 provincias, cada una con su colegio y su dirección. Cuadra
   provincia a provincia con la tabla del INE y no tiene ningún código repetido. Hay 2.969 mesas que no existían en el 23J.
   - El censo de referencia de cada mesa (solo para avisar si los electores del acta no cuadran) sale del 23J. Las mesas
     nuevas no lo tienen y no se avisa.
   - Si el INE publicara una versión corregida del Excel, regenera los datos:
     ```bash
     python3 scripts/mesas_desde_ine.py elecgen2026_mesas_y_locales.xlsx
     python3 scripts/convertir_interior.py 02202307_MESA.zip        # y vuelve a cargar sql/01_mesas.sql
     ```
   - Por si alguien no encuentra su mesa (un error suyo o un cambio de última hora), sigue existiendo **"Mi mesa no
     aparece"**: el envío entra como mesa nueva y no cuenta hasta que la revises en el panel.
3. **Simulacro y prueba de carga** con `MODO_PRUEBAS` activado (ver "Horarios" y "Pruebas").
4. **Antes de abrir, en este orden:**
   1. Con `MODO_PRUEBAS` todavía activado, entra en el panel y pulsa **Vaciar datos de prueba** (te pedirá escribir
      VACIAR). Borra envíos, fotos, mesas nuevas creadas en las pruebas, decisiones y resultados publicados.
   2. Quita `MODO_PRUEBAS` de `wrangler.toml` y vuelve a publicar con `npx wrangler deploy`. Desde ese momento el botón
      de vaciar deja de funcionar, para que nadie pueda borrar datos reales.
   3. Revisa que Turnstile usa tus claves reales (no las de prueba) y que `MAX_ENVIOS_IP_10MIN` ha vuelto a su valor.

## Horarios (wrangler.toml)

- `ABRE`: a partir de esta hora se aceptan envíos (20:00 del 29N, cierre en la península). Antes, la web
  muestra la cuenta atrás y un modo práctica que no envía nada.
- `TOTALES_DESDE`: a partir de esta hora se muestran totales de votos (21:00, cierre en Canarias).
- `MODO_PRUEBAS = "1"`: abre los envíos ya, muestra los totales y permite vaciar los datos desde el panel. En local va
  en `.dev.vars`; en el despliegue, añádelo dentro de `[vars]` en `wrangler.toml` y publica. **Quítalo antes del día D.**

## Reglas de verificación

Un acta que no cuadra (votantes ≠ candidaturas + blanco + nulos, o más votantes que electores) **no se puede enviar**:
la web no deja y el servidor la rechaza.

- **Verificada:** al menos dos envíos con las mismas cifras desde dispositivos distintos. No se exige
  que vengan de IP distintas, porque las operadoras móviles hacen que miles de personas compartan IP. Salvaguarda: si
  todas las fotos coincidentes vienen de la misma IP y esa IP ha enviado actas de muchas mesas en una hora
  (`MAX_MESAS_RED_HORA`, 8 por defecto), cuentan como una sola fuente.
- **Pendiente:** un solo envío. Se muestra, pero no cuenta en los totales.
- **Mi mesa no aparece:** como mucho una mesa nueva por navegador cada `MINUTOS_MESA_NUEVA` minutos (10) y
  `MAX_MESAS_NUEVAS_IP_HORA` (10) por conexión y hora. Varias fotos de la misma mesa nueva cuentan como una.
- **En conflicto:** envíos válidos con cifras distintas. Va a la cola del panel. Una versión distinta solo abre un
  conflicto si tiene peso: la envían al menos dos navegadores desde dos redes distintas, o la lectura automática de su foto
  ve exactamente esas cifras. Si una mesa ya está verificada y llega un único envío con otras cifras, la mesa sigue
  verificada; ese envío se ve en la ficha, no cuenta ni se publica su foto, y aparece en la cola del panel
  **Verificadas con otra versión**. Así un envío suelto, por error o a propósito, no quita la verificación a una mesa.
- **En revisión:** la mesa es nueva ("Mi mesa no aparece") o el envío tiene alertas (foto
  anterior al cierre, muchas mesas desde el mismo dispositivo —`MAX_MESAS_DISPOSITIVO_30MIN`: a partir de la 21.ª mesa
  distinta en media hora—, o la lectura automática dice que no es un acta). No cuenta hasta que lo revises.
  (El servidor aún admite una comprobación de distancia al colegio, `DISTANCIA_MAX_METROS`, pero la lista oficial de
  mesas no trae coordenadas de los colegios y el formulario ya no pide la ubicación, así que no se aplica.)
- **Validada:** has marcado un envío como válido en el panel; manda sobre lo demás. En una mesa validada solo se publican
  las fotos validadas o aprobadas en el panel: las que lleguen después no salen solas, aunque traigan las mismas cifras.

**Qué fotos son públicas.** Una foto solo se muestra cuando su mesa está verificada (y la foto coincide con la
versión verificada) o cuando la has validado tú. Las de mesas pendientes, en conflicto o en revisión no se ven: en la
ficha aparece el envío con sus cifras y el aviso "se publicará cuando otra persona envíe la misma acta". Así nadie puede
publicar una imagen cualquiera subiéndola una vez. Tú las ves todas en el panel.

**Foto de la galería (`GALERIA`).** Normalmente el botón del formulario abre directamente la cámara del móvil. Con
`GALERIA = "1"` aparece además el botón «¿Ya tienes la foto hecha? Súbela desde la galería», para quien hizo la foto y
no la envió en el momento. Esos envíos llevan la marca «galeria» (visible en la ficha de la mesa y en el panel) y cuentan
igual que los demás. La web pide subir solo fotos propias: una misma foto reenviada a otra persona y subida dos veces no
sería una comprobación independiente. En la versión pública viene apagado (`"0"`); para encenderlo basta cambiar el
valor en `wrangler.toml` y publicar.

**Tamaño de la foto.** La web reduce cada foto a 1600 px de ancho (y como mucho el doble de alto). El servidor lee el
tamaño en la cabecera del archivo antes de abrir la imagen y rechaza las de más de 6 megapíxeles o 4000 px de lado:
abrir una imagen enorme gastaría más memoria de la que tiene y harían fallar a la vez los envíos de otras personas. Los
límites de envíos por conexión y navegador también se comprueban antes de abrirla.

**Comprobaciones de la foto.** Al recibirla, el servidor mira que la zona de nombres esté tapada (la web la tapa siempre;
esto pilla a quien se salta la web) y que la imagen parezca papel (sin mucho color ni tonos de piel). Antes de medir los
colores corrige el tono de la luz (equilibrio de blancos), para que un acta fotografiada con luz cálida no parezca otra
cosa. Si falla algo, la foto queda en **cuarentena**: no se publica nunca aunque la mesa esté verificada, y va a la cola "Fotos sospechosas".

**Lectura automática (Workers AI, `LECTURA_IA = "1"`).** Un modelo de visión lee cada foto: cifras, si es un acta y si es
inapropiada. Sirve para tres cosas:
- El formulario **no** muestra lo que se lee en la foto. Las fotos se leen solo cuando se envían: la lectura a petición (`/api/leer`) solo
  existe en la versión de pruebas, para comparar modelos, así que nadie puede gastar el cupo de lecturas sin enviar nada. Se probó a enseñar la lectura debajo de cada casilla, con su
  fiabilidad (letra y número), pero con actas escritas a mano el modelo a veces desplazaba las cifras de una fila a otra
  y aun así parecía seguro: una casilla bien copiada podía salir marcada y animar a «corregirla» con una cifra errónea
  (y si dos personas lo hicieran, la mesa se verificaría con cifras falsas). La lectura se hace en el servidor con cada
  foto enviada. El modelo copia tal cual las palabras de la columna «En letra» y el servidor las convierte en cifra
  (castellano, valenciano/catalán y gallego); la fiabilidad es **alta** si coinciden con la cifra en número, **media**
  si solo hay una y **baja** si no coinciden, y si lo leído no cuadra ninguna candidatura se da por fiable.
- En el panel: en cada versión de una mesa en conflicto te dice si sus cifras coinciden con lo que se lee en sus fotos.
- Si dice que no es un acta o que es inapropiada: cuarentena, y además el envío no cuenta para verificar.
**Solo se lee lo que aporta.** En cuanto una mesa está verificada (o validada por ti), las fotos nuevas de esa mesa no
se leen: quedan **en espera**, sin publicar, y sus cifras cuentan igual. Las revisas tú cuando quieras en la cola
**Fotos en espera** del panel (las más antiguas primero): Aprobar la publica, Retirar la quita, Leer con IA gasta una
lectura. Si llega una foto con otras cifras, la mesa pasa a conflicto y entonces sí se leen sus fotos. Antes de
verificarse, como mucho `FOTOS_LEIDAS_POR_VERSION` fotos (3) con las mismas cifras se leen, por si llegan muchas a la
vez. El formulario tampoco gasta lectura en mesas verificadas. Así todo el cupo va a mesas sin verificar.

**Ninguna foto se publica sin lectura automática o revisión manual.** Mientras una foto no se ha leído, no se publica
(sus cifras cuentan igual). El cron lee hasta `IA_POR_MINUTO` (300) por minuto, `IA_PARALELO` (50) a la vez, primero las de
mesas verificadas (son las que se publicarían), y va aparte del recálculo del mapa: una lectura lenta no retrasa los
resultados. Si el servicio de lectura está saturado, la foto vuelve a la lista sin gastar ningún intento ni nada del tope. El tope se mira una vez por tarea: si ya se ha alcanzado, las fotos pasan de golpe a la cola de revisión manual, sin leerlas una a una. Antes de leer cada foto
la marca como «leyendo», para que dos tareas que coincidan en el tiempo no la lean dos veces. Si el modelo contesta algo
que no se puede leer, se vuelve a intentar en los minutos siguientes, hasta 6 veces; después, o si se llega al tope de
lecturas, la foto queda en la cola **Fotos aún sin leer** del panel para aprobarla a mano (las fotos de mesas verificadas
que esperan lectura también salen ahí). Modelo: Llama 4 Scout
(`@cf/meta/llama-4-scout-17b-16e-instruct`), elegido tras compararlo con otros modelos de visión de Workers AI sobre actas
reales: es el que mejor lee las cifras manuscritas. Coste: Workers AI regala 10.000 "neuronas" al día (unas 120 fotos) y
después cobra unos 0,0009 $ por foto (unas 80 neuronas; reducir la foto no lo abarata con este modelo). **Red de seguridad:**
`MAX_LECTURAS_IA` (170.000 en la versión pública, unos 150 $ como máximo; con 40.000 mesas se esperan unas 88.000 lecturas, ≈ 77 $). Al llegar, se dejan de hacer lecturas: la web sigue
igual, sin sugerencias, y las fotos de mesas verificadas esperan en la cola **Fotos aún sin leer** del panel. El tope cuenta
solo las lecturas hechas: si el servicio no llega a leer una foto (no se cobra), no se descuenta. Con `LECTURA_IA = "0"` el coste es cero. El panel
muestra cuántas lecturas se llevan. Workers AI tiene límites de peticiones por minuto: en el pico, algunas personas no
verán el amarillo y sus fotos tardarán más en publicarse; las cifras cuentan igual.
La lectura de manuscritos no es perfecta: es una ayuda, no decide nada. Hay que probarla con actas reales nada más desplegar.

**Antibots (Turnstile).** Se pide un «pase» antibots al leer la foto en el formulario, al enviar y al denunciar. Cada
pase vale para una sola petición; la web pide el siguiente sola y normalmente no se ve nada.

**Reintentos.** Si se corta la conexión al enviar, la web reintenta con los mismos datos. Si el primer intento sí había
llegado, el servidor reconoce la foto (misma huella) y contesta como un envío correcto, sin duplicarlo.

**Denuncias.** Las fotos públicas tienen un botón "Denunciar foto". Si la denuncian desde `DENUNCIAS_OCULTAR` redes
distintas (2 por defecto), se oculta al momento (en menos de 5 minutos deja de verse en todas partes) y pasa a la cola
"Fotos sospechosas". Apruébala para volver a publicarla (después ya no se oculta por denuncias) o retírala.

Nada se borra: las invalidadas siguen en la ficha con el motivo, sin imagen, y cada decisión queda en
`/api/public/decisiones.json`.

**Registro encadenado.** Cada decisión del registro lleva una `huella` (SHA-256) calculada con la huella de la decisión
anterior y sus propios datos, y la `huella` de arriba del archivo resume el registro completo. Si alguien cambiara o
borrara una decisión antigua en la base de datos, cambiarían todas las huellas desde ese punto y ya no coincidirían con
las publicadas antes.

Esto solo protege si existen copias del registro guardadas fuera de esta web, con su fecha. No hace falta pedir permiso
a nadie para hacerlas: cualquiera puede descargar `https://recuentociudadano.es/api/public/decisiones.json` cuando quiera,
o archivarlo en la Wayback Machine (`https://web.archive.org/save/https://recuentociudadano.es/api/public/decisiones.json`),
donde queda una copia fechada que nadie del proyecto puede modificar. Más adelante, el programa de comprobación dice si
todo lo que había en esa copia sigue igual:

```
python3 scripts/verificar_registro.py                                   # descarga el registro y recalcula las huellas
python3 scripts/verificar_registro.py decisiones.json --huella HUELLA   # comprueba que una huella publicada sigue ahí
python3 scripts/verificar_registro.py URL_O_ARCHIVO --anterior COPIA    # compara con una copia guardada antes
```

El archivo solo se regenera cuando hay decisiones nuevas. Los envíos de cada mesa (huella de la foto, cifras, hora y
estado) están en `/api/public/prov/PP.json`, así que cualquiera puede rehacer los totales sin depender de esta web.

## Panel de validación

Entra en `https://tu-dominio/admin/`: primero el código de Cloudflare Access que llega a tu correo, después la contraseña
`ADMIN_TOKEN`. Hay varias colas:

- **Mesas por revisar** (conflictos y avisos), revisión **por mesa**: las fotos de la mesa agrupadas por versión de
  cifras, una tabla que compara las versiones (las diferencias en naranja) y la **versión sugerida**: la que envían más
  personas distintas; si empatan, la que mejor coincide con lo que se lee en sus fotos. Si en las fotos de una versión
  se lee otra cosa, te lo dice campo por campo. Un clic en **Esta es la buena** valida esa versión e invalida el resto.
  Las opciones por foto (validar, invalidar, reasignar) siguen disponibles dentro de cada versión.
- **Fotos aún sin leer:** fotos de mesas verificadas que se publicarían, pero que la lectura automática aún no ha
  podido leer (servicio saturado, varios fallos o tope alcanzado). **Aprobar foto** la publica. La lista se actualiza
  sola cada 30 segundos: cuando la lectura automática lee una foto, sale de aquí (y si la marca, pasa a "Fotos sospechosas").
- **Fotos en espera** (sin prioridad): fotos de mesas ya verificadas que no se han leído, para revisar a mano en las
  horas o días siguientes.
- **Fotos sospechosas**, revisión **por foto**: cuarentena (nombres sin tapar, no parece un acta, la IA la marca) y
  denunciadas. **Aprobar foto** la publica sin tocar las cifras; **Retirar** la quita de la web y de las cuentas.
  Si el único problema es que se ven nombres, **Tapar nombres y aprobar** abre la foto para taparlos con el ratón: se
  publica la versión tapada (la original se sobrescribe) y la nueva huella queda en el registro público de decisiones.
  El botón **Tapar nombres** está también en cualquier foto de la vista por mesa (incluidas las ya publicadas) y en las
  fotos en espera. Una foto con nombres sin tapar no cuenta para verificar la mesa hasta que se tapa.

- **Mesas nuevas por confirmar:** las que alguien ha enviado con "Mi mesa no aparece". Mira la cabecera del acta en
  la foto y elige:
  - **Confirmar como mesa real**, si la mesa existe tal cual (es una de las nuevas del 29N). Sus fotos pasan a contar.
  - **Reasignar** cada foto a la mesa correcta, si la persona se equivocó. Tienes la lista de mesas del municipio
    como ayuda. Si la mesa nueva se queda sin fotos, desaparece.

La reasignación sirve para cualquier foto, no solo para mesas nuevas, pero solo dentro de la misma provincia, porque
las candidaturas cambian de una a otra. Cada reasignación y confirmación queda en el registro público de decisiones.

**Descargar muestra de fotos** baja un ZIP con fotos elegidas al azar (el número se pide al pulsar; 80 por defecto),
más hasta 60 retiradas y 40 en cuarentena, y un `indice.csv` con el grupo, la mesa, el estado, el motivo y los avisos de
cada una. El nombre de cada archivo empieza por su grupo (`azar_`, `retirada_ilegible_`, `cuarentena_`…). Sirve para
estudiar cómo salen las fotos reales y mejorar la ayuda para hacerlas. Quedan fuera las fotos denunciadas, las que la
lectura automática marca como inapropiadas o como «no es un acta» y las retiradas por contenido inapropiado, por mostrar
datos personales o por no ser un acta. El ZIP no lleva ningún dato de quien envió las fotos, pero las que están en
cuarentena pueden mostrar nombres sin tapar: no deben publicarse ni subirse al repositorio. El ZIP lo arma el
navegador del panel, foto a foto, para que el servidor no tenga que juntarlas en memoria.

## Mapa y resultados

En Resultados hay un mapa de España por provincias y, dentro de cada provincia, uno por municipios, con dos modos:
**Cobertura** (porcentaje de mesas verificadas) y **Más votado** (partido con más votos en las mesas verificadas, que se
activa a la vez que los totales, cuando cierran los colegios de Canarias). Cada provincia muestra sus votos provisionales
con el número de mesas en que se basan y el aviso de que no es una estimación. No se calculan escaños: con pocas mesas
el reparto saldría sesgado y se leería como una predicción. Los contornos salen de `es-atlas` (IGN, códigos INE);
para regenerarlos: `node scripts/mapas.mjs`.

## Asistente de cámara

Con `ASISTENTE = "1"` el formulario ofrece «Hacer la foto con ayuda»: la cámara se abre dentro de la página y la foto
solo se hace cuando se reconoce el acta entera. Todo se calcula en el móvil (`public/asistente/`); el servidor recibe
la foto final como siempre. La cámara normal sigue disponible como segunda opción.

- `detector.js` busca la hoja de dos maneras: por el recuadro de la rejilla (sus cuatro bordes son líneas impresas y
  en él empiezan y acaban las filas; como su sitio en el acta es conocido, de ahí salen las esquinas del papel), que
  funciona con cualquier fondo, también blanco; y, si no sale, por el papel (zona clara y poco coloreada). Si lo que se
  sale de la imagen es solo el margen en blanco del papel, el acta se da por entera. Después la endereza con la forma de un A4 y
  comprueba que tiene la rejilla de candidaturas: muchas líneas horizontales en la mitad derecha que llegan casi al
  pie. No depende de la altura de las filas ni del número de candidaturas. También decide si el acta está del revés o
  de lado, y avisa si sale borrosa o con un reflejo sobre las cifras.
- `asistente.js` es la pantalla de la cámara: un mensaje dice qué corregir (acercarse, alejarse hasta ver las cuatro
  esquinas, ponerse de frente…) y sobre la hoja se dibuja la silueta del acta (cabecera, recuadros, rejilla y, sombreada,
  la zona que se va a tapar): amarilla y parpadeando mientras se comprueba, verde cuando todo encaja. Con el acta
  reconocida y quieta unos instantes, la foto se hace sola. A los 15 segundos aparece «Hacer la foto igualmente».
- Para que el dibujo siga a la cámara sin retraso, la hoja se busca en cada fotograma con una imagen pequeña (240 px),
  y la comprobación de la rejilla, la nitidez y los reflejos (con una imagen de 1280 px) se hace en segundo plano
  (`trabajador.js`, un Web Worker). La silueta se mueve suavemente hacia su sitio.
- La cámara normal del formulario no pide permiso porque es la aplicación de cámara del móvil la que hace la foto y
  se la pasa a la página; el asistente sí lo pide porque muestra la imagen de la cámara dentro de la página.
- La foto enderezada es exactamente el acta, así que la zona fija (`ZONAS_DIFUMINADO`) cae justo sobre la columna de
  nombres y firmas. Además se tapa el pie del acta, por debajo de la frase final. En las provincias cuya acta lleva
  «EL/LA PRESIDENTE/A» arriba a la izquierda (`PROVINCIAS_PRESIDENCIA_ARRIBA` en `asistente.js`) se tapa también esa
  parte de la columna.
- Las fotos llevan la marca `asistente` o, si se hicieron sin reconocer el acta, `asistente_sin_reconocer`. Cuentan igual.
- Con el asistente activado, las fotos hechas con la cámara normal o elegidas de la galería también se enderezan
  (`prepararFoto` en `asistente.js`): se busca el acta por la rejilla y por el papel, se prueba también del revés y
  tumbada, y solo se acepta si, una vez enderezada, la rejilla de candidaturas queda justo en su sitio y el acta está
  derecha. Entonces se tapa solo la columna de nombres y firmas ajustada a la rejilla, y el envío lleva `enderezada`
  para que el servidor compruebe esa zona. Si no se reconoce, la foto se queda como estaba, con la zona fija.
- Prueba automática: `python3 test/asistente_test.py`, con el servidor arrancado con `--var ASISTENTE:1` y ffmpeg
  instalado. Fabrica un vídeo que hace de cámara a partir de la foto de prueba.

## Privacidad

No se guarda la IP en claro (solo un hash con sal), ni nombre, correo o teléfono. La columna de nombres y firmas
del acta se tapa automáticamente en el móvil antes de subir (zona calibrada con actas del Congreso del 23J en
`ZONAS_DIFUMINADO`), y la persona puede tapar más zonas a mano. La foto con nombres nunca llega al servidor.

## Pruebas

```bash
# En local: copia .dev.vars.example como .dev.vars y pon una foto de un acta real en test/acta.jpg (no se incluye)
npx wrangler d1 execute recuento --local --file schema.sql   # y después los tres ficheros de sql/, en orden
test/servidor_local.sh          # Workers AI no funciona en local: simula la lectura automática
python3 test/api_test.py        # 63 comprobaciones de extremo a extremo con un acta real
python3 test/poblar_demo.py     # opcional: llena varias provincias de envíos para ver el mapa
python3 test/ui_test.py         # recorre la web en el móvil con "Mi mesa no aparece" y un acta real
python3 test/panel_test.py      # recorre el panel: colas, registro de decisiones, abrir y reabrir una mesa (después de api_test)
```

**Prueba de carga contra el despliegue real** (antes del día D, con `MODO_PRUEBAS = "1"`):
- Pon temporalmente la clave secreta de prueba de Turnstile, que siempre acepta: `1x0000000000000000000000000000000AA`.
- Sube temporalmente `MAX_ENVIOS_IP_10MIN` a `1000000`, porque todo el tráfico de k6 sale de tu IP (el valor normal es 300).
- Copia una foto de acta como `test/acta_prueba.jpg` y ejecuta `k6 run -e BASE=https://tu-dominio test/carga_k6.js`.
- Después, vacía los datos desde el panel y deja todo como estaba (ver "Antes de abrir").

## «Me apunto»: personas que irán a fotografiar un colegio

Hasta que se abren los envíos (domingo a las 20:00, `APUNTARSE_HASTA`), cualquiera puede apuntarse a un colegio electoral
para decir que irá a fotografiar sus actas. Sirve para ver qué colegios tienen ya a alguien y cuáles siguen esperando.

- **Colegio = local de votación**, no sección: un local puede tener mesas de varias secciones y alguna sección tiene mesas en
  dos locales. Las mesas se agrupan por municipio, nombre del local y calle (sin número: algunos locales figuran con dos portales). El colegio se identifica por el código de su
  primera mesa. La lista de la web (`public/data/colegios/PP.json` y `resumen.json`, con el total por provincia) se prepara
  con `python3 scripts/colegios.py`; el servidor agrupa igual a partir de la tabla `mesas`.
- **Buscar:** provincia y municipio; después, nombre del colegio o calle, o distrito y sección. Con hasta 30 colegios en el
  municipio la lista sale entera. Al elegir un colegio se proponen los cercanos que aún no tienen a nadie (posición aproximada
  del panal «Por zonas», con preferencia por el mismo distrito).
- **Sin datos personales:** se guardan el colegio, la hora, el identificador del navegador y la huella de la conexión. Se
  entrega un código de 6 caracteres (sin 0/O ni 1/I; unos 1.070 millones de combinaciones) para cancelar. El navegador lo
  guarda en `localStorage` (`rc-apuntados`) para poder cancelar sin apuntarlo.
- **Límites:** un colegio por navegador cada 15 minutos (`MINUTOS_ENTRE_APUNTADOS`), 30 reservas por conexión y hora
  (`MAX_APUNTADOS_IP_HORA`), 20 intentos de cancelar por conexión cada 10 minutos (`MAX_CANCELAR_IP_10MIN`) y antibots en
  apuntarse y cancelar.
- **Publicación:** el cron rehace cada minuto `public/apuntados/PP.json` (personas por colegio) y `public/apuntados.json`
  (resumen) solo si hay cambios. Se ven en la portada (una línea con el total), en el mapa de la propia sección «Me apunto» (España por provincias y, al elegir provincia, por municipios; tocar uno abre sus colegios) y en la ficha de cada mesa. Hasta el domingo a las 18:00 la portada invita sobre todo a apuntarse.
- Las tablas (`apuntados`, `apuntados_cambios`, `intentos_cancelar`) se crean solas la primera vez; también están en
  `schema.sql` y en `sql/cambios/2026-11-26_apuntados.sql`. En pruebas, el panel tiene «Inventar apuntados (pruebas)».

## Vista «Por zonas» del panal de mesas

Al abrir un municipio en Resultados se ve un panal con un hexágono por mesa. En la vista «Por zonas» el panal tiene la
forma del municipio y cada mesa está en la zona de su sección censal; en «Agrupadas», las verificadas se juntan en el
centro. Las posiciones de «Por zonas» están precalculadas en `public/data/zonas/PP.json` con
`scripts/zonas.py`, a partir de la cartografía de secciones censales del INE (no incluida por su tamaño; se descarga en
https://ine.es/dyngs/DAB/index.htm?cid=1389). Si cambian las listas de mesas, hay que volver a ejecutarlo:

```
pip install pyshp shapely numpy
python3 scripts/zonas.py RUTA/SECC_CE_20260101
```

## Comparación con el dato oficial de Interior

La web compara las cifras de las actas con las que publica el Ministerio del Interior: en la ficha de cada mesa
(acta, dato oficial y diferencia, en votos y en puntos sobre votos válidos) y en la página de cada provincia
(mesas comparadas, de mayor a menor diferencia, sin valorar a quién afecta). Solo se muestra cuando ya se
publican las cifras (a partir de las 21:00 del día de la votación).

- **Por sección censal.** Mientras no haya ficheros públicos por mesa, se pueden cargar los resultados
  provisionales por mesa sumados por sección censal. Se comparan mesa a mesa las secciones con una sola mesa
  (unas 15.000 de las 36.761) y se compara la suma de las secciones que tienen todas sus mesas verificadas.
  Se convierten con:

      python3 scripts/oficial_desde_secciones.py CARPETA_CON_LOS_PP.json

  (el formato de entrada está explicado al principio del script) y se cargan desde el panel igual que el resto.
- **Después.** Interior publica el resultado de cada mesa en el área de descargas de Infoelectoral (ZIP «MESA»
  del Congreso). Se convierte con:

      python3 scripts/oficial_desde_interior.py 02202611_MESA.zip

  y se cargan los archivos de la carpeta `oficial/` desde el panel, con «Cargar dato oficial…».
- **Voto CERA.** El voto desde el extranjero no se suma a ninguna mesa (en los ficheros es el municipio 999),
  así que no explica diferencias en una mesa.

### Pestaña «Discrepancias»

El servidor compara las actas verificadas (dos fuentes) o validadas a mano con el dato oficial, sección a sección (o mesa
a mesa cuando haya dato por mesa), y publica el resultado en `/api/public/discrepancias.json` (cuenta de España y de
cada provincia) y `/api/public/discrepancias/PP.json` (cada caso, con las cifras de las actas, las oficiales y la resta).
Se recalcula al cargar un dato oficial y cada vez que cambia el estado de alguna mesa de la provincia. Hay cuatro
resultados (función `clasificar` de `src/worker.js`):

- **No coincide**: están todas las actas de la sección y alguna cifra es distinta.
- **No cuadra**: faltan actas, pero las que hay ya superan al dato oficial en alguna cifra.
- **Por completar**: faltan actas y la resta es posible; la resta es lo que deberían sumar las mesas que faltan.
- **Coincide**: están todas las actas y todas las cifras son iguales.

Los «votos de diferencia» cuentan nulos, blanco y candidaturas: un voto que pasa de una candidatura a otra cuenta uno.
En el panel, la cola «Pendientes» se ordena por lo que aporta revisar cada mesa frente al dato oficial (primero las que
completarían su sección y no coincidirían) y muestra lo que debería decir el acta según el dato oficial, cuando se puede
saber. Validar sigue siendo comprobar la foto.

El dato oficial se guarda por provincia en R2 (`public/oficial/PP.json`) y se sirve en `/api/public/oficial/PP.json`.
El formato está descrito en `src/worker.js` (función `limpiarOficial`). En la versión de pruebas, el botón
«Inventar dato oficial (pruebas)» del panel crea uno a partir de las actas verificadas, con algunas diferencias.
