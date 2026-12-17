// Sesión de Microsoft. Nunca bloquea el conteo: si vence o no hay señal, los
// conteos esperan en el equipo y la barra ofrece volver a entrar.
import { CONFIG } from "./config.js";
const SCOPES = [`${CONFIG.sp.host}/AllSites.Write`];
let app = null, listo = null, cuenta = null;
export class SesionVencida extends Error {}

export function iniciar() {
  return (listo ||= (async () => {
    app = new msal.PublicClientApplication({ auth: { clientId: CONFIG.msal.clientId, authority: CONFIG.msal.authority, redirectUri: CONFIG.msal.redirectUri }, cache: { cacheLocation: "localStorage" } });
    await app.initialize();
    const r = await app.handleRedirectPromise().catch((e) => (console.warn("Regreso de Microsoft:", e), null));
    const tenant = CONFIG.msal.authority.split("/").pop();
    cuenta = r?.account || app.getActiveAccount() || app.getAllAccounts().find((a) => a.tenantId === tenant) || null;
    if (cuenta) app.setActiveAccount(cuenta);
    return cuenta && { nombre: cuenta.name, correo: cuenta.username.toLowerCase() };
  })().catch((e) => {
    listo = null;
    throw e;
  }));
}
export async function entrar(elegir = true) {
  await iniciar();
  return app.loginRedirect({ scopes: SCOPES, ...(elegir ? { prompt: "select_account" } : { account: cuenta, loginHint: cuenta?.username }) });
}
export async function token() {
  await iniciar();
  if (!cuenta) throw new SesionVencida("Inicia sesión con la cuenta de Microsoft.");
  try {
    return (await app.acquireTokenSilent({ scopes: SCOPES, account: cuenta })).accessToken;
  } catch (e) {
    if (!navigator.onLine || /network|fetch|timeout|timed_out/i.test(e.errorCode + e.message)) throw new Error("Sin conexión");
    throw new SesionVencida("La sesión de Microsoft venció: toca para volver a entrar.");
  }
}
