import { handle } from "@/lib/http";
import { engineFor } from "@/platform/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Server-Sent Events: una instantánea por cada tick o acción. */
export async function GET(req: Request) {
  let engine: Awaited<ReturnType<typeof engineFor>>;
  try { engine = await engineFor(req, "read"); } catch (e) { return handle(async () => { throw e; }); }
  const enc = new TextEncoder();
  let unsubscribe = () => {};
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) => {
        try { controller.enqueue(enc.encode(`data: ${JSON.stringify(data)}\n\n`)); } catch { /* cerrado */ }
      };
      send({ ...(await engine.snapshot()), running: engine.running });
      unsubscribe = engine.subscribe((s) => send({ ...s, running: engine.running }));
      ping = setInterval(() => { try { controller.enqueue(enc.encode(": ping\n\n")); } catch { /* cerrado */ } }, 15000);
      req.signal.addEventListener("abort", () => { unsubscribe(); clearInterval(ping); try { controller.close(); } catch { /* ya cerrado */ } });
    },
    cancel() { unsubscribe(); clearInterval(ping); },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" },
  });
}
