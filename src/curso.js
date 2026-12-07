// Extracción del "curso" (preguntas, respuestas, explicaciones y conceptos) a partir de un video de YouTube usando Gemini en Vertex AI.
// Vertex descarta en silencio los videos de YouTube muy largos si se mandan enteros, así que todo se hace por tramos con offsets:
//   Pasada 1: índice de preguntas + notas de método/conceptos por tramos de ~12 min (baja resolución), y una consolidación en texto.
//   Pasada 2: detalle de cada pregunta leyendo solo su segmento (resolución media, para leer el texto en pantalla).
// Los resultados intermedios se guardan (índice, tramos, lotes) para reanudar si algo falla.
import { Type } from "@google/genai";
import { clienteTexto } from "./genai.js";
import { leerAuxiliar, guardarAuxiliar } from "./storage.js";

const MODELO_EXTRACCION = process.env.MODELO_EXTRACCION || "gemini-3.8-flash";
const CONCURRENCIA = Number(process.env.EXTRACCION_CONCURRENCIA || 1);
const REINTENTOS = 6;
const PAUSA_MS = Number(process.env.EXTRACCION_PAUSA_MS || 4000);
const TRAMO_S = Number(process.env.EXTRACCION_TRAMO_S || 720);
const SOLAPE_S = 30;

export function extraerVideoId(url) {
  const m = String(url).trim().match(/(?:youtu\.be\/|v=|\/shorts\/|\/live\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function parteVideo(videoId, meta) {
  const part = { fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}`, mimeType: "video/*" } };
  if (meta) part.videoMetadata = meta;
  return part;
}

/** Duración (s) y título del video vía YouTube Data API. Devuelve null si no hay clave configurada. */
export async function datosVideo(videoId) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=contentDetails,snippet&id=${videoId}&key=${key}`);
  if (!r.ok) throw new Error(`YouTube Data API ${r.status}`);
  const j = await r.json();
  const it = j.items?.[0];
  if (!it) throw new Error("Video no encontrado o no es público");
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(it.contentDetails.duration) || [];
  const duracion = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  return { duracion, titulo: it.snippet.title, canal: it.snippet.channelTitle };
}

// ---------- Esquemas ----------
const CONCEPTOS = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: { nombre: { type: Type.STRING }, explicacion: { type: Type.STRING } },
    required: ["nombre", "explicacion"],
  },
};
const TRUCOS = { type: Type.ARRAY, items: { type: Type.STRING }, description: "Trucos, reglas prácticas y advertencias para reconocer la respuesta correcta o descartar incorrectas" };

const ESQUEMA_INDICE_TRAMO = {
  type: Type.OBJECT,
  properties: {
    resumen_tramo: { type: Type.STRING, description: "Qué se enseña o resuelve en este fragmento" },
    conceptos_clave: CONCEPTOS,
    trucos: TRUCOS,
    notas_metodo: { type: Type.STRING, description: "Pasos o reglas del método de resolución que se mencionan en este fragmento" },
    preguntas: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          numero: { type: Type.INTEGER, description: "Número de la pregunta tal como se la nombra (pregunta 1, 2, 3...)" },
          segundo_inicio: { type: Type.INTEGER, description: "Segundos desde el INICIO DE ESTE FRAGMENTO en que se empieza a leer o resolver la pregunta" },
          segundo_fin: { type: Type.INTEGER, description: "Segundos desde el INICIO DE ESTE FRAGMENTO en que termina su explicación (si sigue más allá del fragmento, pon la duración del fragmento)" },
          continua_de_antes: { type: Type.BOOLEAN, description: "true si la pregunta ya venía resolviéndose antes de que empiece este fragmento" },
          resumen: { type: Type.STRING, description: "Una línea con el tema de la pregunta" },
        },
        required: ["numero", "segundo_inicio", "segundo_fin", "continua_de_antes", "resumen"],
      },
    },
  },
  required: ["resumen_tramo", "conceptos_clave", "trucos", "notas_metodo", "preguntas"],
};

const ESQUEMA_RESUMEN = {
  type: Type.OBJECT,
  properties: {
    titulo: { type: Type.STRING, description: "Título corto del tema de la clase" },
    tema_general: { type: Type.STRING, description: "De qué trata la clase y para qué examen prepara" },
    metodo: { type: Type.STRING, description: "El método o estrategia paso a paso para resolver este tipo de preguntas, completo y detallado" },
    conceptos_clave: CONCEPTOS,
    trucos: TRUCOS,
  },
  required: ["titulo", "tema_general", "metodo", "conceptos_clave", "trucos"],
};

const ESQUEMA_DETALLE = {
  type: Type.OBJECT,
  properties: {
    preguntas: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          numero: { type: Type.INTEGER },
          situacion: { type: Type.STRING, description: "Situación o contexto que acompaña a la pregunta (texto completo tal como aparece en pantalla, o reconstruido si no se ve)" },
          enunciado: { type: Type.STRING, description: "Enunciado exacto de la pregunta" },
          alternativas: {
            type: Type.ARRAY,
            items: { type: Type.OBJECT, properties: { letra: { type: Type.STRING }, texto: { type: Type.STRING } }, required: ["letra", "texto"] },
          },
          respuesta_correcta: { type: Type.STRING, description: "Letra de la alternativa correcta" },
          explicacion: { type: Type.STRING, description: "Explicación completa y detallada de por qué es la respuesta correcta, con el razonamiento, conceptos y palabras clave que se usan al resolverla. Escribir como conocimiento propio, nunca como 'el profesor dice'." },
          descartes: {
            type: Type.ARRAY,
            items: { type: Type.OBJECT, properties: { letra: { type: Type.STRING }, razon: { type: Type.STRING } }, required: ["letra", "razon"] },
            description: "Por qué se descarta cada alternativa incorrecta",
          },
          palabras_clave: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Palabras del enunciado o alternativas que delatan la respuesta" },
          conceptos: { type: Type.ARRAY, items: { type: Type.STRING } },
          errores_comunes: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Confusiones típicas al resolver esta pregunta" },
          verificacion: {
            type: Type.ARRAY,
            items: { type: Type.OBJECT, properties: { pregunta: { type: Type.STRING }, respuesta_esperada: { type: Type.STRING } }, required: ["pregunta", "respuesta_esperada"] },
            description: "Dos o tres preguntas de comprobación para verificar que el estudiante entendió el porqué (no repetir la pregunta original)",
          },
        },
        required: ["numero", "situacion", "enunciado", "alternativas", "respuesta_correcta", "explicacion", "descartes", "palabras_clave", "conceptos", "errores_comunes", "verificacion"],
      },
    },
  },
  required: ["preguntas"],
};

// ---------- Prompts ----------
function promptIndiceTramo(inicio, fin) {
  return `Este es un FRAGMENTO (del segundo ${inicio} al ${fin}) de una clase de preparación para un examen docente (ascenso de escala / nombramiento, Perú) en la que se resuelven preguntas o casos de una práctica.
Devuelve en español:
1) Todas las preguntas o casos que se leen o resuelven en este fragmento, con su número tal como se los nombra, los segundos en que empieza y termina cada una CONTADOS DESDE EL INICIO DE ESTE FRAGMENTO (0 = inicio del fragmento), y si ya venía resolviéndose desde antes.
2) Los conceptos clave que se explican aquí, con su explicación completa.
3) Los trucos, reglas prácticas y advertencias que se dan aquí para reconocer la alternativa correcta o descartar incorrectas.
4) Los pasos o reglas del método de resolución que se mencionan aquí.
Si en el fragmento solo hay saludos, avisos o conversación sin contenido, devuelve listas vacías.
Escribe todo como conocimiento propio, sin mencionar al profesor, al video ni a la clase.`;
}

const PROMPT_RESUMEN = `A continuación tienes las notas tomadas por tramos de una clase completa de preparación para un examen docente (ascenso de escala / nombramiento, Perú). Consolídalas en un solo documento en español, sin repetir ideas y sin perder ninguna regla importante:
- titulo: título corto del tema de la clase.
- tema_general: de qué trata y para qué examen prepara.
- metodo: el método paso a paso para resolver este tipo de preguntas, completo y detallado.
- conceptos_clave: cada concepto con su explicación completa (fusiona duplicados).
- trucos: todas las reglas prácticas y advertencias (fusiona duplicados).
Escribe todo como conocimiento propio, sin mencionar al profesor, al video ni a la clase.`;

function promptDetalle(nums, metodo) {
  return `En este fragmento se resuelven las preguntas número ${nums} de una práctica para el examen docente (Perú).
Para CADA una de esas preguntas devuelve: la situación, el enunciado exacto y las alternativas tal como aparecen en pantalla (lee la pantalla con cuidado; si algo no se ve, reconstrúyelo fielmente a partir de lo que se lee en voz alta), la letra correcta, una explicación completa de por qué es correcta usando exactamente el razonamiento, los conceptos y las palabras clave con que se resuelve, el porqué del descarte de cada alternativa incorrecta, los errores comunes, y 2 o 3 preguntas de verificación con su respuesta esperada para comprobar que un estudiante realmente entendió el porqué.
Contexto del método general: ${metodo}
Escribe como conocimiento propio: nunca escribas "el profesor dice", "en el video" ni "en la clase".`;
}

// ---------- Llamadas ----------
async function generarJSON({ parts, schema, mediaResolution }) {
  const ai = await clienteTexto();
  await esperar(PAUSA_MS);
  let r;
  for (let intento = 1; ; intento++) {
    try {
      r = await ai.models.generateContent({
        model: MODELO_EXTRACCION,
        contents: [{ role: "user", parts }],
        config: { responseMimeType: "application/json", responseSchema: schema, mediaResolution, temperature: 0.2 },
      });
      break;
    } catch (e) {
      const st = e?.status || e?.code;
      const transitorio = st === 429 || st === 503 || st === 500 || /RESOURCE_EXHAUSTED|UNAVAILABLE|fetch failed|ECONNRESET/i.test(String(e?.message));
      if (!transitorio || intento >= REINTENTOS) throw e;
      const ms = Math.min(120000, 8000 * 2 ** (intento - 1));
      console.warn(`Gemini ${st || ""} transitorio; reintento ${intento}/${REINTENTOS} en ${ms / 1000}s`);
      await esperar(ms);
    }
  }
  const texto = r.text;
  try {
    return { data: JSON.parse(texto), usage: r.usageMetadata };
  } catch {
    throw new Error(`Respuesta no es JSON válido: ${String(texto).slice(0, 300)}`);
  }
}

async function mapConcurrente(items, fn, limite) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------- Pasada 1: índice por tramos ----------
async function construirIndice(videoId, usos, onProgreso) {
  const info = await datosVideo(videoId);
  if (!info) throw new Error("Falta YOUTUBE_API_KEY para conocer la duración del video");
  const tramos = [];
  for (let t = 0; t < info.duracion; t += TRAMO_S) tramos.push([t, Math.min(info.duracion, t + TRAMO_S + SOLAPE_S)]);

  const notas = [];
  const encontradas = new Map();
  for (let k = 0; k < tramos.length; k++) {
    const [ini, fin] = tramos[k];
    onProgreso(`Viendo la clase: minuto ${Math.floor(ini / 60)} de ${Math.floor(info.duracion / 60)}`, 0.03 + 0.3 * (k / tramos.length));
    const clave = `${videoId}.tramo-${k}`;
    let d = await leerAuxiliar(clave);
    if (!d) {
      const r = await generarJSON({
        mediaResolution: "MEDIA_RESOLUTION_LOW",
        schema: ESQUEMA_INDICE_TRAMO,
        parts: [parteVideo(videoId, { startOffset: `${ini}s`, endOffset: `${fin}s`, fps: 0.1 }), { text: promptIndiceTramo(ini, fin) }],
      });
      usos.push(r.usage);
      d = r.data;
      await guardarAuxiliar(clave, d);
    }
    notas.push({ tramo: k, desde: ini, hasta: fin, resumen: d.resumen_tramo, conceptos_clave: d.conceptos_clave, trucos: d.trucos, notas_metodo: d.notas_metodo });
    for (const p of d.preguntas || []) {
      if (!Number.isFinite(p.numero) || !Number.isFinite(p.segundo_inicio)) continue;
      const abs = {
        numero: p.numero,
        segundo_inicio: ini + Math.max(0, p.segundo_inicio),
        segundo_fin: ini + Math.max(0, p.segundo_fin ?? p.segundo_inicio + 60),
        resumen: p.resumen,
      };
      const prev = encontradas.get(p.numero);
      if (!prev) encontradas.set(p.numero, abs);
      else {
        // la misma pregunta vista en dos tramos (solape o continuación): unir el rango
        if (!p.continua_de_antes) prev.segundo_inicio = Math.min(prev.segundo_inicio, abs.segundo_inicio);
        prev.segundo_fin = Math.max(prev.segundo_fin, abs.segundo_fin);
        if (!prev.resumen && abs.resumen) prev.resumen = abs.resumen;
      }
    }
  }

  onProgreso("Consolidando el método y los conceptos", 0.35);
  const resumen = await generarJSON({
    schema: ESQUEMA_RESUMEN,
    parts: [{ text: `${PROMPT_RESUMEN}\n\nTítulo original: ${info.titulo}\n\nNOTAS POR TRAMOS:\n${JSON.stringify(notas, null, 1)}` }],
  });
  usos.push(resumen.usage);
  return { ...resumen.data, titulo_youtube: info.titulo, duracion: info.duracion, preguntas: [...encontradas.values()] };
}

/**
 * Procesa el video y devuelve el curso. `onProgreso(texto, fraccion)` informa avance.
 */
export async function prepararCurso(videoId, onProgreso = () => {}) {
  const usos = [];
  let base = await leerAuxiliar(`${videoId}.indice`);
  if (base) onProgreso("Índice de preguntas recuperado", 0.35);
  else {
    base = await construirIndice(videoId, usos, onProgreso);
    await guardarAuxiliar(`${videoId}.indice`, base);
  }

  const idx = (base.preguntas || [])
    .filter((p) => Number.isFinite(p.segundo_inicio))
    .sort((a, b) => a.segundo_inicio - b.segundo_inicio);
  if (!idx.length) throw new Error("No se encontraron preguntas en el video");
  // cada pregunta termina a más tardar donde empieza la siguiente; mínimo 60 s
  for (let k = 0; k < idx.length - 1; k++) idx[k].segundo_fin = Math.min(idx[k].segundo_fin, idx[k + 1].segundo_inicio);
  for (const p of idx) if (p.segundo_fin - p.segundo_inicio < 60) p.segundo_fin = p.segundo_inicio + 60;

  // Agrupar preguntas en lotes contiguos de hasta ~12 minutos o 4 preguntas
  const lotes = [];
  let lote = [];
  for (const p of idx) {
    const ini = lote.length ? lote[0].segundo_inicio : p.segundo_inicio;
    if (lote.length && (p.segundo_fin - ini > 12 * 60 || lote.length >= 4)) {
      lotes.push(lote);
      lote = [];
    }
    lote.push(p);
  }
  if (lote.length) lotes.push(lote);

  let hechos = 0;
  const detalles = await mapConcurrente(
    lotes,
    async (lt, i) => {
      const inicio = Math.max(0, lt[0].segundo_inicio - 20);
      const fin = lt[lt.length - 1].segundo_fin + 20;
      const nums = lt.map((p) => p.numero).join(", ");
      const clave = `${videoId}.lote-${i}`;
      const previo = await leerAuxiliar(clave);
      if (previo) {
        hechos++;
        onProgreso(`Preguntas ${nums} recuperadas`, 0.4 + 0.55 * (hechos / lotes.length));
        return previo;
      }
      const r = await generarJSON({
        mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
        schema: ESQUEMA_DETALLE,
        parts: [parteVideo(videoId, { startOffset: `${inicio}s`, endOffset: `${fin}s`, fps: 0.2 }), { text: promptDetalle(nums, base.metodo) }],
      });
      usos.push(r.usage);
      hechos++;
      onProgreso(`Estudiando preguntas ${nums}`, 0.4 + 0.55 * (hechos / lotes.length));
      await guardarAuxiliar(clave, r.data.preguntas || []);
      return r.data.preguntas || [];
    },
    CONCURRENCIA
  );

  const porNumero = new Map();
  for (const p of detalles.flat()) if (!porNumero.has(p.numero)) porNumero.set(p.numero, p);
  const preguntas = idx
    .map((p, i) => ({
      numero: p.numero,
      orden: i + 1,
      segundo_inicio: p.segundo_inicio,
      segundo_fin: p.segundo_fin,
      resumen: p.resumen,
      ...(porNumero.get(p.numero) || {}),
    }))
    .filter((p) => p.enunciado);

  const tokens = usos.reduce(
    (a, u) => ({ entrada: a.entrada + (u?.promptTokenCount || 0), salida: a.salida + (u?.candidatesTokenCount || 0) }),
    { entrada: 0, salida: 0 }
  );
  onProgreso("Curso listo", 1);
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    titulo: base.titulo,
    titulo_youtube: base.titulo_youtube,
    duracion: base.duracion,
    tema_general: base.tema_general,
    metodo: base.metodo,
    conceptos_clave: base.conceptos_clave || [],
    trucos: base.trucos || [],
    preguntas,
    meta: { modelo: MODELO_EXTRACCION, creado: new Date().toISOString(), tokens },
  };
}
