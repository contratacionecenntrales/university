// Utilidades de simulación: RNG determinista (sembrable para tests) y generadores de datos realistas.

export interface Rng {
  next(): number; // [0,1)
  int(min: number, max: number): number; // inclusivo
  pick<T>(arr: readonly T[]): T;
  chance(p: number): boolean;
}

export function createRng(seed = Date.now()): Rng {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    pick: (arr) => arr[Math.floor(next() * arr.length)]!,
    chance: (p) => next() < p,
  };
}

let counter = 0;
export function uid(prefix: string): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36).padStart(3, "0")}${Math.random().toString(36).slice(2, 6)}`;
}

export const SECTORS = ["clínica dental", "fisioterapia", "despacho de abogados", "gestoría", "inmobiliaria",
  "academia", "taller mecánico", "veterinaria", "centro de estética", "arquitectura"] as const;

/** Afinidad simulada de cada sector con la oferta (multiplica la probabilidad de respuesta). */
export const SECTOR_AFFINITY: Record<(typeof SECTORS)[number], number> = {
  "clínica dental": 1.5, fisioterapia: 1.3, "despacho de abogados": 1.0, gestoría: 1.2, inmobiliaria: 1.25,
  academia: 1.1, "taller mecánico": 0.8, veterinaria: 1.3, "centro de estética": 1.15, arquitectura: 0.7,
};

const CITIES = ["Madrid", "Barcelona", "Valencia", "Sevilla", "Bilbao", "Málaga", "Zaragoza", "Alicante", "Murcia", "Valladolid"];
const PREFIX: Record<string, string[]> = {
  "clínica dental": ["Clínica Dental", "Dental", "Centro Odontológico"],
  fisioterapia: ["Fisio", "Centro de Fisioterapia", "Fisioterapia"],
  "despacho de abogados": ["Abogados", "Bufete", "Despacho"],
  gestoría: ["Gestoría", "Asesoría", "Gestión"],
  inmobiliaria: ["Inmobiliaria", "Fincas", "Pisos"],
  academia: ["Academia", "Centro de Estudios", "Escuela"],
  "taller mecánico": ["Talleres", "Autos", "Mecánica"],
  veterinaria: ["Clínica Veterinaria", "Vet", "Hospital Veterinario"],
  "centro de estética": ["Estética", "Beauty", "Centro"],
  arquitectura: ["Estudio", "Arquitectos", "Taller de Arquitectura"],
};
const NAMES = ["Sol", "Norte", "Mediterráneo", "Alameda", "Prado", "Ribera", "Castilla", "Levante", "Montes", "Plaza",
  "Arco", "Luna", "Real", "Olivo", "Puerto", "Delta", "Nova", "Avenida", "Mirador", "Faro"];
const FIRST = ["Laura", "Carlos", "Marta", "Javier", "Lucía", "Pablo", "Elena", "Sergio", "Ana", "David", "Carmen", "Raúl", "Isabel", "Álvaro"];
const LAST = ["García", "Martínez", "López", "Sánchez", "Pérez", "Gómez", "Fernández", "Ruiz", "Díaz", "Moreno", "Muñoz", "Romero"];

export const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");

export interface FakeCompany {
  company: string;
  sector: (typeof SECTORS)[number];
  city: string;
  employees: number;
  domain: string;
}

export function fakeCompany(rng: Rng): FakeCompany {
  const sector = rng.pick(SECTORS);
  const city = rng.pick(CITIES);
  const company = `${rng.pick(PREFIX[sector]!)} ${rng.pick(NAMES)}${rng.chance(0.3) ? " " + city : ""}`;
  return { company, sector, city, employees: rng.int(2, 60), domain: `${slug(company)}${rng.int(1, 99)}.es` };
}

export function fakeContact(rng: Rng): string {
  return `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
}

export function fakePhone(rng: Rng): string {
  return `+34 6${rng.int(10, 99)} ${rng.int(100, 999)} ${rng.int(100, 999)}`;
}
