import { randomBytes } from "node:crypto";

import type { Lead } from "@/domain/types";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** Código de referido de un cliente ganado (para su enlace /f/<clave>?ref=<código>). Se crea una vez. */
export function ensureReferralCode(lead: Lead): string {
  const cur = lead.metadata.referralCode;
  if (typeof cur === "string" && cur) return cur;
  const code = [...randomBytes(10)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  lead.metadata.referralCode = code;
  return code;
}
