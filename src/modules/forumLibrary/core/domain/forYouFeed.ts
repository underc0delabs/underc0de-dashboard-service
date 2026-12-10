import { ForumTopic } from "./forumTopic.js";

/**
 * Feed "Para vos".
 *
 * El listado (temas recientes de todas las secciones públicas, con el formato de
 * `?action=list`; o, sin base del foro, el listado PHP fijo a la sección 121) trae
 * solo id, asunto, autor, último que respondió, contadores, fechas y sección. Por eso el
 * feed se arma acá: se trae el listado y se ordena por coincidencias entre el
 * asunto y los intereses del miembro (skills del perfil profesional + palabras
 * de los temas que guardó o sigue).
 */

export const INTEREST_WEIGHTS = {
  skill: 3,
  followed: 1.5,
  saved: 1,
} as const;

/** Bonus para que un tema que ya sigue (y tiene actividad) no se pierda. */
export const FOLLOWED_TOPIC_BONUS = 2;
const MAX_TITLE_KEYWORDS = 30;

export type InterestSource = keyof typeof INTEREST_WEIGHTS;

export interface InterestTerm {
  term: string;
  label: string;
  weight: number;
  source: InterestSource;
}

export interface FeedInterestsInput {
  skills: string[];
  savedTitles: string[];
  followedTitles: string[];
}

// Palabras que aparecen en casi cualquier asunto y no dicen nada del tema.
const STOPWORDS = new Set(
  (
    "que como para con por los las del una uno unos unas este esta estos estas ese esa eso " +
    "hay tengo tiene tienen puedo puede pueden hacer hago sobre entre desde hasta cual cuál " +
    "donde cuando quien mas más pero sin muy todo toda todos ayuda duda dudas pregunta consulta " +
    "problema problemas error ayudenme alguien saber quiero necesito busco buscando " +
    "the and for with from that this how what why help question about into your have"
  ).split(" "),
);

/** minúsculas, sin acentos, y solo letras/números/+/#; el resto pasa a espacio. */
export const normalizeForMatch = (text: string): string =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim();

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Palabras "útiles" de un título (para intereses derivados de guardados/seguidos). */
export const titleKeywords = (title: string): string[] =>
  normalizeForMatch(title)
    .split(" ")
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));

export const buildInterestTerms = (input: FeedInterestsInput): InterestTerm[] => {
  const byTerm = new Map<string, InterestTerm>();
  const add = (term: string, label: string, source: InterestSource, weight: number) => {
    if (!term) return;
    const current = byTerm.get(term);
    if (!current) {
      byTerm.set(term, { term, label, weight, source });
      return;
    }
    // Si aparece por varias fuentes se queda con el peso más alto y suma un poco.
    const best = Math.max(current.weight, weight);
    byTerm.set(term, {
      ...current,
      weight: best + 0.5,
      source: best === weight ? source : current.source,
      label: current.source === "skill" ? current.label : best === weight ? label : current.label,
    });
  };

  for (const skill of input.skills) {
    const term = normalizeForMatch(skill);
    if (term.length >= 1) add(term, skill.trim(), "skill", INTEREST_WEIGHTS.skill);
  }

  const countWords = (titles: string[]) => {
    const counts = new Map<string, number>();
    for (const title of titles) {
      for (const word of new Set(titleKeywords(title))) {
        counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_TITLE_KEYWORDS);
  };

  for (const [word] of countWords(input.followedTitles)) {
    add(word, word, "followed", INTEREST_WEIGHTS.followed);
  }
  for (const [word] of countWords(input.savedTitles)) {
    add(word, word, "saved", INTEREST_WEIGHTS.saved);
  }

  return [...byTerm.values()];
};

/**
 * ¿El término aparece en el texto normalizado como palabra/frase completa?
 * Acepta plural y versión ("python3", "redes"). "java" NO matchea "javascript".
 */
export const termMatches = (normalizedText: string, term: string): boolean => {
  if (!term) return false;
  const suffix = term.length >= 3 ? "(?:s|es|\\d+)?" : "";
  const re = new RegExp(`(?:^| )${escapeRegex(term)}${suffix}(?: |$)`);
  return re.test(normalizedText);
};

export interface ScoredTopic {
  topic: ForumTopic;
  score: number;
  matches: string[];
}

export const scoreTopic = (
  topic: ForumTopic,
  terms: InterestTerm[],
  followedTopicIds: Set<number>,
): ScoredTopic => {
  const text = normalizeForMatch(topic.title);
  let score = 0;
  const matches: string[] = [];
  for (const t of terms) {
    if (termMatches(text, t.term)) {
      score += t.weight;
      matches.push(t.label);
    }
  }
  if (followedTopicIds.has(topic.topicId)) score += FOLLOWED_TOPIC_BONUS;
  return { topic, score, matches };
};

export interface ForYouResult {
  /** false si el miembro no tiene intereses: el listado queda por actividad. */
  personalized: boolean;
  items: ScoredTopic[];
}

/**
 * Primero los temas con coincidencias (más puntaje primero; a igual puntaje,
 * el de actividad más reciente). Después, si `includeRest`, el resto por actividad.
 */
export const rankTopicsForYou = (
  topics: ForumTopic[],
  terms: InterestTerm[],
  followedTopicIds: Set<number> = new Set(),
  options: { includeRest?: boolean } = {},
): ForYouResult => {
  const includeRest = options.includeRest ?? true;
  const byActivity = (a: ScoredTopic, b: ScoredTopic) =>
    (b.topic.lastActivity ?? 0) - (a.topic.lastActivity ?? 0);

  const scored = topics.map((t) => scoreTopic(t, terms, followedTopicIds));
  const matched = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || byActivity(a, b));
  const rest = scored.filter((s) => s.score <= 0).sort(byActivity);

  const personalized = terms.length > 0 || followedTopicIds.size > 0;
  if (!personalized) return { personalized, items: rest };
  return { personalized, items: includeRest ? [...matched, ...rest] : matched };
};
