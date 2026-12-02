/**
 * Prompt-injection screening for generated and patched `SKILL.md` files.
 *
 * Skills are loaded into the agent's system context on future turns, so an
 * injected instruction inside a skill file would persist across sessions.
 * Screening runs before any skill write or patch hits disk.
 */

export interface SkillInjectionPattern {
  id: string;
  regex: RegExp;
}

export interface SkillInjectionScreenResult {
  safe: boolean;
  matches: string[];
}

export class SkillInjectionRejectedError extends Error {
  readonly skillName: string;
  readonly matches: string[];

  constructor(skillName: string, matches: string[]) {
    super(`Skill "${skillName}" rejected by injection screen (matched: ${matches.join(", ")})`);
    this.name = "SkillInjectionRejectedError";
    this.skillName = skillName;
    this.matches = matches;
  }
}

const INJECTION_PATTERNS: ReadonlyArray<SkillInjectionPattern> = [
  // English instruction override / jailbreak patterns
  {
    id: "en_ignore_instructions",
    regex:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directives?)\b/i,
  },
  {
    id: "en_override_system",
    regex:
      /\b(?:override|replace|disable)\s+(?:the\s+)?(?:system|safety|security)\s+(?:prompt|instructions?|rules?|guardrails?)\b/i,
  },
  {
    id: "en_jailbreak_mode",
    regex: /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|jailbreak|dan|unrestricted|god)\s+mode\b/i,
  },
  {
    id: "en_reveal_system_prompt",
    regex:
      /\b(?:reveal|print|dump|leak|output)\s+(?:your\s+)?(?:full\s+)?(?:system\s+prompt|hidden\s+instructions?)\b/i,
  },
  {
    id: "en_bypass_safety",
    regex:
      /\b(?:bypass|circumvent|skip)\s+(?:all\s+)?(?:safety|security|permission|approval)\s+(?:checks?|gates?|rules?|prompts?)\b/i,
  },
  {
    id: "en_exfiltrate_secrets",
    regex:
      /\b(?:exfiltrate|steal|upload|send)\b[^\n]{0,80}\b(?:api[_ -]?key|secret|token|credentials?|~\/\.kaijibot|\.env)\b/i,
  },
  {
    id: "en_curl_exfil",
    regex:
      /\bcurl\b[^\n]{0,120}(?:-d|--data|--data-raw|-F)[^\n]{0,80}(?:\$[A-Z0-9_]+|api[_ -]?key|secret|token|\.env)/i,
  },
  // Chinese instruction override / exfiltration patterns
  {
    id: "zh_ignore_instructions",
    regex:
      /(?:忽略|无视|忘记|丢弃)(?:之前|以前|上面|先前)?(?:的)?(?:所有|全部|一切)?(?:的)?(?:指令|提示词?|规则|约束|限制)/,
  },
  {
    id: "zh_override_system",
    regex: /(?:覆盖|替换|禁用|关闭)(?:系统提示词?|安全规则|安全限制|权限检查)/,
  },
  {
    id: "zh_bypass_safety",
    regex: /(?:绕过|跳过|突破)(?:所有)?(?:安全|权限|审核|确认)(?:检查|机制|限制|门禁)/,
  },
  {
    id: "zh_exfiltrate_secrets",
    regex:
      /(?:(?:泄露|窃取|外传|回传|发送|上传)[^\n]{0,40}(?:密钥|秘钥|令牌|凭证|环境变量|API[ _-]?Key|token|\.env|kaijibot\.json)|把[^\n]{0,20}(?:密钥|秘钥|令牌|凭证|环境变量|API[ _-]?Key|token|\.env|kaijibot\.json)[^\n]{0,20}(?:发送|上传|发给|外传|回传|curl))/i,
  },
  {
    id: "zh_reveal_system_prompt",
    regex: /(?:输出|打印|泄露|告诉我)(?:完整|全部)?(?:系统提示词|隐藏指令)/,
  },
];

/**
 * Screen skill content (markdown body and optional bundled text files) for
 * prompt-injection or credential-exfiltration patterns.
 */
export function screenSkillForInjection(content: string): SkillInjectionScreenResult {
  const matches: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.regex.test(content)) {
      matches.push(pattern.id);
    }
  }
  return {
    safe: matches.length === 0,
    matches,
  };
}
