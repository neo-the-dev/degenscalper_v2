export function validateAndCleanToml(content: string): { cleaned: string; warnings: string[] } {
  const warnings: string[] = [];

  let normalizedContent = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  if (content.includes('\r')) {
    warnings.push('Converted Windows line endings to Unix format');
  }

  // Normalize Float values that should be Integers (e.g., 20.0 -> 20)
  normalizedContent = normalizedContent.replace(/=\s*(\d+)\.0+(?=\s*(?:#|$))/gm, (match, num) => {
    warnings.push(`Normalized ${num}.0 to ${num} (Integer)`);
    return `= ${num}`;
  });

  const lines = normalizedContent.split('\n');
  const cleanedLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const lineNum = i + 1;

    if (/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D—–‐‑‒―−]/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced special dash/hyphen with regular hyphen`);
      line = line.replace(/[\u2010-\u2015]/g, '-');
      line = line.replace(/[\u2212]/g, '-');
      line = line.replace(/[\uFE58\uFE63\uFF0D]/g, '-');
      line = line.replace(/[—–‐‑‒―−]/g, '-');
    }

    if (/[\u201C\u201D\u201E\u201F""„‟]/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced smart quotes with straight quotes`);
      line = line.replace(/[\u201C\u201D\u201E\u201F""„‟]/g, '"');
    }

    if (/[\u2018\u2019\u201A\u201B''‚‛]/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced smart apostrophes with straight quotes`);
      line = line.replace(/[\u2018\u2019\u201A\u201B''‚‛]/g, "'");
    }

    if (/[\u00AB\u00BB\u2039\u203A«»‹›]/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced angle quotes with straight quotes`);
      line = line.replace(/[\u00AB\u00BB\u2039\u203A«»‹›]/g, '"');
    }

    if (/[\u00A0\u2000-\u200A\u202F\u205F]/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced non-breaking/special spaces`);
      line = line.replace(/[\u00A0\u2000-\u200A\u202F\u205F]/g, ' ');
    }

    if (/[\u200B-\u200D\uFEFF]/.test(line)) {
      warnings.push(`Line ${lineNum}: Removed invisible zero-width characters`);
      line = line.replace(/[\u200B-\u200D\uFEFF]/g, '');
    }

    if (/\u2026/.test(line)) {
      warnings.push(`Line ${lineNum}: Replaced ellipsis character`);
      line = line.replace(/\u2026/g, '...');
    }

    if (/\t/.test(line)) {
      line = line.replace(/\t/g, '  ');
    }

    line = line.replace(/\s+$/g, '');

    cleanedLines.push(line);
  }

  return {
    cleaned: cleanedLines.join('\n'),
    warnings
  };
}
