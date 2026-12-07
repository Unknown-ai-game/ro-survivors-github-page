// Keep the standalone announcement in release.json; the native news parser
// renders it alongside the bundled original release history.
let notes = "";

export function standaloneReleaseNotes() {
  return notes;
}

export async function loadStandaloneReleaseNotes() {
  try {
    const response = await fetch(new URL("./release.json", import.meta.url));
    if (!response.ok) return "";
    const release = await response.json();
    if (typeof release.version !== "string" || !Array.isArray(release.changes)) return "";
    const changes = release.changes.filter(change => typeof change === "string" && change.trim());
    if (!changes.length) return "";
    const date = typeof release.date === "string" ? release.date.trim() : "";
    const title = date ? `${date} — ${release.version}` : release.version;
    notes = `## ${title}\n\n### 更新內容\n\n${changes.map(change => `- ${change}`).join("\n")}\n\n`;
    return notes;
  } catch {
    // A missing or invalid announcement must not prevent opening the game
    // or reading the original news.
    return "";
  }
}
