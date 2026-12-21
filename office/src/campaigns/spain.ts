// Campañas para toda España: eliges comunidades autónomas y sectores, y se genera la campaña
// (municipios con su provincia, búsquedas, dolores, ganchos, objeciones y secuencia).
// Los sectores parten de la campaña de Asturias, ya probada, con búsquedas válidas en todo el país.
import { ASTURIAS_OFICINAS_VIRTUALES as AST, MUNICIPIOS as AST_MUNICIPIOS, type Campaign, type CampaignSector } from "./asturias";

export interface Region { key: string; label: string; provinces: { name: string; cities: string[] }[] }

/** Municipios con más actividad empresarial de cada comunidad, agrupados por provincia. */
export const REGIONES: Region[] = [
  { key: "andalucia", label: "Andalucía", provinces: [
    { name: "Sevilla", cities: ["Sevilla", "Dos Hermanas", "Alcalá de Guadaíra", "Utrera"] },
    { name: "Málaga", cities: ["Málaga", "Marbella", "Vélez-Málaga", "Fuengirola", "Torremolinos", "Estepona", "Benalmádena"] },
    { name: "Córdoba", cities: ["Córdoba", "Lucena"] },
    { name: "Granada", cities: ["Granada", "Motril"] },
    { name: "Cádiz", cities: ["Cádiz", "Jerez de la Frontera", "Algeciras", "San Fernando", "El Puerto de Santa María"] },
    { name: "Almería", cities: ["Almería", "Roquetas de Mar", "El Ejido"] },
    { name: "Huelva", cities: ["Huelva", "Lepe"] },
    { name: "Jaén", cities: ["Jaén", "Linares"] },
  ] },
  { key: "aragon", label: "Aragón", provinces: [
    { name: "Zaragoza", cities: ["Zaragoza", "Calatayud", "Utebo"] },
    { name: "Huesca", cities: ["Huesca", "Monzón", "Barbastro"] },
    { name: "Teruel", cities: ["Teruel", "Alcañiz"] },
  ] },
  { key: "asturias", label: "Asturias", provinces: [{ name: "Asturias", cities: AST_MUNICIPIOS }] },
  { key: "baleares", label: "Illes Balears", provinces: [
    { name: "Illes Balears", cities: ["Palma", "Calvià", "Manacor", "Ibiza", "Llucmajor", "Maó", "Inca"] },
  ] },
  { key: "canarias", label: "Canarias", provinces: [
    { name: "Las Palmas", cities: ["Las Palmas de Gran Canaria", "Telde", "Arrecife", "Puerto del Rosario", "San Bartolomé de Tirajana"] },
    { name: "Santa Cruz de Tenerife", cities: ["Santa Cruz de Tenerife", "San Cristóbal de La Laguna", "Arona", "Adeje", "Puerto de la Cruz"] },
  ] },
  { key: "cantabria", label: "Cantabria", provinces: [
    { name: "Cantabria", cities: ["Santander", "Torrelavega", "Castro Urdiales", "Camargo", "Laredo", "Santoña"] },
  ] },
  { key: "castilla-la-mancha", label: "Castilla-La Mancha", provinces: [
    { name: "Toledo", cities: ["Toledo", "Talavera de la Reina", "Illescas"] },
    { name: "Ciudad Real", cities: ["Ciudad Real", "Puertollano", "Tomelloso"] },
    { name: "Albacete", cities: ["Albacete", "Hellín"] },
    { name: "Guadalajara", cities: ["Guadalajara", "Azuqueca de Henares"] },
    { name: "Cuenca", cities: ["Cuenca"] },
  ] },
  { key: "castilla-y-leon", label: "Castilla y León", provinces: [
    { name: "Valladolid", cities: ["Valladolid", "Medina del Campo"] },
    { name: "Burgos", cities: ["Burgos", "Miranda de Ebro", "Aranda de Duero"] },
    { name: "León", cities: ["León", "Ponferrada", "San Andrés del Rabanedo"] },
    { name: "Salamanca", cities: ["Salamanca"] },
    { name: "Palencia", cities: ["Palencia"] },
    { name: "Zamora", cities: ["Zamora"] },
    { name: "Segovia", cities: ["Segovia"] },
    { name: "Ávila", cities: ["Ávila"] },
    { name: "Soria", cities: ["Soria"] },
  ] },
  { key: "cataluna", label: "Cataluña", provinces: [
    { name: "Barcelona", cities: ["Barcelona", "L'Hospitalet de Llobregat", "Badalona", "Terrassa", "Sabadell", "Mataró", "Granollers"] },
    { name: "Girona", cities: ["Girona", "Figueres", "Lloret de Mar", "Blanes"] },
    { name: "Tarragona", cities: ["Tarragona", "Reus", "Salou", "Tortosa"] },
    { name: "Lleida", cities: ["Lleida"] },
  ] },
  { key: "comunidad-valenciana", label: "Comunitat Valenciana", provinces: [
    { name: "Valencia", cities: ["Valencia", "Torrent", "Gandia", "Paterna", "Sagunto"] },
    { name: "Alicante", cities: ["Alicante", "Elche", "Torrevieja", "Benidorm", "Orihuela", "Dénia"] },
    { name: "Castellón", cities: ["Castellón de la Plana", "Vila-real", "Benicàssim"] },
  ] },
  { key: "extremadura", label: "Extremadura", provinces: [
    { name: "Badajoz", cities: ["Badajoz", "Mérida", "Don Benito"] },
    { name: "Cáceres", cities: ["Cáceres", "Plasencia"] },
  ] },
  { key: "galicia", label: "Galicia", provinces: [
    { name: "A Coruña", cities: ["A Coruña", "Santiago de Compostela", "Ferrol"] },
    { name: "Pontevedra", cities: ["Vigo", "Pontevedra", "Vilagarcía de Arousa"] },
    { name: "Lugo", cities: ["Lugo"] },
    { name: "Ourense", cities: ["Ourense"] },
  ] },
  { key: "madrid", label: "Comunidad de Madrid", provinces: [
    { name: "Madrid", cities: ["Madrid", "Móstoles", "Alcalá de Henares", "Fuenlabrada", "Leganés", "Getafe", "Alcorcón",
      "Torrejón de Ardoz", "Alcobendas", "Las Rozas de Madrid", "Pozuelo de Alarcón", "Majadahonda"] },
  ] },
  { key: "murcia", label: "Región de Murcia", provinces: [
    { name: "Murcia", cities: ["Murcia", "Cartagena", "Lorca", "Molina de Segura"] },
  ] },
  { key: "navarra", label: "Navarra", provinces: [{ name: "Navarra", cities: ["Pamplona", "Tudela", "Barañáin"] }] },
  { key: "pais-vasco", label: "País Vasco", provinces: [
    { name: "Bizkaia", cities: ["Bilbao", "Barakaldo", "Getxo"] },
    { name: "Gipuzkoa", cities: ["Donostia-San Sebastián", "Irun", "Eibar"] },
    { name: "Álava", cities: ["Vitoria-Gasteiz"] },
  ] },
  { key: "la-rioja", label: "La Rioja", provinces: [{ name: "La Rioja", cities: ["Logroño", "Calahorra"] }] },
  { key: "ceuta", label: "Ceuta", provinces: [{ name: "Ceuta", cities: ["Ceuta"] }] },
  { key: "melilla", label: "Melilla", provinces: [{ name: "Melilla", cities: ["Melilla"] }] },
];

/** Búsquedas en Google Maps válidas en toda España ({municipio} y {provincia} se sustituyen). */
const NATIONAL_QUERIES: Record<string, string[]> = {
  hosteleria: ["hotel en {municipio}, {provincia}", "casa rural en {municipio}, {provincia}", "apartamentos turísticos en {municipio}, {provincia}", "restaurante en {municipio}, {provincia}"],
  agroalimentario: ["bodega en {municipio}, {provincia}", "quesería en {municipio}, {provincia}", "almazara en {municipio}, {provincia}", "conservera en {municipio}, {provincia}"],
};

/** Los sectores de la campaña, con búsquedas y ganchos válidos en cualquier provincia. */
export const SECTORES_ES: CampaignSector[] = AST.sectors.map((s) => ({
  ...structuredClone(s),
  queries: NATIONAL_QUERIES[s.key] ?? s.queries.map((q) => q.replace(", Asturias", ", {provincia}")),
  hooks: s.hooks.map((h) => h.replace(" en Asturias", "")),
}));

export const ALL_REGIONS = REGIONES.map((r) => r.key);

export class CampaignInputError extends Error {
  override name = "PlatformError";
  status = 400;
}

/** Genera la campaña «Oficinas virtuales con IA» para las comunidades y sectores elegidos. */
export function buildSpainCampaign(opts: { regions?: string[]; sectors?: string[] } = {}): Campaign {
  const regionKeys = [...new Set(opts.regions?.length ? opts.regions : ALL_REGIONS)];
  const regions = regionKeys.map((k) => REGIONES.find((r) => r.key === k));
  if (regions.some((r) => !r)) throw new CampaignInputError(`Comunidad desconocida: ${regionKeys.filter((k) => !REGIONES.some((r) => r.key === k)).join(", ")}`);
  const sectorKeys = opts.sectors?.length ? [...new Set(opts.sectors)] : SECTORES_ES.map((s) => s.key);
  const sectors = sectorKeys.map((k) => SECTORES_ES.find((s) => s.key === k));
  if (sectors.some((s) => !s)) throw new CampaignInputError(`Sector desconocido: ${sectorKeys.filter((k) => !SECTORES_ES.some((s) => s.key === k)).join(", ")}`);

  const provinceOf: Record<string, string> = {};
  for (const r of regions as Region[]) for (const p of r.provinces) for (const c of p.cities) provinceOf[c] = p.name;
  const all = regionKeys.length === REGIONES.length;
  const labels = (regions as Region[]).map((r) => r.label);
  const region = all ? "España" : labels.length <= 3 ? labels.join(", ") : `${labels.length} comunidades`;
  const steps = AST.steps.map((st) => ({ ...st, body: st.body.replace("negocios de Asturias", "negocios de {{provincia}}") }));
  return {
    ...structuredClone(AST),
    id: `espana-oficinas-virtuales:${all ? "todas" : [...regionKeys].sort().join("+")}:${sectorKeys.length === SECTORES_ES.length ? "todos" : [...sectorKeys].sort().join("+")}`,
    name: `Oficinas virtuales con IA · ${region}`,
    region,
    country: "ES",
    municipalities: Object.keys(provinceOf),
    provinceOf,
    sectors: structuredClone(sectors as CampaignSector[]),
    steps,
  };
}
