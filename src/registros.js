// Registro de sesiones de tutoría en Firestore: una sesión por conversación, agrupada por dispositivo (id anónimo del navegador).
//   sesiones/{sesionId}            -> datos de la sesión y resultados por pregunta
//   sesiones/{sesionId}/eventos/*  -> transcripción turno a turno (usuario, tutora, herramientas, sistema)
//   dispositivos/{dispositivoId}   -> resumen por dispositivo
// Si REGISTROS=0 o Firestore no está disponible, todo se vuelve no-op (la tutoría sigue funcionando).
import crypto from "node:crypto";
import { PROYECTO } from "./genai.js";

const ACTIVO = process.env.REGISTROS !== "0";
let db = null;
let fallo = false;

async function getDb() {
  if (!ACTIVO || fallo) return null;
  if (db) return db;
  try {
    const { Firestore } = await import("@google-cloud/firestore");
    const opts = { projectId: PROYECTO, ignoreUndefinedProperties: true };
    if (process.env.GOOGLE_ACCESS_TOKEN) {
      const { OAuth2Client } = await import("google-auth-library");
      const c = new OAuth2Client();
      c.setCredentials({ access_token: process.env.GOOGLE_ACCESS_TOKEN });
      opts.authClient = c;
    }
    db = new Firestore(opts);
    return db;
  } catch (e) {
    console.error("Registros desactivados: no se pudo iniciar Firestore", e?.message || e);
    fallo = true;
    return null;
  }
}

const ahora = () => new Date();
const seguro = (fn) => fn().catch((e) => console.warn("Registro falló:", e?.message || e));

/** Crea una sesión nueva y devuelve su id. */
export async function crearSesion({ dispositivo, videoId, cursoTitulo, modelo, preguntaInicial }) {
  const id = crypto.randomUUID();
  const d = await getDb();
  if (!d) return id;
  await seguro(async () => {
    await d.collection("sesiones").doc(id).set({
      dispositivo: dispositivo || "desconocido",
      videoId,
      cursoTitulo: cursoTitulo || "",
      modelo,
      inicio: ahora(),
      ultimaActividad: ahora(),
      fin: null,
      duracionSeg: 0,
      estado: "activa",
      preguntaActual: preguntaInicial || null,
      preguntasTrabajadas: [],
      resultados: {},
      turnosUsuario: 0,
      turnosTutora: 0,
      reconexiones: 0,
      tokens: { entrada: 0, salida: 0, total: 0 },
    });
    const dref = d.collection("dispositivos").doc(dispositivo || "desconocido");
    await dref.set(
      { creado: ahora(), ultimaVisita: ahora(), ultimoVideo: videoId, ultimaSesion: id, sesiones: (await dref.get()).data()?.sesiones + 1 || 1 },
      { merge: true }
    );
  });
  return id;
}

export async function reconectarSesion(id) {
  const d = await getDb();
  if (!d || !id) return;
  const { FieldValue } = await import("@google-cloud/firestore");
  await seguro(() => d.collection("sesiones").doc(id).set({ reconexiones: FieldValue.increment(1), ultimaActividad: ahora(), estado: "activa" }, { merge: true }));
}

/** Guarda un turno o evento. tipo: usuario | tutora | herramienta | sistema */
export async function registrarEvento(id, { tipo, texto, pregunta, datos, interrumpida }) {
  const d = await getDb();
  if (!d || !id) return;
  const { FieldValue } = await import("@google-cloud/firestore");
  await seguro(async () => {
    const ref = d.collection("sesiones").doc(id);
    await ref.collection("eventos").add({ t: ahora(), tipo, texto: texto || "", pregunta: pregunta ?? null, datos: datos ?? null, interrumpida: !!interrumpida });
    const inc = {};
    if (tipo === "usuario") inc.turnosUsuario = FieldValue.increment(1);
    if (tipo === "tutora") inc.turnosTutora = FieldValue.increment(1);
    await ref.set({ ...inc, ultimaActividad: ahora() }, { merge: true });
  });
}

/** Actualiza campos de la sesión (pregunta actual, resultados, tokens...). */
export async function actualizarSesion(id, cambios) {
  const d = await getDb();
  if (!d || !id) return;
  const { FieldValue } = await import("@google-cloud/firestore");
  await seguro(async () => {
    const doc = { ultimaActividad: ahora() };
    if (cambios.preguntaActual != null) {
      doc.preguntaActual = cambios.preguntaActual;
      doc.preguntasTrabajadas = FieldValue.arrayUnion(cambios.preguntaActual);
    }
    if (cambios.resultado) doc[`resultados.${cambios.resultado.numero}`] = { estado: cambios.resultado.estado, nota: cambios.resultado.nota || "", t: ahora() };
    if (cambios.tokens) {
      doc["tokens.entrada"] = FieldValue.increment(cambios.tokens.entrada || 0);
      doc["tokens.salida"] = FieldValue.increment(cambios.tokens.salida || 0);
      doc["tokens.total"] = FieldValue.increment(cambios.tokens.total || 0);
    }
    if (cambios.estado) doc.estado = cambios.estado;
    if (cambios.resumenFinal) doc.resumenFinal = cambios.resumenFinal;
    await d.collection("sesiones").doc(id).update(doc);
  });
}

export async function cerrarSesion(id, motivo) {
  const d = await getDb();
  if (!d || !id) return;
  await seguro(async () => {
    const ref = d.collection("sesiones").doc(id);
    const s = (await ref.get()).data();
    if (!s) return;
    const inicio = s.inicio?.toDate ? s.inicio.toDate() : new Date(s.inicio);
    await ref.set({ fin: ahora(), duracionSeg: Math.round((Date.now() - inicio.getTime()) / 1000), estado: s.estado === "completada" ? "completada" : "cerrada", motivoCierre: motivo || "" }, { merge: true });
  });
}

// ---------- Consulta (panel) ----------
function plano(doc) {
  const o = { id: doc.id, ...doc.data() };
  for (const k of Object.keys(o)) if (o[k]?.toDate) o[k] = o[k].toDate().toISOString();
  return o;
}

export async function listarSesiones({ limite = 50, dispositivo } = {}) {
  const d = await getDb();
  if (!d) return [];
  let q = d.collection("sesiones").orderBy("inicio", "desc").limit(Math.min(200, limite));
  if (dispositivo) q = d.collection("sesiones").where("dispositivo", "==", dispositivo).orderBy("inicio", "desc").limit(Math.min(200, limite));
  const snap = await q.get();
  return snap.docs.map(plano);
}

export async function obtenerSesion(id) {
  const d = await getDb();
  if (!d) return null;
  const ref = d.collection("sesiones").doc(id);
  const doc = await ref.get();
  if (!doc.exists) return null;
  const ev = await ref.collection("eventos").orderBy("t", "asc").limit(2000).get();
  const sesion = plano(doc);
  for (const k of Object.keys(sesion.resultados || {})) if (sesion.resultados[k]?.t?.toDate) sesion.resultados[k].t = sesion.resultados[k].t.toDate().toISOString();
  return { ...sesion, eventos: ev.docs.map(plano) };
}

export async function listarDispositivos({ limite = 100 } = {}) {
  const d = await getDb();
  if (!d) return [];
  const snap = await d.collection("dispositivos").orderBy("ultimaVisita", "desc").limit(Math.min(500, limite)).get();
  return snap.docs.map(plano);
}
