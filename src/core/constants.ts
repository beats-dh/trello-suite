// Constantes compartilhadas pela suite. Agrupadas para que ajustar limites seja
// alteração de um arquivo só.

/** MIME types aceitos como anexo de imagem do Trello. */
export const SUPPORTED_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
]);

/** Regex de URL de anexo que identifica imagens (usado pelo agent, que só tem a URL). */
export const IMAGE_URL_RE = /\.(png|jpe?g|gif|webp|bmp)(\?|$)/i;

/** Teto rígido de execução do Claude Code (ms). Além disso, matamos o processo filho.
 *  Tarefas reais de fix num codebase grande levam 15–25 min; 30 dá folga sem deixar
 *  um filho travado pendurado para sempre. */
export const CLAUDE_TIMEOUT_MS = 30 * 60 * 1000;

/** Tipo de evento de webhook do Trello: comentário em card. */
export const TRELLO_EVENT_COMMENT_CARD = "commentCard" as const;

/** Tipo de evento de webhook do Trello: label adicionado a um card (gatilho do bot). */
export const TRELLO_EVENT_ADD_LABEL = "addLabelToCard" as const;
