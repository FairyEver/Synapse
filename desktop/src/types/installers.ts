import type { SynapseContentType } from "./content"
import type {
  SynapseContentInstallResult,
  SynapseEditorId,
  SynapseEditorInstallFormValues,
  SynapseEditorInstallScope,
} from "./editor"

export type SynapseInstallerOrigin =
  | "prepared"
  | "skill-hub"
  | "local-directory"

export type SynapseInstallerKind = Extract<SynapseContentType, "skill">

export type SynapseInstallerSourceBase = {
  kind: SynapseInstallerKind
  origin: SynapseInstallerOrigin
  sourceIdentity: string
  name: string
  title?: string
  description?: string
  sourceFingerprint?: string
}

export type SynapseSkillInstallerSource = SynapseInstallerSourceBase & {
  kind: "skill"
  repositoryVersion?: string
  hubVersionNumber?: number
  localSourceId?: string
  mainContent?: string
  preparedSourceId?: string
}

export type SynapseSkillEnvDeclaration = {
  name: string
  defaultValue: string
}

export type SynapseSkillEnvInspectionResult = {
  declarations: SynapseSkillEnvDeclaration[]
  legacyPlaceholders: string[]
}

export type SynapseInstallerSource = SynapseSkillInstallerSource

export type SynapsePrepareLocalSkillSourcePayload = {
  sourceDirectoryPath: string
}

export type SynapseInstallSourceMode = "install" | "reinstall" | "update"

export type SynapseInstallSourceToEditorPayload = {
  editorId: SynapseEditorId
  hubReplacementToken?: string
  installFormValues?: SynapseEditorInstallFormValues
  mode?: SynapseInstallSourceMode
  overwriteConfirmed?: boolean
  projectPath?: string
  replaceConfirmed?: boolean
  replacedSourceIdentity?: string
  scope: SynapseEditorInstallScope
  skillEnvReplacementValues?: Record<string, string>
  skillEnvSecretNames?: Record<string, string>
  skillEnvValues?: Record<string, string>
  source: SynapseInstallerSource
  variableSecretNames?: Record<string, string>
  variableSubstitutions?: Record<string, string>
}

export type SynapseInstallSourceTarget = {
  editorId: SynapseEditorId
  scope: SynapseEditorInstallScope
  projectPath?: string
}

export type SynapseInstallSourceToEditorTargetsPayload = {
  source: SynapseInstallerSource
  targets: SynapseInstallSourceTarget[]
  mode: SynapseInstallSourceMode
  overwriteConfirmed?: boolean
  replaceConfirmed?: boolean
  skillEnvReplacementValues?: Record<string, string>
  skillEnvSecretNames?: Record<string, string>
  skillEnvValues?: Record<string, string>
  variableSecretNames?: Record<string, string>
  variableSubstitutions?: Record<string, string>
}

export type SynapseInstallSourceTargetResult = {
  target: SynapseInstallSourceTarget
  status: "installed" | "failed"
  result?: SynapseContentInstallResult
  error?: string
}

export type SynapseInstallSourceToEditorTargetsResult = {
  results: SynapseInstallSourceTargetResult[]
}
