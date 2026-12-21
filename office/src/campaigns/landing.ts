// Páginas por sector y ciudad («SEO programático»): una página útil por cada combinación de la campaña
// de España, con su calculadora de llamadas perdidas y el formulario de auditoría gratuita.
// Quien deja sus datos ya pidió que le contacten: es un lead con consentimiento (base legal en toda la UE).
import { buildSpainCampaign, REGIONES, SECTORES_ES } from "./spain";
import type { CampaignSector } from "./asturias";

/** Slug legible para URL: «Talavera de la Reina» → «talavera-de-la-reina». */
export const urlSlug = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Supuestos de la calculadora por sector (editables por el visitante): llamadas al día y valor de un cliente nuevo. */
export const CALC_DEFAULTS: Record<string, { callsPerDay: number; valueEur: number; noun: string }> = {
  hosteleria: { callsPerDay: 15, valueEur: 180, noun: "reserva" },
  "clinicas-dentales": { callsPerDay: 25, valueEur: 450, noun: "paciente nuevo" },
  fisioterapia: { callsPerDay: 15, valueEur: 240, noun: "paciente nuevo" },
  veterinarias: { callsPerDay: 20, valueEur: 200, noun: "cliente nuevo" },
  asesorias: { callsPerDay: 12, valueEur: 900, noun: "cliente nuevo" },
  abogados: { callsPerDay: 8, valueEur: 1500, noun: "asunto nuevo" },
  inmobiliarias: { callsPerDay: 18, valueEur: 3000, noun: "operación" },
  talleres: { callsPerDay: 15, valueEur: 280, noun: "reparación" },
  reformas: { callsPerDay: 10, valueEur: 4000, noun: "obra" },
  industria: { callsPerDay: 10, valueEur: 2500, noun: "pedido" },
  agroalimentario: { callsPerDay: 10, valueEur: 600, noun: "pedido" },
  academias: { callsPerDay: 12, valueEur: 500, noun: "alumno" },
};
const FALLBACK = { callsPerDay: 12, valueEur: 400, noun: "cliente nuevo" };
export const calcDefaults = (sectorKey: string) => CALC_DEFAULTS[sectorKey] ?? FALLBACK;

export { lostPerMonth } from "./calc";

export interface LandingCity { slug: string; name: string; province: string; region: string }
export interface LandingPage { sector: CampaignSector; city: LandingCity }

let cache: { cities: Map<string, LandingCity>; sectors: Map<string, CampaignSector> } | null = null;
function index() {
  if (cache) return cache;
  const c = buildSpainCampaign();
  const regionOf = new Map<string, string>();
  for (const r of REGIONES) for (const p of r.provinces) for (const city of p.cities) regionOf.set(city, r.label);
  const cities = new Map<string, LandingCity>();
  for (const name of c.municipalities) {
    const s = urlSlug(name);
    if (!cities.has(s)) cities.set(s, { slug: s, name, province: c.provinceOf![name]!, region: regionOf.get(name) ?? "" });
  }
  cache = { cities, sectors: new Map(SECTORES_ES.map((s) => [s.key, s])) };
  return cache;
}

export const landingCities = () => [...index().cities.values()];
export const landingSectors = () => [...index().sectors.values()];

export function landingPage(sectorKey: string, citySlug: string): LandingPage | null {
  const { cities, sectors } = index();
  const sector = sectors.get(sectorKey), city = cities.get(citySlug);
  return sector && city ? { sector, city } : null;
}

export const landingPath = (sectorKey: string, citySlug: string) => `/oficina-virtual/${sectorKey}/${citySlug}`;

/** Texto del gancho del sector aplicado a la ciudad (sin nombre de empresa: es una página pública). */
export function pageCopy(p: LandingPage) {
  const fill = (t: string) => t.replaceAll("{{empresa}}", `su ${p.sector.label}`).replaceAll("{{ciudad}}", p.city.name);
  return {
    title: `Oficina virtual con IA para ${p.sector.label} en ${p.city.name}`,
    description: `Atención de llamadas, citas y presupuestos 24/7 para ${p.sector.label} en ${p.city.name} (${p.city.province}). Calcula cuánto pierdes por llamadas sin atender y pide una auditoría gratuita.`,
    hook: fill(p.sector.hooks[0] ?? ""),
    pains: p.sector.pains,
    idea: fill(p.sector.ideas[0] ?? ""),
    objections: p.sector.objections.slice(0, 4),
  };
}
