// Conectores "sin conectar": en un espacio de trabajo REAL nunca se simula nada. Si un canal no está
// configurado, el agente que lo necesita espera (y lo dice) en lugar de inventar resultados.
import type {
  CalendarConnector, CrmConnector, EnrichmentConnector, LeadSourceConnector, LlmConnector, MessagingConnector,
  MetaAdsConnector, VoiceConnector,
} from "./types";

export class NotConnectedError extends Error {
  constructor(readonly connectorId: string, readonly label: string) {
    super(`${label} sin conectar: configúralo en Ajustes → Conexiones`);
    this.name = "NotConnectedError";
  }
}

const off = (id: string, label: string) => ({ id, label, mode: "off" as const, detail: "Sin conectar" });

export class Disconnected implements LlmConnector, LeadSourceConnector, EnrichmentConnector, MessagingConnector,
  VoiceConnector, CalendarConnector, CrmConnector, MetaAdsConnector {
  constructor(readonly id: string, readonly label: string) {}
  status() { return off(this.id, this.label); }
  private fail(): never { throw new NotConnectedError(this.id, this.label); }
  async complete(): Promise<never> { this.fail(); }
  async fetch(): Promise<never> { this.fail(); }
  async enrich(): Promise<never> { this.fail(); }
  async send(): Promise<never> { this.fail(); }
  async call(): Promise<never> { this.fail(); }
  async book(): Promise<never> { this.fail(); }
  async analyze(): Promise<never> { this.fail(); }
  async requestCampaign(): Promise<never> { this.fail(); }
  /** El CRM es opcional: sin conectar, los eventos simplemente no se envían. */
  async push(): Promise<void> { /* opcional */ }
}
