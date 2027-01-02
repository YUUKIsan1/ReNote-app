export type DiffLine = { sign: "−" | "＋" | " "; text: string }

export function revisionDiff(previous: string, current: string): DiffLine[] {
  if (previous === current) return []
  const split = (value: string) => value ? value.split(/\r?\n/) : []
  const a = split(previous)
  const b = split(current)
  let start = 0, endA = a.length, endB = b.length
  while (start < endA && start < endB && a[start] === b[start]) start++
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const rows = endA - start, cols = endB - start
  const lines: DiffLine[] = []
  // Bound the LCS table. For large replacements, group the changed middle
  // into two text blocks instead of creating thousands of DOM elements.
  if ((rows + 1) * (cols + 1) > 250_000 || rows + cols > 1500) {
    if (rows) lines.push({ sign: "−", text: a.slice(start, endA).join("\n") })
    if (cols) lines.push({ sign: "＋", text: b.slice(start, endB).join("\n") })
    return lines
  }
  const lengths = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1))
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      lengths[i][j] = a[start + i] === b[start + j]
        ? 1 + lengths[i + 1][j + 1] : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }
  let i = 0, j = 0
  while (i < rows || j < cols) {
    if (i < rows && j < cols && a[start + i] === b[start + j]) {
      lines.push({ sign: " ", text: a[start + i++] })
      j++
    } else if (i < rows && (j === cols || lengths[i + 1][j] >= lengths[i][j + 1])) {
      lines.push({ sign: "−", text: a[start + i++] })
    } else {
      lines.push({ sign: "＋", text: b[start + j++] })
    }
  }
  return lines
}
