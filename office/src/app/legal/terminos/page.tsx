import type { Metadata } from "next";

import { LegalPage } from "@/components/platform/LegalPage";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Términos del servicio · ${BRAND.name}` };

export default function Terms() {
  return (
    <LegalPage title="Términos del servicio">
      <p>Estos términos regulan el uso de {BRAND.name}, servicio prestado por {BRAND.company} (en adelante, «el proveedor») a empresas y profesionales (en adelante, «el cliente»).</p>
      <h2>1. Objeto</h2>
      <p>El servicio ofrece agentes de software con inteligencia artificial para captación comercial, comunicación con contactos profesionales, llamadas, agenda y análisis de campañas, operados según las reglas que configura el cliente.</p>
      <h2>2. Responsabilidad del cliente</h2>
      <p>El cliente es responsable del tratamiento de los datos de sus contactos y de que sus comunicaciones cumplan la normativa aplicable (RGPD, LOPDGDD, LSSI-CE y normas de telecomunicaciones), de disponer de base legal para cada contacto y de configurar límites, horarios y aprobaciones adecuados. Las campañas publicitarias se crean en pausa y su activación e inversión son decisión del cliente.</p>
      <h2>3. Suscripción y pago</h2>
      <p>Planes mensuales con prueba gratuita. La suscripción se renueva automáticamente hasta su cancelación desde la sección de facturación. Los precios no incluyen impuestos. Los costes de proveedores externos se facturan por dichos proveedores.</p>
      <h2>4. Disponibilidad y soporte</h2>
      <p>El proveedor aplicará medios razonables para mantener el servicio disponible y atenderá el soporte en {BRAND.supportEmail}.</p>
      <h2>5. Datos</h2>
      <p>El proveedor actúa como encargado del tratamiento respecto de los datos que el cliente introduce, conforme al acuerdo de encargo y a la política de privacidad. El cliente puede exportar y eliminar sus datos en cualquier momento.</p>
      <h2>6. Limitación de responsabilidad</h2>
      <p>Las salidas generadas por IA pueden contener errores; el cliente debe supervisar las comunicaciones y decisiones relevantes.</p>
      <h2>7. Ley aplicable</h2>
      <p>Legislación española. Juzgados y tribunales del domicilio del proveedor, salvo norma imperativa en contrario.</p>
    </LegalPage>
  );
}
