// Registro de tools do MCP Trello.
//
// Cada tool é um adapter fino: valida input via zod, chama o TrelloClient
// compartilhado e empacota a resposta. Não há código de HTTP / auth / query aqui.
//
// `defaultBoardId` (env TRELLO_BOARD_ID) opcional trava o servidor em um único
// board: idBoard / idBoards são sobrescritos silenciosamente, list_boards retorna
// só esse board, e search é escopada a ele.

import { z } from "zod";
import type { TrelloClient } from "../../core/trello/client.js";

type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

type ToolResult = {
  content: ContentBlock[];
  isError?: boolean;
};

export type ToolDef = {
  name: string;
  config: {
    title: string;
    description: string;
    inputSchema: z.ZodRawShape;
  };
  handler: (input: Record<string, unknown>) => Promise<ToolResult>;
};

export interface BuildToolsOptions {
  defaultBoardId?: string;
}

const text = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
});

// Schemas de ID reutilizáveis
const idBoard = z.string().describe("Trello board ID (24 hex chars)");
const idList = z.string().describe("Trello list ID");
const idCard = z.string().describe("Trello card ID or shortLink");
const idMember = z.string().describe("Trello member ID");
const idLabel = z.string().describe("Trello label ID");
const idChecklist = z.string().describe("Trello checklist ID");
const idCheckItem = z.string().describe("Trello checklist item ID");

const positionSchema = z
  .union([z.literal("top"), z.literal("bottom"), z.number()])
  .optional()
  .describe('Position: "top", "bottom" or a numeric value');

const IMAGE_MIME_RE = /^image\/(png|jpe?g|gif|webp)$/;
const isTextLikeMime = (mime: string): boolean =>
  mime.startsWith("text/") ||
  mime === "application/json" ||
  mime === "application/xml" ||
  mime === "application/javascript" ||
  mime === "application/typescript" ||
  /\+(json|xml)$/.test(mime);

export function buildTools(
  client: TrelloClient,
  opts: BuildToolsOptions = {},
): ToolDef[] {
  const { defaultBoardId } = opts;
  const lockBoard = (provided?: string) => defaultBoardId ?? provided ?? "";

  // Lazy + cached: o member id autenticado não muda durante a vida do servidor,
  // então buscamos uma vez na primeira mutação de comentário e reusamos. Guardado
  // como Promise para que primeiras chamadas concorrentes compartilhem um round-trip.
  let myIdPromise: Promise<string> | undefined;
  const getMyId = (): Promise<string> => {
    if (!myIdPromise) {
      myIdPromise = client
        .request<{ id: string }>("GET", `/members/me`, { fields: "id" })
        .then((m) => m.id)
        .catch((err) => {
          myIdPromise = undefined;
          throw err;
        });
    }
    return myIdPromise;
  };

  const assertOwnComment = async (idAction: string): Promise<void> => {
    type ActionMeta = { type: string; idMemberCreator: string };
    const action = await client.request<ActionMeta>(
      "GET",
      `/actions/${idAction}`,
      { fields: "type,idMemberCreator" },
    );
    if (action.type !== "commentCard") {
      throw new Error(
        `action ${idAction} is not a comment (type=${action.type})`,
      );
    }
    const me = await getMyId();
    if (action.idMemberCreator !== me) {
      throw new Error(
        `comment ${idAction} was authored by ${action.idMemberCreator}, not by you (${me}); only the author can edit or delete it`,
      );
    }
  };

  const tool = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    handler: (input: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ): ToolDef => ({
    name,
    config: { title, description, inputSchema },
    handler: async (raw) => {
      const parsed = z.object(inputSchema).parse(raw);
      return text(await handler(parsed as z.infer<z.ZodObject<S>>));
    },
  });

  const toolRaw = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    handler: (input: z.infer<z.ZodObject<S>>) => Promise<ToolResult>,
  ): ToolDef => ({
    name,
    config: { title, description, inputSchema },
    handler: async (raw) => {
      const parsed = z.object(inputSchema).parse(raw);
      return handler(parsed as z.infer<z.ZodObject<S>>);
    },
  });

  return [
    // ---------- Discovery ----------
    tool(
      "list_boards",
      "List my boards",
      "Lista os boards do Trello acessiveis. Quando o servidor esta trancado em um board (TRELLO_BOARD_ID), retorna apenas esse board.",
      {
        filter: z
          .enum(["all", "open", "closed", "starred", "members"])
          .default("open"),
        fields: z
          .string()
          .default("name,desc,closed,idOrganization,shortUrl,url,starred"),
      },
      async ({ filter, fields }) => {
        if (defaultBoardId) {
          const board = await client.request("GET", `/boards/${defaultBoardId}`, {
            fields,
          });
          return [board];
        }
        return client.request("GET", "/members/me/boards", { filter, fields });
      },
    ),

    tool(
      "get_board",
      "Get board details",
      "Retorna detalhes de um board, opcionalmente com lists, members, labels e cards.",
      {
        idBoard: defaultBoardId ? idBoard.optional() : idBoard,
        lists: z.enum(["all", "open", "closed", "none"]).default("open"),
        cards: z.enum(["all", "open", "closed", "none", "visible"]).default("none"),
        members: z.enum(["all", "none", "admins", "normal"]).default("all"),
        labels: z.enum(["all", "none"]).default("all"),
      },
      ({ idBoard, lists, cards, members, labels }) =>
        client.request("GET", `/boards/${lockBoard(idBoard)}`, {
          lists,
          cards,
          members,
          labels,
        }),
    ),

    tool(
      "list_lists",
      "List lists in a board",
      "Lista as listas (colunas) de um board.",
      {
        idBoard: defaultBoardId ? idBoard.optional() : idBoard,
        filter: z.enum(["all", "open", "closed"]).default("open"),
      },
      ({ idBoard, filter }) =>
        client.request("GET", `/boards/${lockBoard(idBoard)}/lists`, { filter }),
    ),

    tool(
      "create_list",
      "Create a list in a board",
      "Cria uma nova lista (coluna) em um board.",
      {
        idBoard: defaultBoardId ? idBoard.optional() : idBoard,
        name: z.string().min(1),
        pos: positionSchema,
      },
      ({ idBoard, name, pos }) =>
        client.request("POST", `/boards/${lockBoard(idBoard)}/lists`, {
          name,
          pos,
        }),
    ),

    tool(
      "list_board_labels",
      "List labels in a board",
      "Lista os labels disponiveis em um board.",
      { idBoard: defaultBoardId ? idBoard.optional() : idBoard },
      ({ idBoard }) =>
        client.request("GET", `/boards/${lockBoard(idBoard)}/labels`, {
          limit: 1000,
        }),
    ),

    tool(
      "list_board_members",
      "List members of a board",
      "Lista os membros de um board.",
      { idBoard: defaultBoardId ? idBoard.optional() : idBoard },
      ({ idBoard }) =>
        client.request("GET", `/boards/${lockBoard(idBoard)}/members`),
    ),

    // ---------- Card reads ----------
    tool(
      "list_cards",
      "List cards in a board or list",
      "Lista cards de um board OU de uma lista. Quando o board esta trancado, idBoard cai no padrao.",
      {
        idBoard: z.string().optional(),
        idList: z.string().optional(),
        filter: z.enum(["all", "open", "closed", "visible"]).default("open"),
        fields: z
          .string()
          .default(
            "name,desc,idList,idBoard,due,dueComplete,closed,labels,idMembers,shortUrl,url",
          ),
      },
      async ({ idBoard, idList, filter, fields }) => {
        if (idList) {
          return client.request("GET", `/lists/${idList}/cards`, { filter, fields });
        }
        const board = lockBoard(idBoard);
        if (!board) throw new Error("Informe idBoard ou idList.");
        return client.request("GET", `/boards/${board}/cards`, { filter, fields });
      },
    ),

    tool(
      "get_card",
      "Get card details",
      "Retorna um card com checklists, members, labels, comentarios e anexos.",
      {
        idCard,
        checklists: z.enum(["all", "none"]).default("all"),
        members: z.boolean().default(true),
        attachments: z.boolean().default(true),
        comments: z.boolean().default(true),
      },
      ({ idCard, checklists, members, attachments, comments }) =>
        client.request("GET", `/cards/${idCard}`, {
          checklists,
          members,
          attachments,
          actions: comments ? "commentCard" : undefined,
        }),
    ),

    tool(
      "search",
      "Search Trello (cards, boards, members)",
      "Busca textual global. Quando o board esta trancado, automaticamente escopada a ele.",
      {
        query: z.string().min(1),
        modelTypes: z.string().default("cards"),
        idBoards: z.string().optional(),
        cards_limit: z.number().int().min(1).max(1000).default(50),
        boards_limit: z.number().int().min(1).max(1000).default(20),
      },
      ({ query, modelTypes, idBoards, cards_limit, boards_limit }) =>
        client.request("GET", `/search`, {
          query,
          modelTypes,
          idBoards: defaultBoardId ?? idBoards,
          cards_limit,
          boards_limit,
          card_fields: "name,desc,idList,idBoard,due,dueComplete,closed,shortUrl",
          board_fields: "name,closed,shortUrl",
        }),
    ),

    // ---------- Card writes ----------
    tool(
      "create_card",
      "Create a card",
      "Cria um card em uma lista.",
      {
        idList,
        name: z.string().min(1),
        desc: z.string().optional(),
        due: z.string().optional(),
        idMembers: z.array(z.string()).optional(),
        idLabels: z.array(z.string()).optional(),
        pos: positionSchema,
      },
      ({ idList, name, desc, due, idMembers, idLabels, pos }) =>
        client.request("POST", `/cards`, {
          idList,
          name,
          desc,
          due,
          idMembers: idMembers?.join(","),
          idLabels: idLabels?.join(","),
          pos,
        }),
    ),

    tool(
      "update_card",
      "Update / move / archive a card",
      "Atualiza um card. closed=true arquiva, idList move dentro do board, idBoard+idList move entre boards.",
      {
        idCard,
        name: z.string().optional(),
        desc: z.string().optional(),
        due: z.string().nullable().optional(),
        dueComplete: z.boolean().optional(),
        idList: z.string().optional(),
        idBoard: z.string().optional(),
        closed: z.boolean().optional(),
        pos: positionSchema,
      },
      ({ idCard, ...fields }) => {
        if (defaultBoardId && fields.idBoard && fields.idBoard !== defaultBoardId) {
          fields.idBoard = defaultBoardId;
        }
        return client.request("PUT", `/cards/${idCard}`, {}, fields);
      },
    ),

    tool(
      "delete_card",
      "Delete a card permanently",
      "Remove permanentemente um card. Prefira update_card com closed=true.",
      { idCard },
      ({ idCard }) => client.request("DELETE", `/cards/${idCard}`),
    ),

    // ---------- Comments ----------
    tool(
      "add_comment",
      "Add comment to card",
      "Adiciona um comentario a um card.",
      { idCard, text: z.string().min(1) },
      ({ idCard, text }) =>
        client.request("POST", `/cards/${idCard}/actions/comments`, { text }),
    ),

    tool(
      "update_comment",
      "Edit my own comment",
      "Edita o texto de um comentario, apenas se voce for o autor. idAction eh o id da action do tipo commentCard (visivel em get_card com comments=true).",
      {
        idCard,
        idAction: z
          .string()
          .describe("ID da action do tipo commentCard a editar"),
        text: z.string().min(1).describe("Novo texto do comentario"),
      },
      async ({ idCard, idAction, text }) => {
        await assertOwnComment(idAction);
        return client.request(
          "PUT",
          `/cards/${idCard}/actions/${idAction}/comments`,
          { text },
        );
      },
    ),

    tool(
      "delete_comment",
      "Delete my own comment",
      "Remove um comentario, apenas se voce for o autor. idAction eh o id da action do tipo commentCard (visivel em get_card com comments=true).",
      {
        idCard,
        idAction: z
          .string()
          .describe("ID da action do tipo commentCard a remover"),
      },
      async ({ idCard, idAction }) => {
        await assertOwnComment(idAction);
        return client.request(
          "DELETE",
          `/cards/${idCard}/actions/${idAction}/comments`,
        );
      },
    ),

    // ---------- Checklists ----------
    tool(
      "add_checklist",
      "Add checklist to card",
      "Cria uma checklist em um card.",
      { idCard, name: z.string().min(1), pos: positionSchema },
      ({ idCard, name, pos }) =>
        client.request("POST", `/cards/${idCard}/checklists`, { name, pos }),
    ),

    tool(
      "add_checkitem",
      "Add item to checklist",
      "Adiciona um item a uma checklist existente.",
      {
        idChecklist,
        name: z.string().min(1),
        checked: z.boolean().default(false),
        pos: positionSchema,
      },
      ({ idChecklist, name, checked, pos }) =>
        client.request("POST", `/checklists/${idChecklist}/checkItems`, {
          name,
          checked,
          pos,
        }),
    ),

    tool(
      "update_checkitem",
      "Update checklist item",
      "Atualiza um item de checklist. state='complete'|'incomplete' marca/desmarca.",
      {
        idCard,
        idCheckItem,
        name: z.string().optional(),
        state: z.enum(["complete", "incomplete"]).optional(),
        pos: positionSchema,
      },
      ({ idCard, idCheckItem, ...fields }) =>
        client.request("PUT", `/cards/${idCard}/checkItem/${idCheckItem}`, fields),
    ),

    tool(
      "delete_checkitem",
      "Delete checklist item",
      "Remove um item de uma checklist.",
      { idChecklist, idCheckItem },
      ({ idChecklist, idCheckItem }) =>
        client.request(
          "DELETE",
          `/checklists/${idChecklist}/checkItems/${idCheckItem}`,
        ),
    ),

    // ---------- Labels & members assignment ----------
    tool(
      "add_label_to_card",
      "Attach a label to a card",
      "Anexa um label existente do board ao card.",
      { idCard, idLabel },
      ({ idCard, idLabel }) =>
        client.request("POST", `/cards/${idCard}/idLabels`, { value: idLabel }),
    ),

    tool(
      "remove_label_from_card",
      "Remove a label from a card",
      "Remove um label do card.",
      { idCard, idLabel },
      ({ idCard, idLabel }) =>
        client.request("DELETE", `/cards/${idCard}/idLabels/${idLabel}`),
    ),

    tool(
      "add_member_to_card",
      "Assign a member to a card",
      "Atribui um membro do board ao card.",
      { idCard, idMember },
      ({ idCard, idMember }) =>
        client.request("POST", `/cards/${idCard}/idMembers`, {
          value: idMember,
        }),
    ),

    tool(
      "remove_member_from_card",
      "Unassign a member from a card",
      "Remove um membro do card.",
      { idCard, idMember },
      ({ idCard, idMember }) =>
        client.request("DELETE", `/cards/${idCard}/idMembers/${idMember}`),
    ),

    // ---------- Attachments ----------
    tool(
      "list_attachments",
      "List card attachments (metadata only)",
      "Lista anexos de um card com metadados (id, name, url, mimeType, bytes). Use get_attachment para baixar o conteudo.",
      { idCard },
      ({ idCard }) =>
        client.request("GET", `/cards/${idCard}/attachments`, {
          fields: "id,name,url,mimeType,bytes,date,isUpload,previews",
        }),
    ),

    toolRaw(
      "get_attachment",
      "Download a card attachment",
      "Baixa o conteudo de um anexo. Imagens (png/jpeg/gif/webp) sao retornadas como image content para analise visual. Texto (json/xml/text/source) eh decodificado e retornado como texto. Outros binarios retornam metadata. maxBytes protege o contexto.",
      {
        idCard,
        idAttachment: z.string().describe("Trello attachment ID"),
        maxBytes: z
          .number()
          .int()
          .min(1024)
          .max(20 * 1024 * 1024)
          .default(10 * 1024 * 1024)
          .describe("Limite de bytes (default 10 MB)."),
      },
      async ({ idCard, idAttachment, maxBytes }) => {
        type AttMeta = { url: string; mimeType: string; bytes?: number; name: string };
        const meta = await client.request<AttMeta>(
          "GET",
          `/cards/${idCard}/attachments/${idAttachment}`,
          { fields: "url,mimeType,bytes,name" },
        );

        if (meta.bytes && meta.bytes > maxBytes) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    skipped: true,
                    reason: "attachment exceeds maxBytes",
                    name: meta.name,
                    mimeType: meta.mimeType,
                    bytes: meta.bytes,
                    maxBytes,
                  },
                  null,
                  2,
                ),
              },
            ],
            isError: true,
          };
        }

        const dl = await client.downloadAttachment(meta.url);
        const mime = (meta.mimeType || dl.mimeType || "").toLowerCase();

        if (IMAGE_MIME_RE.test(mime)) {
          return {
            content: [
              {
                type: "image",
                data: dl.buffer.toString("base64"),
                mimeType: mime === "image/jpg" ? "image/jpeg" : mime,
              },
            ],
          };
        }

        if (isTextLikeMime(mime)) {
          return {
            content: [{ type: "text", text: dl.buffer.toString("utf8") }],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  skipped: true,
                  reason: "unsupported binary type for inline preview",
                  name: meta.name,
                  mimeType: mime,
                  bytes: dl.bytes,
                  url: meta.url,
                },
                null,
                2,
              ),
            },
          ],
        };
      },
    ),

    // ---------- Self ----------
    tool(
      "get_me",
      "Get authenticated user",
      "Retorna o membro autenticado.",
      {},
      () => client.request("GET", `/members/me`),
    ),
  ];
}
