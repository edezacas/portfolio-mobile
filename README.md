# Portfolio móvil

Aplicación web instalable para el móvil, compañera simplificada del escritorio
[Portfolio Performance](https://www.portfolio-performance.info/) 0.91. Lee y escribe tus ficheros `.portfolio`
de Dropbox. Todo ocurre en el navegador, salvo pedir las cotizaciones a Yahoo Finance.

## Qué hace y qué no

Hace:

- Abre los ficheros `.portfolio` binarios que elijas en tu Dropbox, con contraseña (cada uno la suya) o sin ella,
  y los guarda en el mismo formato en el que estaban.
- **Inicio**: total, ganancia y rentabilidad por periodo, posiciones y saldos de las cuentas. Cada posición lleva su
  peso en el total y la rentabilidad (TTWROR) del valor en el periodo. Al tocar la gráfica se lee lo ganado hasta ese
  día; el total es siempre el actual.
- **Posición**, al tocar una: gráfica del precio en el periodo, con tus compras, tus ventas y tu precio medio;
  participaciones, valor, lo ganado en el periodo, lo comprado y todas las transacciones. En los valores de otra moneda,
  las cifras y la gráfica se pueden ver también en ella. Al tocar la gráfica se lee el precio de ese día.
- **Comparar**: la rentabilidad de la cartera frente a otros valores del fichero, o solo su ganancia en dinero.
  La gráfica se puede guardar como imagen PNG, con los nombres y las cifras de la leyenda.
- **Ocultar importes**, con el ojo de la cabecera, para enseñar la pantalla: tapa el patrimonio, las ganancias, lo
  comprado, el precio medio, los saldos, las participaciones y las fechas de las transacciones, también en la imagen
  guardada. Siguen a la vista el peso y la rentabilidad, el precio de mercado en la pantalla de cada posición y las
  cifras del movimiento que estés añadiendo. Se queda como lo dejes al cerrar la aplicación.
- **Añadir**: una compra o una venta, que se guarda en el propio fichero.
- Pone al día los precios de los valores que en el escritorio usan Yahoo Finance, también los días que falten. Solo se
  ven en la aplicación: no se guardan en el fichero.
- Se actualiza sola al abrirla, y al volver a ella si han pasado al menos 5 minutos. **Actualizar**, en el menú, lo hace
  en el momento.

No hace:

- No crea valores, cuentas ni carteras, ni edita o borra movimientos.
- No registra dividendos, ingresos, traspasos ni otros tipos de movimiento.
- No descarga cotizaciones de otras fuentes: para esos valores usa las que el escritorio guardó en el fichero.

**Antes de guardar un movimiento, cierra el fichero en el escritorio.** Si lo tienes abierto y lo guardas allí,
el movimiento añadido en el móvil se pierde. Al volver a abrirlo en el escritorio, el movimiento aparece.

## Crear la aplicación de Dropbox (una sola vez)

1. Entra en la [App Console de Dropbox](https://www.dropbox.com/developers/apps) y pulsa **Create app**.
2. Elige **Scoped access** y después **Full Dropbox**. Ponle un nombre.
3. En la pestaña **Permissions** marca estos tres y pulsa **Submit**:
   - `files.metadata.read`
   - `files.content.read`
   - `files.content.write`
4. En la pestaña **Settings**, en **OAuth 2 → Redirect URIs**, añade, con la barra final:
   - la dirección definitiva de la aplicación, por ejemplo `https://ejemplo.org/portfolio/`
   - `http://localhost:5173/` para probarla en el ordenador
5. Copia la **App key** (no hace falta el *App secret*) en el fichero `.env.local`:

   ```sh
   cp .env.example .env.local
   # VITE_DROPBOX_APP_KEY=tu_app_key
   ```

La App key queda escrita en los ficheros construidos: identifica a la aplicación, no da acceso a tu Dropbox.

El permiso que queda guardado en el móvil sí alcanza a todo tu Dropbox. Para revocarlo, usa **Desconectar Dropbox** en
la aplicación o, en dropbox.com, Configuración → Aplicaciones conectadas.

## Probarla

Hacen falta Node.js y [pnpm](https://pnpm.io/es/installation).

```sh
pnpm install
pnpm dev
```

Abre `http://localhost:5173/` en el propio ordenador. Desde el móvil, con `http://<IP del ordenador>:5173`, no funciona:
el navegador solo permite el cifrado que necesita la aplicación en HTTPS o en `localhost`.

## Publicarla en Cloudflare Workers

Se sirve como ficheros estáticos en `https://app.<subdominio>.workers.dev/`. La primera vez:

1. En la cuenta de Cloudflare, abre **Workers & Pages** y elige el subdominio `workers.dev`. No lo cambies después:
   Dropbox devuelve a esa dirección, y cada móvil guarda allí la conexión y los ficheros elegidos.
2. Con esa cuenta abierta en el navegador, crea una sesión de Wrangler solo para este proyecto y pulsa **Allow**:

   ```sh
   pnpm dlx wrangler@4 auth create portfolio
   ```

3. Escribe en `.env.local` el identificador de la cuenta (`CLOUDFLARE_ACCOUNT_ID`).
4. Añade la dirección, con la barra final, a las **Redirect URIs** de la aplicación de Dropbox.

Para publicar, esa vez y las siguientes:

```sh
pnpm run deploy   # con «run»: `pnpm deploy` es otra cosa
```

## Publicarla en otro alojamiento

```sh
pnpm build
```

Copia el contenido de `dist/` en cualquier alojamiento de ficheros estáticos **con HTTPS**. Si no se sirve desde
la raíz del dominio, indica la ruta, con sus dos barras:

```sh
VITE_BASE=/portfolio/ pnpm build
```

`public/_headers` contiene cabeceras de seguridad que solo entienden Cloudflare y Netlify; en otro alojamiento hay que
configurarlas aparte.

Los precios de Yahoo necesitan además el programa de `worker/`, que Cloudflare ejecuta junto a la aplicación. Sin él, se
usan los del fichero y la aplicación avisa de que no ha podido actualizarlos.

## Instalarla en el móvil

Abre la dirección HTTPS y:

- **Android (Chrome)**: menú ⋮ → **Instalar aplicación** (o **Añadir a pantalla de inicio**).
- **iPhone (Safari)**: botón compartir → **Añadir a pantalla de inicio**.

Las versiones nuevas se descargan solas al abrir la aplicación o al volver a ella. Cuando hay una, un aviso permite
instalarla en el momento; si no, se aplica la siguiente vez que la abres tras cerrarla del todo. **Acerca de** muestra la
versión instalada.

## Abrir los ficheros con la huella

Al escribir la contraseña, marca **Usar la huella la próxima vez**. La casilla solo aparece si el móvil y el navegador lo
permiten. La contraseña queda en el móvil, cifrada con una clave que este solo entrega al comprobar tu huella, tu cara o
lo que uses para desbloquearlo: quien sepa tu PIN también podría abrir los ficheros.

Desde entonces, la aplicación pide la huella al abrirse. Si la cancelas, quedan el botón **Abrir con huella** y la
contraseña.

Para dejar de usarla, menú ⋮ → **Dejar de usar la huella**. Hazlo también si has borrado del móvil la llave de acceso
«Portfolio móvil»: después podrás volver a activarla.

## Recuperar una versión anterior de un fichero

Dropbox guarda el historial: en [dropbox.com](https://www.dropbox.com), busca el fichero, abre su menú **···** →
**Historial de versiones** y restaura la que quieras. El tiempo que se conservan depende de tu plan.

## Límites

- Solo ficheros binarios, con o sin contraseña. Los XML, cifrados o no, hay que guardarlos como binario en el
  escritorio (menú Archivo > Guardar como).
- Los tipos de cambio del BCE pueden tardar hasta un minuto. Mientras tanto se usan los últimos descargados; la primera
  vez que se abre un fichero que los necesita, hay que esperar a que el servicio responda.
- Yahoo no ofrece un servicio oficial de cotizaciones y puede dejar de responder; entonces se usan los últimos precios
  disponibles, con un aviso. Con precios nuevos, las cifras no coinciden con las del escritorio hasta que este actualice
  los suyos.
- Un fichero con movimientos en una moneda sin tipo de cambio (ni en el fichero, ni del BCE, ni fijo) no se puede
  abrir; si solo la usan valores o cuentas sin movimientos, se abre, pero no se comparan ni se les añaden
  movimientos aquí.
- Los ficheros no se suman entre sí.
- Lo que estés rellenando vive en memoria: se pierde si cierras o recargas la aplicación, también al volver a
  conectar con Dropbox cuando la sesión ha caducado.

## Desarrollo

[AGENTS.md](AGENTS.md) explica los comandos, la estructura y lo que conviene saber antes de tocar el código.
[docs/decisions](docs/decisions) recoge el porqué de las decisiones principales. Ambos están en inglés.

## Licencia

Aplicación no oficial, sin relación con [Portfolio Performance](https://www.portfolio-performance.info/) ni con sus
autores. No usa su marca ni su icono.

Se distribuye bajo la [Eclipse Public License 1.0](LICENSE), la misma de Portfolio Performance, porque parte de su
código: `src/format/client.proto` es una copia, `src/format/client_pb.ts` se genera a partir de ella, y los cálculos
siguen los del escritorio. Ese código es © Andreas Buchen y colaboradores; el resto, © 2026 Eduard Deza.

Quien la publique en una web abierta la está distribuyendo: tiene que decir ahí cómo conseguir el código fuente. El
aviso de la aplicación enlaza a este repositorio; si la modificas, cambia ese enlace por el de tu versión
(`src/ui/LegalNotice.tsx`). Los avisos de las librerías que lleva dentro, como React, están en `public/licencias.txt`.
