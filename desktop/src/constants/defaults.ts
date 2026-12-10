import type {
  SynapseAgentGlobalConfig,
  SynapseConfig,
  SynapseGlobalConfig,
  SynapseKnowledgeBaseStorageConfig,
  SynapseQuickInput,
  SynapseThemeMode,
} from "../types/config"
import { SYNAPSE_APP_VERSION } from "../lib/app-version"
import { DEFAULT_DOCK_APP_IDS, DEFAULT_DOCK_MIGRATION_IDS } from "../modules/apps/dock"

export const DEFAULT_WINDOW_BOUNDS = {
  width: 1200,
  height: 800,
  minWidth: 880,
  minHeight: 600,
}

export const DEFAULT_THEME_MODE: SynapseThemeMode = "light"

export const DEFAULT_QUICK_INPUTS = [
  {
    id: "builtin-quick-input-sort",
    content: "帮我捋一下\n把这里的信息重新整理一下，重点放在结论、分歧和下一步。",
    directSend: true,
  },
  {
    id: "builtin-quick-input-conclusion",
    content: "给个结论\n先说结论，再用几条要点说明理由。",
    directSend: true,
  },
  {
    id: "builtin-quick-input-problems",
    content: "哪里有问题\n帮我挑一下毛病，重点看不清楚、不完整、前后打架的地方。",
    directSend: true,
  },
  {
    id: "builtin-quick-input-formal-doc",
    content: "改得像正式文档\n保持原意，把表达改得更清楚、更克制、更适合放进文档。",
    directSend: true,
  },
  {
    id: "builtin-quick-input-todos",
    content: "整理成待办\n拆成可执行的待办事项，按优先级排一下。",
    directSend: true,
  },
  {
    id: "builtin-quick-input-desktop-md",
    content: "存到桌面\n整理成一份 Markdown 文件，保存到我的桌面。",
    directSend: true,
  },
] as const satisfies SynapseQuickInput[]

export const DEFAULT_KNOWLEDGE_BASE_STORAGE = {
  mode: "default",
} as const satisfies SynapseKnowledgeBaseStorageConfig

export const DEFAULT_GLOBAL_CONFIG: SynapseGlobalConfig = {
  themeMode: DEFAULT_THEME_MODE,
  projects: [],
  quickInputs: DEFAULT_QUICK_INPUTS,
  defaultQuickInputsSeededVersion: SYNAPSE_APP_VERSION,
  variables: [],
  knowledgeBaseStorage: DEFAULT_KNOWLEDGE_BASE_STORAGE,
  dockAppIds: [...DEFAULT_DOCK_APP_IDS],
  dockMigrationIds: [...DEFAULT_DOCK_MIGRATION_IDS],
  agentProjectOrder: [],
}

export const DEFAULT_AGENT_GLOBAL_CONFIG: SynapseAgentGlobalConfig = {
  defaultPermissionMode: "default",
  defaultProviderModel: null,
  recentSlashSkills: [],
  allowedWriteDirectories: [],
}

export const DEFAULT_CONFIG: SynapseConfig = {
  global: DEFAULT_GLOBAL_CONFIG,
  agent: DEFAULT_AGENT_GLOBAL_CONFIG,
}
