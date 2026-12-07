// Fábrica del cliente de Gemini. Por defecto usa Vertex AI (facturación normal de Google Cloud, sin prepago).
// En Cloud Run se autentica solo con la cuenta de servicio. En local: `gcloud auth application-default login`
// o, para pruebas rápidas, la variable GOOGLE_ACCESS_TOKEN con el resultado de `gcloud auth print-access-token`.
// Si se define GEMINI_API_KEY y USAR_VERTEX=0, usa la API de Gemini (AI Studio) con esa clave.
import { GoogleGenAI } from "@google/genai";

export const PROYECTO = process.env.GOOGLE_CLOUD_PROJECT || "educa-ascenso-voz";
export const REGION_LIVE = process.env.VERTEX_LOCATION_LIVE || "us-central1"; // la Live API no funciona en "global"
export const REGION_TEXTO = process.env.VERTEX_LOCATION_TEXT || "global";
const USAR_VERTEX = process.env.USAR_VERTEX !== "0";

let authClient = null;
async function opcionesAuth() {
  if (!process.env.GOOGLE_ACCESS_TOKEN) return undefined;
  if (!authClient) {
    const { OAuth2Client } = await import("google-auth-library");
    authClient = new OAuth2Client();
    authClient.setCredentials({ access_token: process.env.GOOGLE_ACCESS_TOKEN });
  }
  return { authClient };
}

/** Cliente para generateContent (texto/video). */
export async function clienteTexto() {
  if (!USAR_VERTEX) return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return new GoogleGenAI({ vertexai: true, project: PROYECTO, location: REGION_TEXTO, googleAuthOptions: await opcionesAuth() });
}

/** Cliente para la Live API (voz). */
export async function clienteLive() {
  if (!USAR_VERTEX) return new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return new GoogleGenAI({ vertexai: true, project: PROYECTO, location: REGION_LIVE, googleAuthOptions: await opcionesAuth() });
}

export const esVertex = USAR_VERTEX;
