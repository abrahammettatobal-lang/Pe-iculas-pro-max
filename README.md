# Peñículas Pro Max

Streaming P2P con catálogo YTS + latino (Apibay), puente Node (WebTorrent + Express), transcodificación opcional y subtítulos automáticos. Disponible como **app web** y como **APK Android** autónoma.

## Características

- Catálogo **Populares**, **Solo Español** y búsqueda por género
- **Perfiles de usuario** (hasta 5) con pantalla "¿Quién está viendo?": cada perfil tiene su propia Mi lista, historial, progreso y recomendaciones; perfiles **infantiles** que solo muestran títulos para niños y familia
- Interfaz estilo streaming con banner de película destacada
- Reproducción por magnet / hash con selección de calidad
- Subtítulos del torrent y OpenSubtitles (con API key)
- **Web:** Vite + proxy a Express en `:3001`
- **Android:** motor P2P embebido en el teléfono (`capacitor-nodejs`), sin depender del PC

## Requisitos

### Web / servidor

- Node.js 20+
- npm

### Android (compilar APK)

- Node.js 20+
- [Android Studio](https://developer.android.com/studio) (SDK)
- **JDK 21** (`JAVA_HOME` o instalado en rutas habituales de Windows)
- `ANDROID_HOME` configurado (Android Studio lo hace al instalar el SDK)

## Instalación

```bash
npm install
cp .env.example .env
```

Edita `.env` y añade tu clave de OpenSubtitles (opcional):

```env
OPENSUBTITLES_API_KEY=tu_clave
```

Clave gratuita: [https://www.opensubtitles.com/en/consumers](https://www.opensubtitles.com/en/consumers)

En PowerShell o bash, también puedes exportar la variable antes de arrancar:

```powershell
$env:OPENSUBTITLES_API_KEY="tu_clave_aqui"
npm run dev
```

## Desarrollo (web)

```bash
npm run dev
```


| Servicio        | URL                                            |
| --------------- | ---------------------------------------------- |
| Frontend (Vite) | [http://localhost:5173](http://localhost:5173) |
| API / streaming | [http://localhost:3001](http://localhost:3001) |


**Importante:** abre siempre **[http://localhost:5173](http://localhost:5173)** en el navegador. No uses `:3001` directamente en desarrollo: el frontend necesita el proxy de Vite.

Vite expone la app en la red local (`host: true`). Tras `npm run dev` verás también una URL tipo `http://192.168.x.x:5173` para probar desde el móvil en la misma WiFi.

El proxy solo reenvía rutas `/api/`* al backend. Archivos del frontend como `api-config.js` **no** pasan por el proxy.

## Producción (web)

```bash
npm run build
npm start
```

Sirve la app compilada (`dist/`) y la API en el puerto `PORT` (por defecto `3001`).

Para exponer en internet (VPS, túnel, ngrok), el servidor debe estar en ejecución con `npm start` tras `npm run build`.

## Android (APK)

La app Android funciona **de forma autónoma**: WebTorrent corre en el teléfono vía `capacitor-nodejs`. No hace falta tener el PC encendido.

```bash
npm run android:apk
```

APK generado:

`android/app/build/outputs/apk/debug/app-debug.apk`

Copia el archivo al teléfono e instálalo (activa "orígenes desconocidos" si hace falta).


| Comando                | Descripción                                                |
| ---------------------- | ---------------------------------------------------------- |
| `npm run cap:sync`     | Build web + empaquetar servidor móvil + `cap sync android` |
| `npm run android:open` | Abrir proyecto en Android Studio                           |
| `npm run android:apk`  | Sync + compilar APK debug                                  |


Más detalle en `[android/README.md](android/README.md)`.

**Consejos en el teléfono:**

- Prefiere torrents **MP4 H.264/AAC** (YTS, latino 720p/1080p). MKV puede no reproducirse bien.
- OpenSubtitles automático requiere la clave en el build del servidor embebido (`.env` antes de `cap:sync`).
- Si el motor P2P no arranca, cierra la app por completo y ábrela de nuevo.

## Scripts


| Comando                       | Descripción                             |
| ----------------------------- | --------------------------------------- |
| `npm run dev`                 | Servidor Node + Vite con recarga        |
| `npm run build`               | Compila el frontend en `dist/`          |
| `npm start`                   | Solo servidor Express (producción)      |
| `npm run preview`             | Build + preview local con proxy         |
| `npm run build:mobile-server` | Empaqueta el servidor Node para Android |
| `npm run cap:sync`            | Build + sync Capacitor Android          |
| `npm run android:apk`         | Genera APK debug                        |


## Estructura

```text
main.js              # UI, reproductor, rutas del cliente
api-config.js        # Detección web/Android, fetch y bridge IPC
router.js            # Rutas URL (/browse, /watch=HASH, ...)
index.html
vite.config.js       # Proxy /api/* y host en red local
server/
  index.js           # API, streaming, torrents
  mobile-bootstrap.js
  torrent-add.js
  subtitles.js
  sources/           # OpenSubtitles, Apibay, YTS
android/             # Proyecto Capacitor / Gradle
scripts/             # Build APK, servidor móvil
.env.example
```

## Variables de entorno


| Variable                   | Descripción                                                                 |
| -------------------------- | --------------------------------------------------------------------------- |
| `OPENSUBTITLES_API_KEY`    | Clave API OpenSubtitles (opcional)                                          |
| `OPENSUBTITLES_USER_AGENT` | Identificador de la app para OpenSubtitles                                  |
| `PORT`                     | Puerto del servidor (default `3001`)                                        |
| `JACKETT_URL`              | URL de Jackett, ej. `http://localhost:9117` (opcional)                      |
| `JACKETT_API_KEY`          | API key de Jackett                                                          |
| `JACKETT_INDEXERS`         | CSV de indexers a consultar, `all` por defecto                              |
| `PROWLARR_URL`             | URL de Prowlarr (alternativa a Jackett; si está, gana)                      |
| `PROWLARR_API_KEY`         | API key de Prowlarr                                                         |
| `TORRENTIO_URL`            | URL base del addon Torrentio (por defecto la pública)                       |
| `ENABLED_SOURCES`          | CSV de fuentes activas: `yts,apibay,jackett,torrentio`. Vacío = todas       |


## Configurar Jackett

Jackett expone decenas de trackers tras una única API Torznab. Con Jackett en marcha,
las búsquedas de Peñículas mezclan YTS + Apibay + Jackett en un mismo resultado JSON.

1. **Instala Jackett en Docker** (recomendado):

   ```bash
   docker run -d \
     --name jackett \
     -p 9117:9117 \
     -v jackett-config:/config \
     --restart unless-stopped \
     lscr.io/linuxserver/jackett:latest
   ```

2. Abre **[http://localhost:9117](http://localhost:9117)**, añade tus indexers
   (1337x, RARBG, YTS, ThePirateBay, etc.) y copia la **API Key** que aparece arriba.

3. Añade al `.env`:

   ```env
   JACKETT_URL=http://localhost:9117
   JACKETT_API_KEY=tu_api_key_aqui
   JACKETT_INDEXERS=all
   ```

4. Reinicia `npm run dev`. En el log verás desaparecer `[jackett] disabled`.

Comprueba con:

```bash
curl "http://localhost:3001/api/health/sources"
curl "http://localhost:3001/api/search?q=oppenheimer"
```

La respuesta incluye releases de YTS + Apibay + Jackett en el mismo JSON, deduplicados.

### Prowlarr (alternativa)

Si prefieres Prowlarr (API JSON en vez de XML, algo más limpia), define
`PROWLARR_URL` + `PROWLARR_API_KEY` en el `.env`. Cuando están ambos configurados,
Prowlarr gana sobre Jackett.

### Torrentio

El addon de Stremio **Torrentio** se usa automáticamente al abrir la ficha de una
película (requiere `imdb_code`). Añade releases de varios trackers sin configuración;
responde en `GET /api/movie/:imdb_code`. No usa API key, pero se limita a 3 req/s.

### Stremio multi-addon

Además de Torrentio puedes apilar **varios addons Stremio** (Comet, MediaFusion,
Jackettio, Orion, etc.). El backend consulta todos en paralelo y fusiona los
torrents deduplicados por hash. Define `PPM_STREMIO_ADDONS` con URLs base
separadas por comas (hasta el manifest o la raíz del addon):

```
PPM_STREMIO_ADDONS=https://torrentio.strem.fun/providers=yts,eztv,rarbg,1337x,thepiratebay|qualityfilter=720p,1080p,2160p,https://comet.elfhosted.com
```

Si no se define, se usa un addon Torrentio por defecto con filtros de calidad.
Salud de cada addon en `GET /api/health/sources` → campo `backend.stremio`.

### Streams HTTP directos (sin torrent)

Segunda vía de reproducción: para películas con `imdb_code` el backend también
expone embeds HTTP listos para meter en un `<iframe>`, ideales para usuarios con
conexión lenta o móvil. No usan peers.

Endpoint: `GET /api/movie/:imdb/streams?lang=es`

Providers disponibles (orden por defecto):
`vidsrc-xyz`, `vidlink`, `embedsu`, `autoembed`, `vidsrc-to`, `smashystream`,
`2embed`, `superembed`.

Cambia el orden / subconjunto con `PPM_STREAM_PROVIDERS`:

```
PPM_STREAM_PROVIDERS=vidsrc-xyz,vidlink,embedsu
```

Deja la variable vacía para usar el orden por defecto.

> Los embeds son scrapers de sitios públicos: pueden romperse si cambian. Uso
> personal/educativo; el operador del backend asume la responsabilidad legal en
> su jurisdicción.


## Solución de problemas


| Síntoma                                                | Qué hacer                                                                                            |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| La web carga pero no responde a clics / no hay géneros | Usa **[http://localhost:5173](http://localhost:5173)**, reinicia `npm run dev` y recarga con Ctrl+F5 |
| "Backend offline" en el navegador                      | Comprueba que `npm run dev` esté activo y que Node escuche en `:3001`                                |
| "Esperando motor P2P..." en el navegador               | Estás en modo web: eso solo aplica al APK; abre `:5173`, no la URL del APK                           |
| Android atascado en "Preparando descarga"              | Cierra la app por completo, vuelve a abrir; revisa `boot.log` en datos de la app                     |
| Subtítulos desfasados                                  | Usa **SINCRONÍA** en el reproductor (offset guardado en `localStorage`)                              |


## Notas

- No hay historial persistente de "películas vistas". El catálogo es en vivo; cerrar resultados o ir al inicio limpia la vista.
- Los subtítulos de OpenSubtitles pueden ir desincronizados respecto al video; ajusta con el control de sincronía.
- Para APK release firmado: Android Studio > **Build > Generate Signed Bundle / APK**.

