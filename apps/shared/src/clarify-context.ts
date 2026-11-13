/**
 * A clarify request's first question arrives as `context`, a blank line, then the question
 * (`tools/clarify_tool.py::question_with_context`), so a client that never learned `context`
 * (Hermes Mobile) still shows the explanation inside its card. A client that renders `context`
 * above the questions drops that copy here, so the explanation is shown once.
 */
export function questionWithoutContext(question: string, context: null | string | undefined): string {
  const prefix = context ? `${context}\n\n` : ''

  return prefix && question.startsWith(prefix) ? question.slice(prefix.length) : question
}
