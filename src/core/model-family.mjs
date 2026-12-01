const BUILD_SUFFIX = /(?<=[/-])\d{4,}$/;
const DATE_TOKEN = /(?<=[a-z/-])(?:\d{4}([.-])\d{1,2}\1\d{1,2}|20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?![\d.])/gi;
const SIZE_TOKEN = /(?<=[/-])\d+(?:\.\d+)*(?=[a-z])/gi;
const VERSION_TOKEN = /(?<=[a-z/-])\d+(?:\.\d+)*/i;

const maskToken = (token) => '_'.repeat(token.length);

export function modelFamily(id) {
  // Keep dates, build tags and size tokens in the family while excluding them
  // from the version search.
  const searchable = id
    .replace(BUILD_SUFFIX, '')
    .replace(DATE_TOKEN, maskToken)
    .replace(SIZE_TOKEN, maskToken);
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
  const family = current.family.toLowerCase();
  let newest = null;
  let version = current.version;
  for (const candidate of catalog) {
    const parsed = modelFamily(candidate);
    if (parsed?.family.toLowerCase() === family && compareVersions(parsed.version, version) > 0) {
      newest = candidate;
      version = parsed.version;
    }
  }
  return newest;
}
