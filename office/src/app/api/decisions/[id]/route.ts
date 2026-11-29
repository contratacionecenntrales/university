import { z } from "zod";

import { body, handle } from "@/lib/http";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ optionId: z.string().min(1), note: z.string().max(500).optional() });

export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { optionId, note } = await body(req, Body);
    await (await getEngine()).resolve(decodeURIComponent(id), optionId, note ?? "");
    return { ok: true };
  });
}
