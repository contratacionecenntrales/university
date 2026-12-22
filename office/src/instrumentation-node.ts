import { getEngines } from "./platform/engines";
import { runBillingNotices, runHandoffEmails, runReportEmails } from "./platform/notify";
import { getPlatform } from "./platform/service";

if (process.env.SKIP_BOOT !== "1") {
  getEngines().bootAll().catch((e) => console.error("[plataforma] arranque de espacios fallido", e));
  // Avisos de facturación (fin de prueba): al minuto de arrancar y después cada hora
  const tick = () => {
    runBillingNotices(getPlatform()).catch((e) => console.error("[plataforma] avisos de facturación", e));
    runReportEmails(getPlatform(), getEngines()).catch((e) => console.error("[plataforma] informes semanales", e));
    getEngines().refreshNetwork().catch((e) => console.error("[plataforma] red entre empresas", e));
  };
  setTimeout(tick, 60_000).unref();
  setInterval(tick, 3_600_000).unref();
  // Interesados listos: aviso por email en cuanto aparecen (cada 5 minutos)
  setInterval(() => { runHandoffEmails(getPlatform(), getEngines()).catch((e) => console.error("[plataforma] avisos de interesados", e)); }, 300_000).unref();
}
