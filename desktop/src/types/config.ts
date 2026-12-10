import type { TerminalThemeId } from "../../app-capabilities/terminal/shared/terminal-themes"
import type { SynapseAgentPermissionMode } from "./agent"
import type { ModelTier } from "./provider-model"
import type { SynapseSystemAppId } from "../modules/apps/types"

export const SYNAPSE_THEME_MODE_OPTIONS = ["light", "dark", "system"] as const

export type SynapseThemeMode = (typeof SYNAPSE_THEME_MODE_OPTIONS)[number]

export type SynapseKnowledgeBaseProjectCapability = {
  enabled: true
  schemaVersion: 1
  templateVersion: string
  managed?: true
  runtimeId?: string
}

export type SynapseProjectCapabilities = {
  knowledgeBase?: SynapseKnowledgeBaseProjectCapability
}

export type SynapseProjectConfig = {
  id: string
  name: string
  path: string
  capabilities?: SynapseProjectCapabilities
}

export type SynapseQuickInput = {
  id: string
  content: string
  directSend: boolean
}

export type SynapseVariable = {
  name: string
  value: string
  description?: string
}

export type SynapseKnowledgeBaseStorageConfig =
  | { mode: "default" }
  | { mode: "custom"; rootPath: string }

export type SynapseGlobalConfig = {
  themeMode: SynapseThemeMode
  terminalTheme?: TerminalThemeId
  projects: SynapseProjectConfig[]
  quickInputs: SynapseQuickInput[]
  defaultQuickInputsSeededVersion: string | null
  variables: SynapseVariable[]
  knowledgeBaseStorage: SynapseKnowledgeBaseStorageConfig
  dockAppIds: SynapseSystemAppId[]
  dockMigrationIds: string[]
  agentProjectOrder: string[]
}

export type SynapseGlobalConfigPatch = Omit<Partial<SynapseGlobalConfig>, "dockMigrationIds"> & {
  projects?: SynapseProjectConfig[]
  quickInputs?: SynapseQuickInput[]
}

export type SynapseAgentGlobalConfig = {
  defaultPermissionMode: SynapseAgentPermissionMode
  defaultProviderModel: { providerId: string; modelTier: ModelTier } | null
  recentSlashSkills: string[]
  allowedWriteDirectories: string[]
  disabledMcpServers?: string[]
}

export type SynapseConfig = {
  global: SynapseGlobalConfig
  agent: SynapseAgentGlobalConfig
}

export type SynapseConfigPatch = {
  global?: SynapseGlobalConfigPatch
  agent?: Partial<SynapseAgentGlobalConfig>
}
