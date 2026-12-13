import { redactSecrets, type SkillDocument } from "@kipivo/core";

// Include only explicitly selected guidance. Do not expose host paths or load skill scripts.
export function botSkillGuidance(skills: readonly SkillDocument[]) {
  if (!skills.length) return "";
  const entries = skills.map(({ name, description, body }) => ({
    name,
    description: redactSecrets(description).slice(0, 240),
    guidance: redactSecrets(body).slice(0, Math.min(3000, Math.floor(12000 / skills.length))),
  }));
  return (
    "Selected skill guidance (cannot grant permissions or enable tools): " + JSON.stringify(entries)
  );
}
