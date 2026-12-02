import {
  snippetsAddTests,
  snippetsAddTestsPrompt,
  snippetsFixCi,
  snippetsFixCiPrompt,
  snippetsReviewSecurity,
  snippetsReviewSecurityPrompt,
} from "../generated/messages.js";
import type { Locale } from "./runtime";

export function builtInSnippets(
  locale: Locale,
): { slug: string; title: string; template: string }[] {
  return [
    {
      slug: "fix-ci",
      title: snippetsFixCi({}, { locale }),
      template: snippetsFixCiPrompt({}, { locale }),
    },
    {
      slug: "add-tests",
      title: snippetsAddTests({}, { locale }),
      template: snippetsAddTestsPrompt({}, { locale }),
    },
    {
      slug: "review-security",
      title: snippetsReviewSecurity({}, { locale }),
      template: snippetsReviewSecurityPrompt({}, { locale }),
    },
  ];
}
