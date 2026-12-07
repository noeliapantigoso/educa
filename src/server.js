import "dotenv/config";
import express from "express";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extraerVideoId, prepararCurso } from "./curso.js";
import { leerCurso, guardarCurso } from "./storage.js";
import { MODELO_LIVE } from "./prompt.js";
import { montarProxyLive } from "./live-proxy.js";
import { esVertex, PROYECTO, REGION_LIVE } from "./genai.js";
import { listarSesiones, obtenerSesion, listarDispositivos } from "./registros.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

if (!esVertex && !process.env.GEMINI_API_KEY) console.warn("ADVERTENCIA: falta GEMINI_API_KEY");

// Trabajos de preparación en memoria (por videoId)
const trabajos = new Map();

function iniciarTrabajo(videoId) {
  if (trabajos.has(videoId)) return trabajos.get(videoId);
  const t = { estado: "procesando", mensaje: "Iniciando", progreso: 0, error: null, inicio: Date.now() };
  trabajos.set(videoId, t);
  prepararCurso(videoId, (mensaje, progreso) => Object.assign(t, { mensaje, progreso }))
    .then(async (curso) => {
      await guardarCurso(videoId, curso);
      Object.assign(t, { estado: "listo", progreso: 1, mensaje: "Curso listo" });
      setTimeout(() => trabajos.delete(videoId), 10 * 60 * 1000);
    })
    .catch((e) => {
      console.error("Error preparando curso", videoId, e);
      Object.assign(t, { estado: "error", error: e.message || String(e) });
      setTimeout(() => trabajos.delete(videoId), 60 * 1000);
    });
  return t;
}

// Crear/consultar curso a partir de una URL de YouTube
app.post("/api/cursos", async (req, res) => {
  const videoId = extraerVideoId(req.body?.url || "");
  if (!videoId) return res.status(400).json({ error: "URL de YouTube no válida" });
  const existente = await leerCurso(videoId);
  if (existente) return res.json({ videoId, estado: "listo", curso: publico(existente) });
  const t = iniciarTrabajo(videoId);
  res.json({ videoId, estado: t.estado, mensaje: t.mensaje, progreso: t.progreso, error: t.error });
});

app.get("/api/cursos/:videoId", async (req, res) => {
  const { videoId } = req.params;
  const t = trabajos.get(videoId);
  if (t && t.estado !== "listo") return res.json({ videoId, estado: t.estado, mensaje: t.mensaje, progreso: t.progreso, error: t.error });
  const curso = await leerCurso(videoId);
  if (!curso) return res.status(404).json({ error: "Curso no encontrado" });
  res.json({ videoId, estado: "listo", curso: publico(curso) });
});

// Lo que ve el navegador: sin respuestas ni explicaciones (el tutor las revela por voz)
function publico(curso) {
  return {
    videoId: curso.videoId,
    titulo: curso.titulo,
    tema_general: curso.tema_general,
    preguntas: curso.preguntas.map((p) => ({
      numero: p.numero,
      orden: p.orden,
      situacion: p.situacion,
      enunciado: p.enunciado,
      alternativas: p.alternativas,
      resumen: p.resumen,
    })),
  };
}

// ---------- Panel de registros (protegido con ADMIN_KEY) ----------
function soloAdmin(req, res, next) {
  const clave = process.env.ADMIN_KEY;
  if (!clave) return res.status(503).json({ error: "ADMIN_KEY no configurada" });
  const dada = req.get("x-admin-key") || req.query.clave;
  if (dada !== clave) return res.status(401).json({ error: "Clave incorrecta" });
  next();
}
app.get("/api/registros/sesiones", soloAdmin, async (req, res) => {
  try {
    res.json(await listarSesiones({ limite: Number(req.query.limite || 50), dispositivo: req.query.dispositivo || undefined }));
  } catch (e) {
    res.status(500).json({ error: e.message || String(e) });
  }
});
app.get("/api/registros/sesiones/:id", soloAdmin, async (req, res) => {
  try {
    const s = await obtenerSesion(req.params.id);
    if (!s) return res.status(404).json({ error: "Sesión no encontrada" });
    res.json(s);
  } catch (e) {
    res.status(500).json({ error: e.message || String(e) });
  }
});
app.get("/api/registros/dispositivos", soloAdmin, async (req, res) => {
  try {
    res.json(await listarDispositivos({ limite: Number(req.query.limite || 100) }));
  } catch (e) {
    res.status(500).json({ error: e.message || String(e) });
  }
});

app.get("/api/salud", (_req, res) => res.json({ ok: true, modeloLive: MODELO_LIVE, vertex: esVertex, proyecto: PROYECTO, region: REGION_LIVE }));

const PORT = Number(process.env.PORT || 8080);
const servidor = http.createServer(app);
montarProxyLive(servidor);
servidor.listen(PORT, () => console.log(`Servidor en http://localhost:${PORT}`));
