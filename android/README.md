# APK Android — Peñículas Pro Max

La app Android funciona **de forma autónoma**: el streaming P2P (WebTorrent) corre en el teléfono. No necesitas tener el PC encendido.

## Requisitos para compilar

- Node.js 20+
- [Android Studio](https://developer.android.com/studio) (SDK + JDK 21)
- JDK 21 en el PATH o en `C:\Program Files\Eclipse Adoptium\jdk-21*`
- Variable `ANDROID_HOME` configurada (Android Studio lo hace solo)

## Generar APK de prueba (debug)

```bash
npm install
npm run android:apk
```

El APK queda en:

`android/app/build/outputs/apk/debug/app-debug.apk`

Copia ese archivo al teléfono e instálalo (permite “orígenes desconocidos”).

## Uso en el teléfono

1. Abre la app (sin configurar servidor).
2. Busca películas, elige calidad y reproduce.
3. El torrent se descarga y reproduce directamente en el dispositivo vía WiFi/datos móviles.

**Consejos:**
- Prefiere torrents **MP4 H.264/AAC** (YTS, latino 720p/1080p). MKV puede no reproducirse en el reproductor del teléfono.
- Los subtítulos incluidos en el torrent (.srt/.vtt) funcionan; OpenSubtitles automático requiere el servidor PC.
- Necesitas conexión a internet para buscar catálogo y conectar peers.

## Modo PC (opcional, versión web)

Si quieres usar el servidor Node en PC (conversión AAC, OpenSubtitles, etc.):

```bash
npm run dev
```

Abre en el navegador del PC o usa la versión web; la app Android ya no pide servidor.

## Scripts útiles

| Comando | Descripción |
|---------|-------------|
| `npm run cap:sync` | Build web + copiar a Android |
| `npm run android:open` | Abrir proyecto en Android Studio |
| `npm run android:apk` | Sync + compilar APK debug |

## APK release (Play Store / firmado)

Abre Android Studio → **Build → Generate Signed Bundle / APK** y sigue el asistente.

## Notas

- HTTP en red local está permitido (cleartext) para desarrollo.
- El video y los subtítulos se sirven desde tu servidor; sin él la app no reproduce.
