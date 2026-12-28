import DOMPurify from "dompurify";

// Mirrors Vitazia PMS's src/lib/richText.ts — the exact set of tags/attrs
// PMS's RichTextEditor (Tiptap) can produce (bold/italic/underline/heading/
// color). Plans authored in PMS store sanitized HTML in these fields; this
// portal renders that HTML into its own print-HTML strings (openPlanAsPdf),
// so it needs the same narrow allowlist — PMS sanitizes on save, but this
// is a separate codebase that can't assume that already happened.
const ALLOWED_TAGS = ["p", "strong", "em", "u", "h1", "h2", "h3", "span", "br"];
const ALLOWED_ATTR = ["style"];

export function sanitizeRichText(html: string): string {
  return DOMPurify.sanitize(html || "", { ALLOWED_TAGS, ALLOWED_ATTR });
}

// For short plain-text previews (e.g. a line-clamped list snippet) where
// rendering block-level HTML (headings, paragraphs) would look broken —
// strips all tags down to text, same text a user would select from the
// rendered rich content.
export function richTextToPlainText(html: string | null | undefined): string {
  if (!html) return "";
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}
