// Proxy WebSocket entre el navegador y la Live API de Gemini en Vertex AI, con registro de la conversación en Firestore.
// El navegador se conecta a /ws/live?videoId=...&pregunta=...&dispositivo=...[&sesion=...&handle=...] y envía JSON:
//   {tipo:"audio", data:<base64 PCM16 16kHz>} | {tipo:"texto", texto} | {tipo:"toolResponse", functionResponses:[...]}
// El servidor reenvía al navegador cada mensaje de la Live API tal cual (serverContent, toolCall, sessionResumptionUpdate, goAway...)
// y además {tipo:"listo", sesionId} al abrir y {tipo:"error", mensaje} si algo falla.
import { WebSocketServer } from "ws";
import { clienteLive } from "./genai.js";
import { leerCurso } from "./storage.js";
import { construirInstruccion, textoPregunta, HERRAMIENTAS, MODELO_LIVE, VOZ } from "./prompt.js";
import { crearSesion, reconectarSesion, registrarEvento, actualizarSesion, cerrarSesion } from "./registros.js";

export function montarProxyLive(servidorHttp) {
  const wss = new WebSocketServer({ server: servidorHttp, path: "/ws/live" });

  wss.on("connection", async (ws, req) => {
    const url = new URL(req.url, "http://localhost");
    const videoId = url.searchParams.get("videoId");
    const pregunta = url.searchParams.get("pregunta");
    const handle = url.searchParams.get("handle");
    const dispositivo = (url.searchParams.get("dispositivo") || "").slice(0, 64) || "desconocido";
    let sesionId = (url.searchParams.get("sesion") || "").slice(0, 64) || null;
    const enviar = (obj) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
    };

    // Estado del registro de la conversación
    const reg = { preguntaActual: pregunta ? Number(pregunta) : null, bufUsuario: "", bufTutora: "", bloquesAudio: 0 };
    const volcarUsuario = () => {
      if (!reg.bufUsuario.trim()) return;
      registrarEvento(sesionId, { tipo: "usuario", texto: reg.bufUsuario.trim(), pregunta: reg.preguntaActual });
      reg.bufUsuario = "";
    };
    const volcarTutora = (interrumpida = false) => {
      if (!reg.bufTutora.trim()) return;
      registrarEvento(sesionId, { tipo: "tutora", texto: reg.bufTutora.trim(), pregunta: reg.preguntaActual, interrumpida });
      reg.bufTutora = "";
    };

    let sesion = null;
    let cerradoPorCliente = false;
    let curso = null;
    try {
      curso = await leerCurso(videoId);
      if (!curso) {
        enviar({ tipo: "error", mensaje: "Curso no encontrado" });
        return ws.close(4004, "curso no encontrado");
      }
      const reanudando = !!(handle && sesionId);
      if (reanudando) await reconectarSesion(sesionId);
      else sesionId = await crearSesion({ dispositivo, videoId, cursoTitulo: curso.titulo, modelo: MODELO_LIVE, preguntaInicial: reg.preguntaActual });

      const ai = await clienteLive();
      const config = {
        responseModalities: ["AUDIO"],
        systemInstruction: construirInstruccion(curso, pregunta ? Number(pregunta) : null),
        tools: HERRAMIENTAS,
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOZ } } },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // La Live API vuelve a cobrar todo el contexto en cada turno: se recorta la historia antigua para que no crezca sin límite.
        // La instrucción de sistema se conserva; la ficha de la pregunta en curso se puede volver a pedir con consultar_pregunta.
        contextWindowCompression: { triggerTokens: String(process.env.CONTEXTO_MAX || 24000), slidingWindow: { targetTokens: String(process.env.CONTEXTO_OBJETIVO || 12000) } },
        sessionResumption: handle ? { handle } : {},
      };
      sesion = await ai.live.connect({
        model: MODELO_LIVE,
        config,
        callbacks: {
          onmessage: (m) => {
            enviar(m);
            observar(m);
          },
          onerror: (e) => {
            console.error("Live error", e?.message || e);
            enviar({ tipo: "error", mensaje: e?.message || "error de la Live API" });
            registrarEvento(sesionId, { tipo: "sistema", texto: `error: ${e?.message || "Live API"}` });
          },
          onclose: (e) => {
            console.info("Live cerrada", e?.code, e?.reason || "");
            if (!cerradoPorCliente && ws.readyState === ws.OPEN) ws.close(4000, (e?.reason || "live cerrada").slice(0, 120));
          },
        },
      });
      enviar({ tipo: "listo", modelo: MODELO_LIVE, reanudado: !!handle, sesionId });
      registrarEvento(sesionId, { tipo: "sistema", texto: reanudando ? "reconexión" : "inicio de sesión", pregunta: reg.preguntaActual });
    } catch (e) {
      console.error("No se pudo abrir la sesión Live", e);
      enviar({ tipo: "error", mensaje: e?.message || String(e) });
      return ws.close(4001, "no se pudo abrir la sesión");
    }

    // Observa los mensajes de la Live API para armar el registro (transcripciones por turno, herramientas, tokens)
    function observar(m) {
      const sc = m.serverContent;
      if (sc) {
        if (sc.inputTranscription?.text) reg.bufUsuario += sc.inputTranscription.text;
        if (sc.outputTranscription?.text) reg.bufTutora += sc.outputTranscription.text;
        if (sc.interrupted) volcarTutora(true);
        if (sc.turnComplete) {
          volcarUsuario();
          volcarTutora(false);
        }
      }
      if (m.toolCall?.functionCalls?.length) {
        volcarUsuario();
        volcarTutora(false);
        for (const fc of m.toolCall.functionCalls) {
          const a = fc.args || {};
          // Guarda el número pedido por id de llamada (la respuesta del navegador no lo trae)
          reg.ultimasLlamadas = { ...(reg.ultimasLlamadas || {}), [fc.id]: a.numero };
          registrarEvento(sesionId, { tipo: "herramienta", texto: fc.name, pregunta: reg.preguntaActual, datos: a });
          if (fc.name === "mostrar_pregunta" && a.numero != null) {
            reg.preguntaActual = Number(a.numero);
            actualizarSesion(sesionId, { preguntaActual: reg.preguntaActual });
          } else if (fc.name === "marcar_resultado" && a.numero != null) {
            actualizarSesion(sesionId, { resultado: { numero: Number(a.numero), estado: a.estado === "dominada" ? "dominada" : "reforzar", nota: a.nota } });
          } else if (fc.name === "finalizar_sesion") {
            actualizarSesion(sesionId, { estado: "completada", resumenFinal: a.resumen || "" });
          }
        }
      }
      if (m.usageMetadata?.totalTokenCount) {
        actualizarSesion(sesionId, { tokens: { entrada: m.usageMetadata.promptTokenCount || 0, salida: m.usageMetadata.responseTokenCount || m.usageMetadata.candidatesTokenCount || 0, total: m.usageMetadata.totalTokenCount || 0 } });
      }
    }

    ws.on("message", (raw) => {
      if (!sesion) return;
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      try {
        if (m.tipo === "audio" && m.data) {
          reg.bloquesAudio++;
          sesion.sendRealtimeInput({ audio: { data: m.data, mimeType: "audio/pcm;rate=16000" } });
        } else if (m.tipo === "diagnostico") {
          // Datos del micrófono y navegador que manda la página (para entender fallos en otros equipos)
          const { tipo, evento, ...datos } = m;
          const texto = `diagnóstico: ${String(evento || "").slice(0, 60)}`;
          const json = JSON.stringify(datos);
          registrarEvento(sesionId, { tipo: "sistema", texto, pregunta: reg.preguntaActual, datos: json.length < 2000 ? datos : { recortado: json.slice(0, 2000) } });
        } else if (m.tipo === "texto" && m.texto) {
          sesion.sendClientContent({ turns: [{ role: "user", parts: [{ text: String(m.texto) }] }], turnComplete: true });
          registrarEvento(sesionId, { tipo: "usuario", texto: String(m.texto), pregunta: reg.preguntaActual, datos: { escrito: true } });
        } else if (m.tipo === "toolResponse" && Array.isArray(m.functionResponses)) {
          // Añade la ficha de la pregunta a la respuesta de mostrar_pregunta / consultar_pregunta
          const respuestas = m.functionResponses.map((fr) => {
            if ((fr.name !== "mostrar_pregunta" && fr.name !== "consultar_pregunta") || fr.response?.error) return fr;
            const n = Number(reg.ultimasLlamadas?.[fr.id] ?? reg.preguntaActual);
            const p = curso.preguntas.find((q) => q.numero === n);
            return p ? { ...fr, response: { ...fr.response, ficha: textoPregunta(p) } } : fr;
          });
          sesion.sendToolResponse({ functionResponses: respuestas });
        }
      } catch (e) {
        console.warn("Error reenviando a Live", e?.message || e);
      }
    });

    ws.on("close", (code, reason) => {
      cerradoPorCliente = true;
      volcarUsuario();
      volcarTutora(false);
      // ~10 bloques por segundo de micrófono abierto; 0 significa que la página nunca envió audio
      registrarEvento(sesionId, { tipo: "sistema", texto: `fin de conexión: ${reg.bloquesAudio} bloques de audio recibidos (~${Math.round(reg.bloquesAudio / 10)} s)`, pregunta: reg.preguntaActual });
      try { sesion?.close(); } catch {}
      // Si el cliente cerró a propósito (1000) la sesión termina; si fue caída (otro código), puede reconectar con el mismo id.
      if (code === 1000 || code === 1001) cerrarSesion(sesionId, reason?.toString() || "cierre del cliente");
      else actualizarSesion(sesionId, { estado: "interrumpida" });
    });
  });

  return wss;
}
