// The editing agent: Claude, through the Claude Agent SDK, with our tools and nothing else.
//
//   const session = new AgentSession(project);
//   const reply = await session.send("cut the first two seconds", { onEvent });
//   await session.close();
//
// The SDK runs the agent loop (in a Claude Code process). Our tools run here, in this process, as an
// in-process MCP server. Its built-in tools (files, shell, web) are all switched off: the agent can
// only read and edit the timeline, check it, and look at frames.
import fs from "node:fs";
import path from "node:path";
import { createSdkMcpServer, query, tool, type EffortLevel, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Project } from "../project/project.ts";
import { readStoryboard } from "../storyboard/storyboard.ts";
import { PLAN_MODE, situation, SYSTEM_PROMPT } from "./prompt.ts";
import { callTool, PLAN_TOOLS, studioTools, Workspace, type StudioTool, type ToolOutput, type WorkspaceOptions } from "./tools.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
const SERVER = "studio";

export type AgentEvent =
  | { type: "start"; model: string; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown; output: ToolOutput; ms: number }
  | { type: "error"; message: string };

export type AgentOptions = WorkspaceOptions & {
  model?: string;
  effort?: EffortLevel;
  /** Most model turns for one message. Default 40. */
  maxTurns?: number;
  /** Stop a message once it has cost this much (USD). */
  maxBudgetUsd?: number;
  /** Continue this earlier conversation. */
  resume?: string;
};

/** "edit" (the default) can change the timeline; "plan" can look, read guides and write the storyboard only. */
export type Mode = "edit" | "plan";

export type Reply = {
  ok: boolean;
  text: string;
  sessionId: string | undefined;
  /** Revisions before and after the message. */
  revs: [number, number];
  costUsd: number;
  turns: number;
  error?: string;
};

/**
 * The environment for the Claude Code process. When `studio` itself runs inside a Claude Code session
 * (say, from its shell), that session's own settings are in the environment; the editor must not
 * inherit them, so they're left out.
 */
function agentEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "studio/0.1.0" };
  if (process.env.CLAUDECODE)
    for (const k of Object.keys(env))
      if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || (k.startsWith("CLAUDE_AGENT_SDK_") && k !== "CLAUDE_AGENT_SDK_CLIENT_APP")) delete env[k];
  return env;
}

function hint(error: string): string {
  if (error === "authentication_failed")
    return "couldn't sign in to Claude: set ANTHROPIC_API_KEY, or sign in with the claude command";
  if (error === "billing_error") return "the Claude account can't be billed right now";
  if (error === "rate_limit" || error === "overloaded") return "Claude is busy right now: try again shortly";
  if (error === "model_not_found") return "that model isn't available to this account: pick another with --model";
  return error;
}

/** Our tools as an in-process MCP server. Frames go back as images, each after a line naming it. */
export function studioServer(tools: StudioTool[], emit: (e: AgentEvent) => void = () => {}) {
  return createSdkMcpServer({
    name: SERVER,
    version: "0.1.0",
    alwaysLoad: true,
    tools: tools.map((t) =>
      tool(t.name, t.description, t.input, async (args) => {
        const started = Date.now();
        const output = await callTool(tools, t.name, args);
        emit({ type: "tool", name: t.name, input: args, output, ms: Date.now() - started });
        return {
          content: [
            { type: "text" as const, text: output.text },
            ...(output.images ?? []).flatMap((im) => [
              { type: "text" as const, text: im.label },
              { type: "image" as const, data: im.png.toString("base64"), mimeType: "image/png" },
            ]),
          ],
          ...(output.isError ? { isError: true } : {}),
        };
      }),
    ),
  });
}

/** A conversation about one project. Each send() is one user message; the conversation carries on. */
export class AgentSession {
  readonly workspace: Workspace;
  private readonly opts: AgentOptions;
  sessionId: string | undefined;

  constructor(project: Project, opts: AgentOptions = {}) {
    this.workspace = new Workspace(project, opts);
    this.opts = opts;
    this.sessionId = opts.resume;
  }

  get model(): string {
    return this.opts.model ?? DEFAULT_MODEL;
  }

  async send(message: string, hooks: { onEvent?: (e: AgentEvent) => void; signal?: AbortSignal; mode?: Mode } = {}): Promise<Reply> {
    const emit = hooks.onEvent ?? (() => {});
    const mode = hooks.mode ?? "edit";
    const project = this.workspace.project;
    const before = project.revision();
    const all = studioTools(this.workspace);
    const tools = mode === "plan" ? all.filter((t) => PLAN_TOOLS.has(t.name)) : all;
    const sb = readStoryboard(project);
    const server = studioServer(tools, emit);

    const abort = new AbortController();
    hooks.signal?.addEventListener("abort", () => abort.abort(), { once: true });
    const texts: string[] = [];
    let result: Extract<SDKMessage, { type: "result" }> | undefined;
    let failure: string | undefined;
    try {
      const run = query({
        prompt: message + situation(before, sb),
        options: {
          model: this.model,
          systemPrompt: mode === "plan" ? SYSTEM_PROMPT + PLAN_MODE : SYSTEM_PROMPT,
          tools: [], // none of the built-in tools
          mcpServers: { [SERVER]: server },
          allowedTools: tools.map((t) => `mcp__${SERVER}__${t.name}`),
          permissionMode: "dontAsk", // anything not allowed above is refused, never asked about
          // The editor sees our tools and nothing of the user's own setup: no Claude Code settings,
          // hooks or CLAUDE.md files, no other MCP servers, and no claude.ai connectors (those would
          // otherwise load from the user's account, costing tokens and showing it their other services).
          settingSources: [],
          strictMcpConfig: true,
          settings: { disableClaudeAiConnectors: true },
          skills: [],
          cwd: project.dir,
          thinking: { type: "adaptive" },
          ...(this.opts.effort ? { effort: this.opts.effort } : {}),
          maxTurns: this.opts.maxTurns ?? 40,
          ...(this.opts.maxBudgetUsd ? { maxBudgetUsd: this.opts.maxBudgetUsd } : {}),
          ...(this.sessionId ? { resume: this.sessionId } : {}),
          abortController: abort,
          env: agentEnv(),
        },
      });
      for await (const m of run) {
        if (m.type === "system" && m.subtype === "init") {
          this.sessionId = m.session_id;
          emit({ type: "start", model: m.model, sessionId: m.session_id });
          const s = m.mcp_servers.find((x) => x.name === SERVER);
          if (s && s.status !== "connected") emit({ type: "error", message: `the studio tools didn't load (${s.status})` });
        } else if (m.type === "assistant" && m.parent_tool_use_id === null) {
          if (m.error) failure = hint(m.error);
          for (const block of m.message.content)
            if (block.type === "text" && block.text.trim()) {
              texts.push(block.text);
              emit({ type: "text", text: block.text });
            }
        } else if (m.type === "result") {
          result = m;
          this.sessionId = m.session_id;
        }
      }
    } catch (e) {
      // the SDK throws after an error result; the result says better what happened
      if (!result) failure ??= (e as Error).message;
    }

    const ok = !failure && result?.subtype === "success" && !result.is_error;
    let error = failure;
    if (!error && result && result.subtype !== "success")
      error =
        result.subtype === "error_max_turns"
          ? `stopped after ${result.num_turns} steps (raise --max-turns to allow more)`
          : result.subtype === "error_max_budget_usd"
            ? `stopped at the spending limit ($${result.total_cost_usd.toFixed(2)})`
            : "the agent stopped with an error";
    else if (!error && !result) error = "the agent ended without an answer";
    return {
      ok,
      text: result?.subtype === "success" ? result.result : texts.join("\n\n"),
      sessionId: this.sessionId,
      revs: [before, project.revision()],
      costUsd: result?.total_cost_usd ?? 0,
      turns: result?.num_turns ?? 0,
      ...(error ? { error } : {}),
    };
  }

  async close(): Promise<void> {
    await this.workspace.close();
  }
}

// ---------- the conversation a project carries on, so the next `studio chat` picks up where it left off ----------

type Saved = { sessionId: string; model: string; updatedAt: string };
const savedPath = (project: Project) => path.join(project.dir, "agent.json");

export function savedSession(project: Project): Saved | undefined {
  try {
    return JSON.parse(fs.readFileSync(savedPath(project), "utf8")) as Saved;
  } catch {
    return undefined;
  }
}

export function saveSession(project: Project, sessionId: string, model: string): void {
  const s: Saved = { sessionId, model, updatedAt: new Date().toISOString() };
  fs.writeFileSync(savedPath(project), `${JSON.stringify(s, null, 1)}\n`);
}
