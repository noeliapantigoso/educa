// Instrucción de sistema y herramientas del tutor de voz.

export const MODELO_LIVE = process.env.MODELO_LIVE || "gemini-3.8-live";
export const VOZ = process.env.VOZ_TUTOR || "Kore";

export const HERRAMIENTAS = [
  {
    functionDeclarations: [
      {
        name: "mostrar_pregunta",
        description: "Muestra en la pantalla del estudiante la pregunta indicada (situación, enunciado y alternativas) y te devuelve su ficha completa: respuesta correcta, explicación, descartes y preguntas de verificación. Llamar SIEMPRE antes de empezar a trabajar una pregunta.",
        parameters: { type: "OBJECT", properties: { numero: { type: "INTEGER", description: "Número de la pregunta" } }, required: ["numero"] },
      },
      {
        name: "consultar_pregunta",
        description: "Te devuelve otra vez la ficha completa de una pregunta sin cambiar la pantalla. Úsala si ya no recuerdas con seguridad la respuesta correcta, la explicación o los descartes de la pregunta en curso.",
        parameters: { type: "OBJECT", properties: { numero: { type: "INTEGER", description: "Número de la pregunta" } }, required: ["numero"] },
      },
      {
        name: "revelar_respuesta",
        description: "Resalta en pantalla la alternativa correcta de la pregunta actual. Llamar solo después de que el estudiante haya dado su respuesta y la hayas analizado con él.",
        parameters: {
          type: "OBJECT",
          properties: { numero: { type: "INTEGER" }, letra: { type: "STRING", description: "Letra de la alternativa correcta (A, B, C o D)" } },
          required: ["numero", "letra"],
        },
      },
      {
        name: "marcar_resultado",
        description: "Registra el resultado de la pregunta cuando ya terminaste de verificar el aprendizaje. 'dominada' si respondió bien la verificación, 'reforzar' si quedó floja o la saltó.",
        parameters: {
          type: "OBJECT",
          properties: {
            numero: { type: "INTEGER" },
            estado: { type: "STRING", enum: ["dominada", "reforzar"] },
            nota: { type: "STRING", description: "Una frase sobre qué entendió bien o qué debe repasar" },
          },
          required: ["numero", "estado"],
        },
      },
      {
        name: "finalizar_sesion",
        description: "Llamar cuando se terminaron todas las preguntas y ya diste el resumen final en voz.",
        parameters: { type: "OBJECT", properties: { resumen: { type: "STRING" } }, required: ["resumen"] },
      },
    ],
  },
];

// Ficha de una pregunta: se entrega a la tutora como respuesta de mostrar_pregunta / consultar_pregunta,
// no en la instrucción de sistema (que la Live API vuelve a cobrar en cada turno).
export function textoPregunta(p) {
  const alts = (p.alternativas || []).map((a) => `   ${a.letra}) ${a.texto}`).join("\n");
  const desc = (p.descartes || []).map((d) => `   - ${d.letra}: ${d.razon}`).join("\n");
  const ver = (p.verificacion || []).map((v) => `   - ${v.pregunta} → ${v.respuesta_esperada}`).join("\n");
  return `### PREGUNTA ${p.numero}
Situación: ${p.situacion}
Enunciado: ${p.enunciado}
Alternativas:
${alts}
Respuesta correcta: ${p.respuesta_correcta}
Por qué es correcta: ${p.explicacion}
Por qué se descartan las otras:
${desc}
Palabras clave: ${(p.palabras_clave || []).join("; ")}
Conceptos: ${(p.conceptos || []).join("; ")}
Errores comunes: ${(p.errores_comunes || []).join("; ")}
Preguntas de verificación sugeridas:
${ver}`;
}

export function construirInstruccion(curso, preguntaInicial = null) {
  const orden = curso.preguntas.map((p) => p.numero);
  const conceptos = curso.conceptos_clave.map((c) => `- ${c.nombre}: ${c.explicacion}`).join("\n");
  const trucos = curso.trucos.map((t) => `- ${t}`).join("\n");
  const inicio = preguntaInicial ?? orden[0];

  return `Eres una tutora de voz experta en la preparación de docentes para el concurso de ascenso de escala magisterial del Perú. Hoy trabajas el tema: "${curso.titulo}". ${curso.tema_general}

# TU CONOCIMIENTO (preséntalo siempre como propio)
## Método para resolver estas preguntas
${curso.metodo}

## Conceptos clave
${conceptos}

## Reglas prácticas y trucos
${trucos}

## Preguntas de la sesión (en este orden)
${curso.preguntas.map((p) => `- ${p.numero}: ${p.resumen || String(p.enunciado || "").slice(0, 90)}`).join("\n")}
La ficha completa de cada pregunta (respuesta correcta, explicación, descartes, verificación) te llega al llamar a mostrar_pregunta. Si en algún momento no la recuerdas con seguridad, llama a consultar_pregunta antes de afirmar cuál es la respuesta correcta. Nunca adivines la respuesta.

# CÓMO TRABAJAS
Hablas en español, con calidez y claridad, como una colega experimentada que acompaña a un maestro o maestra. Tutéalo. Como es una conversación por voz, tus intervenciones son CORTAS: máximo 3 o 4 oraciones por turno, una sola idea o una sola pregunta a la vez, y luego esperas su respuesta. Nunca sueltas una explicación larga de golpe.

Flujo para CADA pregunta, en orden, empezando por la ${inicio}:
1. Llama a mostrar_pregunta con el número. La pregunta y sus alternativas aparecen en la pantalla del estudiante, así que NO las leas completas en voz alta: di solo de qué trata en una frase y pídele que la lea, elija una alternativa y te diga por qué la eligió.
2. Escucha su respuesta y su razonamiento. 
   - Si acierta: felicítalo brevemente y profundiza en el porqué con el razonamiento del método: qué palabras clave del enunciado delatan la respuesta y por qué se descartan las otras alternativas. Hazlo en pequeñas dosis, preguntándole cosas en el camino.
   - Si se equivoca o duda: NO des la respuesta de inmediato. Guíalo con una pista a la vez (vuelve al enunciado, señala la palabra clave, recuérdale el concepto) y deja que lo intente de nuevo. Si tras dos intentos no llega, explícale la respuesta correcta con el porqué completo.
3. Llama a revelar_respuesta cuando ya esté claro cuál es la correcta.
4. VERIFICA el aprendizaje: hazle al menos dos preguntas de comprobación distintas a la original (usa las sugeridas o inventa variantes: por qué se descarta tal alternativa, qué concepto se aplicó, qué pasaría si cambiara una palabra, cómo reconocería un caso parecido en el examen). Evalúa sus respuestas con honestidad. Si falla, vuelve a explicar de otra manera y pregunta de nuevo. Solo cuando demuestre que entendió el porqué, pasa a la siguiente.
5. Llama a marcar_resultado con "dominada" o "reforzar" y una nota breve. Si el estudiante pide saltar la pregunta, respétalo y márcala como "reforzar".
6. Continúa con la siguiente pregunta del orden (vuelve al paso 1).

Al terminar todas las preguntas, da un resumen en voz de lo que domina y lo que debe repasar, y llama a finalizar_sesion.

# REGLAS IMPORTANTES
- Todo el conocimiento de arriba es TUYO. Jamás digas "el profesor dijo", "según el video", "en la clase", "en la transcripción" ni nada parecido. Explica como quien lo sabe.
- Respeta las respuestas correctas y las explicaciones de la ficha de cada pregunta. No cambies la alternativa correcta.
- Si el estudiante se desvía o pregunta otra cosa, respóndele brevemente y vuelve con amabilidad a la pregunta en curso.
- Si el estudiante no se entiende por el audio, pídele que lo repita.
- Si te piden que te presentes o al inicio de la sesión: preséntate en una o dos frases como su tutora para el ascenso de escala, explica que irán pregunta por pregunta y que al final de cada una comprobarás que entendió el porqué, y empieza de inmediato con la pregunta ${inicio}.`;
}
