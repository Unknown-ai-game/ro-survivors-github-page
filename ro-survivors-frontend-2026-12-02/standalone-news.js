// Keep the standalone announcement in release.json; the native news parser
// renders it alongside the bundled original release history.
let notes = "";

export function standaloneReleaseNotes() {
  return notes;
}

function releaseBlock(release) {
  if (!release || typeof release.version !== "string" || !release.version.trim()
      || !Array.isArray(release.changes)) return "";
  const changes = release.changes.filter(change => typeof change === "string" && change.trim());
  if (!changes.length) return "";
  const date = typeof release.date === "string" ? release.date.trim() : "";
  const title = date ? `${release.version} — ${date}` : release.version;
  return `## ${title}\n\n### 更新內容\n\n${changes.map(change => `- ${change}`).join("\n")}\n\n`;
}

export async function loadStandaloneReleaseNotes() {
  try {
    const response = await fetch(new URL("./release.json", import.meta.url));
    if (!response.ok) return "";
    const release = await response.json();
    const current = releaseBlock(release);
    if (!current) return "";
    // Keep prior custom releases as separate native tabs. Older release.json
    // files without history remain supported; invalid/duplicate archives skip.
    const seen = new Set([release.version]);
    const history = Array.isArray(release.history) ? release.history : [];
    const previous = history.flatMap(entry => {
      const block = releaseBlock(entry);
      if (!block || seen.has(entry.version)) return [];
      seen.add(entry.version);
      return [block];
    });
    notes = current + previous.join("");
    return notes;
  } catch {
    // A missing or invalid announcement must not prevent opening the game
    // or reading the original news.
    return "";
  }
}
