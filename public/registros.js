const $ = (id) => document.getElementById(id);
let clave = "";
try { clave = sessionStorage.getItem("tutor.admin") || ""; } catch {}
let filtroDispositivo = "";
let sesiones = [];

$("form-clave").addEventListener("submit", (e) => {
  e.preventDefault();
  clave = $("input-clave").value.trim();
  try { sessionStorage.setItem("tutor.admin", clave); } catch {}
  cargar();
});
if (clave) {
  $("input-clave").value = clave;
  cargar();
}

async function api(ruta) {
  const r = await fetch(ruta, { headers: { "x-admin-key": clave } });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || "Error");
  return j;
}

function fecha(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("es-PE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
function duracion(seg) {
  if (!seg) return "0 min";
  const m = Math.floor(seg / 60), s = seg % 60;
  return m ? `${m} min ${s} s` : `${s} s`;
}
function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function cargar() {
  try {
    sesiones = await api(`/api/registros/sesiones?limite=100${filtroDispositivo ? `&dispositivo=${encodeURIComponent(filtroDispositivo)}` : ""}`);
  } catch (e) {
    $("sesiones").innerHTML = `<div class="error">${esc(e.message)}</div>`;
    return;
  }
  const dispositivos = [...new Set(sesiones.map((s) => s.dispositivo))];
  $("filtros").innerHTML =
    `<span>${sesiones.length} sesiones</span>` +
    (filtroDispositivo ? `<button data-d="">Quitar filtro</button>` : "") +
    (dispositivos.length > 1 && !filtroDispositivo ? `<span>· ${dispositivos.length} dispositivos</span>` : "");
  $("filtros").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { filtroDispositivo = b.dataset.d; cargar(); }));
  if (!sesiones.length) {
    $("sesiones").innerHTML = `<div class="vacio">Todavía no hay sesiones registradas.</div>`;
    return;
  }
  $("sesiones").innerHTML = sesiones
    .map((s) => {
      const res = Object.values(s.resultados || {});
      const dom = res.filter((r) => r.estado === "dominada").length;
      const ref = res.filter((r) => r.estado === "reforzar").length;
      return `<div class="fila" data-id="${esc(s.id)}">
        <div class="titulo">${esc(s.cursoTitulo || s.videoId)}</div>
        <div class="meta">
          <span>${fecha(s.inicio)}</span>
          <span>${duracion(s.duracionSeg)}</span>
          <span class="chip ${esc(s.estado)}">${esc(s.estado)}</span>
          ${dom ? `<span class="chip dominada">${dom} dominadas</span>` : ""}
          ${ref ? `<span class="chip reforzar">${ref} a reforzar</span>` : ""}
          <span title="dispositivo">📱 ${esc((s.dispositivo || "").slice(0, 8))}</span>
        </div>
      </div>`;
    })
    .join("");
  $("sesiones").querySelectorAll(".fila").forEach((f) => f.addEventListener("click", () => abrir(f.dataset.id)));
}

async function abrir(id) {
  $("sesiones").querySelectorAll(".fila").forEach((f) => f.classList.toggle("activa", f.dataset.id === id));
  $("detalle").innerHTML = `<div class="vacio">Cargando…</div>`;
  let s;
  try {
    s = await api(`/api/registros/sesiones/${encodeURIComponent(id)}`);
  } catch (e) {
    $("detalle").innerHTML = `<div class="error">${esc(e.message)}</div>`;
    return;
  }
  const res = Object.entries(s.resultados || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const costoUSD = ((s.tokens?.entrada || 0) * 0.75 + (s.tokens?.salida || 0) * 4.5) / 1e6;
  $("detalle").innerHTML = `
    <h2>${esc(s.cursoTitulo || s.videoId)}</h2>
    <div style="color:var(--tinta-2);font-size:0.9rem">${fecha(s.inicio)} · dispositivo <code>${esc(s.dispositivo)}</code> · <button class="chip" id="btn-filtrar">ver todas las de este dispositivo</button></div>
    <div class="resumen">
      <div class="dato"><div class="k">Duración</div><div class="v">${duracion(s.duracionSeg)}</div></div>
      <div class="dato"><div class="k">Estado</div><div class="v">${esc(s.estado)}</div></div>
      <div class="dato"><div class="k">Preguntas</div><div class="v">${(s.preguntasTrabajadas || []).length}</div></div>
      <div class="dato"><div class="k">Turnos</div><div class="v">${s.turnosUsuario || 0} / ${s.turnosTutora || 0}</div></div>
      <div class="dato"><div class="k">Reconexiones</div><div class="v">${s.reconexiones || 0}</div></div>
      <div class="dato"><div class="k">Tokens (aprox. costo)</div><div class="v">${(s.tokens?.total || 0).toLocaleString("es-PE")}</div><div class="k">≈ ${costoUSD.toFixed(3)} USD texto</div></div>
    </div>
    ${res.length ? `<div style="margin-bottom:16px;display:flex;gap:6px;flex-wrap:wrap">${res.map(([n, r]) => `<span class="chip ${esc(r.estado)}" title="${esc(r.nota)}">P${esc(n)} ${esc(r.estado)}</span>`).join("")}</div>` : ""}
    ${s.resumenFinal ? `<p><strong>Resumen final:</strong> ${esc(s.resumenFinal)}</p>` : ""}
    <div class="conversacion">
      ${(s.eventos || [])
        .map((ev) => {
          const hora = new Date(ev.t).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          if (ev.tipo === "herramienta") return `<div class="turno herramienta">⚙ ${esc(ev.texto)} ${esc(JSON.stringify(ev.datos || {}))} · ${hora}</div>`;
          if (ev.tipo === "sistema") return `<div class="turno sistema">— ${esc(ev.texto)} · ${hora}${ev.datos ? `<br><code style="font-size:0.72rem;word-break:break-all">${esc(JSON.stringify(ev.datos))}</code>` : ""}</div>`;
          return `<div class="turno ${esc(ev.tipo)}"><span class="quien"><span>${ev.tipo === "tutora" ? "Tutora" : "Estudiante"}</span><span>${hora}</span>${ev.pregunta ? `<span>P${esc(ev.pregunta)}</span>` : ""}${ev.interrumpida ? "<span>interrumpida</span>" : ""}</span>${esc(ev.texto)}</div>`;
        })
        .join("") || `<div class="vacio">Sin turnos registrados.</div>`}
    </div>`;
  $("btn-filtrar")?.addEventListener("click", () => { filtroDispositivo = s.dispositivo; cargar(); });
}
