import { errorCode, type BotLimitCode, type ErrorCode } from "@kipivo/protocol";
import * as m from "../generated/messages.js";
import { getLocale, type Locale } from "./runtime";

const messages = {
  executor_failed: m.errorExecutorFailed,
  timeout: m.errorTimeout,
  runner_lost: m.errorRunnerLost,
  binding_invalid: m.errorBindingInvalid,
  checkpoint_invalid: m.errorCheckpointInvalid,
  checkpoint_failed: m.errorCheckpointFailed,
  merge_strategy_unsupported: m.errorMergeStrategyUnsupported,
  merge_conflict: m.errorMergeConflict,
  checkout_dirty: m.errorCheckoutDirty,
  not_on_default_branch: m.errorNotOnDefaultBranch,
  protocol_incompatible: m.errorProtocolIncompatible,
  stale_head: m.errorStaleHead,
  truncated_diff_unconfirmed: m.errorTruncatedDiffUnconfirmed,
  invalid_run_transition: m.errorInvalidRunTransition,
} satisfies Record<ErrorCode, typeof m.errorUnknown>;

const skillImportErrors = {
  skill_source_invalid: m.errorSkillSourceInvalid,
  skill_fetch_failed: m.errorSkillFetchFailed,
  skill_too_large: m.errorSkillTooLarge,
  skill_name_conflict: m.errorSkillNameConflict,
};

export function errorMessage(code: ErrorCode, locale: Locale = getLocale()) {
  return messages[code]({}, { locale });
}

export function actionErrorMessage(error: unknown, locale: Locale = getLocale()) {
  if (typeof error === "object" && error && "data" in error) {
    const { data } = error;
    if (typeof data === "object" && data && "code" in data) {
      const code = data.code;
      if (typeof code === "string" && Object.hasOwn(skillImportErrors, code))
        return skillImportErrors[code as keyof typeof skillImportErrors]({}, { locale });
      const result = errorCode.safeParse(code);
      if (result.success) return errorMessage(result.data, locale);
    }
  }
  return m.errorUnknown({}, { locale });
}

export function botLimitMessage(code: BotLimitCode, locale: Locale = getLocale()) {
  const message = code === "spending_limit_reached" ? m.errorSpendingLimit : m.errorLoopLimit;
  return message({}, { locale });
}
