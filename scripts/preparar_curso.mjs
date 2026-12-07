// Uso: node scripts/preparar_curso.mjs <url de YouTube>   -> genera data/cursos/<id>.json (o en el bucket)
import "dotenv/config";
import { extraerVideoId, prepararCurso } from "../src/curso.js";
import { guardarCurso } from "../src/storage.js";
const id = extraerVideoId(process.argv[2] || "");
if (!id) { console.error("URL de YouTube no válida"); process.exit(1); }
const t0 = Date.now();
const curso = await prepararCurso(id, (m, p) => console.log(`[${Math.round(p * 100)}%] ${m}`));
await guardarCurso(id, curso);
console.log(`Listo: ${curso.preguntas.length} preguntas, tokens`, curso.meta.tokens, `en ${Math.round((Date.now() - t0) / 1000)}s`);
