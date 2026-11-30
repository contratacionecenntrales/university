import { z } from "zod";

import { body, handle } from "@/lib/http";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({ message: z.string().min(1).max(2000), saveAsRule: z.boolean().default(false) });

export function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { message, saveAsRule } = await body(req, Body);
    return { answer: await (await engineFor(req, "operate")).command(id, message, saveAsRule) };
  });
}
