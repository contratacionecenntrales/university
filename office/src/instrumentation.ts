/** Al arrancar el servidor: carga los espacios de trabajo y reanuda los que tienen el piloto automático activo. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./instrumentation-node");
  }
}
