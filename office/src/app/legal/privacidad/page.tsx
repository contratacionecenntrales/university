import type { Metadata } from "next";

import { LegalPage } from "@/components/platform/LegalPage";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Política de privacidad · ${BRAND.name}` };

export default function Privacy() {
  return (
    <LegalPage title="Política de privacidad">
      <h2>Responsable</h2>
      <p>{BRAND.company}. Contacto: {BRAND.supportEmail}.</p>
      <h2>Datos de los usuarios de la plataforma</h2>
      <p>Nombre, email y datos de uso de las cuentas, para prestar el servicio, facturar y garantizar la seguridad (base legal: ejecución del contrato e interés legítimo). Las contraseñas se guardan con hash irreversible.</p>
      <h2>Datos de los contactos de los clientes</h2>
      <p>Los datos de leads y contactos que cada cliente introduce se tratan por cuenta del cliente (encargo de tratamiento), en un espacio de datos separado, y solo para las finalidades que el cliente configura.</p>
      <h2>Subencargados</h2>
      <p>Proveedor de infraestructura, proveedor de IA (Anthropic) y procesador de pagos (Stripe). Completa la lista con tus proveedores reales y su ubicación.</p>
      <h2>Conservación</h2>
      <p>Mientras dure la relación contractual y los plazos legales. El cliente puede borrar su espacio en cualquier momento.</p>
      <h2>Derechos</h2>
      <p>Acceso, rectificación, supresión, oposición, limitación y portabilidad escribiendo a {BRAND.supportEmail}. Puedes reclamar ante la Agencia Española de Protección de Datos.</p>
    </LegalPage>
  );
}
