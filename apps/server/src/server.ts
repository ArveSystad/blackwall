import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import type { ExplorationRouteService } from "./explorations.js";
import type {
  AgentService,
  ChatService,
  DataService,
  QuotaTracker,
  RepoService,
  Search,
  SettingsService,
  SystemService,
  ProjectRuns,
  VoiceModelDownloads,
  VoiceService,
} from "@blackwall/core";
import {
  TOKEN_QUERY_PARAM,
  type CliCheckInput,
  type CliCheckResult,
  type CliStatus,
  type ServerEvent,
} from "@blackwall/shared";
import { createApp } from "./app.js";
import { generateToken } from "./auth.js";
import type { BacklogRouteOptions } from "./backlog.js";
import type { ConnectionRoutesOptions } from "./connections.js";
import type { McpCommandService } from "./mcp.js";
import type { MemoryRouteStores } from "./memories.js";
import type { TaskPipeline, TaskRouteServices, TaskRouteStores } from "./tasks.js";
import type { Shutdown } from "./shutdown.js";
import type { VoiceCommandRouteService } from "./voice.js";

export const HOSTNAME = "127.0.0.1";

/** Built SPA, relative to this file in both `src/` and `dist/`. */
export const WEB_DIST = fileURLToPath(new URL("../../web/dist", import.meta.url));

export interface StartOptions {
  port: number;
  dev: boolean;
  /** Origin of the Vite dev server (dev mode only). */
  webDevOrigin?: string;
  token?: string;
  connections?: ConnectionRoutesOptions;
  repos?: RepoService;
  agents?: AgentService;
  settings?: SettingsService;
  tasks?: TaskRouteStores;
  pipeline?: TaskPipeline;
  taskServices?: TaskRouteServices;
  backlog?: BacklogRouteOptions;
  memories?: MemoryRouteStores;
  chat?: Pick<ChatService, "get" | "send" | "markApplied" | "addAction">;
  explorations?: ExplorationRouteService;
  quota?: Pick<QuotaTracker, "state">;
  clis?: () => Promise<CliStatus[]>;
  data?: Pick<DataService, "export" | "import" | "preview">;
  system?: Pick<SystemService, "snapshot" | "compact">;
  search?: Pick<Search, "search">;
  voice?: Pick<VoiceService, "status" | "transcribe">;
  voiceCommands?: VoiceCommandRouteService & McpCommandService;
  voiceDownloads?: Pick<VoiceModelDownloads, "state" | "start">;
  projectRuns?: Pick<ProjectRuns, "list" | "start" | "stop" | "output">;
  checkCli?: (input: CliCheckInput, cwd: string) => Promise<CliCheckResult>;
  shutdown: Shutdown;
}

export interface RunningServer {
  port: number;
  token: string;
  /** URL that exchanges the token for a cookie and lands on the app. */
  launchUrl: string;
  /** Sends an event to every connected WebSocket client. */
  broadcast(event: ServerEvent): void;
}

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const token = options.token ?? generateToken();
  let port = options.port;
  const { app, injectWebSocket, wss, broadcast } = createApp({
    token,
    getPort: () => port,
    ...(options.connections ? { connections: options.connections } : {}),
    ...(options.repos ? { repos: options.repos } : {}),
    ...(options.agents ? { agents: options.agents } : {}),
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.tasks ? { tasks: options.tasks } : {}),
    ...(options.pipeline ? { pipeline: options.pipeline } : {}),
    ...(options.taskServices ? { taskServices: options.taskServices } : {}),
    ...(options.backlog ? { backlog: options.backlog } : {}),
    ...(options.memories ? { memories: options.memories } : {}),
    ...(options.chat ? { chat: options.chat } : {}),
    ...(options.explorations ? { explorations: options.explorations } : {}),
    ...(options.quota ? { quota: options.quota } : {}),
    ...(options.clis ? { clis: options.clis } : {}),
    ...(options.data ? { data: options.data } : {}),
    ...(options.system ? { system: options.system } : {}),
    ...(options.search ? { search: options.search } : {}),
    ...(options.voice ? { voice: options.voice } : {}),
    ...(options.voiceCommands ? { voiceCommands: options.voiceCommands } : {}),
    ...(options.voiceDownloads ? { voiceDownloads: options.voiceDownloads } : {}),
    ...(options.projectRuns ? { projectRuns: options.projectRuns } : {}),
    ...(options.checkCli ? { checkCli: options.checkCli } : {}),
    ...(options.dev ? {} : { webDist: WEB_DIST }),
  });

  const server = serve({ fetch: app.fetch, hostname: HOSTNAME, port: options.port });
  injectWebSocket(server);

  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  port = (server.address() as AddressInfo).port;

  options.shutdown.onShutdown(
    () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        server.close(() => resolve());
        if ("closeAllConnections" in server) server.closeAllConnections();
      }),
  );

  const query = `?${TOKEN_QUERY_PARAM}=${token}`;
  const launchUrl =
    options.dev && options.webDevOrigin
      ? `${options.webDevOrigin}/api/session${query}`
      : `http://${HOSTNAME}:${port}/${query}`;

  return { port, token, launchUrl, broadcast };
}
