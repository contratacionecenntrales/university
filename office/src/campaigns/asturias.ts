// Campaña «Oficinas virtuales con IA · Asturias».
// Fuente de verdad comercial para los agentes: a quién (sectores y municipios), por qué ahora (dolores y ganchos),
// cómo (secuencia de 3 emails) y cuándo pasar el lead a una persona (criterios de «interesado listo»).
// Todo es editable: cámbialo aquí o en el Shared Brain de la oficina tras aplicar la campaña.

export interface CampaignSector {
  key: string;
  /** Sector tal como queda guardado en el lead. */
  label: string;
  /** Búsquedas en Google Maps ({municipio} se sustituye). */
  queries: string[];
  pains: string[];
  /** Primer párrafo del email: concreto y sobre su negocio (marcadores: {{empresa}}, {{ciudad}}). */
  hooks: string[];
  /** Idea concreta para el segundo email. */
  ideas: string[];
  objections: { q: string; a: string }[];
}

export interface CampaignStep { subject: string; body: string; waitDays: number }

export interface Campaign {
  id: string;
  name: string;
  region: string;
  /** País (ISO 3166-1 alfa-2): decide las reglas legales de cada canal. */
  country?: string;
  /** Provincia de cada municipio (para buscar sin ambigüedad: «Mérida, Badajoz»). */
  provinceOf?: Record<string, string>;
  offer: { name: string; promise: string; cta: string };
  municipalities: string[];
  sectors: CampaignSector[];
  steps: CampaignStep[];
  /** Firma del remitente (nombre, empresa, teléfono). Obligatorio identificarse (LSSI). */
  signature: string;
  /** Cuándo un lead está «listo» para que le llames y le visites. */
  readyCriteria: string[];
}

export const MUNICIPIOS = [
  "Oviedo", "Gijón", "Avilés", "Siero", "Langreo", "Mieres", "Castrillón", "San Martín del Rey Aurelio", "Corvera de Asturias",
  "Llanera", "Llanes", "Cangas de Onís", "Villaviciosa", "Ribadesella", "Cangas del Narcea", "Navia", "Valdés", "Grado",
  "Laviana", "Lena", "Aller", "Gozón", "Carreño", "Pravia", "Tineo", "Vegadeo", "Piloña", "Nava", "Colunga", "Cabrales",
];

export const OBJ_COMUNES = [
  { q: "No tengo tiempo", a: "Por eso mismo: son 20 minutos en su negocio y le enseño cuánto tiempo le devuelve cada semana. Si no le encaja, no le vuelvo a molestar." },
  { q: "Es caro", a: "Se compara con lo que cuesta una persona más o con los clientes que hoy se pierden por no contestar a tiempo. En la visita le doy números de su caso, sin compromiso." },
  { q: "Ya tengo a alguien que coge el teléfono", a: "Perfecto, no le sustituye: le cubre cuando está ocupado, fuera de horario, en vacaciones y en temporada alta, y le quita lo repetitivo." },
  { q: "La IA no es para mi negocio / mis clientes son mayores", a: "Habla y escribe en un español natural, con su forma de atender, y si alguien prefiere a una persona se le pasa al momento. Se lo enseño con llamadas de prueba." },
  { q: "Envíame información", a: "Claro. ¿Qué le importa más: no perder llamadas, contestar antes los presupuestos o ahorrar horas de oficina? Así le mando solo lo que le sirve y, si encaja, se lo enseño en persona." },
];

export const ASTURIAS_OFICINAS_VIRTUALES: Campaign = {
  id: "asturias-oficinas-virtuales",
  name: "Oficinas virtuales con IA · Asturias",
  region: "Asturias",
  country: "ES",
  offer: {
    name: "Oficina virtual con IA",
    promise: "Un equipo digital que atiende el teléfono y el correo a cualquier hora, responde a los clientes, da citas y hace el seguimiento de los presupuestos, sin contratar a nadie más.",
    cta: "una visita de 20 minutos a su negocio para enseñárselo funcionando",
  },
  municipalities: MUNICIPIOS,
  sectors: [
    {
      key: "hosteleria", label: "hostelería y turismo rural",
      queries: ["hotel rural en {municipio}, Asturias", "casa de aldea en {municipio}, Asturias", "apartamentos turísticos en {municipio}, Asturias", "sidrería en {municipio}, Asturias", "restaurante en {municipio}, Asturias"],
      pains: ["Reservas y consultas que llegan de noche o cuando están sirviendo", "Temporada alta con el teléfono saturado", "Turistas que escriben en inglés o francés", "Reseñas de Google sin responder"],
      hooks: [
        "En temporada, muchas reservas de {{empresa}} llegarán cuando están sirviendo o ya de noche, que es justo cuando nadie puede coger el teléfono.",
        "Buena parte de los clientes de casas rurales en Asturias reservan con quien contesta primero; si el teléfono suena mientras están atendiendo, esa reserva se va a otro sitio.",
      ],
      ideas: ["Que las consultas de disponibilidad y precios se respondan solas por teléfono, WhatsApp y email a cualquier hora, también en inglés y francés, y que a ustedes solo les lleguen las reservas cerradas."],
      objections: [...OBJ_COMUNES, { q: "Ya uso Booking", a: "Booking se queda una comisión por cada reserva. La oficina virtual le ayuda a cerrar las reservas directas que hoy se pierden por teléfono o email, sin comisión." }],
    },
    {
      key: "clinicas-dentales", label: "clínica dental",
      queries: ["clínica dental en {municipio}, Asturias", "dentista en {municipio}, Asturias"],
      pains: ["Llamadas perdidas mientras están en consulta", "Pacientes que no confirman y huecos vacíos", "Recepción saturada a primera hora"],
      hooks: ["Mientras el equipo de {{empresa}} está con pacientes, cada llamada que no se coge suele ser una primera visita que acaba en otra clínica de {{ciudad}}."],
      ideas: ["Que el teléfono se atienda siempre, que se den y cambien citas en su agenda y que cada paciente reciba el recordatorio el día antes, para que no queden huecos vacíos."],
      objections: [...OBJ_COMUNES, { q: "Mi software de gestión ya hace recordatorios", a: "Perfecto, se conecta a lo que ya usan. Lo que suma es atender las llamadas y los mensajes que hoy no da tiempo a coger." }],
    },
    {
      key: "fisioterapia", label: "fisioterapia",
      queries: ["fisioterapia en {municipio}, Asturias", "centro de fisioterapia en {municipio}, Asturias"],
      pains: ["Teléfono sin atender durante las sesiones", "Cancelaciones de última hora", "Bonos y seguimiento de pacientes a mano"],
      hooks: ["Con las manos ocupadas en sesión, en {{empresa}} es difícil coger el teléfono, y quien busca fisio suele llamar al siguiente de la lista."],
      ideas: ["Que las citas, cambios y cancelaciones se gestionen solos por teléfono y WhatsApp, y que los huecos libres se ofrezcan automáticamente a la lista de espera."],
      objections: OBJ_COMUNES,
    },
    {
      key: "veterinarias", label: "veterinaria",
      queries: ["clínica veterinaria en {municipio}, Asturias"],
      pains: ["Urgencias y consultas fuera de horario", "Recordatorios de vacunas a mano"],
      hooks: ["Muchas llamadas a una veterinaria llegan fuera de horario o con la consulta llena; en {{empresa}} cada una de esas llamadas es un cliente que se puede ir a otra clínica."],
      ideas: ["Que se atiendan y filtren las llamadas a cualquier hora (urgencia o cita), y que las vacunas y revisiones se recuerden solas a cada cliente."],
      objections: OBJ_COMUNES,
    },
    {
      key: "asesorias", label: "gestoría",
      queries: ["gestoría en {municipio}, Asturias", "asesoría fiscal en {municipio}, Asturias", "asesoría laboral en {municipio}, Asturias"],
      pains: ["Picos de trabajo en trimestres y renta", "Clientes que llaman para preguntar lo mismo", "Documentación que hay que perseguir por email"],
      hooks: ["En plena campaña de trimestres o de la renta, el teléfono de una gestoría como {{empresa}} no para, y la mitad de las llamadas son preguntas que se repiten."],
      ideas: ["Que las preguntas repetidas (plazos, documentación, estado del expediente) se respondan solas por teléfono y email, y que la documentación pendiente se pida y se recuerde automáticamente."],
      objections: [...OBJ_COMUNES, { q: "Mis clientes quieren hablar conmigo", a: "Y lo seguirán haciendo para lo importante. La oficina virtual se queda con lo repetitivo para que usted tenga tiempo para eso." }],
    },
    {
      key: "abogados", label: "despacho de abogados",
      queries: ["abogados en {municipio}, Asturias", "despacho de abogados en {municipio}, Asturias"],
      pains: ["Consultas nuevas que llegan en juicio o reunión", "Primeras consultas sin filtrar", "Seguimiento de clientes potenciales"],
      hooks: ["Cuando están en sala o reunidos, una primera consulta que llama a {{empresa}} y no encuentra respuesta suele acabar llamando a otro despacho."],
      ideas: ["Que cada consulta nueva se atienda al momento, se recoja el caso con las preguntas que ustedes decidan y se cite en su agenda, filtrando las que no son de su especialidad."],
      objections: [...OBJ_COMUNES, { q: "Confidencialidad", a: "Se configura para recoger solo los datos necesarios, con acceso restringido y cumplimiento del RGPD; le explico en la visita dónde se guarda cada dato." }],
    },
    {
      key: "inmobiliarias", label: "inmobiliaria",
      queries: ["inmobiliaria en {municipio}, Asturias", "agencia inmobiliaria en {municipio}, Asturias"],
      pains: ["Interesados de portales que se enfrían en horas", "Llamadas en visitas", "Filtrar curiosos de compradores reales"],
      hooks: ["Un interesado que escribe desde Idealista o Fotocasa y no recibe respuesta en la primera hora suele acabar viendo el piso con otra agencia; en {{empresa}} eso pasa sobre todo cuando están enseñando pisos."],
      ideas: ["Que cada interesado de los portales reciba respuesta en minutos, se le hagan las preguntas clave (presupuesto, financiación, plazos) y se le dé cita para la visita directamente."],
      objections: OBJ_COMUNES,
    },
    {
      key: "talleres", label: "taller mecánico",
      queries: ["taller mecánico en {municipio}, Asturias", "taller de chapa y pintura en {municipio}, Asturias"],
      pains: ["Teléfono que suena con las manos en el motor", "Avisar a clientes de que el coche está listo", "Presupuestos que no se cierran"],
      hooks: ["Con las manos en un coche es imposible coger el teléfono, y en un taller como {{empresa}} cada llamada perdida suele ser una reparación que va a otro taller de {{ciudad}}."],
      ideas: ["Que el teléfono se atienda siempre, se den citas para la ITV o la revisión y se avise solo a cada cliente cuando su coche está listo o hay que aprobar un presupuesto."],
      objections: OBJ_COMUNES,
    },
    {
      key: "reformas", label: "construcción y reformas",
      queries: ["empresa de reformas en {municipio}, Asturias", "construcción en {municipio}, Asturias", "fontanería en {municipio}, Asturias"],
      pains: ["Presupuestos enviados que nadie sigue", "Llamadas en obra", "Clientes que piden visita y se enfrían"],
      hooks: ["En obra cuesta mucho atender el teléfono y hacer el seguimiento de cada presupuesto, y muchos encargos se pierden solo porque otro contestó antes."],
      ideas: ["Que cada petición de presupuesto se atienda al momento, se recojan medidas y fotos, se agende la visita y se haga el seguimiento de los presupuestos enviados hasta tener un sí o un no."],
      objections: OBJ_COMUNES,
    },
    {
      key: "industria", label: "industria y metal",
      queries: ["empresa de calderería en {municipio}, Asturias", "mecanizados en {municipio}, Asturias", "empresa industrial en {municipio}, Asturias"],
      pains: ["Solicitudes de oferta que tardan días en contestarse", "Seguimiento de ofertas enviadas", "Consultas repetidas de clientes y proveedores"],
      hooks: ["En una empresa industrial como {{empresa}}, las solicitudes de oferta suelen esperar en el correo hasta que alguien de la oficina técnica tiene un hueco, y quien contesta primero suele llevarse el pedido."],
      ideas: ["Que cada solicitud de oferta se acuse en minutos, se recojan los datos técnicos que faltan y se haga el seguimiento de las ofertas enviadas, para que la oficina técnica solo prepare lo que de verdad va a salir."],
      objections: [...OBJ_COMUNES, { q: "Nuestro trabajo es muy técnico", a: "La parte técnica la siguen haciendo ustedes. La oficina virtual se ocupa de recoger la información, ordenar y perseguir: el trabajo que hoy les quita horas." }],
    },
    {
      key: "agroalimentario", label: "agroalimentario",
      queries: ["quesería en {municipio}, Asturias", "llagar de sidra en {municipio}, Asturias", "conservera en {municipio}, Asturias"],
      pains: ["Pedidos de tiendas y restaurantes por teléfono y WhatsApp", "Consultas de la tienda online", "Distribuidores y pedidos que hay que seguir"],
      hooks: ["Muchos pedidos de tiendas, restaurantes y particulares les llegarán a {{empresa}} por teléfono, WhatsApp y email a la vez, y ordenarlos todos quita horas a la producción."],
      ideas: ["Que los pedidos que llegan por teléfono, WhatsApp y email se recojan solos y en orden, se confirmen al cliente y se avise de cuándo sale cada uno."],
      objections: OBJ_COMUNES,
    },
    {
      key: "academias", label: "academia",
      queries: ["academia en {municipio}, Asturias", "autoescuela en {municipio}, Asturias", "centro de formación en {municipio}, Asturias"],
      pains: ["Consultas de matrícula fuera de horario", "Picos en septiembre y enero", "Seguimiento de interesados"],
      hooks: ["En septiembre y enero, las consultas de matrícula de {{empresa}} se multiplican y llegan sobre todo por la tarde y el fin de semana, cuando la secretaría está cerrada."],
      ideas: ["Que cada consulta de matrícula se responda al momento con horarios y precios, se agende la prueba de nivel o la visita y se haga el seguimiento de quien aún no se ha apuntado."],
      objections: OBJ_COMUNES,
    },
  ],
  steps: [
    {
      waitDays: 0,
      subject: "Una idea para {{empresa}}",
      body: "Hola {{contacto}},\n\n{{gancho}}\n\nMontamos oficinas virtuales con inteligencia artificial para negocios de Asturias: un equipo digital que atiende el teléfono y el correo a cualquier hora, responde a los clientes, da citas y hace el seguimiento de los presupuestos, sin contratar a nadie más.\n\nPuedo pasar por {{ciudad}} y enseñárselo funcionando en 20 minutos, con ejemplos de {{sector}}. ¿Le encaja esta semana o la que viene?\n\n{{firma}}",
    },
    {
      waitDays: 4,
      subject: "Re: Una idea para {{empresa}}",
      body: "Hola {{contacto}},\n\nLe dejo una idea concreta para {{empresa}}: {{idea}}\n\nSi le parece interesante, me acerco y se lo enseño con su caso. Si prefiere, deme un teléfono y le llamo cuando mejor le venga.\n\n{{firma}}",
    },
    {
      waitDays: 7,
      subject: "Re: Una idea para {{empresa}}",
      body: "Hola {{contacto}},\n\nNo quiero insistir más de la cuenta. Si no es buen momento, dígamelo y le escribo dentro de unos meses; y si quiere verlo, conteste con un «sí» y le llamo para concretar la visita.\n\n{{firma}}",
    },
  ],
  signature: "Un saludo,\n[Tu nombre] · [Tu empresa]\n[Teléfono] · [Web]",
  readyCriteria: [
    "Pide visita, reunión, llamada o demostración",
    "Pregunta por precio, condiciones o plazos con intención de valorar",
    "Da un teléfono, un horario o una persona de contacto para hablar",
    "Responde «sí», «interesa», «llámame» o equivalente",
  ],
};

/** Pie obligatorio en cada email comercial (LSSI-CE: identificación y forma sencilla de darse de baja). */
export const OPT_OUT = "Si no quiere recibir más correos, responda «baja» y no le volveré a escribir.";

export const CAMPAIGNS: Record<string, Campaign> = { [ASTURIAS_OFICINAS_VIRTUALES.id]: ASTURIAS_OFICINAS_VIRTUALES };

export function sectorOf(c: Campaign, label: string): CampaignSector | undefined {
  const l = label.toLowerCase();
  return c.sectors.find((s) => s.label.toLowerCase() === l || s.key === l);
}
