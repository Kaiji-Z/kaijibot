/**
 * Shared Gemini authentication utilities.
 *
 * Google API keys only. Until 2027-01-02 this also accepted the JSON payload of a Gemini CLI
 * OAuth login (`{"token": "...", "projectId": "..."}`); that login was KaijiBot's own OAuth
 * client to Google's Code Assist endpoint, and it left with the provider that ran it.
 */

/**
 * Parse a Gemini API key and return the auth headers.
 *
 * @param apiKey - A Google AI Studio API key
 * @returns Headers object with the API key
 */
export function parseGeminiAuth(apiKey: string): { headers: Record<string, string> } {
  return {
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
  };
}
