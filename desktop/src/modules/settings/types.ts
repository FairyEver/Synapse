import type { LucideIcon } from "lucide-react"
import type {
  SynapseConfig,
  SynapseConfigPatch,
  SynapseProjectConfig,
} from "@/types/config"

type SettingsCategoryId = "account" | "general" | "dock" | "mcp" | "projects" | "claude-code" | "troubleshooting" | "about"

type SettingsItemType = "text" | "select" | "toggle" | "number" | "path" | "list"

type SettingsScope = "global"

type SettingsOption = {
  label: string
  value: string
}

type SettingsContext = {
  config: SynapseConfig
}

type SettingsCategory = {
  id: SettingsCategoryId
  icon: LucideIcon
  label: string
  description: string
}

type SettingItem = {
  key: string
  label: string
  description?: string
  category: SettingsCategoryId
  type: SettingsItemType
  defaultValue: unknown
  options?: SettingsOption[]
  validation?: (value: unknown, context: SettingsContext) => string | null
  visible?: (context: SettingsContext) => boolean
  scope: SettingsScope
  readOnly?: boolean
  getValue?: (context: SettingsContext) => unknown
  createPatch?: (value: unknown, context: SettingsContext) => SynapseConfigPatch | null
}

type SettingsListValue = SynapseProjectConfig[]

export type {
  SettingItem,
  SettingsCategory,
  SettingsCategoryId,
  SettingsContext,
  SettingsItemType,
  SettingsListValue,
  SettingsOption,
  SettingsScope,
}
