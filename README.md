# Portfolio móvil

Aplicación web instalable para el móvil, compañera simplificada del escritorio
[Portfolio Performance](https://www.portfolio-performance.info/) 0.91. Lee y escribe tus ficheros `.portfolio`
de Dropbox. No tiene servidor: todo ocurre en el navegador.

## Qué hace y qué no

Hace:

- Abre los ficheros `.portfolio` binarios que elijas en tu Dropbox, con contraseña (cada uno la suya) o sin ella,
  y los guarda en el mismo formato en el que estaban.
- **Inicio**: total, ganancia y rentabilidad por periodo, posiciones con su peso en el total y saldos de las cuentas.
  Al tocar la gráfica se lee lo ganado hasta ese día; el total es siempre el actual.
- **Comparar**: la rentabilidad de la cartera frente a otros valores del fichero, o solo su ganancia en dinero.
- **Añadir**: una compra o una venta, que se guarda en el propio fichero.

No hace:

- No crea valores, cuentas ni carteras, ni edita o borra movimientos.
- No registra dividendos, ingresos, traspasos ni otros tipos de movimiento.
- No descarga cotizaciones: usa las que el escritorio guardó en el fichero.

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

## Probarla

Hacen falta Node.js y [pnpm](https://pnpm.io/es/installation).

```sh
pnpm install
pnpm dev
```

Abre `http://localhost:5173/`.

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

Pasa las comprobaciones, construye y publica. Indica siempre la cuenta y la sesión: así no publica en la que esté
abierta por defecto en el ordenador, que puede ser de otro proyecto.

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

La App key queda escrita en los ficheros construidos: identifica a la aplicación, no da acceso a tu Dropbox.

En el móvil no sirve abrir `http://<IP del ordenador>:5173`: el navegador solo permite el cifrado que necesita la
aplicación en HTTPS (o en `localhost`).

## Instalarla en el móvil

Abre la dirección HTTPS y:

- **Android (Chrome)**: menú ⋮ → **Instalar aplicación** (o **Añadir a pantalla de inicio**).
- **iPhone (Safari)**: botón compartir → **Añadir a pantalla de inicio**.

Las versiones nuevas se descargan solas al abrir la aplicación o al volver a ella. Cuando hay una, un aviso permite
instalarla en el momento; si no, se aplica la siguiente vez que la abres tras cerrarla del todo. **Acerca de** muestra la
versión instalada.

## Recuperar una versión anterior de un fichero

Dropbox guarda el historial: en [dropbox.com](https://www.dropbox.com), busca el fichero, abre su menú **···** →
**Historial de versiones** y restaura la que quieras. El tiempo que se conservan depende de tu plan.

## Comprobaciones

```sh
pnpm exec playwright install chromium  # solo la primera vez
pnpm check                             # tipos, pruebas, build y la prueba de extremo a extremo
pnpm test:desktop                      # el núcleo del escritorio lee lo que escribe la aplicación
pnpm oracle fixtures                   # regenera los datos de prueba con el núcleo del escritorio
pnpm oracle dump <fichero> <contraseña>
```

`test:desktop` y `oracle` necesitan Docker y el escritorio instalado (`PORTFOLIO_HOME` indica su carpeta
`plugins`).

## Decisiones

- **PWA sin servidor**: no hay nada que mantener ni nadie más por quien pasen tus datos.
- **Acceso a todo Dropbox, no a una carpeta de la aplicación**: los ficheros se quedan donde están. A cambio, el
  token guardado en el móvil podría llegar a todo tu Dropbox; puedes revocarlo con «Desconectar Dropbox» o en
  dropbox.com → Configuración → Aplicaciones conectadas.
- **Se guarda en el fichero real, añadiendo al final y comprobando la revisión**: lo que ya había no se reescribe,
  y si Dropbox tiene una versión más nueva se recarga y se vuelve a añadir en lugar de pisarla.
- **Precios del fichero**: las cifras coinciden con las que muestra el escritorio.
- **Tipos de cambio elegidos como en el escritorio**: primero los que el fichero guarda como valores (por ejemplo
  un «EUR/USD»), combinados con los del BCE y con los fijos del escritorio (dirham, peniques…). Cuando no hay
  ninguno, la aplicación lo dice en lugar de tomar un 1. Un valor de tipo de cambio sin precios, como uno recién
  creado, se ignora.
- **También ficheros sin contraseña**: se abren y se guardan sin cifrar, como estaban. A cambio, los puede leer
  cualquiera que llegue a ellos en tu Dropbox.
- **Los tipos del BCE se guardan en el móvil, por fichero**: el fichero se ve al momento mientras se piden los
  nuevos, y también cuando el BCE no responde, avisando de hasta qué día llegan; solo se guardan los tipos,
  que son públicos.
- **Contraseñas solo en memoria**: no quedan en el móvil; se piden otra vez al abrir.
- **Siempre oscura, también con el móvil en modo claro**: así hay una sola paleta que cuidar. A cambio, a pleno sol se
  lee peor que una clara.
- **Las versiones nuevas se avisan, no se instalan solas**: instalarlas recarga la aplicación, y con ello se pierden las
  contraseñas y el movimiento a medias, que solo están en memoria.
- **La letra va dentro de la aplicación**: funciona sin conexión y no se pide nada a Google.
- **Las fórmulas del escritorio como referencia, comprobadas con su propio núcleo**: así las dos aplicaciones
  dan los mismos números.

## Límites

- Solo ficheros binarios, con o sin contraseña. Los XML, cifrados o no, hay que guardarlos como binario en el
  escritorio (menú Archivo > Guardar como).
- El BCE responde a veces en un instante y a veces tarda casi un minuto, también si se le piden solo unos días. Cada
  petición, que trae el historial completo de las divisas del fichero, se abandona a los 60 segundos: sin tipos ya
  descargados que sirvan para el fichero, este no se abre hasta que el servicio responda.
- Los valores nuevos se crean en el escritorio.
- Un fichero con movimientos en una moneda sin tipo de cambio (ni en el fichero, ni del BCE, ni fijo) no se puede
  abrir; si solo la usan valores o cuentas sin movimientos, se abre, pero no se comparan ni se les añaden
  movimientos aquí.
- Si al actualizar o al guardar resulta que el fichero ya no se puede mostrar, desaparecen sus cifras anteriores
  hasta que se pueda. Sin conexión o si Dropbox falla, se siguen viendo.
- Los ficheros no se suman entre sí.
- Lo que estés rellenando vive en memoria: se pierde si cierras o recargas la aplicación, también al volver a
  conectar con Dropbox cuando la sesión ha caducado.

## Licencia

Aplicación no oficial, sin relación con [Portfolio Performance](https://www.portfolio-performance.info/) ni con sus
autores. No usa su marca ni su icono.

Se distribuye bajo la [Eclipse Public License 1.0](LICENSE), la misma de Portfolio Performance, porque parte de su
código: `src/format/client.proto` es una copia, `src/format/client_pb.ts` se genera a partir de ella, y los cálculos
siguen los del escritorio. Ese código es © Andreas Buchen y colaboradores; el resto, © 2026 Eduard Deza.

Quien la publique en una web abierta la está distribuyendo: tiene que decir ahí cómo conseguir el código fuente. El
aviso de la aplicación enlaza a este repositorio; si la modificas, cambia ese enlace por el de tu versión
(`src/ui/LegalNotice.tsx`). Los avisos de las librerías que lleva dentro, como React, están en `public/licencias.txt`:
hay que actualizarlo a mano al añadir o cambiar una.
