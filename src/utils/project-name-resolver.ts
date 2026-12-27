const PLATFORM_PREFIXES = [
  /^Users-[^-]+-/i,        // macOS: Users-alice-...
  /^home-[^-]+-/i,         // Linux: home-alice-...
  /^[A-Za-z]-Users-[^-]+-/i, // Windows: C-Users-alice-...
  /^root-/i,               // Linux root: root-...
];

const COMMON_CONTAINERS = new Set([
  "code",
  "projects",
  "workspace",
  "workspaces",
  "repos",
  "src",
  "dev",
  "desktop",
  "documents",
  "work",
  "nodecode",
  "gocode",
  "pycode",
]);

export function resolveProjectName(projectDirName: string): string {
  if (projectDirName === "empty-window") {
    return "general";
  }

  if (/^\d{10,}$/.test(projectDirName)) {
    return `unknown-${projectDirName}`;
  }

  let decoded = projectDirName;
  for (const re of PLATFORM_PREFIXES) {
    if (re.test(decoded)) {
      decoded = decoded.replace(re, "");
      break;
    }
  }

  const parts = decoded.split("-").filter(Boolean);
  if (parts.length === 0) {
    return "unknown";
  }

  // Drop leading generic container directories (e.g. code-, workspace-, nodeCode-)
  let start = 0;
  while (start < parts.length - 1 && COMMON_CONTAINERS.has(parts[start].toLowerCase())) {
    start++;
  }
  const meaningful = parts.slice(start);
  if (meaningful.length === 0) {
    return parts[parts.length - 1].toLowerCase();
  }
  if (meaningful.length <= 3) {
    return meaningful.join("-").toLowerCase();
  }
  return meaningful.slice(-2).join("-").toLowerCase();
}
