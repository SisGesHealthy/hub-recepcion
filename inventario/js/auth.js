// Sesión de Microsoft. Nunca bloquea el conteo: si vence o no hay señal, los
// conteos esperan en el equipo y la barra ofrece volver a entrar.
import { CONFIG } from "./config.js";
const SCOPES = [`${CONFIG.sp.host}/AllSites.Write`];
let app = null, listo = null, cuenta = null;
export class SesionVencida extends Error {}
class SinRespuesta extends Error {}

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
  let reloj;
  try {
    // Solo token guardado o de renovación (dura 24 h). El intento extra de MSAL por
    // iframe aquí nunca funciona: tardaba 10 s y su "timed_out" parecía falta de señal.
    const pedido = app.acquireTokenSilent({ scopes: SCOPES, account: cuenta, cacheLookupPolicy: msal.CacheLookupPolicy.AccessTokenAndRefreshToken });
    const limite = new Promise((_, mal) => (reloj = setTimeout(() => mal(new SinRespuesta()), 30000)));
    return (await Promise.race([pedido, limite])).accessToken;
  } catch (e) {
    if (!navigator.onLine || e instanceof SinRespuesta || /network|fetch|post_request_failed|get_request_failed|endpoints_resolution/i.test(e.errorCode + e.message)) throw new Error("Sin conexión");
    throw new SesionVencida("La sesión de Microsoft venció: toca para volver a entrar.");
  } finally {
    clearTimeout(reloj);
  }
}
