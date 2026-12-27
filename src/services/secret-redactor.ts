import contract from "../../shared/chronicle-contract.json";

interface CompiledRule {
  name: string;
  regex: RegExp;
  replacement: string;
}

const COMPILED_RULES: CompiledRule[] = contract.secretRedactRules.map((rule) => ({
  name: rule.name,
  regex: new RegExp(rule.pattern, "gi"),
  replacement: rule.replacement,
}));

/**
 * Redacts common API keys, PATs, private keys, bearer tokens, and URL credentials
 * before writing outbound Markdown for GitHub backup.
 */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input;
  for (const rule of COMPILED_RULES) {
    out = out.replace(rule.regex, rule.replacement);
  }
  return out;
}
