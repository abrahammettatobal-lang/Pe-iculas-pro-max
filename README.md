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


| Variable                   | Descripción                                |
| -------------------------- | ------------------------------------------ |
| `OPENSUBTITLES_API_KEY`    | Clave API OpenSubtitles (opcional)         |
| `OPENSUBTITLES_USER_AGENT` | Identificador de la app para OpenSubtitles |
| `PORT`                     | Puerto del servidor (default `3001`)       |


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

