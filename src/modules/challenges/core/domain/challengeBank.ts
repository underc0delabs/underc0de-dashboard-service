import { FLAG_MAX_LENGTH, hashFlag, normalizeFlag } from "./flag.js";

/**
 * Validación del banco de retos que carga el seed (JSON fuera del repo, con los flags en
 * texto plano). Acá no se guarda ni se imprime ningún flag: solo se devuelve su HMAC.
 */
export const CHALLENGE_CATEGORIES = [
  "crypto",
  "encoding",
  "web",
  "forense",
  "osint",
  "logica",
  "linux",
  "redes",
  "reversing",
  "programacion",
] as const;
export type ChallengeCategory = (typeof CHALLENGE_CATEGORIES)[number];

export const CHALLENGE_DIFFICULTIES = ["easy", "medium", "hard"] as const;
export type ChallengeDifficulty = (typeof CHALLENGE_DIFFICULTIES)[number];

export interface BankEntryInput {
  slug?: unknown;
  title?: unknown;
  statement?: unknown;
  category?: unknown;
  difficulty?: unknown;
  hint?: unknown;
  /** Segunda pista (más directa). Opcional; requiere la primera. */
  hint2?: unknown;
  explanation?: unknown;
  flag?: unknown;
  caseInsensitive?: unknown;
  active?: unknown;
  /** El reto es "encontrá el dato": la respuesta está en el enunciado a propósito. */
  answerInStatement?: unknown;
}

export interface PreparedChallenge {
  slug: string;
  title: string;
  statement: string;
  category: ChallengeCategory;
  difficulty: ChallengeDifficulty;
  hint: string | null;
  hint2: string | null;
  explanation: string;
  flagHash: string;
  caseInsensitive: boolean;
  active: boolean;
  rotationOrder: number;
}

const SLUG = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
};

/**
 * Valida y prepara el banco. Tira un Error con la lista de problemas (sin flags) si algo
 * no está bien: no se carga nada a medias.
 */
export const prepareBank = (entries: unknown, secret: string): PreparedChallenge[] => {
  if (!Array.isArray(entries)) throw new Error("El JSON debe ser un array de retos (o { challenges: [...] }).");
  const problems: string[] = [];
  const slugs = new Set<string>();
  const hashes = new Set<string>();
  const out: PreparedChallenge[] = [];

  entries.forEach((raw: BankEntryInput, index) => {
    const where = `#${index + 1}`;
    const slug = typeof raw?.slug === "string" ? raw.slug.trim() : "";
    const label = slug ? `${where} (${slug})` : where;
    if (!SLUG.test(slug)) problems.push(`${label}: slug inválido (a-z, 0-9 y guiones, 3–80)`);
    else if (slugs.has(slug)) problems.push(`${label}: slug repetido`);
    slugs.add(slug);

    const title = text(raw?.title, 160);
    if (!title) problems.push(`${label}: falta el título (máx. 160)`);
    const statement = text(raw?.statement, 8000);
    if (!statement) problems.push(`${label}: falta el enunciado (máx. 8000)`);
    const explanation = text(raw?.explanation, 8000);
    if (!explanation) problems.push(`${label}: falta la explicación (máx. 8000)`);
    const hint = raw?.hint == null || raw.hint === "" ? null : text(raw.hint, 1000);
    if (raw?.hint != null && raw.hint !== "" && !hint) problems.push(`${label}: pista inválida (máx. 1000)`);
    const hint2 = raw?.hint2 == null || raw.hint2 === "" ? null : text(raw.hint2, 1000);
    if (raw?.hint2 != null && raw.hint2 !== "" && !hint2) problems.push(`${label}: pista 2 inválida (máx. 1000)`);
    if (hint2 && !hint) problems.push(`${label}: la pista 2 requiere la pista 1`);

    const category = CHALLENGE_CATEGORIES.find((c) => c === raw?.category);
    if (!category) problems.push(`${label}: categoría inválida (${CHALLENGE_CATEGORIES.join(", ")})`);
    const difficulty = CHALLENGE_DIFFICULTIES.find((d) => d === raw?.difficulty);
    if (!difficulty) problems.push(`${label}: dificultad inválida (${CHALLENGE_DIFFICULTIES.join(", ")})`);

    const caseInsensitive = raw?.caseInsensitive === true;
    const flagRaw = typeof raw?.flag === "string" ? raw.flag : "";
    const normalized = /^UC\{[\s\S]+\}$/.test(flagRaw.trim()) && flagRaw.trim().length <= FLAG_MAX_LENGTH
      ? normalizeFlag(flagRaw, { caseInsensitive })
      : null;
    if (!normalized) problems.push(`${label}: flag inválido (formato UC{...}, máx. ${FLAG_MAX_LENGTH})`);

    let flagHash = "";
    if (normalized) {
      flagHash = hashFlag(secret, normalized);
      if (hashes.has(flagHash)) problems.push(`${label}: flag repetido con otro reto`);
      hashes.add(flagHash);
      // El flag no puede aparecer en el enunciado ni en la pista (salvo en los retos de
      // "encontrá el dato", marcados con answerInStatement; igual nunca en la pista).
      const inner = normalized.slice(3, -1).toLowerCase();
      const fields = raw?.answerInStatement === true
        ? ([["pista", hint], ["pista 2", hint2]] as const)
        : ([["enunciado", statement], ["pista", hint], ["pista 2", hint2]] as const);
      for (const [field, value] of fields) {
        if (value && inner.length >= 4 && value.toLowerCase().includes(inner)) {
          problems.push(`${label}: el ${field} contiene el flag`);
        }
      }
    }

    if (title && statement && explanation && category && difficulty && normalized && SLUG.test(slug)) {
      out.push({
        slug,
        title,
        statement,
        category,
        difficulty,
        hint,
        hint2,
        explanation,
        flagHash,
        caseInsensitive,
        active: raw?.active !== false,
        rotationOrder: index + 1,
      });
    }
  });

  if (problems.length) throw new Error(`Banco de retos inválido:\n- ${problems.join("\n- ")}`);
  return out;
};
