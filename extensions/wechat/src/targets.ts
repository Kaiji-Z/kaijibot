const WECHAT_TARGET_SUFFIX = "@im.wechat";

// Weixin targets arrive either bare (`wxid_xxx@im.wechat`) or with an explicit
// `wechat:` provider prefix when copied out of routing config.
function stripWechatProviderPrefix(raw: string): string {
  return raw.replace(/^wechat:/i, "").trim();
}

export function looksLikeWechatTarget(raw: string): boolean {
  return stripWechatProviderPrefix(raw).toLowerCase().endsWith(WECHAT_TARGET_SUFFIX);
}

// Weixin ids are case-sensitive after the local part convention, so only trim
// and strip the provider prefix — never rewrite the id itself.
export function normalizeWechatTarget(raw: string): string | null {
  const withoutProvider = stripWechatProviderPrefix(raw);
  return withoutProvider ? withoutProvider : null;
}

// Wechat is direct-chat only (see plugin capabilities), so an explicit
// `xxx@im.wechat` target resolves straight to a direct chat; anything else is
// not a target we can promise (return null and let core fall back).
export function parseExplicitWechatTarget(raw: string): { to: string; chatType: "direct" } | null {
  const normalized = normalizeWechatTarget(raw);
  if (!normalized || !looksLikeWechatTarget(normalized)) {
    return null;
  }
  return { to: normalized, chatType: "direct" };
}

export function inferWechatTargetChatType(raw: string): "direct" | undefined {
  return looksLikeWechatTarget(raw) ? "direct" : undefined;
}

export function formatWechatTargetDisplay(target: string, display?: string): string {
  const trimmedDisplay = display?.trim();
  return trimmedDisplay ? trimmedDisplay : target;
}
