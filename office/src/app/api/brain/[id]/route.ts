import { body, handle } from "@/lib/http";
import { BrainPatch } from "@/lib/schemas";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export function PATCH(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    return (await engineFor(req, "operate")).brainUpdate(id, await body(req, BrainPatch));
  });
}

export function DELETE(req: Request, { params }: Params) {
  return handle(async () => {
    const { id } = await params;
    await (await engineFor(req, "operate")).brainDelete(id);
    return { ok: true };
  });
}
