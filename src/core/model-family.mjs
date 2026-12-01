const BUILD_SUFFIX = /(?<=[/-])\d{4,}$/;
const DATE_TOKEN = /(?<=[a-z/-])(?:\d{4}([.-])\d{1,2}\1\d{1,2}|20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?![\d.])/gi;
const VERSION_TOKEN = /(?<=[a-z/-])\d+(?:\.\d+)*/i;

export function modelFamily(id) {
  // Exclude dates and build tags while finding the version. Their original text
  // still belongs to the family, as does any other suffix on the id.
  const searchable = id.replace(BUILD_SUFFIX, '').replace(DATE_TOKEN, (date) => '_'.repeat(date.length));
  const match = VERSION_TOKEN.exec(searchable);
  if (!match) return null;
  const end = match.index + match[0].length;
  // A hyphen between numbers can be a version separator or part of a name.
  // Leave undotted versions such as 5-5 unclassified.
  if (!match[0].includes('.') && /^-\d/.test(searchable.slice(end))) return null;
  return {
    family: `${id.slice(0, match.index)}{version}${id.slice(end)}`,
    version: match[0].split('.').map(BigInt),
  };
}

function compareVersions(left, right) {
  const groupCount = Math.max(left.length, right.length);
  for (let index = 0; index < groupCount; index += 1) {
    const a = left[index] ?? 0n;
    const b = right[index] ?? 0n;
    if (a !== b) return a > b ? 1 : -1;
  }
  return 0;
}

export function newestSibling(id, catalog) {
  const current = modelFamily(id);
  if (!current) return null;
  let newest = null;
  let version = current.version;
  for (const candidate of catalog) {
    const parsed = modelFamily(candidate);
    if (parsed?.family === current.family && compareVersions(parsed.version, version) > 0) {
      newest = candidate;
      version = parsed.version;
    }
  }
  return newest;
}
