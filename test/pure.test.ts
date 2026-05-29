import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { extractCardId, slugify } from "../src/core/trello/cards.js";
import { buildAgentPrompt } from "../src/core/claude/prompt.js";
import { parseClassification, fixProfileForComplexity } from "../src/core/claude/classify.js";
import { summarizeClaudeFailure, formatClaudeStreamLine } from "../src/core/claude/runner.js";

describe("extractCardId", () => {
  it("extracts short id from URL", () => {
    expect(extractCardId("https://trello.com/c/AbC123xy/42-title")).toBe("AbC123xy");
  });
  it("accepts a bare id", () => {
    expect(extractCardId("AbC123xy")).toBe("AbC123xy");
  });
  it("accepts a 24-hex long id", () => {
    const long = "5f2e1a9b3c4d5e6f70819203";
    expect(extractCardId(long)).toBe(long);
  });
});

describe("slugify", () => {
  it("converts title to ascii kebab-case", () => {
    expect(slugify("Café Über Façade!")).toBe("cafe-uber-facade");
  });
  it("truncates to 50 chars", () => {
    expect(slugify("a".repeat(80)).length).toBeLessThanOrEqual(50);
  });
  it("falls back when empty", () => {
    expect(slugify("!!!")).toBe("card");
  });
});

describe("parseClassification", () => {
  it("parses clean json", () => {
    expect(parseClassification('{"type":"feat","subject":"Add button","complexity":"simple"}')).toEqual({
      type: "feat",
      subject: "add button",
      complexity: "simple",
    });
  });
  it("extracts json surrounded by text", () => {
    const raw = 'Sure!\n{"type":"chore","subject":"clean up logs.","complexity":"complex"}\ndone';
    expect(parseClassification(raw)).toEqual({ type: "chore", subject: "clean up logs", complexity: "complex" });
  });
  it("invalid type falls back to fix", () => {
    expect(parseClassification('{"type":"bugfix","subject":"fix x"}').type).toBe("fix");
  });
  it("invalid complexity falls back to medium", () => {
    expect(parseClassification('{"type":"fix","subject":"fix x","complexity":"tiny"}').complexity).toBe("medium");
  });
  it("no json falls back to empty fix", () => {
    expect(parseClassification("no json here")).toEqual({ type: "fix", subject: "", complexity: "medium" });
  });
});

describe("fixProfileForComplexity", () => {
  it("selects the configured model profile for the classified complexity", () => {
    const routing = {
      classify: { model: "haiku", effort: "low" as const },
      simple: { model: "haiku", effort: "low" as const },
      medium: { model: "sonnet", effort: "medium" as const },
      complex: { model: "sonnet", effort: "high" as const },
      classifyDescriptionChars: 1200,
    };

    expect(fixProfileForComplexity(routing, "simple")).toEqual({ model: "haiku", effort: "low" });
    expect(fixProfileForComplexity(routing, "medium")).toEqual({ model: "sonnet", effort: "medium" });
  });
});

describe("formatClaudeStreamLine", () => {
  it("formats streamed assistant text", () => {
    expect(
      formatClaudeStreamLine(JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "Done." }] },
      }))
    ).toBe("[assistant]\nDone.");
  });

  it("formats streamed thinking text", () => {
    expect(
      formatClaudeStreamLine(JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "thinking", thinking: "Need inspect the Lua module first." }] },
      }))
    ).toBe("[thinking]\nNeed inspect the Lua module first.");
  });

  it("formats tool use events", () => {
    expect(
      formatClaudeStreamLine(JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", name: "Read", input: { file_path: "modules/game_interface/gameinterface.lua" } }],
        },
      }))
    ).toBe("[tool] Read: modules/game_interface/gameinterface.lua");
  });

  it("suppresses successful startup hooks", () => {
    expect(
      formatClaudeStreamLine(JSON.stringify({
        type: "system",
        subtype: "hook_response",
        outcome: "success",
        output: "large hook payload",
      }))
    ).toBeUndefined();
  });

  it("formats final result events", () => {
    expect(
      formatClaudeStreamLine(JSON.stringify({
        type: "result",
        subtype: "success",
        duration_ms: 1234,
        total_cost_usd: 0.01234,
      }))
    ).toBe("[result] success ok 1234ms $0.0123");
  });
});

describe("summarizeClaudeFailure", () => {
  it("prefers useful combined output over the stdin warning", () => {
    expect(
      summarizeClaudeFailure({
        exitCode: 1,
        stdout: "You've hit your session limit resets 8pm\n",
        stderr: "Warning: no stdin data received in 3s, proceeding without it.\n",
        output: "Warning: no stdin data received in 3s, proceeding without it.\nYou've hit your session limit resets 8pm\n",
      })
    ).toBe("You've hit your session limit resets 8pm");
  });

  it("keeps the stdin warning when it is the only output", () => {
    expect(
      summarizeClaudeFailure({
        exitCode: 1,
        stdout: "",
        stderr: "Warning: no stdin data received in 3s, proceeding without it.\n",
        output: "",
      })
    ).toBe("Warning: no stdin data received in 3s, proceeding without it.");
  });
});

describe("buildAgentPrompt", () => {
  it("reads the prompt template and appends custom prompt text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trello-agent-test-"));
    try {
      const promptTemplatePath = join(dir, "prompt.md");
      await writeFile(promptTemplatePath, "Base template instructions\n", "utf8");

      const prompt = await buildAgentPrompt(
        {
          id: "card-id",
          name: "Broken rarity frame",
          desc: "The rarity border is missing.",
          url: "https://trello.com/c/card-id",
          attachments: [],
        },
        ["C:\\tmp\\image.png"],
        { customPrompt: "Inspect rarity rendering first.", promptTemplatePath }
      );

      expect(prompt).toContain("Base template instructions");
      expect(prompt).toContain("Title: Broken rarity frame");
      expect(prompt).toContain("The rarity border is missing.");
      expect(prompt).toContain("C:\\tmp\\image.png");
      expect(prompt).toContain("## Custom User Prompt\nInspect rarity rendering first.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
