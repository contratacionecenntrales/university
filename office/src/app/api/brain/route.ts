import { body, handle } from "@/lib/http";
import { BrainCreate } from "@/lib/schemas";
import { getEngine } from "@/orchestrator/engine";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  return handle(async () => (await getEngine()).store.read((d) => structuredClone(d.brain)));
}

export function POST(req: Request) {
  return handle(async () => (await getEngine()).brainAdd(await body(req, BrainCreate)));
}
