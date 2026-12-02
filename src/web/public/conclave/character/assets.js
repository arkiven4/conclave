export function characterAssetUrl(id, name, hash) {
  return `api/agents/${encodeURIComponent(id)}/character/${name}/${hash}.webp`;
}
