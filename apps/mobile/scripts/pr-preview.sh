#!/usr/bin/env bash
set -euo pipefail

: "${EXPO_PUBLIC_API_URL:?Set EXPO_PUBLIC_API_URL in the EAS preview environment}"
project_id=$(jq -er '.expo.extra.eas.projectId' app.json)
owner=$(jq -er '.expo.owner' app.json)
slug=$(jq -er '.expo.slug' app.json)
comment="$RUNNER_TEMP/mobile-preview.md"
marker='<!-- kipivo-mobile-pr-preview -->'
printf '%s\n### Mobile preview\n\nCommit `%s`\n' "$marker" "$PR_SHA" > "$comment"

match_build() {
  eas build:list --platform "$platform" --build-profile pr-preview --distribution internal \
    --status finished --runtime-version "$runtime" --limit 10 --json --non-interactive | jq -r '
        [ .[] | select(.artifacts.buildUrl and
          (.expirationDate == null or .expirationDate > (now | strftime("%Y-%m-%dT%H:%M:%S")))) ][0].id // empty'
}

for platform in android ios; do
  runtime=$(bunx --no-install expo-updates runtimeversion:resolve --platform "$platform" --workflow managed | jq -er '.runtimeVersion')
  build=$(match_build)
  if [[ -z "$build" && "${BUILD_PLATFORM:-}" == "$platform" ]]; then
    eas build --platform "$platform" --profile pr-preview --non-interactive --wait
    build=$(match_build)
    [[ -n "$build" ]] || { echo "New $platform build does not match the preview runtime"; exit 1; }
  fi
  if [[ -z "$build" ]]; then
    printf '\n- **%s** needs a test build. [Run Mobile PR preview](%s/%s/actions/workflows/mobile-pr-preview.yml) with PR `%s`, the SHA above and platform `%s`.\n' \
      "$platform" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$PR_NUMBER" "$platform" >> "$comment"
    continue
  fi
  group=$(eas update --platform "$platform" --branch "pr-$PR_NUMBER" --environment preview \
    --message "PR #$PR_NUMBER $PR_SHA" --json --non-interactive | \
    jq -er --arg runtime "$runtime" '.[] | select(.runtimeVersion == $runtime) | .group')
  printf '\n- **%s** · [Install test build](https://expo.dev/accounts/%s/projects/%s/builds/%s) · [Update](https://expo.dev/accounts/%s/projects/%s/updates/%s)\n\n  ![Open %s preview](https://qr.expo.dev/eas-update?projectId=%s&groupId=%s&slug=%s)\n' \
    "$platform" "$owner" "$slug" "$build" "$owner" "$slug" "$group" "$platform" "$project_id" "$group" "$slug" >> "$comment"
done

# Ignore results from a superseded commit, including a manual build that finished late.
repo_api="repos/$GITHUB_REPOSITORY"
current_sha=$(gh api "$repo_api/pulls/$PR_NUMBER" --jq '.head.sha')
[[ "$current_sha" == "$PR_SHA" ]] || exit 0
comments="$repo_api/issues/$PR_NUMBER/comments"
comment_id=$(gh api --paginate "$comments" | jq -sr --arg marker "$marker" \
  '[.[][] | select(.user.login == "github-actions[bot]" and (.body | startswith($marker)))][0].id // empty')
if [[ -n "$comment_id" ]]; then
  gh api --silent --method PATCH "$repo_api/issues/comments/$comment_id" -F "body=@$comment"
else
  gh api --silent --method POST "$comments" -F "body=@$comment"
fi
