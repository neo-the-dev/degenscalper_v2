import TOML from 'toml';

export interface ConversionResult {
  success: boolean;
  json: any;
  errors: string[];
  warnings: string[];
}

export function convertTomlToJson(tomlContent: string): ConversionResult {
  const result: ConversionResult = {
    success: false,
    json: null,
    errors: [],
    warnings: [],
  };

  if (!tomlContent || tomlContent.trim() === '') {
    result.errors.push('TOML content is empty');
    return result;
  }

  let cleanedContent = tomlContent;

  try {
    cleanedContent = cleanTomlContent(tomlContent);

    if (cleanedContent !== tomlContent) {
      result.warnings.push('Cleaned special characters and formatting from input');
    }

    const parsed = TOML.parse(cleanedContent);
    const normalized = normalizeConfig(parsed);
    result.json = normalized;
    result.success = true;

    return result;
  } catch (error: any) {
    result.errors.push(`TOML parsing failed: ${error.message}`);

    try {
      const aggressivelyCleaned = aggressiveCleanToml(cleanedContent);
      const parsed = TOML.parse(aggressivelyCleaned);
      const normalized = normalizeConfig(parsed);

      result.json = normalized;
      result.success = true;
      result.warnings.push('Applied aggressive auto-corrections to fix parsing errors');
      result.errors = [];

      return result;
    } catch (secondError: any) {
      result.errors.push(`Aggressive cleaning also failed: ${secondError.message}`);

      try {
        const fallbackJson = extractJsonLikeStructure(tomlContent);
        if (fallbackJson && Object.keys(fallbackJson).length > 0) {
          const normalized = normalizeConfig(fallbackJson);
          result.json = normalized;
          result.success = true;
          result.warnings.push('Used fallback extraction - config may be incomplete');
          result.errors = [];
        }
      } catch {
        result.errors.push('All conversion attempts failed');
      }

      return result;
    }
  }
}

function normalizeConfig(config: any): any {
  const normalized = JSON.parse(JSON.stringify(config));

  if (normalized.trading) {
    if (!normalized.trading.buy_triggers) {
      normalized.trading.buy_triggers = [];
    }
    if (!normalized.trading.sell_triggers) {
      normalized.trading.sell_triggers = [];
    }

    if (!Array.isArray(normalized.trading.buy_triggers)) {
      normalized.trading.buy_triggers = [normalized.trading.buy_triggers];
    }
    if (!Array.isArray(normalized.trading.sell_triggers)) {
      normalized.trading.sell_triggers = [normalized.trading.sell_triggers];
    }
  }

  if (normalized.analysis) {
    if (normalized.analysis.intervals && !Array.isArray(normalized.analysis.intervals)) {
      normalized.analysis.intervals = [normalized.analysis.intervals];
    }
  }

  return normalized;
}

function cleanTomlContent(content: string): string {
  let cleaned = content;

  cleaned = cleaned.replace(/[\u2018\u2019]/g, "'");
  cleaned = cleaned.replace(/[\u201C\u201D]/g, '"');
  cleaned = cleaned.replace(/[\u2013\u2014]/g, '-');
  cleaned = cleaned.replace(/\u00A0/g, ' ');
  cleaned = cleaned.replace(/\u2026/g, '...');

  cleaned = cleaned.replace(/\r\n/g, '\n');
  cleaned = cleaned.replace(/\r/g, '\n');

  const lines = cleaned.split('\n').map(line => {
    const commentIndex = line.indexOf('#');
    if (commentIndex !== -1) {
      const beforeComment = line.substring(0, commentIndex);
      const comment = line.substring(commentIndex);
      return beforeComment + comment.replace(/[^\x20-\x7E\n]/g, '');
    }
    return line;
  });
  cleaned = lines.join('\n');

  return cleaned;
}

function aggressiveCleanToml(content: string): string {
  let cleaned = content;

  cleaned = cleaned.replace(/,(\s*[\]}])/g, '$1');

  cleaned = cleaned.split('\n').map(line => {
    if (line.includes('=')) {
      const [key, ...valueParts] = line.split('=');
      let value = valueParts.join('=').trim();

      if (value && !value.match(/^["'[{]/) && !value.match(/^(true|false|\d)/) && !value.startsWith('#')) {
        if (!value.includes('"') && !value.includes("'")) {
          value = `"${value.replace(/"/g, '\\"')}"`;
        }
      }

      if (value.includes('\\') && !value.match(/^["'].*["']$/)) {
        value = value.replace(/\\/g, '\\\\');
      }

      return `${key}= ${value}`;
    }
    return line;
  }).join('\n');

  cleaned = cleaned.replace(/\[\s+/g, '[');
  cleaned = cleaned.replace(/\s+\]/g, ']');

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  return cleaned;
}

function extractJsonLikeStructure(content: string): any {
  const result: any = {};
  const lines = content.split('\n');
  let currentSection: any = result;
  let currentArrayItem: any = null;
  let currentArrayPath: string[] = [];

  for (let line of lines) {
    line = line.trim();

    if (line.startsWith('#') || line === '') continue;

    const arrayMatch = line.match(/^\[\[([^\]]+)\]\]$/);
    if (arrayMatch) {
      const sectionPath = arrayMatch[1].split('.');
      currentArrayPath = sectionPath;

      let parent = result;
      for (let i = 0; i < sectionPath.length - 1; i++) {
        if (!parent[sectionPath[i]]) {
          parent[sectionPath[i]] = {};
        }
        parent = parent[sectionPath[i]];
      }

      const arrayKey = sectionPath[sectionPath.length - 1];
      if (!parent[arrayKey]) {
        parent[arrayKey] = [];
      }

      currentArrayItem = {};
      parent[arrayKey].push(currentArrayItem);
      currentSection = currentArrayItem;
      continue;
    }

    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentArrayItem = null;
      const sectionPath = sectionMatch[1].split('.');

      currentSection = result;
      for (const key of sectionPath) {
        if (!currentSection[key]) {
          currentSection[key] = {};
        }
        currentSection = currentSection[key];
      }
      continue;
    }

    const keyValueMatch = line.match(/^([^=]+)=(.+)$/);
    if (keyValueMatch) {
      const key = keyValueMatch[1].trim();
      let value: any = keyValueMatch[2].trim();

      if (value.startsWith('[')) {
        const bracketEnd = value.lastIndexOf(']');
        if (bracketEnd !== -1) {
          value = value.substring(0, bracketEnd + 1);
        }
      } else {
        const commentIdx = value.indexOf('#');
        if (commentIdx > 0) {
          value = value.substring(0, commentIdx).trim();
        }
      }

      try {
        if (value === 'true') value = true;
        else if (value === 'false') value = false;
        else if (value.match(/^\d+$/)) value = parseInt(value);
        else if (value.match(/^\d+\.\d+$/)) value = parseFloat(value);
        else if (value.startsWith('[') && value.endsWith(']')) {
          value = JSON.parse(value.replace(/'/g, '"'));
        } else if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        } else if (value.startsWith("'") && value.endsWith("'")) {
          value = value.slice(1, -1);
        } else {
          value = value.replace(/['"]/g, '');
        }
      } catch {
        value = value.replace(/['"]/g, '');
      }

      currentSection[key] = value;
    }
  }

  return result;
}
