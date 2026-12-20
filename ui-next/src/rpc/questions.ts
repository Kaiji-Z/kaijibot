import type { GatewayRequest } from "./attention.ts";

// The operator's side of `ask_user` (spec §8.8): `question.answer {id, answer}`. The id is the
// attention item's id — the question and its card are the same object.

export async function answerQuestion(
  request: GatewayRequest,
  id: string,
  answer: string,
): Promise<void> {
  await request("question.answer", { id, answer });
}
