import { body, handle } from "@/lib/http";
import { BrainPatch } from "@/lib/schemas";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export function PATCH(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    return (await getEngine()).brainUpdate(id, await body(req, BrainPatch));
  });
}

export function DELETE(_req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    await (await getEngine()).brainDelete(id);
    return { ok: true };
  });
}
