import { z } from "zod";

import { body, handle } from "@/lib/http";
import { workspaceEngine } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ taskId: z.string().min(1).max(100), result: z.enum(["done", "sold", "declined", "no_answer"]) }).strict();

/** Apunta el resultado de una tarea de cliente: llamada de éxito hecha, ampliación vendida o rechazada. */
export function POST(req: Request, { params }: { params: Promise<{ clientId: string }> }) {
  return handle(async () => {
    const { engine, access } = await workspaceEngine(req, "operate");
    const { taskId, result } = await body(req, Body);
    await engine.completeClientTask(decodeURIComponent((await params).clientId), taskId, result, access.user.name || access.user.email);
    return { ok: true };
  });
}
