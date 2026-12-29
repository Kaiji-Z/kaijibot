/**
 * A release-notes file without its YAML frontmatter — the part GitHub shows as
 * the Release body. Only a block that opens the file and closes is removed;
 * anything else comes back as it went in.
 */
export function releaseNotesBody(markdown: string): string;
