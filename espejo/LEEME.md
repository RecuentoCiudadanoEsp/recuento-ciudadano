# Espejo

Segunda entrada a la web, alojada en Vercel, para cuando los bloqueos de direcciones de Cloudflare
(durante los partidos de fútbol) impiden cargar la dirección principal desde algunos operadores.

No guarda nada: reenvía cada petición a la web de verdad y devuelve su respuesta. Añade la IP real de
quien visita y una clave secreta, para que los límites antiabuso sigan contando por persona.

## Puesta en marcha

1. En Vercel, crear un proyecto nuevo a partir de este repositorio y, en «Root Directory», elegir `espejo`.
2. En el proyecto de Vercel, «Settings → Environment Variables»:
   - `DESTINO`: la dirección workers.dev de la web pública (sin barra al final).
   - `ESPEJO_CLAVE`: una clave larga y aleatoria (40 caracteres, por ejemplo).
3. En Cloudflare, en el Worker de la web pública, añadir el secreto `ESPEJO_CLAVE` con la misma clave.
4. En Vercel, «Settings → Domains»: añadir el subdominio del espejo. En las DNS de Cloudflare, crear el
   registro que indique Vercel con la nube en gris («Solo DNS»), para que no pase por Cloudflare.
5. En Turnstile, añadir el subdominio del espejo a la lista de dominios permitidos.

Sin el secreto `ESPEJO_CLAVE` en la web, el espejo funciona igual, pero todos los envíos que pasen por él
contarían como si vinieran de la misma conexión.
