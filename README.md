# Tutor de Ascenso (voz con Gemini)

Web que convierte una clase de YouTube en una sesión de tutoría por voz, pregunta por pregunta, para la preparación del ascenso de escala magisterial (Perú).

Flujo: pegas el enlace de YouTube → Gemini "ve" la clase y arma un banco con cada pregunta, alternativas, respuesta, explicación, descartes y preguntas de verificación → en pantalla aparece la pregunta y una tutora de voz (Gemini Live) te guía, explica el porqué con lo que se enseña en la clase (presentado como conocimiento propio) y no avanza hasta comprobar que entendiste.

## Estructura

- `src/server.js` — Express: `/api/cursos` (preparar/consultar curso), estáticos, y monta el proxy de voz.
- `src/live-proxy.js` — WebSocket `/ws/live`: el navegador manda audio PCM 16 kHz y respuestas de herramientas; el servidor habla con la Live API de Gemini en Vertex AI y reenvía audio, transcripciones y llamadas a herramientas.
- `src/genai.js` — Cliente de Gemini. Por defecto Vertex AI (facturación normal de Google Cloud, sin prepago): texto en `global`, voz en `us-central1` (la Live API no funciona en `global`).
- `src/curso.js` — Extracción en dos pasadas con `gemini-3.8-flash` leyendo el video de YouTube directamente (índice en baja resolución + detalle por tramos).
- `src/prompt.js` — Instrucción de sistema de la tutora y herramientas (`mostrar_pregunta`, `revelar_respuesta`, `marcar_resultado`, `finalizar_sesion`).
- `src/storage.js` — Guarda el curso en `data/cursos/<videoId>.json` o en Cloud Storage si `CURSOS_BUCKET` está definido.
- `public/` — Interfaz (pregunta + alternativas + micrófono + subtítulos). Audio al servidor en PCM 16 kHz; vuelve en PCM 24 kHz.
- `scripts/preparar_curso.mjs` — Prepara un curso desde la terminal: `npm run curso -- <url>`.

## Ejecutar localmente

```bash
npm install
gcloud auth application-default login   # con la cuenta dueña del proyecto (una sola vez)
npm start                               # http://localhost:8080
```

Alternativa rápida sin configurar ADC: `GOOGLE_ACCESS_TOKEN=$(gcloud auth print-access-token) npm start` (el token dura 1 hora).
Prueba del proxy de voz sin navegador: `node scripts/test_ws.mjs` con el servidor corriendo en el puerto 8090.

Curso de prueba sin gastar API: pega `https://youtu.be/PRUEBA00001` (usa `data/cursos/PRUEBA00001.json`).

## Google Cloud (proyecto `educa-ascenso-voz`)

- Todo va por **Vertex AI** (API `aiplatform`), que se cobra en la factura normal de Google Cloud. No hace falta prepago en AI Studio.
- La cuenta de servicio de Cloud Run tiene `roles/aiplatform.user` y acceso al bucket `educa-ascenso-voz-cursos`.
- Servicio Cloud Run `educa-voz` (us-central1), WebSockets habilitados con timeout de 1 hora.
- Con `USAR_VERTEX=0` se usa la API de AI Studio con `GEMINI_API_KEY` (desde Secret Manager).

Desplegar cambios:

```bash
gcloud run deploy educa-voz --source . --project educa-ascenso-voz --region us-central1 \
  --allow-unauthenticated --timeout 3600 \
  --set-secrets YOUTUBE_API_KEY=youtube-api-key:latest,ADMIN_KEY=admin-key:latest \
  --set-env-vars CURSOS_BUCKET=educa-ascenso-voz-cursos,GOOGLE_CLOUD_PROJECT=educa-ascenso-voz,VERTEX_LOCATION_LIVE=us-central1,VERTEX_LOCATION_TEXT=global,MODELO_LIVE=gemini-3.8-live,MODELO_EXTRACCION=gemini-3.8-flash
```

Firebase Hosting no se usa porque sus reescrituras a Cloud Run no soportan WebSockets (la voz dejaría de funcionar). Si se quiere un dominio propio, se mapea directamente en Cloud Run.

## Registro de sesiones (Firestore)

Cada conversación se guarda en Firestore (base `(default)` del proyecto), agrupada por un id anónimo de dispositivo que el navegador guarda en `localStorage`. No hay login todavía.

- `sesiones/{id}`: dispositivo, curso, inicio/fin, duración, estado (activa, interrumpida, cerrada, completada), pregunta actual, resultados por pregunta (dominada / reforzar + nota), turnos, reconexiones y tokens.
- `sesiones/{id}/eventos`: la transcripción turno a turno (estudiante, tutora, herramientas llamadas, eventos de sistema) con hora y pregunta en curso.
- `dispositivos/{id}`: resumen por dispositivo.

Panel para leerlas: `/registros.html` (pide la clave `ADMIN_KEY`, guardada en Secret Manager como `admin-key` y en `.env`). API: `/api/registros/sesiones`, `/api/registros/sesiones/:id`, `/api/registros/dispositivos` con cabecera `x-admin-key`.

Desactivar el registro: `REGISTROS=0`. Código en `src/registros.js`; la captura ocurre en `src/live-proxy.js`.

## Costos estimados (precios de Gemini en Vertex AI, octubre 2026)

| Concepto | Precio | Estimación |
|---|---|---|
| Preparar un video de 2 h (`gemini-3.8-flash`, 2 pasadas) | 0.75 USD / M tokens entrada | ~0.5 USD por video, una sola vez (medido: ~16k tokens por cada 7 min a 0.2 fps) |
| Voz: audio que entra (micrófono abierto) | 0.005 USD / min | 0.30 USD por hora |
| Voz: audio que sale (tutora hablando) | 0.018 USD / min | ~0.55 USD por hora (si habla la mitad del tiempo) |
| Texto de contexto (banco de preguntas por sesión) | 0.75 USD / M tokens | < 0.02 USD |
| Cloud Run + Storage | capa gratuita | ~0–3 USD / mes con poco uso |

Una hora de tutoría cuesta alrededor de 0.85–1.00 USD (unos 3.5 soles). Una sesión de 27 preguntas de ~5 min cada una ≈ 2.2 USD.

## Pendientes / siguientes pasos

- Cuentas de usuario y guardado del progreso por persona.
- Más fuentes de conocimiento (normativa MINEDU, otros videos) como "regla general".
