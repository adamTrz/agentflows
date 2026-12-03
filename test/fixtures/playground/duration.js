export function parseDuration(text) {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(text.trim());
  if (!match || (match[1] === undefined && match[2] === undefined)) throw new Error(`Invalid duration: ${text}`);
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  return hours ? hours * 60 : minutes;
}
