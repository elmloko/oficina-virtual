// Modos de la oficina: «sistemas» (el de siempre) y «marketing». Datos puros, sin DOM: los usan la web y el servidor.
// Cada modo tiene sus agentes, sus salas y su escenario; los personajes (avatares) son los mismos en ambos.
export const DEFAULT_SPACE = 'sistemas';
export const SPACES = {
  sistemas: { id: 'sistemas', label: 'Sistemas', icon: '💻', tagline: 'Desarrollo, servidores, seguridad, datos y documentación' },
  marketing: { id: 'marketing', label: 'Comando Galáctico', icon: '🌌', tagline: 'Marketing · campañas, publicidad, contenido, redes, imágenes y video' },
};
export const SPACE_IDS = Object.keys(SPACES);

/**
 * Salas del modo marketing. `look`: departamento de sistemas cuyo atuendo visten sus agentes propios
 * (los que también trabajan en sistemas conservan el suyo: es el mismo personaje en otra oficina).
 */
export const MARKETING_DEPARTMENTS = [
  { id: 'mk-direccion', label: 'Alto Mando de Marketing', color: '#ffc94a', look: 'mando', agents: ['estratega-marketing', 'brand', 'proposal', 'lanzamientos', 'growth', 'naming', 'relaciones-publicas', 'eventos', 'ventas'] },
  { id: 'mk-publicidad', label: 'Hangar de Publicidad', color: '#ff8a5c', look: 'hangar', agents: ['publicidad', 'email-marketing', 'landing', 'google-ads', 'meta-ads', 'tiktok-ads', 'linkedin-ads', 'remarketing', 'promociones'] },
  { id: 'mk-contenido', label: 'Archivo de Contenidos', color: '#ffe0a8', look: 'diplomacia', agents: ['contenido', 'seo', 'copywriter', 'translator', 'copy-ventas', 'storytelling', 'fichas-producto', 'ebooks', 'seo-local'] },
  { id: 'mk-redes', label: 'Radar de Redes Sociales', color: '#5fd8c0', look: 'reconocimiento', agents: ['redes-sociales', 'community-manager', 'instagram', 'tiktok', 'youtube', 'linkedin-marca', 'influencers', 'whatsapp-marketing'] },
  { id: 'mk-imagen', label: 'Taller de Holoimagen', color: '#ff8ad0', look: 'taller', agents: ['creador-imagenes', 'illustrator', 'designer', 'ui-designer', 'presentation', 'director-arte', 'carruseles', 'infografias', 'miniaturas', 'packaging', 'prompts-imagen'] },
  { id: 'mk-video', label: 'Holocine · Video', color: '#b79cff', look: 'inteligencia', agents: ['creador-videos', 'guionista', 'motion', 'reels', 'editor-video', 'podcast', 'animador', 'prompts-video'] },
  { id: 'mk-analitica', label: 'Analítica de la Flota', color: '#7cc4ff', look: 'flota', agents: ['analista-marketing', 'analyst', 'researcher', 'reporter', 'dataviz', 'summarizer', 'competencia', 'investigador-mercado', 'cliente-ideal', 'cro', 'medicion-web', 'presupuesto-marketing'] },
];

/** Agentes propios del modo marketing (la oficina los crea; sus definiciones viven en server/marketing-agents.js). */
export const MARKETING_ONLY = ['estratega-marketing', 'publicidad', 'email-marketing', 'contenido', 'seo', 'redes-sociales', 'community-manager', 'creador-imagenes', 'creador-videos', 'guionista', 'analista-marketing',
  'lanzamientos', 'growth', 'naming', 'relaciones-publicas', 'eventos', 'ventas',
  'google-ads', 'meta-ads', 'tiktok-ads', 'linkedin-ads', 'remarketing', 'promociones',
  'copy-ventas', 'storytelling', 'fichas-producto', 'ebooks', 'seo-local',
  'instagram', 'tiktok', 'youtube', 'linkedin-marca', 'influencers', 'whatsapp-marketing',
  'director-arte', 'carruseles', 'infografias', 'miniaturas', 'packaging', 'prompts-imagen',
  'reels', 'editor-video', 'podcast', 'animador', 'prompts-video',
  'competencia', 'investigador-mercado', 'cliente-ideal', 'cro', 'medicion-web', 'presupuesto-marketing',
];

const LISTED = new Set(MARKETING_DEPARTMENTS.flatMap((d) => d.agents));
const ONLY = new Set(MARKETING_ONLY);
/** Agentes tuyos que no están en la lista pero, por su nombre, son de marketing. */
const MARKETING_RE = /marketing|publicid|anuncio|campa(ñ|n)a|redes-?social|social-?media|community|influencer|(^|-)(seo|sem|ads)(-|$)|contenido|video|guion/;

/** Modos en los que trabaja un agente. `created`: { nombre: modo } de los que la oficina creó sobre la marcha. */
export function agentSpaces(name, created = {}) {
  if (Object.hasOwn(created, name)) return [created[name]];
  if (ONLY.has(name)) return ['marketing'];
  return LISTED.has(name) || MARKETING_RE.test(name) ? ['sistemas', 'marketing'] : ['sistemas'];
}

/** Agentes de un modo. Sin modo (o si se quedara sin ninguno) se devuelven todos: nunca deja a la oficina sin nadie. */
export function agentsIn(space, agents, created = {}) {
  if (!SPACES[space]) return agents;
  const own = agents.filter((a) => agentSpaces(a.name, created).includes(space));
  return own.length ? own : agents;
}

/** Modo de una misión (las anteriores a los modos son de sistemas). */
export const spaceOfTask = (t) => (SPACES[t?.space] ? t.space : DEFAULT_SPACE);
