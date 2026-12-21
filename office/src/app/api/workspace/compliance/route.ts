import { z } from "zod";

import { CONFIRM_PHRASE, COUNTRY_RULES } from "@/compliance/rules";
import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";
import { getPlatform, PlatformError } from "@/platform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Reglas por país y autorizaciones vigentes del espacio. */
export function GET(req: Request) {
  return handle(async () => {
    const { engine } = await workspaceEngine(req, "read");
    const compliance = await engine.store.read((d) => structuredClone(d.policy.compliance));
    return { rules: Object.values(COUNTRY_RULES), compliance };
  });
}

const Body = z.object({
  country: z.string().length(2),
  coldEmailAck: z.boolean(),
  /** Al autorizar hay que escribir la frase de confirmación (queda en la auditoría). */
  confirm: z.string().max(80).optional(),
}).strict();

/** Autoriza o retira el email en frío en un país que exige consentimiento previo (responsable de la empresa). */
export function POST(req: Request) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "configure");
    const b = await body(req, Body);
    const rule = COUNTRY_RULES[b.country.toUpperCase()];
    if (b.coldEmailAck && rule?.coldEmail !== "consent") throw new PlatformError("Ese país no necesita esta autorización");
    if (b.coldEmailAck && b.confirm?.trim().toUpperCase() !== CONFIRM_PHRASE) throw new PlatformError(`Escribe «${CONFIRM_PHRASE}» para confirmarlo`);
    const by = access.user.name || access.user.email;
    await engine.setColdEmailAck(b.country, b.coldEmailAck, by);
    await getPlatform().log({ workspaceId: access.workspace.id, userId: access.user.id, action: b.coldEmailAck ? "compliance.cold_email_ack" : "compliance.cold_email_revoke",
      detail: { country: b.country.toUpperCase(), law: rule?.law ?? null } });
    return { ok: true };
  });
}
