const $ = (id) => document.getElementById(id);

// Identificador anónimo del dispositivo (se guarda en el navegador) para agrupar las sesiones registradas
function idDispositivo() {
  try {
    let id = localStorage.getItem("tutor.dispositivo");
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, "").slice(0, 32);
      localStorage.setItem("tutor.dispositivo", id);
    }
    return id;
  } catch {
    return "sin-almacenamiento";
  }
}

const estado = {
  dispositivo: idDispositivo(),
  sesionId: null,
  curso: null,
  videoId: null,
  preguntaActual: null,
  resultados: {}, // numero -> "dominada" | "reforzar"
  sesion: null,
  modelo: null,
  handleReanudar: null,
  micActivo: false,
  conectado: false,
  terminadoPorUsuario: false,
  reconectando: false,
};

// ---------- Pantalla 1: preparar curso ----------
$("form-url").addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = $("input-url").value.trim();
  mostrarError("");
  $("btn-preparar").disabled = true;
  try {
    const r = await fetch("/api/cursos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "Error");
    estado.videoId = j.videoId;
    if (j.estado === "listo") return iniciarSesion(j.curso);
    if (j.estado === "error") throw new Error(j.error);
    $("progreso").classList.remove("oculto");
    await esperarCurso(j.videoId);
  } catch (err) {
    mostrarError(err.message);
    $("btn-preparar").disabled = false;
    $("progreso").classList.add("oculto");
  }
});

async function esperarCurso(videoId) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const r = await fetch(`/api/cursos/${videoId}`);
    const j = await r.json();
    if (j.estado === "listo") return iniciarSesion(j.curso);
    if (j.estado === "error") throw new Error(j.error || "No se pudo preparar la clase");
    $("barra-relleno").style.width = `${Math.max(2, Math.round((j.progreso || 0) * 100))}%`;
    $("progreso-texto").textContent = `${j.mensaje || "Procesando"}… Esto puede tardar varios minutos la primera vez.`;
  }
}

function mostrarError(msg) {
  const el = $("error-inicio");
  el.textContent = msg;
  el.classList.toggle("oculto", !msg);
}

// ---------- Pantalla 2: sesión ----------
function iniciarSesion(curso) {
  estado.curso = curso;
  $("pantalla-inicio").classList.add("oculto");
  $("pantalla-sesion").classList.remove("oculto");
  $("curso-titulo").textContent = curso.titulo;
  const lista = $("lista-preguntas");
  lista.innerHTML = "";
  for (const p of curso.preguntas) {
    const li = document.createElement("li");
    li.dataset.numero = p.numero;
    li.innerHTML = `<span class="num">${p.numero}</span><span class="res"></span>`;
    li.querySelector(".res").textContent = p.resumen || p.enunciado;
    lista.appendChild(li);
  }
  mostrarPregunta(curso.preguntas[0].numero);
  setEstadoVoz("Pulsa el micrófono para empezar");
}

function mostrarPregunta(numero) {
  const p = estado.curso.preguntas.find((q) => q.numero === Number(numero));
  if (!p) return false;
  estado.preguntaActual = p.numero;
  $("etiqueta-pregunta").textContent = `Pregunta ${p.numero}`;
  $("contador-pregunta").textContent = `${p.orden} de ${estado.curso.preguntas.length}`;
  $("situacion").textContent = p.situacion || "";
  $("enunciado").textContent = p.enunciado;
  const ul = $("alternativas");
  ul.innerHTML = "";
  for (const a of p.alternativas || []) {
    const li = document.createElement("li");
    li.dataset.letra = (a.letra || "").toUpperCase();
    li.innerHTML = `<span class="letra"></span><span class="texto"></span>`;
    li.querySelector(".letra").textContent = a.letra;
    li.querySelector(".texto").textContent = a.texto;
    ul.appendChild(li);
  }
  for (const li of $("lista-preguntas").children) li.classList.toggle("actual", Number(li.dataset.numero) === p.numero);
  $("lista-preguntas").querySelector(".actual")?.scrollIntoView({ block: "nearest" });
  limpiarSubtitulos();
  return true;
}

function revelarRespuesta(numero, letra) {
  if (Number(numero) !== estado.preguntaActual) mostrarPregunta(numero);
  const L = String(letra || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  let ok = false;
  for (const li of $("alternativas").children) {
    const es = li.dataset.letra === L;
    li.classList.toggle("correcta", es);
    ok ||= es;
  }
  return ok;
}

function marcarResultado(numero, res) {
  estado.resultados[numero] = res;
  for (const li of $("lista-preguntas").children) {
    if (Number(li.dataset.numero) === Number(numero)) {
      li.classList.remove("dominada", "reforzar");
      li.classList.add(res);
    }
  }
}

function siguientePendiente() {
  return estado.curso.preguntas.find((p) => !estado.resultados[p.numero])?.numero ?? estado.curso.preguntas[0].numero;
}

// ---------- Subtítulos ----------
let subTutora = "";
let subTu = "";
function limpiarSubtitulos() {
  subTutora = "";
  subTu = "";
  $("sub-tutora").classList.add("oculto");
  $("sub-tu").classList.add("oculto");
}
function anexarSubtitulo(quien, texto) {
  if (!texto) return;
  if (quien === "tutora") {
    subTutora += texto;
    $("sub-tutora").querySelector(".texto").textContent = subTutora;
    $("sub-tutora").classList.remove("oculto");
  } else {
    subTu += texto;
    $("sub-tu").querySelector(".texto").textContent = subTu;
    $("sub-tu").classList.remove("oculto");
  }
}

function setEstadoVoz(t) {
  $("estado-voz").textContent = t;
}
function setConexion(t, clase) {
  const el = $("estado-conexion");
  el.textContent = t;
  el.className = `estado ${clase || ""}`;
}

// ---------- Audio ----------
let ctxEntrada, ctxSalida, nodoCaptura, streamMic;
let tiempoReproduccion = 0;
let fuentesActivas = new Set();
let hablando = false;
let finHablaTutora = 0;
let temporizadorHablando = null;

async function prepararAudio() {
  if (ctxEntrada) return;
  streamMic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  ctxEntrada = new AudioContext({ sampleRate: 16000 });
  await ctxEntrada.audioWorklet.addModule("pcm-worklet.js");
  const fuente = ctxEntrada.createMediaStreamSource(streamMic);
  nodoCaptura = new AudioWorkletNode(ctxEntrada, "captura-pcm");
  nodoCaptura.port.onmessage = (ev) => {
    medirMicrofono(ev.data);
    if (!estado.micActivo || !estado.sesion || !estado.conectado) return;
    enviarWS({ tipo: "audio", data: aBase64(ev.data) });
  };
  fuente.connect(nodoCaptura);
  // No conectamos el nodo a la salida para no oírnos a nosotros mismos.
  ctxSalida = new AudioContext({ sampleRate: 24000 });
  const pista = streamMic.getAudioTracks()[0];
  if (pista) {
    pista.onmute = () => avisarMicrofono("El sistema silenció tu micrófono. Revisa la tecla de silencio o la configuración de sonido.", "pista silenciada");
    pista.onended = () => avisarMicrofono("Se desconectó el micrófono. Recarga la página.", "pista terminada");
  }
}

// ---------- Diagnóstico del micrófono ----------
// Muestra el nivel en el botón y avisa si no llega sonido (micrófono silenciado, equivocado o sin permiso real).
const mic = { ultimaVoz: 0, ultimoSonido: 0, desde: 0, avisado: false };
function medirMicrofono(buffer) {
  const m = new Int16Array(buffer);
  let pico = 0;
  for (let i = 0; i < m.length; i++) {
    const v = Math.abs(m[i]);
    if (v > pico) pico = v;
  }
  pico /= 32768;
  $("btn-mic").style.setProperty("--nivel", Math.min(1, pico * 5).toFixed(2));
  const t = Date.now();
  if (pico > 0.001) mic.ultimoSonido = t;
  if (pico > 0.03) {
    mic.ultimaVoz = t;
    if (mic.avisado) {
      mic.avisado = false;
      if (estado.conectado && !hablando) setEstadoVoz(estado.micActivo ? "Te escucho" : "Micrófono en pausa");
    }
  }
}
function infoMicrofono() {
  const pista = streamMic?.getAudioTracks()[0];
  const ajustes = pista?.getSettings?.() || {};
  return {
    navegador: navigator.userAgent,
    microfono: pista?.label || "",
    silenciada: !!pista?.muted,
    pista: pista?.readyState || "",
    ajustes: { sampleRate: ajustes.sampleRate, channelCount: ajustes.channelCount, echoCancellation: ajustes.echoCancellation, noiseSuppression: ajustes.noiseSuppression, autoGainControl: ajustes.autoGainControl },
    contexto: ctxEntrada ? { sampleRate: ctxEntrada.sampleRate, estado: ctxEntrada.state } : null,
  };
}
function avisarMicrofono(texto, evento) {
  if (mic.avisado) return;
  mic.avisado = true;
  setEstadoVoz(texto);
  enviarWS({ tipo: "diagnostico", evento, ...infoMicrofono() });
}
setInterval(() => {
  if (!estado.micActivo || !estado.conectado || hablando) return;
  const t = Date.now();
  const base = Math.max(mic.desde, finHablaTutora);
  // Silencio digital (el micrófono entrega ceros): casi siempre está silenciado o es el dispositivo equivocado.
  if (t - Math.max(base, mic.ultimoSonido) > 6000) avisarMicrofono("No llega ningún sonido de tu micrófono. Revisa que no esté silenciado y que el navegador use el micrófono correcto (icono del candado o de la cámara junto a la dirección).", "silencio digital");
  // Hay ruido pero nunca voz: el micrófono puede estar muy bajo o ser otro (por ejemplo, el de una cámara apagada).
  else if (!mic.ultimaVoz && t - base > 15000) avisarMicrofono("No te escucho. Habla más cerca o revisa qué micrófono está usando el navegador.", "sin voz detectada");
}, 1000);

function reproducirPCM(base64) {
  if (!ctxSalida) return;
  const bytes = deBase64(base64);
  const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  const f32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) f32[i] = int16[i] / 32768;
  const buf = ctxSalida.createBuffer(1, f32.length, 24000);
  buf.copyToChannel(f32, 0);
  const src = ctxSalida.createBufferSource();
  src.buffer = buf;
  src.connect(ctxSalida.destination);
  const ahora = ctxSalida.currentTime;
  if (tiempoReproduccion < ahora) tiempoReproduccion = ahora + 0.03;
  src.start(tiempoReproduccion);
  tiempoReproduccion += buf.duration;
  fuentesActivas.add(src);
  src.onended = () => {
    fuentesActivas.delete(src);
    if (!fuentesActivas.size) marcarHablando(false);
  };
  marcarHablando(true);
}

function detenerReproduccion() {
  for (const s of fuentesActivas) {
    try { s.stop(); } catch {}
  }
  fuentesActivas.clear();
  tiempoReproduccion = 0;
  marcarHablando(false);
}

function marcarHablando(v) {
  clearTimeout(temporizadorHablando);
  if (v) {
    hablando = true;
    $("btn-mic").classList.add("hablando");
    setEstadoVoz("La tutora está hablando (puedes interrumpir)");
  } else {
    temporizadorHablando = setTimeout(() => {
      hablando = false;
      finHablaTutora = Date.now();
      $("btn-mic").classList.remove("hablando");
      if (estado.conectado) setEstadoVoz(estado.micActivo ? "Te escucho" : "Micrófono en pausa");
    }, 250);
  }
}

function aBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function deBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// ---------- Conexión con la tutora (WebSocket al servidor, que habla con la Live API en Vertex) ----------
function enviarWS(obj) {
  const ws = estado.sesion;
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function conectar({ reanudar = false } = {}) {
  return new Promise((resolve, reject) => {
    setConexion("Conectando…");
    setEstadoVoz("Conectando con la tutora…");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const params = new URLSearchParams({ videoId: estado.videoId, pregunta: String(siguientePendiente()), dispositivo: estado.dispositivo });
    if (reanudar && estado.handleReanudar) {
      params.set("handle", estado.handleReanudar);
      if (estado.sesionId) params.set("sesion", estado.sesionId);
    }
    const ws = new WebSocket(`${proto}://${location.host}/ws/live?${params}`);
    let listo = false;
    ws.onopen = () => setConexion("Abriendo sesión…");
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.tipo === "listo") {
        listo = true;
        estado.sesion = ws;
        if (m.sesionId) estado.sesionId = m.sesionId;
        estado.conectado = true;
        setConexion("Conectado", "ok");
        mic.desde = Date.now();
        mic.avisado = false;
        enviarWS({ tipo: "diagnostico", evento: "inicio", ...infoMicrofono() });
        if (!m.reanudado) enviarWS({ tipo: "texto", texto: "Hola, ya estoy en la pantalla y te escucho. Empecemos." });
        resolve(ws);
        return;
      }
      if (m.tipo === "error") {
        console.error("Error de la tutora:", m.mensaje);
        setConexion("Error", "err");
        if (!listo) reject(new Error(m.mensaje));
        return;
      }
      manejarMensaje(m);
    };
    ws.onerror = () => {
      setConexion("Error de conexión", "err");
      if (!listo) reject(new Error("No se pudo conectar"));
    };
    ws.onclose = (e) => {
      console.warn("Conexión cerrada", e.code, e.reason || "");
      estado.conectado = false;
      if (estado.sesion === ws) estado.sesion = null;
      if (!listo) reject(new Error(e.reason || "Conexión cerrada"));
      else if (!estado.terminadoPorUsuario) programarReconexion();
      else setConexion("Sesión terminada");
    };
  });
}

function programarReconexion() {
  if (estado.reconectando) return;
  estado.reconectando = true;
  setConexion("Reconectando…");
  setTimeout(async () => {
    try {
      await conectar({ reanudar: !!estado.handleReanudar });
    } catch (e) {
      console.error("No se pudo reconectar", e);
      setConexion("Sin conexión", "err");
      setEstadoVoz("Se perdió la conexión. Pulsa el micrófono para reintentar.");
      estado.micActivo = false;
      $("btn-mic").setAttribute("aria-pressed", "false");
      $("btn-mic").classList.remove("escuchando");
    } finally {
      estado.reconectando = false;
    }
  }, 500);
}

function manejarMensaje(m) {
  if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
    estado.handleReanudar = m.sessionResumptionUpdate.newHandle;
  }
  if (m.goAway) {
    console.info("El servidor cerrará la conexión en", m.goAway.timeLeft);
  }
  const sc = m.serverContent;
  if (sc) {
    if (sc.interrupted) detenerReproduccion();
    if (sc.inputTranscription?.text) anexarSubtitulo("tu", sc.inputTranscription.text);
    if (sc.outputTranscription?.text) {
      if (nuevoTurnoTutora) {
        subTutora = "";
        nuevoTurnoTutora = false;
      }
      anexarSubtitulo("tutora", sc.outputTranscription.text);
    }
    for (const part of sc.modelTurn?.parts || []) {
      if (part.inlineData?.data) reproducirPCM(part.inlineData.data);
    }
    if (sc.turnComplete) {
      nuevoTurnoTutora = true;
      subTu = "";
    }
  }
  if (m.toolCall?.functionCalls?.length) {
    const functionResponses = m.toolCall.functionCalls.map((fc) => ({ id: fc.id, name: fc.name, response: ejecutarHerramienta(fc) }));
    enviarWS({ tipo: "toolResponse", functionResponses });
  }
}
let nuevoTurnoTutora = true;

function ejecutarHerramienta(fc) {
  const a = fc.args || {};
  switch (fc.name) {
    case "mostrar_pregunta": {
      const ok = mostrarPregunta(a.numero);
      return ok ? { result: `Pregunta ${a.numero} en pantalla` } : { error: `No existe la pregunta ${a.numero}` };
    }
    case "consultar_pregunta":
      return estado.curso.preguntas.some((p) => p.numero === Number(a.numero)) ? { result: `Ficha de la pregunta ${a.numero}` } : { error: `No existe la pregunta ${a.numero}` };
    case "revelar_respuesta": {
      const ok = revelarRespuesta(a.numero, a.letra);
      return ok ? { result: "Alternativa resaltada" } : { error: "No se encontró esa alternativa" };
    }
    case "marcar_resultado": {
      marcarResultado(a.numero, a.estado === "dominada" ? "dominada" : "reforzar");
      const sig = estado.curso.preguntas.find((p) => !estado.resultados[p.numero]);
      return { result: sig ? `Registrado. Siguiente pregunta pendiente: ${sig.numero}` : "Registrado. No quedan preguntas pendientes." };
    }
    case "finalizar_sesion": {
      setEstadoVoz("Sesión completada. ¡Buen trabajo!");
      setTimeout(() => terminar(), 8000);
      return { result: "ok" };
    }
    default:
      return { error: `Herramienta desconocida: ${fc.name}` };
  }
}

// ---------- Controles ----------
$("btn-mic").addEventListener("click", async () => {
  const btn = $("btn-mic");
  try {
    if (!estado.conectado) {
      btn.disabled = true;
      estado.terminadoPorUsuario = false;
      await prepararAudio();
      await ctxEntrada.resume();
      await ctxSalida.resume();
      await conectar({ reanudar: !!estado.handleReanudar });
      estado.micActivo = true;
    } else {
      estado.micActivo = !estado.micActivo;
    }
    btn.setAttribute("aria-pressed", String(estado.micActivo));
    btn.classList.toggle("escuchando", estado.micActivo);
    setEstadoVoz(estado.micActivo ? "Te escucho" : "Micrófono en pausa");
  } catch (e) {
    console.error(e);
    setConexion("Error", "err");
    setEstadoVoz(`No se pudo iniciar: ${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

$("btn-salir").addEventListener("click", () => terminar());

function terminar() {
  estado.terminadoPorUsuario = true;
  estado.micActivo = false;
  try { estado.sesion?.close(1000, "terminado por el usuario"); } catch {}
  estado.sesion = null;
  estado.conectado = false;
  estado.handleReanudar = null;
  estado.sesionId = null;
  detenerReproduccion();
  $("btn-mic").setAttribute("aria-pressed", "false");
  $("btn-mic").classList.remove("escuchando", "hablando");
  setConexion("Sesión terminada");
  setEstadoVoz("Pulsa el micrófono para empezar de nuevo");
}
