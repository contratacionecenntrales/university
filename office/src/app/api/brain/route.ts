import { body, handle } from "@/lib/http";
import { BrainCreate } from "@/lib/schemas";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handle(async () => (await engineFor(req, "read")).store.read((d) => structuredClone(d.brain)));
}

export function POST(req: Request) {
  return handle(async () => (await engineFor(req, "operate")).brainAdd(await body(req, BrainCreate)));
}
