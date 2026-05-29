#!/usr/bin/env node
// Entry point do trello-mcp.
//
// - Lê credenciais via core/config (TRELLO_API_KEY, TRELLO_TOKEN, TRELLO_BOARD_ID opcional).
// - Monta a lista de tools de `tools.ts` e registra cada uma num loop, sem boilerplate.
// - Fala MCP sobre stdio, então funciona com Claude Code, Claude Desktop e Cowork
//   sem configuração de transporte extra.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { TrelloClient } from "../../core/trello/client.js";
import { loadTrelloConfig } from "../../core/config.js";
import { buildTools } from "./tools.js";

async function main(): Promise<void> {
  let cfg;
  try {
    cfg = loadTrelloConfig(false);
  } catch (err) {
    process.stderr.write(
      `[trello-mcp] ${String(err instanceof Error ? err.message : err)}. ` +
        `Gere credenciais em https://trello.com/power-ups/admin\n`,
    );
    process.exit(1);
  }

  const client = new TrelloClient({ key: cfg.apiKey, token: cfg.token });
  const defaultBoardId = cfg.boardId;

  const server = new McpServer({
    name: "trello-mcp",
    version: "1.0.0",
  });

  for (const t of buildTools(client, { defaultBoardId })) {
    server.registerTool(t.name, t.config, t.handler as never);
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  const lock = defaultBoardId ? ` (locked to board ${defaultBoardId})` : "";
  process.stderr.write("[trello-mcp] ready (stdio)" + lock + ".\n");
}

main().catch((err) => {
  process.stderr.write("[trello-mcp] fatal: " + String(err) + "\n");
  process.exit(1);
});
