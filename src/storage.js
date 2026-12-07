// Persistencia de cursos (JSON por video). Local en data/cursos/ o en un bucket de Cloud Storage si CURSOS_BUCKET está definido.
import fs from "node:fs/promises";
import path from "node:path";

const BUCKET = process.env.CURSOS_BUCKET || "";
const LOCAL_DIR = path.resolve(process.env.CURSOS_DIR || "data/cursos");

let bucket = null;
async function getBucket() {
  if (!BUCKET) return null;
  if (!bucket) {
    const { Storage } = await import("@google-cloud/storage");
    bucket = new Storage().bucket(BUCKET);
  }
  return bucket;
}

export async function leerCurso(videoId) {
  const b = await getBucket();
  if (b) {
    const f = b.file(`cursos/${videoId}.json`);
    const [exists] = await f.exists();
    if (!exists) return null;
    const [buf] = await f.download();
    return JSON.parse(buf.toString("utf8"));
  }
  try {
    return JSON.parse(await fs.readFile(path.join(LOCAL_DIR, `${videoId}.json`), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export async function guardarCurso(videoId, curso) {
  const json = JSON.stringify(curso, null, 2);
  const b = await getBucket();
  if (b) {
    await b.file(`cursos/${videoId}.json`).save(json, { contentType: "application/json" });
    return;
  }
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  await fs.writeFile(path.join(LOCAL_DIR, `${videoId}.json`), json, "utf8");
}

// Archivos auxiliares (índice y lotes parciales de la extracción) para poder reanudar si algo falla.
export async function leerAuxiliar(nombre) {
  const b = await getBucket();
  if (b) {
    const f = b.file(`aux/${nombre}.json`);
    const [exists] = await f.exists();
    if (!exists) return null;
    const [buf] = await f.download();
    return JSON.parse(buf.toString("utf8"));
  }
  try {
    return JSON.parse(await fs.readFile(path.join(LOCAL_DIR, "aux", `${nombre}.json`), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export async function guardarAuxiliar(nombre, datos) {
  const json = JSON.stringify(datos);
  const b = await getBucket();
  if (b) return b.file(`aux/${nombre}.json`).save(json, { contentType: "application/json" });
  await fs.mkdir(path.join(LOCAL_DIR, "aux"), { recursive: true });
  await fs.writeFile(path.join(LOCAL_DIR, "aux", `${nombre}.json`), json, "utf8");
}
