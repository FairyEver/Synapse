import { migrateInternalMailConfig } from "../modules/apps/mail-internal-migration"
import { isTerminalThemeId } from "../../app-capabilities/terminal/shared/terminal-themes"
import {
  DEFAULT_AGENT_GLOBAL_CONFIG,
  DEFAULT_CONFIG,
  DEFAULT_GLOBAL_CONFIG,
  DEFAULT_QUICK_INPUTS,
  DEFAULT_THEME_MODE,
} from "../constants/defaults"
import { SYNAPSE_THEME_MODE_OPTIONS } from "../types/config"
import { SYNAPSE_AGENT_PERMISSION_MODES } from "../types/agent"
import { MODEL_TIERS } from "../types/provider-model"
import { normalizeDockAppIds, normalizeDockMigrationIds } from "../modules/apps/dock"
import { normalizeAgentProjectOrder } from "../modules/agent/project-order"
import { normalizeDisabledMcpServers } from "./agent-mcp-policy"
import type { ModelTier } from "../types/provider-model"
import type {
  SynapseAgentGlobalConfig,
  SynapseConfig,
  SynapseConfigPatch,
  SynapseGlobalConfig,
  SynapseKnowledgeBaseStorageConfig,
  SynapseProjectConfig,
  SynapseQuickInput,
  SynapseThemeMode,
  SynapseVariable,
} from "../types/config"
import type { SynapseAgentPermissionMode } from "../types/agent"
import { SYNAPSE_APP_VERSION } from "./app-version"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasOwnKey(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function isDefined<T>(value: T | null): value is T {
  return value !== null
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isSynapseThemeMode(value: unknown): value is SynapseThemeMode {
  return typeof value === "string" && SYNAPSE_THEME_MODE_OPTIONS.includes(value as SynapseThemeMode)
}

function isSynapseAgentPermissionMode(value: unknown): value is SynapseAgentPermissionMode {
  return typeof value === "string"
    && SYNAPSE_AGENT_PERMISSION_MODES.includes(value as SynapseAgentPermissionMode)
}

function asTrimmedString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback
}

function normalizeThemeMode(value: unknown, fallback: SynapseThemeMode): SynapseThemeMode {
  return isSynapseThemeMode(value) ? value : fallback
}

function dedupeByKey<T>(items: T[], getKey: (item: T) => string): T[] {
  const seenKeys = new Set<string>()

  return items.filter((item) => {
    const key = getKey(item)

    if (seenKeys.has(key)) {
      return false
    }

    seenKeys.add(key)

    return true
  })
}

function hasProjectConfigFormatError(value: unknown): boolean {
  if (!isRecord(value)) {
    return true
  }

  if (hasOwnKey(value, "id") && typeof value.id !== "string") {
    return true
  }

  if (hasOwnKey(value, "name") && typeof value.name !== "string") {
    return true
  }

  if (hasOwnKey(value, "path") && typeof value.path !== "string") {
    return true
  }

  return false
}

function normalizeKnowledgeBaseCapability(value: unknown): SynapseProjectConfig["capabilities"] {
  if (!isRecord(value)) {
    return undefined
  }

  const rawKnowledgeBase = value.knowledgeBase
  if (!isRecord(rawKnowledgeBase)) {
    return undefined
  }

  const templateVersion = asTrimmedString(rawKnowledgeBase.templateVersion)
  if (
    rawKnowledgeBase.enabled !== true
    || rawKnowledgeBase.schemaVersion !== 1
    || !templateVersion
  ) {
    return undefined
  }

  const runtimeId = asTrimmedString(rawKnowledgeBase.runtimeId)
  if (rawKnowledgeBase.managed !== true || !runtimeId) {
    return undefined
  }

  return {
    knowledgeBase: {
      enabled: true,
      schemaVersion: 1,
      templateVersion,
      managed: true,
      runtimeId,
    },
  }
}

function hasGlobalConfigFormatError(value: unknown): boolean {
  if (!isRecord(value)) {
    return true
  }

  if (hasOwnKey(value, "themeMode") && typeof value.themeMode !== "string") {
    return true
  }

  if (hasOwnKey(value, "quickInputs") && !Array.isArray(value.quickInputs)) {
    return true
  }

  if (hasOwnKey(value, "knowledgeBaseStorage") && !isRecord(value.knowledgeBaseStorage)) {
    return true
  }

  if (hasOwnKey(value, "dockAppIds") && !Array.isArray(value.dockAppIds)) {
    return true
  }

  if (hasOwnKey(value, "dockMigrationIds") && !Array.isArray(value.dockMigrationIds)) {
    return true
  }

  if (hasOwnKey(value, "agentProjectOrder") && !Array.isArray(value.agentProjectOrder)) {
    return true
  }

  if (!hasOwnKey(value, "projects")) {
    return false
  }

  if (!Array.isArray(value.projects)) {
    return true
  }

  return value.projects.some(hasProjectConfigFormatError)
}

export function hasRecoverableSynapseConfigFormatError(value: unknown): boolean {
  if (!isRecord(value)) {
    return true
  }

  if (hasOwnKey(value, "global") && hasGlobalConfigFormatError(value.global)) {
    return true
  }

  return false
}

function normalizeProjectConfig(value: unknown): SynapseProjectConfig | null {
  if (!isRecord(value)) {
    return null
  }

  const id = asTrimmedString(value.id)
  const name = asTrimmedString(value.name)
  const projectPath = asTrimmedString(value.path)

  if (!id || !name || !projectPath) {
    return null
  }

  const capabilities = normalizeKnowledgeBaseCapability(value.capabilities)

  return {
    id,
    name,
    path: projectPath,
    ...(capabilities ? { capabilities } : undefined),
  }
}

const VARIABLE_NAME_REGEX = /^[A-Za-z0-9_]+$/

function normalizeVariable(value: unknown): SynapseVariable | null {
  if (!isRecord(value)) {
    return null
  }

  const name = asTrimmedString(value.name)

  if (!name || !VARIABLE_NAME_REGEX.test(name)) {
    return null
  }

  const variableValue = typeof value.value === "string" ? value.value : ""

  return {
    name,
    value: variableValue,
    ...(typeof value.description === "string" && value.description.trim().length > 0
      ? { description: value.description.trim() }
      : undefined),
  }
}

function normalizeVariables(value: unknown): SynapseVariable[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }

  const variables = dedupeByKey(
    value.map(normalizeVariable).filter(isDefined),
    (v) => v.name.toLowerCase(),
  )

  return variables.length > 0 ? variables : undefined
}

function normalizeVariableList(value: unknown): SynapseVariable[] {
  return normalizeVariables(value) ?? []
}

function normalizeProjects(value: unknown): SynapseProjectConfig[] {
  if (!Array.isArray(value)) {
    return structuredClone(DEFAULT_GLOBAL_CONFIG.projects)
  }

  return dedupeByKey(
    value.map(normalizeProjectConfig).filter(isDefined),
    (project) => project.id,
  )
}

function normalizeQuickInput(value: unknown): SynapseQuickInput | null {
  if (!isRecord(value)) {
    return null
  }

  const id = asTrimmedString(value.id)

  if (!id || typeof value.content !== "string" || value.content.trim().length === 0) {
    return null
  }

  return {
    id,
    content: value.content,
    directSend: typeof value.directSend === "boolean" ? value.directSend : false,
  }
}

function normalizeQuickInputs(value: unknown): SynapseQuickInput[] {
  if (!Array.isArray(value)) {
    return structuredClone(DEFAULT_QUICK_INPUTS)
  }

  return dedupeByKey(
    value.map(normalizeQuickInput).filter(isDefined),
    (quickInput) => quickInput.id,
  )
}

function normalizeQuickInputSeededVersion(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null
}

function applyDefaultQuickInputSeed(
  quickInputs: SynapseQuickInput[],
  seededVersion: string | null,
): { quickInputs: SynapseQuickInput[]; seededVersion: string } {
  if (seededVersion === SYNAPSE_APP_VERSION) {
    return {
      quickInputs,
      seededVersion: SYNAPSE_APP_VERSION,
    }
  }

  return {
    quickInputs: quickInputs.length === 0 ? structuredClone(DEFAULT_QUICK_INPUTS) : quickInputs,
    seededVersion: SYNAPSE_APP_VERSION,
  }
}

function normalizeKnowledgeBaseStorage(value: unknown): SynapseKnowledgeBaseStorageConfig {
  if (!isRecord(value)) {
    return DEFAULT_GLOBAL_CONFIG.knowledgeBaseStorage
  }

  if (value.mode === "custom") {
    const rootPath = asTrimmedString(value.rootPath)
    return rootPath ? { mode: "custom", rootPath } : DEFAULT_GLOBAL_CONFIG.knowledgeBaseStorage
  }

  return DEFAULT_GLOBAL_CONFIG.knowledgeBaseStorage
}

function normalizeGlobalConfig(value: unknown): SynapseGlobalConfig {
  if (!isRecord(value)) {
    return { ...structuredClone(DEFAULT_GLOBAL_CONFIG), dockMigrationIds: [] }
  }

  const seeded = applyDefaultQuickInputSeed(
    normalizeQuickInputs(value.quickInputs),
    normalizeQuickInputSeededVersion(value.defaultQuickInputsSeededVersion),
  )
  const projects = normalizeProjects(value.projects)

  return {
    themeMode: normalizeThemeMode(value.themeMode, DEFAULT_THEME_MODE),
    ...(isTerminalThemeId(value.terminalTheme) ? { terminalTheme: value.terminalTheme } : {}),
    projects,
    quickInputs: seeded.quickInputs,
    defaultQuickInputsSeededVersion: seeded.seededVersion,
    variables: normalizeVariableList(value.variables),
    knowledgeBaseStorage: normalizeKnowledgeBaseStorage(value.knowledgeBaseStorage),
    dockAppIds: normalizeDockAppIds(Array.isArray(value.dockAppIds) ? value.dockAppIds : undefined),
    dockMigrationIds: normalizeDockMigrationIds(
      Array.isArray(value.dockMigrationIds) ? value.dockMigrationIds : undefined,
    ),
    agentProjectOrder: normalizeAgentProjectOrder(
      projects,
      Array.isArray(value.agentProjectOrder) ? value.agentProjectOrder : undefined,
    ),
  }
}

function normalizeAgentGlobalConfig(value: unknown): SynapseAgentGlobalConfig {
  if (!isRecord(value)) {
    return structuredClone(DEFAULT_AGENT_GLOBAL_CONFIG)
  }

  const defaultPermissionMode = isSynapseAgentPermissionMode(value.defaultPermissionMode)
    ? value.defaultPermissionMode
    : value.defaultBypassPermissions === true
      ? "bypassPermissions"
      : DEFAULT_AGENT_GLOBAL_CONFIG.defaultPermissionMode

  const defaultProviderModel = isRecord(value.defaultProviderModel)
    && isNonEmptyString(value.defaultProviderModel.providerId)
    && typeof value.defaultProviderModel.modelTier === "string"
    && (MODEL_TIERS as readonly string[]).includes(value.defaultProviderModel.modelTier)
    ? {
        providerId: value.defaultProviderModel.providerId.trim(),
        modelTier: value.defaultProviderModel.modelTier as ModelTier,
      }
    : null

  const recentSlashSkills = normalizeRecentSlashSkills(value.recentSlashSkills)
  const allowedWriteDirectories = normalizeAllowedWriteDirectories(value.allowedWriteDirectories)

  return {
    defaultPermissionMode,
    defaultProviderModel,
    recentSlashSkills,
    allowedWriteDirectories,
    ...(Array.isArray(value.disabledMcpServers) ? { disabledMcpServers: normalizeDisabledMcpServers(value.disabledMcpServers) } : {}),
  }
}

function normalizeAllowedWriteDirectories(value: unknown): string[] {
  if (!Array.isArray(value)) return []

  return dedupeByKey(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean),
    (item) => item,
  )
}

function normalizeRecentSlashSkills(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return dedupeByKey(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().replace(/^\/+/, "").toLowerCase())
      .filter(Boolean),
    (item) => item,
  ).slice(0, 3)
}

export function createDefaultConfig(): SynapseConfig {
  return structuredClone(DEFAULT_CONFIG)
}

export function sanitizeSynapseConfig(value: unknown): SynapseConfig {
  value = migrateInternalMailConfig(value)
  const fallbackConfig = createDefaultConfig()

  if (!isRecord(value)) {
    return fallbackConfig
  }

  return {
    global: normalizeGlobalConfig(value.global),
    agent: normalizeAgentGlobalConfig(value.agent),
  }
}

export function applySynapseConfigPatch(
  config: SynapseConfig,
  patch: SynapseConfigPatch,
): SynapseConfig {
  const nextGlobal = patch.global
    ? {
        ...config.global,
        ...patch.global,
        // Migration bookkeeping is owned by ConfigStore. Runtime callers may
        // still provide an untyped patch, so do not let them clear it.
        dockMigrationIds: config.global.dockMigrationIds,
        projects: patch.global.projects ?? config.global.projects,
      }
    : config.global
  const nextAgent = patch.agent
    ? {
        ...config.agent,
        ...patch.agent,
      }
    : config.agent

  return sanitizeSynapseConfig({
    global: nextGlobal,
    agent: nextAgent,
  })
}
