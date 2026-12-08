# Shared by the hooks in .githooks: finds AI attribution in commit messages and added lines.
# Sourced, not run. Matching is case-insensitive.
#
# Only attribution is matched, not every mention of Claude, so code that talks about
# Claude (a .claude/ folder, an API client) still commits.

ATTRIBUTION_PATTERN='co-authored-by:.*(claude|anthropic)|generated (with|by) \[?claude|noreply@anthropic\.com|claude-session:|claude\.ai/(code/)?(session|chat)'

# This folder spells the patterns out, so its own files are never scanned.
ATTRIBUTION_EXCLUDE=':(exclude).githooks'

# stdin: text. stdout: the lines that match, numbered.
attribution_matches() {
  grep -n -i -E "$ATTRIBUTION_PATTERN"
}

# stdin: a unified diff. stdout: the added lines that match, as "file: line".
attribution_in_diff() {
  awk '
    /^\+\+\+ / { file = substr($0, 5); sub(/^b\//, "", file); next }
    /^\+/      { print file ": " substr($0, 2) }
  ' | grep -i -E "$ATTRIBUTION_PATTERN"
}

attribution_fail() {
  printf '\n%s\n\n' "$1" >&2
  printf '%s\n' "$2" | sed 's/^/    /' >&2
  printf '\n%s\n\n' "Remove the attribution and try again. Commits here go out under your name only." >&2
  exit 1
}
