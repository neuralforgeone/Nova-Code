// Options of a question, as the card shows them.

import type { QuestionOption } from "../../sidecar/protocol.ts";
import { fixed, renderMarkdown } from "./markdown";

/** Agents add "(Recommended)" to a label. The answer keeps the full label. */
const MARK = /^(.*\S)\s*\((?:recommended|önerilen|önerilir)\)\s*$/i;

export const isRecommended = (o: QuestionOption): boolean => !!o.recommended || MARK.test(o.label);
export const optionName = (o: QuestionOption): string => MARK.exec(o.label)?.[1] ?? o.label;

/** Preview as HTML. Without a code fence it stays plain text. */
export const previewHtml = (preview: string): string => (/^ {0,3}(?:```|~~~)/m.test(preview) ? renderMarkdown(preview) : fixed(preview));
