// Prueba del proxy: abre /ws/live con el curso de prueba, envía un saludo en texto y comprueba audio, transcripción y toolCall.
import WebSocket from "ws";
const ws = new WebSocket(`ws://localhost:${process.env.PORT || 8090}/ws/live?videoId=PRUEBA00001&pregunta=1`);
let audio = 0, texto = "", tools = [], listo = false;
const t0 = Date.now();
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.tipo === "listo") { listo = true; console.log("listo en", Date.now() - t0, "ms, modelo", m.modelo); ws.send(JSON.stringify({ tipo: "texto", texto: "Hola, ya estoy listo. Empecemos." })); }
  if (m.tipo === "error") console.log("ERROR", m.mensaje);
  for (const p of m.serverContent?.modelTurn?.parts || []) if (p.inlineData?.data) audio += p.inlineData.data.length;
  if (m.serverContent?.outputTranscription?.text) texto += m.serverContent.outputTranscription.text;
  if (m.toolCall?.functionCalls) {
    tools.push(...m.toolCall.functionCalls.map((f) => `${f.name}(${JSON.stringify(f.args)})`));
    ws.send(JSON.stringify({ tipo: "toolResponse", functionResponses: m.toolCall.functionCalls.map((f) => ({ id: f.id, name: f.name, response: { result: "ok, en pantalla" } })) }));
  }
});
ws.on("close", (c, r) => console.log("cerrado", c, r.toString()));
setTimeout(() => {
  console.log(`audio b64 chars=${audio}\ntools=${tools.join(" | ")}\ntutora dijo: "${texto}"`);
  ws.close(); process.exit(0);
}, 25000);
