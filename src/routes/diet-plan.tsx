import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/hooks/use-auth";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { DietPlan, ClientDietPlanFile, Client } from "@/lib/types";
import { PageShell } from "@/components/app-shell";
import { EmptyState, LoadingSpinner } from "@/components/ui-cards";
import { PageHero } from "@/components/app-ui";
import { Utensils, CalendarDays, FileText, Download, Eye, FileDown, ShoppingCart, ExternalLink } from "lucide-react";
import { sanitizeRichText, richTextToPlainText } from "@/lib/richText";

const PRIMARY_BUCKET = "diet-plan-pdfs";
const FALLBACK_BUCKET = "diet-pdfs";

// Pivots dayGroups (one table per day, meal periods as rows) into a single
// table with meal periods as columns and one row per individual calendar
// date — matches the layout used by the PMS-generated PDFs, so a plan looks
// the same regardless of whether it was downloaded from the PWA or PMS.
// Alternative/notes text is merged into the same cell as the food plan.
function escapeForGrid(s: string): string {
  return (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildMealTimeGridHtml(dayGroups: any[]): string {
  if (!dayGroups || dayGroups.length === 0) return "";

  const columns = ((dayGroups[0]?.meals ?? []) as any[]).map((m: any) => ({
    period: m.period || "",
    time: m.time || "",
  }));
  if (columns.length === 0) return "";

  const mergeCell = (m: any): string => {
    const parts = [escapeForGrid(m.foodPlan || "")];
    if (m.alternative) parts.push(`<em>Alt: ${escapeForGrid(m.alternative)}</em>`);
    if (m.notes) parts.push(`<em>Note: ${escapeForGrid(m.notes)}</em>`);
    return parts.filter(Boolean).join("<br/>");
  };

  type GridRow = { dateLabel: string; dayName: string; cells: string[] };
  const rows: GridRow[] = [];

  dayGroups.forEach((group: any) => {
    const cells = ((group.meals ?? []) as any[]).map(mergeCell);
    const dayNames = String(group.label || "").split(/\s*&\s*/).map((s) => s.trim()).filter(Boolean);
    const dateStrs = String(group.dates || "").split(/\s*&\s*/).map((s) => s.trim()).filter(Boolean);

    if (dateStrs.length > 0 && dateStrs.length === dayNames.length) {
      dateStrs.forEach((dateStr, i) => {
        rows.push({ dateLabel: dateStr, dayName: dayNames[i] ?? "", cells });
      });
    } else {
      rows.push({ dateLabel: group.dates || "", dayName: group.label || "", cells });
    }
  });

  return `
    <table>
      <thead>
        <tr>
          <th>Date - Day</th>
          ${columns.map((c) => {
            // A meal missing a real period (e.g. from a template saved
            // before period/time were stored separately) has the same
            // string duplicated into both fields — show it once instead of
            // rendering "06:00 AM - 06:00 AM".
            const label = !c.time || c.time === c.period ? (c.period || c.time) : `${c.period} - ${c.time}`;
            return `<th>${escapeForGrid(label)}</th>`;
          }).join("")}
        </tr>
      </thead>
      <tbody>
        ${rows.map((row) => `
          <tr>
            <td>
              <strong>${escapeForGrid(row.dateLabel)}</strong>
              ${row.dayName ? `<br/><span style="font-size:9px;color:#666;text-transform:uppercase;">${escapeForGrid(row.dayName)}</span>` : ""}
            </td>
            ${row.cells.map((cell) => `<td style="white-space:pre-wrap;">${cell}</td>`).join("")}
          </tr>
        `).join("")}
      </tbody>
    </table>`;
}

type ModifiedMealSlot = { label: string; time: string; description: string };

// ---------------------------------------------------------------------------
// Regular Diet Plan document — full-page layout for `planFormat: 'modified'`
// plans (shown to staff/clients as "Regular"; the stored key stays
// 'modified' so existing plans and the PWA keep working). Mirrors the
// clinic's existing plan-preview format: centred logo, Customer Information
// + Plan Details blocks, one yellow bar per meal slot with its items listed
// below, and a contact footer. Copied from PMS/src/lib/dietPlanPdf.ts — keep
// the two in sync.
// ---------------------------------------------------------------------------

const CLINIC_CONTACT = {
  name: 'The Body Shrine - Meadows',
  email: 'thebodyshrine@gmail.com',
  phone: '+91-9821559999',
};

const REGULAR_ACCENT = '#ead427';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Parses "YYYY-MM-DD" as a local date (new Date('2026-10-28') is UTC and
// can shift a day back in IST-negative timezones).
function parseLocalDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

const fmtLong = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
const fmtShort = (d: Date) => `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, '0')}`;

function regularPlanTitle(title: string | null | undefined): string {
  const t = (title || '').trim();
  return !t || /^modified\s+diet\s+plan$/i.test(t) ? 'REGULAR DIET PLAN' : t;
}

function buildRegularSlotItemsHtml(description: string, esc: (s: string) => string): string {
  return (description || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const note = line.match(/^((?:meal|food)\s+)?notes?\s*:\s*(.*)$/i);
      if (note) {
        const label = note[1] ? `${note[1].trim()[0].toUpperCase()}${note[1].trim().slice(1).toLowerCase()} Note` : 'Note';
        return `<div class="rp-note"><u>${label}</u>: ${esc(note[2])}</div>`;
      }
      const alt = line.match(/^or\s+(.*)$/i);
      if (alt) return `<div class="rp-item rp-alt"><span class="rp-or">or</span>${esc(alt[1])}</div>`;
      return `<div class="rp-item">${esc(line)}</div>`;
    })
    .join('');
}

// Copies of PMS dietPlanPdf.ts helpers used by the Regular renderer below.
const escapeHtmlForModifiedText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TIME_IN_LINE_RE = /\b\d{1,2}:\d{2}\s*(am|pm)?\b|\b\d{1,2}\s*(am|pm)\b/i;
const isRichTextEmpty = (html: string | null | undefined) => !html || html.replace(/<[^>]*>/g, '').trim().length === 0;
function formatPastedTextWithBoldTimes(raw: string): string {
  return (raw || '')
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((para) => `<p>${para.split('\n').map((line) => {
      const escaped = escapeHtmlForModifiedText(line);
      return TIME_IN_LINE_RE.test(line) ? `<strong>${escaped}</strong>` : escaped;
    }).join('<br>')}</p>`)
    .join('');
}

const stripTagsForRegular = (html: string) => html
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .trim();

// Rich-text counterpart of buildRegularSlotItemsHtml: one item per <br>-
// separated line, keeping the line's own formatting; "Meal Note:" / "or …"
// lines get the same grey-note / alternative styling as before.
function buildRegularRichItemsHtml(html: string): string {
  const esc = escapeHtmlForModifiedText;
  return html
    .split(/<br\s*\/?>/i)
    .map((l) => l.trim())
    .filter((l) => stripTagsForRegular(l))
    .map((lineHtml) => {
      const text = stripTagsForRegular(lineHtml);
      const note = text.match(/^((?:meal|food)\s+)?notes?\s*:\s*(.*)$/i);
      if (note) {
        const label = note[1] ? `${note[1].trim()[0].toUpperCase()}${note[1].trim().slice(1).toLowerCase()} Note` : 'Note';
        return `<div class="rp-note"><u>${label}</u>: ${esc(note[2])}</div>`;
      }
      const alt = text.match(/^or\s+(.*)$/i);
      if (alt) return `<div class="rp-item rp-alt"><span class="rp-or">or</span>${esc(alt[1])}</div>`;
      return `<div class="rp-item">${lineHtml}</div>`;
    })
    .join('');
}

// Plans written with the current editor have no structured meal slots — the
// whole plan sits in Notes as rich HTML, with every line that has a clock
// time on it bolded (formatPastedTextWithBoldTimes). Turn that back into the
// Regular layout: a heading, or a paragraph that opens with a bold time line,
// becomes a yellow bar; the lines under it become that bar's items.
function buildRegularNotesBodyHtml(notesRaw: string): string {
  const looksHtml = /<\/?(p|strong|em|u|h[1-3]|span|br)\b/i.test(notesRaw);
  const clean = sanitizeRichText(looksHtml ? notesRaw : formatPastedTextWithBoldTimes(notesRaw));
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  const sections: string[] = [];
  let bar: string | null = null;
  let items = '';
  const flush = () => {
    if (bar !== null) sections.push(`<div class="rp-slot"><div class="rp-bar">${bar}</div><div class="rp-items">${items}</div></div>`);
    else if (items) sections.push(`<div class="rp-items">${items}</div>`);
    bar = null;
    items = '';
  };
  Array.from(doc.body.childNodes).forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) items += `<div class="rp-item">${escapeHtmlForModifiedText(t)}</div>`;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName.toLowerCase();
    if (/^h[1-3]$/.test(tag)) {
      flush();
      bar = node.innerHTML;
      return;
    }
    const first = node.firstElementChild;
    const startsWithBoldTime = tag === 'p' && first && first === node.firstChild
      && first.tagName.toLowerCase() === 'strong' && TIME_IN_LINE_RE.test(first.textContent || '');
    if (startsWithBoldTime) {
      flush();
      bar = first.innerHTML;
      first.remove();
      items += buildRegularRichItemsHtml(node.innerHTML.replace(/^\s*<br\s*\/?>/i, ''));
      return;
    }
    items += buildRegularRichItemsHtml(node.innerHTML);
  });
  flush();
  return sections.join('');
}

function buildRegularPlanDocumentHtml(
  aiData: any,
  client: any,
  opts: { startDate?: string | null; dayCount?: number },
  logoDataUrl: string,
  extraHtml = '',
): string {
  const esc = (s: string) => (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const slots: ModifiedMealSlot[] = aiData?.modifiedMealSlots ?? [];
  const points: string[] = aiData?.modifiedPoints ?? [];
  const notesRaw: string = (aiData?.modifiedNotes ?? '').trim();
  const notes = isRichTextEmpty(notesRaw) ? '' : notesRaw;
  const extraRaw: string = (aiData?.modifiedExtraNotes ?? '').trim();
  const extraNotes = isRichTextEmpty(extraRaw) ? '' : extraRaw;
  // Older plans kept the meals in structured slots and used Notes as a short
  // description; newer ones (no slots) keep the whole plan in Notes.
  const notesAreBody = slots.length === 0;
  const title = regularPlanTitle(aiData?.modifiedTitle);

  const start = parseLocalDate(opts.startDate);
  const dayCount = opts.dayCount && opts.dayCount > 0 ? opts.dayCount : 7;
  const end = start ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + dayCount - 1) : null;
  const dob = parseLocalDate(client?.date_of_birth);
  const weight = client?.weight ?? null;

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>${esc(aiData?.planName || title)}</title>
  <style>
    .rp-doc,.rp-doc *{margin:0;padding:0;box-sizing:border-box}
    .rp-doc{font-family:Helvetica,Arial,sans-serif;color:#1d1a1a;font-size:11px;line-height:1.4;padding:25px 35px;background:#fff}
    .rp-logo{text-align:center;margin-bottom:30px}
    .rp-logo img{width:46px;height:46px;object-fit:contain}
    .rp-h{color:${REGULAR_ACCENT};font-size:14px;font-weight:700;margin:24px 0 16px}
    .rp-row{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:12px}
    .rp-row b{font-weight:700}
    .rp-label{font-weight:700;margin-bottom:3px}
    .rp-desc{white-space:pre-wrap;margin-top:3px}
    .rp-range{display:inline-block;color:${REGULAR_ACCENT};font-size:13px;font-weight:700;text-decoration:underline;margin:26px 0 10px}
    .rp-bar{background:${REGULAR_ACCENT};color:#1d1a1a;font-weight:700;font-size:11px;padding:8px 6px;margin-top:12px;page-break-after:avoid}
    .rp-slot{page-break-inside:avoid}
    .rp-items{padding:0 6px 2px}
    .rp-item{font-weight:700;margin-top:12px}
    .rp-alt{margin-top:2px}
    .rp-or{font-weight:700;margin-right:8px}
    .rp-note{color:#808080;font-weight:700;font-size:10px;margin-top:4px}
    .rp-points{padding:10px 6px 0 24px}
    .rp-points li{margin-bottom:6px}
    .rp-points li p,.rp-desc p{margin:0}
    .rp-item p{margin:0}
    .rp-extra{margin-top:18px;padding:0 6px;white-space:pre-wrap}
    .rp-extra p{margin:0 0 6px}
    .rp-doc h1{font-size:15px;margin:8px 0 4px}.rp-doc h2{font-size:13px;margin:8px 0 4px}.rp-doc h3{font-size:12px;margin:6px 0 3px}
    .rp-bar h1,.rp-bar h2,.rp-bar h3{font-size:11px;margin:0}
    .rp-footer{margin-top:40px;padding-top:8px;border-top:1px solid ${REGULAR_ACCENT};text-align:right;font-size:9.5px;font-weight:700}
    .rp-footer span{margin-left:26px;white-space:nowrap}
    .rp-ico{font-family:'Segoe UI Symbol','Apple Symbols',sans-serif;margin-right:4px}
    @media print{.rp-doc{padding:15px 25px}}
  </style>
</head>
<body>
<div class="rp-doc">
  ${logoDataUrl ? `<div class="rp-logo"><img src="${logoDataUrl}" alt="${CLINIC_CONTACT.name} Logo"/></div>` : ''}

  <div class="rp-h">Customer Information</div>
  <div class="rp-row">
    <div><b>- Client:</b> ${esc(client?.name ?? 'Client')}</div>
    <div><b>- Date of Birth:</b> ${dob ? fmtLong(dob) : '--'}</div>
    <div><b>- Current Weight :</b> ${weight !== null && weight !== '' ? esc(String(weight)) : '--'}</div>
  </div>

  <div class="rp-h" style="margin-top:34px">Plan Details</div>
  <div class="rp-row">
    <div><div class="rp-label">Plan Title</div>${esc(title)}</div>
    <div><div class="rp-label">Plan Start Date</div>${start ? fmtLong(start) : '--'}</div>
    <div><div class="rp-label">Plan End Date</div>${end ? fmtLong(end) : '--'}</div>
  </div>
  <div class="rp-label">Plan Description</div>
  ${notes && !notesAreBody ? `<div class="rp-desc">${sanitizeRichText(notes)}</div>` : ''}

  ${start && end ? `<div class="rp-range">${fmtShort(start)} to ${fmtShort(end)}</div>` : '<div style="height:16px"></div>'}

  ${slots.map((slot) => `
    <div class="rp-slot">
      <div class="rp-bar">${esc(slot.label)}${slot.time ? ` at ${esc(slot.time)}` : ''}</div>
      <div class="rp-items">${/<\/?(p|strong|em|u|h[1-3]|span|br)\b/i.test(slot.description || '')
        ? buildRegularRichItemsHtml(sanitizeRichText(slot.description).replace(/<\/(p|h[1-3])>/gi, '<br>').replace(/<(p|h[1-3])[^>]*>/gi, ''))
        : buildRegularSlotItemsHtml(slot.description, esc)}</div>
    </div>`).join('')}

  ${notes && notesAreBody ? buildRegularNotesBodyHtml(notes) : ''}

  ${points.length > 0 ? `
    <div class="rp-slot">
      <div class="rp-bar">Points to Remember</div>
      <ol class="rp-points">${points.map((p) => `<li>${sanitizeRichText(p)}</li>`).join('')}</ol>
    </div>` : ''}

  ${extraNotes ? `<div class="rp-extra">${sanitizeRichText(extraNotes)}</div>` : ''}

  ${extraHtml}

  <div class="rp-footer">
    <span><span class="rp-ico">&#8962;&#xFE0E;</span>${CLINIC_CONTACT.name}</span>
    <span><span class="rp-ico">&#9993;&#xFE0E;</span>${CLINIC_CONTACT.email}</span>
    <span><span class="rp-ico">&#9742;&#xFE0E;</span>${CLINIC_CONTACT.phone}</span>
  </div>
</div>
</body>
</html>`;
}

function calcAge(dateOfBirth: string | null | undefined): number | null {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - dob.getFullYear();
  const m = today.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
  return age;
}

async function fetchLogoDataUrl(): Promise<string> {
  try {
    const res = await fetch("/clinic-logo.jpg");
    const blob = await res.blob();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}

// Recipe matching — mirrors the PMS logic (dietPlanPdf.ts) so the same
// meals resolve to the same recipes regardless of which app generated the
// PDF. Pulled from meal_recipes (a shared, non-client-specific table).
function normalizeMealName(s: string): string {
  return (s || "").replace(/['"]/g, "").toLowerCase().replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
}

function toWordSet(normalized: string): Set<string> {
  return new Set(normalized.split(" ").filter((w) => w.length >= 2));
}

type RecipeRow = { Meal_name: string; Ingredients: string; Instructions: string; Remarks: string; Calories: number | null };

async function fetchRecipesForAIPlan(ai: Record<string, unknown>): Promise<RecipeRow[]> {
  const raw: string[] = [];
  ((ai.dayGroups as any[]) ?? []).forEach((dg: any) => {
    ((dg.meals ?? []) as any[]).forEach((m: any) => {
      [m.foodPlan, m.alternative].forEach((text: string) => {
        if (!text) return;
        text.split(/\n|,|;|\/|\+|\bor\b|\band\b|\bwith\b/i).forEach((piece: string) => {
          const cleaned = piece
            .replace(/\(.*?\)/g, "")
            .replace(/\d+\s*(g|ml|gm|kg|tsp|tbsp|cup|cups|pcs|piece|pieces|bowl|glass)\b/gi, "")
            .trim();
          if (cleaned.length >= 3) raw.push(cleaned);
        });
      });
    });
  });

  const seen = new Set<string>();
  const candidates: string[] = [];
  raw.forEach((r) => {
    const n = normalizeMealName(r);
    if (n && !seen.has(n)) {
      seen.add(n);
      candidates.push(n);
    }
  });
  if (candidates.length === 0) return [];

  // Paginate because Supabase caps responses at 1000 rows per request
  const allData: RecipeRow[] = [];
  const batchSize = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from("meal_recipes" as any)
      .select("Meal_name, Ingredients, Instructions, Remarks, Calories")
      .range(from, from + batchSize - 1);
    if (error || !data || data.length === 0) break;
    allData.push(...(data as unknown as RecipeRow[]));
    if (data.length < batchSize) break;
    from += batchSize;
  }
  if (allData.length === 0) return [];

  const matched = new Set<string>();
  const out: RecipeRow[] = [];
  candidates.forEach((candidate) => {
    const candidateWords = toWordSet(candidate);
    const match = allData.find((r) => {
      const recipeWords = toWordSet(normalizeMealName(r.Meal_name));
      if (recipeWords.size === 0) return false;
      return [...recipeWords].every((w) => candidateWords.has(w)) || [...candidateWords].every((w) => recipeWords.has(w));
    });
    if (match && !matched.has(match.Meal_name)) {
      matched.add(match.Meal_name);
      out.push({
        Meal_name: match.Meal_name,
        Ingredients: match.Ingredients || "",
        Instructions: match.Instructions || "",
        Remarks: match.Remarks || "",
        Calories: match.Calories ?? null,
      });
    }
  });
  return out;
}

async function openPlanAsPdf(
  plan: DietPlan,
  clientProfile: Client | null,
  affiliateProducts: { product_name: string; link: string }[] = [],
): Promise<void> {
  const ai = plan.ai_plan_data as Record<string, unknown> | null;
  const clientName = clientProfile?.name ?? "Client";
  const age = calcAge(clientProfile?.date_of_birth);
  const [logoDataUrl, recipes] = await Promise.all([
    fetchLogoDataUrl(),
    ai ? fetchRecipesForAIPlan(ai) : Promise.resolve<RecipeRow[]>([]),
  ]);

  let body = "";

  const isRegularFormat = !!ai && (ai.planFormat as string) === "modified";

  if (ai && !isRegularFormat) {
    const dayGroups = (ai.dayGroups as any[]) ?? [];
    const affirmations = (ai.affirmations as string[]) ?? [];
    const importantNotes = (ai.importantNotes as string[]) ?? [];
    const escapePlain = (s: string) => (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const recipesHtml = recipes.length === 0 ? "" : `
      <div style="page-break-before:always;margin-top:24px">
        <h2 style="color:#5a7a32;font-size:18px;border-bottom:2px solid #5a7a32;padding-bottom:6px;margin-bottom:14px">Recipes for mentioned meals</h2>
        ${recipes.map(r => `
          <div style="margin-bottom:16px;page-break-inside:avoid">
            <h3 style="color:#1a5fb4;font-size:13px;margin-bottom:6px">${escapePlain(r.Meal_name)}${r.Calories ? ` <span style="color:#5a7a32;font-weight:normal;font-size:11px">(${r.Calories} kcal)</span>` : ""}</h3>
            ${r.Ingredients ? `<div style="font-size:11px;line-height:1.5;color:#333;margin-bottom:6px"><strong>Ingredients:</strong><br/><span style="white-space:pre-wrap">${escapePlain(r.Ingredients)}</span></div>` : ""}
            <div style="font-size:11px;line-height:1.5;color:#333;margin-bottom:6px"><strong>Instructions:</strong><br/><span style="white-space:pre-wrap">${escapePlain(r.Instructions)}</span></div>
            ${r.Remarks ? `<div style="font-size:11px;line-height:1.5;color:#555"><strong>Remarks:</strong><br/><span style="white-space:pre-wrap">${escapePlain(r.Remarks)}</span></div>` : ""}
          </div>`).join("")}
      </div>`;

    body = `
      <div class="header">
        ${logoDataUrl ? `<img src="${logoDataUrl}" alt="The Body Shrine - Meadows Logo"/>` : ""}
        <h1>Diet Plan for ${clientName}</h1>
        <p>Personalized plan for ${clientName}</p>
      </div>

      <div class="client-details">
        <h3>📋 Client Details</h3>
        <div class="client-grid">
          <div><span>Name:</span> ${clientName}</div>
          ${age !== null ? `<div><span>Age:</span> ${age} years</div>` : ""}
          ${clientProfile?.gender ? `<div><span>Gender:</span> ${clientProfile.gender}</div>` : ""}
          ${clientProfile?.height ? `<div><span>Height:</span> ${clientProfile.height} cm</div>` : ""}
          ${clientProfile?.weight ? `<div><span>Weight:</span> ${clientProfile.weight} kg</div>` : ""}
          <div><span>Goal:</span> ${clientProfile?.goal ?? "Not specified"}</div>
        </div>
      </div>

      ${affirmations.length > 0 ? `
      <div class="affirmations">
        <h3>Affirmations</h3>
        <ul>${affirmations.map(a => `<li>${a}</li>`).join("")}</ul>
      </div>` : ""}

      ${buildMealTimeGridHtml(dayGroups)}

      ${importantNotes.length > 0 ? `
      <div class="notes-box">
        <h4>⚠️ Important Notes</h4>
        <ul>${importantNotes.map(n => `<li>${sanitizeRichText(n)}</li>`).join("")}</ul>
      </div>` : ""}

      ${ai.supplements ? `<div class="notes-box"><h4>💊 Recommended Supplements</h4><div>${sanitizeRichText(ai.supplements as string)}</div></div>` : ""}

      ${recipesHtml}

      ${affiliateProducts.length > 0 ? `
      <div style="margin-top:24px;page-break-inside:avoid">
        <h2 style="color:#b45309;font-size:15px;border-bottom:2px solid #f59e0b;padding-bottom:6px;margin-bottom:12px">🛒 Shop Recommended Products</h2>
        <table style="width:100%;border-collapse:collapse;font-size:10px">
          <thead>
            <tr>
              <th style="background:#f59e0b;color:white;padding:7px 10px;text-align:left;width:40%">Product</th>
              <th style="background:#f59e0b;color:white;padding:7px 10px;text-align:left">Buy Link</th>
            </tr>
          </thead>
          <tbody>
            ${affiliateProducts.map((p, i) => `
              <tr style="background:${i % 2 === 0 ? "#fffbeb" : "#ffffff"}">
                <td style="padding:7px 10px;border-bottom:1px solid #fde68a;font-weight:500">${p.product_name}</td>
                <td style="padding:7px 10px;border-bottom:1px solid #fde68a">
                  <a href="${p.link}" style="color:#b45309;text-decoration:underline;word-break:break-all">${p.link}</a>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>` : ""}
    `;
  } else {
    // Fallback for non-AI plans: just show instructions
    body = `
      <div class="header">
        ${logoDataUrl ? `<img src="${logoDataUrl}" alt="The Body Shrine - Meadows Logo"/>` : ""}
        <h1>Diet Plan for ${clientName}</h1>
      </div>
      ${plan.instructions ? `<div class="intro">${sanitizeRichText(plan.instructions.replace(/\n/g, "<br/>"))}</div>` : ""}
    `;
  }

  // Regular-format plans (stored as planFormat "modified") use their own
  // full-page layout, identical to the PMS-generated PDF.
  const html = isRegularFormat && ai
    ? buildRegularPlanDocumentHtml(
        ai,
        clientProfile,
        {
          startDate: (ai.editableStartDate as string) ?? plan.start_date ?? (ai.startDate as string),
          dayCount: parseInt(String(ai.editableDayCount ?? "7"), 10) || 7,
        },
        logoDataUrl,
      )
    : `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <title>${plan.plan_name ?? "Diet Plan"}</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;padding:25px 35px;color:#333;font-size:11px;line-height:1.4}
    .header{text-align:center;margin-bottom:25px;border-bottom:2px solid #5a7a32;padding-bottom:15px}
    .header img{width:105px;height:auto;margin-bottom:10px}
    .header h1{color:#5a7a32;font-size:20px;margin-bottom:5px}
    .header p{color:#666;font-size:12px}
    .client-details{background:#f0f7ff;border:1px solid #b3d1ff;border-radius:8px;padding:15px;margin-bottom:20px}
    .client-details h3{color:#1a5fb4;font-size:14px;margin-bottom:10px}
    .client-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;font-size:10px}
    .client-grid div{margin-bottom:5px}
    .client-grid span{font-weight:bold;color:#555}
    .intro{background:#f9f9f9;padding:15px;border-radius:8px;margin-bottom:20px;border-left:4px solid #5a7a32;font-style:italic}
    .affirmations{background:#fef9e7;padding:15px;border-radius:8px;margin-bottom:20px;border-left:4px solid #f39c12}
    .affirmations h3{color:#f39c12;font-size:14px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse;margin-bottom:20px;font-size:10px}
    th{background:#5a7a32;color:white;padding:8px;text-align:left;font-weight:bold}
    td{padding:8px;border-bottom:1px solid #ddd;vertical-align:top}
    tr:nth-child(even){background:#f9f9f9}
    .notes-box{background:#fff3cd;border:1px solid #ffeaa7;border-radius:5px;padding:15px;margin-bottom:20px}
    .notes-box h4{color:#856404;font-size:12px;margin-bottom:10px}
    ul{margin-left:18px}
    li{margin-bottom:4px}
    .footer{text-align:center;margin-top:30px;padding-top:15px;border-top:1px solid #ddd;font-size:9px;color:#999}
    @media print{body{padding:15px}}
  </style>
</head>
<body>
  ${body}
  <div class="footer">© ${new Date().getFullYear()} The Body Shrine - Meadows — Personalized Nutrition Plan</div>
</body>
</html>`;

  // Use a hidden iframe so print works in PWA standalone mode where
  // window.open/_blank popups are blocked.
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;width:0;height:0;border:none;opacity:0";
  iframe.srcdoc = html;
  iframe.onload = () => {
    setTimeout(() => {
      iframe.contentWindow?.print();
      setTimeout(() => document.body.removeChild(iframe), 1000);
    }, 400);
  };
  document.body.appendChild(iframe);
}

type PdfItem = {
  key: string;
  file_path: string;
  file_name: string | null;
  plan_name: string | null;
  status: string | null;
  uploaded_at: string | null;
  source: "diet_plans" | "client_diet_plan_files";
  diet_plan_id: string | null;
};

export const Route = createFileRoute("/diet-plan")({
  component: DietPlanPage,
});

function DietPlanPage() {
  const { clientProfile, isAuthenticated, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [activePlan, setActivePlan] = useState<DietPlan | null>(null);
  const [publishedPlans, setPublishedPlans] = useState<DietPlan[]>([]);
  const [pdfs, setPdfs] = useState<PdfItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [affiliateProducts, setAffiliateProducts] = useState<{ product_name: string; link: string; product_name_normalized: string }[]>([]);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: "/login" });
    }
  }, [authLoading, isAuthenticated, navigate]);

  useEffect(() => {
    if (!clientProfile) return;
    const load = async () => {
      // Pull ALL plans so we can match published files to their plan metadata,
      // but only PUBLISHED items are surfaced to the client.
      const [plansRes, filesRes] = await Promise.all([
        supabase
          .from("diet_plans")
          .select("*")
          .eq("client_id", clientProfile.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("client_diet_plan_files")
          .select("*")
          .eq("client_id", clientProfile.id)
          .eq("is_published", true)
          .order("created_at", { ascending: false }),
      ]);

      const plans = (plansRes.data ?? []) as DietPlan[];
      const files = (filesRes.data ?? []) as ClientDietPlanFile[];

      // All published plans, newest first
      const published = plans.filter((p) => p.is_published === true);
      setPublishedPlans(published);

      // Active plan summary — prefer published+active, then any active, then any published.
      const active =
        plans.find(
          (p) => p.is_published === true && (p.status ?? "").toLowerCase() === "active"
        ) ??
        plans.find((p) => (p.status ?? "").toLowerCase() === "active") ??
        plans.find((p) => p.is_published === true) ??
        null;
      setActivePlan(active);

      // Build one merged, de-duplicated PUBLISHED PDF list:
      // 1. Published PDFs from client_diet_plan_files (canonical)
      // 2. Legacy fallback: diet_plans.pdf_file_path on PUBLISHED plans only
      const seenPaths = new Set<string>();
      const items: PdfItem[] = [];
      const planById = new Map(plans.map((p) => [p.id, p]));

      for (const f of files) {
        if (!f.file_path || seenPaths.has(f.file_path)) continue;
        seenPaths.add(f.file_path);
        const linkedPlan = f.diet_plan_id ? planById.get(f.diet_plan_id) : undefined;
        items.push({
          key: `f-${f.id}`,
          file_path: f.file_path,
          file_name: f.file_name,
          plan_name: linkedPlan?.plan_name ?? null,
          status: linkedPlan?.status ?? null,
          uploaded_at: f.published_at ?? f.created_at,
          source: "client_diet_plan_files",
          diet_plan_id: f.diet_plan_id ?? null,
        });
      }

      for (const p of plans) {
        // Legacy fallback: only include if the plan itself is explicitly published.
        if (!p.is_published) continue;
        if (!p.pdf_file_path || seenPaths.has(p.pdf_file_path)) continue;
        seenPaths.add(p.pdf_file_path);
        items.push({
          key: `p-${p.id}`,
          file_path: p.pdf_file_path,
          file_name: p.pdf_file_name,
          plan_name: p.plan_name,
          status: p.status,
          uploaded_at: p.published_at ?? p.pdf_uploaded_at ?? p.created_at,
          source: "diet_plans",
          diet_plan_id: p.id,
        });
      }

      // newest first
      items.sort(
        (a, b) =>
          new Date(b.uploaded_at ?? 0).getTime() -
          new Date(a.uploaded_at ?? 0).getTime()
      );

      setPdfs(items);

      // Extract all grocery list items from published AI plans and match affiliate products
      const groceryItems = new Set<string>();
      const normGrocery = (s: string) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
      for (const p of published) {
        const ai = p.ai_plan_data as any;
        if (!ai?.weeklyGroceryList) continue;
        for (const cat of (ai.weeklyGroceryList as any[])) {
          for (const item of (cat.items as string[] ?? [])) {
            const n = normGrocery(item.replace(/\(.*?\)/g, "").replace(/\d+\s*(g|ml|kg|tsp|tbsp|cup|pcs)\b/gi, "").trim());
            if (n.length >= 2) groceryItems.add(n);
          }
        }
      }

      if (groceryItems.size > 0) {
        const { data: allProducts } = await supabase
          .from("affiliate_products" as any)
          .select("product_name, link, product_name_normalized");
        if (allProducts) {
          const matched = (allProducts as any[]).filter((p) => {
            const pn = p.product_name_normalized as string;
            return [...groceryItems].some(
              (g) => g === pn || g.includes(pn) || pn.includes(g)
            );
          });
          setAffiliateProducts(matched);
        }
      }

      setLoading(false);
    };
    load();
  }, [clientProfile]);

  const openSignedUrl = async (item: PdfItem, mode: "view" | "download") => {
    setBusyKey(item.key);
    setErrorMsg(null);
    try {
      // Try canonical bucket first, then legacy fallback.
      let signed = await supabase.storage
        .from(PRIMARY_BUCKET)
        .createSignedUrl(item.file_path, 3600);
      if (signed.error || !signed.data?.signedUrl) {
        signed = await supabase.storage
          .from(FALLBACK_BUCKET)
          .createSignedUrl(item.file_path, 3600);
      }
      if (signed.error || !signed.data?.signedUrl) {
        setErrorMsg(signed.error?.message ?? "Could not generate download link");
        return;
      }

      if (mode === "view") {
        window.open(signed.data.signedUrl, "_blank", "noopener,noreferrer");
      } else {
        // Programmatic download — works in PWA standalone mode where
        // window.open/_blank is blocked by the browser.
        const res = await fetch(signed.data.signedUrl);
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = item.file_name ?? "diet-plan.pdf";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(blobUrl);
      }
    } finally {
      setBusyKey(null);
    }
  };

  if (authLoading || !isAuthenticated) return <LoadingSpinner />;

  return (
    <PageShell title="My Diet Plan">
      {loading ? (
        <LoadingSpinner />
      ) : (
        <div className="space-y-5">
          {/* Active plan summary */}
          {!activePlan ? (
            <EmptyState
              icon={<Utensils className="h-10 w-10" />}
              title="No active diet plan"
              description="Your nutritionist hasn't published a plan yet. Past plan PDFs (if any) are listed below."
            />
          ) : (
            <PageHero
              eyebrow="Current Plan"
              title={activePlan.plan_name ?? "Diet Plan"}
              icon={<Utensils className="h-5 w-5" />}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-block rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-medium capitalize text-white ring-1 ring-white/20">
                  {activePlan.status}
                </span>
                {(activePlan.start_date || activePlan.end_date) && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-white/80">
                    <CalendarDays className="h-3.5 w-3.5" />
                    {activePlan.start_date
                      ? new Date(activePlan.start_date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
                      : "—"}
                    {" → "}
                    {activePlan.end_date
                      ? new Date(activePlan.end_date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
                      : "Ongoing"}
                  </span>
                )}
              </div>

              {activePlan.instructions && (
                <div className="mt-3 rounded-2xl bg-white/10 p-4 ring-1 ring-white/15 backdrop-blur-sm">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-white/70">
                    <FileText className="h-3.5 w-3.5" />
                    Instructions
                  </div>
                  <div
                    className="whitespace-pre-wrap text-sm leading-relaxed text-white/95"
                    dangerouslySetInnerHTML={{ __html: sanitizeRichText(activePlan.instructions) }}
                  />
                </div>
              )}
            </PageHero>
          )}

          {/* All published plans — one card per plan with Download button */}
          <div>
            <h3 className="mb-3 font-display text-sm font-semibold text-foreground">
              All Published Plans
            </h3>

            {publishedPlans.length === 0 ? (
              <EmptyState
                icon={<FileDown className="h-10 w-10" />}
                title="No published plans yet"
                description="Your nutritionist will publish your diet plan here when it's ready."
              />
            ) : (
              <ul className="space-y-3">
                {publishedPlans.map((plan) => {
                  const isCurrent = plan.id === activePlan?.id;
                  return (
                    <li key={plan.id} className="rounded-3xl border bg-card p-4 shadow-sm">
                      <div className="flex items-start gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
                          <FileText className="h-5 w-5 text-primary" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-foreground">
                              {plan.plan_name ?? "Diet Plan"}
                            </p>
                            {isCurrent && (
                              <span className="rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-success">
                                Current
                              </span>
                            )}
                          </div>
                          {(plan.start_date || plan.end_date) && (
                            <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                              <CalendarDays className="h-3 w-3 shrink-0" />
                              <span>
                                {plan.start_date
                                  ? new Date(plan.start_date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
                                  : "—"}
                                {" → "}
                                {plan.end_date
                                  ? new Date(plan.end_date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
                                  : "Ongoing"}
                              </span>
                            </div>
                          )}
                          {plan.published_at && (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              Published{" "}
                              {new Date(plan.published_at).toLocaleDateString("en-IN", {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              })}
                            </p>
                          )}
                          {plan.instructions && (
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              {richTextToPlainText(plan.instructions)}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Uploaded file — View / Download via signed URL if available */}
                      {(() => {
                        const matchingFiles = pdfs.filter((f) => f.diet_plan_id === plan.id);
                        if (matchingFiles.length > 0) {
                          // A real uploaded file exists for this plan — show
                          // it. Deliberately NOT also showing "Download PDF"
                          // here: that button regenerates a document from
                          // ai_plan_data/instructions, which plans imported
                          // via a raw PDF upload have neither of, producing
                          // an almost-empty "blank diet plan" PDF instead of
                          // the real uploaded content.
                          return (
                            <div className="mt-3 flex gap-2">
                              {matchingFiles.slice(0, 1).map((f) => (
                                <>
                                  <button
                                    key={`view-${f.key}`}
                                    onClick={() => openSignedUrl(f, "view")}
                                    disabled={busyKey === f.key}
                                    className="flex flex-1 items-center justify-center gap-1.5 rounded-full border bg-background px-3 py-2 text-xs font-medium text-foreground transition-transform hover:bg-muted active:scale-95 disabled:opacity-50"
                                  >
                                    <Eye className="h-4 w-4" />
                                    View File
                                  </button>
                                  <button
                                    key={`dl-${f.key}`}
                                    onClick={() => openSignedUrl(f, "download")}
                                    disabled={busyKey === f.key}
                                    className="flex flex-1 items-center justify-center gap-1.5 rounded-full border bg-background px-3 py-2 text-xs font-medium text-foreground transition-transform hover:bg-muted active:scale-95 disabled:opacity-50"
                                  >
                                    <Download className="h-4 w-4" />
                                    Download File
                                  </button>
                                </>
                              ))}
                            </div>
                          );
                        }
                        // No real file attached — the only way to get a PDF
                        // is to regenerate one from the plan's structured
                        // data (AI-generated / Regular formats both support
                        // this).
                        return (
                          <button
                            onClick={() => void openPlanAsPdf(plan, clientProfile, affiliateProducts)}
                            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground shadow-md shadow-primary/25 transition-transform hover:bg-primary/90 active:scale-95"
                          >
                            <Download className="h-4 w-4" />
                            Download PDF
                          </button>
                        );
                      })()}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Error from signed-URL generation */}
            {errorMsg && (
              <div className="mt-3 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Affiliate product links matched from grocery list */}
          {affiliateProducts.length > 0 && (
            <div>
              <h3 className="mb-3 font-display text-sm font-semibold text-foreground flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-primary" />
                Shop Recommended Products
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {affiliateProducts.map((p) => (
                  <a
                    key={p.product_name_normalized}
                    href={p.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
                  >
                    <span className="truncate">{p.product_name}</span>
                    <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </PageShell>
  );
}
