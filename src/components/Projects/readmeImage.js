const IMAGE_PATTERN =
  /!\[([^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)|!\[([^\]]*)\]\[([^\]]*)\]|<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi;

const REFERENCE_DEFINITION_PATTERN = /^\s{0,3}\[([^\]]+)\]:\s*(\S+)(?:\s+["'][^"']*["'])?\s*$/gm;

const BADGE_PATTERN =
  /(?:img\.)?shields\.io|badgen\.net|badge\.fury\.io|coveralls\.io|travis-ci\.com|github\.com\/[^\s"']+\/[^\s"']+\/actions\/[^\s"']+\/badge/i;

const PREFERRED_IMAGE_PATTERN = /cover|hero|banner|screenshot|readme/i;

const README_CANDIDATES = ["README.md", "readme.md", "README.MD", "README"];

const decodeHtmlEntities = (value) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

const normalizeImageUrl = (url) =>
  decodeHtmlEntities((url || "").trim()).replace(/^<|>$/g, "");

const isUsableImageCandidate = (url) =>
  Boolean(url) &&
  !url.startsWith("data:") &&
  !url.startsWith("#") &&
  !BADGE_PATTERN.test(url);

const normalizeReferenceLabel = (label) =>
  (label || "").trim().replace(/\s+/g, " ").toLowerCase();

const extractReferenceDefinitions = (markdown) => {
  const definitions = new Map();

  for (const match of markdown.matchAll(REFERENCE_DEFINITION_PATTERN)) {
    definitions.set(normalizeReferenceLabel(match[1]), match[2]);
  }

  return definitions;
};

export const extractReadmeImageCandidates = (markdown = "") => {
  const candidates = [];
  const seen = new Set();
  const referenceDefinitions = extractReferenceDefinitions(markdown);

  for (const match of markdown.matchAll(IMAGE_PATTERN)) {
    const referenceLabel = match[4] || match[3];
    const referenceUrl =
      referenceLabel === undefined
        ? null
        : referenceDefinitions.get(normalizeReferenceLabel(referenceLabel));
    const url = normalizeImageUrl(match[2] || referenceUrl || match[5]);
    if (!isUsableImageCandidate(url) || seen.has(url)) continue;
    seen.add(url);
    candidates.push(url);
  }

  return candidates;
};

export const selectReadmeImage = (markdown = "") => {
  const candidates = extractReadmeImageCandidates(markdown);
  if (candidates.length === 0) return null;

  return candidates.find((url) => PREFERRED_IMAGE_PATTERN.test(url)) || candidates[0];
};

const encodePathSegment = (segment) => {
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch (error) {
    return encodeURIComponent(segment);
  }
};

const encodePath = (path) => path.split("/").map(encodePathSegment).join("/");

export const resolveReadmeImageUrl = ({ owner, repoName, branch }, imageUrl) => {
  const source = normalizeImageUrl(imageUrl);
  const githubFileMatch = source.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/([^?#]+)/i
  );

  if (githubFileMatch) {
    const [, fileOwner, fileRepo, fileBranch, filePath] = githubFileMatch;
    return `https://raw.githubusercontent.com/${fileOwner}/${fileRepo}/${fileBranch}/${encodePath(filePath)}`;
  }

  if (/^https?:\/\//i.test(source)) {
    return source;
  }

  if (source.startsWith("//")) {
    return `https:${source}`;
  }

  const relativePath = source.replace(/^\.\//, "").replace(/^\//, "");
  return `https://raw.githubusercontent.com/${owner}/${repoName}/${branch}/${encodePath(relativePath)}`;
};

export const fetchReadmeImage = async (repo) => {
  const owner = repo?.owner?.login || "serverket";
  const branch = repo?.default_branch || "master";

  for (const filename of README_CANDIDATES) {
    const response = await fetch(
      `https://raw.githubusercontent.com/${owner}/${repo.name}/${branch}/${filename}`
    );

    if (!response.ok) {
      continue;
    }

    const markdown = await response.text();
    const imagePath = selectReadmeImage(markdown);
    return imagePath ? resolveReadmeImageUrl({ owner, repoName: repo.name, branch }, imagePath) : null;
  }

  return null;
};
